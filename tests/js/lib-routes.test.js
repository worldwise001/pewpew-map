'use strict';
// Tests for the helpers in pewpew/static/lib-routes.js (run with: node --test tests/js, no dependencies). Fixtures use documentation IP ranges only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { placeOrder, backboneEdges, peerNetworks, backboneStyle, trunkEdges, TRUNK_MIN, bundleRoutes, routesNear, routeRows,
  sharedStretch, routeTree, treeFind, nodeAt, routeHops, lastHopOf, seenOrder, sortBySeen, segKey, UNLOCATED, FIBRE_KM_PER_RTT_MS } = require('../../pewpew/static/lib.js');

const label = (h) => h.label || h.hostname || h.names[0];

const km = ([a, b], [c, d]) => Math.hypot(a - c, b - d) * 111;   // flat stand-in for great-circle

test('placeOrder: frozen order, newcomers last, no duplicates', () => {
  const ips = ['198.51.100.3', '198.51.100.1'];
  placeOrder(ips, [{ ip: '198.51.100.1' }, { ip: '198.51.100.2' }, { ip: '198.51.100.3' }]);   // activity order differs
  assert.deepEqual(ips, ['198.51.100.3', '198.51.100.1', '198.51.100.2']);
});
const flat = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * 111;   // fake km, fine for the test

// ---- backbone edges
const kmApprox = (a, b) => Math.hypot((a[0] - b[0]) * Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180), a[1] - b[1]) * 111.2;
const H = (ip, asn, extra = {}) => ({ ip, asn, as_name: 'Net' + asn, ...extra });
const NYC = [-74, 40.7], CHI = [-87.6, 41.9], DAL = [-96.8, 32.8];

test('backboneEdges: joins consecutive located hops of different places, counts routes once, keyed by network', () => {
  const r1 = { path: [NYC, CHI, DAL], hops: [[H('192.0.2.1', 64500)], [H('192.0.2.2', 64500)], [H('192.0.2.3', 64500)]] };
  const r2 = { path: [DAL, CHI], hops: [[H('192.0.2.3', 64500)], [H('192.0.2.2', 64500)]] };   // same edge, other direction
  const r3 = { path: [NYC, CHI], hops: [[H('198.51.100.1', 64501)], [H('198.51.100.2', 64501)]] };  // other network
  const e = backboneEdges(new Map([['203.0.113.1', r1], ['203.0.113.2', r2], ['203.0.113.3', r3]]), kmApprox);
  assert.equal(e.size, 3);
  const chiDal = [...e.values()].find((x) => x.asn === 64500 && x.dests.has('203.0.113.2'));
  assert.equal(chiDal.n, 2);
  assert.deepEqual([...chiDal.dests].sort(), ['203.0.113.1', '203.0.113.2']);
  assert.equal(chiDal.as_name, 'Net64500');
  assert.ok(chiDal.km > 1000 && chiDal.mid.every(Number.isFinite));
  assert.equal([...e.values()].filter((x) => x.asn === 64501).length, 1);
});

test('backboneEdges: skips same place, private, unplaced and network-less hops', () => {
  const near = [-74.02, 40.72];
  const rs = [
    ['a', { path: [NYC, near], hops: [[H('192.0.2.1', 1)], [H('192.0.2.2', 1)]] }],                       // same place
    ['b', { path: [NYC, CHI], hops: [[H('10.0.0.1', 1, { private: true })], [H('192.0.2.2', 1)]] }],     // private start
    ['c', { path: [NYC, null, CHI], hops: [[H('192.0.2.1', 1)], [H('192.0.2.5', 1)], [H('192.0.2.2', 1)]] }],  // unplaced bridged
    ['d', { path: [NYC, CHI], hops: [[{ ip: '192.0.2.1' }], [{ ip: '192.0.2.2' }]] }],                  // no ASN
    ['e', { path: [NYC, CHI], hops: [] }],
  ];
  const e = backboneEdges(rs, kmApprox);
  assert.equal(e.size, 1);   // only route c, bridging the gap
  assert.equal([...e.values()][0].n, 1);
});

