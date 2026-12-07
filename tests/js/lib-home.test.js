'use strict';
// Tests for the helpers in pewpew/static/lib-home.js (run with: node --test tests/js, no dependencies). Fixtures use documentation IP ranges only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { deviceNaming, handoffKind, ispRoutes, makerNote, macChange, makerHtml, ispRouterGraph, addWan, ispPaths, linkPull, ispLinkAlpha, ispTree,
  wanSpot, ispLayers, fitScale, orgOf, orgClusters, tagOrgs, hideHops, SHOW_ISP_HOPS, layerKey, layersOpen, toggleLayer, layersToJson,
  layersFromJson, ispEdgeTarget, ispLinkKey, segKey } = require('../../pewpew/static/lib.js');

const isV6 = (ip) => ip.includes(':');
const label = (h) => h.label || h.hostname || h.names[0];

test('deviceNaming: router stays "Router", vendor goes in sub', () => {
  const gw = { kind: 'gateway', port: '' };
  const r = deviceNaming(gw, [{ ip: '192.0.2.1', vendor: 'MikroTik' }], label, isV6);
  assert.equal(r.label, 'Router');
  assert.equal(r.sub, '192.0.2.1 · MikroTik');
  assert.equal(r.primary, '192.0.2.1');
});

test('deviceNaming: self, vendor-only guess, bare ip', () => {
  assert.equal(deviceNaming({ kind: 'self' }, [{ ip: '192.0.2.5' }], label, isV6).label, 'This machine');
  const v = deviceNaming({ kind: 'local' }, [{ ip: '192.0.2.9', vendor: 'Acme' }], label, isV6);
  assert.equal(v.label, 'Acme device');
  assert.equal(v.sub, '192.0.2.9');   // vendor not repeated: it is already the label
  const b = deviceNaming({ kind: 'local' }, [{ ip: '192.0.2.10' }], label, isV6);
  assert.equal(b.label, '192.0.2.10');
  assert.equal(b.sub, '');
});

test('deviceNaming: named host shows name, ip, vendor and switch port; prefers IPv4 as primary', () => {
  const hs = [{ ip: '2001:db8::1', hostname: 'laptop' }, { ip: '192.0.2.20', vendor: 'Acme' }];
  const r = deviceNaming({ kind: 'local', port: 'ether3' }, hs, label, isV6);
  assert.equal(r.primary, '192.0.2.20');
  assert.equal(r.label, 'laptop');
  assert.equal(r.sub, '192.0.2.20 · Acme · ⇄ ether3');
  assert.equal(deviceNaming({ kind: 'self', port: 'self' }, [{ ip: '192.0.2.5' }], label, isV6).sub, '192.0.2.5');
});
const NYC = [-74, 40.7], CHI = [-87.6, 41.9], DAL = [-96.8, 32.8];

// ---- trunk edges (shape taken from live saved routes: first placed hop at ttl 8+, a busy Cleveland-Chicago pair on one network)
const CLE = [-81.7, 41.5], BOS = [-71.1, 42.4];
const TH = (ip, asn, ttl) => ({ ip, asn, as_name: 'Net' + asn, ttl });
// origin-side point, then the trunk pair, then a destination-side point: a trunk sits in the middle
const route = (i, dasn, tail = 5, asn = 174) => [`203.0.113.${i}`, { dasn, tail,
  path: [BOS, CLE, CHI, DAL], hops: [[TH('192.0.2.1', asn, 7)], [TH('192.0.2.2', asn, 9)], [TH('192.0.2.3', asn, 10)], [TH('192.0.2.4', asn, 12)]] }];

test('handoffKind: exchange, transit, cloud, peer, other from what is known of the network', () => {
  const nt = (label, extra = {}) => ({ badges: [{ kind: 'network_type', label }], ...extra });
  assert.equal(handoffKind(nt('backbone?', { ix: { name: 'Example-IX' } })), 'exchange');
  assert.equal(handoffKind(nt('backbone?')), 'transit');
  assert.equal(handoffKind(nt('datacenter?')), 'cloud / CDN');
  assert.equal(handoffKind(nt('residential?')), 'peer');
  assert.equal(handoffKind({ badges: [{ kind: 'anonymizer', label: 'datacenter address' }] }), 'cloud / CDN');
  assert.equal(handoffKind({ badges: [] }), 'other');
  assert.equal(handoffKind(null), 'other');
});

test('ispRoutes: the ISP trunk in path order, handoffs grouped by kind, routes with no ISP router handed off at the first network seen', () => {
  const R = (ip, asn, city, badge, ix) => [{ ip, asn, city, cc: 'XX', badges: badge ? [{ kind: 'network_type', label: badge }] : [], ix }];
  const mk = (dest, path) => [dest, { hops: [[{ ip: '10.0.0.1', private: true }], ...path, [{ ip: dest, asn: 64999 }]] }];
  const ia = R('192.0.2.1', 64500, 'Home'), ib = R('192.0.2.2', 64500, 'Metro');
  const routes = new Map([
    mk('198.51.100.1', [ia, ib, R('192.0.2.50', 64501, 'Metro', 'backbone?')]),
    mk('198.51.100.2', [ia, ib, R('192.0.2.50', 64501, 'Metro', 'backbone?')]),
    mk('198.51.100.3', [ia, R('192.0.2.60', 64502, 'Metro', 'datacenter?')]),
    mk('198.51.100.4', [ia, ib, R('192.0.2.70', 64503, 'Metro', 'backbone?', { name: 'Example-IX' })]),
    mk('198.51.100.5', [ia, ib]),
    mk('198.51.100.6', [R('192.0.2.80', 64501, 'Elsewhere', 'backbone?')]),
    mk('198.51.100.7', [])]);
  const hosts = new Map([...routes.keys()].map((ip) => [ip, { ll: [1, 1] }]));
  const r = ispRoutes(routes, hosts, 64500, (ip) => (ip.endsWith('.1') ? 10 : 1));
  const first = r.trunk.children[0];
  assert.equal(first.dests.size, 5); assert.deepEqual(first.children.map((c) => c.city), ['Metro']);   // Home -> Metro, in path order
  assert.equal(first.children[0].dests.size, 4);
  assert.deepEqual([...r.handoffs.keys()].sort(), ['cloud / CDN', 'exchange', 'transit']);
  assert.equal(r.handoffs.get('transit').dests.size, 3); assert.equal(r.handoffs.get('transit').pk, 12);   // .6 shows none of the ISP's routers: handed off at the first network seen
  assert.equal(r.handoffs.get('exchange').nets[0].ix, 'Example-IX');
  assert.deepEqual([...r.inside], ['198.51.100.5']);
  assert.deepEqual([...r.direct], ['198.51.100.6']);
  assert.deepEqual([...r.outside], ['198.51.100.7']);
});

test('makerNote: an unknown maker is just its OUI, a randomised MAC gets a lock, a known vendor says nothing', () => {
  assert.equal(makerNote('A4:83:E7:12:34:56', ''), 'a4:83:e7');
  assert.equal(makerNote('a4-83-e7-12-34-56', ''), 'a4:83:e7');
  for (const first of ['02', '06', '0a', '0e', '1a', 'fe', 'd2']) assert.equal(makerNote(first + ':11:22:33:44:55', ''), '\u{1F512} ' + first + ':11:22', first);
  for (const first of ['00', '04', '08', 'a4', 'f0']) assert.equal(makerNote(first + ':11:22:33:44:55', ''), first + ':11:22', first);
  assert.equal(makerNote('a4:83:e7:12:34:56', 'Acme'), '');
  assert.equal(makerNote('', ''), ''); assert.equal(makerNote('junk', ''), ''); assert.equal(makerNote(undefined, undefined), '');
});

