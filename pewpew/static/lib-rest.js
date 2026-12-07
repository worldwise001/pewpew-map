/* pewpew — pure helpers shared by the page (a classic script loaded before js/*.js) and the Node tests
   (tests/js/, `node --test`). No DOM, no d3: anything environment-specific is passed in. */
'use strict';

// Marker size divisor for zoom k: markers grow gently (√k) up to 40×, then stay the same size on screen.
// Marker size on screen for a dot meant to be `full` px across when zoomed in: a point (about a third of that) when
// zoomed out, growing to full size by k = 10. The caller divides by k to get world units.
function dotPx(k, full) { const t = Math.max(0, Math.min(1, Math.log2(Math.max(1, k)) / Math.log2(10))); return Math.max(0.9, full * (0.3 + 0.7 * t)); }
// Click radius in screen px: generous when zoomed out, where dots are points and crowd together (a click then lists
// everything under it), settling to 9 px by k = 10. The markers keep the positions they were reported at.
function hitPx(k) { const t = Math.max(0, Math.min(1, Math.log2(Math.max(1, k)) / Math.log2(10))); return 20 - 11 * t; }
// Extra marker radius in px for `packets` seen in the sliding window (decayed, see WIN_TAU in js/render-core.js): 20 packets ~ +0.7,
// 200 ~ +2.3, 20 000 ~ +6.6, never more than 7.
const winSize = (packets) => Math.min(7, Math.log10(1 + (packets || 0) / 20) * 2.2);
function zs(k) { return k <= 40 ? Math.sqrt(k) : Math.sqrt(40) * k / 40; }

// Label and sub-line for a home-view device. `hs` are its hosts, `label` is the host-label function.
// A router stays "Router" (its vendor goes in the sub line); a vendor-only guess reads "<vendor> device".
// What to say about who made a device when the OUI lookup gave no vendor: just its OUI (first three octets, "a4:83:e7"), with a
// lock in front of a locally administered (randomised) MAC, whose prefix names no maker. '' when the vendor is known (it is shown
// by name) or there is no MAC.
const LOCK = '\u{1F512}', RANDOM_NOTE = 'randomised address, so the prefix does not name a maker';
function makerNote(mac, vendor) {
  if (vendor || !mac) return '';
  const o = String(mac).toLowerCase().split(/[:-]/);
  if (o.length < 3 || !o.slice(0, 3).every((x) => /^[0-9a-f]{2}$/.test(x))) return '';
  return ('26ae'.includes(o[0][1]) ? LOCK + ' ' : '') + o.slice(0, 3).join(':');   // the locally-administered bit: a phone's per-network address, a VM
}
// The same for HTML: the lock carries the explanation as its tooltip.
function makerHtml(mac, vendor, esc) {
  const t = makerNote(mac, vendor);
  return t.startsWith(LOCK) ? `<span title="${esc(RANDOM_NOTE)}">${esc(t)}</span>` : esc(t);
}
// The device panel's "MAC changed" line from the server's short history (oldest first, current last: {oui, vendor, private,
// last}). '' when it never changed. Previous MACs read by their prefix ("a4:83:e7 Acme"), a randomised one with a lock.
function macChange(macs) {
  if (!macs || macs.length < 2) return '';
  const was = (e) => (e.private ? LOCK + ' ' : '') + e.oui + (e.vendor ? ' ' + e.vendor : '');
  return 'changed \u00b7 was ' + macs.slice(0, -1).reverse().map(was).join(', then ');
}
function deviceNaming(d, hs, label, isV6) {
  const v4 = hs.find((h) => !isV6(h.ip)) || hs[0];
  const primary = v4.ip;
  const named = hs.find((h) => h.label) || hs.find((h) => h.hostname) || hs.find((h) => h.names && h.names.length);
  let name;
  if (named) name = label(named);
  else if (d.kind === 'self') name = 'This machine';
  else if (d.kind === 'gateway') name = 'Router';
  else name = v4.vendor ? v4.vendor + ' device' : primary;
  const maker = !v4.vendor && d.kind !== 'self' ? makerNote((hs.find((h) => h.mac) || {}).mac, '') : '';   // no OUI answer: say what the MAC shows
  const sub = [name.includes(primary) ? '' : primary, (named || d.kind === 'gateway') && v4.vendor ? v4.vendor : maker,
    d.port && d.port !== 'self' ? '\u21c4 ' + d.port : ''].filter(Boolean).join(' \u00b7 ');
  return { primary, label: name, sub };
}

// The exchanges a trace hop tells us about: `lan` = the address is on the exchange's peering LAN (solid),
// `likely` = the two networks meeting here are both members of an exchange near this hop (a hint only).
// `infra` is S.infra, `ixIdx(name)` maps an exchange name to its index, `km(a, b)` is great-circle km.
function hopIxsOf(h, infra, ixIdx, km) {
  const out = [];
  if (h.ix) out.push({ name: h.ix.name, i: ixIdx(h.ix.name), via: 'lan' });
  else if (h.ix_guess && infra && h.geo && h.geo.lat != null) {
    const near = h.ix_guess.map((n) => ixIdx(n)).filter((i) => i !== undefined)
      .map((i) => ({ i, km: km([h.geo.lon, h.geo.lat], [infra.ixps[i].lon, infra.ixps[i].lat]) }))
      .filter((c) => c.km < 400).sort((a, b) => a.km - b.km).slice(0, 2);
    for (const c of near) out.push({ name: infra.ixps[c.i].name, i: c.i, via: 'likely', km: Math.round(c.km) });
  }
  return out;
}

// Cables with an end near a place (cable-geo lines end at landing stations): [[name, km], ...] nearest first.
function cablesNearOf(segs, lon, lat, km, maxKm = 400, n = 12) {
  const best = new Map();
  for (const s of segs) for (const e of [s.a, s.b]) {
    const d = km([lon, lat], e);
    if (d <= maxKm && d < (best.get(s.name) ?? Infinity)) best.set(s.name, d);
  }
  return [...best].sort((a, b) => a[1] - b[1]).slice(0, n);
}

// Router locations from plain GeoIP are a weak hint (often the owner's registered address, or stale): pewpath
// marks every placed hop `geo_conf` "high" (a name, exchange, cloud range or hint chose it) or "low".
const GEO_GUESS_NOTE = 'GeoIP guess: router locations from GeoIP are often the owner\u2019s registered address or out of date';
const hopIsGuess = (h) => !!h && h.geo_conf === 'low';
// One dot stands for every router at that spot: it is a guess only when nothing there is confirmed.
const hopDotIsGuess = (routers) => routers.length > 0 && routers.every(hopIsGuess);
// Line style for the path segment between two points: a segment touching a guessed hop is dim and sparse.
// `a`/`b` are hops, or null/others for home and the target host (never guesses). `k` is the zoom.
function traceSegStyle(a, b, k) {
  return hopIsGuess(a) || hopIsGuess(b) ? { dash: [2 / k, 6 / k], alpha: 0.5 } : { dash: [4 / k, 3 / k], alpha: 1 };
}

// What the GeoIP databases consulted say about each other: `votes` is geo.geo_votes ([{db, lat, lon}, ...]),
// `km(a, b)` great-circle km between [lon, lat] points. '' with fewer than two databases.
function geoVotesNote(votes, km) {
  if (!votes || votes.length < 2) return '';
  let spread = 0;
  for (let i = 0; i < votes.length; i++) for (let j = i + 1; j < votes.length; j++)
    spread = Math.max(spread, km([votes[i].lon, votes[i].lat], [votes[j].lon, votes[j].lat]));
  return spread <= 300 ? `${votes.length} GeoIP databases agree`
    : `${votes.length} GeoIP databases disagree (${Math.round(spread)} km apart): not precise`;
}
// Note for a hop panel/tooltip by confidence; '' when it needs none (high, or unknown).
function geoConfNote(conf) {
  return conf === 'low' ? GEO_GUESS_NOTE
    : conf === 'medium' ? 'GeoIP, corroborated by other GeoIP databases or hops of the same network, but not by a router name' : '';
}
// The badge under a hop's place, saying what decided it: {text, title, cls} or null when it needs none. A place a site rule
// chose (Bell's interconnect metros: the path and the ping, not a lookup) is labelled as that, not as GeoIP, although its
// record started as a GeoIP one.
const PROBABLE_NOTE = 'unannounced address: probable metro area, not a precise location';
const hopProbable = (h) => !!(h && h.place && h.place.value && h.place.value.probable);
// The place text of a hop: the city, or for an unannounced address only "probably <city> area" (never a precise city).
function hopWhere(h) {
  const g = (h && h.geo) || {};
  if (hopProbable(h) && g.city) return `probably ${g.city} area`;
  return [g.city, g.cc].filter(Boolean).join(', ');
}
function hopSourceBadge(h) {
  const note = geoConfNote(h && h.geo_conf);
  if (!note) return null;
  const how = (h.place && h.place.how) || [];
  if (hopProbable(h)) return { text: 'probable area', title: `${PROBABLE_NOTE} (${how.join('; ')})`, cls: 'geo-guess rule probable' };
  if (h.place && h.place.value && h.place.value.via === 'asn') {
    return { text: 'site rule', title: how.join('; ') || 'placed by a rule for this network\u2019s sites', cls: 'geo-guess rule' };
  }
  return { text: h.geo_conf === 'low' ? 'GeoIP guess' : 'GeoIP ~', title: note, cls: 'geo-guess' };
}
// Note for the dot standing for these routers: the weakest case that holds for all of them ('' if any is high).
function hopDotNote(routers) {
  if (routers.length && routers.every(hopProbable)) return PROBABLE_NOTE;
  if (hopDotIsGuess(routers)) return geoConfNote('low');
  return routers.length && routers.every((r) => r.geo_conf === 'low' || r.geo_conf === 'medium') ? geoConfNote('medium') : '';
}
// Query suffix with the user's own home, for the server's round-trip-time bound on each hop. A guessed home
// (timezone, server's guess) is never sent: it would wrongly reject good hops.
const homeQuery = (homeSet, home) => homeSet && home ? `&lat=${home[1]}&lon=${home[0]}` : '';

// Place panel order: the list is busiest-first when opened, then stays put; newcomers at the same spot go last.
function placeOrder(ips, cluster) {
  for (const h of cluster) if (!ips.includes(h.ip)) ips.push(h.ip);
  return ips;
}

// Back button: every view the panel shows is remembered as a function that reopens it. Opening a view
// while the panel is up pushes the one on screen; back pops it; closing the panel forgets them all.
function createPanelNav(limit = 30) {
  return {
    stack: [], cur: null, back: false,
    view(reopen, panelOpen) {
      if (!this.back && this.cur && panelOpen) {
        this.stack.push(this.cur);
        if (this.stack.length > limit) this.stack.shift();
      }
      this.cur = reopen;
    },
    goBack() {   // reopen the previous view; false when there is none
      const prev = this.stack.pop(); if (!prev) return false;
      this.back = true;
      try { prev(); } finally { this.back = false; }
      return true;
    },
    reset() { this.stack.length = 0; this.cur = null; },
  };
}

// Badges under a host/hop title (built by pewpew/badges.py). Cautions first, then provider/cloud/network, then placement
// quality; de-duplicated by label; at most `cap` shown, the rest behind "+N". Pure.
const BADGE_RANK = { provider: 1, cloud: 2, network_type: 3, anonymizer: 3, exchange: 4, placement: 9 };
const CONF_RANK = { high: 0, medium: 1, low: 2 };
function orderBadges(badges, cap = 8) {
  const seen = new Map();
  for (const b of badges || []) {
    if (!b || !b.label) continue;
    const old = seen.get(b.label);
    if (!old || (CONF_RANK[b.confidence] ?? 3) < (CONF_RANK[old.confidence] ?? 3)) seen.set(b.label, b);
  }
  const rank = (b) => (b.tone === 'caution' && b.kind !== 'placement' ? 0 : BADGE_RANK[b.kind] ?? 6);
  const all = [...seen.values()].map((b, i) => [b, i]).sort((x, y) => rank(x[0]) - rank(y[0]) || x[1] - y[1]).map((x) => x[0]);
  return { shown: all.slice(0, cap), more: all.slice(cap), all };
}

// ---- cable landing areas (from /api/infra: landings [{id, name, lon, lat, cables: [ci]}], cable_info [{id, name, rfs, len, owners, ...}])
// A landing is a TOWN (TeleGeography's landing point), not a station building. Which cables land there is an approximation
// (a cable route's end near the point) unless the cable's info says `exact`.
const LANDING_MIN_K = 2.5;   // below this zoom the landing markers would only clutter the map
const landingVisible = (k) => k >= LANDING_MIN_K;
// Half-diagonal in px of a landing diamond at zoom k, before dividing by zs(k): small, a little larger when zoomed in.
const landingRadius = (k) => (k < 6 ? 2.6 : 3.4);
const cableUrl = (id) => `https://www.submarinecablemap.com/submarine-cable/${encodeURIComponent(id)}`;
const landingUrl = (id) => `https://www.submarinecablemap.com/landing-point/${encodeURIComponent(id)}`;
// The cables that land at a landing, as rows for the panel (newest RFS first, planned ones last, then by name).
function landingCables(infra, landing) {
  const rows = (landing.cables || []).map((ci) => infra.cable_info[ci]).filter(Boolean);
  return rows.slice().sort((a, b) => (a.planned ? 1 : 0) - (b.planned ? 1 : 0) || (b.rfs || 0) - (a.rfs || 0) || a.name.localeCompare(b.name));
}
// "RFS 2018 · 6,605 km · Meta, Microsoft" (what the source gave: nothing at all without cable details).
function cableFacts(c) {
  return [c.planned ? 'planned' : '', c.rfs ? 'RFS ' + c.rfs : '', c.len ? c.len.toLocaleString('en-US') + ' km' : '', c.owners || '']
    .filter(Boolean).join(' · ');
}
// Items of `list` ({lon, lat}) within maxKm of a place, nearest first: [{i, km}, ...]. `km(a, b)` is great-circle km.
function nearbyOf(list, lon, lat, km, maxKm = 50, n = 8) {
  const out = [];
  list.forEach((x, i) => { const d = km([lon, lat], [x.lon, x.lat]); if (d <= maxKm) out.push({ i, km: d }); });
  return out.sort((a, b) => a.km - b.km).slice(0, n);
}
// How old fetched data is: {text, stale}. `ts` and `now` in seconds; stale beyond `limitDays` (null ts: not loaded yet).
function dataAge(ts, now, limitDays) {
  if (!ts) return { text: 'not fetched yet', stale: true };
  const d = Math.max(0, Math.floor((now - ts) / 86400));
  return { text: d === 0 ? 'fetched today' : `fetched ${d} day${d === 1 ? '' : 's'} ago`, stale: d > limitDays };
}
// The note under a landing's cable list: says plainly that the link is a guess unless every listed cable is exact.
function landingNote(rows, matchKm = 5) {
  const guess = rows.some((c) => !c.exact);
  return guess ? `Approximate: cables whose route ends within ${matchKm} km of this landing area. Start pewpew with --cable-details for TeleGeography\u2019s exact list.`
    : 'Landing list from TeleGeography\u2019s per-cable data.';
}

// A polygon wound the wrong way means "everything except this shape" to d3, and fills the whole map with land colour.
// Some 10m world-atlas countries (the Maldives: a MultiPolygon of atolls) mix right and wrong windings, so test each
// polygon on its own. `area` is d3.geoArea (steradians) on a Polygon geometry: more than a hemisphere (2*pi) means
// the rings are inside out, so reverse them. Returns the feature unchanged when nothing needs it.
function unflipFeature(f, area) {
  const g = f.geometry;
  if (!g || (g.type !== 'Polygon' && g.type !== 'MultiPolygon')) return f;
  let changed = false;
  const fix = (rings) => {
    if (area({ type: 'Polygon', coordinates: rings }) <= 2 * Math.PI) return rings;
    changed = true;
    return rings.map((r) => r.slice().reverse());
  };
  const coords = g.type === 'Polygon' ? fix(g.coordinates) : g.coordinates.map(fix);
  return changed ? { ...f, geometry: { type: g.type, coordinates: coords } } : f;
}