test('backboneEdges: routers at the ends and routing peers beyond each end', () => {
  const r = { path: [NYC, CHI, DAL, [-118.2, 34]], hops: [[H('192.0.2.1', 2)], [H('192.0.2.2', 1)], [H('192.0.2.3', 1)], [H('192.0.2.4', 3)]] };
  const e = backboneEdges([['x', r]], kmApprox);
  const mid = [...e.values()].find((x) => x.asn === 1 && x.ha.size + x.hb.size === 2 && [...x.ha.keys(), ...x.hb.keys()].includes('192.0.2.3'));
  assert.ok(mid, 'edge keyed by AS1');
  const [lo, hi] = [mid.sideA, mid.sideB];
  // A and B are ordered by place key; whichever it is, one side saw AS2's router and the other AS3's
  const names = [...lo.keys(), ...hi.keys()].sort();
  assert.deepEqual(names, ['192.0.2.1', '192.0.2.4']);   // NYC's AS2 router before CHI, LA's AS3 router after DAL
  const side = (m) => peerNetworks(m).map((p) => p.asn);
  assert.deepEqual([side(lo), side(hi)].flat().sort(), [2, 3]);
  assert.deepEqual([...mid.ha.keys(), ...mid.hb.keys()].sort(), ['192.0.2.2', '192.0.2.3']);
});

test('backboneStyle: busier is thicker and brighter; one route is the base look', () => {
  const lo = backboneStyle(1, 50), hi = backboneStyle(50, 50);
  assert.ok(hi.w > lo.w && hi.alpha > lo.alpha);
  assert.deepEqual(backboneStyle(1, 1), backboneStyle(1, 1));
  assert.ok(Number.isFinite(backboneStyle(1, 1).w));
});

test('peerNetworks: groups routers by network, busiest first', () => {
  const m = new Map([['1', { hop: H('1', 7), n: 1 }], ['2', { hop: H('2', 7), n: 3 }], ['3', { hop: H('3', 8), n: 2 }]]);
  const p = peerNetworks(m);
  assert.deepEqual(p.map((x) => [x.asn, x.n]), [[7, 4], [8, 2]]);
  assert.equal(p[0].routers[0].hop.ip, '2');
});

// ---- trunk edges (shape taken from live saved routes: first placed hop at ttl 8+, a busy Cleveland-Chicago pair on one network)
const CLE = [-81.7, 41.5], BOS = [-71.1, 42.4];
const TH = (ip, asn, ttl) => ({ ip, asn, as_name: 'Net' + asn, ttl });
// origin-side point, then the trunk pair, then a destination-side point: a trunk sits in the middle
const route = (i, dasn, tail = 5, asn = 174) => [`203.0.113.${i}`, { dasn, tail,
  path: [BOS, CLE, CHI, DAL], hops: [[TH('192.0.2.1', asn, 7)], [TH('192.0.2.2', asn, 9)], [TH('192.0.2.3', asn, 10)], [TH('192.0.2.4', asn, 12)]] }];

test('trunkEdges: a middle pair used by routes to three destination networks is a trunk, with hop range and networks', () => {
  const rs = [route(1, 100), route(2, 200), route(3, 300)];
  const t = trunkEdges(backboneEdges(new Map(rs), kmApprox));
  const pair = t.find((x) => x.paths === 3 && x.nets[0].asn === 174 && x.ttlMin === 9);
  assert.ok(pair, JSON.stringify(t.map((x) => [x.key, x.paths])));
  assert.equal(pair.dnets, 3); assert.equal(pair.ttlMed, 9);
  assert.ok(pair.km > 300 && pair.mid.every(Number.isFinite));
  assert.equal(TRUNK_MIN, 3);
});

test('trunkEdges: first placed point, destination-near end and low ttl never count; one network of many hosts is not a trunk', () => {
  // BOS-CLE starts at the first placed point; CHI-DAL ends at the last point with a short tail: neither is a middle edge
  const t = trunkEdges(backboneEdges(new Map([route(1, 100, 1), route(2, 200, 1), route(3, 300, 1)]), kmApprox));
  assert.deepEqual(t.map((x) => x.paths), [3]);   // only CLE-CHI is left
  // three hosts, one destination network: one distinct network, below the threshold; 2 is enough when asked
  const same = new Map([route(1, 100), route(2, 100), route(3, 100)]);
  assert.equal(trunkEdges(backboneEdges(same, kmApprox)).length, 0);
  const two = new Map([route(1, 100), route(2, 200)]);
  assert.equal(trunkEdges(backboneEdges(two, kmApprox)).length, 0);
  assert.equal(trunkEdges(backboneEdges(two, kmApprox), 2).length, 2);   // CLE-CHI and CHI-DAL
  // near end under ttl 4: the router is still next to the origin
  const low = [1, 2, 3].map((i) => [`203.0.113.${i}`, { dasn: i, tail: 5, path: [BOS, CLE, CHI, DAL],
    hops: [[TH('192.0.2.1', 174, 1)], [TH('192.0.2.2', 174, 2)], [TH('192.0.2.3', 174, 3)], [TH('192.0.2.4', 174, 4)]] }]);
  assert.equal(trunkEdges(backboneEdges(new Map(low), kmApprox)).length, 0);   // CLE-CHI starts at ttl 2, CHI-DAL at 3
});

