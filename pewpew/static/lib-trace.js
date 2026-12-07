/* pewpew helpers: the Trace tool (reading the target, rows and summary of a run, why a trace failed or looks cut short, ping text, fitting the globe to a path, saving and restoring the view). */
'use strict';

// A trace segment on the map: solid where both ends were observed, dashed (a guess) next to a hop that is only a GeoIP guess.
function traceSegStyle(a, b, k) {
  return { dash: hopIsGuess(a) || hopIsGuess(b) ? [4 / k, 3 / k] : [] };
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
  return `the trace reached hop ${lastTtl}; received TTL suggests ${hopsAbout(est)}`;
}
// How a hop was found. A Trace tool run sends every method at once, so its hops say which answered ('udp tcp icmp'); a saved trace marks only
// 'tcp', the TCP-SYN retry (UDP is the default there and gets no mark). A short tag and a sentence for its tooltip, '' for none.
const PROBE_NAMES = { udp: 'UDP', tcp: 'TCP SYN', icmp: 'ICMP echo' };
const hopMethodTag = (h) => (h && h.methods ? h.methods.join(' ') : h && h.method === 'tcp' ? 'tcp' : '');
const hopMethodTip = (h) => (h && h.methods && h.methods.length ? `answered ${h.methods.map((m) => PROBE_NAMES[m] || m).join(', ')} probes`
  : h && !h.methods && h.method === 'tcp' ? 'answered a TCP SYN probe; UDP probes stopped earlier' : '');
// Other addresses that answered at the same hop (several routers share the load), one line each.
const hopAlsoHtml = (h, esc) => ((h && h.also) || []).map((a) => `<div class="ip" title="another router answered at this hop: probes can take different ways (load balancing)">also ${
  esc(a.name ? `${a.name} ${a.ip}` : a.ip)} · ${esc(a.methods.join(' '))}</div>`).join('');