// "40.74, -74.17" (latitude, longitude) for a [lon, lat] point: the one coordinate format every panel uses.
function coordsHtml(ll) {
  if (!ll || ll[0] == null || ll[1] == null || Number.isNaN(+ll[0]) || Number.isNaN(+ll[1])) return '';
  return `<div class="sub coords" title="latitude, longitude">${(+ll[1]).toFixed(2)}, ${(+ll[0]).toFixed(2)}</div>`;
}
// One layout for every panel, so the panels look and behave alike. `m`: {title, tag, sub, badges, sections, foot}.
// sections: {h, kv: [[key, valueHtml]]} | {h, table: {head: [text], rows: [{cls, attrs, cells: [html]}]}} | {h, chips: [{text, attrs}]}
// | {note, cls} | {html}. Text goes through `esc`; `badges`, kv values, table cells and `html` are HTML the caller escaped.
function panelHtml(m, esc) {
  const tags = [].concat(m.tag || []).filter(Boolean);   // one tag, or several (what a node is)
  const out = m.title === undefined && !tags.length ? [] : [`<h2>${esc(m.title || '')}${tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</h2>`];   // a section list with no title (an embedded block) has no heading
  if (m.sub) out.push(`<div class="sub">${esc(m.sub)}</div>`);
  if (m.at) out.push(coordsHtml(m.at));   // [lon, lat] of the thing
  if (m.badges) out.push(m.badges);
  for (const s of m.sections || []) {
    if (!s) continue;
    if (s.h) out.push(`<h3>${esc(s.h)}</h3>`);
    if (s.kv) out.push(`<dl class="kv">${s.kv.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`);
    if (s.table) {
      const head = s.table.head ? `<tr>${s.table.head.map((t) => `<th>${esc(t)}</th>`).join('')}</tr>` : '';
      out.push(`<table class="hops">${head}${s.table.rows.map((r) => `<tr${r.cls ? ` class="${esc(r.cls)}"` : ''}${r.attrs || ''}>${r.cells.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`);
    }
    if (s.chips) out.push(`<div class="chips">${s.chips.map((c) => `<span class="chip"${c.attrs || ''}>${esc(c.text)}</span>`).join('')}</div>`);
    if (s.note) out.push(`<div class="note${s.cls ? ' ' + esc(s.cls) : ''}">${esc(s.note)}</div>`);
    if (s.html) out.push(s.html);
  }
  if (m.foot) out.push(`<div class="note">${esc(m.foot)}</div>`);
  return out.join('\n');
}

// The header every pane shares (js/panel-head.js): {title, tags, sub} -> clean text and its inner HTML. The title is one line (white space
// collapsed, "Details" when a pane gave none); tags are the little type chips (host, hop, network ...), without duplicates; sub is optional.
function paneHeaderParts(p) {
  const clean = (x) => String(x == null ? '' : x).replace(/\s+/g, ' ').trim();
  const title = clean(p && p.title) || 'Details', tags = [...new Set([].concat((p && p.tags) || []).map(clean).filter(Boolean))], sub = clean(p && p.sub);
  return { title, tags, sub, tip: [title, ...tags, sub].filter(Boolean).join(' · ') };
}
function paneHeaderHtml(p, esc) {
  const h = paneHeaderParts(p);
  return `<h2 class="pt" title="${esc(h.tip)}">${esc(h.title)}</h2>` + (h.tags.length || h.sub ? `<div class="pm">${h.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}${h.sub ? `<span class="sub" title="${esc(h.sub)}">${esc(h.sub)}</span>` : ''}</div>` : '');
}
// ---- node panel summary: the same few rows for every address, whatever it is (destination, router, exchange port)
// What a node is. f: {local: kind of a LAN device, traffic: it exchanged packets with us, router: seen on a traceroute,
// paths: other hosts' saved paths that cross it, ix: the exchange whose peering LAN holds the address, pop, anycast, edge}.
function nodeRoles(f) {
  const out = [];
  if (f.local) out.push(f.local);
  else if (f.traffic) out.push('destination');
  if (f.paths > 0 || (f.router && !f.traffic)) out.push('hop');
  if (f.ix) out.push(`${out.pop() || 'port'} at ${f.ix} (exchange)`);   // a member's router port on the peering LAN: the exchange itself is never a hop
  if (f.pop) out.push('CDN PoP'); else if (f.anycast) out.push('anycast'); else if (f.edge) out.push('edge');
  return out.length ? out : ['node'];
}
// Reply times of this node on saved paths (one per path), and a ping when there is one.
function latencyText(rtts, pingMs) {
  const ms = (v) => (v < 10 ? v.toFixed(1) : String(Math.round(v)));
  const parts = [];
  if (rtts.length === 1) parts.push(`${ms(rtts[0])} ms · 1 path`);
  else if (rtts.length) parts.push(`avg ${ms(rtts.reduce((a, b) => a + b, 0) / rtts.length)} ms · ${ms(Math.min(...rtts))}–${ms(Math.max(...rtts))} · ${rtts.length} paths`);
  if (pingMs != null) parts.push(`ping ${ms(pingMs)} ms`);
  return parts.join(' · ') || 'not measured';
}
// kv rows for panelHtml. n: {ip, remote, where, how: [labels], paths, bytes: 'formatted' or null,
// rtts, pingMs, provider, providerHow}. Values come back escaped.
// A port the way a list shows it: a lock when everything seen on it was encrypted, an exclamation mark when any of it was
// in the clear, a question mark when we cannot tell. ports: [[port, packets, state], ...]; name(port) is its service name.
function portChips(ports, esc, name = () => '', max = 4) {
  const glyph = { enc: ['🔒', 'encrypted'], plain: ['❗', 'seen in the clear'], unk: ['❓', 'encryption unknown'] };
  return (ports || []).slice(0, max).map(([port, n, state]) => {
    const [g, what] = glyph[state] || glyph.unk, nm = name(port);
    return `<span class="port" title="${esc(`${what} · ${Number(n).toLocaleString('en-US')} packets`)}">${g} ${esc(port)}${nm ? ' ' + esc(nm) : ''}</span>`;
  }).join(' ');
}
// A program name for people: helper processes carry the app's name plus a suffix ("Google Chrome Helper (Renderer)").
function appName(name) {
  return String(name || '').replace(/\s+Helper\b.*$/, '').replace(/\.exe$/i, '').trim();
}
// The "likely app" guess for a host, worded as a guess. apps: [{name, count, last}], busiest first. Helpers of one app merge.
// Only this machine's own connections can be attributed, and short-lived ones are missed: the tooltip says so.
function appChips(apps, esc, max = 3, now = Date.now() / 1000) {
  const merged = new Map();
  for (const a of apps || []) {
    const n = appName(a.name);
    if (!n) continue;
    const m = merged.get(n) || { n, count: 0, last: 0 };
    m.count += a.count || 0;
    m.last = Math.max(m.last, a.last || 0);
    merged.set(n, m);
  }
  const list = [...merged.values()].sort((a, b) => b.count - a.count);
  if (!list.length) return '';
  const rest = list.slice(1, max), more = list.length - 1 - rest.length;
  const text = `probably ${list[0].n}${rest.length ? ` (also ${rest.map((x) => x.n).join(', ')}${more > 0 ? ` +${more}` : ''})` : ''}`;
  const seen = list.map((x) => `${x.n}: ${x.count.toLocaleString('en-US')} packets${x.last ? `, last ${agoShort(now - x.last)}` : ''}`).join('\n');
  const tip = `${seen}\nA guess from this machine's own socket table, matched to this host's address and ports. Only this machine's connections can be attributed; short-lived connections and unconnected UDP are missed. Kept in memory only.`;
  return `<span class="app" title="${esc(tip)}">${esc(text)}</span>`;
}
// The loading banner: shown while the page is young, no packet has moved lately and the traceroute backlog is
// well above what the workers can chew through (more than twice their number). Returns the text, or null.
const LOADING_MAX_S = 300, LOADING_BACKLOG_X = 2;
function loadingBanner({ backlog, workers, recentPackets, sinceLoad }) {
  if (!(backlog > LOADING_BACKLOG_X * Math.max(1, workers || 0)) || recentPackets > 0 || !(sinceLoad < LOADING_MAX_S)) return null;
  return `Loading route data… ${backlog.toLocaleString('en-US')} traces queued; packets will appear as routes resolve`;
}
// How long ago, short: seconds → "5s ago", "12m ago", "3h ago", "2d ago". Null or a future time gives "just now".
function agoShort(sec) {
  if (sec == null || !Number.isFinite(sec) || sec < 2) return 'just now';
  if (sec < 90) return `${Math.round(sec)}s ago`;
  if (sec < 5400) return `${Math.round(sec / 60)}m ago`;
  if (sec < 172800) return `${Math.round(sec / 3600)}h ago`;
  return `${Math.round(sec / 86400)}d ago`;
}
// Which geo source produced a location, from the server's fields (geo_src_name, geo_src_kind 'live' | 'cached-live' | 'file',
// geo_src_age in seconds, geo_votes [{source, kind, age, lat, lon, city, radius, chosen}]), found on a host, a hop or its geo.
// null when the server did not say.
function geoSrcOf(x) {
  const g = (x && x.geo) || {}, pick = (k) => (x && x[k] != null ? x[k] : g[k]);
  const name = pick('geo_src_name');
  return name ? { name: String(name), kind: pick('geo_src_kind') || '', age: pick('geo_src_age'), votes: pick('geo_votes') || [] } : null;
}
// How old a database file is, in words: "built 12 days ago", "built 14 months ago", "built 2 years ago".
function builtAgo(sec) {
  if (sec == null || !Number.isFinite(sec)) return '';
  const d = sec / 86400;
  if (d < 2) return 'built today';
  if (d < 60) return `built ${Math.round(d)} days ago`;
  if (d < 730) return `built ${Math.round(d / 30.4)} months ago`;
  return `built ${Math.round(d / 365)} years ago`;
}
// The source line: {text: "IPinfo API \u00b7 live \u00b7 2d ago" | "GeoLite2-City \u00b7 built 14 months ago", tone: 'stale' | 'ok'}; a database file
// older than a year is stale. An unknown kind is just the name.
function geoSourceInfo(s) {
  const when = s.kind === 'file' ? builtAgo(s.age) : s.age != null ? agoShort(s.age) : '';
  const kind = { live: 'live', 'cached-live': 'cached' }[s.kind] || '';
  return { text: [s.name, kind, when].filter(Boolean).join(' \u00b7 '), tone: s.kind === 'file' && s.age != null && s.age > 365 * 86400 ? 'stale' : 'ok' };
}
// How one vote's answer is dated: "live, 2d" (an API answer just fetched), "cached, 3h", "built 14 months ago" (a database file).
function voteWhen(v) {
  if (v.kind === 'file') return builtAgo(v.age);
  const a = v.age != null ? agoShort(v.age).replace(' ago', '') : '';
  return [{ live: 'live', 'cached-live': 'cached' }[v.kind] || '', a].filter(Boolean).join(', ');
}
// Every source's vote, the chosen one first, then by distance from the chosen fix: [{source, when, city, cc, lat, lon, radius, km, chosen}].
// km(a, b) is great-circle km (0 for the chosen one). Points that are not real places (the placeholder, 0,0) keep no distance.
function geoVoteRows(votes, km) {
  const chosen = (votes || []).find((v) => v.chosen) || null, first = chosen || (votes || [])[0] || null;
  return (votes || []).map((v) => ({ source: String(v.source || v.label || v.db || '?'), shortName: shortSource(v), when: voteWhen(v), city: v.city || '', cc: v.cc || '', lat: v.lat, lon: v.lon,
    radius: v.radius === '' || v.radius == null ? null : +v.radius, assumed: !!v.radius_assumed, chosen: v === chosen,
    km: first && v !== first && v.lat != null && first.lat != null ? Math.round(km([first.lon, first.lat], [v.lon, v.lat])) : 0 }))
    .sort((a, b) => (b.chosen - a.chosen) || a.km - b.km);
}
// How far apart the sources are: the greatest distance between any two votes, in km (0 with fewer than two).
function geoSpread(votes, km) {
  let m = 0; const v = (votes || []).filter((x) => x.lat != null);
  for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) m = Math.max(m, km([v[i].lon, v[i].lat], [v[j].lon, v[j].lat]));
  return Math.round(m);
}
const GEO_AGREE_KM = 300;   // the same as AGREE_KM in geo.py: closer than this the sources agree
// A source's name for a table cell: "GeoLite2 City" for GeoLite2-City.mmdb, "IPinfo API \u00b7 live" for the API answer, a file's name otherwise.
function shortSource(v) {
  const name = String(v.source || v.label || v.db || '?').replace(/\.mmdb$/i, '').replace(/[-_]+/g, ' ').trim();
  return v.kind === 'live' || v.kind === 'cached-live' ? `${name} \u00b7 ${v.kind === 'live' ? 'live' : 'cached'}` : name;
}
// Whether a collapsible section is open: `memory` maps its name to the last choice (kept across re-renders, panels and reloads);
// a section nobody has touched takes `dflt`.
const sectionOpen = (memory, name, dflt = false) => (memory && name in memory ? !!memory[name] : dflt);
function setSectionOpen(memory, name, open) { memory[name] = !!open; return memory; }
// One-line summary for the GeoIP header, readable while it is closed: "2 sources \u00b7 agree", "disagree by 2,113 km", "IPinfo API".
function geoSummary(s, votes, km) {
  const n = (votes || []).filter((v) => v.lat != null).length, spread = geoSpread(votes, km);
  if (n > 1) return spread > GEO_AGREE_KM ? { text: `${n} sources \u00b7 disagree by ${spread.toLocaleString('en-US')} km`, caution: true } : { text: `${n} sources \u00b7 agree`, caution: false };
  const info = s ? geoSourceInfo(s) : null;
  return { text: n === 1 && votes[0] ? shortSource(votes[0]) : info ? info.text : '', caution: !!info && info.tone === 'stale' };
}
// The GeoIP section: a collapsible block (closed unless `open`), its summary the source count and whether they agree, then the
// location source line, a table with one row per source (Source, Place, Fix, Radius, \u0394 from the used fix), a caution line when they
// disagree by more than 300 km, and what finally placed the host. '' when the server gave no source and no votes. x: a host, hop or
// geo; all text escaped. The <details> carries data-sect="geoip" so the page can remember whether the user opened it.
function geoSourceHtml(x, km, esc, open = false) {
  const s = geoSrcOf(x), g = (x && x.geo) || {}, votes = (x && x.geo_votes) || g.geo_votes || [];
  if (!s && !votes.length) return '';
  const info = s ? geoSourceInfo(s) : null, rows = geoVoteRows(votes, km), spread = geoSpread(votes, km), far = spread > GEO_AGREE_KM, sum = geoSummary(s, votes, km);
  const stale = info && info.tone === 'stale' ? ' <span class="tag geo-guess" title="a database file this old can be wrong about where networks are now">old database</span>' : '';
  const num = (c) => `<td class="num">${c}</td>`;
  const body = rows.length ? '<table class="hops geo-tbl"><tr><th>Source</th><th>Place</th><th>Fix</th><th>Radius</th><th title="distance from the fix that was used, in km">\u0394 used</th></tr>' +
    rows.map((r) => `<tr class="${r.chosen ? 'geo-used' : r.km > GEO_AGREE_KM ? 'geo-far' : ''}"><td title="${esc(r.when)}">${esc(r.shortName)}${r.when ? `<div class="note">${esc(r.when)}</div>` : ''}</td>` +
      `<td>${r.lat == null ? '<span class="note">no answer</span>' : esc([r.city, r.cc].filter(Boolean).join(', '))}</td>` +
      num(r.lat != null ? esc(r.lat.toFixed(2) + ', ' + r.lon.toFixed(2)) : '') + num(r.radius != null ? esc(r.radius + ' km') + (r.assumed ? ' <span class="note" title="IPinfo gives no radius; this is our default for a city-level fix">assumed</span>' : '') : '') +
      num(r.chosen ? 'used' : r.lat != null ? esc(r.km.toLocaleString('en-US') + ' km') : '') + '</tr>').join('') + '</table>' : '';
  const src = s ? `<div class="note">location source: ${esc(info.text)}${stale}</div>` : '';
  const warn = far ? `<div class="note guess">databases disagree by ${esc(spread.toLocaleString('en-US'))} km</div>` : '';
  const ruled = s && s.kind === 'rule', final = s ? `<div class="note">placed by ${esc(s.name)}${ruled && rows.length ? ': the databases above were ignored' : ''}</div>` : '';
  return `<details class="geo-sect" data-sect="geoip"${open ? ' open' : ''}><summary><b>GeoIP</b> <span class="note${sum.caution ? ' guess' : ''}">${esc(sum.text)}</span></summary>${src}${body}${warn}${final}</details>`;
}
// A placement sentence boiled down to its source, for a crowded line: "name: New York (hint: Hurricane Electric site code)"
// is "hint", "name: Frankfurt (IATA code)" is "IATA code", "GeoIP: ..." is "GeoIP", "IX: ..." is "exchange".
function locSource(how) {
  const s = String(how || '');
  const m = /^name: .*\((.*)\)$/.exec(s);
  if (m) return m[1].startsWith('hint') ? 'hint' : m[1];
  if (/^GeoIP/.test(s)) return 'GeoIP';
  if (/^IX/.test(s)) return 'exchange';
  if (/^registry/i.test(s)) return 'registry';
  return s.split(/[:(]/)[0].trim() || 'unplaced';
}
// A city's airport codes as badge text: [IATA, ICAO] with the empty ones left out. city: an /api/cities row [name, lon, lat, iata, icao].
const airportCodes = (city) => (city ? [city[3], city[4]].filter(Boolean) : []);
// Badges for the packet and protocol types seen with a host: [[name, packets], ...] busiest first, the top few.
function protoBadges(protos, esc, max = 6) {
  const rows = (protos || []).filter((p) => p && p[1] > 0).slice(0, max);
  return rows.length ? `<div class="bdgs" role="group" aria-label="Protocols seen">${rows.map(([name, n]) =>
    `<span class="bdg proto" title="${esc(Number(n).toLocaleString('en-US'))} packets">${esc(name)}</span>`).join('')}</div>` : '';
}
function nodeSummary(n, esc) {
  const rows = [['IP', `<span class="ip">${esc(n.ip)}</span>`]];
  if (n.remote) {
    const how = (n.how || []).join(' · ');   // what it is (destination, hop...) is a badge by the name, not a row
    rows.push(['location', `${esc(n.where || 'unknown')} <span class="note">(${esc(how || 'not placed yet')})</span>`]);
  }
  if (n.remote) {
    rows.push(['through it', esc(n.paths ? `${n.paths} other path${n.paths === 1 ? '' : 's'}${n.bytes ? ' · ' + n.bytes : ''}` : 'no other traffic seen')]);
    rows.push(['latency', esc(latencyText(n.rtts || [], n.pingMs))]);
    if (n.provider) rows.push([n.providerKey || 'provider', `<span title="${esc(n.providerHow || '')}">${esc(n.provider)}</span>`]);
  }
  return rows;
}

// ---- route bundles: the routers of one network in one city, seen across all saved traceroutes. Leaving a house, a dozen
// routers of the same ISP in the same city read as one way out, so they are listed (and counted) together.
// routes: Map ip -> {hops: [[{ip, ttl, asn, as_name, city, cc, rtt, private}]]}. Returns {isp, bundles}: `isp` is the home
// network, the ASN of the first public router most routes cross (null with no routes), and `bundles` lists, first hops first,
// {key, asn, as_name, city, cc, routers: Map, dests: Set, ttlMin, ttlMax, rttMin, rttMax, isp}.
function bundleRoutes(routes) {
  const out = new Map(), firsts = new Map();
  for (const [dest, v] of routes) {
    let first = true;
    for (const g of (v && v.hops) || []) for (const h of g || []) {
      if (!h || !h.ip || h.private || !h.asn || h.ip === dest) continue;   // the last hop is the destination, not a router
      if (first) { firsts.set(h.asn, (firsts.get(h.asn) || 0) + 1); first = false; }
      const key = `${h.asn}|${h.city || ''}|${h.cc || ''}`;
      let b = out.get(key);
      if (!b) { b = { key, asn: h.asn, as_name: h.as_name || '', city: h.city || '', cc: h.cc || '', routers: new Map(), dests: new Set(),
        ttlMin: Infinity, ttlMax: -Infinity, rttMin: Infinity, rttMax: -Infinity, isp: false }; out.set(key, b); }
      b.routers.set(h.ip, h); b.dests.add(dest);
      if (h.ttl != null) { b.ttlMin = Math.min(b.ttlMin, h.ttl); b.ttlMax = Math.max(b.ttlMax, h.ttl); }
      if (h.rtt != null) { b.rttMin = Math.min(b.rttMin, h.rtt); b.rttMax = Math.max(b.rttMax, h.rtt); }
    }
  }
  let isp = null, best = 0;
  for (const [asn, n] of firsts) if (n > best) { best = n; isp = asn; }
  const bundles = [...out.values()].map((b) => ({ ...b, isp: b.asn === isp,
    ttlMin: Number.isFinite(b.ttlMin) ? b.ttlMin : null, ttlMax: Number.isFinite(b.ttlMax) ? b.ttlMax : null,
    rttMin: Number.isFinite(b.rttMin) ? b.rttMin : null, rttMax: Number.isFinite(b.rttMax) ? b.rttMax : null }));
  bundles.sort((a, b) => (b.isp - a.isp) || ((a.ttlMin ?? 99) - (b.ttlMin ?? 99)) || (b.dests.size - a.dests.size));
  return { isp, bundles };
}
// ---- observed backbone routes: edges inferred from saved traceroutes (not physical fibre paths)
const llKey = (ll) => (+ll[0]).toFixed(1) + ',' + (+ll[1]).toFixed(1);
// Great-circle midpoint of two [lon, lat] points (pure; the map's own interpolation gives the same spot).
function greatCircleMid(a, b) {
  const r = Math.PI / 180, vec = ([lo, la]) => [Math.cos(la * r) * Math.cos(lo * r), Math.cos(la * r) * Math.sin(lo * r), Math.sin(la * r)];
  const p = vec(a), q = vec(b), m = [p[0] + q[0], p[1] + q[1], p[2] + q[2]], n = Math.hypot(m[0], m[1], m[2]);
  if (n < 1e-9) return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];   // antipodal: any point on the circle will do
  return [Math.atan2(m[1], m[0]) / r, Math.asin(Math.max(-1, Math.min(1, m[2] / n))) / r];
}
// The network of a hop group: its first hop with an AS number (private hops never count), or null.
const groupNet = (g) => (g || []).find((h) => h && h.asn && !h.private) || null;
const groupLocated = (g) => (g || []).some((h) => h && !h.private);
// Aggregate edges from saved traceroutes. `routes` is S.routes (Map or entries): {path: [[lon, lat]...], hops: [[hop...]...]}
// with hops[i] the hop group at path[i]. An edge joins two consecutive located points in different places (further
// apart than `minKm`), keyed by the network (ASN) of the hop at the far end (else the near end). Hops without a network,
// private hops and unplaced points are skipped. Each route counts once per edge. `km(a, b)` is great-circle km.
// Result: Map key -> {key, asn, as_name, a, b, n, dests: Set, km, mid, ha, hb, sideA, sideB}. `ha`/`hb` are the routers at each
// end; `sideA`/`sideB` are the routers seen just beyond each end (Map ip -> {hop, n}), the observed routing peers.
function backboneEdges(routes, km, minKm = 30) {
  const edges = new Map(), entries = routes instanceof Map ? routes.entries() : routes;
  for (const [dest, v] of entries) {
    const path = (v && v.path) || [], hops = (v && v.hops) || [], seen = new Set(), seenTr = new Set();
    // trunk position: not the route's first placed point, nor the last one when the destination is near it
    const located = path.map((ll, i) => (ll && ll[0] != null && ll[1] != null && groupLocated(hops[i]) ? i : -1)).filter((i) => i >= 0);
    const firstI = located[0], lastI = located[located.length - 1], tail = (v && v.tail) || 0, dnet = (v && v.dasn) || dest;
    let prev = -1;
    for (let i = 0; i < path.length; i++) {
      const ll = path[i];
      if (!ll || ll[0] == null || ll[1] == null || !groupLocated(hops[i])) continue;
      if (prev >= 0) {
        const pl = path[prev];
        const net = groupNet(hops[i]) || groupNet(hops[prev]);
        if (net && llKey(pl) !== llKey(ll) && km(pl, ll) > minKm) {
          const flip = llKey(pl) > llKey(ll), a = flip ? ll : pl, b = flip ? pl : ll, ia = flip ? i : prev, ib = flip ? prev : i;
          const key = net.asn + '|' + llKey(a) + '|' + llKey(b);
          let e = edges.get(key);
          if (!e) edges.set(key, e = { key, asn: net.asn, as_name: net.as_name || '', a, b, n: 0, dests: new Set(), km: km(a, b),
            mid: greatCircleMid(a, b), ha: new Map(), hb: new Map(), sideA: new Map(), sideB: new Map(),
            tr: { dests: new Set(), dnets: new Set(), ttls: [] } });
          if (!seen.has(key)) {
            seen.add(key); e.n++; e.dests.add(dest);
            const ttl = Math.min(...(hops[prev] || []).map((h) => h && h.ttl).filter(Number.isFinite));
            if (prev !== firstI && !(i === lastI && tail <= TRUNK_TAIL) && !(ttl < TRUNK_MIN_TTL) && !seenTr.has(key)) {
              seenTr.add(key); e.tr.dests.add(dest); e.tr.dnets.add(dnet); if (Number.isFinite(ttl)) e.tr.ttls.push(ttl);
            }
            const note = (m, g) => { for (const h of g || []) if (h && h.ip && !h.private) { const x = m.get(h.ip) || { hop: h, n: 0 }; x.n++; m.set(h.ip, x); } };
            // beyond an end = the previous/next group in the route's own order, whichever end that is
            const lo = Math.min(ia, ib), hi = Math.max(ia, ib), first = flip ? 'B' : 'A';
            note(e.ha, hops[ia]); note(e.hb, hops[ib]);
            note(first === 'A' ? e.sideA : e.sideB, hops[lo - 1]);
            note(first === 'A' ? e.sideB : e.sideA, hops[hi + 1]);
          }
        }
      }
      prev = i;
    }
  }
  return edges;
}
// Look of an edge by how many routes use it, `max` being the busiest edge: {w: line width px, alpha}.
function backboneStyle(n, max) {
  const t = max > 1 ? Math.log(n) / Math.log(max) : 0;
  return { w: 0.4 + 0.9 * t, alpha: 0.18 + 0.3 * t };   // thin and faint: a backdrop under the busy routes
}
// ---- trunk routes: the busiest middle place-pairs. Built on backboneEdges: its per-network edges are summed per pair of
// places, counting only routes that cross the pair away from their start and, when the destination is near, away from their end.
const TRUNK_MIN = 3;       // a trunk needs routes to this many different destination networks (2 with "show all edges")
const TRUNK_MIN_TTL = 4;   // the near end must be at least this many hops out
const TRUNK_TAIL = 3;      // an edge ending at the last placed point with this few hops after it is the destination's own
// edges: the Map from backboneEdges. Result, busiest first: {key, a, b, km, mid, paths, dnets, nets: [{asn, as_name, n}] busiest
// first, top: key of the busiest network's edge (the one a click selects), ttlMin, ttlMed, ttlMax}.
function trunkEdges(edges, min = TRUNK_MIN) {
  const by = new Map();
  for (const e of edges.values()) {
    if (!e.tr || !e.tr.dests.size) continue;
    const k = llKey(e.a) + '|' + llKey(e.b);
    let t = by.get(k);
    if (!t) by.set(k, t = { key: k, a: e.a, b: e.b, km: e.km, mid: e.mid, dests: new Set(), dnets: new Set(), nets: [], ttls: [], top: e.key, topN: 0 });
    for (const d of e.tr.dests) t.dests.add(d);
    for (const d of e.tr.dnets) t.dnets.add(d);
    t.ttls.push(...e.tr.ttls);
    t.nets.push({ asn: e.asn, as_name: e.as_name, n: e.tr.dests.size });
    if (e.tr.dests.size > t.topN) { t.topN = e.tr.dests.size; t.top = e.key; }
  }
  const out = [];
  for (const t of by.values()) {
    if (t.dnets.size < min) continue;
    const ttls = t.ttls.sort((x, y) => x - y);
    out.push({ key: t.key, a: t.a, b: t.b, km: t.km, mid: t.mid, paths: t.dests.size, dnets: t.dnets.size, top: t.top,
      nets: t.nets.sort((x, y) => y.n - x.n), ttlMin: ttls[0], ttlMed: ttls[ttls.length >> 1], ttlMax: ttls[ttls.length - 1] });
  }
  return out.sort((x, y) => y.paths - x.paths || y.dnets - x.dnets);
}
// Look of a trunk by how many routes use it, `max` being the busiest: {w, alpha}. Thicker and brighter than any backbone edge.
function trunkStyle(n, max) {
  const t = max > 1 ? Math.log(n) / Math.log(max) : 1;
  return { w: 2.6 + 2 * t, alpha: 0.86 + 0.14 * t };
}
// Peers of an edge as rows grouped by network: [{asn, as_name, n, routers}] busiest first, from a sideA/sideB map.
const ttlText = (r) => !r ? '' : r[0] === r[1] ? String(r[0]) : `${r[0]}\u2013${r[1]}`;
function peerNetworks(side) {
  const by = new Map();
  for (const { hop, n } of side.values()) {
    const k = hop.asn || 0, e = by.get(k) || { asn: hop.asn || null, as_name: hop.as_name || '', n: 0, routers: [] };
    e.n += n; e.routers.push({ hop, n }); by.set(k, e);
  }
  for (const e of by.values()) e.routers.sort((x, y) => y.n - x.n);
  return [...by.values()].sort((x, y) => y.n - x.n);
}

// The node of the home graph under a pointer, for dragging: the nearest of `nodes` (those with a position) within `px`
// screen pixels at zoom `k`, world position (wx, wy). Null when none.
function nodeAt(nodes, wx, wy, k, px = 16) {
  let best = null, bd = px / Math.max(1, k);
  for (const d of nodes) {
    if (d.x == null) continue;
    const dd = Math.hypot(wx - d.x, wy - d.y);
    if (dd < bd) { bd = dd; best = d; }
  }
  return best;
}

// ---- hover/click on saved routes. polys: [{ip, pts: [[x,y,visible],...], seen}] already projected to the pointer's
// coordinate space. Returns the routes whose line passes within `tol` of (px, py), nearest first; routes within `eps` of
// the nearest one (a shared stretch) count as a bundle, ordered most recently heard from first. {best, group} or null.
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
function routesNear(polys, px, py, tol, eps = tol / 4) {
  const hits = [];
  for (const r of polys) {
    let d = Infinity, at = 0;
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1], b = r.pts[i];
      if (a[2] && b[2]) { const x = segDist(px, py, a[0], a[1], b[0], b[1]); if (x < d) { d = x; at = i; } }
    }
    if (d <= tol) hits.push({ ip: r.ip, d, seen: r.seen || 0, at });   // at: the sample segment nearest the pointer
  }
  if (!hits.length) return null;
  hits.sort((a, b) => a.d - b.d);
  const group = hits.filter((h) => h.d - hits[0].d <= eps).sort((a, b) => b.seen - a.seen || a.d - b.d);
  return { best: group[0], group };
}
// ---- where a thing may be drawn. A host with no known place sits at UNLOCATED (a spot in the south Pacific) only so that it has
// coordinates; it must never be drawn, hit-tested, linked, pinged or animated. isDrawable(ll) is false for no coordinates and for
// that placeholder (or anything within half a degree of it), isPlaced(h) for a host that is not marked unknown and has a drawable ll.
const UNLOCATED = [-128, -52];
const nearLL = (ll, at) => Math.abs(ll[0] - at[0]) < 0.5 && Math.abs(ll[1] - at[1]) < 0.5;
const isDrawable = (ll) => Array.isArray(ll) && Number.isFinite(ll[0]) && Number.isFinite(ll[1]) && !nearLL(ll, UNLOCATED) && !nearLL(ll, [0, 0]);   // [0, 0] is what a missing coordinate becomes
// A fading packet must not stop over open water: cut its path back to the last point on land (onLand(ll) says so). null when no
// point past home is on land. pts[0] is home.
function trimToLand(pts, onLand) {
  let last = -1;
  for (let i = 1; i < pts.length; i++) if (onLand(pts[i])) last = i;
  return last < 1 ? null : pts.slice(0, last + 1);
}
const isPlaced = (h) => !!h && !h.unknown && isDrawable(h.ll);
// The part of a saved route that is known: home, then every placed hop in order (never the placeholder), or null when no hop
// was placed. A packet to a host with no place of its own travels this far and fades out there.
const knownPath = (home, v) => {
  const pts = [home, ...((v && (v.full || v.path)) || []).filter(isDrawable)];
  return pts.length > 1 ? pts : null;
};
// The line a packet to host `h` follows from `home`. v: its saved route (or null). A host with a place: the placed hops of the route
// in order, bridged where hops are missing by straight great-circle segments, ending at the host's own dot; with no route, or no
// placed hop, just home -> host. A host with no place of its own is never an end: the packet goes as far as the route is known and
// fades there (null when no hop was placed). Returns {pts, kind: 'route'|'direct'|'fade'} or null.
const packetPath = (home, v, h) => {
  const known = knownPath(home, v);
  if (!isPlaced(h)) return known ? { pts: known, kind: 'fade' } : null;
  const pts = known ? known.slice() : [home], last = pts[pts.length - 1];
  if (Math.hypot((last[0] - h.ll[0]) * Math.cos(h.ll[1] * Math.PI / 180), last[1] - h.ll[1]) > 0.25) pts.push(h.ll);
  return { pts, kind: pts.length > 2 ? 'route' : 'direct' };
};
// Fog: where a saved route has hops that did not reply (or whose place is unknown) between two placed ones, or a missing tail up to
// the destination, the line there is only a bridge. How much of it is fog depends on what is known:
//   - a middle gap: the whole segment between the two placed dots is the missing part; its density grows with the hops missing there;
//   - a tail: many traces never finish (every hop past some point is blank), so the hop count says little. When the destination's own
//     round-trip time and the last placed hop's are known, the extra time bounds how far the unseen part can reach (light in fibre:
//     FIBRE_KM_PER_RTT_MS, pewpath's FIBER_KM_PER_MS of 200 one way over half a round trip), and that share of the great-circle line
//     from the last placed hop is fog; the rest is only a faint dashed bridge. Without a direct time it falls back to the hop count,
//     fainter, because that is a guess. When the host's hop count is estimated from the TTL of its packets (est, hopest.py) that comes first:
//     the hops between the last answer and the estimate are the unseen share, and the round trip is the fallback.
const FIBRE_KM_PER_RTT_MS = 100;
const kmLL = (a, b) => { const r = Math.PI / 180, dl = (b[0] - a[0]) * r, dp = (b[1] - a[1]) * r, x = Math.sin(dp / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dl / 2) ** 2; return 12742 * Math.asin(Math.min(1, Math.sqrt(x))); };
// {frac: how much of the segment from its start is fog (0..1), conf: how sure (0..1, the fog's strength), how: words for the tooltip}.
// n: hops missing (null: not known), tail: the segment runs to the destination, lastRtt / destRtt: ms at the last placed hop and
// measured to the destination (null: not known), lastTtl: hop number of the last placed hop, km: length of the segment.
function fogSpan({ n = null, tail = false, lastRtt = null, destRtt = null, lastTtl = null, km = 0, est = null }) {
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x)), ms = (v) => (v < 10 ? v.toFixed(1) : String(Math.round(v)));
  if (!tail) return { frac: 1, conf: clamp(0.5 + 0.1 * (n || 1), 0.5, 1), how: n ? `${n} hop${n === 1 ? '' : 's'} did not reply here` : 'some hops did not reply here' };
  if (est != null && lastTtl != null && est > lastTtl) {   // the passive hop-count estimate says how many hops lie beyond the last answer: the share of the way that is unseen
    const miss = est - lastTtl, frac = clamp(miss / est, 0.06, 1);
    return { frac, conf: 0.7, how: `about ${miss} hop${miss === 1 ? '' : 's'} unseen: the packets from this host suggest about ${est} hops away, and the trace answered up to hop ${lastTtl}` };
  }
  if (destRtt != null && lastRtt != null && km > 0) {
    const extra = Math.max(0, destRtt - lastRtt), frac = clamp(Math.min(km, extra * FIBRE_KM_PER_RTT_MS) / km, 0.06, 1);
    return { frac, conf: 0.9, how: `latency suggests ~${Math.round(frac * 100)}% of the path is unseen (${ms(destRtt)} ms to the destination, ${ms(lastRtt)} ms at the last hop that answered)` };
  }
  const frac = n ? clamp(n / (n + (lastTtl || n)), 0.15, 1) : 0.5;
  return { frac, conf: 0.4, how: `${n ? '~' + n + ' hops' : 'some hops'} missing; no direct latency to go by, so this is a rough guess` };
}
// The round-trip time to a destination measured directly: a ping, else the best reply time of the destination's own hop in its trace.
function destRttOf(h, v, ip) {
  if (h && h.pingMs != null) return +h.pingMs;
  const r = ((v && v.hops) || []).flat().filter((x) => x && x.ip === ip && x.rtt != null).map((x) => +x.rtt);
  return r.length ? Math.min(...r) : null;
}
// routeFog(pts, v, dest, destRtt, hopEst) takes the points a route is drawn through (home first, as routePts gives them), v its saved route
// ({path, hops}: hops[i] are the hops at dot path[i]), dest the destination's address and destRtt its measured round trip (or null),
// and returns Map segment index i (the segment pts[i-1] -> pts[i], i >= 2: the first one leaves home) -> {n, frac, conf, how}, n being
// how many hops did not reply there (the hop numbers between two dots that no saved hop has; null for a tail whose destination hop
// number was not saved: then hopEst, the hop count estimated from the TTL of the destination's packets, gives it when it is past the last
// answer). A segment ending at the placeholder or at nothing placed is never fog.
function routeFog(pts, v, dest, destRtt = null, hopEst = null) {
  const fog = new Map(), path = (v && v.path) || [], hops = (v && v.hops) || [];
  if (!path.length || pts.length < 3) return fog;
  const near = (ll) => { let bi = -1, bd = 0.6; path.forEach((p, i) => { const d = Math.hypot((p[0] - ll[0]) * Math.cos(ll[1] * Math.PI / 180), p[1] - ll[1]); if (d < bd) { bd = d; bi = i; } }); return bi; };
  const ttls = hops.map((g) => (g || []).filter((h) => h && h.ttl != null).map((h) => +h.ttl)), covered = new Set(ttls.flat());
  const hi = (i) => (ttls[i] && ttls[i].length ? Math.max(...ttls[i]) : null), lo = (i) => (ttls[i] && ttls[i].length ? Math.min(...ttls[i]) : null);
  const rttOf = (i) => { const r = (hops[i] || []).filter((h) => h && h.rtt != null).map((h) => +h.rtt); return r.length ? Math.min(...r) : null; };
  const missing = (a, b) => { let n = 0; for (let t = a + 1; t < b; t++) if (!covered.has(t)) n++; return n; };
  for (let k = 2; k < pts.length; k++) {
    if (!isDrawable(pts[k]) || !isDrawable(pts[k - 1])) continue;
    const ia = near(pts[k - 1]), ib = near(pts[k]);
    if (ia < 0) continue;
    if (ib > ia) { const a = hi(ia), b = lo(ib), n = a != null && b != null ? missing(a, b) : 0; if (n > 0) fog.set(k, { n, ...fogSpan({ n, km: kmLL(pts[k - 1], pts[k]) }) }); }
    else if (ib < 0 && k === pts.length - 1) {   // the destination's own dot, past where the route stopped being placed
      const dh = hops.flat().find((h) => h && h.ip === dest && h.ttl != null), a = hi(ia);
      const est = !dh && hopEst != null && a != null && hopEst > a ? hopEst : null;   // the destination's own hop number is unknown: its estimate stands in
      const n = dh && a != null ? missing(a, +dh.ttl) : est != null ? est - a : null;
      if (n === 0) continue;
      fog.set(k, { n, ...fogSpan({ n, tail: true, lastRtt: rttOf(ia), destRtt, lastTtl: a, km: kmLL(pts[k - 1], pts[k]), est }) });
    }
  }
  return fog;
}
// How thick the fog is at position t (0..1) along a fogged stretch: 0 at both ends, fully fogged from `ramp` of the way in until
// `ramp` before the far end, easing smoothly in between (so the line fades into the fog and back out of it). Symmetric; 0 outside 0..1.
// A short stretch has the same shape as a long one: the ramps are a share of its length.
function fogDensity(t, ramp = 0.22) {
  if (!(t > 0 && t < 1)) return 0;
  const x = Math.min(1, Math.min(t, 1 - t) / Math.max(0.05, Math.min(0.5, ramp)));
  return x * x * (3 - 2 * x);   // smoothstep
}
// The fog a packet is in at position t (0..1 of its whole path): the thickest density over the fogged ranges (fogRanges), 0 outside them.
function fogAt(ranges, t) {
  let d = 0;
  for (const [x, y] of ranges || []) if (y > x && t > x && t < y) d = Math.max(d, fogDensity((t - x) / (y - x)));
  return d;
}
// The stretches of a path (0..1 of its length) that are fog, for dimming a packet inside them. dist(a, b) is the length of a segment.
function fogRanges(pts, fog, dist) {
  if (!fog || !fog.size) return [];
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.max(0.002, dist(pts[i - 1], pts[i])));
  const total = cum[cum.length - 1], out = [];
  for (const [k, f] of fog) out.push([cum[k - 1] / total, (cum[k - 1] + (cum[k] - cum[k - 1]) * (f.frac == null ? 1 : f.frac)) / total]);
  return out;
}
// ---- route chooser. A host is drawable and listable only when it has a place of its own: never a line to an unplaced one.
const routeHostOk = (h) => isPlaced(h);
// Rows for the chooser, one per route ending at a placed host, most recently heard from first. routes: Map ip -> saved
// route {hops, at}; hosts: Map ip -> host {ll, unknown, seen, inb, outb, asn}. Counts routers (not the destination itself).
// Newest first: the most recently seen on top, then the one with more traffic, then by name; a row that was never seen goes last.
// rows: {seen (ms timestamp, or missing), pk (traffic), name}. Returns a new array; equal rows keep their order.
const seenOrder = (a, b) => (b.seen || 0) - (a.seen || 0) || (b.pk || 0) - (a.pk || 0) || String(a.name || a.ip || '').localeCompare(String(b.name || b.ip || ''));
const sortBySeen = (rows) => rows.slice().sort(seenOrder);
function routeRows(ips, routes, hosts) {
  const rows = [];
  for (const ip of ips) {
    const v = routes.get(ip), h = hosts.get(ip);
    if (!v || !routeHostOk(h)) continue;
    const rs = new Set();
    for (const g of v.hops || []) for (const x of g || []) if (x && x.ip && x.ip !== ip) rs.add(x.ip);
    rows.push({ ip, hops: (v.hops || []).length, routers: rs.size, inward: h.inb > (h.outb || 0), tracedAt: v.at || 0, seen: h.seen || 0,
      asn: h.asn && h.asn.asn || null, asName: h.asn && h.asn.name || '', pk: (h.inb || 0) + (h.outb || 0), name: h.label || h.hostname || (h.names && h.names[0]) || ip });
  }
  return sortBySeen(rows);
}
// The segments every one of these point lists (each starting at home) has in common, as [a, b] pairs in route order:
// the stretch a click on shared line is about.
function sharedStretch(lists) {
  if (!lists.length) return [];
  const keyOf = (a, b) => llKey(a) + '>' + llKey(b), sets = lists.map((pts) => new Set(pts.slice(1).map((b, i) => keyOf(pts[i], b))));
  const out = [], seen = new Set(), pts = lists[0];
  for (let i = 1; i < pts.length; i++) {
    const k = keyOf(pts[i - 1], pts[i]);
    if (!seen.has(k) && sets.every((st) => st.has(k))) { seen.add(k); out.push([pts[i - 1], pts[i]]); }
  }
  return out;
}
// ---- the common routes out from home, as a tree. Each saved route is the sequence of its routers' network+city groups
// (the grouping bundleRoutes uses: private and unnumbered hops and the destination itself are skipped, a run of the same
// group counts once); routes with the same start share a branch. Nodes: {id, asn, as_name, city, cc, depth, dests: Set,
// routers: Set, pk, children}, busiest first (packets, then destinations). Only routes to a placed host count.
// weightOf(ip) is the packets a destination has exchanged (0 when unknown).
// One route as its groups in path order: [{key, h}], h the first usable router of that hop (private, unnumbered and the
// destination are skipped), a run of the same group counting once.
function routeGroups(dest, v) {
  const out = [];
  for (const g of (v && v.hops) || []) {
    const h = (g || []).find((x) => x && x.ip && !x.private && x.asn && x.ip !== dest);
    if (!h) continue;
    const key = `${h.asn}|${h.city || ''}|${h.cc || ''}`, last = out[out.length - 1];
    if (last && last.key === key) last.ips.push(h.ip); else out.push({ key, h, ips: [h.ip] });
  }
  return out;
}
function routeTree(routes, hosts, weightOf = () => 0) {
  const root = { id: '', depth: -1, dests: new Set(), routers: new Set(), pk: 0, children: new Map() };
  for (const [dest, v] of routes) {
    if (!routeHostOk(hosts.get(dest))) continue;
    const w = weightOf(dest) || 0;
    root.dests.add(dest); root.pk += w;
    let node = root;
    for (const { key, h, ips } of routeGroups(dest, v)) {
      let c = node.children.get(key);
      if (!c) { c = { id: node.id ? node.id + '>' + key : key, asn: h.asn, as_name: h.as_name || '', city: h.city || '', cc: h.cc || '', depth: node.depth + 1,
        dests: new Set(), routers: new Set(), pk: 0, children: new Map() }; node.children.set(key, c); }
      c.dests.add(dest); ips.forEach((ip) => c.routers.add(ip)); c.pk += w;
      node = c;
    }
  }
  return sortTree(root);
}
const sortTree = (n) => { n.children = [...n.children.values()].sort((a, b) => b.pk - a.pk || b.dests.size - a.dests.size); n.children.forEach(sortTree); return n; };
// What a router just past our ISP's edge is, from what pewpath says of its network: an exchange (it sits on an IXP's LAN), a
// transit/backbone network, a cloud or CDN (a datacenter network), another access network (a peer), or something else.
// A guess from the network's PeeringDB-style type, not from any contract: the UI says so.
const HANDOFF_KINDS = ['exchange', 'transit', 'peer', 'cloud / CDN', 'other'];
function handoffEvidence(h) {
  const none = { kind: 'other', src: 'none', why: 'no evidence', tag: 'no evidence' };
  if (!h) return none;
  if (h.ix) { const n = h.ix.name || (typeof h.ix === 'string' ? h.ix : ''); return { kind: 'exchange', src: 'exchange', why: `exchange address${n ? ': ' + n : ''} (the router sits on that exchange's range)`, tag: n || 'exchange address' }; }
  const rel = { upstream: ['transit', 'provider'], downstream: ['peer', 'customer'], neighbour: ['peer', 'peer'] }[h.rel];
  if (rel) return { kind: rel[0], src: 'bgp', why: `BGP: this network is a ${rel[1]} of the previous network (RIPEstat)`, tag: 'BGP ' + rel[1] };
  const labels = (h.badges || []).filter((b) => b && b.kind === 'network_type').map((b) => String(b.label || '')), t = labels.join(' ').toLowerCase();
  const typed = (kind) => ({ kind, src: 'type', why: `network type: ${labels.join(', ').replace(/\?/g, '')}`, tag: labels[0].replace(/\?/g, '') });
  if (/backbone|transit|nsp/.test(t)) return typed('transit');
  if (/datacenter|cloud|content|cdn/.test(t)) return typed('cloud / CDN');
  if (/residential|isp|cable|access|eyeball/.test(t)) return typed('peer');
  if ((h.badges || []).some((b) => b && b.kind === 'anonymizer')) return { kind: 'cloud / CDN', src: 'hosting', why: 'hosting provider address', tag: 'hosting provider' };
  return none;
}
const handoffKind = (h) => handoffEvidence(h).kind;
// The one handoff kind of a network, from the evidence of each router seen (an array of handoffEvidence results). Strongest
// evidence first: an exchange address, then a BGP relationship, then the network type (or a hosting provider's address); within
// one strength the most common kind wins (ties go to the stronger kind in HANDOFF_KINDS order); 'other' only when no router
// gave any evidence. A network is never split across kinds because of the city a router sat in. Returns {kind, src, why, tag,
// votes: Map kind -> routers, n}: why is the full explanation, tag a short form for a row.
function networkKind(evs) {
  const votes = new Map();
  for (const e of evs) votes.set(e.kind, (votes.get(e.kind) || 0) + 1);
  let pool = [];
  for (const src of ['exchange', 'bgp', 'type', 'hosting']) { pool = evs.filter((e) => e.src === src || (src === 'type' && e.src === 'hosting' && !evs.some((x) => x.src === 'type'))); if (pool.length) break; }
  let best = null;
  for (const k of HANDOFF_KINDS) { const c = pool.filter((e) => e.kind === k).length; if (c && (!best || c > pool.filter((e) => e.kind === best).length)) best = k; }
  const win = best ? pool.find((e) => e.kind === best) : { kind: 'other', src: 'none', why: 'no evidence', tag: 'no evidence' };
  const n = evs.length, votesText = HANDOFF_KINDS.filter((k) => votes.get(k)).map((k) => `${votes.get(k)} ${k}`).join(', ');
  const why = n > 1 ? `${n} routers: ${votesText}. ${win.src === 'none' ? win.why : `Decided by: ${win.why}${pool.length < n ? ' (the strongest evidence wins: exchange address, then BGP, then network type)' : ''}`}` : win.why;
  return { kind: win.kind, src: win.src, why, tag: win.tag, votes, n };
}
// The pathways that stay inside our own ISP. isp: its ASN. A route counts when its first public router is the ISP's; the ISP's
// routers then form the trunk (a tree in path order, by network and city), and the first router after them is the handoff,
// grouped by kind. Routes that never show an ISP router (its hops were not saved) hand off at the first network seen and
// are also in `direct`; routes with no usable hop at all go to `outside`, routes that never leave the ISP to `inside`. Returns {trunk, handoffs: Map kind -> {kind, dests, pk, nets: [{id, asn, as_name, city, cc, ix, dests, pk}]}, outside, inside}.
function ispRoutes(routes, hosts, isp, weightOf = () => 0) {
  const trunk = { id: '', depth: -1, dests: new Set(), routers: new Set(), pk: 0, children: new Map() }, handoffs = new Map(), outside = new Set(), inside = new Set(), direct = new Set(), exits = [], leaves = [], asnEv = new Map();
  for (const [dest, v] of routes) {
    if (!routeHostOk(hosts.get(dest))) continue;
    const gs = routeGroups(dest, v), w = weightOf(dest) || 0;
    if (!gs.length) { outside.add(dest); continue; }
    let n = 0, node = trunk;
    if (String(gs[0].h.asn) === String(isp)) {   // the ISP's own routers, in path order
      trunk.dests.add(dest); trunk.pk += w;
      while (n < gs.length && String(gs[n].h.asn) === String(isp)) {
        const { key, h, ips } = gs[n];
        let c = node.children.get(key);
        if (!c) { c = { id: node.id ? node.id + '>' + key : key, asn: h.asn, as_name: h.as_name || '', city: h.city || '', cc: h.cc || '', depth: node.depth + 1,
          dests: new Set(), routers: new Set(), pk: 0, children: new Map() }; node.children.set(key, c); }
        c.dests.add(dest); ips.forEach((ip) => c.routers.add(ip)); c.pk += w;
        node = c; n++;
      }
    } else direct.add(dest);   // none of the ISP's routers were saved (hidden or unnumbered hops): the first network seen is where it left
    let next = gs[n];
    if (!next) {   // no hop past the ISP answered: where it left is the destination's own network, when that is known
      const dn = destNetOf(hosts.get(dest), isp);
      if (!dn) { inside.add(dest); continue; }
      next = { key: 'AS' + dn.asn, h: { asn: dn.asn, as_name: dn.name } };
    }
    leaves.push({ dest, w, from: node.id, next });
    const evs = asnEv.get(String(next.h.asn)) || [];
    evs.push(handoffEvidence(next.h)); asnEv.set(String(next.h.asn), evs);
  }
  const kindOf = new Map([...asnEv].map(([asn, evs]) => [asn, networkKind(evs)]));   // one kind per network, whatever its cities say
  for (const { dest, w, from, next } of leaves) {
    const ev = kindOf.get(String(next.h.asn)), kind = ev.kind;
    exits.push({ from, kind, dest });   // where it left the ISP's own routers ('' when none were saved)
    let k = handoffs.get(kind);
    if (!k) { k = { kind, dests: new Set(), pk: 0, nets: new Map() }; handoffs.set(kind, k); }
    k.dests.add(dest); k.pk += w;
    let net = k.nets.get(next.key);
    if (!net) { net = { id: kind + '#' + next.key, asn: next.h.asn, as_name: next.h.as_name || '', city: next.h.city || '', cc: next.h.cc || '', ix: next.h.ix ? (next.h.ix.name || String(next.h.ix)) : '', ev, dests: new Set(), pk: 0 }; k.nets.set(next.key, net); }
    net.dests.add(dest); net.pk += w;
  }
  for (const k of handoffs.values()) for (const net of k.nets.values()) net.org = orgOf(net.asn, net.as_name);   // the panel lists networks of one organisation together
  for (const k of handoffs.values()) k.nets = [...k.nets.values()].sort((a, b) => b.pk - a.pk || b.dests.size - a.dests.size);
  return { trunk: sortTree(trunk), handoffs, outside, inside, direct, exits };
}
// The network a hop belongs to, as the trace shows it: its AS name, or the registered owner when unannounced.
// Every hop of a saved route in TTL order: the full chain when the server sent one, else the placed hops.
const hopSeq = (v) => (v && v.chain && v.chain.length ? v.chain : ((v && v.hops) || []).flat().filter(Boolean));
const hopNet = (h) => (h.asn ? String(h.as_name || 'AS' + h.asn).split(' - ')[0] : String(h.owner || h.as_name || ''));
// Amazon's networks, by what a hop says about itself (its ASN, AS name, owner or hostname): its unannounced routers and its
// edge addresses are still Amazon's, and they all stand for one node.
// The network a destination itself belongs to, from what the map knows of the host: Amazon's (see destAmazon), else its own ASN
// when that is not the ISP's. Used when no hop past the ISP answered, so the leaf is still named for where the traffic ends up.
const destNetOf = (h, isp) => {
  if (!h) return null;
  if (destAmazon(h)) return { asn: 16509, name: 'AMAZON-02 - Amazon.com, Inc., US', amz: true };
  const a = h.asn;
  return a && a.asn && String(a.asn) !== String(isp) ? { asn: a.asn, name: a.name || '' } : null;
};
const AMAZON_ASN = new Set(['16509', '14618', '8987', '38895']);
// A destination that is Amazon's by what the map knows of the host: its ASN, a published AWS range, or an amazonaws.com name.
const destAmazon = (h) => !!h && (AMAZON_ASN.has(String(h.asn?.asn ?? h.asn)) || h.geo?.cloud?.provider === 'aws' || AMAZON_NAME.test(h.asn?.name || '') || /amazonaws\.com\b/i.test(`${h.hostname || ''} ${(h.names || []).join(' ')}`));
// Registry network names of Amazon's: AMAZON-02, AMAZO-4, AMAZO-ZIAD ... (RDAP netnames and AS names): any word starting 'amazo'.
const AMAZON_NAME = /(^|[^a-z0-9])amazo/i;
const isAmazon = (h) => AMAZON_ASN.has(String(h.asn)) || AMAZON_NAME.test(`${h.as_name || ''} ${h.owner || ''}`) || /amazonaws\.com\b|\baws\b/i.test(h.name || '');
// The way out of the house as the routers actually seen, for the home view's force graph. One node per router (by IP; one
// per network and city when a hop has no address), linked in the order the hops were seen, so it is the observed tree of
// paths out. The ISP's stretch is the run of hops at the start of a route that belong to the ISP's ASN or are unannounced
// (no ASN, not on an exchange); the first hop beyond it is where the route left. Each distinct network entered there gets
// one 'exit' node ("Internet · Hurricane Electric (AS6939)"; its later hops are not drawn), so the tree ends in several
// Internet endpoints. Nothing is invented: a
// hop that never replied is just bridged by the link between its neighbours. Runs of `minRun`+ routers that no route
// enters, leaves or ends inside except at their ends, and that stay in one network, collapse into one 'run' node
// unless their first router's id is in `open`. Returns {nodes, links: [{a, b, dests}], maxDepth}; nodes {id, kind:
// 'router'|'run'|'exit', depth, ip, name, net, unannounced, asn, as_name, city, cc, ttls: sorted, dests: Set, pk, label, sub,
// ids and ips (run), entries (exit: [{ip, name, city, ttls}], where the network was entered)}; link end 'gw' is the gateway. Routes to hosts with no
// known place are left out (routeHostOk).
// The addresses of a collapsed run for its grey line: the first alone, or first .. last when that stays short.
const runIps = (ips) => (ips.length < 2 ? ips[0] || '' : `${ips[0]} – ${ips[ips.length - 1]}`.length <= 34 ? `${ips[0]} – ${ips[ips.length - 1]}` : ips[0]);
// group: {layers: true, expand: Set of step numbers, cap: 8} lays the stretch out in layers: every step is one 'r:L<step>' node
// (the single trunk) unless the user expanded it (`expand`, see layersOpen): then a step with 2+ routers shows each router as its
// own node (r:<address>), the busiest `cap` of them, the rest as one 'more' node. Nothing expands by itself. Links join the routers a route passed in turn.
// group: one node per step along the ISP's stretch (all its routers seen at that step, whatever their address), not one per
// router, and each cloud keeps only its busiest incoming link, so the result is a trunk with leaves rather than a mesh.
function ispRouterGraph(routes, hosts, isp, weightOf = () => 0, open = new Set(), minRun = 3, names = [], group = false) {
  const nodes = new Map(), links = new Map();
  const node = (id, init) => {
    let n = nodes.get(id);
    if (!n) { n = { id, dests: new Set(), pk: 0, ttls: new Set(), ...init }; nodes.set(id, n); }
    return n;
  };
  const touch = (n, dest, w, ttls, depth) => {
    if (!n.dests.has(dest)) { n.dests.add(dest); n.pk += w; }
    for (const t of ttls) if (t != null) n.ttls.add(t);
    if (depth != null) n.depth = Math.min(n.depth ?? depth, depth);
  };
  const link = (a, b, dest) => {
    const k = a + '>' + b;
    let l = links.get(k);
    if (!l) { l = { a, b, dests: new Set() }; links.set(k, l); }
    l.dests.add(dest);
  };
  // A hop is the ISP's when its ASN is, when it is unannounced (no ASN, not on an exchange), or when its network name is of the
  // same family as the ISP's names (the ISP's AS name, and the names of its own announced hops: EXAMPLE-ICN21 ~ Bell Canada).
  const STOP = new Set(['canada', 'communications', 'network', 'networks', 'internet', 'telecom', 'telecommunications', 'limited', 'services', 'global', 'group', 'company', 'systems', 'america', 'american']);
  const toks = (s) => (String(s || '').toLowerCase().match(/[a-z]{4,}/g) || []).filter((t) => !STOP.has(t));
  const fam = new Set(names.flatMap(toks));
  for (const [, v] of routes) for (const h of hopSeq(v)) if (String(h.asn) === String(isp)) toks(h.as_name).forEach((t) => fam.add(t));
  const ours = (h) => !isAmazon(h) && (String(h.asn) === String(isp) || (!h.asn && !h.ix) || toks(`${h.as_name || ''} ${h.owner || ''}`).some((t) => [...fam].some((f) => t.startsWith(f))));
  const ispNet = String(names[0] || '').split(' - ').pop().replace(/,.*$/, '').trim();
  const prep = (dest, v) => {   // the answering hops of a route, deduplicated, Amazon's marked (silent hops are simply absent)
    const hs = [];
    for (const h of hopSeq(v)) {
      if (!h || h.private || h.ip === dest || (!h.ip && !(h.asn && h.city))) continue;
      const key = h.ip || `${h.asn}|${h.city}`, last = hs[hs.length - 1];
      if (last && last.key === key) last.ttls.push(h.ttl); else hs.push({ key, h, ttls: [h.ttl] });
    }
    // An unannounced router after an Amazon one, or in the tail of a route to an AWS address, is Amazon's too.
    const aws = hosts.get(dest)?.geo?.cloud?.provider === 'aws';
    let lastAnn = -1;
    hs.forEach((x, j) => { x.amz = isAmazon(x.h); if (x.h.asn && !x.amz) lastAnn = j; });
    hs.forEach((x, j) => { if (!x.amz && !x.h.asn && !x.h.ix && ((j && hs[j - 1].amz) || (aws && lastAnn >= 0 && j > lastAnn))) x.amz = true; });
    return hs;
  };
  const lay = group && group.layers ? group : null, cap = lay ? lay.cap || 8 : 0;
  const layerOf = new Map(), layerKeys = new Map(), keyDests = new Map();   // layered mode: each router's step (its first), a step's routers busiest first
  if (lay) {
    for (const [dest, v] of routes) {
      if (!routeHostOk(hosts.get(dest))) continue;
      const hs = prep(dest, v);
      for (let i = 0; i < hs.length && !hs[i].amz && ours(hs[i].h); i++) {
        const k = hs[i].key;
        if (!layerOf.has(k) || i + 1 < layerOf.get(k)) layerOf.set(k, i + 1);
        if (!keyDests.has(k)) keyDests.set(k, new Set());
        keyDests.get(k).add(dest);
      }
    }
    for (const [k, L] of layerOf) { if (!layerKeys.has(L)) layerKeys.set(L, []); layerKeys.get(L).push(k); }
    for (const ks of layerKeys.values()) ks.sort((a, b) => keyDests.get(b).size - keyDests.get(a).size || (a < b ? -1 : 1));
  }
  const expanded = (L) => { const n = (layerKeys.get(L) || []).length; return !!lay && n >= 2 && !!(lay.expand && lay.expand.has(L)); };
  for (const [dest, v] of routes) {
    if (!routeHostOk(hosts.get(dest))) continue;
    const w = weightOf(dest) || 0, hs = prep(dest, v);
    const netOf = (x) => (x.amz ? 'AS16509' : x.h.asn ? 'AS' + x.h.asn : hopNet(x.h) || 'unknown');
    let prev = 'gw', i = 0;
    while (i < hs.length && !hs[i].amz && ours(hs[i].h)) {
      const { key, h, ttls } = hs[i];
      const L = lay ? layerOf.get(key) : i + 1;
      let n;
      if (lay && expanded(L)) {
        if (layerKeys.get(L).indexOf(key) < cap) n = node('r:' + key, { kind: 'router', layered: true, layer: L, ip: h.ip || '', name: h.name || '', net: ispNet || hopNet(h), unannounced: false, asn: isp, as_name: '', city: h.city || '', cc: '' });
        else { n = node('m:L' + L, { kind: 'more', layer: L, ip: '', name: '', net: ispNet || hopNet(h), asn: isp, addrs: new Set() }); if (h.ip) n.addrs.add(h.ip); }
      } else if (group) {
        n = node('r:L' + L, { kind: 'router', layer: L, ip: '', name: '', net: ispNet || hopNet(h), unannounced: false, asn: isp, as_name: '', city: '', cc: '', addrs: new Set() });
        if (h.ip) n.addrs.add(h.ip);
      } else n = node('r:' + key, { kind: 'router', ip: h.ip || '', name: h.name || '', net: hopNet(h), unannounced: !h.asn, asn: h.asn, as_name: h.as_name || '', city: h.city || '', cc: h.cc || '' });
      touch(n, dest, w, ttls, L);
      if (n.id !== prev) link(prev, n.id, dest);
      prev = n.id; i++;
    }
    const next = hs[i];
    const dn = !next && destNetOf(hosts.get(dest), isp);
    if (dn) {   // no hop past the ISP answered, but the destination's own network is known: it left towards that, off the last ISP router
      const nm = dn.amz ? 'Amazon (AS16509)' : `${String(dn.name).split(' - ').pop().replace(/,.*$/, '').trim() || 'AS' + dn.asn} (AS${dn.asn})`.replace(/^(AS\d+) \(AS\d+\)$/, '$1');
      const xa = node('x:AS' + dn.asn, { kind: 'exit', asn: dn.asn, as_name: dn.name || '', net: nm, entries: new Map() });
      touch(xa, dest, w, []);
      link(prev, xa.id, dest);
      continue;
    }
    if (!next) {   // never left the ISP's own routers, or no usable hop at all: the catch-all, hung off the gateway (WAN)
      const xo = node('x:other', { kind: 'exit', asn: null, net: 'Other', other: true, entries: new Map() });
      touch(xo, dest, w, []);
      link(prev, xo.id, dest);   // off the last ISP router it traversed (the gateway when none was seen)
      continue;
    }
    const nk = netOf(next);
    const name = next.amz ? 'Amazon (AS16509)' : (next.h.asn ? String(next.h.as_name || '').split(' - ').pop().replace(/,.*$/, '') + ` (AS${next.h.asn})` : hopNet(next.h) || 'unknown network').trim();
    const xn = node('x:' + nk, { kind: 'exit', asn: next.amz ? 16509 : next.h.asn, as_name: next.amz ? 'AMAZON-02 - Amazon.com, Inc., US' : next.h.as_name || hopNet(next.h), net: name, entries: new Map() });
    const run = [];   // the hops of that network where the route enters it
    for (let j = i; j < hs.length && netOf(hs[j]) === nk; j++) run.push(hs[j]);
    touch(xn, dest, w, run.flatMap((r) => r.ttls));
    link(prev, xn.id, dest);
    const en = xn.entries.get(next.key) || { ip: next.h.ip || '', name: next.h.name || '', city: next.h.city || '', ttls: new Set() };
    next.ttls.forEach((t) => t != null && en.ttls.add(t)); xn.entries.set(next.key, en);
  }
  if (group) {   // a cloud hangs off one hop: the one most of its destinations left the ISP at
    const best = new Map();
    for (const l of links.values()) if (nodes.get(l.b)?.kind === 'exit') { const c = best.get(l.b); if (!c || l.dests.size > c.dests.size || (l.dests.size === c.dests.size && l.a < c.a)) best.set(l.b, l); }
    for (const [k, l] of [...links]) if (nodes.get(l.b)?.kind === 'exit' && best.get(l.b) !== l) links.delete(k);
  }
  let maxDepth = 0;
  for (const n of nodes.values()) if (n.kind === 'router' || n.kind === 'more') maxDepth = Math.max(maxDepth, n.depth);
  for (const n of nodes.values()) {
    if (n.kind === 'exit') {
      n.depth = maxDepth + 1;
      n.entries = [...n.entries.values()].map((e) => ({ ...e, ttls: [...e.ttls].sort((x, y) => x - y) })).sort((x, y) => (x.ttls[0] ?? 99) - (y.ttls[0] ?? 99));
      n.label = n.net;
      n.sub = `${n.dests.size} destination${n.dests.size === 1 ? '' : 's'}`;
    } else if (n.kind === 'more') {   // the routers of an expanded step that did not fit
      n.ips = [...n.addrs].sort(); n.n = n.ips.length; n.label = `+${n.n} more`; n.sub = 'click to list';
    } else if (n.layered) {   // one router of an expanded step: its name (when known) over its address
      n.label = n.name || n.ip; n.sub = n.name ? n.ip : ''; n.ips = n.ip ? [n.ip] : []; n.n = 1;
    } else if (n.addrs) {   // a step of the trunk: the ISP's name and how many routers answered there, then their addresses
      n.ips = [...n.addrs].sort(); n.n = n.ips.length; n.ip = n.ips.length === 1 ? n.ips[0] : '';
      n.label = n.n > 1 ? `${n.net} · ${n.n} routers` : n.net || n.ip; n.sub = n.net && n.n === 1 ? n.ip : runIps(n.ips);
    } else { n.label = n.net || n.ip || `AS${n.asn}`; n.sub = n.net && n.ip ? n.ip : ''; }   // the network (or the address alone) is the title; the address is the grey line under it
    n.ttls = [...n.ttls].sort((x, y) => x - y);
  }
  const outs = new Map(), ins = new Map();
  for (const l of links.values()) {
    if (!outs.has(l.a)) outs.set(l.a, []); outs.get(l.a).push(l);
    if (!ins.has(l.b)) ins.set(l.b, []); ins.get(l.b).push(l);
  }
  const chain = (n) => {
    const i = ins.get(n.id), o = outs.get(n.id);
    return n.kind === 'router' && i && o && i.length === 1 && o.length === 1 && i[0].dests.size === n.dests.size && o[0].dests.size === n.dests.size;
  };
  const nextOf = (n) => nodes.get(outs.get(n.id)[0].b), prevOf = (n) => nodes.get(ins.get(n.id)[0].a);
  const sameNet = (x, y) => x && y && x.kind === 'router' && y.kind === 'router' && x.net === y.net;
  const alias = new Map(), seen = new Set();
  const byDepth = [...nodes.values()].filter((n) => n.kind === 'router').sort((x, y) => x.depth - y.depth);
  for (const n of byDepth) {
    if (seen.has(n.id) || !chain(n)) continue;
    const pred = prevOf(n);
    if (pred && chain(pred) && sameNet(pred, n)) continue;   // not the start of a run
    const run = [];
    for (let c = n; c && chain(c) && !seen.has(c.id) && (!run.length || sameNet(run[run.length - 1], c)); c = nextOf(c)) { run.push(c); seen.add(c.id); }
    if (run.length < minRun || open.has(run[0].id)) continue;
    const id = 'c:' + run[0].id, ttls = [...new Set(run.flatMap((r) => r.ttls))].sort((x, y) => x - y);
    const cities = [...new Set(run.map((r) => r.city).filter(Boolean))];
    nodes.set(id, { id, kind: 'run', depth: run[0].depth, ids: run.map((r) => r.id), ips: run.map((r) => r.ip).filter(Boolean), n: run.length, ttls, dests: run[0].dests, pk: run[0].pk, asn: run[0].asn, as_name: run[0].as_name, net: run[0].net, unannounced: run[0].unannounced,
      label: `${run[0].net ? run[0].net + ' · ' : ''}${run.length} routers`, sub: runIps(run.map((r) => r.ip).filter(Boolean)), cities });
    for (const r of run) { nodes.delete(r.id); alias.set(r.id, id); }
  }
  const out = new Map();
  for (const l of links.values()) {
    const a = alias.get(l.a) || l.a, b = alias.get(l.b) || l.b;
    if (a === b) continue;
    const k = a + '>' + b;
    let o = out.get(k);
    if (!o) { o = { a, b, dests: new Set() }; out.set(k, o); }
    l.dests.forEach((d) => o.dests.add(d));
  }
  const res = { nodes: [...nodes.values()], links: [...out.values()], maxDepth };
  return group ? tagOrgs(res) : res;
}
// The routers behind a grouped step of the way out, for its panel: one row per address in ips, ordered by the TTL it first answered
// at, then address: {ip, name, net, city, ttl, dests: [destination, ...]} (dests: the saved routes through that router, sorted).
function groupRouters(ips, routes) {
  const want = new Set(ips), rows = new Map();
  for (const [dest, v] of routes) {
    for (const h of hopSeq(v)) {
      if (!h || !want.has(h.ip) || h.ip === dest) continue;
      let r = rows.get(h.ip);
      if (!r) { r = { ip: h.ip, name: '', net: '', city: '', ttl: null, dests: new Set() }; rows.set(h.ip, r); }
      r.name = r.name || h.name || ''; r.net = r.net || hopNet(h); r.city = r.city || h.city || '';
      if (h.ttl != null && (r.ttl == null || h.ttl < r.ttl)) r.ttl = h.ttl;
      r.dests.add(dest);
    }
  }
  return [...rows.values()].map((r) => ({ ...r, dests: [...r.dests].sort() })).sort((x, y) => (x.ttl ?? 99) - (y.ttl ?? 99) || (x.ip < y.ip ? -1 : 1));
}
// Current data and packet rates. Each host keeps a decaying packet and byte count (rwP, rwB: the sum of what it saw, fading with
// time constant RATE_TAU seconds), which in steady traffic equals rate x tau; dividing by tau gives a rate smoothed over a few
// seconds with no flicker.
const RATE_TAU = 5;
const rateOf = (h, tau = RATE_TAU) => ({ pps: ((h && h.rwP) || 0) / tau, bps: (((h && h.rwB) || 0) * 8) / tau });
function sumRates(ips, hosts, tau = RATE_TAU) {
  let pps = 0, bps = 0;
  for (const ip of ips) { const r = rateOf(hosts.get(ip), tau); pps += r.pps; bps += r.bps; }
  return { pps, bps };
}
// "1.2 Mb/s · 34 pkt/s": bits per second with sensible units, packets per second (one decimal below 10); '' when idle (under
// 0.05 pkt/s and 1 b/s), so a quiet node shows nothing rather than noise.
function rateText(pps, bps) {
  if (!(pps >= 0.05 || bps >= 1)) return '';
  const u = ['b', 'Kb', 'Mb', 'Gb', 'Tb']; let i = 0, v = bps;
  while (v >= 999.95 && i < u.length - 1) { v /= 1000; i++; }
  const bits = (i ? (v < 10 ? v.toFixed(1) : String(Math.round(v))) : String(Math.round(v))) + ' ' + u[i] + '/s';
  const pk = pps < 10 ? pps.toFixed(1) : Math.round(pps).toLocaleString('en-US');
  return `${bits} · ${pk} pkt/s`;
}
// The organisation behind a network, so one node can stand for all of its ASNs. provider: the provider fact for an address when
// there is one ('Amazon Web Services', 'Lumen (Level 3)'); then Amazon's ASNs and registry names, a small table of well-known
// ASNs, the first word of the network's name for the few big names below; else the name with legal suffixes, country code and
// trailing numbers stripped, so 'Foo Networks, Inc.' and 'FOO-NET-2 - Foo Networks LLC' meet. Returns {key, label, known}:
// known is true for the organisations named here (their node is titled for the organisation even with a single ASN).
const ORG_LABEL = { akamai: 'Akamai', google: 'Google', amazon: 'Amazon', cloudflare: 'Cloudflare', microsoft: 'Microsoft', apple: 'Apple', meta: 'Meta', fastly: 'Fastly', lumen: 'Lumen (Level 3)' };
const ORG_ASN = new Map(Object.entries({
  akamai: [20940, 16625, 12222, 17204, 21342, 21357, 34164, 35994], google: [15169, 396982, 36040, 19527, 36492, 36384, 43515], lumen: [3356, 3549, 3561, 209, 4323],
  cloudflare: [13335], microsoft: [8075, 8068, 8069, 8070, 8071], apple: [714, 6185], meta: [32934], fastly: [54113] }).flatMap(([k, v]) => v.map((a) => [a, k])));