test('trunkEdges: two networks over one pair add up and the busiest network is the one a click selects', () => {
  const rs = [route(1, 100), route(2, 200, 5, 1299), route(3, 300, 5, 1299)];
  const t = trunkEdges(backboneEdges(new Map(rs), kmApprox));
  const pair = t.find((x) => x.paths === 3);
  assert.deepEqual(pair.nets.map((n) => [n.asn, n.n]), [[1299, 2], [174, 1]]);
  assert.ok(pair.top.startsWith('1299|'));
});

test('bundleRoutes: routers of one network in one city are one bundle, and the home ISP comes first', () => {
  const acme = (ip, ttl, city) => ({ ip, ttl, asn: 64505, as_name: 'Acme', city, cc: 'CA', rtt: ttl });
  const routes = new Map([
    ['1.1.1.1', { hops: [[{ ip: '192.168.1.1', private: true, ttl: 1 }], [acme('203.0.113.1', 2, 'Toronto')], [acme('203.0.113.2', 3, 'Toronto')],
      [{ ip: '9.9.9.9', ttl: 6, asn: 3356, as_name: 'Lumen', city: 'Chicago', cc: 'US', rtt: 20 }]] }],
    ['2.2.2.2', { hops: [[acme('203.0.113.3', 2, 'Toronto')], [acme('198.51.100.1', 4, 'Montreal')]] }],
  ]);
  const { isp, bundles } = bundleRoutes(routes);
  assert.equal(isp, 64505);
  assert.deepEqual(bundles.map((b) => [b.asn, b.city, b.routers.size, b.dests.size, b.isp]),
    [[64505, 'Toronto', 3, 2, true], [64505, 'Montreal', 1, 1, true], [3356, 'Chicago', 1, 1, false]]);
  assert.deepEqual([bundles[0].ttlMin, bundles[0].ttlMax], [2, 3]);   // the private hop never counts
  assert.deepEqual(bundleRoutes(new Map()), { isp: null, bundles: [] });
});

test('bundleRoutes: the destination answering as the last hop is not a router', () => {
  const routes = new Map([['16.1.1.1', { hops: [[{ ip: '203.0.113.1', ttl: 2, asn: 64505, city: 'Toronto', cc: 'CA' }], [{ ip: '16.1.1.1', ttl: 13, asn: 16509, city: 'Ashburn', cc: 'US' }]] }]]);
  const { bundles } = bundleRoutes(routes);
  assert.deepEqual(bundles.map((b) => b.asn), [64505]);
});

test('routesNear: nearest route wins, a shared stretch is a bundle with the most recently heard host first', () => {
  const v = (ip, pts, seen) => ({ ip, seen, pts: pts.map(([x, y]) => [x, y, true]) });
  const polys = [v('198.51.100.1', [[0, 0], [100, 0]], 5), v('198.51.100.2', [[0, 1], [100, 1]], 9), v('198.51.100.3', [[0, 50], [100, 50]], 1)];
  assert.equal(routesNear(polys, 50, 20, 6), null);
  const one = routesNear(polys, 50, 48, 6);
  assert.deepEqual(one.group.map((h) => h.ip), ['198.51.100.3']);
  const two = routesNear(polys, 50, 0.4, 6, 2);   // both lines within 2px of each other: one bundle
  assert.deepEqual(two.group.map((h) => h.ip), ['198.51.100.2', '198.51.100.1']);
  assert.equal(two.best.ip, '198.51.100.2');
  const far = routesNear(polys, 50, -3, 6, 0.5);   // clearly nearer to the first
  assert.deepEqual(far.group.map((h) => h.ip), ['198.51.100.1']);
});