test('deviceNaming: an unknown maker is named by its OUI, a private MAC gets a lock, in the sub line', () => {
  const a = deviceNaming({ kind: 'local' }, [{ ip: '192.0.2.30', mac: 'a4:83:e7:00:00:01' }], label, isV6);
  assert.equal(a.label, '192.0.2.30'); assert.equal(a.sub, 'a4:83:e7');
  const p = deviceNaming({ kind: 'local', port: 'ether2' }, [{ ip: '192.0.2.31', hostname: 'phone', mac: '3e:00:00:00:00:01', names: [] }], label, isV6);
  assert.equal(p.sub, '192.0.2.31 \u00b7 \u{1F512} 3e:00:00 \u00b7 \u21c4 ether2');
  assert.equal(deviceNaming({ kind: 'local' }, [{ ip: '192.0.2.32', mac: 'a4:83:e7:00:00:01', vendor: 'Acme' }], label, isV6).sub, '192.0.2.32');
});

test('macChange: says what the MAC was before, by prefix, a lock for a randomised one', () => {
  const e = (oui, vendor = '', priv = false) => ({ oui, vendor, private: priv });
  assert.equal(macChange(undefined), ''); assert.equal(macChange([e('a4:83:e7')]), '');
  assert.equal(macChange([e('a4:83:e7', 'Acme'), e('02:11:22', '', true)]), 'changed \u00b7 was a4:83:e7 Acme');
  assert.equal(macChange([e('a4:83:e7'), e('02:11:22', '', true), e('f0:00:00')]), 'changed \u00b7 was \u{1F512} 02:11:22, then a4:83:e7');
});

test('makerHtml: the lock explains itself in a tooltip, escaped; nothing for a known vendor', () => {
  const esc = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  assert.match(makerHtml('02:11:22:33:44:55', '', esc), /^<span title="randomised address[^"]*">\u{1F512} 02:11:22<\/span>$/u);
  assert.equal(makerHtml('a4:83:e7:00:00:01', '', esc), 'a4:83:e7');
  assert.equal(makerHtml('a4:83:e7:00:00:01', 'Acme', esc), '');
});

test('ispRouterGraph: routers by IP in TTL order, unannounced hops kept, one Internet node per first network beyond the ISP', () => {
  const R = (ip, ttl, asn, as_name, extra = {}) => [{ ip, ttl, name: 'r' + ip.split('.')[3] + '.example.net', asn, as_name, city: 'Metro', cc: 'XX', ...extra }];
  const mk = (dest, path) => [dest, { hops: [[{ ip: '10.0.0.1', private: true }], ...path, [{ ip: dest, asn: 64999 }]] }];
  const u = R('192.0.2.1', 2, null, '', { owner: 'EXAMPLE-NET1' }), a = R('192.0.2.2', 5, 64500, 'EXAMPLE-ISP - Example ISP, XX'), b = R('192.0.2.3', 6, 64500, 'EXAMPLE-ISP - Example ISP, XX');
  const T = (ip, ttl) => R(ip, ttl, 64501, 'TRANSIT-A - Transit Alpha, US');
  const routes = new Map([
    mk('198.51.100.1', [u, a, b, T('192.0.2.50', 7), T('192.0.2.51', 8)]),
    mk('198.51.100.2', [u, a, b, T('192.0.2.52', 7)]),
    mk('198.51.100.3', [u, a, R('192.0.2.60', 7, 64502, 'CDN-B')]),
    mk('198.51.100.4', [T('192.0.2.80', 2)]),
    mk('198.51.100.5', [u, a]),
    ['198.51.100.9', { hops: [u, a] }]]);
  const hosts = new Map([...routes.keys()].filter((k) => k !== '198.51.100.9').map((ip) => [ip, { ll: [1, 1] }]));
  const g = ispRouterGraph(routes, hosts, 64500, (ip) => (ip.endsWith('.1') ? 10 : 1));
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  assert.ok(![...byId.keys()].some((k) => /^r:192\.0\.2\.(5|6|8)/.test(k)));   // other networks' routers are never drawn
  assert.equal(g.nodes.filter((n) => n.kind === 'handoff').length, 0);
  const un = byId.get('r:192.0.2.1');
  assert.equal(un.label, 'EXAMPLE-NET1'); assert.equal(un.unannounced, true); assert.deepEqual(un.ttls, [2]); assert.equal(un.dests.size, 4);
  assert.equal(byId.get('r:192.0.2.2').label, 'EXAMPLE-ISP'); assert.equal(byId.get('r:192.0.2.2').unannounced, false);
  assert.ok(!byId.has('r:198.51.100.9'));   // a host with no place is left out
  const has = (x, y) => g.links.find((l) => l.a === x && l.b === y);
  assert.ok(has('gw', 'r:192.0.2.1')); assert.ok(has('r:192.0.2.1', 'r:192.0.2.2')); assert.ok(has('r:192.0.2.2', 'r:192.0.2.3'));
  assert.deepEqual(g.nodes.filter((n) => n.kind === 'exit').map((n) => n.id).sort(), ['x:AS64501', 'x:AS64502', 'x:other']);   // one per network, not per exit router; plus the catch-all for the route that never left the ISP
  const xt = byId.get('x:AS64501');
  assert.equal(xt.label, 'Transit Alpha (AS64501)'); assert.equal(xt.sub, '3 destinations'); assert.equal(xt.pk, 12);
  assert.deepEqual(xt.ttls, [2, 7, 8]);   // where its hops were seen
  assert.deepEqual(xt.entries.map((e) => [e.ip, e.ttls]), [['192.0.2.80', [2]], ['192.0.2.50', [7]], ['192.0.2.52', [7]]]);   // where it was entered
  assert.ok(has('r:192.0.2.3', 'x:AS64501')); assert.ok(has('gw', 'x:AS64501')); assert.ok(has('r:192.0.2.2', 'x:AS64502'));
  assert.equal(has('r:192.0.2.3', 'x:AS64501').dests.size, 2);
  assert.ok(!g.links.some((l) => l.b === 'internet'));
});

test('ispRouterGraph: a long single-path run collapses until opened, but never across a change of network; same-IP routers merge', () => {
  const R = (ip, ttl, as_name, city) => [{ ip, ttl, asn: 64500, as_name, city, cc: 'XX' }];
  const hops = [R('192.0.2.1', 2, 'NET-A', 'A'), R('192.0.2.2', 3, 'NET-A', 'B'), R('192.0.2.3', 5, 'NET-A', 'C'), R('192.0.2.4', 6, 'NET-B', 'D'), R('192.0.2.5', 7, 'NET-B', 'E'), [{ ip: '192.0.2.99', ttl: 8, asn: 64501, as_name: 'OUT', city: 'F', cc: 'XX' }]];
  const routes = new Map([['198.51.100.1', { hops }], ['198.51.100.2', { hops }]]);
  const hosts = new Map([...routes.keys()].map((ip) => [ip, { ll: [1, 1] }]));
  const g = ispRouterGraph(routes, hosts, 64500);
  assert.deepEqual(g.nodes.map((n) => [n.kind, n.label]).filter((x) => x[0] !== 'exit').sort(), [['router', 'NET-B'], ['router', 'NET-B'], ['run', 'NET-A · 3 routers']]);   // NET-B's two routers stay: a run of 2
  const run = g.nodes.find((n) => n.kind === 'run');
  assert.deepEqual(run.ttls, [2, 3, 5]);   // the TTL gap at 4 is not invented
  assert.match(run.label, /NET-A/); assert.equal(run.sub, '192.0.2.1 – 192.0.2.3'); assert.equal(run.dests.size, 2); assert.deepEqual(run.ips, ['192.0.2.1', '192.0.2.2', '192.0.2.3']);
  assert.ok(g.links.find((l) => l.a === 'gw' && l.b === run.id));
  assert.ok(g.links.find((l) => l.a === run.id && l.b === 'r:192.0.2.4'));
  const o = ispRouterGraph(routes, hosts, 64500, () => 0, new Set(['r:192.0.2.1']));
  assert.equal(o.nodes.filter((n) => n.kind === 'router').length, 5);
  assert.ok(o.links.find((l) => l.a === 'r:192.0.2.3' && l.b === 'r:192.0.2.4'));
});

