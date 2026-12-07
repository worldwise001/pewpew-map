/* pewpew helpers: the side panes (pane history, the pane header, the summary rows of a host or hop, badges and chips, the ASN pane, the Suggestions pane, which views show the legend). */
'use strict';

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

// Badges under a host/hop title (built by pewpew/lookup/badges.py). Cautions first, then provider/cloud/network, then placement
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
// One layout for every panel, so the panels look and behave alike. `m`: {title, tag, sub, badges, sections, foot}.
// sections: {h, kv: [[key, valueHtml]]} | {h, table: {head: [text], rows: [{cls, attrs, cells: [html]}]}} | {h, chips: [{text, attrs}]}
// | {note, cls} | {html}. Text goes through `esc`; `badges`, kv values, table cells and `html` are HTML the caller escaped, as are
// the optional `titleHtml`, `subHtml` and a section's `hHtml` (they replace title, sub and h where a place name in them is a link).
function panelHtml(m, esc) {
  const tags = [].concat(m.tag || []).filter(Boolean);   // one tag, or several (what a node is)
  const out = m.title === undefined && !tags.length ? [] : [`<h2>${m.titleHtml || esc(m.title || '')}${tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</h2>`];   // a section list with no title (an embedded block) has no heading
  if (m.sub) out.push(`<div class="sub">${m.subHtml || esc(m.sub)}</div>`);
  if (m.at) out.push(coordsHtml(m.at));   // [lon, lat] of the thing
  if (m.badges) out.push(m.badges);
  for (const s of m.sections || []) {
    if (!s) continue;
    if (s.h) out.push(`<h3>${s.hHtml || esc(s.h)}</h3>`);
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
  const h = paneHeaderParts(p);   // p.titleHtml / p.subHtml: the same text with its links, already escaped
  return `<h2 class="pt" title="${esc(h.tip)}">${p.titleHtml || esc(h.title)}</h2>` + (h.tags.length || h.sub ? `<div class="pm">${h.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}${h.sub ? `<span class="sub" title="${esc(h.sub)}">${p.subHtml || esc(h.sub)}</span>` : ''}</div>` : '');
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
// Whether a collapsible section is open: `memory` maps its name to the last choice (kept across re-renders, panels and reloads);
// a section nobody has touched takes `dflt`.
const sectionOpen = (memory, name, dflt = false) => (memory && name in memory ? !!memory[name] : dflt);
function setSectionOpen(memory, name, open) { memory[name] = !!open; return memory; }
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
    rows.push(['location', `${n.whereHtml || esc(n.where || 'unknown')} <span class="note">(${esc(how || 'not placed yet')})</span>`]);
  }
  if (n.remote) {
    rows.push(['through it', esc(n.paths ? `${n.paths} other path${n.paths === 1 ? '' : 's'}${n.bytes ? ' · ' + n.bytes : ''}` : 'no other traffic seen')]);
    rows.push(['latency', esc(latencyText(n.rtts || [], n.pingMs))]);
    if (n.provider) rows.push([n.providerKey || 'provider', `<span title="${esc(n.providerHow || '')}">${esc(n.provider)}</span>`]);
  }
  return rows;
}