test('routesNear: hidden (far side of the globe) segments never match', () => {
  const polys = [{ ip: '203.0.113.9', seen: 0, pts: [[0, 0, false], [100, 0, true], [200, 0, true]] }];
  assert.equal(routesNear(polys, 10, 0, 6), null);
  assert.equal(routesNear(polys, 150, 0, 6).best.ip, '203.0.113.9');
});

test('routeRows: one row per placed destination, most recently heard first, routers exclude the destination', () => {
  const hop = (ip) => ({ ip }), routes = new Map([
    ['198.51.100.1', { at: 100, hops: [[hop('192.0.2.1')], [hop('192.0.2.2')], [hop('198.51.100.1')]] }],
    ['198.51.100.2', { at: 200, hops: [[hop('192.0.2.1')], [hop('198.51.100.2')]] }],
    ['198.51.100.3', { at: 300, hops: [[hop('198.51.100.3')]] }]]);
  const hosts = new Map([
    ['198.51.100.1', { ll: [1, 1], seen: 50, inb: 5, outb: 1, asn: { asn: 64500, name: 'Example Net' } }],
    ['198.51.100.2', { ll: [2, 2], seen: 90, inb: 0 }],
    ['198.51.100.3', { ll: null, unknown: true, seen: 99 }]]);
  const rows = routeRows([...routes.keys(), '203.0.113.9'], routes, hosts);
  assert.deepEqual(rows.map((r) => r.ip), ['198.51.100.2', '198.51.100.1']);   // unplaced and route-less hosts are not listed
  assert.equal(rows[1].routers, 2); assert.equal(rows[1].hops, 3); assert.equal(rows[1].inward, true); assert.equal(rows[0].inward, false);
  assert.equal(rows[1].asn, 64500);
});

test('sharedStretch: the segments all routes have in common', () => {
  const H = [0, 0], A = [10, 0], B = [20, 0], C = [20, 10], D = [30, -10];
  assert.deepEqual(sharedStretch([[H, A, B, C], [H, A, B, D]]), [[H, A], [A, B]]);
  assert.deepEqual(sharedStretch([[H, A, C], [H, B, D]]), []);
  assert.deepEqual(sharedStretch([]), []);
});

test('routeTree: routes sharing their first networks share a branch, busiest first, unplaced hosts left out', () => {
  const hop = (ip, asn, city, extra = {}) => [{ ip, asn, city, cc: 'XX', ...extra }];
  const mk = (dest, path) => [dest, { hops: [hop('10.0.0.1', null, '', { private: true }), ...path, [{ ip: dest, asn: 64999, city: 'Z' }]] }];
  const isp = hop('192.0.2.1', 64500, 'Home'), isp2 = hop('192.0.2.2', 64500, 'Home'), a = hop('192.0.2.10', 64501, 'Aville'), b = hop('192.0.2.20', 64502, 'Bville');
  const routes = new Map([mk('198.51.100.1', [isp, a]), mk('198.51.100.2', [isp2, a]), mk('198.51.100.3', [isp, b]), mk('198.51.100.4', [isp, b]), mk('198.51.100.5', [isp])]);
  const hosts = new Map(['1', '2', '3', '4'].map((n) => ['198.51.100.' + n, { ll: [1, 1] }]));
  hosts.set('198.51.100.5', { ll: null, unknown: true });
  const tree = routeTree(routes, hosts, (ip) => (ip.endsWith('.2') ? 50 : 1));
  assert.equal(tree.children.length, 1);   // one first-hop group: AS64500 in Home (a run of the same group counts once)
  const first = tree.children[0];
  assert.equal(first.dests.size, 4); assert.equal(first.routers.size, 2); assert.equal(first.pk, 53);
  assert.deepEqual(first.children.map((c) => c.city), ['Aville', 'Bville']);   // Aville carries 51 packets, Bville 2
  assert.equal(first.children[0].depth, 1);
  assert.equal(treeFind(tree, first.children[1].id), first.children[1]);
  assert.equal(treeFind(tree, 'nope'), null);
});

