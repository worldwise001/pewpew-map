'use strict';
// Run with `node --test` (no dependencies). Fixtures use documentation IP ranges only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { coordsHtml, panelHtml, unflipFeature, orderBadges, zs, deviceNaming, makerNote, makerHtml, macChange, hopIxsOf, cablesNearOf, placeOrder, createPanelNav,
  GEO_GUESS_NOTE, landingVisible, landingRadius, cableUrl, landingUrl, landingCables, cableFacts, nearbyOf, dataAge, landingNote, hopIsGuess, hopDotIsGuess, traceSegStyle, geoVotesNote, geoConfNote, hopDotNote, homeQuery,
  greatCircleMid, backboneEdges, backboneStyle, bundleRoutes, peerNetworks, trunkEdges, trunkStyle, TRUNK_MIN, routesNear, routeRows, sharedStretch, routeTree, treeFind, stretchFacts, ttlText, handoffKind, ispRoutes, ispRouterGraph, ispPaths, addWan, RATE_TAU, rateOf, sumRates, rateText, groupRouters, viaIsp, ispTree, ispTreeSpots, slantGap, LABEL_SLANT, wanSpot, ispLinkAlpha, linkPull, nodeAt } = require('../../pewpew/static/lib.js');
const { routeHops, lastHopOf, destPkts, networkKind, handoffEvidence, UNLOCATED, isDrawable, isPlaced, routeHostOk, stretchEnds, commonEnd, endText } = require('../../pewpew/static/lib.js');

const isV6 = (ip) => ip.includes(':');
const label = (h) => h.label || h.hostname || h.names[0];

test('zs: sqrt growth up to 40x, then linear (constant on-screen size)', () => {
  assert.equal(zs(1), 1);
  assert.equal(zs(4), 2);
  assert.equal(zs(40), Math.sqrt(40));
  assert.equal(zs(80), Math.sqrt(40) * 2);
  assert.ok(Math.abs(zs(40.0001) - zs(40)) < 1e-4);   // continuous at the knee
});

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

const km = ([a, b], [c, d]) => Math.hypot(a - c, b - d) * 111;   // flat stand-in for great-circle
const infra = { ixps: [{ name: 'IX-A', lon: 0, lat: 0 }, { name: 'IX-B', lon: 1, lat: 0 }, { name: 'IX-Far', lon: 50, lat: 0 }] };
const ixIdx = (n) => { const i = infra.ixps.findIndex((x) => x.name === n); return i < 0 ? undefined : i; };

test('hopIxsOf: LAN match is solid; guesses are near, sorted, capped at 2', () => {
  assert.deepEqual(hopIxsOf({ ix: { name: 'IX-B' } }, infra, ixIdx, km), [{ name: 'IX-B', i: 1, via: 'lan' }]);
  const out = hopIxsOf({ ix_guess: ['IX-Far', 'IX-B', 'IX-A', 'nope'], geo: { lon: 0.1, lat: 0 } }, infra, ixIdx, km);
  assert.deepEqual(out.map((x) => [x.name, x.via]), [['IX-A', 'likely'], ['IX-B', 'likely']]);
  assert.equal(out[0].km, 11);
  assert.deepEqual(hopIxsOf({ ix_guess: ['IX-A'] }, infra, ixIdx, km), []);   // no geo
  assert.deepEqual(hopIxsOf({ ix_guess: ['IX-A'], geo: { lon: 0, lat: 0 } }, null, ixIdx, km), []);   // no infra
});

test('cablesNearOf: nearest end per cable, within range, sorted', () => {
  const segs = [{ name: 'c1', a: [0, 0], b: [10, 0] }, { name: 'c1', a: [0.5, 0], b: [9, 0] }, { name: 'c2', a: [1, 0], b: [20, 0] },
    { name: 'far', a: [30, 0], b: [40, 0] }];
  const out = cablesNearOf(segs, 0, 0, km);
  assert.deepEqual(out.map((x) => x[0]), ['c1', 'c2']);
  assert.equal(out[0][1], 0);
  assert.equal(cablesNearOf(segs, 0, 0, km, 400, 1).length, 1);
});

test('placeOrder: frozen order, newcomers last, no duplicates', () => {
  const ips = ['198.51.100.3', '198.51.100.1'];
  placeOrder(ips, [{ ip: '198.51.100.1' }, { ip: '198.51.100.2' }, { ip: '198.51.100.3' }]);   // activity order differs
  assert.deepEqual(ips, ['198.51.100.3', '198.51.100.1', '198.51.100.2']);
});

test('panel back-stack: push on open, pop on back, reset on close, no push while going back', () => {
  const nav = createPanelNav();
  const log = [];
  const open = (n) => { const f = () => { log.push(n); nav.view(f, true); }; f(); return f; };
  nav.view(() => {}, false);                    // first view: panel was closed, nothing to push
  assert.equal(nav.stack.length, 0);
  const a = open('a'), b = open('b'); open('c');
  assert.equal(nav.stack.length, 3);            // placeholder, a, b
  assert.equal(nav.goBack(), true);             // reopens b
  assert.equal(log.at(-1), 'b');
  assert.equal(nav.stack.length, 2);            // re-showing b did not push c back
  nav.reset();
  assert.equal(nav.goBack(), false);
  assert.equal(nav.cur, null);
  void a; void b;
});

test('panel back-stack: capped', () => {
  const nav = createPanelNav(3);
  for (let i = 0; i < 10; i++) nav.view(() => i, true);
  assert.equal(nav.stack.length, 3);
});

test('hopIsGuess / hopDotIsGuess: only plain GeoIP is a guess; one confirmed router makes the dot solid', () => {
  assert.equal(hopIsGuess({ geo_conf: 'low' }), true);
  assert.equal(hopIsGuess({ geo_conf: 'high' }), false);
  assert.equal(hopIsGuess({}), false);   // no confidence: not flagged
  assert.equal(hopIsGuess(null), false);
  assert.equal(hopDotIsGuess([{ geo_conf: 'low' }, { geo_conf: 'low' }]), true);
  assert.equal(hopDotIsGuess([{ geo_conf: 'low' }, { geo_conf: 'high' }]), false);
  assert.equal(hopDotIsGuess([]), false);
  assert.match(GEO_GUESS_NOTE, /GeoIP guess/);
});

test('traceSegStyle: a segment touching a guessed hop is dim and sparse, scaled by zoom', () => {
  const lo = { geo_conf: 'low' }, hi = { geo_conf: 'high' };
  assert.deepEqual(traceSegStyle(hi, hi, 2), { dash: [2, 1.5], alpha: 1 });
  assert.deepEqual(traceSegStyle(null, { ip: 'x', ttl: '★' }, 1), { dash: [4, 3], alpha: 1 });
  assert.deepEqual(traceSegStyle(hi, lo, 2), { dash: [1, 3], alpha: 0.5 });
  assert.deepEqual(traceSegStyle(lo, null, 1), { dash: [2, 6], alpha: 0.5 });
});

test('geoVotesNote: agreement or spread between GeoIP databases', () => {
  const km = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * 100;   // 1 degree = 100 km in this fake plane
  assert.equal(geoVotesNote(undefined, km), '');
  assert.equal(geoVotesNote([{ lon: 0, lat: 0 }], km), '');
  assert.equal(geoVotesNote([{ lon: 0, lat: 0 }, { lon: 1, lat: 1 }], km), '2 GeoIP databases agree');
  assert.match(geoVotesNote([{ lon: 0, lat: 0 }, { lon: 5, lat: 0 }, { lon: 0, lat: 1 }], km), /3 GeoIP databases disagree \(510 km apart\)/);
});

test('geoConfNote: only low and medium need a note', () => {
  assert.equal(geoConfNote('low'), GEO_GUESS_NOTE);
  assert.match(geoConfNote('medium'), /corroborated/);
  assert.equal(geoConfNote('high'), '');
  assert.equal(geoConfNote(undefined), '');
});