const ORG_WORD = { akamai: 'akamai', google: 'google', amazon: 'amazon', cloudflare: 'cloudflare', microsoft: 'microsoft', apple: 'apple', facebook: 'meta', meta: 'meta', fastly: 'fastly', lumen: 'lumen', centurylink: 'lumen' };
const LEGAL = new Set(['inc', 'llc', 'ltd', 'limited', 'gmbh', 'bv', 'ab', 'as', 'sa', 'co', 'corp', 'corporation', 'company', 'plc', 'ag', 'srl', 'sas', 'pty']);
function orgOf(asn, name = '', provider = '') {
  const words = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const word = (t) => { const w = words(t); return w[0] === 'level' && /^3/.test(w[1] || '') ? 'lumen' : ORG_WORD[w[0]]; };
  const known = (k) => ({ key: k, label: ORG_LABEL[k], known: true });
  if (provider) { const k = word(provider); if (k) return known(k); const w = words(provider).filter((x) => !LEGAL.has(x)); if (w.length) return { key: w.join(' '), label: String(provider), known: true }; }
  if (AMAZON_ASN.has(String(asn)) || AMAZON_NAME.test(name)) return known('amazon');
  if (ORG_ASN.has(+asn)) return known(ORG_ASN.get(+asn));
  const tail = String(name || '').split(' - ').pop().replace(/,\s*[A-Z]{2}\s*$/, '').trim();   // 'AKAMAI-ASN1 - Akamai International B.V., NL' -> the registered name
  const k = word(tail) || word(name);
  if (k) return known(k);
  const w = words(tail).map((x) => x.replace(/\d+$/, '')).filter((x) => x && !LEGAL.has(x));
  return { key: w.join(' ') || String(asn || tail).toLowerCase(), label: tail.replace(/,.*$/, '').trim() || 'AS' + asn, known: false };
}
// Mark each cloud (exit) node of an ispRouterGraph result with its organisation (org: {key, label, known}), which the layout
// uses to seat networks of one organisation side by side. The nodes themselves stay one per network. Returns the same graph.
function tagOrgs(g, providerOf = () => '') {
  for (const n of g.nodes) if (n.kind === 'exit' && !n.other) n.org = orgOf(n.asn, n.as_name || n.net, providerOf(n));
  return g;
}
// The organisations that have two or more cloud nodes, for the cluster label under them: [{key, label, text, ids}], ids the
// node ids of the cluster; text 'Akamai \u00b7 3 networks'.
function orgClusters(nodes) {
  const by = new Map();
  for (const n of nodes) if (n.kind === 'exit' && n.org) { if (!by.has(n.org.key)) by.set(n.org.key, { key: n.org.key, label: n.org.label, ids: [] }); by.get(n.org.key).ids.push(n.id); }
  return [...by.values()].filter((c) => c.ids.length > 1).map((c) => ({ ...c, text: `${c.label} \u00b7 ${c.ids.length} networks` }));
}
// Put a synthetic WAN node between the gateway and everything beyond it (the first ISP hops, or an exit when no hop was
// seen), so the router has one link out. g: an ispRouterGraph result; ip: the machine's public address ('' when unknown).
// The node is not a router: kind 'wan', depth 0, carrying every destination. Returns a new graph; g unchanged when empty.
function addWan(g, ip = '') {
  if (!g || !g.nodes.length) return g;
  const dests = new Set(), links = [];
  for (const l of g.links) {
    if (l.a !== 'gw') { links.push(l); continue; }
    l.dests.forEach((d) => dests.add(d));
    links.push({ a: 'wan', b: l.b, dests: l.dests });
  }
  if (!dests.size) return g;
  const wan = { id: 'wan', kind: 'wan', depth: 0, ip, dests, pk: 0, ttls: [], label: ip ? `WAN · ${ip}` : 'WAN', sub: '' };
  return { nodes: [wan, ...g.nodes], links: [{ a: 'gw', b: 'wan', dests }, ...links], maxDepth: g.maxDepth };
}
// Which steps of an ISP's stretch the user expanded, kept by a stable key (the network and the step number, never an array
// position or an address list), so new traceroute data, a poll or a relayout never changes it. All collapsed by default.
const layerKey = (net, L) => `${net}:${L}`;
const layersOpen = (state, net) => new Set([...state].filter((k) => k.startsWith(net + ':')).map((k) => +k.slice(String(net).length + 1)).filter((L) => L >= 1));
const toggleLayer = (state, net, L) => { const t = new Set(state), k = layerKey(net, L); if (t.has(k)) t.delete(k); else t.add(k); return t; };
const layersToJson = (state) => JSON.stringify([...state].sort().slice(0, 200));
function layersFromJson(text) {   // anything unreadable is "all collapsed"
  try { const a = JSON.parse(text); return new Set(Array.isArray(a) ? a.filter((k) => typeof k === 'string' && /^[^:]+:\d{1,3}$/.test(k)).slice(0, 200) : []); } catch { return new Set(); }
}
// Whether the Home graph draws the ISP's router hops (and their layers) between the WAN and the clouds. On; when false the clouds
// hang straight from the WAN (hideHops) and the hop panels and tooltip lines go quiet.
const SHOW_ISP_HOPS = true;
// The way-out graph without its hops: every router, run and "more" node goes, and each cloud (exit) hangs from the WAN by one link
// carrying all its destinations. Returns a new graph; g unchanged without a WAN node.
function hideHops(g) {
  if (!g || !g.nodes.some((n) => n.id === 'wan')) return g;
  const nodes = g.nodes.filter((n) => n.kind === 'wan' || n.kind === 'exit');
  const links = [g.links.find((l) => l.a === 'gw' && l.b === 'wan')].filter(Boolean);
  for (const n of nodes) if (n.kind === 'exit') links.push({ a: 'wan', b: n.id, dests: n.dests });
  return { nodes, links, maxDepth: 1 };
}
// How a link's recent traffic pulls its two nodes together, for the home layout. act: the link's smoothed activity (the same
// number that thickens it). Log-scaled against `max`, then quantised into 5 buckets so the layout only moves when a link
// crosses one: scale is the distance multiplier (1.3 idle ... 0.7 busiest), strength the multiplier on the link strength
// (1 ... 1.5). Monotonic, clamped, and equal inputs give equal outputs.
function linkPull(act, max = 8) {
  const t = Math.min(1, Math.max(0, Math.log1p(Math.max(0, +act || 0)) / Math.log1p(max))), bucket = Math.round(t * 4);
  return { bucket, scale: 1.3 - 0.6 * (bucket / 4), strength: 1 + 0.5 * (bucket / 4) };
}
// Opacity of a link on the way out of the house: it brightens with the traffic behind it (act), except the backbone between
// the pinned router and WAN, which is a fixed solid line at full opacity (its width alone follows traffic).
function ispLinkAlpha(act, backbone = false) { return backbone ? 1 : Math.min(0.75, 0.25 + (+act || 0) * 0.05); }
// A tidy tree over the way-out graph, rooted at the WAN node: each node hangs from its busiest incoming link (most
// destinations, then the smaller id), siblings run in a stable order (first TTL seen, then id), so a new node only shifts
// the nodes after it and traffic never reorders anything.
// Leaves take consecutive slots and a parent sits at the middle of its children, so no two nodes of one level are closer than
// one unit. Returns Map id -> {level, off, parent}: level counts outward from the root (0), off is the sideways position in
// units, the root at 0. Nodes the root cannot reach are left out.
function ispTree(g, root = 'wan') {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  if (!byId.has(root)) return new Map();
  const parent = new Map(), w = new Map();
  for (const l of g.links) {
    if (l.b === root || !byId.has(l.a) || !byId.has(l.b)) continue;
    const n = l.dests.size, cur = w.get(l.b);
    if (!cur || n > cur.n || (n === cur.n && l.a < cur.a)) { w.set(l.b, { a: l.a, n }); parent.set(l.b, l.a); }
  }
  const kids = new Map();
  for (const [c, p] of parent) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(c); }
  const ttl = (id) => byId.get(id).ttls?.[0] ?? 99;   // a stable order: the TTL a node was first seen at, then its id
  for (const ks of kids.values()) ks.sort((a, b) => ttl(a) - ttl(b) || (a < b ? -1 : 1));
  const out = new Map(), seen = new Set([root]);
  let slot = 0;
  const place = (id, level) => {
    const ks = (kids.get(id) || []).filter((k) => !seen.has(k));
    ks.forEach((k) => seen.add(k));
    if (!ks.length) { out.set(id, { level, off: slot++, parent: parent.get(id) || null }); return; }
    const hopKids = ks.filter((k) => (kids.get(k) || []).length);
    if (hopKids.length === 1) {   // a trunk: the one onward hop stays in this node's column, its leaves fan out either side (the nearer the end, the nearer the middle)
      const leaves = ks.filter((k) => k !== hopKids[0]), h = Math.floor(leaves.length / 2);
      for (const k of leaves.slice(0, h)) place(k, level + 1);
      place(hopKids[0], level + 1);
      for (const k of leaves.slice(h)) place(k, level + 1);
      out.set(id, { level, off: out.get(hopKids[0]).off, parent: parent.get(id) || null });
      return;
    }
    ks.forEach((k) => place(k, level + 1));
    out.set(id, { level, off: (out.get(ks[0]).off + out.get(ks[ks.length - 1]).off) / 2, parent: parent.get(id) || null });
  };
  place(root, 0);
  const mid = out.get(root).off;
  for (const v of out.values()) v.off -= mid;
  return out;
}
// Fixed screen positions for the tree from ispTree, growing UPWARD from the WAN node: a node `level` steps above it, `off` units
// to the side (centred on `cx`). The spacings shrink from `dx`/`dy` (to a floor) so the tree fits `box` {w, top, margin}: wide
// enough for its leaves, tall enough for its depth, never above `top`. A pure function of the tree, so equal trees give equal
// spots. Returns Map id -> {x, y}.
// Cloud names slant up and to the right at this angle (degrees); two lines of text (lineH px) stay clear of the next slanted
// label when the leaves are at least lineH / sin(angle) apart, whatever the names' lengths (they run parallel).
const LABEL_SLANT = 40;
const slantGap = (lineH = 26, deg = LABEL_SLANT) => lineH / Math.sin((deg * Math.PI) / 180);
function ispTreeSpots(tree, wan, cx, box, dx = 90, dy = 56) {
  const parents = new Set([...tree.values()].map((t) => t.parent));
  const top = Math.max(0, ...[...tree.entries()].filter(([id]) => parents.has(id)).map(([, t]) => t.level)) + 1;   // the leaves share one row above the last hop
  const lvOf = (id, t) => (parents.has(id) ? t.level : Math.max(t.level, top));
  const offs = [...tree.values()].map((t) => t.off), lv = Math.max(1, top);
  const span = Math.max(1, Math.max(...offs, 0) - Math.min(...offs, 0)), mid = offs.length ? (Math.min(...offs) + Math.max(...offs)) / 2 : 0;
  const sx = Math.max(box.minGap || 34, Math.min(dx, ((box.w || 800) - 2 * (box.margin || 80) - (box.right || 0)) / span));   // box.right: room for slanted names past the last leaf
  const sy = Math.max(26, Math.min(dy, (wan.y - (box.top ?? 60)) / lv));
  const out = new Map();
  for (const [id, t] of tree) out.set(id, { x: cx + (t.off - mid) * sx, y: wan.y - lvOf(id, t) * sy });
  return out;
}
// Fixed screen positions for the layered way out, growing UPWARD from WAN (wan {x, y}, centred on cx): step k's routers side by
// side in one row, k rows above WAN, every cloud on the top row, every row centred over WAN. Within a row the heaviest node
// (traffic, else destinations) sits in the middle, the next either side, the lightest at the edges, so the picture is
// symmetric whatever order things arrived in; a 'more' node is always last. The weight is bucketed (powers of two) and ties
// break by first TTL then id, so a node only moves when its traffic doubles or something is added. Spacing shrinks to fit box
// {w, top, margin, minGap, right, rowMin} (rows never closer than rowMin, 40 by default; then the caller zooms to fit). A pure function of the graph.
// Returns Map id -> {x, y}.
function ispLayers(g, wan, cx, box, dx = 96, dy = 64) {
  const layers = new Map(), leaves = [];
  for (const n of g.nodes) {
    if (n.id === 'wan') continue;
    if (n.kind === 'exit') leaves.push(n);
    else { const L = n.layer || n.depth || 1; if (!layers.has(L)) layers.set(L, []); layers.get(L).push(n); }
  }
  const bucket = (n) => Math.round(Math.log2(1 + (n.pk || 0) + (n.dests ? n.dests.size : 0)));
  const rank = (a, b) => (a.kind === 'more') - (b.kind === 'more') || bucket(b) - bucket(a) || (a.ttls?.[0] ?? 99) - (b.ttls?.[0] ?? 99) || (a.id < b.id ? -1 : 1);
  const centreOut = (ns) => {   // heaviest in the middle, then alternately right and left; a 'more' node stays at the far right
    const sorted = ns.slice().sort(rank), more = sorted.filter((n) => n.kind === 'more'), rest = sorted.filter((n) => n.kind !== 'more'), left = [], right = [];
    rest.slice(1).forEach((n, i) => (i % 2 ? left : right).push(n));
    const row = [...left.reverse(), ...rest.slice(0, 1), ...right, ...more];
    row.mid = left.length;   // the index of the heaviest: it sits on the centre line (the row is centred to within half a slot)
    return row;
  };
  const K = Math.max(0, ...layers.keys()), pos = new Map();
  let widest = 1;
  for (let L = 1; L <= K; L++) {
    const ns = centreOut(layers.get(L) || []);
    ns.forEach((n, i) => pos.set(n.id, i - ns.mid));
    layers.set(L, ns); widest = Math.max(widest, ns.length);
  }
  // Clouds of one organisation sit side by side in one cluster (still one node each): clusters take the centre-out order by their
  // combined weight, a little air between them; inside a cluster the nodes follow the order of the routers they hang from
  // (so edges do not cross), then their own weight.
  const par = new Map();
  for (const l of g.links) if (!par.has(l.b)) par.set(l.b, l.a);
  const byOrg = new Map();
  for (const n of leaves) { const k = n.org ? n.org.key : n.id; if (!byOrg.has(k)) byOrg.set(k, []); byOrg.get(k).push(n); }
  const weight = (n) => (n.pk || 0) + (n.dests ? n.dests.size : 0);
  const cl = centreOut([...byOrg].map(([key, ns]) => ({ id: key, kind: 'cluster', pk: ns.reduce((a, n) => a + weight(n), 0), ttls: [Math.min(...ns.map((n) => n.ttls?.[0] ?? 99))], ns })));
  for (const c of cl) c.ns.sort((a, b) => (pos.get(par.get(a.id)) ?? 0) - (pos.get(par.get(b.id)) ?? 0) || rank(a, b));
  const w = (box.w || 800) - 2 * (box.margin || 40);
  const AIR = 0.5, sx = Math.max(34, Math.min(dx, w / Math.max(1, widest - 1)));
  // The clouds never fan out past the box width: when one row would be wider, the clusters (whole, never split) wrap onto up to
  // three rows, each unit going to the row with the fewest slots so far, heaviest first, and each row is centred on the WAN.
  const slotsOf = (u) => u.ns.length, minGap = box.minGap || 34, avail = w - (box.right || 0);
  const need = leaves.length + AIR * Math.max(0, cl.length - 1), cap = Math.max(1, Math.floor(avail / minGap) + 1);
  const R = Math.max(1, Math.min(3, Math.ceil(need / cap)));
  const byRow = Array.from({ length: R }, () => ({ units: [], slots: 0 }));
  const order = cl.map((u, i) => [u, i]).sort((a, b) => b[0].pk - a[0].pk || a[1] - b[1]);   // heaviest first
  for (const [u, i] of order) { const r = byRow.reduce((m, x) => (x.slots < m.slots ? x : m), byRow[0]); r.units.push([u, i]); r.slots += slotsOf(u) + (r.units.length > 1 ? AIR : 0); }
  const widestRow = Math.max(1, ...byRow.map((r) => r.slots));
  const lg = Math.max(minGap, Math.min(dx, avail / Math.max(1, widestRow - 1)));
  const rows = K + (leaves.length ? R : 0), sy = Math.max(box.rowMin || 40, Math.min(dy, (wan.y - (box.top ?? 60)) / Math.max(1, rows)));
  const leafGap = Math.max(sy, box.leafGap || sy);   // vertical room between wrapped rows for the slanted names
  const out = new Map([['wan', { x: wan.x, y: wan.y }]]);
  for (const [L, ns] of layers) ns.forEach((n) => out.set(n.id, { x: cx + pos.get(n.id) * sx, y: wan.y - L * sy }));
  byRow.forEach((row, ri) => {
    row.units.sort((a, b) => a[1] - b[1]);   // back into left-to-right order
    let at = 0, heavy = null; const xs = new Map();
    row.units.forEach(([c, i], ui) => { if (ui) at += AIR; const x0 = at; c.ns.forEach((n) => { xs.set(n.id, at); at += 1; }); if (i === cl.mid) heavy = (x0 + at - 1) / 2; });
    const mid = R === 1 && heavy != null ? heavy : row.units.length ? (at - 1) / 2 : 0;   // one row: the heaviest cluster is centred; wrapped rows centre on their span
    for (const [id, x] of xs) out.set(id, { x: cx + (x - mid) * lg, y: wan.y - (K + 1) * sy - ri * leafGap });
  });
  return out;
}
// The zoom that takes in the whole way out (spots: a Map id -> {x, y}) and the LAN below the gateway (lanY: how far below WAN's
// row the LAN reaches, world units), in a view of w x h: 1 when it fits, down to minK. padX/padTop leave room for names that
// stick out sideways and upward. Returns {k, cx, cy}: the zoom and the world point to centre.
function fitScale(spots, wan, lanBottom, w, h, minK = 0.4, padL = 30, padR = 150, padTop = 150) {
  let x0 = wan[0] - padL, x1 = wan[0] + padR, y0 = wan[1];
  for (const p of spots.values()) { x0 = Math.min(x0, p.x - padL); x1 = Math.max(x1, p.x + padR); y0 = Math.min(y0, p.y - padTop); }
  return { k: Math.max(minK, Math.min(1, w / (x1 - x0), h / (lanBottom - y0))), cx: (x0 + x1) / 2, cy: (lanBottom + y0) / 2 };
}
// Where the WAN node sits: `dist` away from the gateway gw ({x, y}) towards the outward anchor ({x, y}); the gateway's own
// spot when they coincide.
function wanSpot(gw, anchor, dist = 95) {
  const dx = anchor.x - gw.x, dy = anchor.y - gw.y, d = Math.hypot(dx, dy);
  return d < 1 ? [gw.x, gw.y] : [gw.x + (dx / d) * dist, gw.y + (dy / d) * dist];
}
// The graph's nodes each destination passes, in path order: Map dest -> [node id, ...] from an ispRouterGraph result
// (hops, collapsed runs, then the exit last). A destination in no node of the graph has no entry.
function ispPaths(g) {
  const out = new Map();
  for (const n of g.nodes) for (const d of n.dests) { if (!out.has(d)) out.set(d, []); out.get(d).push(n); }
  const m = new Map();
  for (const [d, ns] of out) {
    ns.sort((a, b) => (a.kind === 'exit') - (b.kind === 'exit') || a.depth - b.depth);
    m.set(d, ns.map((n) => n.id));
  }
  return m;
}
// The ISP routing behind a set of destinations (those under a cloud, Other included): which step of the ISP's trunk each one
// last passed, grouped. nodes: ispRouterGraph nodes (with dests). Returns [{id, label, sub, steps, dests: [..]}] busiest first;
// id '' collects destinations no ISP router was seen for.
function viaIsp(dests, nodes) {
  const hops = nodes.filter((n) => n.kind === 'router' || n.kind === 'run' || n.kind === 'more').sort((a, b) => a.depth - b.depth), out = new Map();
  for (const d of dests) {
    const mine = hops.filter((n) => n.dests.has(d)), last = mine[mine.length - 1], id = last ? last.id : '';
    if (!out.has(id)) out.set(id, { id, label: last ? last.label : '', sub: last ? last.sub : '', steps: mine.length, dests: [] });
    out.get(id).dests.push(d);
  }
  return [...out.values()].map((r) => ({ ...r, dests: r.dests.sort() })).sort((x, y) => y.dests.length - x.dests.length || (!x.id) - (!y.id) || (x.id < y.id ? -1 : 1));
}
// A node of that tree by its id, or null.
function treeFind(root, id) {
  if (!id) return root;
  let n = root;
  for (const c of root.children) if (id === c.id || id.startsWith(c.id + '>')) { n = c; break; }
  if (n === root) return null;
  while (n.id !== id) { const nx = n.children.find((c) => id === c.id || id.startsWith(c.id + '>')); if (!nx) return null; n = nx; }
  return n;
}
// Facts about a shared stretch ([a, b] pairs in route order, from sharedStretch): its two ends, length in km (km(a, b) between
// [lon, lat] points), the routers that lie on it and the ttl range it covers (overall `ttl` [lo, hi], and `ttls` per route), seen
// on the routes of `group` at the stretch's own places. Null when empty.
// The router just before and just after a shared stretch, for each route of `group`: {before, after}: Map dest ip -> {home: true}
// (upTo: how many hops came before it with no place of its own) | {dest: true} | {ip, ttl, asn, as_name, city, cc, via}. A route's stretch is the hops whose place is on the stretch; the
// hop before it is the nearest answered hop earlier on the path (none: the route starts at home), the hop after the nearest
// answered one later (none: the route ends inside the stretch, at the destination). Private hops and the destination's own
// address do not count as routers. `via` is how many unanswered hops (a gap in the hop numbers) lie between it and the stretch.
function stretchEnds(stretch, group, routes) {
  const before = new Map(), after = new Map();
  if (!stretch || !stretch.length) return { before, after };
  const keys = new Set([stretch[0][0], ...stretch.map((s) => s[1])].map(llKey));
  for (const ip of group) {
    const v = routes.get(ip), path = (v && v.path) || [], hops = (v && v.hops) || [];
    const ans = (i) => (hops[i] || []).find((h) => h && h.ip && !h.private && h.ip !== ip) || null;
    const ins = path.map((ll, i) => (keys.has(llKey(ll)) ? i : -1)).filter((i) => i >= 0);
    if (!ins.length) continue;
    const first = ins[0], last = ins[ins.length - 1];
    const ttlsIn = ins.flatMap((i) => (hops[i] || []).filter((h) => h && h.ip && !h.private && h.ip !== ip && h.ttl != null).map((h) => h.ttl));
    const pick = (i, edge, gap) => {
      const h = ans(i);
      return { ip: h.ip, ttl: h.ttl, asn: h.asn, as_name: h.as_name || '', city: h.city || '', cc: h.cc || '', via: edge != null && h.ttl != null && gap(h.ttl, edge) > 0 ? gap(h.ttl, edge) : 0 };
    };
    let b = { home: true, upTo: ttlsIn.length && Math.min(...ttlsIn) > 1 ? Math.min(...ttlsIn) - 1 : 0 };   // hops before the stretch with no place of their own (private, unplaced)
    for (let i = first - 1; i >= 0; i--) if (ans(i)) { b = pick(i, ttlsIn.length ? Math.min(...ttlsIn) : null, (t, e) => e - t - 1); break; }
    let a = { dest: true };
    for (let i = last + 1; i < path.length; i++) if (ans(i)) { a = pick(i, ttlsIn.length ? Math.max(...ttlsIn) : null, (t, e) => t - e - 1); break; }
    before.set(ip, b); after.set(ip, a);
  }
  return { before, after };
}
// The most common entry of such a map, with how many routes share it and how many other distinct hops there are:
// {top, n, others} (top null for an empty map). Entries compare by router address, 'home' and 'destination' as themselves.
const endKey = (x) => (x.home ? 'home' : x.dest ? 'dest' : x.ip);
function commonEnd(map) {
  const c = new Map();
  for (const x of map.values()) { const k = endKey(x), e = c.get(k) || { x, n: 0 }; e.n++; c.set(k, e); }
  const all = [...c.values()].sort((p, q) => q.n - p.n);
  return { top: all.length ? all[0].x : null, n: all.length ? all[0].n : 0, others: Math.max(0, all.length - 1) };
}
// One end hop as text: "Transit Alpha (AS64501) · 192.0.2.7 · Metro, hop 6 (via 2 unanswered hops)", 'Home', or 'destination'.
function endText(x) {
  if (!x) return '';
  if (x.home) return 'Home' + (x.upTo ? ` (hop${x.upTo === 1 ? '' : 's 1\u2013'}${x.upTo === 1 ? ' 1' : x.upTo} private or unplaced)` : '');
  if (x.dest) return 'destination';
  const net = x.asn ? `${String(x.as_name || '').split(' - ').pop().replace(/,.*$/, '') || 'AS' + x.asn} (AS${x.asn})` : '';
  return [net, x.ip, x.city, ].filter(Boolean).join(' · ') + (x.ttl != null ? `, hop ${x.ttl}` : '') + (x.via ? ` (via ${x.via} unanswered hop${x.via === 1 ? '' : 's'})` : '');
}
function stretchFacts(stretch, group, routes, km) {
  if (!stretch || !stretch.length) return null;
  const points = [stretch[0][0], ...stretch.map((s) => s[1])], keys = new Set(points.map(llKey)), routers = new Set();
  let len = 0;
  for (const [a, b] of stretch) len += km(a, b);
  const ttls = new Map();   // ip -> [lowest, highest] ttl of that route's hops inside the stretch
  let lo = Infinity, hi = -Infinity;
  for (const ip of group) {
    const v = routes.get(ip);
    ((v && v.path) || []).forEach((ll, i) => {
      if (!keys.has(llKey(ll))) return;
      for (const h of (v.hops || [])[i] || []) {
        if (!h || !h.ip || h.ip === ip || h.private) continue;
        routers.add(h.ip);
        if (h.ttl == null) continue;
        const r = ttls.get(ip) || [Infinity, -Infinity];
        r[0] = Math.min(r[0], h.ttl); r[1] = Math.max(r[1], h.ttl); ttls.set(ip, r);
        lo = Math.min(lo, h.ttl); hi = Math.max(hi, h.ttl);
      }
    });
  }
  return { from: points[0], to: points[points.length - 1], points, km: len, routers, ttls, ttl: ttls.size ? [lo, hi] : null };
}
// A saved route's hop groups, always an array (a trace that returned nothing has none), and its last hop: the last answering
// router of the last non-empty group, or null. The destination panel and the chooser read routes through these, never by index.
const routeHops = (rt) => (rt && Array.isArray(rt.hops) ? rt.hops : []);
function lastHopOf(rt) {
  const gs = routeHops(rt).filter((g) => Array.isArray(g) && g.length);
  return gs.length ? gs[gs.length - 1][gs[gs.length - 1].length - 1] || null : null;
}