test('nodeAt: the nearest positioned node within the pick radius, scaled by zoom', () => {
  const nodes = [{ key: 'a', x: 0, y: 0 }, { key: 'b', x: 10, y: 0 }, { key: 'c' }];
  assert.equal(nodeAt(nodes, 8, 0, 1).key, 'b');
  assert.equal(nodeAt(nodes, 40, 0, 1), null);
  assert.equal(nodeAt(nodes, 20, 0, 4), null);   // zoomed in the radius shrinks in world units: 4
  assert.equal(nodeAt(nodes, 3, 0, 4).key, 'a');
  assert.equal(nodeAt([], 0, 0, 1), null);
});

test('routeHops / lastHopOf: a saved route with no hops (a trace nothing answered) is not an error', () => {
  for (const rt of [undefined, null, {}, { hops: [] }, { hops: [[]] }, { hops: [[], []] }, { hops: null }]) {
    assert.deepEqual(routeHops(rt).length === 0 || routeHops(rt).every((g) => g.length === 0), true);
    assert.equal(lastHopOf(rt), null);
  }
  const rt = { hops: [[{ ip: '192.0.2.1', ttl: 1 }], [{ ip: '192.0.2.2', ttl: 2 }, { ip: '192.0.2.3', ttl: 2 }], []] };
  assert.equal(lastHopOf(rt).ip, '192.0.2.3');   // the last group that answered
  assert.equal(routeHops(rt).length, 3);
});

test('sortBySeen: most recently seen first, then traffic, then name; never seen last; stable', () => {
  const r = (ip, seen, pk, name) => ({ ip, seen, pk, name });
  const rows = [r('a', 100, 5, 'b-host'), r('b', 300, 1, 'z'), r('c', 100, 9, 'a-host'), r('d', 100, 5, 'a-host'), r('e', undefined, 99, 'x'), r('f', 0, 5, 'y'), r('g', 300, 1, 'z')];
  assert.deepEqual(sortBySeen(rows).map((x) => x.ip), ['b', 'g', 'c', 'd', 'a', 'e', 'f']);   // 300s (b, g keep their order), then 100s by traffic then name, then the never seen by traffic
  assert.deepEqual(rows.map((x) => x.ip), ['a', 'b', 'c', 'd', 'e', 'f', 'g']);   // the input is untouched
  assert.deepEqual(sortBySeen([]), []); assert.equal(seenOrder(r('x', 5), r('y', 5)) <= 0, true);
  assert.deepEqual(sortBySeen([{ ip: '2' }, { ip: '1' }]).map((x) => x.ip), ['1', '2']);   // no name, no traffic, never seen: by address
  const hosts = new Map([['198.51.100.1', { ll: [1, 1], seen: 50, inb: 5, outb: 1, label: 'Alpha' }], ['198.51.100.2', { ll: [2, 2], seen: 50, inb: 9, outb: 0, hostname: 'beta' }], ['198.51.100.3', { ll: [3, 3] }]]);
  const routes = new Map([...hosts.keys()].map((ip) => [ip, { at: 1, hops: [[{ ip: '192.0.2.1' }]] }]));
  assert.deepEqual(routeRows([...hosts.keys()], routes, hosts).map((x) => x.ip), ['198.51.100.2', '198.51.100.1', '198.51.100.3']);   // equal last-seen: more traffic first; the host never heard from last
});

test('routeInk: only the selected route takes the selected colour (colors.test.js measures it)', () => {
  const { SELECTED_ROUTE_COLOR, routeInk } = require('../../pewpew/static/lib.js');
  assert.equal(routeInk(true, '#123456'), SELECTED_ROUTE_COLOR);
  assert.equal(routeInk(false, '#123456'), '#123456');
});