test('ispRouterGraph: the whole saved chain (unannounced ISP ranges, no-replies skipped) leads WAN -> Bell hops in order -> the first network beyond', () => {
  const chain = [
    { ttl: 1, ip: '10.0.0.1', private: true },
    { ttl: 2, ip: '192.0.2.37', owner: 'EXAMPLE-ICN21', city: 'Toronto' },   // unannounced: no ASN
    { ttl: 5, ip: '192.0.2.59', owner: 'EXAMPLENET-5', city: 'Toronto' },   // 3-4 never replied
    { ttl: 6, ip: '192.0.2.80', owner: 'EXAMPLE-ICN21', city: 'Toronto' },
    { ttl: 7, ip: '192.0.2.97', owner: 'EXAMPLENET-5', city: 'Toronto' },
    { ttl: 8, ip: '198.51.100.130', asn: 6939, as_name: 'HURRICANE - Hurricane Electric LLC, US', city: 'Toronto' },
    { ttl: 9, ip: '198.51.100.86', asn: 6939, as_name: 'HURRICANE - Hurricane Electric LLC, US', city: 'Toronto' }];
  // `hops` holds only what the map could place (here just Hurricane Electric): the graph must use `chain`
  const route = { chain, hops: [[chain[5]], [chain[6]]] };
  const routes = new Map([['203.0.113.50', route], ['203.0.113.51', route]]);
  const hosts = new Map([...routes.keys()].map((ip) => [ip, { ll: [1, 1] }]));
  const g = addWan(ispRouterGraph(routes, hosts, 577, () => 0, new Set(['r:192.0.2.37']), 3, ['BACOM - Bell Canada, CA']), '203.0.113.7');
  const order = ['gw', 'wan', 'r:192.0.2.37', 'r:192.0.2.59', 'r:192.0.2.80', 'r:192.0.2.97', 'x:AS6939'];
  for (let i = 1; i < order.length; i++) assert.ok(g.links.find((l) => l.a === order[i - 1] && l.b === order[i]), order[i - 1] + ' -> ' + order[i]);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  assert.deepEqual(['r:192.0.2.37', 'r:192.0.2.59'].map((k) => [byId.get(k).label, byId.get(k).ip, byId.get(k).unannounced]), [['EXAMPLE-ICN21', '192.0.2.37', true], ['EXAMPLENET-5', '192.0.2.59', true]]);
  assert.equal(byId.get('x:AS6939').label, 'Hurricane Electric LLC (AS6939)');   // its own routers are not drawn
  assert.ok(![...byId.keys()].some((k) => k.includes('198.51.100')));
  // a hop of the ISP's name family that is announced under another ASN still belongs to the chain
  const other = { chain: [{ ttl: 2, ip: '192.0.2.200', asn: 64999, as_name: 'EXAMPLENET-X - Bell Canada, CA' }, chain[5]] };
  const g2 = ispRouterGraph(new Map([['203.0.113.52', other]]), new Map([['203.0.113.52', { ll: [1, 1] }]]), 577, () => 0, new Set(), 3, ['BACOM - Bell Canada, CA']);
  assert.ok(g2.nodes.some((n) => n.id === 'r:192.0.2.200'));
  // collapsed (3+ same-network hops): the two alternating Bell names break the run, so all four stay
  const g3 = ispRouterGraph(routes, hosts, 577, () => 0, new Set(), 3, ['BACOM - Bell Canada, CA']);
  assert.equal(g3.nodes.filter((n) => n.kind === 'router').length, 4);
});

test('ispPaths: each destination\'s nodes in path order, the exit last; routes that never leave the ISP or have no hop go to Other', () => {
  const R = (ip, ttl, asn, as_name) => [{ ip, ttl, asn, as_name, city: 'Metro', cc: 'XX' }];
  const mk = (dest, path) => [dest, { hops: [...path, [{ ip: dest, asn: 64999 }]] }];
  const a = R('192.0.2.1', 2, 64500, 'ISP-A'), b = R('192.0.2.2', 3, 64500, 'ISP-B'), t = R('192.0.2.50', 4, 64501, 'TRANSIT - Transit, US');
  const routes = new Map([mk('198.51.100.1', [a, b, t]), mk('198.51.100.2', [a]), mk('198.51.100.3', [t]), mk('198.51.100.4', [])]);
  const hosts = new Map([...routes.keys()].map((ip) => [ip, { ll: [1, 1] }]));
  const m = ispPaths(ispRouterGraph(routes, hosts, 64500));
  assert.deepEqual(m.get('198.51.100.1'), ['r:192.0.2.1', 'r:192.0.2.2', 'x:AS64501']);
  assert.deepEqual(m.get('198.51.100.2'), ['r:192.0.2.1', 'x:other']);   // never left the ISP's routers: the catch-all, off the last router it passed
  assert.deepEqual(m.get('198.51.100.3'), ['x:AS64501']);   // straight from the gateway
  assert.deepEqual(m.get('198.51.100.4'), ['x:other']);   // no usable hop: the catch-all too
});

test('addWan: the gateway links only to a WAN node, which links to everything that hung off the gateway; paths start at WAN', () => {
  const R = (ip, ttl, asn, as_name) => [{ ip, ttl, asn, as_name, city: 'Metro', cc: 'XX' }];
  const mk = (dest, path) => [dest, { hops: [...path, [{ ip: dest, asn: 64999 }]] }];
  const a = R('192.0.2.1', 2, 64500, 'ISP-A'), t = R('192.0.2.50', 4, 64501, 'TRANSIT - Transit, US');
  const routes = new Map([mk('198.51.100.1', [a, t]), mk('198.51.100.2', [t])]);
  const hosts = new Map([...routes.keys()].map((ip) => [ip, { ll: [1, 1] }]));
  const g0 = ispRouterGraph(routes, hosts, 64500), g = addWan(g0, '203.0.113.7');
  assert.deepEqual(g.links.filter((l) => l.a === 'gw').map((l) => l.b), ['wan']);
  assert.deepEqual(g.links.filter((l) => l.a === 'wan').map((l) => l.b).sort(), ['r:192.0.2.1', 'x:AS64501']);
  assert.equal(g.links.find((l) => l.a === 'gw').dests.size, 2);
  const wan = g.nodes[0];
  assert.deepEqual([wan.id, wan.kind, wan.label, wan.ip, wan.dests.size], ['wan', 'wan', 'WAN · 203.0.113.7', '203.0.113.7', 2]);
  assert.equal(addWan(g0).nodes[0].label, 'WAN');   // unknown address: just WAN
  assert.deepEqual(ispPaths(g).get('198.51.100.1'), ['wan', 'r:192.0.2.1', 'x:AS64501']);
  assert.deepEqual(ispPaths(g).get('198.51.100.2'), ['wan', 'x:AS64501']);
  assert.ok(!ispPaths(g).get('198.51.100.1').includes('x:other'));   // both routes reached a named network
  const inside = new Map([...routes, mk('198.51.100.3', [a]), mk('198.51.100.4', [])]);
  const hs = new Map([...inside.keys()].map((ip) => [ip, { ll: [1, 1] }]));
  const gi = addWan(ispRouterGraph(inside, hs, 64500)), pi = ispPaths(gi);
  const other = gi.nodes.find((n) => n.id === 'x:other');
  assert.deepEqual([other.kind, other.label, other.other, [...other.dests].sort()], ['exit', 'Other', true, ['198.51.100.3', '198.51.100.4']]);   // never left the ISP's routers, or no usable hop
  assert.deepEqual(pi.get('198.51.100.3'), ['wan', 'r:192.0.2.1', 'x:other']);   // off the last ISP router it passed
  assert.deepEqual(pi.get('198.51.100.4'), ['wan', 'x:other']);
  assert.deepEqual(gi.links.filter((l) => l.b === 'x:other').map((l) => l.a).sort(), ['r:192.0.2.1', 'wan']);   // and off WAN when no ISP router was seen
  const empty = { nodes: [], links: [], maxDepth: 0 };
  assert.equal(addWan(empty), empty);
});