// ---- Suggestions pane: what the user may send back about networks and names the map could not identify. The page sends
// nothing itself: these format text the person can read and edit, and build the link they open themselves.
const SUGGEST_ISSUE_URL = 'https://github.com/worldwise001/pewpew-map/issues/new';
const SUGGEST_MAX_BODY = 6000;   // GitHub refuses very long links: past this the text is copy-only
const mdCell = (s, n = 160) => String(s == null ? '' : s).replace(/\s+/g, ' ').replace(/[|`<>\\]/g, (c) => ({ '|': '\\|', '<': '&lt;', '>': '&gt;', '`': "'", '\\': '/' })[c]).trim().slice(0, n);
const suggestKey = (it) => `${it.kind}|${it.kind === 'name' ? it.name : it.asn}`;
const suggestNet = (it) => it.asn ? `AS${it.asn}${it.network ? ' ' + mdCell(it.network, 60) : ''}` : '-';
// items: /api/suggestions names then entities; picks: Map suggestKey -> {on, guess}. Only ticked items are included.
// The issue carries a hostname or a network, the token that stood out, a coarse traffic bucket and a host count; never a
// time or an address (the page may show how long a network has been seen, the issue does not).
function suggestIssue(items, picks) {
  const chosen = (items || []).filter((it) => picks && picks.get(suggestKey(it))?.on);
  if (!chosen.length) return { title: '', body: '', count: 0 };
  const guess = (it) => mdCell(picks.get(suggestKey(it)).guess) || '-';
  const names = chosen.filter((it) => it.kind === 'name'), ents = chosen.filter((it) => it.kind === 'entity');
  const parts = ['Suggestions from a pewpew-map user: names and networks the map could not identify. Public names and network facts only, reviewed and edited by hand.'];
  if (names.length) parts.push(`**Hostnames pewpath does not place**

| Hostname | Token | Network | What I think it is | Traffic |
|---|---|---|---|---|
${names.map((it) => `| ${mdCell(it.name)} | ${mdCell((it.tokens || []).join(', ')) || '-'} | ${suggestNet(it)} | ${guess(it)} | ${mdCell(it.size) || '-'} |`).join('\n')}`);
  if (ents.length) parts.push(`**Large networks pewpath has no facts for**

| Network | What I think it is | Traffic | Hosts |
|---|---|---|---|
${ents.map((it) => `| ${suggestNet(it)} | ${guess(it)} | ${mdCell(it.size) || '-'} | ${mdCell(it.hosts) || '-'} |`).join('\n')}`);
  return { title: `Identification suggestions (${chosen.length})`, body: parts.join('\n\n') + '\n', count: chosen.length };
}
// The prefilled-issue link, or null when there is nothing to send or the text is too long for a link (copy it instead).
function suggestUrl(issue, base = SUGGEST_ISSUE_URL) {
  if (!issue || !issue.count || issue.body.length > SUGGEST_MAX_BODY) return null;
  return `${base}?title=${encodeURIComponent(issue.title)}&body=${encodeURIComponent(issue.body)}`;
}

// "36 dest · 5,394 pkts": a row's count of destinations and the packets through it, shown before the (long) name.
const destPkts = (dests, pk) => `${dests} dest \u00b7 ${(pk || 0).toLocaleString('en-US')} pkts`;
// ---- search box: pure matching and ranking (js/search.js builds the entries from the page's state and draws the results)
// An address as a BigInt, or null: IPv4 dotted quad, or IPv6 in full or "::" form (an embedded IPv4 tail is not supported).
function ipToBig(s) {
  s = String(s || '').trim().toLowerCase();
  const m4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (m4) { const o = m4.slice(1).map(Number); return o.some((x) => x > 255) ? null : { v: 4, n: BigInt(((o[0] * 256 + o[1]) * 256 + o[2]) * 256 + o[3]) }; }
  if (!/^[0-9a-f:]+$/.test(s) || !s.includes(':') || s.split('::').length > 2) return null;
  const [a, b] = s.split('::'), head = a ? a.split(':') : [], tail = b === undefined ? [] : b ? b.split(':') : [];
  if (b === undefined ? head.length !== 8 : head.length + tail.length > 7) return null;
  const groups = b === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return { v: 6, n: groups.reduce((acc, g) => (acc << 16n) + BigInt(parseInt(g, 16)), 0n) };
}
// What an address-like query means: {kind: 'exact', ip} | {kind: 'prefix', text} | {kind: 'cidr', v, base, bits} | null.
function parseIpQuery(q) {
  const t = String(q || '').trim().toLowerCase();
  const c = /^([0-9a-f:.]+)\/(\d{1,3})$/.exec(t);
  if (c) {
    const a = ipToBig(c[1]), bits = +c[2];
    return a && bits <= (a.v === 4 ? 32 : 128) ? { kind: 'cidr', v: a.v, base: a.n, bits } : null;
  }
  const full = ipToBig(t);
  if (full) return { kind: 'exact', ip: full };
  if (/^\d{1,3}(\.\d{0,3}){1,3}$/.test(t) && t.includes('.')) return { kind: 'prefix', text: t };   // "203.0." or "64.2"
  if (/^[0-9a-f]{0,4}(:[0-9a-f]{0,4}){1,7}:?$/.test(t) && t.includes(':') && !/^:{3,}/.test(t)) return { kind: 'prefix', text: t };   // "2606:4700:"
  return null;
}
// An ASN query: "AS6939", "as 6939", or plain digits, as {n, as: whether it said AS}; else null.
function parseAsnQuery(q) {
  const m = /^(as)?\s*(\d{1,10})$/i.exec(String(q || '').trim());
  return m ? { n: +m[2], as: !!m[1] } : null;
}
// 3 exact, 2 prefix or inside the CIDR, 0 no match (substring is a text match, see textRank).
function ipRank(ip, P) {
  if (!P || !ip) return 0;
  const s = String(ip).toLowerCase();
  if (P.kind === 'prefix') return s.startsWith(P.text) ? (s === P.text ? 3 : 2) : 0;
  const a = ipToBig(s);
  if (!a) return 0;
  if (P.kind === 'exact') return a.v === P.ip.v && a.n === P.ip.n ? 3 : 0;
  const w = BigInt(P.v === 4 ? 32 : 128) - BigInt(P.bits);
  return a.v === P.v && (a.n >> w) === (P.base >> w) ? 2 : 0;
}
// 3 the whole text, 2 its start or a word's start, 1 anywhere inside, 0 not there.
function textRank(text, q) {
  const t = String(text || '').toLowerCase(), k = String(q || '').trim().toLowerCase();
  if (!t || !k) return 0;
  if (t === k) return 3;
  if (t.startsWith(k)) return 2;
  const i = t.indexOf(k);
  return i < 0 ? 0 : /[^a-z0-9]/.test(t[i - 1] || ' ') ? 2 : 1;
}
const SEARCH_KINDS = ['host', 'asn', 'route'];
const SEARCH_CAP = 8;
// Entries are {kind: 'host'|'asn'|'route', ips: [], names: [], asn: number|null, asnName: '', seen: ms-ago-ish number (bigger = more recent)}.
// The rank of one entry for a query, 0 when it does not match at all. An address query matches only addresses; an ASN query
// matches the number (and the network's name for a plain-text query); anything else is a case-insensitive text match on names.
function entryRank(e, q) {
  const text = String(q || '').trim();
  if (!text) return 0;
  const P = parseIpQuery(text), A = parseAsnQuery(text);
  let r = 0;
  if (P) for (const ip of e.ips || []) r = Math.max(r, ipRank(ip, P));
  if (A && e.asn != null) r = Math.max(r, e.asn === A.n ? 3 : String(e.asn).startsWith(String(A.n)) ? 2 : 0);
  if (!P && !A) {
    for (const n of [...(e.names || []), ...(e.ips || [])]) r = Math.max(r, textRank(n, text));
    if (e.asnName) r = Math.max(r, Math.min(2, textRank(e.asnName, text)));   // a network's name finds its hosts, below a name hit
  }
  return r;
}
// Matching entries grouped by kind (hosts, networks, routes), best first inside a group (rank, then recency, then label), at most
// `cap` rows each; `total` is the number that matched and `more` how many the cap hid.
function searchGroups(entries, q, cap = SEARCH_CAP) {
  const by = new Map(SEARCH_KINDS.map((k) => [k, []]));
  for (const e of entries || []) {
    const r = entryRank(e, q);
    if (r > 0 && by.has(e.kind)) by.get(e.kind).push({ e, r });
  }
  const out = [];
  for (const k of SEARCH_KINDS) {
    const rows = by.get(k).sort((a, b) => b.r - a.r || (b.e.seen || 0) - (a.e.seen || 0) || String(a.e.label || '').localeCompare(String(b.e.label || '')));
    if (rows.length) out.push({ kind: k, total: rows.length, rows: rows.slice(0, cap), more: Math.max(0, rows.length - cap) });
  }
  return out;
}
// ------------------------------------------------------------------ search by place (hop_places, /api/search/places)
// How the server says a hop was placed; `via:` takes one of these. "probable" (or "is:probable") keeps approximate places.
const PLACE_VIAS = ['name', 'asn', 'geoip', 'ix', 'edge', 'anycast', 'unplaced', 'traceroute'];
// The search box text as {text, vias, probable, keywords}: `via:name`, `via:asn` ... and `probable` are keywords, the rest is
// the free text the normal search and a city match use. An unknown `via:foo` stays text. Case-insensitive; order does not matter.
function parseSearch(q) {
  const out = { text: '', vias: [], probable: false, keywords: false }, rest = [];
  for (const w of String(q || '').trim().split(/\s+/).filter(Boolean)) {
    const m = /^via:([a-z]+)$/i.exec(w), lw = w.toLowerCase();
    if (m && PLACE_VIAS.includes(m[1].toLowerCase())) {
      if (!out.vias.includes(m[1].toLowerCase())) out.vias.push(m[1].toLowerCase());
      out.keywords = true;
    } else if (lw === 'probable' || lw === 'is:probable') { out.probable = true; out.keywords = true; }
    else rest.push(w);
  }
  out.text = rest.join(' ');
  return out;
}
// The query string for /api/search/places, or null when the box holds nothing worth asking it: no keyword and either under
// three letters or text that reads as an address (digits, dots, colons) or an AS number.
function placeQuery(parsed) {
  const t = parsed.text;
  if (!parsed.keywords && (t.length < 3 || /^[\da-f.:/]*[\d.:][\da-f.:/]*$/i.test(t) || /^as\d+$/i.test(t))) return null;
  const p = new URLSearchParams();
  if (t) p.set('q', t);
  if (parsed.vias.length) p.set('via', parsed.vias.join(','));
  if (parsed.probable) p.set('probable', '1');
  return p.toString();
}
// ------------------------------------------------------------------ packet health (the Health section of this machine's panel)
// Tone thresholds, in percent of packets: more warnings than this is amber, more errors than this is red.
const HEALTH_WARN_PCT = 5, HEALTH_ERR_PCT = 1;
const HEALTH_WINDOWS = [['5m', 'last 5 min'], ['1h', 'last hour'], ['all', 'since start']];
// "0.8%", "12%", "<0.1%", "0%"; '–' when there were no packets to take a share of.
function pctText(part, total) {
  if (!total) return '–';
  const p = (part / total) * 100;
  return part <= 0 ? '0%' : p < 0.1 ? '<0.1%' : p < 10 ? p.toFixed(1) + '%' : Math.round(p) + '%';
}
// 'none' with no packets, else 'err' above HEALTH_ERR_PCT errors, 'warn' above HEALTH_WARN_PCT warnings, else 'ok'.
function healthTone(win) {
  if (!win || !win.total) return 'none';
  const e = (win.errors / win.total) * 100, w = (win.warnings / win.total) * 100;
  return e > HEALTH_ERR_PCT ? 'err' : w > HEALTH_WARN_PCT ? 'warn' : 'ok';
}
// The one-line chip: "0.8% errors · 2.1% warnings", or "no packets yet".
function healthChip(win) {
  return win && win.total ? `${pctText(win.errors, win.total)} errors · ${pctText(win.warnings, win.total)} warnings` : 'no packets yet';
}
// Per-class rows for the table. `classes` is the server's capability list [{id, label, level, note, measurable}], `windows` its windows.
// seen: measurable classes with a count in any window, most in the last hour first; quiet: measurable ones never seen;
// blind: the ones this feed cannot see (never shown as 0%).
function healthRows(classes, windows) {
  const count = (c, w) => (windows[w] && windows[w].classes && windows[w].classes[c.id]) || 0;
  const seen = [], quiet = [], blind = [];
  for (const c of classes || []) {
    if (!c.measurable) { blind.push(c); continue; }
    const row = { ...c, counts: Object.fromEntries(HEALTH_WINDOWS.map(([w]) => [w, count(c, w)])) };
    (row.counts.all > 0 || row.counts['1h'] > 0 ? seen : quiet).push(row);
  }
  const info = (c) => c.level === 'info' ? 1 : 0;   // notes (capture gaps, routine resets) come after the real errors and warnings
  seen.sort((a, b) => info(a) - info(b) || b.counts['1h'] - a.counts['1h'] || b.counts.all - a.counts.all);
  return { seen, quiet, blind };
}
// The last hour as per-minute shares for the sparkline: [{t, e, w}] in percent (0 for a minute with no packets).
function healthSpark(series) {
  return (series || []).map(([t, total, e, w]) => ({ t, e: total ? (e / total) * 100 : 0, w: total ? (w / total) * 100 : 0 }));
}
// The colours of errors and warnings, shared by the bars, their legend and (in style.css, .hl-err / .hl-warn) the table.
const HEALTH_COLORS = { err: '#f87171', warn: '#fbbf24' };
// The minute of the series under x pixels of a chart w wide on the fixed axis (lib.js timeX), or null. series: [[minute start s, total, errors, warnings]].
function sparkAt(series, now, w, x, span = WINDOW_MS) {
  const T = now - span + (x / w) * span;
  const s = (series || []).find(([t]) => t * 1000 <= T && T < t * 1000 + 60000);
  return s ? { t: s[0], total: s[1], errors: s[2], warnings: s[3] } : null;
}
// The tooltip of one bar: the minute, then each share and its packet count. timeText(seconds) formats the minute.
function sparkTip(m, timeText) {
  if (!m) return '';
  if (!m.total) return `${timeText(m.t)}: no packets`;
  return `${timeText(m.t)}: errors ${pctText(m.errors, m.total)} (${m.errors.toLocaleString('en-US')}), warnings ${pctText(m.warnings, m.total)} (${m.warnings.toLocaleString('en-US')}) of ${m.total.toLocaleString('en-US')} packets`;
}
// The Health section as HTML: the chip, the windows, the classes, what cannot be measured, the worst remote hosts. data: the /api/health
// body (null while loading); label(ip) names a host for its chip; esc escapes. open: whether the <details> is open.
function healthHtml(data, esc, label = (ip) => ip, open = true) {
  const head = (chip, tone) => `<summary><b>Health</b> <span class="hl-chip hl-${tone}">${esc(chip)}</span></summary>`;
  if (!data) return `<details class="health" data-sect="health"${open ? ' open' : ''}>${head('loading…', 'none')}</details>`;
  const w = data.self.windows, tone = healthTone(w['1h']);
  const { seen, quiet, blind } = healthRows(data.classes, w);
  const head3 = HEALTH_WINDOWS.map(([k, t]) => `<th title="${esc(w[k].total.toLocaleString('en-US'))} packets">${esc(t)}</th>`).join('');
  const cell = (lvl, k) => {
    const t = w[k].total, n = w[k][lvl], limit = lvl === 'errors' ? HEALTH_ERR_PCT : HEALTH_WARN_PCT;
    const cls = !t ? 'none' : (n / t) * 100 > limit ? (lvl === 'errors' ? 'err' : 'warn') : 'ok';
    return `<td class="num hl-${cls}" title="${esc(n.toLocaleString('en-US'))} of ${esc(t.toLocaleString('en-US'))} packets">${esc(pctText(n, t))}</td>`;
  };
  const total = (lvl) => HEALTH_WINDOWS.map(([k]) => cell(lvl, k)).join('');
  const flows = w['1h'].flows != null ? `<tr class="hl-total"><td title="connections first seen in the window, and how many of them had their first error or warning in it">connections affected</td>${
    HEALTH_WINDOWS.map(([k]) => `<td class="num" title="${esc((w[k].flows_bad || 0).toLocaleString('en-US'))} of ${esc((w[k].flows || 0).toLocaleString('en-US'))} connections">${esc(pctText(w[k].flows_bad || 0, w[k].flows || 0))}</td>`).join('')}</tr>` : '';
  const rows = seen.map((r) => `<tr class="${r.level === 'info' ? 'hl-info' : ''}"><td title="${esc(r.note)}">${esc(r.label)} <span class="note">${r.level === 'info' ? 'not counted above' : r.level}</span></td>` +
    HEALTH_WINDOWS.map(([k]) => `<td class="num" title="${esc(r.counts[k].toLocaleString('en-US'))} packets">${esc(pctText(r.counts[k], w[k].total))}</td>`).join('') + '</tr>').join('');
  const sub = [data.synthetic ? '<div class="note guess">demo data: these packets are made up</div>' : '',
    `<div class="note">${esc(w.all.total.toLocaleString('en-US'))} packets since start, of this machine only; a share is of those packets</div>`].join('');
  const quietLine = quiet.length ? `<div class="note">none seen: ${quiet.map((c) => esc(c.label)).join(', ')}</div>` : '';
  const blindLine = blind.length ? `<div class="note">not measurable from this feed: ${blind.map((c) => `<span title="${esc(c.note)}">${esc(c.label)}</span>`).join(', ')}${data.feed_note ? ' (' + esc(data.feed_note) + ')' : ''}</div>` : '';
  const top = (data.top || []).length ? `<h4>Most errors by host <span class="empty">(click to jump)</span></h4><div class="chips">${data.top.map((t) =>
    `<span class="chip" data-node="${esc(t.ip)}" title="${esc(t.errors.toLocaleString('en-US'))} error packets of ${esc(t.packets.toLocaleString('en-US'))}">${esc(label(t.ip))} · ${esc(pctText(t.errors, t.packets))}</span>`).join('')}</div>` : '';
  return `<details class="health" data-sect="health"${open ? ' open' : ''}>${head(healthChip(w['1h']), tone)}${sub}
    <table class="hops hl-tbl"><tr><th></th>${head3}</tr>
    <tr class="hl-total"><td>errors</td>${total('errors')}</tr><tr class="hl-total"><td>warnings</td>${total('warnings')}</tr>${flows}${rows}</table>
    ${quietLine}${blindLine}<canvas class="spark" id="health-spark" title="errors (red) and warnings (amber) as a share of packets, per minute, last ${WINDOW_MS / 60000} minutes"></canvas>
    <div class="hl-legend"><span><i style="background:${HEALTH_COLORS.err}"></i>errors</span><span><i style="background:${HEALTH_COLORS.warn}"></i>warnings</span><span class="note">share of packets that minute; errors at the bottom, warnings stacked on top; hover a bar</span></div>${top}</details>`;
}
if (typeof module !== 'undefined') module.exports = { layerKey, layersOpen, toggleLayer, layersToJson, layersFromJson, SHOW_ISP_HOPS, hideHops, seenOrder, sortBySeen, fogDensity, fogAt, trimToLand, nearLL, geoSrcOf, builtAgo, geoSourceInfo, geoVoteRows, geoSourceHtml, shortSource, sectionOpen, setSectionOpen, geoSummary, voteWhen, geoSpread, GEO_AGREE_KM, fogSpan, destRttOf, kmLL, FIBRE_KM_PER_RTT_MS, routeFog, fogRanges, packetPath, knownPath, loadingBanner, LOADING_MAX_S, stretchEnds, commonEnd, endText, endKey, UNLOCATED, isDrawable, isPlaced, handoffEvidence, networkKind, destPkts, routeHops, lastHopOf, coordsHtml, panelHtml, unflipFeature, orderBadges, zs, deviceNaming, makerNote, makerHtml, macChange, hopIxsOf, cablesNearOf, placeOrder, createPanelNav,
  GEO_GUESS_NOTE, landingVisible, landingRadius, LANDING_MIN_K, cableUrl, landingUrl, landingCables, cableFacts, nearbyOf, dataAge, landingNote, hopIsGuess, hopDotIsGuess, traceSegStyle, geoVotesNote, geoConfNote, hopSourceBadge, hopWhere, hopProbable, PROBABLE_NOTE, hopDotNote, homeQuery,
  nodeRoles, latencyText, nodeSummary, greatCircleMid, backboneEdges, backboneStyle, agoShort, locSource, airportCodes, protoBadges, portChips, appName, appChips, bundleRoutes, dotPx, hitPx, winSize, peerNetworks, trunkEdges, trunkStyle, TRUNK_MIN, routesNear, segDist, routeRows, sharedStretch, routeHostOk, routeTree, treeFind, stretchFacts, ttlText, routeGroups, handoffKind, ispRoutes, ispRouterGraph, ispPaths, addWan, orgOf, tagOrgs, orgClusters, RATE_TAU, rateOf, sumRates, rateText, groupRouters, viaIsp, ispTree, ispTreeSpots, ispLayers, fitScale, slantGap, LABEL_SLANT, wanSpot, ispLinkAlpha, linkPull, nodeAt, HANDOFF_KINDS, suggestKey, suggestIssue, suggestUrl, SUGGEST_MAX_BODY };
if (typeof module !== 'undefined') Object.assign(module.exports, { ipToBig, parseIpQuery, parseAsnQuery, ipRank, textRank, entryRank, searchGroups, SEARCH_CAP, PLACE_VIAS, parseSearch, placeQuery });
if (typeof module !== 'undefined') Object.assign(module.exports, { HEALTH_WARN_PCT, HEALTH_ERR_PCT, HEALTH_WINDOWS, pctText, healthTone, healthChip, healthRows, healthSpark, healthHtml });

// ---- "This machine" view: the small computations behind its numbers and charts (js/view-machine.js draws them)
// A protocol name (as Wireshark names it) in one of the view's categories.
function protoCategory(name) {
  const n = String(name || '').toLowerCase();
  if (/^(tls|ssl|dtls)/.test(n)) return 'tls';
  if (n.startsWith('quic')) return 'quic';
  if (n.startsWith('http')) return 'http';
  if (/^(dns|mdns|llmnr)/.test(n)) return 'dns';
  if (n.startsWith('ssh')) return 'ssh';
  return 'other';
}
const PROTO_LABELS = { tls: 'TLS', quic: 'QUIC', http: 'HTTP', dns: 'DNS', ssh: 'SSH', other: 'other' };
// parts: [[id, label, n]] -> [{id, label, n, pct}], biggest first, empty parts dropped; pct is a share of the sum (0 when the sum is 0).
function shareSplit(parts) {
  const rows = (parts || []).filter(([, , n]) => n > 0), total = rows.reduce((a, [, , n]) => a + n, 0);
  return rows.map(([id, label, n]) => ({ id, label, n, pct: total ? (n * 100) / total : 0 })).sort((a, b) => b.n - a.n);
}
// protos: [[name, packets]] (a host's /api/host `protos`) in the dns / quic / tls / http / ssh / other split.
function protoSplit(protos) {
  const by = new Map();
  for (const [name, n] of protos || []) { const k = protoCategory(name); by.set(k, (by.get(k) || 0) + n); }
  return shareSplit([...by].map(([k, n]) => [k, PROTO_LABELS[k], n]));
}
// ---- the protocol breakdown with a small "other"
// A protocol name as the capture gives it, without the version: TLSv1.3 -> TLS, SSHv2 -> SSH, HTTP2 -> HTTP; anything else as is.
function protoName(name) {
  const n = String(name || '?');
  if (/^tlsv?[\d.]*$/i.test(n)) return 'TLS';
  if (/^sshv?[\d.]*$/i.test(n)) return 'SSH';
  if (/^http/i.test(n)) return 'HTTP';
  return n;
}
// protos: [[name, packets]] and gen: [[ 'tcp/8443', packets ]] (bare TCP/UDP/Data packets by service port; the host's /api/host `protos`
// and `protos_gen`) -> [[name, packets]] with versions merged, and the bare transport entries replaced by their ports (what the ports do not
// account for stays as TCP / UDP).
function protoNames(protos, gen) {
  const GENERIC = new Set(['TCP', 'UDP', 'Data']), by = new Map();
  let bare = 0;
  for (const [name, n] of protos || []) { if (GENERIC.has(name)) bare += n; else by.set(protoName(name), (by.get(protoName(name)) || 0) + n); }
  let named = 0;
  for (const [label, n] of gen || []) { by.set(label, (by.get(label) || 0) + n); named += n; }
  if (bare - named > 0) by.set('TCP/UDP, other ports', bare - named);
  return [...by];
}
// Rows [{label, n}] biggest first -> the rows to show: every protocol is named except the smallest ones, which are folded into one
// "other" row only while that tail stays at or under maxPct of the total (a tail of one row is just named); with the default 0 nothing is folded.
// Ties keep the label order.
const OTHER_FOLD_ABOVE = 0;   // percent: fold the smallest protocols into "other" while they stay at or under this share; 0 = never fold, show all
function foldTail(rows, maxPct = OTHER_FOLD_ABOVE) {
  const all = (rows || []).filter((r) => r.n > 0).sort((a, b) => b.n - a.n || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  const total = all.reduce((a, r) => a + r.n, 0);
  if (!total) return [];
  let k = all.length, tail = 0;   // (with maxPct 0 nothing is small enough: the loop does not run)   // k rows named; the rest is the tail
  while (k > 0 && (tail + all[k - 1].n) * 100 <= maxPct * total) { tail += all[k - 1].n; k--; }
  const rest = all.length - k;
  const named = rest <= 1 ? all : all.slice(0, k);
  const out = named.map((r) => ({ id: r.label, label: r.label, n: r.n, pct: (r.n * 100) / total }));
  if (rest > 1) out.push({ id: 'other', label: 'other', n: tail, pct: (tail * 100) / total, members: all.slice(k).map((r) => r.label) });
  return out;
}
// A share as text: <0.1% for a sliver, one decimal under 10%, whole percent above.
const shareText = (pct) => (pct > 0 && pct < 0.1 ? '<0.1%' : pct < 10 ? pct.toFixed(1) + '%' : Math.round(pct) + '%');
// A colour for a protocol that does not change between ticks: a fixed table for the well-known ones, otherwise a hue from the name.
const PROTO_COLORS = { TLS: '#34d399', QUIC: '#a78bfa', HTTP: '#f97316', DNS: '#38bdf8', mDNS: '#0ea5e9', SSH: '#f472b6', ICMP: '#facc15', ARP: '#94a3b8', NTP: '#2dd4bf', DHCP: '#fb7185', SSDP: '#c084fc', other: '#64748b' };
function protoColor(label) {
  if (PROTO_COLORS[label]) return PROTO_COLORS[label];
  let h = 0;
  for (let i = 0; i < label.length; i++) h = (h * 31 + label.charCodeAt(i)) >>> 0;
  return `hsl(${h % 360} 55% 60%)`;
}
// The whole thing for the view: the folded rows with a colour each.
const protoBreakdown = (protos, gen, maxPct = OTHER_FOLD_ABOVE) => foldTail(protoNames(protos, gen).map(([label, n]) => ({ label, n })), maxPct).map((r) => ({ ...r, color: protoColor(r.label) }));
// enc: {enc, plain, ctl, unk} bytes -> encrypted vs plain vs control vs unknown, with shares.
function encSplit(enc) {
  const e = enc || {};
  return shareSplit([['enc', 'encrypted', e.enc || 0], ['plain', 'plaintext', e.plain || 0], ['ctl', 'control', e.ctl || 0], ['unk', 'unknown', e.unk || 0]]);
}
// The n biggest rows by valueOf(row), biggest first; ties keep their order.
function topN(rows, n, valueOf = (r) => r[1]) {
  return (rows || []).map((r, i) => [r, i]).sort((a, b) => valueOf(b[0]) - valueOf(a[0]) || a[1] - b[1]).slice(0, n).map((x) => x[0]);
}
// Applications from /api/through ({ip: {apps: [{name, count}]}}): packets per program over the listed hosts, busiest first.
function appTotals(through, ips, n = 6) {
  const by = new Map();
  for (const ip of ips || []) for (const a of ((through || {})[ip] || {}).apps || []) by.set(a.name, (by.get(a.name) || 0) + a.count);
  return topN([...by], n);
}
// A counter's rate between two samples (never negative: a restart resets the counter).
const rateBetween = (prev, cur, dtSec) => (dtSec > 0 ? Math.max(0, (cur - prev) / dtSec) : 0);
// Keep the newest `cap` items of a ring buffer (an array), adding `item`.
function ringPush(buf, item, cap) { buf.push(item); if (buf.length > cap) buf.splice(0, buf.length - cap); return buf; }
// values -> [x, y] points in a w x h box (y down), scaled to the biggest value (at least floorMax, so a quiet line does not fill the box).
function sparkPoints(values, w, h, floorMax = 0, pad = 2) {
  const v = values || [], max = Math.max(floorMax, ...v, 0) || 1;
  return v.map((x, i) => [v.length > 1 ? (i * w) / (v.length - 1) : w, h - pad - (Math.max(0, x) / max) * (h - 2 * pad)]);
}
// The last hour of this machine's packets per second, from /api/health `self.series` ([minute, total, errors, warnings]).
const healthPps = (series) => (series || []).map(([, total]) => (total || 0) / 60);
// One reading of the live totals (the SSE `stats`: cumulative pkts and bytes, host count) against the previous one, dtSec apart:
// the packets per second, bits per second and host count shown in the top bar. The This machine view reads the very same snapshot.
function statSnapshot(prev, stats, dtSec) {
  return { pkts: stats.pkts, bytes: stats.bytes, hosts: stats.hosts, pps: rateBetween(prev.pkts, stats.pkts, dtSec), bps: rateBetween(prev.bytes, stats.bytes, dtSec) * 8 };
}
// The text of the three headline figures, built once for both the bar and the This machine view (so rounding, units and grouping match).
const statText = (snap, fmtBits) => ({ pps: Math.round(snap.pps).toLocaleString(), bps: fmtBits(snap.bps), hosts: snap.hosts.toLocaleString() });
// A fixed time axis for the time-series charts: x is a pure function of (t, now): now is the right edge, now - WINDOW_MS the left edge, so the
// line glides left as time passes and a young session fills only the right. Samples are [t ms, value].
// The one place the length of the time-series charts is set (This machine view, and the Health sparkline), and their bucket width.
const WINDOW_MS = 15 * 60000, CHART_BUCKET_MS = 10000;
const timeX = (t, now, w, span = WINDOW_MS) => ((Math.min(t, now) - (now - span)) / span) * w;
// The samples inside the window (older ones dropped; one stamped after now is drawn at now) as [x, y] points, y scaled to max.
function timePoints(samples, now, w, h, max, span = WINDOW_MS, pad = 2) {
  const m = max > 0 ? max : 1;
  return (samples || []).filter(([t]) => t >= now - span).map(([t, v]) => [timeX(t, now, w, span), h - pad - (Math.max(0, v) / m) * (h - 2 * pad)]);
}
// A bar for the bucket that starts at t0 (width bucketMs) on the same axis: left edge and width in pixels, clipped to the box.
function barSpan(t0, bucketMs, now, w, span = WINDOW_MS) {
  const x0 = ((t0 - (now - span)) / span) * w, x1 = Math.min(w, x0 + (bucketMs / span) * w);
  return { x: Math.max(0, x0), width: Math.max(0, x1 - Math.max(0, x0)) };
}
// Older coarse samples followed by newer fine ones, both [t, v]: the older ones that end before the first newer one starts are kept.
const mergeSeries = (older, newer, bucketMs = CHART_BUCKET_MS) => (newer.length ? older.filter(([t]) => t < newer[0][0] - bucketMs / 2).concat(newer) : older.slice());
// Samples [t ms, value] -> one mean per fixed bucket, stamped at the middle of the bucket (oldest first).
function bucketMeans(samples, bucketMs = CHART_BUCKET_MS) {
  const out = new Map();
  for (const [t, v] of samples || []) { const k = Math.floor(t / bucketMs), b = out.get(k) || [0, 0]; b[0] += v; b[1]++; out.set(k, b); }
  return [...out].sort((a, b) => a[0] - b[0]).map(([k, [sum, n]]) => [k * bucketMs + bucketMs / 2, sum / n]);
}
// The y maximum of a chart: jumps up at once to a new peak, comes down slowly (a fraction of the gap per call), never below floor.
const ratchetMax = (prev, peak, floor = 0, ease = 0.02) => Math.max(floor, peak >= prev ? peak : prev + (peak - prev) * ease);
// Top talkers with the direction split. peers: [[ip, total bytes both ways]], peersOut: {ip: bytes this machine sent to it}; received is
// the rest. sort: 'total' (default), 'out' (sent) or 'in' (received); the biggest n. outPct is the sent share of the total, for the bar.
function talkerRows(peers, peersOut, sort = 'total', n = 8) {
  const key = sort === 'out' || sort === 'in' ? sort : 'total';
  const rows = (peers || []).map(([ip, total]) => { const out = Math.min(total, Math.max(0, (peersOut || {})[ip] || 0)); return { ip, total, out, in: total - out, outPct: total ? (out / total) * 100 : 0 }; });
  return rows.sort((a, b) => b[key] - a[key] || b.total - a.total || (a.ip < b.ip ? -1 : 1)).slice(0, n);
}
// The two numbers of a row as text, with the same byte formatter as the rest of the view.
const talkerText = (row, fmtB) => ({ up: '\u2191 ' + fmtB(row.out), down: '\u2193 ' + fmtB(row.in) });
// ---- the ASN pane (js/panel-asn.js)
// What an ASN link or search result points at: a number ("8075", "AS8075") or, for an unannounced address block, its owner name
// ("owner:EXAMPLE-ICN21"). Returns {kind, asn | name, key} or null for anything else.
function asnTarget(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  if (/^owner:/i.test(s)) { const name = s.slice(6).trim(); return name ? { kind: 'owner', name, key: 'owner:' + name.toLowerCase() } : null; }
  const m = /^(?:as)?\s*(\d{1,10})$/i.exec(s), n = m ? +m[1] : 0;
  return n > 0 && n < 2 ** 32 ? { kind: 'asn', asn: n, key: 'asn:' + n } : null;
}
// The link for a network wherever one is shown: AS number (green dotted) and name; an address block with no ASN gets its owner name
// as the link (it opens the same pane, keyed by that name); nothing to link to is just text.
function asnLinkHtml(asn, name, esc, hue) {
  if (asn) return `<span class="asn-link" data-asn="${esc(asn)}" style="color:${hue(asn)}">AS${esc(asn)}</span> ${esc(name || '')}`;
  if (name) return `<span class="asn-link" data-asn="${esc('owner:' + name)}" title="an unannounced address block: it has an owner name but no ASN">${esc(name)}</span>`;
  return '';
}
// Everything the page already knows about one network, from the hosts and the saved routes (plain Maps, so it is testable):
// its hosts by traffic, the routers of it seen on paths (with the places they were put and the reply times), the routes that cross it
// (newest first), the cities and countries it shows up in, and the packets of its hosts (sent and received, since the page opened). hosts: ip -> host; routes: dest -> {hops, at}.
function asnGather(t, hosts, routes) {
  const mine = (asn, name) => (t.kind === 'asn' ? asn != null && +asn === t.asn : asn == null && !!name && String(name).toLowerCase() === t.name.toLowerCase());
  const names = new Map(), bump = (n) => { if (n) names.set(n, (names.get(n) || 0) + 1); };
  const hs = [];
  if (t.kind === 'asn') for (const h of hosts.values()) if (h.asn && +h.asn.asn === t.asn) { hs.push(h); bump(h.asn.name); }
  hs.sort((a, b) => (b.inb || 0) + (b.outb || 0) - ((a.inb || 0) + (a.outb || 0)) || (a.ip < b.ip ? -1 : 1));
  const hops = new Map(), rows = [], cities = new Map(), ccs = new Set();
  for (const [dest, v] of routes) {
    let n = 0;
    for (const g of v.hops || []) for (const x of g || []) {
      if (!x || !x.ip || x.private || !mine(x.asn, x.as_name)) continue;
      n++; bump(x.as_name);
      const e = hops.get(x.ip) || { ip: x.ip, name: x.name || '', city: x.city || '', cc: x.cc || '', how: (x.how || [])[0] || '', src: x.geo_src || '', rtts: [], dests: new Set() };
      if (x.rtt != null) e.rtts.push(x.rtt);
      e.dests.add(dest); hops.set(x.ip, e);
    }
    if (n) rows.push({ dest, at: v.at || 0, n });
  }
  for (const e of hops.values()) {
    if (e.cc) ccs.add(e.cc);
    if (e.city) { const k = e.city + '|' + e.cc, c = cities.get(k) || { city: e.city, cc: e.cc, n: 0 }; c.n++; cities.set(k, c); }
  }
  const rtt = (e) => (e.rtts.length ? { min: Math.min(...e.rtts), max: Math.max(...e.rtts) } : null);
  return {
    name: [...names].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map((x) => x[0])[0] || (t.kind === 'owner' ? t.name : ''),
    hosts: hs, routes: rows.sort((a, b) => b.at - a.at || b.n - a.n || (a.dest < b.dest ? -1 : 1)),
    hops: [...hops.values()].map((e) => ({ ...e, rtt: rtt(e), routes: e.dests.size })).sort((a, b) => b.routes - a.routes || (a.ip < b.ip ? -1 : 1)),
    cities: [...cities.values()].sort((a, b) => b.n - a.n || (a.city < b.city ? -1 : 1)), countries: [...ccs].sort(),
    sent: hs.reduce((a, h) => a + (h.outb || 0), 0), received: hs.reduce((a, h) => a + (h.inb || 0), 0),
  };
}
if (typeof module !== 'undefined') Object.assign(module.exports, { paneHeaderParts, paneHeaderHtml, asnTarget, asnLinkHtml, asnGather, OTHER_FOLD_ABOVE, shareText, HEALTH_COLORS, sparkAt, sparkTip, protoName, protoNames, foldTail, protoColor, protoBreakdown, talkerRows, talkerText, WINDOW_MS, CHART_BUCKET_MS, barSpan, mergeSeries, timeX, timePoints, bucketMeans, ratchetMax, statText, statSnapshot, protoCategory, shareSplit, protoSplit, encSplit, topN, appTotals, rateBetween, ringPush, sparkPoints, healthPps });

// ------------------------------------------------------------------ the Trace tool (js/view-trace.js)
// A typed target -> {host, kind: 'ip4' | 'ip6' | 'name' | '', ok, why}. Mirrors the server (customtrace.py), which has the last word:
// this only gives an answer before Run is pressed. A pasted URL or host:port is cut down to its host.
const TRACE_NAME = /^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
function traceHost(text) {
  let s = String(text == null ? '' : text).trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/, 1)[0];
  s = s.slice(s.lastIndexOf('@') + 1);
  if (s.startsWith('[')) return s.slice(1).split(']', 1)[0];
  if ((s.match(/:/g) || []).length === 1) s = s.split(':', 1)[0];
  return s.length <= 253 ? s.trim().replace(/\.$/, '') : '';
}
function traceV4Why(ip) {
  const [a, b, c] = ip.split('.').map(Number);
  if (a === 127) return 'a loopback address';
  if (a === 169 && b === 254) return 'a link-local address';
  if (a >= 224 && a <= 239) return 'a multicast address';
  if (a === 0) return 'an unspecified address';
  if (a === 100 && b >= 64 && b <= 127) return 'a carrier-grade NAT address';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 240 || (a === 192 && b === 0 && c === 2) ||
    (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) || (a === 198 && (b === 18 || b === 19))) return 'a private address';
  return '';
}
function traceV6Why(ip) {
  const x = ip.toLowerCase();
  const m = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (m) return traceV4Why(m[1]);
  if (x === '::1') return 'a loopback address';
  if (x === '::') return 'an unspecified address';
  if (/^fe[89ab]/.test(x)) return 'a link-local address';
  if (/^f[cd]/.test(x)) return 'a private address';
  if (x.startsWith('ff')) return 'a multicast address';
  if (x.startsWith('2001:db8')) return 'a private address';
  return '';
}
function traceTarget(text) {
  const host = traceHost(text);
  if (!host) return { host: '', kind: '', ok: false, why: '' };
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) && host.split('.').every((n) => +n <= 255)) {
    const why = traceV4Why(host);
    return { host, kind: 'ip4', ok: !why, why: why ? `${host} is ${why}: only public addresses can be traced here` : '' };
  }
  if (host.includes(':') && /^[0-9a-f:.]+$/i.test(host) && (host.match(/:/g) || []).length >= 2) {
    const why = traceV6Why(host);
    return { host, kind: 'ip6', ok: !why, why: why ? `${host} is ${why}: only public addresses can be traced here` : '' };
  }
  if (TRACE_NAME.test(host) && /[a-z_]/i.test(host)) return { host, kind: 'name', ok: true, why: '' };
  return { host, kind: '', ok: false, why: 'that is not a host name or an IP address' };
}
// The hop table of a trace, in TTL order: one row per hop, a hop with no reply as a row of its own.
function traceRows(hops) {
  return (hops || []).slice().sort((a, b) => (a.ttl || 0) - (b.ttl || 0)).map((h) => {
    const g = h.geo || {}, place = [g.city, g.cc].filter(Boolean).join(', ');
    return { ttl: h.ttl, ip: h.ip || '', silent: !h.ip, name: h.name || '', asn: h.asn || '', net: h.as_name || h.owner || '', private: !!h.private,
      place, src: place ? ((h.how || [])[0] || g.loc_src || 'GeoIP') : '', rtt: h.rtt == null ? null : h.rtt, pings: h.pings || [], method: h.method || '', ix: h.ix && h.ix.name ? h.ix.name : (typeof h.ix === 'string' ? h.ix : ''), hop: h };
  });
}
// What a trace came to: hops that answered, the round trip of the last that did, whether the target itself replied, the countries and
// networks crossed in order, and where it went blind: a run of hops with no reply at the end (the target was not reached) or the longest one in the middle.
function traceSummary(hops, target) {
  const rows = traceRows(hops), answered = rows.filter((r) => !r.silent), last = answered[answered.length - 1];
  const countries = [], nets = [], seenNet = new Set();
  for (const r of answered) {
    const cc = r.hop.geo && r.hop.geo.cc;
    if (cc && !countries.includes(cc)) countries.push(cc);
    if (r.asn && !seenNet.has(String(r.asn))) { seenNet.add(String(r.asn)); nets.push({ asn: String(r.asn), name: r.net }); }
  }
  let blind = null, run = null;
  for (const r of rows) {
    if (r.silent) { if (!run) run = { from: r.ttl, n: 0 }; run.n++; run.to = r.ttl; }
    else { if (run && (!blind || run.n > blind.n)) blind = { ...run, end: false }; run = null; }
  }
  if (run) blind = { ...run, end: true };   // the trace ends in silence: it went blind there
  const reached = !!last && !!target && last.ip === target;
  return { hops: answered.length, total: rows.length, rtt: last ? last.rtt : null, reached, countries, nets, blind };
}
// The recent custom traces, newest first, one per target, at most `cap`: [{target, ip, name, at, hops, rtt, reached}].
function traceHistoryAdd(list, entry, cap = 8) {
  return [entry, ...(list || []).filter((e) => e.target !== entry.target)].slice(0, cap);
}
// Why a Trace start failed, in words: status 0/null when nothing came back (network failure or timeout); `body` is the parsed JSON or null.
function traceFailure(status, body) {
  if (!status) return 'the server did not answer';
  if (status === 404 || status === 405 || status === 501) return 'this server is older than the page: restart pewpew-map';
  if (body && typeof body.error === 'string' && body.error) return body.error;
  if (status === 429) return 'too many traces started; try again shortly';
  if (status === 403) return 'the server refused the request';
  return `the server answered ${status}`;
}
// The route being examined (selected, listed or a finished manual trace) is drawn in this colour, so it stands out from the traffic and the colour-by
// modes (a test keeps it clear of every colour in modes.js). One place to tune it.
const SELECTED_ROUTE_COLOR = '#ff00bb';
const routeInk = (selected, base) => (selected ? SELECTED_ROUTE_COLOR : base);
// ---- segments and runs: the pure parts of the segment pane and the route pane
// A segment is the stretch between two adjacent points of a route, keyed by the two places (the same key sharedStretch uses), home first.
const segKey = (a, b) => llKey(a) + '>' + llKey(b);
// The segments of a route drawn through pts (home first): [{i, key, a, b}], i being the index of b. A pair at one place, or with an
// undrawable end, is not a segment (nothing is drawn there).
function routeSegs(pts) {
  const out = [];
  for (let i = 1; i < (pts || []).length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (!isDrawable(a) || !isDrawable(b) || llKey(a) === llKey(b)) continue;
    out.push({ i, key: segKey(a, b), a, b });
  }
  return out;
}
const ispLinkKey = (l) => (l ? `${l.a.key || l.a.id}>${l.b.key || l.b.id}` : '');   // a link of the Home graph survives a relayout under this key
// What a click on a link of the Home graph opens. l: {a, b, dests} with each end {kind, ips} (the addresses of its routers; the WAN has
// none and stands for home). A link into a cloud opens the route pane of its most recently traced destination; a link between the WAN or a
// step and a step opens the segment pane for the stretch of a route that ends at B, keyed as routeSegs keys it (the place before B on the drawn
// line, then B's place), using the newest route through both ends. null when nothing is drawn there (the gateway link, hops with no place,
// both ends at one place). Returns {type: 'route', ip} | {type: 'segment', key, ip} | null.
function ispEdgeTarget(l, routes, home) {
  if (!l || !l.a || !l.b || l.a.kind === 'gateway') return null;
  const dests = [...(l.dests || [])].filter((ip) => routes.has(ip)).sort((x, y) => (routes.get(y).at || 0) - (routes.get(x).at || 0) || (x < y ? -1 : 1));
  if (l.b.kind === 'exit') return dests.length ? { type: 'route', ip: dests[0] } : null;
  const at = (v, ips) => (v.hops || []).findIndex((g) => (g || []).some((h) => h && ips.includes(h.ip)));
  for (const ip of dests) {
    const v = routes.get(ip), ib = at(v, l.b.ips || []);
    if (ib < 0 || !isDrawable((v.path || [])[ib])) continue;
    if (l.a.kind !== 'wan' && !(at(v, l.a.ips || []) >= 0 && at(v, l.a.ips || []) < ib)) continue;
    const pts = [home, ...(v.full || v.path || []).filter(isDrawable)], pb = v.path[ib], i = pts.findIndex((p, j) => j > 0 && llKey(p) === llKey(pb));
    if (i < 1 || llKey(pts[i - 1]) === llKey(pb)) continue;
    return { type: 'segment', key: segKey(pts[i - 1], pb), ip };
  }
  return null;
}
// The routes that contain a segment: lists is [{ip, pts, at}] (pts as routeSegs takes them, at: when it was traced); newest first, then by address.
function segmentRoutes(lists, key) {
  return (lists || []).filter((r) => routeSegs(r.pts).some((s) => s.key === key)).sort((x, y) => (y.at || 0) - (x.at || 0) || (x.ip < y.ip ? -1 : 1));
}
// Can two places this far apart answer this fast? The least round trip is the distance through fibre (FIBRE_KM_PER_RTT_MS km per ms of round
// trip). verdict: 'unknown' without a delta, 'implausible' when the delta falls more than `slack` ms short of that, else 'ok'. A single reply
// time is noisy (a router answers when it gets to it), so this is a flag for a person to look at, not a verdict.
function segmentFloor(km, deltaMs, slack = 1) {
  const floorMs = km > 0 ? km / FIBRE_KM_PER_RTT_MS : 0;
  const verdict = deltaMs == null ? 'unknown' : deltaMs + slack < floorMs ? 'implausible' : 'ok';
  return { km, floorMs, deltaMs: deltaMs == null ? null : deltaMs, verdict };
}
// min, median and max of a list of numbers ({n: 0} when empty).
function runStats(vals) {
  const v = (vals || []).filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0, min: null, median: null, max: null };
  const m = v.length >> 1;
  return { n: v.length, min: v[0], median: v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2, max: v[v.length - 1] };
}
// The least reply time of an address in one stored run ({hops: [{ttl, ip, rtt}]}), or null; 'home' is 0.
// `ip` may be a list of addresses (the routers at one dot): the least reply time of any of them.
const runRtt = (run, ip) => {
  if (ip === 'home') return 0;
  const set = new Set([].concat(ip)), r = ((run && run.hops) || []).filter((h) => set.has(h.ip) && h.rtt != null).map((h) => +h.rtt);
  return r.length ? Math.min(...r) : null;
};
// The index of the hop group of a saved route ({path, hops}) that sits at a place: the dot at the same tenth of a degree, else the nearest
// within 0.6 degrees (the reach routeFog uses), else -1.
function routeGroupAt(v, ll) {
  const path = (v && v.path) || [], k = llKey(ll);
  const exact = path.findIndex((p) => llKey(p) === k);
  if (exact >= 0) return exact;
  let bi = -1, bd = 0.6;
  path.forEach((p, i) => { const d = Math.hypot((p[0] - ll[0]) * Math.cos(ll[1] * Math.PI / 180), p[1] - ll[1]); if (d < bd) { bd = d; bi = i; } });
  return bi;
}
// The round-trip difference between two addresses of a route, run by run, newest first: [{started, ms}] for the runs where both replied
// (ipA 'home' for the first segment). A negative difference happens: replies to the far hop can come back by a faster way.
function segmentDeltas(runs, ipA, ipB) {
  const out = [];
  for (const run of runs || []) {
    const a = runRtt(run, ipA), b = runRtt(run, ipB);
    if (a != null && b != null) out.push({ started: run.started, ms: b - a });
  }
  return out;
}
// What changed between two runs of one route: the hops at a ttl that answered from another address, appeared or went silent:
// [{ttl, from, to}] ('' for no answer), by ttl; `same` counts the hops that did not change.
function runDiff(older, newer) {
  const at = (run) => { const m = new Map(); for (const h of (run && run.hops) || []) if (h.ttl != null) m.set(+h.ttl, h.ip || ''); return m; };
  const x = at(older), y = at(newer), ttls = [...new Set([...x.keys(), ...y.keys()])].sort((p, q) => p - q), changed = [];
  let same = 0;
  for (const t of ttls) {
    const from = x.get(t) || '', to = y.get(t) || '';
    if (from === to) same++; else changed.push({ ttl: t, from, to });
  }
  return { changed, same };
}
// The hop count estimated from the TTL of a host's packets, in words: an estimate (the way back can differ from the way out), so "about".
const hopsAbout = (est) => (est == null ? '' : `about ${est} hop${est === 1 ? '' : 's'}`);
// The highest hop number that answered in a trace's hops (0 when none did).
const traceLastTtl = (hops) => Math.max(0, ...(hops || []).filter((h) => h && h.ip && h.ttl != null).map((h) => +h.ttl));
// A note when the hop count a trace reached is further than `gap` from the estimate, else ''. Only a note: the estimate is for the way back, and
// routers that stay silent make a trace look shorter. (The same rule as hopest.trace_suspect.)
function traceSuspect(lastTtl, est, gap = 4) {
  if (est == null || !lastTtl || Math.abs(lastTtl - est) <= gap) return '';
  return `the trace reached hop ${lastTtl}, but the packets from this host suggest ${hopsAbout(est)} away`;
}
// How a hop was found: 'tcp' when the TCP-SYN retry answered it (the usual UDP probes are the default, so they get no mark), as a short tag and
// a sentence for its tooltip; '' for UDP or an older trace that did not record it.
const hopMethodTag = (h) => (h && h.method === 'tcp' ? 'tcp' : '');
const hopMethodTip = (h) => (h && h.method === 'tcp' ? 'found with TCP-SYN probes: the usual UDP probes did not get this far' : '');
// What the TCP retry of a trace came to, from the trace the server serves ({method, tcp_port, tried: [{port, reached, last_ttl}], hops}): '' when
// no retry was made, else one sentence.
function traceMethodNote(t) {
  if (!t) return '';
  if (t.method === 'tcp') return `TCP-SYN probes (port ${t.tcp_port || 443}) got further than the usual UDP ones, so they supply the later hops`;
  const tried = t.tried || [];
  return tried.length ? `TCP-SYN probes (port ${tried.map((x) => x.port).join(', ')}) were tried and got no further than UDP` : '';
}
// Pings to one hop, as the server collects them ([ms or null per echo request, in order]): how many were sent and answered, the fastest, the
// average and the share lost.
function pingSummary(pings) {
  const p = pings || [], got = p.filter((x) => x != null);
  return { n: p.length, got: got.length, min: got.length ? Math.min(...got) : null, avg: got.length ? got.reduce((a, b) => a + b, 0) / got.length : null,
    loss: p.length ? Math.round((100 * (p.length - got.length)) / p.length) : 0 };
}
// What a hop row says about its pings: each reply as it came ("-" for none), then, once all `total` are in, the fastest, the average and the loss;
// "no reply" when every one was lost.
function pingText(pings, total = 4) {
  const p = pings || [];
  if (!p.length) return '';
  const s = pingSummary(p), f = (x) => x.toFixed(x < 10 ? 1 : 0);
  if (p.length >= total && !s.got) return 'no reply';
  const each = p.map((x) => (x == null ? '-' : f(x))).join(' \u00b7 ');
  return p.length >= total ? `${each} ms\nmin ${f(s.min)} \u00b7 avg ${f(s.avg)} \u00b7 loss ${s.loss}%` : each + ' ms';
}
// ---- the Trace tool's own globe: where to turn and zoom to see a path, where the globe sits beside the panel, and the view saved on entering
// Turn and zoom that put every point of a path in view: rot is the d3 rotation for the middle of the points, gz the globe zoom (1 = the whole
// globe fits the free area), spread the farthest point's distance from the middle in radians. One point (or none) gives no fit (null).
function traceFit(pts, maxZoom = 3) {
  const p = (pts || []).filter((q) => q && Number.isFinite(q[0]) && Number.isFinite(q[1]));
  if (p.length < 2) return null;
  const r = Math.PI / 180, vec = p.map(([lo, la]) => [Math.cos(la * r) * Math.cos(lo * r), Math.cos(la * r) * Math.sin(lo * r), Math.sin(la * r)]);
  const m = [0, 1, 2].map((i) => vec.reduce((a, v) => a + v[i], 0) / vec.length), n = Math.hypot(...m);
  const c = n < 1e-9 ? [p[0][0], 0] : [Math.atan2(m[1], m[0]) / r, Math.asin(Math.max(-1, Math.min(1, m[2] / n))) / r];
  const cv = [Math.cos(c[1] * r) * Math.cos(c[0] * r), Math.cos(c[1] * r) * Math.sin(c[0] * r), Math.sin(c[1] * r)];
  const spread = Math.max(...vec.map((v) => Math.acos(Math.max(-1, Math.min(1, v[0] * cv[0] + v[1] * cv[1] + v[2] * cv[2])))));
  // the free area is 1.16 globe radii from its middle to its nearest edge: keep the farthest point inside 80% of that
  const gz = spread < 1e-6 ? maxZoom : Math.max(1, Math.min(maxZoom, (0.8 * 1.16) / Math.sin(Math.min(spread, Math.PI / 2))));
  return { rot: [-c[0], Math.max(-70, Math.min(70, -c[1]))], gz, spread, centre: c };
}
// Rotation part-way from one to another, turning the short way round (t from 0 to 1).
function lerpRot(from, to, t) {
  const dl = ((to[0] - from[0] + 540) % 360) - 180;
  return [from[0] + dl * t, from[1] + (to[1] - from[1]) * t];
}
// Where the globe sits when a panel takes one side: the panel on the left (wide screen) leaves the area to its right, a panel across the top
// (narrow screen) the area below it; rightX is the left edge of a panel on the right, if one is showing. Returns the globe's middle and the
// radius at zoom 1, in the page's own formula (0.43 of the smaller side).
function traceViewport(W, H, bar, rightX, narrow = 760) {
  let x0 = 0, y0 = 60, x1 = rightX > 0 && rightX < W ? rightX : W, y1 = H;
  if (bar) { if (W >= narrow) x0 = bar.right + 12; else y0 = bar.bottom + 8; }
  const w = Math.max(80, x1 - x0), h = Math.max(80, y1 - y0);
  return { cx: x0 + w / 2, cy: y0 + h / 2, r: Math.min(w, h) * 0.43, w, h };
}
// The view state the tool replaces, taken on opening and put back on closing; the tool's globe starts clean: the globe on, spinning, the
// cable layer and any selection off, turned to home at zoom 1. (The view mode, the zoom transforms and the selection are the caller's.)
const TRACE_KEYS = ['view', 'globe', 'gz', 'spin', 'showInfra', 'paused'];
function traceSave(S) {
  const snap = {}; for (const k of TRACE_KEYS) snap[k] = S[k];
  return Object.assign(snap, { rot: S.rot.slice(), zt: Object.assign({}, S.zt), sel: S.sel });
}
function traceEnter(S, home) {
  S.globe = true; S.spin = false; S.showInfra = false; S.gz = 1;
  S.rot = home ? [-home[0], Math.max(-70, Math.min(70, -home[1]))] : [0, -20];
}
function traceRestore(S, snap) {
  for (const k of ['globe', 'gz', 'spin', 'showInfra', 'paused']) S[k] = snap[k];
  S.rot = snap.rot.slice(); Object.assign(S.zt, snap.zt);   // in place: other code holds S.zt
}
if (typeof module !== 'undefined') Object.assign(module.exports, { routeGroupAt, segKey, routeSegs, segmentRoutes, segmentFloor, runStats, runRtt, segmentDeltas, runDiff, hopsAbout, traceLastTtl, traceSuspect, hopMethodTag, hopMethodTip, traceMethodNote, SELECTED_ROUTE_COLOR, routeInk, traceFit, lerpRot, traceViewport, traceSave, traceEnter, traceRestore, pingSummary, pingText, traceFailure, traceHost, traceTarget, traceRows, traceSummary, traceHistoryAdd });