test('segments: keys, the routes that share one (newest first), the speed floor, run statistics and run differences', () => {
  const { segKey, routeSegs, segmentRoutes, segmentFloor, runStats, runRtt, segmentDeltas, runDiff, FIBRE_KM_PER_RTT_MS } = require('../../pewpew/static/lib.js');
  const H = [-5, 5], A = [10, 10], B = [20, 20], C = [30, 30];
  assert.equal(segKey(A, B), '10.0,10.0>20.0,20.0');
  assert.equal(segKey([10.04, 10.04], B), segKey(A, B));   // the same place to a tenth of a degree
  assert.deepEqual(routeSegs([H, A, B]).map((s) => [s.i, s.key]), [[1, segKey(H, A)], [2, segKey(A, B)]]);
  assert.deepEqual(routeSegs([H, A, A, B]).map((s) => s.i), [1, 3]);   // a hop in the same place is no segment
  assert.deepEqual(routeSegs([H, UNLOCATED, B]), []);   // nothing drawn to a placeholder
  assert.deepEqual(routeSegs([]), []);
  assert.deepEqual(routeSegs(null), []);
  const lists = [{ ip: 'x', pts: [H, A, B], at: 100 }, { ip: 'y', pts: [H, A, B, C], at: 300 }, { ip: 'z', pts: [H, B, C], at: 200 }, { ip: 'w', pts: [H, A, B], at: 300 }];
  assert.deepEqual(segmentRoutes(lists, segKey(A, B)).map((r) => r.ip), ['w', 'y', 'x']);   // newest first, a tie by address
  assert.deepEqual(segmentRoutes(lists, segKey(B, C)).map((r) => r.ip), ['y', 'z']);
  assert.deepEqual(segmentRoutes(lists, 'nope'), []);
  assert.deepEqual(segmentRoutes(null, 'k'), []);
  const f = segmentFloor(1000, 12);   // 1000 km needs 10 ms through fibre
  assert.equal(f.floorMs, 1000 / FIBRE_KM_PER_RTT_MS);
  assert.equal(f.verdict, 'ok');
  assert.equal(segmentFloor(1000, 8.9).verdict, 'implausible');   // more than the 1 ms slack short
  assert.equal(segmentFloor(1000, 9.5).verdict, 'ok');   // within the slack
  assert.equal(segmentFloor(1000, -3).verdict, 'implausible');
  assert.equal(segmentFloor(1000, null).verdict, 'unknown');
  assert.deepEqual([segmentFloor(0, 0).floorMs, segmentFloor(0, 0).verdict], [0, 'ok']);   // the same place
  assert.deepEqual(runStats([5, 1, 9]), { n: 3, min: 1, median: 5, max: 9 });
  assert.deepEqual(runStats([4, 2]), { n: 2, min: 2, median: 3, max: 4 });
  assert.deepEqual(runStats([]), { n: 0, min: null, median: null, max: null });
  assert.deepEqual(runStats([NaN, 7, null]), { n: 1, min: 7, median: 7, max: 7 });
  const runs = [{ started: 3, hops: [{ ttl: 1, ip: 'a', rtt: 2 }, { ttl: 2, ip: 'b', rtt: 10 }, { ttl: 3, ip: 'b', rtt: 8 }] },
    { started: 2, hops: [{ ttl: 1, ip: 'a', rtt: 3 }, { ttl: 2 }] },
    { started: 1, hops: [{ ttl: 1, ip: 'a', rtt: 2.5 }, { ttl: 2, ip: 'b', rtt: 12 }] }];
  assert.equal(runRtt(runs[0], 'b'), 8);   // the least of its replies
  assert.equal(runRtt(runs[1], 'b'), null);
  assert.equal(runRtt(runs[0], 'home'), 0);
  assert.deepEqual(segmentDeltas(runs, 'a', 'b'), [{ started: 3, ms: 6 }, { started: 1, ms: 9.5 }]);   // the run where b was silent is skipped
  assert.deepEqual(segmentDeltas(runs, 'home', 'a').map((d) => d.ms), [2, 3, 2.5]);
  assert.deepEqual(segmentDeltas(null, 'a', 'b'), []);
  const d = runDiff({ hops: [{ ttl: 1, ip: 'a' }, { ttl: 2, ip: 'b' }, { ttl: 3 }] }, { hops: [{ ttl: 1, ip: 'a' }, { ttl: 2, ip: 'c' }, { ttl: 3, ip: 'd' }, { ttl: 4, ip: 'e' }] });
  assert.deepEqual(d.changed, [{ ttl: 2, from: 'b', to: 'c' }, { ttl: 3, from: '', to: 'd' }, { ttl: 4, from: '', to: 'e' }]);
  assert.equal(d.same, 1);
  assert.deepEqual(runDiff({ hops: [{ ttl: 1, ip: 'a' }] }, { hops: [{ ttl: 1, ip: 'a' }] }), { changed: [], same: 1 });
  assert.deepEqual(runDiff({ hops: [{ ttl: 2, ip: 'a' }] }, { hops: [{ ttl: 2 }] }).changed, [{ ttl: 2, from: 'a', to: '' }]);   // went silent
  assert.deepEqual(runDiff(null, null), { changed: [], same: 0 });
});