test('linkPull: busier links pull closer and harder, in clamped steps', () => {
  assert.deepEqual(linkPull(0), { bucket: 0, scale: 1.3, strength: 1 });
  assert.deepEqual(linkPull(1e9), { bucket: 4, scale: 1.3 - 0.6, strength: 1.5 });
  assert.deepEqual(linkPull(-5), linkPull(0)); assert.deepEqual(linkPull(NaN), linkPull(0)); assert.deepEqual(linkPull(undefined), linkPull(0));
  let prev = linkPull(0);
  for (const a of [0.1, 0.5, 1, 2, 4, 8, 30]) {
    const p = linkPull(a);
    assert.ok(p.bucket >= prev.bucket && p.scale <= prev.scale && p.strength >= prev.strength);
    assert.ok(p.scale >= 0.7 - 1e-9 && p.scale <= 1.3 && p.strength <= 1.5);
    prev = p;
  }
  assert.deepEqual(linkPull(3), linkPull(3));
  assert.equal(linkPull(0.05).bucket, linkPull(0).bucket);   // a trickle does not move the layout
});

test('ispLinkAlpha: traffic brightens a link, but the router-WAN backbone is fixed', () => {
  assert.equal(ispLinkAlpha(0), 0.25); assert.equal(ispLinkAlpha(4), 0.45); assert.equal(ispLinkAlpha(1e6), 0.75); assert.equal(ispLinkAlpha(NaN), 0.25);
  assert.equal(ispLinkAlpha(0, true), 1); assert.equal(ispLinkAlpha(1e6, true), 1);
});

test('ispTree: WAN at the root, hops in order outward, clouds as leaves, no overlaps, a stable order', () => {
  const R = (ip, ttl, asn, as_name) => [{ ip, ttl, asn, as_name, city: 'Metro', cc: 'XX' }];
  const mk = (dest, path) => [dest, { hops: [...path, [{ ip: dest, asn: 64999 }]] }];
  const a = R('192.0.2.1', 2, 64500, 'ISP-A'), b = R('192.0.2.2', 3, 64500, 'ISP-B'), c = R('192.0.2.3', 4, 64500, 'ISP-C');
  const T = (n, asn) => R('192.0.2.' + n, 5, asn, 'NET' + asn + ' - Net ' + asn);
  const routes = new Map([mk('198.51.100.1', [a, b, T(50, 64501)]), mk('198.51.100.2', [a, b, T(50, 64501)]), mk('198.51.100.3', [a, b, c, T(60, 64502)]),
    mk('198.51.100.4', [a, T(70, 64503)]), mk('198.51.100.5', [T(80, 64504)]), mk('198.51.100.6', [a, b, c])]);
  const hosts = new Map([...routes.keys()].map((ip) => [ip, { ll: [1, 1] }]));
  const g = addWan(ispRouterGraph(routes, hosts, 64500, () => 0, new Set(['r:192.0.2.1']), 99));
  const t = ispTree(g);
  assert.deepEqual([t.get('wan').level, t.get('wan').off, t.get('wan').parent], [0, 0, null]);
  assert.deepEqual(['r:192.0.2.1', 'r:192.0.2.2', 'r:192.0.2.3'].map((k) => t.get(k).level), [1, 2, 3]);   // TTL order outward
  assert.equal(t.get('x:AS64501').parent, 'r:192.0.2.2'); assert.equal(t.get('x:AS64501').level, 3);   // a cloud is a leaf under its last hop
  assert.equal(t.get('x:other').parent, 'r:192.0.2.3');   // off the last ISP router its routes passed
  for (const n of g.nodes) assert.ok(t.has(n.id), n.id);   // everything is reached
  const byLevel = new Map();
  for (const [id, v] of t) { if (!byLevel.has(v.level)) byLevel.set(v.level, []); byLevel.get(v.level).push(v.off); }
  for (const offs of byLevel.values()) { offs.sort((x, y) => x - y); for (let i = 1; i < offs.length; i++) assert.ok(offs[i] - offs[i - 1] >= 1 - 1e-9, 'overlap'); }
  const shuffled = { ...g, links: [...g.links].reverse(), nodes: [...g.nodes].reverse() };
  assert.deepEqual([...ispTree(shuffled)].sort(), [...t].sort());   // input order does not matter
  assert.equal(ispTree({ nodes: [], links: [] }).size, 0);
});

test('wanSpot: a fixed distance from the gateway towards the anchor', () => {
  assert.deepEqual(wanSpot({ x: 0, y: 0 }, { x: 0, y: -300 }, 100), [0, -100]);
  const [x, y] = wanSpot({ x: 10, y: 10 }, { x: 13, y: 14 }, 50);
  assert.ok(Math.abs(x - 40) < 1e-9 && Math.abs(y - 50) < 1e-9);
  assert.deepEqual(wanSpot({ x: 5, y: 5 }, { x: 5, y: 5 }), [5, 5]);
});

test('ispRouterGraph: registry netnames of Amazon (AMAZO-4, AMAZON-02, AMAZO-ZIAD) all fold into the one Amazon cloud', () => {
  const bell = (ttl, ip) => ({ ttl, ip, owner: 'EXAMPLE-ICN21' });
  const via = (name) => ({ chain: [bell(2, '192.0.2.1'), { ttl: 3, ip: '198.51.100.7', owner: name }] });
  const names = ['AMAZO-4', 'amazon-02', 'AMAZO-ZIAD', 'AMAZON-AES'];
  const routes = new Map(names.map((n, i) => ['203.0.113.' + (90 + i), via(n)]));
  const hosts = new Map([...routes.keys()].map((ip) => [ip, { ll: [1, 1] }]));
  const g = ispRouterGraph(routes, hosts, 577, () => 0, new Set(), 99, ['BACOM - Bell Canada, CA'], true);
  const exits = g.nodes.filter((n) => n.kind === 'exit');
  assert.deepEqual(exits.map((n) => [n.id, n.label, n.dests.size]), [['x:AS16509', 'Amazon (AS16509)', 4]]);
  // a destination known by its network name alone is Amazon's too, and an unrelated network is its own cloud
  const dead = { chain: [bell(2, '192.0.2.1')] };
  const g2 = ispRouterGraph(new Map([['203.0.113.95', dead], ['203.0.113.96', dead]]), new Map([['203.0.113.95', { ll: [1, 1], asn: { asn: 1, name: 'AMAZO-4 - Example' } }], ['203.0.113.96', { ll: [1, 1], asn: { asn: 2, name: 'AMAZINGNET' } }]]), 577, () => 0, new Set(), 99, [], true);
  assert.deepEqual([...g2.nodes.find((n) => n.id === 'x:AS16509').dests], ['203.0.113.95']);
  assert.deepEqual([...g2.nodes.find((n) => n.id === 'x:AS2').dests], ['203.0.113.96']);   // any known network names the leaf; only the unknown go to Other
  assert.ok(!g2.nodes.some((n) => n.id === 'x:other'));
});

test('ispRouterGraph: a tail of silent hops after the last ISP router makes no nodes and does not break the trunk or the leaf', () => {
  const bell = (ttl, ip) => ({ ttl, ip, owner: 'EXAMPLE-ICN21' });
  const stars = Array.from({ length: 8 }, (_, i) => ({ ttl: 4 + i }));   // no address: nothing answered
  const a = { chain: [bell(2, '192.0.2.1'), bell(3, '192.0.2.2'), ...stars] };
  const b = { chain: [bell(2, '192.0.2.1'), bell(3, '192.0.2.2'), ...stars, { ttl: 12, ip: '198.51.100.9', asn: 6939, as_name: 'HURRICANE - Hurricane Electric LLC, US' }] };
  const routes = new Map([['203.0.113.1', a], ['203.0.113.2', b]]);
  const hosts = new Map([['203.0.113.1', { ll: [1, 1], hostname: 'ec2-203-0-113-1.compute-1.amazonaws.com' }], ['203.0.113.2', { ll: [1, 1] }]]);
  const g = ispRouterGraph(routes, hosts, 577, () => 0, new Set(), 99, ['BACOM - Bell Canada, CA'], true);
  assert.deepEqual(g.nodes.filter((n) => n.kind === 'router').map((n) => n.id).sort(), ['r:L1', 'r:L2']);   // the silent hops are not nodes
  assert.ok(g.links.find((l) => l.a === 'r:L2' && l.b === 'x:AS6939'));   // the leaf still hangs off the last answering hop
  assert.ok(g.links.find((l) => l.a === 'r:L2' && l.b === 'x:AS16509'));   // as does the destination known only by its own network
});