// ---- Suggestions pane: what the user may send back about networks and names the map could not identify. The page sends
// nothing itself: these format text the person can read and edit, and build the link they open themselves.
const SUGGEST_ISSUE_URL = 'https://github.com/worldwise001/pewpew-map/issues/new';
const SUGGEST_MAX_BODY = 6000;   // GitHub refuses very long links: past this the text is copy-only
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
// ---- place links (js/place.js)
// The link for a place wherever one is named, the same look as an ASN link. `ll` is [lon, lat] of the named city. With no city or no
// position (country only, anycast, unplaced) it is just the text. `text` is what to show when it is not "City, CC".
function placeLinkHtml(city, cc, ll, esc, text) {
  const region = regionOf(city, cc, ll), shown = text != null ? text : placeText(city, cc, region);
  if (!city || !isDrawable(ll)) return esc(shown);
  const where = placeFull(city, cc, region);
  return `<span class="place-link" data-place="${esc(city)}" data-cc="${esc(cc || '')}" data-at="${+ll[0]},${+ll[1]}" title="${esc('show ' + where + ' on the map')}">${esc(shown)}</span>`;
}
// ---- "City, ON, CA": the state or province is whatever a GeoIP answer for that city said, never guessed. It is abbreviated only where
// the letters are what people write (US, CA, AU, BR) and left out elsewhere; the full names go in the tooltip.
const REGION_ABBR_CC = new Set(['US', 'CA', 'AU', 'BR']);
// for an answer that names the state but gives no code
const REGION_CODES = {
  US: 'AL Alabama,AK Alaska,AZ Arizona,AR Arkansas,CA California,CO Colorado,CT Connecticut,DE Delaware,DC District of Columbia,FL Florida,GA Georgia,HI Hawaii,ID Idaho,IL Illinois,IN Indiana,IA Iowa,KS Kansas,KY Kentucky,LA Louisiana,ME Maine,MD Maryland,MA Massachusetts,MI Michigan,MN Minnesota,MS Mississippi,MO Missouri,MT Montana,NE Nebraska,NV Nevada,NH New Hampshire,NJ New Jersey,NM New Mexico,NY New York,NC North Carolina,ND North Dakota,OH Ohio,OK Oklahoma,OR Oregon,PA Pennsylvania,RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,TX Texas,UT Utah,VT Vermont,VA Virginia,WA Washington,WV West Virginia,WI Wisconsin,WY Wyoming',
  CA: 'AB Alberta,BC British Columbia,MB Manitoba,NB New Brunswick,NL Newfoundland and Labrador,NS Nova Scotia,NT Northwest Territories,NU Nunavut,ON Ontario,PE Prince Edward Island,QC Quebec,SK Saskatchewan,YT Yukon',
  AU: 'ACT Australian Capital Territory,NSW New South Wales,NT Northern Territory,QLD Queensland,SA South Australia,TAS Tasmania,VIC Victoria,WA Western Australia',
};
const placeRegions = new Map();   // "city|cc" -> [{name, code, ll}], from the GeoIP records the page has seen
const regionKey = (city, cc) => `${placeFold(city)}|${cc}`;
function noteRegion(g) {
  if (!g || !g.city || !g.cc || !(g.region || g.region_code)) return;
  if (placeRegions.size > 5000) placeRegions.clear();
  const key = regionKey(g.city, g.cc), list = placeRegions.get(key) || [], ll = [g.lon, g.lat];
  if (!list.some((r) => r.name === (g.region || '') && r.code === (g.region_code || ''))) list.push({ name: g.region || '', code: g.region_code || '', ll });
  placeRegions.set(key, list.slice(-8));
}
// The region of a city: the one noted near `ll`; without a position, only when the name has a single one.
function regionOf(city, cc, ll) {
  const list = city && cc ? placeRegions.get(regionKey(city, cc)) || [] : [];
  const near = isDrawable(ll) ? list.filter((r) => isDrawable(r.ll) && kmLL(r.ll, ll) < 200) : list;
  return near.length === 1 ? near[0] : null;
}
function regionAbbr(cc, region) {
  if (!region || !REGION_ABBR_CC.has(cc)) return '';
  if (/^[A-Z]{2,3}$/.test(region.code)) return region.code;
  const hit = (REGION_CODES[cc] || '').split(',').find((x) => placeFold(x.slice(x.indexOf(' ') + 1)) === placeFold(region.name));
  return hit ? hit.slice(0, hit.indexOf(' ')) : '';
}
const joinPlace = (parts) => parts.filter((p, i) => p && !(i && placeFold(p) === placeFold(parts[i - 1]))).join(', ');
const placeText = (city, cc, region = regionOf(city, cc)) => joinPlace([city, city ? regionAbbr(cc, region) : '', cc]);
function placeFull(city, cc, region = regionOf(city, cc)) {
  let country = cc;
  try { country = (cc && new Intl.DisplayNames(['en'], { type: 'region' }).of(cc)) || cc; } catch { /* not a country code */ }
  return joinPlace([city, region ? region.name : '', country].filter(Boolean));
}
// A city name for comparing: accents and case aside, and without the state PeeringDB appends ("São Paulo/SP", "Newark, NJ").
const placeFold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s*[\/,(].*$/, '').trim().toLowerCase();
// Whether something recorded as {city, cc, ll} belongs to the place `want`: the same city (and country, when both say) within 200 km,
// so two cities of one name stay apart; something with no city name counts when it is drawn within 25 km.
function atPlace(want, got) {
  const km = isDrawable(want.ll) && isDrawable(got.ll) ? kmLL(want.ll, got.ll) : null;
  if (!got.city) return km != null && km < 25;
  if (placeFold(got.city) !== placeFold(want.city) || (want.cc && got.cc && placeFold(want.cc) !== placeFold(got.cc))) return false;
  return km == null || km < 200;
}
// What the page holds at one place: the placed remote hosts (busiest first) and the routers on saved paths. remote(h) says which
// hosts are not on the LAN; hopDots: key -> {ll, routers: Map ip -> hop}.
function placeMembers(want, hosts, hopDots, remote) {
  const hs = [];
  for (const h of hosts.values()) {
    if (!remote(h) || h.unknown || !isDrawable(h.ll)) continue;
    const g = h.geo || {};
    if (atPlace(want, h.pop ? { city: h.pop.city, ll: h.ll } : { city: g.city, cc: g.cc, ll: h.ll })) hs.push(h);
  }
  hs.sort((a, b) => (b.act || 0) - (a.act || 0) || (a.ip < b.ip ? -1 : 1));
  const routers = new Map();
  for (const d of hopDots.values()) for (const r of d.routers.values()) if (!r.dest && atPlace(want, { city: r.city, cc: r.cc, ll: d.ll })) routers.set(r.ip, r);
  return { hosts: hs, routers: [...routers.values()].sort((a, b) => (a.ttl || 0) - (b.ttl || 0)) };
}
// The saved routes with a hop at one place: the destinations, newest trace first, how many hop addresses are there, and how many of
// those were placed by GeoIP alone. routes: dest -> {path: [ll], hops: [[hop]], at}, path[i] being where hops[i] are drawn.
function placeRoutes(want, routes) {
  const dests = [], hops = new Map();
  for (const [dest, v] of routes) {
    let here = false;
    (v.hops || []).forEach((group, i) => {
      for (const h of group || []) if (h && h.ip && h.city && atPlace(want, { city: h.city, cc: h.cc, ll: (v.path || [])[i] })) { here = true; hops.set(h.ip, h.geo_conf === 'low'); }
    });
    if (here) dests.push({ dest, at: v.at || 0 });
  }
  return { dests: dests.sort((a, b) => b.at - a.at || (a.dest < b.dest ? -1 : 1)).map((x) => x.dest), hops: hops.size, guesses: [...hops.values()].filter(Boolean).length };
}
// ---- the city / spot pane (js/panel-spot.js)
const TOP_RECENT_S = 300;
// A city's routes, most used first, as one list of the ones ending there and the ones with a hop there. Three tiers, so a route used
// lately always beats a big stale one: traffic now (by bit rate), then heard from in the last 5 minutes, then the rest (both by
// packets). Ties go to the one heard from last. through, ending: destination ips; hosts: ip -> host; now: performance.now().
// The page only counts what it saw since it was opened, so facts(ip) gives the server's own {pkts, age (s)} to rank by too.
function topRoutes(through, ending, hosts, now, ok = () => true, facts = () => null) {
  const ends = new Set(ending), out = [];
  for (const ip of new Set([...ending, ...through])) {
    const h = hosts.get(ip);
    if (!h || !ok(h)) continue;
    const r = rateOf(h), live = !!rateText(r.pps, r.bps), f = facts(ip) || {};
    const age = Math.min(h.seen ? Math.max(0, (now - h.seen) / 1000) : Infinity, f.age ?? Infinity);
    out.push({ ip, ends: ends.has(ip), live, pps: r.pps, bps: r.bps, packets: Math.max((h.outb || 0) + (h.inb || 0), f.pkts || 0), age, tier: live ? 0 : age <= TOP_RECENT_S ? 1 : 2 });
  }
  return out.sort((a, b) => a.tier - b.tier || (a.tier ? 0 : b.bps - a.bps) || b.packets - a.packets || (a.age === b.age ? 0 : a.age - b.age) || (a.ip < b.ip ? -1 : 1));
}
// The hosts and routers of a spot grouped by network, the largest group first and those with no ASN last. A host or router keeps the
// order it was given in. guesses counts the ones whose place is a guess (a hollow dot, or a hop placed by GeoIP alone or as an area).
function groupByAsn(hosts, routers) {
  const by = new Map();
  const group = (asn, name) => {
    const key = asn ? String(asn) : '';
    let g = by.get(key);
    if (!g) { g = { key, asn: asn || null, name: '', hosts: [], routers: [], guesses: 0 }; by.set(key, g); }
    if (asn && !g.name) g.name = name || '';
    return g;
  };
  for (const h of hosts) { const g = group(h.asn?.asn, h.asn?.name); g.hosts.push(h); if (h.coarse) g.guesses++; }
  for (const r of routers) { const g = group(r.asn, r.as_name); g.routers.push(r); if (placeGuess(r)) g.guesses++; }
  const size = (g) => g.hosts.length + g.routers.length;
  return [...by.values()].sort((a, b) => !a.asn - !b.asn || size(b) - size(a) || a.asn - b.asn);
}
// Whether a host name spells out its own address, as cloud names do (ec2-192-0-2-7, 7.2.0.192.in-addr), so the address adds nothing.
function nameHasIp(name, ip) {
  const parts = String(ip || '').split('.'), n = String(name || '').toLowerCase();
  if (parts.length !== 4) return false;
  return [parts, [...parts].reverse()].some((p) => ['-', '.'].some((sep) => new RegExp(`(^|\\D)${p.join(sep === '.' ? '\\.' : sep)}(\\D|$)`).test(n)));
}
// A long host name with its middle cut out, keeping the start and the domain.
const shortHost = (name, max = 36) => (String(name).length > max ? `${String(name).slice(0, max - 16)}…${String(name).slice(-15)}` : String(name));
// What every host of a group has in common, to be said once above them: {where, ports, apps}, each null unless there are two hosts
// or more and all agree. rows: [{where, ports: [[port, packets, state]], apps: [{name, count, last}]}]. Packet counts are summed.
function sharedHostFacts(rows) {
  const out = { where: null, ports: null, apps: null };
  if (rows.length < 2) return out;
  const same = (key) => { const k = key(rows[0]); return !!k && rows.every((r) => key(r) === k); };
  if (same((r) => r.where)) out.where = rows[0].where;
  if (same((r) => (r.ports || []).map(([p, , st]) => `${p}:${st}`).sort().join())) {
    out.ports = rows[0].ports.map(([p, , st]) => [p, rows.reduce((a, r) => a + r.ports.find((x) => x[0] === p && x[2] === st)[1], 0), st]);
  }
  if (same((r) => [...new Set((r.apps || []).map((a) => appName(a.name)).filter(Boolean))].sort().join())) out.apps = rows.flatMap((r) => r.apps);
  return out;
}
// The middle value of the ones there are, and how many there are: {median, n}, or null with none.
function typicalOf(values) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b), n = v.length;
  return n ? { median: n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2, n } : null;
}
// The other cities next to one on saved routes: for each time a route enters or leaves it, the placed hop on each side. A network
// pair is [the one on this side, the one on the far side]. missing: hops between the two never answered or have no place, so they
// are not directly connected. guess: one of the two hops is placed by guess. Returns the cities, most routes first:
// [{city, cc, ll, n, links: [{near: {asn, name} | null, far, n, missing, guess}]}], n counting routes.
// (The seen links of the map cannot say this: they name one network per edge.)
function cityNeighbours(want, routes) {
  const cities = [], net = (h) => (h.asn ? { asn: h.asn, name: h.as_name || '' } : null);
  for (const [dest, v] of routes) {
    const placed = [];
    let holes = false;
    (v.hops || []).forEach((group, i) => {
      const hops = (group || []).filter((h) => h && h.ip && !h.private), at = hops.find((h) => h.city), ll = (v.path || [])[i];
      if (!at || !isDrawable(ll)) { if ((group || []).some((h) => h && !h.private)) holes = true; return; }
      placed.push({ hops, city: at.city, cc: at.cc, ll, here: atPlace(want, { city: at.city, cc: at.cc, ll }), holes });
      holes = false;
    });
    for (let i = 1; i < placed.length; i++) {
      const a = placed[i - 1], b = placed[i];
      if (a.here === b.here) continue;
      const out = a.here, near = out ? a.hops[a.hops.length - 1] : b.hops[0], far = out ? b.hops[0] : a.hops[a.hops.length - 1], other = out ? b : a;
      const before = a.hops[a.hops.length - 1].ttl, after = b.hops[0].ttl, missing = b.holes || (before != null && after != null && after - before > 1);
      let c = cities.find((x) => atPlace({ city: x.city, cc: x.cc, ll: x.ll }, { city: other.city, cc: other.cc, ll: other.ll }));
      if (!c) cities.push(c = { city: other.city, cc: other.cc, ll: other.ll, dests: new Set(), links: new Map() });
      c.dests.add(dest);
      const key = `${near.asn || ''}>${far.asn || ''}>${missing ? 1 : 0}`;
      let l = c.links.get(key);
      if (!l) c.links.set(key, l = { near: net(near), far: net(far), missing, guess: false, dests: new Set() });
      l.dests.add(dest);
      if (placeGuess(near) || placeGuess(far)) l.guess = true;
    }
  }
  return cities.map(({ dests, links, ...c }) => ({ ...c, n: dests.size,
    links: [...links.values()].map(({ dests: d, ...l }) => ({ ...l, n: d.size })).sort((a, b) => a.missing - b.missing || b.n - a.n) }))
    .sort((a, b) => b.n - a.n || (a.city < b.city ? -1 : 1));
}
const placeGuess = (r) => r.geo_conf === 'low' || hopProbable(r);
// The airports of a city in the city list ([name, lon, lat, iata, icao, cc]), in list order, at most `max`: [{iata, icao}].
function cityAirports(want, cities, max = 3) {
  return (cities || []).filter((c) => (c[3] || c[4]) && atPlace(want, { city: c[0], cc: c[5], ll: [c[1], c[2]] })).slice(0, max).map((c) => ({ iata: c[3] || '', icao: c[4] || '' }));
}
// The exchanges PeeringDB puts in a city, most members first, as their indexes in the overlay's list.
function cityExchanges(want, ixps) {
  return (ixps || []).map((x, i) => ({ x, i })).filter(({ x }) => x.city && atPlace(want, { city: x.city, cc: x.cc, ll: [x.lon, x.lat] })).sort((a, b) => b.x.nets - a.x.nets);
}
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
function asnLinkHtml(asn, name, esc) {
  if (asn) return `<span class="asn-link" data-asn="${esc(asn)}">AS${esc(asn)}</span> ${esc(name || '')}`;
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
// The colour legend (encrypted / plaintext / ...) names the colour coding of hosts and links: shown in the Internet and Home views, not
// in This machine (it has its own charts) nor in the Trace tool (its path is not coloured by class).
const LEGEND_VIEWS = { global: true, home: true, machine: false };
const legendShown = (view, traceOn) => !traceOn && LEGEND_VIEWS[view] === true;

// An exchange's name as a link to its PeeringDB page (`url` as its record gives it); plain text without one: a page is never guessed.
function ixLinkHtml(name, url, esc) {
  return /^https:\/\/www\.peeringdb\.com\/ix\/\d+$/.test(url || '')
    ? `<a class="ix-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="${esc(name)} on PeeringDB (opens a new tab)">${esc(name)} \u2197</a>` : esc(name);
}
if (typeof module !== 'undefined') Object.assign(module.exports, { topRoutes, noteRegion, regionOf, regionAbbr, placeText, placeFull, cityNeighbours, typicalOf, nameHasIp, shortHost, sharedHostFacts, createPanelNav, orderBadges, panelHtml, paneHeaderParts, paneHeaderHtml, nodeRoles, latencyText, portChips, appName, appChips, sectionOpen, setSectionOpen, protoBadges, nodeSummary, SUGGEST_MAX_BODY, suggestKey, suggestIssue, suggestUrl, asnTarget, asnLinkHtml, asnGather, placeLinkHtml, atPlace, placeMembers, placeRoutes, groupByAsn, cityAirports, cityExchanges, ixLinkHtml, LEGEND_VIEWS, legendShown });
