/* pewpew — pure helpers shared by the page (a classic script loaded before js/*.js) and the Node tests
   (tests/js/, `node --test`). No DOM, no d3: anything environment-specific is passed in. */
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
// The colour legend (encrypted / plaintext / ...) names the colour coding of hosts and links: shown in the Internet and Home views, not
// in This machine (it has its own charts) nor in the Trace tool (its path is not coloured by class).
const LEGEND_VIEWS = { global: true, home: true, machine: false };
const legendShown = (view, traceOn) => !traceOn && LEGEND_VIEWS[view] === true;

if (typeof module !== 'undefined') Object.assign(module.exports, { createPanelNav, orderBadges, panelHtml, paneHeaderParts, paneHeaderHtml, nodeRoles, latencyText, portChips, appName, appChips, sectionOpen, setSectionOpen, protoBadges, nodeSummary, SUGGEST_MAX_BODY, suggestKey, suggestIssue, suggestUrl, ipToBig, parseIpQuery, parseAsnQuery, ipRank, textRank, SEARCH_CAP, entryRank, searchGroups, PLACE_VIAS, parseSearch, placeQuery, asnTarget, asnLinkHtml, asnGather, LEGEND_VIEWS, legendShown });
