/* pewpew helpers: saved routes (paths to draw, the route chooser's rows, shared stretches, bundles, backbone and trunk edges, hover and click on a route, segments and runs). */
'use strict';

// Place panel order: the list is busiest-first when opened, then stays put; newcomers at the same spot go last.
function placeOrder(ips, cluster) {
  for (const h of cluster) if (!ips.includes(h.ip)) ips.push(h.ip);
  return ips;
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
  return { w: 0.5 + 2.5 * t, alpha: 0.2 + 0.45 * t };   // a backdrop under the data: wider and brighter the more routes use it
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
// Peers of an edge as rows grouped by network: [{asn, as_name, n, routers}] busiest first, from a sideA/sideB map.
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
// ---- route chooser. A host is drawable and listable only when it has a place of its own: never a line to an unplaced one.
const routeHostOk = (h) => isPlaced(h);
// The destinations whose saved route is highlighted for the open pane: the host (or device) of a host pane, the route of a route pane,
// every host of a place (the click was on the spot, not on one of them; a row picked there opens its own pane) and the ends of a flow.
// Only those with a saved route (`has`), at most FOCUS_CAP so a crowded city costs no more than a few dozen lines a frame.
const FOCUS_CAP = 40;
function focusDests(sel, has, cap = FOCUS_CAP) {
  const t = sel && sel.type;
  const ips = t === 'host' ? sel.ips || [sel.ip] : t === 'route' ? [sel.ip] : t === 'place' ? sel.ips || [] : t === 'flow' ? [sel.a, sel.b] : [];
  return [...new Set(ips)].filter((ip) => ip && has(ip)).slice(0, cap);
}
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
// The network a hop belongs to, as the trace shows it: its AS name, or the registered owner when unannounced.
// Every hop of a saved route in TTL order: the full chain when the server sent one, else the placed hops.
const hopSeq = (v) => (v && v.chain && v.chain.length ? v.chain : ((v && v.hops) || []).flat().filter(Boolean));
const hopNet = (h) => (h.asn ? String(h.as_name || 'AS' + h.asn).split(' - ')[0] : String(h.owner || h.as_name || ''));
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
// `fmt` and `place` let a pane render it as HTML: fmt escapes the plain parts, place(x) renders the city (as a link).
function endText(x, fmt = String, place = (e) => fmt(e.city || '')) {
  if (!x) return '';
  if (x.home) return 'Home' + (x.upTo ? ` (hop${x.upTo === 1 ? '' : 's 1\u2013'}${x.upTo === 1 ? ' 1' : x.upTo} private or unplaced)` : '');
  if (x.dest) return 'destination';
  const net = x.asn ? `${String(x.as_name || '').split(' - ').pop().replace(/,.*$/, '') || 'AS' + x.asn} (AS${x.asn})` : '';
  return [fmt(net), fmt(x.ip || ''), place(x)].filter(Boolean).join(' · ') + (x.ttl != null ? `, hop ${x.ttl}` : '') + (x.via ? ` (via ${x.via} unanswered hop${x.via === 1 ? '' : 's'})` : '');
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
// The line of the route being examined takes SELECTED_ROUTE_COLOR (lib-colors.js).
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
// The routes that contain a segment: lists is [{ip, pts, at}] (pts as routeSegs takes them, at: when it was traced); newest first, then by address.
function segmentRoutes(lists, key) {
  return (lists || []).filter((r) => routeSegs(r.pts).some((s) => s.key === key)).sort((x, y) => (y.at || 0) - (x.at || 0) || (x.ip < y.ip ? -1 : 1));
}
// Which hop group of a saved route each point of its drawn line stands for (-1: none; home, the first point, and the host's own dot never are), taken in route
// order, so a route that comes back to a place keeps its two visits apart.
function pointGroups(pts, v) {
  const path = (v && v.path) || [], own = ((v && (v.full || v.path)) || []).filter(isDrawable).length;
  let from = 0;
  return (pts || []).map((ll, i) => {
    const at = !i || i > own ? -1 : routeGroupAt({ path: path.slice(from) }, ll);
    if (at < 0) return -1;
    from += at;
    return from;
  });
}
// Who is on a segment, from the routes that share it and no others (a city's hop dot holds every router ever seen there).
// lists as for segmentRoutes, with v (the saved route); hostNet(ip) -> {asn, name} of a destination, for an end no hop group stands for.
// Result: {a, b: [{hop, n, at}] the routers at each end, on most routes first; ips: Map dest -> [ips at a, ips at b];
// pairs: [{from, to, n, bridged, kind}] the networks of the two routers the link joins, on most routes first: from/to are {asn, name}
// or null (home, or nothing known), kind 'backbone' (one ASN), 'handoff' (two) or '' (not both known), bridged: routes where hops
// between the two did not answer}.
function segmentSides(lists, key, hostNet) {
  const a = new Map(), b = new Map(), ips = new Map(), pairs = new Map();
  const net = (h) => (h && (h.asn || h.as_name) ? { asn: h.asn ? String(h.asn) : '', name: h.as_name || '' } : null);
  const note = (m, group, at) => { for (const hop of group) { const x = m.get(hop.ip) || { hop, n: 0, at }; x.n++; m.set(hop.ip, x); } };
  for (const r of segmentRoutes(lists, key)) {
    const s = routeSegs(r.pts).find((x) => x.key === key), at = pointGroups(r.pts, r.v), path = (r.v && r.v.path) || [];
    const group = (i) => (i < 0 ? [] : (((r.v && r.v.hops) || [])[i] || []).filter((h) => h && h.ip));
    const ia = at[s.i - 1], ib = at[s.i], ga = group(ia), gb = group(ib), last = s.i === r.pts.length - 1;
    note(a, ga, path[ia]); note(b, gb, path[ib]);
    ips.set(r.ip, [ga.map((h) => h.ip), gb.length ? gb.map((h) => h.ip) : last ? [r.ip] : []]);
    const ha = [...ga].reverse().find((h) => !h.private), hb = gb.find((h) => !h.private);
    const from = net(ha), to = net(hb) || (!gb.length && last && hostNet ? hostNet(r.ip) : null);
    if (!from && !to) continue;
    const id = (n) => (n ? n.asn || n.name : ''), k = id(from) + '>' + id(to);
    let p = pairs.get(k);
    if (!p) pairs.set(k, p = { from, to, n: 0, bridged: 0, kind: from && to && from.asn && to.asn ? (from.asn === to.asn ? 'backbone' : 'handoff') : '' });
    p.n++;
    if (ha && hb && hb.ttl - ha.ttl > 1) p.bridged++;
  }
  const routers = (m) => [...m.values()].sort((x, y) => y.n - x.n || (x.hop.ttl || 0) - (y.hop.ttl || 0));
  return { a: routers(a), b: routers(b), ips, pairs: [...pairs.values()].sort((x, y) => y.n - x.n) };
}
// The routers right before and right after one router on saved routes (routes: dest -> {hops}), private ones passed over:
// {prev, next: [{hop, n, gaps}] on most routes first (gaps: routes where hops between the two did not answer or have no place),
// ends: {dest, none}: routes where nothing follows, because it is the destination or no placed hop was heard past it}.
function routerNeighbours(routes, ip) {
  const prev = new Map(), next = new Map(), ends = { dest: 0, none: 0 };
  const add = (m, hop, gap) => { const x = m.get(hop.ip) || { hop, n: 0, gaps: 0 }; x.n++; if (gap) x.gaps++; m.set(hop.ip, x); };
  for (const [dest, v] of routes) {
    const flat = ((v && v.hops) || []).flatMap((g) => g || []).filter((h) => h && h.ip).sort((a, b) => (a.ttl || 0) - (b.ttl || 0));
    const i = flat.findIndex((h) => h.ip === ip);
    if (i < 0) continue;
    for (const [m, step] of [[prev, -1], [next, 1]]) {
      let j = i + step;
      while (flat[j] && (flat[j].private || flat[j].ip === ip)) j += step;
      if (flat[j]) add(m, flat[j], Math.abs(flat[j].ttl - flat[i].ttl) > Math.abs(j - i));
      else if (step > 0) ends[ip === dest ? 'dest' : 'none']++;
    }
  }
  const rows = (m) => [...m.values()].sort((a, b) => b.n - a.n || (a.hop.ip < b.hop.ip ? -1 : 1));
  return { prev: rows(prev), next: rows(next), ends };
}
// Can two places this far apart answer this fast? The least round trip is the distance through fibre (FIBRE_KM_PER_RTT_MS km per ms of round
// trip). verdict: 'unknown' without a delta, 'implausible' when the delta falls more than `slack` ms short of that, else 'ok'. A single reply
// time is noisy (a router answers when it gets to it), so this is a flag for a person to look at, not a verdict.
// The segment pane lists this many routes before "show all", and never more than the most.
const SEG_LIST_FIRST = 8, SEG_LIST_MOST = 50;
// How much of a list of `total` routes to draw: {n, toggle: the expander's text or '', note: the line saying it is cut or ''}.
function segmentListCut(total, all) {
  const n = Math.min(total, all ? SEG_LIST_MOST : SEG_LIST_FIRST);
  const toggle = total <= SEG_LIST_FIRST ? '' : all ? 'show fewer' : total > SEG_LIST_MOST ? `show the first ${SEG_LIST_MOST}` : `show all ${total}`;
  return { n, toggle, note: all && total > n ? `showing the first ${n} of ${total}` : '' };
}
// The two rows of the segment pane's Traffic section, from how many destinations go over it, their current rate ('' when idle),
// the packet totals of their hosts since the page loaded, and how long ago the last packet was ('' when none), shown only when idle.
function segmentTraffic(n, rate, sent, received, lastPacket = '') {
  return { destinations: `${n} via this segment${rate ? ` · ${rate} now` : lastPacket ? ` · last packet ${lastPacket}` : ''}`, packets: `↑ ${sent.toLocaleString('en-US')} · ↓ ${received.toLocaleString('en-US')} since page load` };
}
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

if (typeof module !== 'undefined') Object.assign(module.exports, { placeOrder, bundleRoutes, backboneEdges, backboneStyle, TRUNK_MIN, trunkEdges, peerNetworks, nodeAt, segDist, routesNear, knownPath, packetPath, routeHostOk, focusDests, seenOrder, sortBySeen, routeRows, sharedStretch, routeGroups, routeTree, groupRouters, stretchEnds, endKey, commonEnd, endText, stretchFacts, routeHops, lastHopOf, routeInk, segKey, routeSegs, segmentRoutes, segmentSides, routerNeighbours, segmentListCut, segmentTraffic, segmentFloor, runStats, runRtt, routeGroupAt, segmentDeltas, runDiff });
