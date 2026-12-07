/* pewpew — pure helpers shared by the page (a classic script loaded before js/*.js) and the Node tests
   (tests/js/, `node --test`). No DOM, no d3: anything environment-specific is passed in. */
'use strict';

// Line style for the path segment between two points: a segment touching a guessed hop is dim and sparse.
// `a`/`b` are hops, or null/others for home and the target host (never guesses). `k` is the zoom.
function traceSegStyle(a, b, k) {
  return hopIsGuess(a) || hopIsGuess(b) ? { dash: [2 / k, 6 / k], alpha: 0.5 } : { dash: [4 / k, 3 / k], alpha: 1 };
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
    rows.push(['location', `${esc(n.where || 'unknown')} <span class="note">(${esc(how || 'not placed yet')})</span>`]);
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
// The last hour of this machine's packets per second, from /api/health `self.series` ([minute, total, errors, warnings]).
const healthPps = (series) => (series || []).map(([, total]) => (total || 0) / 60);
// One reading of the live totals (the SSE `stats`: cumulative pkts and bytes, host count) against the previous one, dtSec apart:
// the packets per second, bits per second and host count shown in the top bar. The This machine view reads the very same snapshot.
function statSnapshot(prev, stats, dtSec) {
  return { pkts: stats.pkts, bytes: stats.bytes, hosts: stats.hosts, pps: rateBetween(prev.pkts, stats.pkts, dtSec), bps: rateBetween(prev.bytes, stats.bytes, dtSec) * 8 };
}
// The text of the three headline figures, built once for both the bar and the This machine view (so rounding, units and grouping match).
const statText = (snap, fmtBits) => ({ pps: Math.round(snap.pps).toLocaleString(), bps: fmtBits(snap.bps), hosts: snap.hosts.toLocaleString() });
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

if (typeof module !== 'undefined') Object.assign(module.exports, { traceSegStyle, createPanelNav, orderBadges, panelHtml, paneHeaderParts, paneHeaderHtml, nodeRoles, latencyText, portChips, appName, appChips, LOADING_MAX_S, loadingBanner, sectionOpen, setSectionOpen, protoBadges, nodeSummary, SUGGEST_MAX_BODY, suggestKey, suggestIssue, suggestUrl, ipToBig, parseIpQuery, parseAsnQuery, ipRank, textRank, SEARCH_CAP, entryRank, searchGroups, PLACE_VIAS, parseSearch, placeQuery, HEALTH_WARN_PCT, HEALTH_ERR_PCT, HEALTH_WINDOWS, healthTone, healthChip, healthRows, healthSpark, HEALTH_COLORS, sparkAt, sparkTip, healthHtml, protoCategory, shareSplit, protoSplit, protoName, protoNames, OTHER_FOLD_ABOVE, foldTail, protoColor, protoBreakdown, encSplit, topN, appTotals, healthPps, statSnapshot, statText, talkerRows, talkerText, asnTarget, asnLinkHtml, asnGather, traceHost, traceTarget, traceRows, traceSummary, traceHistoryAdd, traceFailure, hopsAbout, traceLastTtl, traceSuspect, hopMethodTag, hopMethodTip, traceMethodNote, pingSummary, pingText, traceFit, lerpRot, traceViewport, traceSave, traceEnter, traceRestore, TRACE_LAYERS, liveHitAllowed, LEGEND_VIEWS, legendShown, placeTip, traceHopTipHtml });