test('segment ends: the hop group at a place, and a list of addresses for the reply time', () => {
  const { routeGroupAt, runRtt, segmentDeltas } = require('../../pewpew/static/lib.js');
  const v = { path: [[10, 10], [20, 20], [30, 30]], hops: [] };
  assert.equal(routeGroupAt(v, [20.04, 20.04]), 1);   // the same tenth of a degree
  assert.equal(routeGroupAt(v, [20.4, 20.3]), 1);   // near enough
  assert.equal(routeGroupAt(v, [50, 50]), -1);
  assert.equal(routeGroupAt(null, [1, 1]), -1);
  assert.equal(routeGroupAt({ path: [] }, [1, 1]), -1);
  const run = { started: 1, hops: [{ ttl: 1, ip: 'a', rtt: 4 }, { ttl: 1, ip: 'b', rtt: 3 }, { ttl: 2, ip: 'c', rtt: 9 }] };
  assert.equal(runRtt(run, ['a', 'b']), 3);   // the least of any address at the dot
  assert.equal(runRtt(run, ['x']), null);
  assert.equal(runRtt(run, 'a'), 4);
  assert.deepEqual(segmentDeltas([run], ['a', 'b'], ['c']), [{ started: 1, ms: 6 }]);
  assert.deepEqual(segmentDeltas([run], 'home', ['a']), [{ started: 1, ms: 4 }]);
});

test('segmentListCut: eight routes, then an expander, never more than fifty', () => {
  const { segmentListCut } = require('../../pewpew/static/lib.js');
  assert.deepEqual(segmentListCut(8, false), { n: 8, toggle: '', note: '' });
  assert.deepEqual(segmentListCut(12, false), { n: 8, toggle: 'show all 12', note: '' });
  assert.deepEqual(segmentListCut(12, true), { n: 12, toggle: 'show fewer', note: '' });
  assert.deepEqual(segmentListCut(70, false), { n: 8, toggle: 'show the first 50', note: '' });
  assert.deepEqual(segmentListCut(70, true), { n: 50, toggle: 'show fewer', note: 'showing the first 50 of 70' });
});

test('segmentTraffic: the Traffic rows, with a rate only when there is one', () => {
  const { segmentTraffic } = require('../../pewpew/static/lib.js');
  assert.deepEqual(segmentTraffic(3, '2 pkt/s', 1200, 40), { destinations: '3 via this segment · 2 pkt/s now', packets: '↑ 1,200 · ↓ 40 since page load' });
  assert.equal(segmentTraffic(0, '', 0, 0).destinations, '0 via this segment');
  assert.equal(segmentTraffic(2, '', 5, 5, '4m ago').destinations, '2 via this segment · last packet 4m ago');
  assert.equal(segmentTraffic(2, '1 pkt/s', 5, 5, 'just now').destinations, '2 via this segment · 1 pkt/s now');
});

test('a point under the pointer wins over a line: pickHit takes the finders in order', () => {
  const { pickHit, pointPx, hitPx, labelAt, hoverKey } = require('../../pewpew/static/lib.js');
  const point = { type: 'host' }, line = { type: 'route' };
  let asked = false;
  assert.equal(pickHit(() => point, () => { asked = true; return line; }), point);
  assert.equal(asked, false);   // a line is not even searched
  assert.equal(pickHit(() => null, () => line), line);
  assert.equal(pickHit(() => null), null);
  for (const k of [1, 4, 40]) assert.ok(pointPx(k) > Math.max(7, hitPx(k) * 0.6));   // dots reach further than route lines
  const boxes = [{ x: 10, y: 50, w: 40, name: 'under' }, { x: 30, y: 52, w: 40, name: 'top' }];
  assert.equal(labelAt(boxes, 40, 51).name, 'top');
  assert.equal(labelAt(boxes, 12, 50).name, 'under');
  assert.equal(labelAt(boxes, 40, 80), null);
  assert.equal(hoverKey({ type: 'city', name: 'Chicago' }), 'city:Chicago');
});