// ---- fog of war: a coarse lon/lat grid of "how well known is this place". Pure helpers; js/fog-of-war.js draws it.
// Cells are FOG_DEG degrees square (72 x 36 = 2592). `clar` is earned by saved routes and re-fogs slowly (hours); `live` is
// lit by traffic flowing now and fades in about a minute. Nothing here is proportional to the number of routes except
// fogRouteCells, which the page runs once when its routes change.
const FOG_DEG = 5, FOG_NX = 360 / FOG_DEG, FOG_NY = 180 / FOG_DEG, FOG_N = FOG_NX * FOG_NY;
const FOG_TAU_CLEAR = 18 * 3600, FOG_TAU_LIVE = 45;   // seconds: a route observed now is half as clear after about 12 hours
function fogIndex(lon, lat) {
  const ix = Math.min(FOG_NX - 1, Math.floor((((lon + 180) % 360) + 360) % 360 / FOG_DEG));
  const iy = Math.min(FOG_NY - 1, Math.max(0, Math.floor((lat + 90) / FOG_DEG)));
  return iy * FOG_NX + ix;
}
const fogCellLL = (i) => [-180 + ((i % FOG_NX) + 0.5) * FOG_DEG, -90 + (Math.floor(i / FOG_NX) + 0.5) * FOG_DEG];   // the cell's centre
const fogCellBox = (i) => { const x = -180 + (i % FOG_NX) * FOG_DEG, y = -90 + Math.floor(i / FOG_NX) * FOG_DEG; return [x, y, x + FOG_DEG, y + FOG_DEG]; };
const fogGrid = () => ({ clar: new Float32Array(FOG_N), live: new Float32Array(FOG_N), v: 0 });   // v: bumped on every change, a cache key
// The cells under the great circle from a to b ([lon, lat]), in order, pushed onto `out` (consecutive repeats skipped).
function fogSegCells(a, b, out) {
  const r = Math.PI / 180, la = a[1] * r, lb = b[1] * r, oa = a[0] * r, ob = b[0] * r;
  const ax = Math.cos(la) * Math.cos(oa), ay = Math.cos(la) * Math.sin(oa), az = Math.sin(la);
  const bx = Math.cos(lb) * Math.cos(ob), by = Math.cos(lb) * Math.sin(ob), bz = Math.sin(lb);
  const d = Math.acos(Math.max(-1, Math.min(1, ax * bx + ay * by + az * bz)));
  const n = Math.max(1, Math.ceil(d / (FOG_DEG * r * 0.5))), sd = Math.sin(d);
  for (let i = 0; i <= n; i++) {
    const t = i / n, ka = sd < 1e-9 ? 1 - t : Math.sin((1 - t) * d) / sd, kb = sd < 1e-9 ? t : Math.sin(t * d) / sd;
    const x = ka * ax + kb * bx, y = ka * ay + kb * by, z = ka * az + kb * bz;
    const c = fogIndex(Math.atan2(y, x) / r, Math.asin(Math.max(-1, Math.min(1, z))) / r);
    if (out[out.length - 1] !== c) out.push(c);
  }
  return out;
}
// The distinct cells a path of placed points passes through, as an Int16Array (null points are skipped, never bridged).
function fogRouteCells(pts) {
  const seen = new Set(); let prev = null;
  for (const p of pts) {
    if (!p) { prev = null; continue; }
    const out = []; if (prev) fogSegCells(prev, p, out); else out.push(fogIndex(p[0], p[1]));
    for (const c of out) seen.add(c);
    prev = p;
  }
  return Int16Array.from(seen);
}
// Mark cells known. level 0..1 (1: seen just now); a cell keeps the clearest it has had. Returns whether anything changed.
function fogObserve(g, cells, level = 1, live = false) {
  const arr = live ? g.live : g.clar; let ch = false;
  for (let i = 0; i < cells.length; i++) { const c = cells[i]; if (level > arr[c] + 1e-3) { arr[c] = level; ch = true; } }
  if (ch) g.v++;
  return ch;
}
// One pass over the grid: clarity re-fogs over hours, the live glow over a minute. Values under 0.01 snap to 0.
function fogDecay(g, dt, tauClear = FOG_TAU_CLEAR, tauLive = FOG_TAU_LIVE) {
  const kc = Math.exp(-dt / tauClear), kl = Math.exp(-dt / tauLive); let ch = false;
  for (let i = 0; i < FOG_N; i++) {
    let c = g.clar[i], l = g.live[i];
    if (c) { c *= kc; if (c < 0.01) c = 0; g.clar[i] = c; ch = true; }
    if (l) { l *= kl; if (l < 0.01) l = 0; g.live[i] = l; ch = true; }
  }
  if (ch) g.v++;
  return ch;
}
const fogAgeLevel = (ageSec, tau = FOG_TAU_CLEAR) => Math.exp(-Math.max(0, ageSec) / tau);   // how clear a route last seen ageSec ago still is
const fogLevel = (g, i) => Math.max(g.clar[i], g.live[i]);   // 0 unknown .. 1 clear
// Cells whose centre is within `radius` radians of the point (lon, lat), plus a margin for the cell's own size: what a globe shows.
let fogVecs = null;
function fogVisibleCells(lon, lat, radius, out = []) {
  if (!fogVecs) {
    fogVecs = new Float32Array(FOG_N * 3);
    for (let i = 0; i < FOG_N; i++) { const [o, a] = fogCellLL(i), r = Math.PI / 180; fogVecs[i * 3] = Math.cos(a * r) * Math.cos(o * r); fogVecs[i * 3 + 1] = Math.cos(a * r) * Math.sin(o * r); fogVecs[i * 3 + 2] = Math.sin(a * r); }
  }
  const r = Math.PI / 180, cx = Math.cos(lat * r) * Math.cos(lon * r), cy = Math.cos(lat * r) * Math.sin(lon * r), cz = Math.sin(lat * r);
  const lim = Math.cos(Math.min(Math.PI, radius + FOG_DEG * r * 0.75));
  out.length = 0;
  for (let i = 0; i < FOG_N; i++) if (fogVecs[i * 3] * cx + fogVecs[i * 3 + 1] * cy + fogVecs[i * 3 + 2] * cz >= lim) out.push(i);
  return out;
}
if (typeof module !== 'undefined') Object.assign(module.exports, { FOG_DEG, FOG_NX, FOG_NY, FOG_N, FOG_TAU_CLEAR, FOG_TAU_LIVE, fogIndex, fogCellLL, fogCellBox, fogGrid, fogSegCells, fogRouteCells, fogObserve, fogDecay, fogAgeLevel, fogLevel, fogVisibleCells });
// Fog path width by use. An idle hidden-hop gap is thin, a busy one fat: `fogUsageWidth` turns the smoothed packet and byte rates over
// the path (sumRates: already averaged over RATE_TAU, so no flicker) into a multiplier for the fog band's widths, FOG_W_MIN idle up
// to FOG_W_MAX, on a log scale so a trickle shows and a flood does not swamp the map; `easeWidth` moves the drawn width toward it a
// little each frame, so it eases up and down. The fade at both ends and the thick middle (fogDensity) are drawn per piece as before.
const FOG_W_MIN = 0.45, FOG_W_MAX = 1.9, FOG_W_FULL_PPS = 300, FOG_W_FULL_BPS = 3e6, FOG_W_EASE_MS = 900;
function fogUsageWidth(pps, bps, min = FOG_W_MIN, max = FOG_W_MAX) {
  const n = (x, full) => { x = +x; return x > 0 && Number.isFinite(x) ? Math.min(1, Math.log1p(x) / Math.log1p(full)) : 0; };
  return min + (max - min) * Math.max(n(pps, FOG_W_FULL_PPS), n(bps, FOG_W_FULL_BPS));
}
function easeWidth(cur, target, dtMs, tauMs = FOG_W_EASE_MS) {
  if (!Number.isFinite(target)) return Number.isFinite(cur) ? cur : FOG_W_MIN;
  if (!Number.isFinite(cur)) return target;
  const a = 1 - Math.exp(-Math.max(0, Math.min(+dtMs || 0, 1000)) / tauMs);
  return cur + (target - cur) * a;
}
if (typeof module !== 'undefined') Object.assign(module.exports, { FOG_W_MIN, FOG_W_MAX, fogUsageWidth, easeWidth });
if (typeof module !== 'undefined') Object.assign(module.exports, { ispEdgeTarget, ispLinkKey });
// Which interactive layers answer the pointer. The live map's (hosts, route arcs, hop dots, cables, fog, packets, ...) are hidden while
// the Trace tool is open, so they must not answer either: there only the trace's own hops do (TRACE_LAYERS). `liveHitAllowed` is the
// one rule hitTest follows, so a layer that is not drawn cannot show a tooltip or take a click.
const TRACE_LAYERS = ['tracehop'];
const liveHitAllowed = (type, traceOn) => !traceOn || TRACE_LAYERS.includes(type);
// The colour legend (encrypted / plaintext / ...) names the colour coding of hosts and links: shown in the Internet and Home views, not
// in This machine (it has its own charts) nor in the Trace tool (its path is not coloured by class).
const LEGEND_VIEWS = { global: true, home: true, machine: false };
const legendShown = (view, traceOn) => !traceOn && LEGEND_VIEWS[view] === true;
// A tooltip beside the pointer (x, y), w x h big, inside the vw x vh window: below and right of the pointer, flipped to the other
// side when it would run off an edge, and pushed back in (by `pad`) when it does not fit either way.
function placeTip(x, y, w, h, vw, vh, gap = 14, pad = 8) {
  let left = x + gap, top = y + gap;
  if (left + w > vw - pad) left = x - gap - w;
  if (top + h > vh - pad) top = y - gap - h;
  return { left: Math.max(pad, Math.min(left, vw - pad - w)), top: Math.max(pad, Math.min(top, vh - pad - h)) };
}
// The tooltip of a traceroute hop dot in the Trace tool: where it is, the routers at it and the TTL (the hop pane's wording).
function traceHopTipHtml(group, ll, esc) {
  const g = (group || []).filter((h) => h && h.ip), first = g[0] || {}, ttls = g.map((h) => +h.ttl).filter(Number.isFinite);
  const where = first.city ? `${first.city}${first.cc ? ', ' + first.cc : ''}` : `${(+ll[1]).toFixed(1)}, ${(+ll[0]).toFixed(1)}`;
  const ttl = ttls.length ? ` · TTL ${Math.min(...ttls)}${Math.max(...ttls) > Math.min(...ttls) ? '\u2013' + Math.max(...ttls) : ''}` : '';
  return `<b>${esc(where)}</b> · traceroute hop${esc(ttl)}` + g.slice(0, 3).map((h) => `<br><span class="ip">${esc(h.name || h.ip)}${h.asn ? ' · AS' + esc(h.asn) : ''}</span>`).join('') +
    '<br><span class="ip">click for this hop</span>';
}
if (typeof module !== 'undefined') Object.assign(module.exports, { TRACE_LAYERS, liveHitAllowed, LEGEND_VIEWS, legendShown, placeTip, traceHopTipHtml });
