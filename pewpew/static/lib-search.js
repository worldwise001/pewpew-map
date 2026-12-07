/* pewpew helpers: the search box (matching and ranking addresses, networks and names, and the place search's query). js/search.js builds the entries and draws the list. */
'use strict';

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
  if (/^\d{1,3}(\.\d{0,3}){1,3}$/.test(t) && t.includes('.')) return { kind: 'prefix', text: t };   // "203.0." or "203.1"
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
// ------------------------------------------------------------------ search by city name
// Whether the box text can name a city: no keyword, two letters or more... and not something that reads as an address or an AS number.
const cityQuery = (parsed) => !parsed.keywords && parsed.text.length >= 3 && !parseIpQuery(parsed.text) && !parseAsnQuery(parsed.text);
// The cities a query names, from the page's own records and the city list. seen: [{city, cc, ll}] one per host or router placed there;
// known: [{city, cc, ll, iata, icao}] the gazetteer. A city matches by its whole name or the start of it (accents aside), or by the
// whole of its airport's IATA or ICAO code. Returns at most `cap` of [{city, cc, ll, n, exact, code}], n being how many hosts and
// routers are there and code the one typed: a code match first, then whole names, then the busiest.
const CITY_CAP = 3;
function searchCities(q, seen, known, cap = CITY_CAP) {
  const want = placeFold(q), out = [];
  if (!want) return out;
  const code = /^[a-z]{3,4}$/.test(want) ? want.toUpperCase() : '';
  const add = (r, n, hit) => {
    const name = placeFold(r.city);
    if (!r.city || !(hit || name.startsWith(want)) || !isDrawable(r.ll)) return;
    const have = out.find((c) => atPlace(c, r));
    if (have) { have.n += n; have.cc = have.cc || r.cc || ''; have.code = have.code || hit || ''; return; }
    out.push({ city: r.city, cc: r.cc || '', ll: r.ll, n, exact: name === want, code: hit || '' });
  };
  for (const r of known || []) if (code && (r.iata === code || r.icao === code)) add(r, 0, code);
  for (const r of seen || []) add(r, 1, out.some((c) => c.code && atPlace(c, r)) ? code : '');
  for (const r of known || []) add(r, 0, '');
  return out.sort((a, b) => !!b.code - !!a.code || b.exact - a.exact || b.n - a.n || a.city.localeCompare(b.city) || a.cc.localeCompare(b.cc)).slice(0, cap);
}
// ------------------------------------------------------------------ search by place keywords (hop_places, /api/search/places)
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

if (typeof module !== 'undefined') Object.assign(module.exports, { ipToBig, parseIpQuery, parseAsnQuery, ipRank, textRank, SEARCH_CAP, entryRank, searchGroups, PLACE_VIAS, parseSearch, placeQuery, cityQuery, CITY_CAP, searchCities });