test('segment sides: only the routes on the segment give its routers and network pairs, not everything at the two places', () => {
  const { segKey, segmentSides } = require('../../pewpew/static/lib.js');
  const H = [-5, 5], A = [10, 10], B = [20, 20], C = [30, 30];
  const hop = (ttl, n, asn) => ({ ttl, ip: '192.0.2.' + n, asn, as_name: asn ? 'NET' + asn + ' - Example ' + asn : '' });
  const route = (ip, path, hops) => ({ ip, pts: [H, ...path], at: 1, v: { path, hops } });
  const lists = [
    route('203.0.113.1', [A, B], [[hop(2, 1, 64500), hop(3, 2, 64501)], [hop(4, 3, 64501)]]),
    route('203.0.113.2', [A, B], [[hop(3, 2, 64501)], [hop(6, 4, 64502)]]),   // two hops did not answer
    route('203.0.113.3', [A, C], [[hop(2, 5, 64509)], [hop(3, 6, 64509)]]),   // through A, but not to B
    route('203.0.113.4', [C, B], [[hop(2, 7, 64510)], [hop(3, 8, 64510)]]),   // to B, but not from A
    route('203.0.113.5', [A, B], [[hop(2, 1, 64500), hop(3, 2, 64501)], [hop(4, 3, 64501)]]),
  ];
  const s = segmentSides(lists, segKey(A, B));
  assert.deepEqual(s.a.map((x) => [x.hop.ip, x.n]), [['192.0.2.2', 3], ['192.0.2.1', 2]]);
  assert.deepEqual(s.b.map((x) => x.hop.ip), ['192.0.2.3', '192.0.2.4']);
  assert.deepEqual(s.pairs.map((p) => [p.from.asn, p.to.asn, p.kind, p.n, p.bridged]), [['64501', '64501', 'backbone', 2, 0], ['64501', '64502', 'handoff', 1, 1]]);
  assert.deepEqual(s.ips.get('203.0.113.2'), [['192.0.2.2'], ['192.0.2.4']]);
  // the first segment starts at home; a destination end that no hop stands for takes the destination's own network
  const D = [40, 40], tail = [{ ip: '203.0.113.9', pts: [H, A, D], at: 1, v: { path: [A], hops: [[hop(2, 1, 64500)]] } }];
  const end = segmentSides(tail, segKey(A, D), () => ({ asn: '64511', name: 'Example' }));
  assert.deepEqual([end.b, end.pairs[0].to.asn, end.pairs[0].kind], [[], '64511', 'handoff']);
  assert.deepEqual(end.ips.get('203.0.113.9'), [['192.0.2.1'], ['203.0.113.9']]);
  // home next to a later hop must not claim that hop and hide the ones before it
  const NEAR = [20.1, 20.1], loop = [{ ip: '203.0.113.8', pts: [NEAR, A, B], at: 1, v: { path: [A, B], hops: [[hop(2, 1, 64500)], [hop(3, 3, 64501)]] } }];
  assert.deepEqual(segmentSides(loop, segKey(A, B)).ips.get('203.0.113.8'), [['192.0.2.1'], ['192.0.2.3']]);
  const first = segmentSides(tail, segKey(H, A));
  assert.deepEqual([first.a, first.pairs[0].from, first.pairs[0].to.asn, first.pairs[0].kind], [[], null, '64500', '']);
});

test('router neighbours: the adjacent public hops, gaps, and routes where nothing follows', () => {
  const { routerNeighbours } = require('../../pewpew/static/lib.js');
  const h = (ttl, n, extra) => ({ ttl, ip: '192.0.2.' + n, ...extra });
  const routes = new Map([
    ['203.0.113.1', { hops: [[h(1, 1, { private: true }), h(2, 2)], [h(3, 9)], [h(4, 3)]] }],
    ['203.0.113.2', { hops: [[h(2, 2)], [h(3, 9), h(6, 4)]] }],   // hops 4 and 5 are missing
    ['192.0.2.9', { hops: [[h(2, 5), h(3, 9, {})]] }],            // it is the destination
    ['203.0.113.3', { hops: [[h(1, 1, { private: true }), h(2, 9)]] }],
    ['203.0.113.4', { hops: [[h(2, 7)]] }],
  ]);
  const r = routerNeighbours(routes, '192.0.2.9');
  assert.deepEqual(r.prev.map((x) => [x.hop.ip, x.n, x.gaps]), [['192.0.2.2', 2, 0], ['192.0.2.5', 1, 0]]);
  assert.deepEqual(r.next.map((x) => [x.hop.ip, x.n, x.gaps]), [['192.0.2.3', 1, 0], ['192.0.2.4', 1, 1]]);
  assert.deepEqual(r.ends, { dest: 1, none: 1 });
});