// What the probes of a trace came to. A Trace tool run ({probes: [{method, port, reached} | {method, unavailable}]}): which were sent, which
// reached the target when not all did, which this system cannot send. A saved or background trace ({method, tcp_port, tried}): what the TCP
// retry did, '' when none was made.
function traceMethodNote(t) {
  if (!t) return '';
  if (t.probes) {
    const list = (m) => { const names = [...new Set(m.map((x) => x.method))].sort((a, b) => 'uti'.indexOf(a[0]) - 'uti'.indexOf(b[0])).map((x) => x.toUpperCase()); return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join(''); };
    const off = t.probes.filter((p) => p.unavailable), ran = t.probes.filter((p) => !p.unavailable), got = ran.filter((p) => p.reached);
    const out = [off.length ? `${list(off)} probes cannot be sent from this system` : 'UDP, TCP and ICMP probes are sent together'];
    if (ran.some((p) => p.port === 80)) out.push('TCP port 80 tried too');
    if (got.length && new Set(got.map((p) => p.method)).size < new Set(ran.map((p) => p.method)).size) out.push(`only ${list(got)} reached the target`);
    return out.join('; ');
  }
  if (t.method === 'tcp') return `TCP SYN probes (port ${t.tcp_port || 443}) reached further than UDP and supply the later hops`;
  const tried = t.tried || [];
  return tried.length ? `TCP SYN probes (port ${tried.map((x) => x.port).join(', ')}) tried, no further than UDP` : '';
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
// A tooltip beside the pointer (x, y), w x h big, inside the vw x vh window: below and right of the pointer, flipped to the other
// side when it would run off an edge, and pushed back in (by `pad`) when it does not fit either way.
function placeTip(x, y, w, h, vw, vh, gap = 14, pad = 8) {
  let left = x + gap, top = y + gap;
  if (left + w > vw - pad) left = x - gap - w;
  if (top + h > vh - pad) top = y - gap - h;
  return { left: Math.max(pad, Math.min(left, vw - pad - w)), top: Math.max(pad, Math.min(top, vh - pad - h)) };
}
// What a click on the hovered thing would open, as one key the drawing compares ('' = nothing clickable or a line, not a node): the
// render loop rings the node with this key, so hovering costs no redraw of its own. Graph nodes of the Home view share the 'n:' space.
function hoverKey(hit) {
  if (!hit) return '';
  switch (hit.type) {
    case 'host': return hit.dev ? 'n:' + hit.dev : 'host:' + hit.ip;
    case 'cluster': return 'cluster:' + hit.key;
    case 'hop': return 'hop:' + hit.key;
    case 'home': return 'home';
    case 'city': return 'city:' + hit.name;
    case 'tracehop': return 'tracehop:' + hit.i;
    case 'ispnode': return hit.id === 'wan' ? '' : 'n:' + hit.id;   // WAN answers hover with its tooltip only: no ring, no pointer
    case 'switch': return 'n:' + hit.dev;
    case 'internet': return 'n:internet';
    default: return '';
  }
}
// ---- tooltips: about three short lines (what or where, address and network, compact facts). The reasoning is in the panes.
// A network name boiled down: "EXAMPLE - Example Transit Ltd, US" -> "Example Transit"; at most 22 characters.
function shortNet(name) {
  const s = String(name || '').replace(/,\s*[A-Z]{2}$/, '').replace(/^[A-Z0-9_-]+\s+-\s+/, '')
    .replace(/[\s,]+(LLC|L\.L\.C\.|Inc|Ltd|Limited|Corp|Corporation|GmbH|B\.?V\.?|S\.?A\.?|AG|PLC)\.?(?=$|\s*,)/gi, '').replace(/[\s,.]+$/, '').trim();
  return s.length > 22 ? s.slice(0, 21) + '\u2026' : s;
}
const asnShort = (asn, name) => (asn ? `AS${asn}${shortNet(name) ? ' ' + shortNet(name) : ''}` : '');
// ---- location marks: ONE small fixed set saying how a place was determined, for tooltips, panes and the Map key. A symbol, never a
// colour, with a label and a one-line explanation. Best evidence first: a dot standing for several routers takes the best of them.
const PLACE_MARK_LIST = [
  { key: 'confirmed', symbol: '📍', label: 'confirmed', explanation: 'Placed by a hostname, exchange, cloud range or site rule.' },
  { key: 'database', symbol: '🌐', label: 'database', explanation: 'GeoIP database only.' },
  { key: 'probable', symbol: '≈', label: 'probable area', explanation: 'Unannounced address: a probable metro area.' },
  { key: 'nofixed', symbol: '◎', label: 'anycast or edge', explanation: 'Anycast or CDN edge: no fixed place.' },
  { key: 'doubtful', symbol: '⚠', label: 'doubtful', explanation: 'A guess: uncorroborated, country only or ruled out by ping.' },
  { key: 'unplaced', symbol: '?', label: 'unplaced', explanation: 'No usable location.' },
];
const SITE_VIAS = ['name', 'hostname', 'ix', 'cloud', 'hint', 'asn'];
const WEAK_VIAS = ['traceroute', 'registry', 'country'];
// x: a plain fact {via, confidence, probable, pingBad, unplaced, anycast, edge}, a page host (locBy, pingBad, unknown...) or a
// traceroute hop (place, geo_conf). Returns one of PLACE_MARK_LIST: {key, symbol, label, explanation}.
function placeMark(x) {
  const f = x || {}, v = (f.place && f.place.value) || f, g = f.geo || {};
  const via = f.locBy || v.via || '', conf = f.geo_conf || f.confidence || (f.place && f.place.confidence) || '';
  const pingBad = !!(f.pingBad || v.ping_bad), edge = !!(v.anycast || v.edge || f.anycast || f.edge || via === 'pop' || via === 'anycast' || via === 'edge');
  const country = f.locBy === 'geoip' && (+g.radius >= 500 || g.lat == null);
  const key = edge ? 'nofixed' : f.unplaced || v.unplaced || via === 'unplaced' ? 'unplaced' : f.probable || v.probable ? 'probable'
    : pingBad || conf === 'low' || country || WEAK_VIAS.includes(via) ? 'doubtful' : conf === 'high' || SITE_VIAS.includes(via) ? 'confirmed' : 'database';
  return PLACE_MARK_LIST.find((m) => m.key === key);
}
placeMark.all = PLACE_MARK_LIST;
// The symbol as HTML: its meaning on hover and for a screen reader.
placeMark.html = (m) => `<span role="img" title="${m.label}: ${m.explanation}" aria-label="${m.label}">${m.symbol}</span>`;
// The mark of a dot: the best evidence among the routers it stands for.
function dotMark(routers) { return PLACE_MARK_LIST[Math.min(...routers.filter(Boolean).map((r) => PLACE_MARK_LIST.indexOf(placeMark(r))))]; }
// "mark source": the symbol and, as one word, what placed it; the doubtful and probable ones say so in words too.
function markText(routers) {
  const rs = routers.filter(Boolean);
  if (!rs.length) return '';
  const m = dotMark(rs), src = [...new Set(rs.map((r) => locSource((r.how || r.place?.how || [])[0] || 'GeoIP')))].slice(0, 2).join('/');
  const word = m.key === 'probable' ? m.label : m.key === 'doubtful' ? src + ' guess' : src;
  return `${placeMark.html(m)} ${word}`;
}
// The tooltip lines: the first bold-titled one as given, the others muted; empty ones left out.
const tipHtml = (head, ...rest) => head + rest.filter(Boolean).map((r) => `<br><span class="ip">${r}</span>`).join('');
// A traceroute hop (a hop dot, or a hop of the Trace tool): place, the first router and its network, how it was placed.
// `facts` are more parts of the last line; `title` is the kind or TTL beside the place.
function hopTipHtml(routers, where, title, facts, esc) {
  const r = routers[0], more = routers.length > 1 ? ` +${routers.length - 1}` : '';
  const who = r ? [r.name || r.ip, asnShort(r.asn, r.as_name)].filter(Boolean).map(esc).join(' \u00b7 ') + more : '';
  return tipHtml(`<b>${esc(where)}</b>${title ? ' \u00b7 ' + esc(title) : ''}`, who, [markText(routers), ...facts.filter(Boolean).map(esc)].filter(Boolean).join(' \u00b7 '));
}
// The tooltip of a traceroute hop dot in the Trace tool: where it is, the TTL, the routers at it.
function traceHopTipHtml(group, ll, esc) {
  const g = (group || []).filter((h) => h && h.ip), first = g[0] || {}, ttls = g.map((h) => +h.ttl).filter(Number.isFinite);
  const where = first.city ? `${first.city}${first.cc ? ', ' + first.cc : ''}` : `${(+ll[1]).toFixed(1)}, ${(+ll[0]).toFixed(1)}`;
  const ttl = ttls.length ? `TTL ${Math.min(...ttls)}${Math.max(...ttls) > Math.min(...ttls) ? '\u2013' + Math.max(...ttls) : ''}` : 'hop';
  return hopTipHtml(g, where, ttl, [], esc);
}

// ---- the one hop list: the host and route panes' Path, a hop pane's routers and the Trace table.
// Hops in order -> [{type: 'net', asn, name, kind: 'asn' | 'unannounced' | 'private' | 'unknown', rel} | {type: 'silent', from, to}
// | {type: 'hop', hop}]. A network is named once per run of hops in it (a silent hop does not break a run), silent hops are one row
// per run of them.
function hopRuns(hops) {
  const out = [];
  let id = null, net = null;
  for (const h of hops || []) {
    if (!h) continue;
    if (!h.ip) {
      const last = out[out.length - 1];
      if (last && last.type === 'silent') last.to = h.ttl; else out.push({ type: 'silent', from: h.ttl, to: h.ttl });
      continue;
    }
    const kind = h.asn ? 'asn' : h.owner ? 'unannounced' : h.private ? 'private' : 'unknown', k = `${kind} ${h.asn || h.owner || ''}`;
    if (k !== id) { id = k; out.push(net = { type: 'net', kind, asn: h.asn || '', name: (h.asn ? h.as_name : h.owner) || '', rel: '' }); }
    if (h.rel && !net.rel) net.rel = h.rel;
    out.push({ type: 'hop', hop: h });
  }
  return out;
}
// What BGP says a network is to the one before it (RIPEstat), as the mark beside its name.
const HOP_RELS = {
  upstream: ['upstream', 'sells transit to the network before it'],
  downstream: ['customer', 'buys transit from the network before it'],
  neighbour: ['linked', 'connects to the network before it; which one buys from the other is not clear'],
  'not adjacent': ['no direct link', 'has no known link to the network before it: another may sit between'],
};
function hopNetHtml(n, esc) {
  const rel = HOP_RELS[n.rel], why = rel ? `the network ${rel[1]} (BGP data from RIPEstat)` : '';
  const name = n.kind === 'asn' ? `<span title="AS${esc(n.asn)} ${esc(n.name)}">${asnLinkHtml(n.asn, shortNet(n.name), esc)}</span>`
    : n.kind === 'unannounced' ? `${asnLinkHtml(null, n.name, esc)} <span class="tag" title="an address block no network announces in BGP: the name is its registered owner">unannounced</span>`
    : n.kind === 'private' ? 'private network' : 'no ASN';
  return name + (rel ? ` <span class="rel" title="${esc(why)}" aria-label="${esc(why)}">⇄ ${rel[0]}</span>` : '');
}
// One hop's place: the location mark, then the city (a link). A probable one is "<city> area": the mark says probable.
function hopPlaceHtml(h, esc) {
  const g = h.geo || {};
  if (!g.city && !g.cc) return '';
  const where = hopProbable(h) && g.city ? `${placeLinkHtml(g.city, g.cc, [g.lon, g.lat], esc, g.city)} area` : placeLinkHtml(g.city, g.cc, [g.lon, g.lat], esc);
  return `${placeMark.html(placeMark(h))} ${where}`;
}
// o: {place: 'full' | 'mark' (all at one place: only how it was placed), attrs(h) -> the hop row's attributes, extra(h) -> html under
// the router, after(h) -> rows to follow it}.
function hopListHtml(hops, o, esc) {
  const row = (x) => {
    if (x.type === 'net') return `<tr class="netrow"><td></td><td colspan="2">${hopNetHtml(x, esc)}</td></tr>`;
    if (x.type === 'silent') return `<tr class="silent"><td class="ttl">${esc(x.from === x.to ? x.from : `${x.from}–${x.to}`)}</td><td colspan="2" class="note" title="nothing answered here">* no reply</td></tr>`;
    const h = x.hop, method = hopMethodTag(h);
    const tags = `${h.private && h.asn ? ' <span class="tag">private</span>' : ''}${method ? ` <span class="tag" title="${esc(hopMethodTip(h))}">${esc(method)}</span>` : ''}`;
    const who = h.name ? `<div>${esc(h.name)}</div><div class="ip">${esc(h.ip)}${tags}</div>` : `<div><span class="ip">${esc(h.ip)}</span>${tags}</div>`;
    const place = o.place === 'mark' ? (h.private ? '' : placeMark.html(placeMark(h))) : hopPlaceHtml(h, esc);
    const how = ((h.place && h.place.how) || h.how || []).join('; ');
    return `<tr${o.attrs ? o.attrs(h) : ''}><td class="ttl">${esc(h.ttl ?? '')}</td><td class="host">${who}${hopAlsoHtml(h, esc)}${o.extra ? o.extra(h) : ''}</td>` +
      `<td class="where">${place ? `<div title="${esc(how)}">${place}</div>` : ''}${h.rtt != null ? `<div class="rtt">${esc(h.rtt.toFixed(1))} ms</div>` : ''}</td></tr>${o.after ? o.after(h) : ''}`;
  };
  return `<table class="hops hoplist">${hopRuns(hops).map(row).join('')}</table>`;
}
if (typeof module !== 'undefined') Object.assign(module.exports, { hopRuns, hopListHtml, traceSegStyle, traceHost, traceTarget, traceRows, traceSummary, traceHistoryAdd, traceFailure, hopsAbout, traceLastTtl, traceSuspect, hopMethodTag, hopMethodTip, traceMethodNote, pingSummary, pingText, traceFit, lerpRot, traceViewport, traceSave, traceEnter, traceRestore, TRACE_LAYERS, liveHitAllowed, placeTip, traceHopTipHtml, hoverKey, shortNet, asnShort, placeMark, tipHtml, hopTipHtml });