test('ispRouterGraph (layers): steps of 2..cap routers expand into one node per router, every step is one node until the user expands it, with a "more" node past the cap', () => {
  const b = (ttl, ip) => ({ ttl, ip, owner: 'EXAMPLE-ICN21' });
  const he = { ttl: 9, ip: '198.51.100.1', asn: 6939, as_name: 'HURRICANE - Hurricane Electric LLC, US' };
  const mk = (i, mid, last) => [`203.0.113.${i}`, { chain: [b(2, '192.0.2.1'), b(3, mid), b(4, last), he] }];
  const routes = new Map([mk(1, '192.0.2.10', '192.0.2.20'), mk(2, '192.0.2.11', '192.0.2.21'), mk(3, '192.0.2.10', '192.0.2.22'), mk(4, '192.0.2.10', '192.0.2.23'), mk(5, '192.0.2.11', '192.0.2.24')]);
  const hosts = new Map([...routes.keys()].map((ip) => [ip, { ll: [1, 1] }]));
  let g = ispRouterGraph(routes, hosts, 577, () => 0, new Set(), 99, ['BACOM - Bell Canada, CA'], { layers: true, cap: 3 });
  const ids = g.nodes.filter((n) => n.kind !== 'exit').map((n) => n.id).sort();
  // nothing expands by itself: the single trunk, one node per step
  assert.deepEqual(ids, ['r:L1', 'r:L2', 'r:L3']);
  assert.deepEqual(g.nodes.filter((n) => n.layer === 2).map((n) => n.n), [2]);
  const e2 = ispRouterGraph(routes, hosts, 577, () => 0, new Set(), 99, ['BACOM - Bell Canada, CA'], { layers: true, cap: 3, expand: new Set([2]) });
  assert.deepEqual(e2.nodes.filter((n) => n.kind !== 'exit').map((n) => n.id).sort(), ['r:192.0.2.10', 'r:192.0.2.11', 'r:L1', 'r:L3']);
  g = e2;
  const has = (a, b) => g.links.some((l) => l.a === a && l.b === b);
  assert.ok(has('r:L1', 'r:192.0.2.10') && has('r:L1', 'r:192.0.2.11') && has('r:192.0.2.10', 'r:L3') && has('r:192.0.2.11', 'r:L3'));   // observed paths only
  const r10 = g.nodes.find((n) => n.id === 'r:192.0.2.10');
  assert.deepEqual([r10.layer, r10.label, r10.sub, r10.dests.size], [2, '192.0.2.10', '', 3]);
  assert.equal(g.nodes.find((n) => n.id === 'r:L3').n, 5);
  assert.equal(g.links.filter((l) => l.b === 'x:AS6939').length, 1);
  // toggle step 3 open: the busiest 3 routers show, the other 2 are one "more" node that lists them
  const t = ispRouterGraph(routes, hosts, 577, () => 0, new Set(), 99, ['BACOM - Bell Canada, CA'], { layers: true, cap: 3, expand: new Set([2, 3]) });
  const l3 = t.nodes.filter((n) => n.layer === 3);
  assert.equal(l3.filter((n) => n.kind === 'router').length, 3);
  const more = l3.find((n) => n.kind === 'more');
  assert.deepEqual([more.label, more.ips.length, more.dests.size], ['+2 more', 2, 2]);
  assert.ok(t.nodes.some((n) => n.layer === 2 && n.layered));   // step 2 was expanded too
});

test('ispLayers: rows stacked upward by step on the trunk column, clouds on the top row, stable under insertion', () => {
  const nd = (id, layer, kind = 'router') => ({ id, kind, layer, dests: new Set(['d']), ttls: [] });
  const L = (a, b) => ({ a, b, dests: new Set(['d']) });
  const mk = (extra = []) => ({ nodes: [nd('wan', 0, 'wan'), nd('r:a', 1), nd('r:b', 2), nd('r:c', 2), nd('r:d', 3), nd('m:L3', 3, 'more'), nd('x:A', 4, 'exit'), nd('x:B', 4, 'exit'), ...extra],
    links: [L('wan', 'r:a'), L('r:a', 'r:b'), L('r:a', 'r:c'), L('r:b', 'r:d'), L('r:c', 'm:L3'), L('r:d', 'x:A'), L('m:L3', 'x:B')] });
  const sp = ispLayers(mk(), { x: 400, y: 600 }, 400, { w: 800, top: 40, margin: 40, minGap: 34 });
  assert.deepEqual([sp.get('wan').x, sp.get('wan').y], [400, 600]);
  assert.equal(sp.get('r:a').x, 400);   // a one-router row sits on the trunk
  assert.ok(sp.get('r:a').y < 600 && sp.get('r:b').y < sp.get('r:a').y && sp.get('r:d').y < sp.get('r:b').y && sp.get('r:b').y === sp.get('r:c').y);
  assert.ok(sp.get('r:b').x === 400 && sp.get('r:c').x > 400 && sp.get('r:c').x - 400 <= 96);   // two equal routers: one on the centre line, the other a slot beside it
  assert.ok(sp.get('r:d').x < sp.get('m:L3').x);   // the "more" node is last
  assert.ok(sp.get('x:A').y < sp.get('r:d').y && sp.get('x:A').y === sp.get('x:B').y);   // clouds on the top row
  assert.ok(sp.get('x:A').x !== sp.get('x:B').x);
  // a wide row still fits the box
  const wide = { nodes: [nd('wan', 0, 'wan'), ...Array.from({ length: 9 }, (_, i) => nd('r:' + i, 1))], links: Array.from({ length: 9 }, (_, i) => L('wan', 'r:' + i)) };
  const sw = ispLayers(wide, { x: 300, y: 300 }, 300, { w: 600, top: 40, margin: 30 });
  const xs = [...sw.values()].map((p) => p.x);
  assert.ok(Math.min(...xs) >= 30 - 1e-9 && Math.max(...xs) <= 570 + 1e-9);
  // inserting a router in one row leaves other rows and the trunk where they were
  const sp2 = ispLayers({ nodes: [...mk().nodes, nd('r:bb', 2)], links: [...mk().links, L('r:a', 'r:bb')] }, { x: 400, y: 600 }, 400, { w: 800, top: 40, margin: 40, minGap: 34 });
  assert.equal(sp2.get('r:a').x, sp.get('r:a').x);
  assert.equal(sp2.get('r:d').y, sp.get('r:d').y);
  assert.deepEqual([...ispLayers(mk(), { x: 400, y: 600 }, 400, { w: 800, top: 40, margin: 40, minGap: 34 })], [...sp]);   // same graph, same spots
});

test('ispRouterGraph / ispRoutes: a trace whose answering hops all end inside the ISP is routed through those hops and classed by the destination\'s own network', () => {
  const bell = (ttl, ip, owner) => ({ ttl, ip, owner });
  // the real shape: a private hop, Bell hops with silent gaps, then nothing answers for the rest of the route
  const chain = [{ ttl: 1, ip: '10.0.0.1', private: true }, bell(2, '192.0.2.1', 'EXAMPLE-ICN21'), bell(5, '192.0.2.2', 'EXAMPLENET-5'), bell(6, '192.0.2.3', 'EXAMPLE-ICN21'), bell(7, '192.0.2.4', 'EXAMPLENET-5'), bell(8, '192.0.2.5', 'EXAMPLENET-5')];
  const routes = new Map([['203.0.113.10', { chain }], ['203.0.113.11', { chain }]]);
  const hosts = new Map([['203.0.113.10', { ll: [1, 1], asn: { asn: 54113, name: 'FASTLY - Fastly, Inc., US' }, hostname: 'cdn.example.test' }], ['203.0.113.11', { ll: [1, 1] }]]);   // the second host's network is unknown
  const g = addWan(ispRouterGraph(routes, hosts, 577, () => 0, new Set(), 99, ['BACOM - Bell Canada, CA'], true));
  const fastly = g.nodes.find((n) => n.id === 'x:AS54113'), other = g.nodes.find((n) => n.id === 'x:other');
  assert.deepEqual([fastly.label, [...fastly.dests]], ['Fastly (AS54113)', ['203.0.113.10']]);   // a named cloud, not Other
  assert.deepEqual([...other.dests], ['203.0.113.11']);   // only the unknown stays in Other
  assert.deepEqual(g.links.filter((l) => l.b === 'x:AS54113' || l.b === 'x:other').map((l) => l.a), ['r:L5', 'r:L5']);   // both leave from the last Bell router
  assert.deepEqual(ispPaths(g).get('203.0.113.10'), ['wan', 'r:L1', 'r:L2', 'r:L3', 'r:L4', 'r:L5', 'x:AS54113']);   // through the routers it traversed, in TTL order
  // the "where traffic leaves your ISP" classification agrees: the destination counts as handed off to its own network
  const hops = (ip, asn, as_name) => ({ ip, asn, as_name, city: 'Metro', cc: 'XX', ttl: 2, ll: [1, 1] });
  const rr = new Map([['203.0.113.10', { hops: [[hops('192.0.2.1', 577, 'BACOM - Bell Canada, CA')]] }], ['203.0.113.11', { hops: [[hops('192.0.2.1', 577, 'BACOM - Bell Canada, CA')]] }]]);
  const r = ispRoutes(rr, hosts, 577);
  assert.deepEqual([[...r.inside], r.handoffs.size], [['203.0.113.11'], 1]);   // only the unknown is "never leaves"
  assert.deepEqual([...r.handoffs.values()][0].nets.map((n) => [n.asn, [...n.dests]]), [[54113, ['203.0.113.10']]]);
});