test('homeQuery: only a home the user set is sent', () => {
  assert.equal(homeQuery(true, [-122.4, 37.8]), '&lat=37.8&lon=-122.4');
  assert.equal(homeQuery(false, [-122.4, 37.8]), '');
  assert.equal(homeQuery(true, null), '');
});

test('hopDotNote: low if all are low, medium if none is high, nothing otherwise', () => {
  const lo = { geo_conf: 'low' }, me = { geo_conf: 'medium' }, hi = { geo_conf: 'high' };
  assert.equal(hopDotNote([lo, lo]), GEO_GUESS_NOTE);
  assert.match(hopDotNote([lo, me]), /corroborated/);
  assert.equal(hopDotNote([me, hi]), '');
  assert.equal(hopDotNote([{}]), '');
  assert.equal(hopDotNote([]), '');
});

test('orderBadges: cautions first, then provider/cloud/network, placement last; de-duplicated; capped with the rest kept', () => {
  const b = (kind, label, tone = 'info', confidence = 'high') => ({ kind, label, tone, confidence });
  const r = orderBadges([b('placement', 'GeoIP only', 'caution'), b('datacenter', 'possible datacenter (2)', 'info', 'low'), b('cloud', 'AWS us-east-2'),
    b('provider', 'Amazon Web Services'), b('anonymizer', 'Tor exit', 'caution'), b('reputation', 'listed: level 2', 'caution', 'medium'),
    b('network_type', 'datacenter'), b('provider', 'Amazon Web Services', 'info', 'low')]);
  assert.deepEqual(r.shown.map((x) => x.label), ['Tor exit', 'listed: level 2', 'Amazon Web Services', 'AWS us-east-2', 'datacenter',
    'possible datacenter (2)', 'GeoIP only']);   // one provider chip, the stronger one kept
  assert.equal(r.shown.find((x) => x.label === 'Amazon Web Services').confidence, 'high');
  assert.equal(r.more.length, 0);
  const many = Array.from({ length: 11 }, (_, i) => b('provider', 'P' + i));
  const c = orderBadges(many);
  assert.equal(c.shown.length, 8);
  assert.equal(c.more.length, 3);
  assert.equal(c.all.length, 11);
  assert.equal(orderBadges(many, 99).more.length, 0);
});

test('orderBadges: nothing in, nothing out', () => {
  for (const x of [undefined, null, [], [null, {}]]) assert.deepEqual(orderBadges(x), { shown: [], more: [], all: [] });
});

// ---- cable landings
const INFRA = { cable_info: [
  { id: 'old', name: 'Old', rfs: 1999, len: 5000, owners: 'A', exact: true },
  { id: 'new', name: 'New', rfs: 2022, len: 6605, owners: 'Meta, Microsoft', exact: true },
  { id: 'plan', name: 'Plan', rfs: 2030, planned: true },
  { id: 'bare', name: 'Bare' },
] };
const flat = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * 111;   // fake km, fine for the test

test('landingCables: newest first, planned last, unknown indexes skipped', () => {
  const rows = landingCables(INFRA, { cables: [0, 2, 1, 3, 99] });
  assert.deepEqual(rows.map((c) => c.id), ['new', 'old', 'bare', 'plan']);
  assert.deepEqual(landingCables(INFRA, { cables: [] }), []);
  assert.deepEqual(landingCables(INFRA, {}), []);
});

test('cableFacts: only what the source gave', () => {
  assert.equal(cableFacts(INFRA.cable_info[1]), 'RFS 2022 · 6,605 km · Meta, Microsoft');
  assert.equal(cableFacts(INFRA.cable_info[2]), 'planned · RFS 2030');
  assert.equal(cableFacts(INFRA.cable_info[3]), '');
});

test('nearbyOf: within range, nearest first, capped, none when far', () => {
  const list = [{ lon: 0.2, lat: 0 }, { lon: 0.1, lat: 0 }, { lon: 10, lat: 10 }, { lon: 0.3, lat: 0 }];
  assert.deepEqual(nearbyOf(list, 0, 0, flat, 50).map((x) => x.i), [1, 0, 3]);
  assert.deepEqual(nearbyOf(list, 0, 0, flat, 50, 2).map((x) => x.i), [1, 0]);
  assert.deepEqual(nearbyOf(list, 50, 50, flat, 50), []);
  assert.ok(nearbyOf(list, 0, 0, flat, 50)[0].km < 12);
});

test('dataAge: days, stale limit, never fetched', () => {
  const now = 1_000_000_000;
  assert.deepEqual(dataAge(now - 100, now, 7), { text: 'fetched today', stale: false });
  assert.deepEqual(dataAge(now - 86400, now, 7), { text: 'fetched 1 day ago', stale: false });
  assert.deepEqual(dataAge(now - 8 * 86400, now, 7), { text: 'fetched 8 days ago', stale: true });
  assert.deepEqual(dataAge(null, now, 7), { text: 'not fetched yet', stale: true });
  assert.equal(dataAge(now + 500, now, 7).stale, false);   // clock skew never makes data "negative"
});

test('landingNote: says approximate unless every cable is exact', () => {
  assert.match(landingNote([{ exact: true }, {}]), /^Approximate: .*within 5 km.*--cable-details/);
  assert.match(landingNote([{ exact: true }]), /per-cable data/);
});

test('landing markers: hidden when zoomed out, small, urls escaped', () => {
  assert.equal(landingVisible(1), false);
  assert.equal(landingVisible(2.5), true);
  assert.ok(landingRadius(2.5) < landingRadius(8) && landingRadius(8) < 5);
  assert.equal(cableUrl('a b/c'), 'https://www.submarinecablemap.com/submarine-cable/a%20b%2Fc');
  assert.equal(landingUrl('x-y'), 'https://www.submarinecablemap.com/landing-point/x-y');
});

test('unflipFeature: reverses only the inside-out polygons of a feature, leaves the rest alone', () => {
  const ring = [[0, 0], [1, 0], [1, 1], [0, 0]], big = [[5, 5], [6, 5], [6, 6], [5, 5]];
  const area = (g) => (g.coordinates[0] === big ? 7 : 1);            // 7 sr: more than a hemisphere, so inside out
  const f = { type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] } };
  assert.equal(unflipFeature(f, area), f);                            // a normal country is returned as is
  const g = unflipFeature({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [big] } }, area);
  assert.deepEqual(g.geometry.coordinates[0], big.slice().reverse());
  const m = { type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: [[ring], [big]] } };
  const r = unflipFeature(m, area);
  assert.deepEqual(r.geometry.coordinates[0][0], ring);               // the good atoll untouched
  assert.deepEqual(r.geometry.coordinates[1][0], big.slice().reverse());
  assert.deepEqual(m.geometry.coordinates[1][0], big);                // input not modified
  assert.equal(unflipFeature({ type: 'Feature', geometry: null }, area).geometry, null);
});


test('panelHtml lays every section out the same way and escapes text', () => {
  const esc = (x) => String(x).replace(/</g, '&lt;');
  const h = panelHtml({ title: 'A<b', tag: 'hop', sub: 's', sections: [
    { h: 'Info', kv: [['k', '<i>v</i>']] },
    { h: 'Rows', table: { head: ['a'], rows: [{ cls: 'go', attrs: ' data-x="1"', cells: ['c1'] }] } },
    { h: 'Chips', chips: [{ text: 'x<', attrs: ' data-goto="1"' }] }, { note: 'n<' }, null], foot: 'f' }, esc);
  assert.match(h, /<h2>A&lt;b<span class="tag">hop<\/span><\/h2>/);
  assert.match(h, /<dt>k<\/dt><dd><i>v<\/i><\/dd>/);
  assert.match(h, /<tr class="go" data-x="1"><td>c1<\/td><\/tr>/);
  assert.match(h, /<span class="chip" data-goto="1">x&lt;<\/span>/);
  assert.match(h, /<div class="note">n&lt;<\/div>/);
  assert.match(h, /<div class="note">f<\/div>/);
});