test('ispLayers: balanced and symmetric: heavy nodes in the middle, rows centred over WAN, a lopsided graph does not drift, a deep one stays inside the box', () => {
  const nd = (id, layer, kind, pk, ttl = 5) => ({ id, kind, layer, pk, dests: new Set(['d']), ttls: [ttl] });
  const L = (a, b) => ({ a, b, dests: new Set(['d']) });
  // lopsided: one huge layer of 12 routers, several tiny clouds, one heavy cloud
  const routers = Array.from({ length: 12 }, (_, i) => nd('r:' + String(i).padStart(2, '0'), 1, 'router', i === 7 ? 5000 : 10));
  const clouds = [nd('x:big', 2, 'exit', 9000), nd('x:t1', 2, 'exit', 1), nd('x:t2', 2, 'exit', 1), nd('x:t3', 2, 'exit', 1), nd('x:t4', 2, 'exit', 1)];
  const g = { nodes: [nd('wan', 0, 'wan', 0), ...routers, ...clouds], links: [...routers.map((r) => L('wan', r.id)), ...clouds.map((c) => L('r:07', c.id))] };
  const sp = ispLayers(g, { x: 400, y: 600 }, 400, { w: 800, top: 40, margin: 40, minGap: 34 });
  assert.equal(sp.get('r:07').x, 400);   // the heaviest router is on the centre line
  assert.equal(sp.get('x:big').x, 400);   // so is the heaviest cloud
  const xs = (ids) => ids.map((id) => sp.get(id).x);
  const centre = (ids) => (Math.min(...xs(ids)) + Math.max(...xs(ids))) / 2;
  assert.ok(Math.abs(centre(routers.map((r) => r.id)) - 400) <= 96);   // the row is centred, within one slot
  assert.ok(Math.abs(centre(clouds.map((c) => c.id)) - 400) <= 40);   // so is the top row: nothing drifts to one side
  const dist = (id) => Math.abs(sp.get(id).x - 400);
  assert.ok(dist('x:big') < Math.min(...['x:t1', 'x:t2', 'x:t3', 'x:t4'].map(dist)));   // light clouds toward the edges
  for (const ids of [routers.map((r) => r.id), clouds.map((c) => c.id)]) { const s = xs(ids).sort((a, b) => a - b); for (let i = 1; i < s.length; i++) assert.ok(s[i] - s[i - 1] >= 34 - 1e-9); }   // never overlapping
  // stability: a small change in weight (same power of two) or a new light node does not move the heavy ones
  const g2 = { nodes: [...g.nodes.map((n) => (n.id === 'x:t1' ? { ...n, pk: 1 } : n)), nd('x:t5', 2, 'exit', 1)], links: [...g.links, L('r:07', 'x:t5')] };
  const sp2 = ispLayers(g2, { x: 400, y: 600 }, 400, { w: 800, top: 40, margin: 40, minGap: 34 });
  assert.equal(sp2.get('x:big').x, 400);
  assert.equal(sp2.get('r:07').x, 400);
  // deep: 15 layers, one router each, then a cloud: rows stack up to the top margin and never above it (the caller zooms beyond that)
  const deep = [nd('wan', 0, 'wan', 0), ...Array.from({ length: 15 }, (_, i) => nd('r:' + i, i + 1, 'router', 10)), nd('x:A', 16, 'exit', 10)];
  const dl = [...Array.from({ length: 15 }, (_, i) => L(i ? 'r:' + (i - 1) : 'wan', 'r:' + i)), L('r:14', 'x:A')];
  const sd = ispLayers({ nodes: deep, links: dl }, { x: 400, y: 800 }, 400, { w: 800, top: 40, margin: 40 });
  const ys = deep.slice(1).map((n) => sd.get(n.id).y);
  for (let i = 1; i < ys.length; i++) assert.ok(ys[i] < ys[i - 1]);   // strictly upward
  assert.ok(Math.min(...ys) >= 40 - 1e-9 || ys[0] - ys[1] >= 40 - 1e-9);   // fits above the margin, or is at the minimum readable spacing
  assert.ok([...sd.values()].every((p) => p.x === 400));   // a trunk stays on one column
});

test('fitScale: 1 when the way out fits, shrinking to fit a wide or tall one, never below the minimum, centred on what it covers', () => {
  const spots = new Map([['a', { x: 350, y: 300 }], ['b', { x: 450, y: 300 }]]);
  const fit = fitScale(spots, [400, 400], 600, 800, 600);
  assert.equal(fit.k, 1);
  assert.equal(fit.cx, (350 - 30 + 450 + 150) / 2);   // names stick out more to the right
  const wide = new Map([['a', { x: -400, y: 300 }], ['b', { x: 1200, y: 300 }]]);
  const w = fitScale(wide, [400, 400], 600, 800, 600);
  assert.ok(w.k < 0.5 && w.k >= 0.4);   // scaled to fit the width, but not below the minimum
  assert.equal(fitScale(wide, [400, 400], 600, 100, 600).k, 0.4);
  const tall = new Map([['a', { x: 400, y: -900 }]]);
  assert.ok(fitScale(tall, [400, 400], 600, 800, 600).k < 0.5);
  assert.equal(fitScale(wide, [400, 400], 600, 100, 600, 0.25).k, 0.25);
});

test('orgOf: provider fact first, then Amazon aliases, well-known ASNs and names, else a normalised name; lone unknown networks are not "known"', () => {
  assert.deepEqual(orgOf(1, 'X', 'Amazon Web Services'), { key: 'amazon', label: 'Amazon', known: true });
  assert.deepEqual(orgOf(3356, 'LEVEL3 - Level 3 Parent, LLC, US'), { key: 'lumen', label: 'Lumen (Level 3)', known: true });
  assert.equal(orgOf(3549, 'LVLT-3549 - Level 3 Parent, LLC, US').key, 'lumen');
  assert.equal(orgOf(1, 'Level 3 Communications').key, 'lumen');   // by name when the ASN is not listed
  assert.equal(orgOf(16625, '').key, 'akamai');
  assert.equal(orgOf(99999, 'AKAMAI-ASN2 - Akamai Technologies, Inc., US').key, 'akamai');
  assert.equal(orgOf(396982, 'GOOGLE-CLOUD-PLATFORM - Google LLC, US').key, 'google');
  assert.equal(orgOf(32934, 'FACEBOOK - Facebook, Inc., US').key, 'meta');
  assert.equal(orgOf(1, 'AMAZO-4 - whatever').key, 'amazon');
  const a = orgOf(64501, 'FOO-NET - Foo Networks, Inc., US'), b = orgOf(64502, 'FOO-NET-2 - Foo Networks LLC');
  assert.deepEqual([a.key, a.known, a.label], ['foo networks', false, 'Foo Networks']);
  assert.equal(a.key, b.key);   // legal suffixes and numbers do not keep two registrations apart
  assert.notEqual(orgOf(64503, 'APPLIED - Applied Widgets Ltd').key, 'apple');   // whole words only
  assert.equal(orgOf(64504, '').key, '64504');
});