test('coordsHtml prints latitude, longitude; panelHtml shows `at`', () => {
  assert.match(coordsHtml([-74.171, 40.742]), />40\.74, -74\.17</);
  assert.equal(coordsHtml(null), '');
  assert.equal(coordsHtml([undefined, 3]), '');
  assert.match(panelHtml({ title: 't', at: [10, 20] }, String), /class="sub coords"[^>]*>20\.00, 10\.00</);
});

// ---- backbone edges
const kmApprox = (a, b) => Math.hypot((a[0] - b[0]) * Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180), a[1] - b[1]) * 111.2;
const H = (ip, asn, extra = {}) => ({ ip, asn, as_name: 'Net' + asn, ...extra });
const NYC = [-74, 40.7], CHI = [-87.6, 41.9], DAL = [-96.8, 32.8];

test('greatCircleMid: on the equator it is the average; symmetric; antipodal does not blow up', () => {
  const m = greatCircleMid([0, 0], [90, 0]);
  assert.ok(Math.abs(m[0] - 45) < 1e-9 && Math.abs(m[1]) < 1e-9);
  const a = greatCircleMid(NYC, CHI), b = greatCircleMid(CHI, NYC);
  assert.ok(Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9);
  assert.ok(a[1] > 41.5);   // the great circle bows north of the straight lat average (41.3)
  assert.ok(greatCircleMid([0, 0], [180, 0]).every(Number.isFinite));
});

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

test('nodeRoles says what an address is, and it can be several things', () => {
  const { nodeRoles } = require('../../pewpew/static/lib.js');
  assert.deepEqual(nodeRoles({ traffic: true }), ['destination']);
  assert.deepEqual(nodeRoles({ router: true }), ['hop']);
  assert.deepEqual(nodeRoles({ traffic: true, router: true, paths: 3 }), ['destination', 'hop']);
  assert.deepEqual(nodeRoles({ traffic: true, router: true, paths: 0 }), ['destination']);   // only its own trace reaches it
  assert.deepEqual(nodeRoles({ router: true, ix: 'DE-CIX Frankfurt' }), ['hop at DE-CIX Frankfurt (exchange)']);   // a member's port, not the exchange
  assert.deepEqual(nodeRoles({ traffic: true, pop: true, anycast: true }), ['destination', 'CDN PoP']);
  assert.deepEqual(nodeRoles({ local: 'device', traffic: true }), ['device']);
  assert.deepEqual(nodeRoles({}), ['node']);
});

test('latencyText averages the reply times over the paths', () => {
  const { latencyText } = require('../../pewpew/static/lib.js');
  assert.equal(latencyText([], null), 'not measured');
  assert.equal(latencyText([4.26], null), '4.3 ms · 1 path');
  assert.equal(latencyText([10, 20, 30], null), 'avg 20 ms · 10–30 · 3 paths');
  assert.equal(latencyText([], 11.6), 'ping 12 ms');
  assert.equal(latencyText([10, 30], 12), 'avg 20 ms · 10–30 · 2 paths · ping 12 ms');
});