test('ispRouterGraph (group) + ispLayers: one cloud node per network, tagged with its organisation, and an organisation\'s networks sit side by side', () => {
  const bell = (ttl, ip, o = 'EXAMPLE-ICN21') => ({ ttl, ip, owner: o });
  const via = (asn, name, ip, mid) => ({ chain: [bell(2, '192.0.2.1'), bell(3, mid, 'EXAMPLENET-5'), { ttl: 4, ip, asn, as_name: name }] });
  const nets = [[20940, 'AKAMAI-ASN1 - Akamai International B.V., NL'], [15169, 'GOOGLE - Google LLC, US'], [16625, 'AKAMAI-AS - Akamai Technologies, Inc., US'], [396982, 'GOOGLE-CLOUD-PLATFORM - Google LLC, US'],
    [64501, 'FOO-NET - Foo Networks, Inc., US'], [64502, 'FOO-NET-2 - Foo Networks LLC, US'], [6939, 'HURRICANE - Hurricane Electric LLC, US'], [8075, 'MICROSOFT-CORP - Microsoft Corporation, US']];
  const routes = new Map(), hosts = new Map();
  nets.forEach(([asn, name], i) => { const ip = '203.0.113.' + (10 + i); routes.set(ip, via(asn, name, '198.51.100.' + (10 + i), '192.0.2.' + (20 + (i % 3)))); hosts.set(ip, { ll: [1, 1] }); });
  routes.set('203.0.113.30', via(20940, nets[0][1], '198.51.100.40', '192.0.2.20')); hosts.set('203.0.113.30', { ll: [1, 1] });
  const g = ispRouterGraph(routes, hosts, 577, () => 0, new Set(), 99, ['BACOM - Bell Canada, CA'], { layers: true, cap: 8 });
  const ex = g.nodes.filter((n) => n.kind === 'exit');
  assert.equal(ex.length, nets.length);   // still one node per network, each with its own edge
  for (const n of ex) assert.equal(g.links.filter((l) => l.b === n.id).length, 1, n.id);
  assert.deepEqual(ex.find((n) => n.id === 'x:AS20940').dests.size, 2);
  assert.deepEqual(['x:AS20940', 'x:AS16625', 'x:AS15169', 'x:AS396982', 'x:AS64501', 'x:AS6939'].map((id) => ex.find((n) => n.id === id).org.key), ['akamai', 'akamai', 'google', 'google', 'foo networks', 'hurricane electric']);
  assert.deepEqual(orgClusters(g.nodes).map((c) => c.text).sort(), ['Akamai \u00b7 2 networks', 'Foo Networks \u00b7 2 networks', 'Google \u00b7 2 networks']);
  const wan = addWan(g);
  const sp = ispLayers(wan, { x: 500, y: 700 }, 500, { w: 1000, top: 40, margin: 40, minGap: 34 });
  const order = ex.map((n) => n.id).sort((a, b) => sp.get(a).x - sp.get(b).x), key = (id) => ex.find((n) => n.id === id).org.key;
  for (const k of ['akamai', 'google', 'foo networks']) {   // consecutive slots: no other organisation's node between two of a cluster
    const at = order.map((id, i) => (key(id) === k ? i : -1)).filter((i) => i >= 0);
    assert.equal(at[at.length - 1] - at[0], at.length - 1, k);
  }
  assert.equal(new Set(ex.map((n) => sp.get(n.id).y)).size, 1);   // one row
  // the heaviest cluster is in the middle, and adding a network of another organisation does not split any cluster
  const extra = { id: 'x:AS64999', kind: 'exit', pk: 0, dests: new Set(['z']), ttls: [4], org: { key: 'other org', label: 'Other Org', known: false } };
  const g2 = { ...wan, nodes: [...wan.nodes, extra], links: [...wan.links, { a: 'r:L2', b: 'x:AS64999', dests: new Set(['z']) }] };
  const sp2 = ispLayers(g2, { x: 500, y: 700 }, 500, { w: 1000, top: 40, margin: 40, minGap: 34 });
  const order2 = [...ex, extra].map((n) => n.id).sort((a, b) => sp2.get(a).x - sp2.get(b).x);
  for (const k of ['akamai', 'google', 'foo networks']) { const at = order2.map((id, i) => (id !== 'x:AS64999' && key(id) === k ? i : -1)).filter((i) => i >= 0); assert.equal(at[at.length - 1] - at[0], at.length - 1, k); }
  // inside a cluster the order follows the routers they hang from (no crossings), not traffic
  const ak = ['x:AS20940', 'x:AS16625'].sort((a, b) => sp.get(a).x - sp.get(b).x), parent = (id) => g.links.find((l) => l.b === id).a;
  assert.ok(sp.get(parent(ak[0])).x <= sp.get(parent(ak[1])).x);
});

test('ispRoutes: each network handed off to carries its organisation, so the panel can list networks of one organisation together', () => {
  const h = (ip, asn, as_name) => ({ ip, asn, as_name, city: 'Metro', cc: 'XX', ttl: 3, ll: [1, 1] });
  const bell = (ip) => [h(ip, 577, 'BACOM - Bell Canada, CA')];
  const rt = (d, hop) => [d, { hops: [bell('192.0.2.1'), [hop]] }];
  const routes = new Map([rt('203.0.113.1', h('198.51.100.1', 20940, 'AKAMAI-ASN1 - Akamai International B.V., NL')), rt('203.0.113.2', h('198.51.100.2', 16625, 'AKAMAI-AS - Akamai Technologies, Inc., US')), rt('203.0.113.4', h('198.51.100.4', 6939, 'HURRICANE - Hurricane Electric LLC, US'))]);
  const hosts = new Map([...routes.keys()].map((ip) => [ip, { ll: [1, 1] }]));
  const nets = [...ispRoutes(routes, hosts, 577, () => 1).handoffs.values()].flatMap((k) => k.nets);
  assert.deepEqual(nets.map((n) => [n.asn, n.org.key]).sort((a, b) => a[0] - b[0]), [[6939, 'hurricane electric'], [16625, 'akamai'], [20940, 'akamai']]);
  assert.deepEqual(nets.map((n) => n.dests.size), [1, 1, 1]);   // separate entries; the panel adds the organisation header
});

test('hideHops (the switch is on by default): clouds hang straight from the WAN, the hops are gone, the layout stays one tidy row', () => {
  assert.equal(SHOW_ISP_HOPS, true);
  const bell = (ttl, ip) => ({ ttl, ip, owner: 'EXAMPLE-ICN21' });
  const nets = [[20940, 'AKAMAI-ASN1 - Akamai International B.V., NL'], [16625, 'AKAMAI-AS - Akamai Technologies, Inc., US'], [15169, 'GOOGLE - Google LLC, US']];
  const routes = new Map(), hosts = new Map();
  nets.forEach(([asn, name], i) => { const ip = '203.0.113.' + (10 + i); routes.set(ip, { chain: [bell(2, '192.0.2.1'), bell(3, '192.0.2.' + (2 + i)), { ttl: 4, ip: '198.51.100.' + (10 + i), asn, as_name: name }] }); hosts.set(ip, { ll: [1, 1] }); });
  const full = addWan(tagOrgs(ispRouterGraph(routes, hosts, 577, () => 0, new Set(), 99, ['BACOM - Bell Canada, CA'], { layers: true, cap: 8 })));
  assert.ok(full.nodes.some((n) => n.kind === 'router'));
  const g = hideHops(full);
  assert.deepEqual(g.nodes.map((n) => n.kind).sort(), ['exit', 'exit', 'exit', 'wan']);
  assert.deepEqual(g.links.map((l) => l.a + '>' + l.b).sort(), ['gw>wan', 'wan>x:AS15169', 'wan>x:AS16625', 'wan>x:AS20940']);
  assert.equal(g.links.find((l) => l.b === 'x:AS20940').dests.size, 1);
  const sp = ispLayers(g, { x: 500, y: 700 }, 500, { w: 1000, top: 40, margin: 40, minGap: 34 });
  const ex = g.nodes.filter((n) => n.kind === 'exit');
  assert.equal(new Set(ex.map((n) => sp.get(n.id).y)).size, 1);   // one row, no gap above it
  const order = ex.map((n) => n.id).sort((a, b) => sp.get(a).x - sp.get(b).x);
  const ak = order.map((id, i) => (ex.find((n) => n.id === id).org.key === 'akamai' ? i : -1)).filter((i) => i >= 0);
  assert.equal(ak[1] - ak[0], 1);   // the Akamai pair is still side by side
  assert.deepEqual(ispPaths(g).get('203.0.113.10'), ['wan', 'x:AS20940']);
  assert.equal(hideHops(null), null);
});