test('nodeSummary gives every remote node the same rows, escaped', () => {
  const { nodeSummary } = require('../../pewpew/static/lib.js');
  const esc = (s) => String(s).replace(/</g, '&lt;');
  const rows = nodeSummary({ ip: '192.0.2.1', remote: true, where: 'Toronto, CA', how: ['name: Toronto (CLLI code)'], roles: ['hop'],
    paths: 2, bytes: '3 MB', rtts: [5, 7], pingMs: null, provider: 'A<b' }, esc);
  assert.deepEqual(rows.map((r) => r[0]), ['IP', 'location', 'through it', 'latency', 'provider']);
  assert.equal(rows[2][1], '2 other paths · 3 MB');
  assert.match(rows[4][1], /A&lt;b/);
  assert.match(rows[1][1], /Toronto, CA <span class="note">\(name: Toronto \(CLLI code\)\)<\/span>/);   // where it is, and how we know, on one line
  const bare = nodeSummary({ ip: '192.0.2.2', remote: true, roles: ['destination'], paths: 0 }, esc);
  assert.deepEqual(bare.map((r) => r[1]).slice(1), ['unknown <span class="note">(not placed yet)</span>', 'no other traffic seen', 'not measured']);
  assert.deepEqual(nodeSummary({ ip: '10.0.0.5', remote: false, roles: ['device'] }, esc).map((r) => r[0]), ['IP']);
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

test('trunkStyle: thicker and brighter than backbone edges, growing with route count', () => {
  const a = trunkStyle(3, 20), b = trunkStyle(20, 20);
  assert.ok(a.w < b.w && a.alpha < b.alpha);
  assert.ok(a.w > backboneStyle(20, 20).w && b.alpha <= 1 && a.alpha > backboneStyle(20, 20).alpha);
});

test('bundleRoutes: routers of one network in one city are one bundle, and the home ISP comes first', () => {
  const bell = (ip, ttl, city) => ({ ip, ttl, asn: 577, as_name: 'Bell', city, cc: 'CA', rtt: ttl });
  const routes = new Map([
    ['1.1.1.1', { hops: [[{ ip: '192.168.1.1', private: true, ttl: 1 }], [bell('198.51.100.11', 2, 'Toronto')], [bell('198.51.100.12', 3, 'Toronto')],
      [{ ip: '9.9.9.9', ttl: 6, asn: 3356, as_name: 'Lumen', city: 'Chicago', cc: 'US', rtt: 20 }]] }],
    ['2.2.2.2', { hops: [[bell('198.51.100.13', 2, 'Toronto')], [bell('198.51.100.21', 4, 'Montreal')]] }],
  ]);
  const { isp, bundles } = bundleRoutes(routes);
  assert.equal(isp, 577);
  assert.deepEqual(bundles.map((b) => [b.asn, b.city, b.routers.size, b.dests.size, b.isp]),
    [[577, 'Toronto', 3, 2, true], [577, 'Montreal', 1, 1, true], [3356, 'Chicago', 1, 1, false]]);
  assert.deepEqual([bundles[0].ttlMin, bundles[0].ttlMax], [2, 3]);   // the private hop never counts
  assert.deepEqual(bundleRoutes(new Map()), { isp: null, bundles: [] });
});

test('dotPx: a point zoomed out, full size by k = 10, never below a pixel', () => {
  const { dotPx } = require('../../pewpew/static/lib.js');
  assert.ok(dotPx(1, 6) < 2.2 && dotPx(1, 6) >= 0.9);
  assert.equal(dotPx(10, 6), 6);
  assert.equal(dotPx(40, 6), 6);
  assert.ok(dotPx(3, 6) > dotPx(1, 6) && dotPx(3, 6) < dotPx(10, 6));
  assert.equal(dotPx(1, 0.5), 0.9);
});

test('hitPx: a wide click radius zoomed out, 9 px from k = 10', () => {
  const { hitPx } = require('../../pewpew/static/lib.js');
  assert.equal(hitPx(1), 20);
  assert.equal(hitPx(10), 9);
  assert.equal(hitPx(80), 9);
  assert.ok(hitPx(3) < 20 && hitPx(3) > 9);
});

test('winSize: grows with the packets in the window, capped at 7 px', () => {
  const { winSize } = require('../../pewpew/static/lib.js');
  assert.equal(winSize(0), 0);
  assert.equal(winSize(undefined), 0);
  assert.ok(winSize(200) > winSize(20) && winSize(20) > 0);
  assert.equal(winSize(1e12), 7);
});

test('protoBadges: the busiest protocols seen with a host, as badges', () => {
  const { protoBadges } = require('../../pewpew/static/lib.js');
  const esc = (s) => String(s).replace(/</g, '&lt;');
  const html = protoBadges([['TLS', 1200], ['QUIC', 30], ['DNS', 0], ['HTTP', 4], ['SSH', 3], ['ICMP', 2], ['TCP', 1], ['UDP', 1]], esc);
  assert.deepEqual([...html.matchAll(/>([A-Z]+)<\/span>/g)].map((m) => m[1]), ['TLS', 'QUIC', 'HTTP', 'SSH', 'ICMP', 'TCP']);   // zero counts and the tail are left out
  assert.match(html, /title="1,200 packets"/);
  assert.equal(protoBadges([], esc), '');
  assert.equal(protoBadges(undefined, esc), '');
});

test('portChips: a lock for encrypted, ! for in the clear, ? for unknown', () => {
  const { portChips } = require('../../pewpew/static/lib.js');
  const esc = (s) => String(s).replace(/</g, '&lt;');
  const html = portChips([[443, 5000, 'enc'], [80, 12, 'plain'], [5222, 3, 'unk'], [1, 1, 'enc'], [2, 1, 'enc']], esc, (p) => ({ 443: 'https' })[p] || '', 3);
  assert.match(html, /🔒 443 https/);
  assert.match(html, /❗ 80/);
  assert.match(html, /❓ 5222/);
  assert.doesNotMatch(html, /🔒 1</);   // only the first three
  assert.match(html, /title="seen in the clear · 12 packets"/);
  assert.equal(portChips(undefined, esc), '');
});

test('bundleRoutes: the destination answering as the last hop is not a router', () => {
  const routes = new Map([['16.1.1.1', { hops: [[{ ip: '198.51.100.11', ttl: 2, asn: 577, city: 'Toronto', cc: 'CA' }], [{ ip: '16.1.1.1', ttl: 13, asn: 16509, city: 'Ashburn', cc: 'US' }]] }]]);
  const { bundles } = bundleRoutes(routes);
  assert.deepEqual(bundles.map((b) => b.asn), [577]);
});

test('locSource: a placement sentence boiled down to its source', () => {
  const { locSource, airportCodes } = require('../../pewpew/static/lib.js');
  assert.equal(locSource('name: New York (hint: Hurricane Electric site code)'), 'hint');
  assert.equal(locSource('name: New York (IATA code)'), 'IATA code');
  assert.equal(locSource('GeoIP: Toronto ±20 km, matches name'), 'GeoIP');
  assert.equal(locSource('IX: DE-CIX Frankfurt'), 'exchange');
  assert.equal(locSource(''), 'unplaced');
  assert.deepEqual(airportCodes(['Chicago', -87.6, 41.9, 'ORD', 'KORD']), ['ORD', 'KORD']);
  assert.deepEqual(airportCodes(['London', 0, 51, 'LHR', '']), ['LHR']);
  assert.deepEqual(airportCodes(undefined), []);
});

test('loadingBanner: only while young, quiet and the backlog is over twice the workers', () => {
  const { loadingBanner } = require('../../pewpew/static/lib.js');
  const base = { backlog: 100, workers: 12, recentPackets: 0, sinceLoad: 20 };
  assert.equal(loadingBanner(base), 'Loading route data… 100 traces queued; packets will appear as routes resolve');
  assert.equal(loadingBanner({ ...base, backlog: 24 }), null);       // exactly twice the workers is not "well above"
  assert.ok(loadingBanner({ ...base, backlog: 25 }));
  assert.equal(loadingBanner({ ...base, recentPackets: 3 }), null);  // packets are flowing
  assert.equal(loadingBanner({ ...base, sinceLoad: 300 }), null);    // the page has been open a while
  assert.equal(loadingBanner({ ...base, backlog: 1500 }).includes('1,500'), true);
  assert.ok(loadingBanner({ ...base, workers: 0 }));                 // no worker count yet: treated as one
  assert.equal(loadingBanner({ ...base, backlog: undefined }), null);
});

test('agoShort: seconds, minutes, hours, days', () => {
  const { agoShort } = require('../../pewpew/static/lib.js');
  assert.deepEqual([0, 1, 30, 120, 3600, 7200, 200000].map(agoShort), ['just now', 'just now', '30s ago', '2m ago', '60m ago', '2h ago', '2d ago']);
  assert.equal(agoShort(null), 'just now');
  assert.equal(agoShort(-5), 'just now');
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

test('appChips: worded as a guess, helpers merge, empty gives nothing', () => {
  const { appChips, appName } = require('../../pewpew/static/lib.js');
  const esc = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  assert.equal(appChips([], esc), '');
  assert.equal(appChips(undefined, esc), '');
  assert.equal(appName('Google Chrome Helper (Renderer)'), 'Google Chrome');
  const html = appChips([{ name: 'Google Chrome Helper', count: 5 }, { name: 'Google Chrome', count: 3 }, { name: 'Slack', count: 2 }, { name: 'a', count: 1 }, { name: 'b', count: 1 }], esc, 3);
  assert.match(html, /probably Google Chrome \(also Slack, a \+1\)/);
  assert.match(html, /own socket table/);
  assert.match(html, /unconnected UDP/);
  assert.doesNotMatch(appChips([{ name: '<b>', count: 1 }], esc), /<b>/);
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

test('stretchFacts: ends, length, routers and hop numbers of a shared stretch', () => {
  const H = [0, 0], A = [1, 0], B = [2, 0], C = [3, 0], h = (ip, ttl, extra = {}) => [{ ip, ttl, ...extra }];
  const routes = new Map([
    ['198.51.100.1', { path: [A, B, C], hops: [h('192.0.2.1', 4), h('192.0.2.2', 5), h('198.51.100.1', 6)] }],
    ['198.51.100.2', { path: [A, B], hops: [h('192.0.2.1', 4), h('192.0.2.3', 7, { private: true })] }]]);
  const f = stretchFacts([[H, A], [A, B]], ['198.51.100.1', '198.51.100.2'], routes, (a, b) => Math.abs(a[0] - b[0]) * 10);
  assert.deepEqual(f.from, H); assert.deepEqual(f.to, B);
  assert.equal(f.km, 20); assert.deepEqual([...f.routers].sort(), ['192.0.2.1', '192.0.2.2']);   // not C's router, not a private one
  assert.deepEqual(f.ttl, [4, 5]); assert.deepEqual(f.ttls.get('198.51.100.1'), [4, 5]); assert.deepEqual(f.ttls.get('198.51.100.2'), [4, 4]);
  assert.equal(ttlText([4, 5]), '4\u20135'); assert.equal(ttlText([4, 4]), '4'); assert.equal(ttlText(null), '');
  assert.equal(stretchFacts([], [], routes, () => 0), null);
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

test('appChips: the tooltip gives packet counts and when each app was last seen', () => {
  const { appChips } = require('../../pewpew/static/lib.js');
  const esc = (x) => String(x);
  const html = appChips([{ name: 'Slack', count: 1200, last: 990 }, { name: 'Slack Helper', count: 3, last: 995 }, { name: 'curl', count: 2, last: 100 }], esc, 3, 1000);
  assert.match(html, /Slack: 1,203 packets, last 5s ago/);
  assert.match(html, /curl: 2 packets, last 15m ago/);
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
  assert.deepEqual(m.get('198.51.100.2'), ['x:other']);   // never left the ISP's routers: the catch-all (hung off the gateway, hops skipped)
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
  assert.deepEqual(pi.get('198.51.100.3'), ['wan', 'x:other']);   // hangs off WAN: the ISP hop it passed is skipped
  assert.deepEqual(pi.get('198.51.100.4'), ['wan', 'x:other']);
  assert.deepEqual(gi.links.filter((l) => l.b === 'x:other').map((l) => l.a), ['wan']);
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
  assert.equal(t.get('x:other').parent, 'wan');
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

test('suggestIssue: only ticked groups, a markdown table, cells made safe', () => {
  const { suggestKey, suggestIssue, suggestUrl, SUGGEST_MAX_BODY } = require('../../pewpew/static/lib.js');
  const g1 = { asn: 64500, network: 'EXAMPLE-NET Example Networks', pattern: '*.example.net', count: 3, samples: ['a.core.example.net', 'b.core.example.net'], reasons: ['not placed (country only)', 'network type unknown'] };
  const g2 = { asn: 64501, network: 'OTHER', pattern: '', count: 1, samples: [], reasons: ['anycast address with no place'] };
  const picks = new Map();
  assert.deepEqual(suggestIssue([g1, g2], picks), { title: '', body: '', count: 0 });   // default: nothing selected
  assert.equal(suggestUrl(suggestIssue([g1, g2], picks)), null);
  picks.set(suggestKey(g1), { on: true, guess: 'Frankfurt | "core"\n<b>x</b>' });
  picks.set(suggestKey(g2), { on: false, guess: 'ignored' });
  const issue = suggestIssue([g1, g2], picks);
  assert.equal(issue.count, 1);
  assert.equal(issue.title, 'Identification suggestions (1)');
  assert.match(issue.body, /\| `\*\.example\.net` \(AS64500 EXAMPLE-NET Example Networks\) \| a\.core\.example\.net, b\.core\.example\.net \| Frankfurt \\\| "core" &lt;b&gt;x&lt;\/b&gt; \| not placed \(country only\); network type unknown \|/);
  assert.doesNotMatch(issue.body, /OTHER|ignored/);
  assert.equal(issue.body.split('\n').filter((l) => l.startsWith('|')).length, 3);   // header, rule, one row
  picks.set(suggestKey(g2), { on: true, guess: '' });
  assert.match(suggestIssue([g1, g2], picks).body, /\| AS64501 OTHER \| - \| - \| anycast/);
});

test('suggestUrl: prefilled new-issue link, none when the text is too long', () => {
  const { suggestKey, suggestIssue, suggestUrl, SUGGEST_MAX_BODY } = require('../../pewpew/static/lib.js');
  const g = { asn: 64500, network: 'N', pattern: '*.example.net', samples: ['a.example.net'], reasons: ['x'] };
  const picks = new Map([[suggestKey(g), { on: true, guess: 'Paris' }]]);
  const u = new URL(suggestUrl(suggestIssue([g], picks)));
  assert.equal(u.origin + u.pathname, 'https://github.com/worldwise001/pewpew-map/issues/new');
  assert.equal(u.searchParams.get('title'), 'Identification suggestions (1)');
  assert.match(u.searchParams.get('body'), /Paris/);
  const long = suggestIssue([{ ...g, samples: ['a'.repeat(300)] }], new Map([[suggestKey(g), { on: true, guess: 'y'.repeat(150) }]]));
  assert.ok(long.body.length < SUGGEST_MAX_BODY);   // cells are capped, so one group always fits
  const many = Array.from({ length: 60 }, (_, i) => ({ ...g, asn: 65000 + i, samples: ['host' + 'z'.repeat(150) + '.example.net'], reasons: ['r'.repeat(100)] }));
  const pk = new Map(many.map((x) => [suggestKey(x), { on: true, guess: 'g'.repeat(100) }]));
  const big = suggestIssue(many, pk);
  assert.ok(big.body.length > SUGGEST_MAX_BODY);
  assert.equal(suggestUrl(big), null);
});

test('destPkts: destinations and packets, thousands separated', () => {
  assert.equal(destPkts(36, 5394), '36 dest \u00b7 5,394 pkts');
  assert.equal(destPkts(1, 0), '1 dest \u00b7 0 pkts'); assert.equal(destPkts(4, undefined), '4 dest \u00b7 0 pkts');
});

test('handoffEvidence / networkKind: the kind comes with the evidence, the strongest evidence wins', () => {
  const ev = (h) => handoffEvidence(h);
  const typed = (label) => ({ badges: [{ kind: 'network_type', label }] });
  assert.deepEqual([ev({ ix: { name: 'EX-IX' } }).kind, ev({ ix: { name: 'EX-IX' } }).tag], ['exchange', 'EX-IX']);
  assert.match(ev({ ix: { name: 'EX-IX' } }).why, /exchange address: EX-IX/);
  assert.deepEqual([ev(typed('backbone?')).kind, ev(typed('backbone?')).tag, ev(typed('backbone?')).why], ['transit', 'backbone', 'network type: backbone']);
  assert.equal(ev(typed('content')).kind, 'cloud / CDN'); assert.equal(ev(typed('ISP/cable')).kind, 'peer');
  assert.equal(ev({ badges: [{ kind: 'anonymizer' }] }).why, 'hosting provider address');
  assert.deepEqual([ev({}).kind, ev({}).why, ev(null).tag], ['other', 'no evidence', 'no evidence']);
  assert.deepEqual([ev({ rel: 'upstream' }).kind, ev({ rel: 'neighbour' }).kind, ev({ rel: 'downstream' }).kind, ev({ rel: 'not adjacent' }).kind], ['transit', 'peer', 'peer', 'other']);
  assert.match(ev({ rel: 'upstream' }).why, /BGP: .* provider/);
  assert.equal(ev({ rel: 'upstream', ...typed('residential') }).kind, 'transit');   // BGP beats the type guess
  assert.equal(ev({ rel: 'upstream', ix: { name: 'X' } }).kind, 'exchange');   // an exchange address beats BGP
  const k = (...hs) => networkKind(hs.map(handoffEvidence));
  assert.equal(k(typed('residential'), {}, {}).kind, 'peer');   // typed evidence beats "nothing known"
  assert.equal(k(typed('residential'), typed('backbone'), typed('backbone')).kind, 'transit');   // most common typed kind
  assert.equal(k(typed('residential'), typed('backbone')).kind, 'transit');   // a tie goes to the stronger kind
  assert.equal(k(typed('residential'), { ix: { name: 'X' } }).kind, 'exchange');
  assert.equal(k(typed('backbone'), typed('backbone'), { rel: 'neighbour' }).kind, 'peer');   // one BGP answer beats two type guesses
  assert.deepEqual([k({}).kind, k().kind, k().n], ['other', 'other', 0]);
  const r = k(typed('backbone?'), typed('backbone'), {});
  assert.equal(r.why.startsWith('3 routers: 2 transit, 1 other.'), true); assert.match(r.why, /Decided by: network type: backbone/);
  assert.deepEqual([...r.votes], [['transit', 2], ['other', 1]]); assert.equal(r.tag, 'backbone');
  assert.equal(k(typed('backbone')).why, 'network type: backbone');   // one router: just its evidence
  const R = (ip, asn, city, badge, extra) => [{ ip, asn, city, cc: 'XX', badges: badge ? [{ kind: 'network_type', label: badge }] : [], ...extra }];
  const mk = (dest, path) => [dest, { hops: [...path, [{ ip: dest, asn: 64999 }]] }];
  // AS64510 is typed as an access network in two cities and untyped in a third and fourth
  const routes = new Map([
    mk('198.51.100.1', [R('192.0.2.1', 64510, 'Nairobi', 'residential?')]), mk('198.51.100.2', [R('192.0.2.2', 64510, 'Hong Kong', 'residential?')]),
    mk('198.51.100.3', [R('192.0.2.3', 64510, 'Johannesburg')]), mk('198.51.100.4', [R('192.0.2.4', 64510, 'Hong Kong')]),
    mk('198.51.100.5', [R('192.0.2.5', 64520, 'Chicago', 'backbone?')])]);
  const hosts = new Map([...routes.keys()].map((ip) => [ip, { ll: [1, 1] }]));
  const out = ispRoutes(routes, hosts, 64500);
  const kindsOf = new Map();
  for (const [kind, g] of out.handoffs) for (const n of g.nets) kindsOf.set(n.asn, (kindsOf.get(n.asn) || new Set()).add(kind));
  for (const [asn, kinds] of kindsOf) assert.equal(kinds.size, 1, `AS${asn} in ${[...kinds]}`);
  const peer = out.handoffs.get('peer');
  assert.equal(out.handoffs.has('other'), false);
  assert.deepEqual(peer.nets.map((n) => n.city).sort(), ['Hong Kong', 'Johannesburg', 'Nairobi']);   // Hong Kong's two rows are one
  assert.equal(peer.dests.size, 4);
  assert.equal(peer.nets[0].ev.n, 4); assert.match(peer.nets[0].ev.why, /^4 routers: 2 peer, 2 other\./);   // every row of a network carries the network's evidence
  assert.deepEqual(out.exits.filter((e) => e.dest !== '198.51.100.5').map((e) => e.kind), ['peer', 'peer', 'peer', 'peer']);
});

test('isDrawable / isPlaced: the unknown-location placeholder is never a place', () => {
  assert.deepEqual(UNLOCATED, [-128, -52]);
  assert.equal(isDrawable(UNLOCATED), false); assert.equal(isDrawable([-127.8, -51.7]), false);   // within half a degree of it
  assert.equal(isDrawable([-128, -51]), true); assert.equal(isDrawable([13.4, 52.5]), true); assert.equal(isDrawable([0, 0]), true);
  assert.equal(isDrawable(null), false); assert.equal(isDrawable([1]), false); assert.equal(isDrawable([NaN, 1]), false);
  assert.equal(isPlaced({ ll: [13.4, 52.5] }), true);
  assert.equal(isPlaced({ ll: [13.4, 52.5], unknown: true }), false);   // marked unknown (an edge box beside home, say)
  assert.equal(isPlaced({ ll: UNLOCATED }), false); assert.equal(isPlaced({ ll: UNLOCATED, unknown: false }), false);   // even if the flag was lost
  assert.equal(isPlaced({}), false); assert.equal(isPlaced(undefined), false);
  assert.equal(routeHostOk({ ll: UNLOCATED }), false);   // one rule for lines, lists and dots
});

test('stretchEnds / commonEnd / endText: the hops just before and after a shared stretch, routes diverging after it', () => {
  const A = [1, 0], B = [2, 0], C = [3, 0], D = [4, 0], E = [5, 0];
  const h = (ip, ttl, extra = {}) => [{ ip, ttl, asn: 64500, as_name: 'ISP-A - Example ISP, XX', city: 'Metro', cc: 'XX', ...extra }];
  const T = (ip, ttl) => h(ip, ttl, { asn: 64501, as_name: 'TRANSIT-A - Transit Alpha, US', city: 'Hub' });
  const routes = new Map([
    ['198.51.100.1', { path: [A, B, C, D], hops: [h('192.0.2.1', 2), h('192.0.2.2', 3), h('192.0.2.3', 4), T('192.0.2.10', 5)] }],
    ['198.51.100.2', { path: [A, B, C, D], hops: [h('192.0.2.1', 2), h('192.0.2.2', 3), h('192.0.2.3', 4), T('192.0.2.10', 5)] }],
    ['198.51.100.3', { path: [A, B, C, E], hops: [h('192.0.2.1', 2), h('192.0.2.2', 3), h('192.0.2.3', 4), T('192.0.2.11', 8)] }],   // hops 5-7 never answered
    ['198.51.100.4', { path: [A, B, C], hops: [h('192.0.2.1', 2), h('192.0.2.2', 3), h('192.0.2.3', 4)] }],   // ends inside the stretch
  ]);
  const group = [...routes.keys()], stretch = [[A, B], [B, C]];
  const { before, after } = stretchEnds(stretch, group, routes);
  assert.deepEqual(before.get('198.51.100.1'), { home: true, upTo: 1 });   // the stretch starts at the first hop: Home is before it
  assert.equal(after.get('198.51.100.1').ip, '192.0.2.10'); assert.equal(after.get('198.51.100.1').ttl, 5); assert.equal(after.get('198.51.100.1').via, 0);
  assert.equal(after.get('198.51.100.3').ip, '192.0.2.11'); assert.equal(after.get('198.51.100.3').via, 3);   // skips the unanswered hops, says so
  assert.deepEqual(after.get('198.51.100.4'), { dest: true });
  const c = commonEnd(after);
  assert.equal(c.top.ip, '192.0.2.10'); assert.equal(c.n, 2); assert.equal(c.others, 2);   // the most common, and 2 other ends
  assert.equal(endText(c.top), 'Transit Alpha (AS64501) \u00b7 192.0.2.10 \u00b7 Hub, hop 5');
  assert.equal(endText(after.get('198.51.100.3')), 'Transit Alpha (AS64501) \u00b7 192.0.2.11 \u00b7 Hub, hop 8 (via 3 unanswered hops)');
  assert.equal(endText(after.get('198.51.100.4')), 'destination'); assert.equal(endText({ home: true }), 'Home'); assert.equal(endText(before.get('198.51.100.1')), 'Home (hop 1 private or unplaced)'); assert.equal(endText({ home: true, upTo: 8 }), 'Home (hops 1\u20138 private or unplaced)');
  assert.deepEqual(commonEnd(new Map()), { top: null, n: 0, others: 0 });
  // a stretch that starts mid-path: the hop before is the nearest answered one, private hops and the destination itself do not count
  const r2 = new Map([['198.51.100.9', { path: [A, B, C, D], hops: [h('192.0.2.1', 2), [{ ip: '10.0.0.1', ttl: 3, private: true }], h('192.0.2.3', 6), h('198.51.100.9', 7)] }]]);
  const e2 = stretchEnds([[B, C]], ['198.51.100.9'], r2);
  assert.equal(e2.before.get('198.51.100.9').ip, '192.0.2.1'); assert.equal(e2.before.get('198.51.100.9').via, 3);   // hops 3-5 gave no answer
  assert.deepEqual(e2.after.get('198.51.100.9'), { dest: true });
  assert.deepEqual(stretchEnds([], group, routes), { before: new Map(), after: new Map() });
});

test('ispRouterGraph: Amazon\'s unannounced and announced routers are one cloud node, whatever else the ISP shows', () => {
  const bell = { ttl: 2, ip: '192.0.2.37', owner: 'EXAMPLE-ICN21' };
  const amz = (ttl, ip, extra) => ({ ttl, ip, ...extra });
  const a = { chain: [bell, amz(5, '198.51.100.10', { owner: 'AMAZON-02' }), amz(6, '198.51.100.11'), amz(7, '198.51.100.12', { asn: 16509, as_name: 'AMAZON-02 - Amazon.com, Inc., US' })] };
  const b = { chain: [bell, amz(4, '198.51.100.20', { name: 'ae1.edge.compute.amazonaws.com' }), amz(5, '198.51.100.21', { asn: 14618, as_name: 'AMAZON-AES - Amazon.com, Inc., US' })] };
  // an unannounced tail to an address AWS publishes (cloud fact on the host) is Amazon's too
  const c = { chain: [bell, { ttl: 3, ip: '192.0.2.99', asn: 6939, as_name: 'HURRICANE - Hurricane Electric LLC, US' }, amz(4, '198.51.100.30')] };
  const routes = new Map([['203.0.113.60', a], ['203.0.113.61', b], ['203.0.113.62', c]]);
  const hosts = new Map([['203.0.113.60', { ll: [1, 1] }], ['203.0.113.61', { ll: [1, 1] }], ['203.0.113.62', { ll: [1, 1], geo: { cloud: { provider: 'aws' } } }]]);
  const g = ispRouterGraph(routes, hosts, 577, () => 0, new Set(), 3, ['BACOM - Bell Canada, CA']);
  const exits = g.nodes.filter((n) => n.kind === 'exit');
  const am = exits.filter((n) => n.net === 'Amazon (AS16509)');
  assert.equal(am.length, 1);   // one central node, not one per hop or per ASN
  assert.deepEqual([...am[0].dests].sort(), ['203.0.113.60', '203.0.113.61']);
  assert.ok(!g.nodes.some((n) => n.kind === 'router' && /^r:198\.51\.100\.[12]/.test(n.id)));   // no scattered Amazon hops
  assert.ok(g.links.find((l) => l.a === 'r:192.0.2.37' && l.b === am[0].id));
  assert.ok(exits.some((n) => n.net.startsWith('Hurricane')));
  assert.ok(!exits.some((n) => n.net === 'unknown network'));
});

test('ispRouterGraph: a hop\'s title is its network, its address the grey line under it; no "unannounced"; no name means the address alone', () => {
  const chain = [{ ttl: 2, ip: '192.0.2.37', owner: 'EXAMPLE-ICN21' }, { ttl: 3, ip: '192.0.2.38' }, { ttl: 4, ip: '198.51.100.2', asn: 6939, as_name: 'HURRICANE - Hurricane Electric LLC, US' }];
  const g = ispRouterGraph(new Map([['203.0.113.70', { chain }]]), new Map([['203.0.113.70', { ll: [1, 1] }]]), 577, () => 0, new Set(), 3, []);
  const n = Object.fromEntries(g.nodes.map((x) => [x.id, x]));
  assert.deepEqual([n['r:192.0.2.37'].label, n['r:192.0.2.37'].sub], ['EXAMPLE-ICN21', '192.0.2.37']);
  assert.deepEqual([n['r:192.0.2.38'].label, n['r:192.0.2.38'].sub], ['192.0.2.38', '']);
  assert.ok(!g.nodes.some((x) => /unannounced/i.test(x.label + x.sub)));
});

test('ispRouterGraph: a collapsed run is titled network and count, with its first address (or the range) beneath', () => {
  const run = [1, 2, 3, 4].map((i) => ({ ttl: i, ip: '192.0.2.' + i, asn: 64500, as_name: 'NET-A - Net A, CA' }));
  const g = ispRouterGraph(new Map([['203.0.113.71', { chain: [...run, { ttl: 9, ip: '198.51.100.9', asn: 6939, as_name: 'HE' }] }]]), new Map([['203.0.113.71', { ll: [1, 1] }]]), 64500, () => 0, new Set(), 3, []);
  const r = g.nodes.find((x) => x.kind === 'run');
  assert.deepEqual([r.label, r.sub], ['NET-A · 4 routers', '192.0.2.1 – 192.0.2.4']);
});

test('ispTreeSpots: grows upward from WAN, siblings spread evenly, parents centred, fitted to the box; a new node moves only what must move', () => {
  const nd = (id, ttl, dests = ['d']) => ({ id, ttls: [ttl], dests: new Set(dests) });
  const mk = (leaves) => {
    const nodes = [nd('wan', 0), nd('a', 1), nd('b', 2), ...leaves.map(([id]) => nd(id, 3))];
    const links = [{ a: 'wan', b: 'a', dests: new Set(['d']) }, { a: 'a', b: 'b', dests: new Set(['d']) }, ...leaves.map(([id, p]) => ({ a: p, b: id, dests: new Set(['d']) }))];
    return { nodes, links };
  };
  const t1 = ispTree(mk([['x:A', 'b'], ['x:C', 'b']]));
  const s1 = ispTreeSpots(t1, { x: 400, y: 500 }, 400, { w: 800, top: 60 });
  assert.equal(s1.get('wan').y, 500);
  assert.ok(s1.get('a').y < 500 && s1.get('b').y < s1.get('a').y && s1.get('x:A').y < s1.get('b').y);   // deeper is higher
  assert.equal(s1.get('b').x, (s1.get('x:A').x + s1.get('x:C').x) / 2);   // a parent over its children
  assert.ok(s1.get('x:A').y >= 60);
  // insert a leaf in the middle (x:B sorts between): the nodes left of it keep their place relative to each other
  const t2 = ispTree(mk([['x:A', 'b'], ['x:B', 'b'], ['x:C', 'b']]));
  const s2 = ispTreeSpots(t2, { x: 400, y: 500 }, 400, { w: 800, top: 60 });
  assert.equal(s2.get('x:B').x, s2.get('b').x);   // it takes the middle
  assert.ok(s2.get('x:C').x - s2.get('x:A').x > s1.get('x:C').x - s1.get('x:A').x - 1e-9);   // the siblings after it shift sideways
  assert.equal(s2.get('wan').x, s1.get('wan').x);   // the trunk stays put (wan, a, b share a column)
  assert.equal(s2.get('a').x, s2.get('b').x);
  // the same tree gives the same spots; a tiny box still fits
  assert.deepEqual([...ispTreeSpots(t2, { x: 400, y: 500 }, 400, { w: 800, top: 60 })], [...s2]);
  const tight = ispTreeSpots(t2, { x: 100, y: 200 }, 100, { w: 300, top: 40, margin: 40 });
  assert.ok([...tight.values()].every((p) => p.y >= 40 - 1e-9 || p.y >= 200 - 3 * 56));
  // insertion order of sibling leaves with different first TTLs: a node seen earlier stays left
  const early = mk([['x:Z', 'b']]); early.nodes.find((n) => n.id === 'x:Z').ttls = [1];
  const t3 = ispTree({ nodes: [...early.nodes, nd('x:A', 3)], links: [...early.links, { a: 'b', b: 'x:A', dests: new Set(['d']) }] });
  assert.ok(t3.get('x:Z').off < t3.get('x:A').off);
});

test('ispRouterGraph (group): parallel ISP routers at one step are one node, and each cloud hangs off a single hop', () => {
  const b = (ttl, ip, owner) => ({ ttl, ip, owner });
  const he = (ttl, ip) => ({ ttl, ip, asn: 6939, as_name: 'HURRICANE - Hurricane Electric LLC, US' });
  const cg = (ttl, ip) => ({ ttl, ip, asn: 174, as_name: 'COGENT - Cogent Communications, US' });
  const r1 = { chain: [b(2, '192.0.2.1', 'EXAMPLE-ICN21'), b(3, '192.0.2.10', 'EXAMPLENET-5'), he(4, '198.51.100.1')] };
  const r2 = { chain: [b(2, '192.0.2.2', 'EXAMPLE-ICN21'), b(3, '192.0.2.11', 'EXAMPLENET-5'), he(4, '198.51.100.1')] };
  const r3 = { chain: [b(2, '192.0.2.1', 'EXAMPLE-ICN21'), b(3, '192.0.2.12', 'EXAMPLENET-5'), b(4, '192.0.2.20', 'EXAMPLENET-5'), cg(5, '198.51.100.9')] };
  const r4 = { chain: [b(2, '192.0.2.1', 'EXAMPLE-ICN21'), cg(3, '198.51.100.9')] };
  const routes = new Map([['203.0.113.1', r1], ['203.0.113.2', r2], ['203.0.113.3', r3], ['203.0.113.4', r4]]);
  const hosts = new Map([...routes.keys()].map((ip) => [ip, { ll: [1, 1] }]));
  const g = ispRouterGraph(routes, hosts, 577, () => 0, new Set(), 99, ['BACOM - Bell Canada, CA'], true);
  const hops = g.nodes.filter((n) => n.kind === 'router').sort((x, y) => x.depth - y.depth);
  assert.deepEqual(hops.map((n) => [n.id, n.n, n.label]), [['r:L1', 2, 'Bell Canada · 2 routers'], ['r:L2', 3, 'Bell Canada · 3 routers'], ['r:L3', 1, 'Bell Canada']]);
  assert.equal(hops[2].sub, '192.0.2.20');
  assert.equal(hops[0].sub, '192.0.2.1 – 192.0.2.2');
  const into = (id) => g.links.filter((l) => l.b === id).map((l) => l.a);
  assert.equal(into('x:AS6939').length, 1);
  assert.deepEqual(into('x:AS174'), ['r:L1']);   // one route left at L1, one at L3: a tie goes to the smaller id
  assert.equal(g.links.filter((l) => l.b === 'x:AS174').length, 1);
});

test('ispTree: the trunk stays in one column and every level\'s leaves fan out either side without crossing', () => {
  const nd = (id, ttl) => ({ id, ttls: [ttl], dests: new Set(['d']) });
  const L = (a, b) => ({ a, b, dests: new Set(['d']) });
  const g = { nodes: [nd('wan', 0), nd('r:L1', 1), nd('r:L2', 2), nd('r:L3', 3), nd('x:A', 2), nd('x:B', 2), nd('x:C', 3), nd('x:D', 4), nd('x:E', 4)],
    links: [L('wan', 'r:L1'), L('r:L1', 'r:L2'), L('r:L2', 'r:L3'), L('r:L1', 'x:A'), L('r:L1', 'x:B'), L('r:L2', 'x:C'), L('r:L3', 'x:D'), L('r:L3', 'x:E')] };
  const t = ispTree(g), col = ['wan', 'r:L1', 'r:L2', 'r:L3'].map((k) => t.get(k).off);
  assert.ok(col.every((o) => o === col[0]));
  const left = (k) => t.get(k).off < col[0];
  assert.ok(left('x:A') !== left('x:B'));   // L1's leaves are split about the trunk
  // nested: a deeper level's leaves lie between the shallower level's
  const offs = (ks) => ks.map((k) => t.get(k).off);
  assert.ok(Math.min(...offs(['x:A', 'x:B'])) < Math.min(...offs(['x:D', 'x:E'])) && Math.max(...offs(['x:A', 'x:B'])) > Math.max(...offs(['x:D', 'x:E'])));
});

test('groupRouters: every router of a grouped step, by first TTL then address, with the destinations through it', () => {
  const a = { chain: [{ ttl: 3, ip: '192.0.2.11', name: 'core1.example.net', owner: 'BELL-X', city: 'Metro' }, { ttl: 4, ip: '192.0.2.20' }] };
  const b = { chain: [{ ttl: 2, ip: '192.0.2.11' }, { ttl: 3, ip: '192.0.2.10' }] };
  const rows = groupRouters(['192.0.2.20', '192.0.2.11', '192.0.2.10'], new Map([['203.0.113.2', b], ['203.0.113.1', a]]));
  assert.deepEqual(rows.map((r) => [r.ip, r.ttl, r.dests]), [['192.0.2.11', 2, ['203.0.113.1', '203.0.113.2']], ['192.0.2.10', 3, ['203.0.113.2']], ['192.0.2.20', 4, ['203.0.113.1']]]);
  assert.deepEqual([rows[0].name, rows[0].net, rows[0].city], ['core1.example.net', 'BELL-X', 'Metro']);
  assert.deepEqual(groupRouters([], new Map([['203.0.113.1', a]])), []);
});

test('slantGap / ispTreeSpots: slanted cloud names keep their leaves far enough apart, and room to the right', () => {
  assert.ok(Math.abs(slantGap(26, 30) - 52) < 1e-9);
  assert.ok(slantGap() > 26 && slantGap() < 50);   // steeper than 30 degrees needs less than 52 px
  const nd = (id) => ({ id, ttls: [3], dests: new Set(['d']) });
  const ids = Array.from({ length: 20 }, (_, i) => 'x:' + String(i).padStart(2, '0'));
  const g = { nodes: [{ id: 'wan', ttls: [0], dests: new Set(['d']) }, ...ids.map(nd)], links: ids.map((b) => ({ a: 'wan', b, dests: new Set(['d']) })) };
  const sp = ispTreeSpots(ispTree(g), { x: 300, y: 400 }, 300, { w: 600, top: 100, margin: 20, minGap: slantGap(), right: 120 });
  const xs = ids.map((i) => sp.get(i).x).sort((a, b) => a - b);
  for (let i = 1; i < xs.length; i++) assert.ok(xs[i] - xs[i - 1] >= slantGap() - 1e-9);
  const roomy = ispTreeSpots(ispTree({ nodes: g.nodes.slice(0, 4), links: g.links.slice(0, 3) }), { x: 300, y: 400 }, 300, { w: 600, top: 100, margin: 20, minGap: slantGap(), right: 120 });
  assert.ok(Math.max(...[...roomy.values()].map((p) => p.x)) + 120 <= 600 - 20 + 1e-9);   // names fit inside the box
  assert.equal(LABEL_SLANT, 40);
});

test('viaIsp: destinations grouped by the last ISP step they passed; those with no ISP router seen are their own group', () => {
  const nd = (id, depth, dests) => ({ id, kind: 'router', depth, label: 'Net ' + id, sub: '192.0.2.' + depth, dests: new Set(dests) });
  const nodes = [nd('r:L1', 1, ['a', 'b', 'c']), nd('r:L2', 2, ['a', 'b']), nd('r:L3', 3, ['a']), { id: 'x:other', kind: 'exit', depth: 4, dests: new Set(['a', 'b', 'c', 'z']) }];
  const rows = viaIsp(['a', 'b', 'c', 'z'], nodes);
  assert.deepEqual(rows.map((r) => [r.id, r.steps, r.dests]), [['r:L1', 1, ['c']], ['r:L2', 2, ['b']], ['r:L3', 3, ['a']], ['', 0, ['z']]]);
  assert.equal(rows[2].sub, '192.0.2.3');
});

test('ispRouterGraph: a trace that dies inside the ISP, to an Amazon destination, still leaves towards one Amazon cloud', () => {
  const bell = (ttl, ip) => ({ ttl, ip, owner: 'EXAMPLE-ICN21' });
  const dead = { chain: [bell(2, '192.0.2.1'), bell(3, '192.0.2.2')] };   // nothing past Bell answered
  const routes = new Map([['203.0.113.80', dead], ['203.0.113.81', dead], ['203.0.113.82', dead], ['203.0.113.83', dead]]);
  const hosts = new Map([
    ['203.0.113.80', { ll: [1, 1], asn: { asn: 14618, name: 'AMAZON-AES - Amazon.com, Inc., US' } }],
    ['203.0.113.81', { ll: [1, 1], geo: { cloud: { provider: 'aws', service: 'EC2' } } }],
    ['203.0.113.82', { ll: [1, 1], hostname: 'ec2-203-0-113-82.compute-1.amazonaws.com' }],
    ['203.0.113.83', { ll: [1, 1] }]]);   // unknown: stays in Other
  const g = ispRouterGraph(routes, hosts, 577, () => 0, new Set(), 99, ['BACOM - Bell Canada, CA'], true);
  const am = g.nodes.find((n) => n.id === 'x:AS16509'), other = g.nodes.find((n) => n.id === 'x:other');
  assert.equal(am.label, 'Amazon (AS16509)');
  assert.deepEqual([...am.dests].sort(), ['203.0.113.80', '203.0.113.81', '203.0.113.82']);
  assert.deepEqual([...other.dests], ['203.0.113.83']);
  assert.ok(g.links.find((l) => l.a === 'r:L2' && l.b === 'x:AS16509'));   // off the last Bell hop, one edge
  assert.equal(g.links.filter((l) => l.b === 'x:AS16509').length, 1);
});

test('rateText / rateOf / sumRates: units roll over, idle is empty, tiny values stay readable', () => {
  assert.equal(rateText(0, 0), '');
  assert.equal(rateText(0.01, 0.5), '');   // noise hides
  assert.equal(rateText(0.4, 3), '3 b/s · 0.4 pkt/s');
  assert.equal(rateText(12.4, 999), '999 b/s · 12 pkt/s');
  assert.equal(rateText(12, 1000), '1.0 Kb/s · 12 pkt/s');
  assert.equal(rateText(1500, 12345), '12 Kb/s · 1,500 pkt/s');
  assert.equal(rateText(5, 2.5e6), '2.5 Mb/s · 5.0 pkt/s');
  assert.equal(rateText(5, 999990), '1.0 Mb/s · 5.0 pkt/s');   // no "1000 Kb/s"
  assert.equal(rateText(5, 3e9), '3.0 Gb/s · 5.0 pkt/s');
  const hosts = new Map([['a', { rwP: 50, rwB: 5000 }], ['b', { rwP: 10, rwB: 1000 }], ['c', {}]]);
  assert.deepEqual(rateOf(hosts.get('a')), { pps: 50 / RATE_TAU, bps: 5000 * 8 / RATE_TAU });
  assert.deepEqual(rateOf(undefined), { pps: 0, bps: 0 });
  assert.deepEqual(sumRates(['a', 'b', 'c', 'zz'], hosts), { pps: 12, bps: 9600 });
});