test('ispLayers: many clouds wrap onto a few rows instead of fanning out sideways; clusters stay whole', () => {
  const ex = [], links = [];
  const orgs = ['akamai', 'google', 'apple', 'lumen', 'cloudflare', 'zayo', 'cogent', 'gtt', 'he', 'ms'];
  let n = 0;
  orgs.forEach((o, oi) => { for (let j = 0; j < (oi < 3 ? 3 : 2) ; j++, n++) { ex.push({ id: 'x:' + n, kind: 'exit', depth: 3, pk: 20 - oi, dests: new Set(['d' + n]), ttls: [4], org: { key: o, label: o } }); links.push({ a: 'r:1', b: 'x:' + n, dests: new Set(['d' + n]) }); } });
  const g = { nodes: [{ id: 'wan', kind: 'wan', depth: 0, dests: new Set() }, { id: 'r:1', kind: 'router', depth: 1, layer: 1, dests: new Set(['d0']), pk: 1, ttls: [2] }, ...ex], links, maxDepth: 3 };
  for (const w of [700, 1000, 1600]) {
    const box = { w, top: 40, margin: 40, minGap: 40, right: 120, leafGap: 130 }, sp = ispLayers(g, { x: 500, y: 900 }, 500, box);
    const xs = ex.map((e) => sp.get(e.id).x), ys = new Set(ex.map((e) => sp.get(e.id).y));
    assert.ok(Math.min(...xs) >= 500 - w / 2 && Math.max(...xs) <= 500 + w / 2, `width ${w}`);   // inside the box, centred on the WAN
    assert.ok(ys.size >= 1 && ys.size <= 3, `rows ${w}`);
    for (const y of ys) { const row = ex.filter((e) => sp.get(e.id).y === y).map((e) => sp.get(e.id).x).sort((a, b) => a - b); for (let i = 1; i < row.length; i++) assert.ok(row[i] - row[i - 1] >= 40 - 1e-9); }   // never closer than minGap
    for (const o of orgs) {   // an organisation's clouds share a row and nothing of another organisation sits between them
      const m = ex.filter((e) => e.org.key === o), y = sp.get(m[0].id).y, xr = m.map((e) => sp.get(e.id).x);
      assert.ok(m.every((e) => sp.get(e.id).y === y), o);
      assert.ok(!ex.some((e) => e.org.key !== o && sp.get(e.id).y === y && sp.get(e.id).x > Math.min(...xr) && sp.get(e.id).x < Math.max(...xr)), o);
    }
  }
});

test('layer state: collapsed by default, stable keys, toggle both ways, survives a save and load', () => {
  let st = new Set();
  assert.deepEqual([...layersOpen(st, 577)], []);   // default: every layer collapsed
  st = toggleLayer(st, 577, 3);
  assert.deepEqual([...layersOpen(st, 577)], [3]);
  assert.deepEqual([...layersOpen(st, 6939)], []);   // keyed by network too
  assert.equal(layerKey(577, 3), '577:3');   // not a position in a list, not the routers inside: more or fewer routers change nothing
  const st2 = toggleLayer(st, 577, 5);
  assert.deepEqual([...layersOpen(st2, 577)].sort(), [3, 5]);
  assert.deepEqual([...layersOpen(toggleLayer(st2, 577, 3), 577)], [5]);   // a second click collapses it again
  assert.deepEqual([...st], ['577:3']);   // toggling does not mutate the old state
  const back = layersFromJson(layersToJson(st2));
  assert.deepEqual([...layersOpen(back, 577)].sort(), [3, 5]);
  for (const bad of ['', 'nope', '{}', '[1,"x","a:b","577:x","577:1000"]', null]) assert.equal(layersFromJson(bad).size, 0);
  assert.equal(layersFromJson(layersToJson(new Set(Array.from({ length: 500 }, (_, i) => `1:${i % 999}`)))).size <= 200, true);   // bounded
  // new traceroute data (another router in step 2) does not change what is expanded
  const b = (ttl, ip) => ({ ttl, ip, owner: 'EXAMPLE-ICN21' }), he = { ttl: 9, ip: '198.51.100.1', asn: 6939, as_name: 'HURRICANE - Hurricane Electric LLC, US' };
  const routes = new Map([['203.0.113.1', { chain: [b(2, '192.0.2.1'), b(3, '192.0.2.10'), he] }], ['203.0.113.2', { chain: [b(2, '192.0.2.1'), b(3, '192.0.2.11'), he] }]]);
  const hosts = new Map([...routes.keys()].map((ip) => [ip, { ll: [1, 1] }]));
  const build = () => ispRouterGraph(routes, hosts, 577, () => 0, new Set(), 99, ['BACOM - Bell Canada, CA'], { layers: true, cap: 2, expand: layersOpen(new Set(['577:2']), 577) });
  assert.equal(build().nodes.filter((n) => n.layer === 2 && n.layered).length, 2);
  for (const i of [3, 4, 5]) { routes.set('203.0.113.' + i, { chain: [b(2, '192.0.2.1'), b(3, '192.0.2.1' + i), he] }); hosts.set('203.0.113.' + i, { ll: [1, 1] }); }
  const g = build();
  assert.deepEqual([g.nodes.filter((n) => n.layer === 2 && n.layered).length, g.nodes.filter((n) => n.kind === 'more').length], [2, 1]);   // still expanded, spread capped by one "more" node
  assert.equal(g.nodes.filter((n) => n.layer === 1 && n.layered).length, 0);   // step 1 stays collapsed
});

test('ispEdgeTarget: a Home graph edge maps to the route pane (clouds) or to the segment key of the stretch it draws', () => {
  const home = [45.5, -73.6], p = [[45.5, -73.6 + 0.0001], [43.7, -79.4], [41.9, -87.6], [37.4, -122.1]];   // the first hop sits at home: not a segment
  const hop = (ip) => [{ ip }];
  const mk = (at, last) => ({ at, path: p, hops: [hop('192.0.2.1'), hop('192.0.2.2'), hop('192.0.2.3'), hop(last)] });
  const routes = new Map([['203.0.113.1', mk(100, '198.51.100.1')], ['203.0.113.2', mk(200, '198.51.100.2')]]);
  const dests = new Set(routes.keys());
  const end = (kind, ips = []) => ({ kind, ips });
  assert.deepEqual(ispEdgeTarget({ a: end('router', ['192.0.2.3']), b: end('exit'), dests }, routes, home), { type: 'route', ip: '203.0.113.2' });   // newest destination
  assert.deepEqual(ispEdgeTarget({ a: end('router', ['192.0.2.2']), b: end('router', ['192.0.2.3']), dests }, routes, home), { type: 'segment', key: segKey(p[1], p[2]), ip: '203.0.113.2' });
  assert.equal(ispEdgeTarget({ a: end('wan'), b: end('router', ['192.0.2.2']), dests }, routes, home).key, segKey(home, p[1]));   // the hop at home is skipped: the line starts at home
  assert.equal(ispEdgeTarget({ a: end('router', ['192.0.2.3']), b: end('router', ['192.0.2.2']), dests }, routes, home), null);   // against the route's direction
  assert.equal(ispEdgeTarget({ a: end('gateway'), b: end('wan'), dests }, routes, home), null);
  assert.equal(ispEdgeTarget({ a: end('router', ['192.0.2.2']), b: end('router', ['203.0.113.250']), dests }, routes, home), null);
  assert.equal(ispLinkKey({ a: { key: 'wan' }, b: { id: 'r:L1' } }), 'wan>r:L1');
});
