'use strict';
// Run with `node --test` (no dependencies). Fixtures use documentation IP ranges only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { coordsHtml, panelHtml, unflipFeature, orderBadges, zs, deviceNaming, makerNote, makerHtml, macChange, hopIxsOf, cablesNearOf, placeOrder, createPanelNav,
  GEO_GUESS_NOTE, landingVisible, landingRadius, cableUrl, landingUrl, landingCables, cableFacts, nearbyOf, dataAge, landingNote, hopIsGuess, hopDotIsGuess, traceSegStyle, geoVotesNote, geoConfNote, hopDotNote, homeQuery,
  greatCircleMid, backboneEdges, backboneStyle, bundleRoutes, peerNetworks, trunkEdges, trunkStyle, TRUNK_MIN, routesNear, routeRows, sharedStretch, routeTree, treeFind, stretchFacts, ttlText, handoffKind, ispRoutes, ispRouterGraph, ispPaths, addWan, orgOf, tagOrgs, orgClusters, RATE_TAU, rateOf, sumRates, rateText, groupRouters, viaIsp, ispTree, ispTreeSpots, ispLayers, fitScale, slantGap, LABEL_SLANT, wanSpot, ispLinkAlpha, linkPull, nodeAt, hideHops, SHOW_ISP_HOPS, layerKey, layersOpen, toggleLayer, layersToJson, layersFromJson } = require('../../pewpew/static/lib.js');
const { ispEdgeTarget, ispLinkKey, segKey } = require('../../pewpew/static/lib.js');
const { routeHops, lastHopOf, destPkts, networkKind, handoffEvidence, UNLOCATED, isDrawable, isPlaced, routeHostOk, stretchEnds, commonEnd, endText, knownPath, packetPath, routeFog, fogRanges, fogSpan, destRttOf, kmLL, FIBRE_KM_PER_RTT_MS, geoSrcOf, builtAgo, geoSourceInfo, geoVoteRows, geoSourceHtml, trimToLand, nearLL, voteWhen, geoSpread, GEO_AGREE_KM, shortSource, sectionOpen, setSectionOpen, geoSummary, fogDensity, fogAt, seenOrder, sortBySeen } = require('../../pewpew/static/lib.js');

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

test('suggestIssue: only ticked items, two small tables, cells made safe, no times or addresses', () => {
  const { suggestKey, suggestIssue } = require('../../pewpew/static/lib.js');
  const n1 = { kind: 'name', name: 'ashburnbk.example.net', tokens: ['ashburnbk'], asn: 64500, network: 'EXAMPLE-NET Example Networks', size: '1-2%', paths: 3 };
  const n2 = { kind: 'name', name: 'gw.site-12.example.org', tokens: ['site-12'], asn: 0, network: '', size: '', paths: 1 };
  const e1 = { kind: 'entity', asn: 64501, network: 'OTHER-NET', hosts: 12, size: '5-10%', seen_days: 4 };
  const items = [n1, n2, e1], picks = new Map();
  assert.deepEqual(suggestIssue(items, picks), { title: '', body: '', count: 0 });   // default: nothing selected
  picks.set(suggestKey(n1), { on: true, guess: 'Ashburn | "dc"\n<b>x</b>' });
  picks.set(suggestKey(n2), { on: false, guess: 'ignored' });
  picks.set(suggestKey(e1), { on: true, guess: '' });
  const issue = suggestIssue(items, picks);
  assert.equal(issue.count, 2);
  assert.equal(issue.title, 'Identification suggestions (2)');
  assert.match(issue.body, /\| ashburnbk\.example\.net \| ashburnbk \| AS64500 EXAMPLE-NET Example Networks \| Ashburn \\\| "dc" &lt;b&gt;x&lt;\/b&gt; \| 1-2% \|/);
  assert.match(issue.body, /\| AS64501 OTHER-NET \| - \| 5-10% \| 12 \|/);
  assert.doesNotMatch(issue.body, /site-12|ignored|seen|days/);
  assert.equal(issue.body.split('\n').filter((l) => l.startsWith('|')).length, 6);   // two tables: header, rule, one row each
  picks.delete(suggestKey(e1));
  assert.doesNotMatch(suggestIssue(items, picks).body, /Large networks/);
});

test('suggestUrl: prefilled new-issue link, none when the text is too long', () => {
  const { suggestKey, suggestIssue, suggestUrl, SUGGEST_MAX_BODY } = require('../../pewpew/static/lib.js');
  const n = { kind: 'name', name: 'ashburnbk.example.net', tokens: ['ashburnbk'], asn: 64500, network: 'N', size: '' };
  const picks = new Map([[suggestKey(n), { on: true, guess: 'Ashburn' }]]);
  const u = new URL(suggestUrl(suggestIssue([n], picks)));
  assert.equal(u.origin + u.pathname, 'https://github.com/worldwise001/pewpew-map/issues/new');
  assert.equal(u.searchParams.get('title'), 'Identification suggestions (1)');
  assert.match(u.searchParams.get('body'), /Ashburn/);
  assert.equal(suggestUrl(suggestIssue([], picks)), null);
  const many = Array.from({ length: 60 }, (_, i) => ({ ...n, name: 'h' + 'z'.repeat(150) + i + '.example.net', tokens: ['t'.repeat(30)] }));
  const pk = new Map(many.map((x) => [suggestKey(x), { on: true, guess: 'g'.repeat(100) }]));
  const big = suggestIssue(many, pk);
  assert.ok(big.body.length > SUGGEST_MAX_BODY);
  assert.equal(suggestUrl(big), null);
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

test('knownPath: home then every placed hop; never the placeholder; null when nothing was placed', () => {
  const H = [0, 0], A = [1, 1], B = [2, 2];
  assert.deepEqual(knownPath(H, { full: [A, B], path: [A] }), [H, A, B]);   // the full path wins
  assert.deepEqual(knownPath(H, { path: [A, UNLOCATED, B] }), [H, A, B]);
  assert.equal(knownPath(H, { path: [], full: [] }), null);
  assert.equal(knownPath(H, { path: [UNLOCATED] }), null);
  assert.equal(knownPath(H, null), null);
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

test('packetPath: toward the destination as far as is known, gaps bridged, never to an unplaced host or the placeholder', () => {
  const H = [0, 0], A = [10, 10], B = [20, 20], D = [30, 30], host = (ll, extra = {}) => ({ ll, ...extra });
  assert.deepEqual(packetPath(H, { path: [A, B, D] }, host(D)), { pts: [H, A, B, D], kind: 'route' });   // the whole route
  assert.deepEqual(packetPath(H, { path: [A, B] }, host(D)), { pts: [H, A, B, D], kind: 'route' });   // a missing tail is bridged to the destination
  assert.deepEqual(packetPath(H, { path: [A, UNLOCATED, B] }, host(D)).pts, [H, A, B, D]);   // an unplaced hop in the middle is skipped, A to B is a straight segment
  assert.deepEqual(packetPath(H, { path: [] }, host(D)), { pts: [H, D], kind: 'direct' });   // traced, nothing placed
  assert.deepEqual(packetPath(H, null, host(D)), { pts: [H, D], kind: 'direct' });   // never traced: home to the destination
  assert.deepEqual(packetPath(H, { path: [D] }, host(D)), { pts: [H, D], kind: 'direct' });   // the route already ends there: no repeated point
  assert.deepEqual(packetPath(H, { path: [A, B] }, host(D, { unknown: true })), { pts: [H, A, B], kind: 'fade' });   // no place of its own: as far as known, then fade
  assert.equal(packetPath(H, { path: [] }, host(D, { unknown: true })), null);
  assert.equal(packetPath(H, null, host(UNLOCATED)), null); assert.equal(packetPath(H, null, undefined), null);
  for (const r of [packetPath(H, { path: [A, UNLOCATED] }, host(D)), packetPath(H, null, host(D))]) assert.ok(r.pts.slice(1).every(isDrawable));
});

test('fogSpan: a middle gap is all fog, scaled by the hops missing; a tail is sized by latency, else by the hop count, fainter', () => {
  const mid1 = fogSpan({ n: 1 }), mid5 = fogSpan({ n: 5 });
  assert.equal(mid1.frac, 1); assert.ok(mid5.conf > mid1.conf && mid5.conf <= 1); assert.equal(mid1.how, '1 hop did not reply here'); assert.equal(mid5.how, '5 hops did not reply here');
  // a trace that never finishes (hops 9-30 blank): the hop count says 22 missing, but the latency decides
  const never = fogSpan({ n: 22, tail: true, lastRtt: 12, destRtt: 40, lastTtl: 8, km: 5600 });   // 28 ms extra reaches at most 2800 km of the 5600
  assert.equal(never.frac, 0.5); assert.equal(never.conf, 0.9); assert.match(never.how, /^latency suggests ~50% of the path is unseen \(40 ms to the destination, 12 ms at the last hop/);
  assert.equal(fogSpan({ tail: true, lastRtt: 10, destRtt: 400, km: 3000 }).frac, 1);   // the extra time could cover all of it: capped by the distance
  assert.equal(fogSpan({ tail: true, lastRtt: 30, destRtt: 28, km: 3000 }).frac, 0.06);   // no extra time: only a sliver
  const low = fogSpan({ n: 4, tail: true, lastRtt: 12, destRtt: null, lastTtl: 8, km: 5600 });   // no direct latency: the hop count, fainter
  assert.equal(low.frac, 4 / 12); assert.ok(low.conf < never.conf); assert.match(low.how, /^~4 hops missing; no direct latency/);
  assert.equal(fogSpan({ tail: true, lastRtt: null, destRtt: 40, km: 100 }).frac, 0.5);   // last hop's time unknown: half, unsure
  assert.equal(fogSpan({ tail: true, destRtt: 40, lastRtt: 10, km: 0 }).conf, 0.4);   // no distance: cannot use the latency
  assert.equal(FIBRE_KM_PER_RTT_MS, 100);
  assert.ok(Math.abs(kmLL([0, 0], [0, 1]) - 111.2) < 0.5);
  assert.equal(destRttOf({ pingMs: 21 }, null, 'x'), 21);
  assert.equal(destRttOf({}, { hops: [[{ ip: 'x', rtt: 30 }], [{ ip: 'x', rtt: 24 }], [{ ip: 'y', rtt: 5 }]] }, 'x'), 24);   // the destination's own hop in the trace
  assert.equal(destRttOf({}, { hops: [[{ ip: 'y', rtt: 5 }]] }, 'x'), null);
});

test('routeFog: segments bridging hops that did not reply, middle and tail, never to the placeholder', () => {
  const H = [0, 0], A = [10, 10], B = [20, 20], C = [30, 30], D = [40, 40], hp = (ip, ttl, rtt) => [{ ip, ttl, rtt }];
  const v = { path: [A, B, C], hops: [hp('192.0.2.1', 2, 5), [...hp('192.0.2.2', 3, 8), ...hp('192.0.2.3', 4, 9)], hp('192.0.2.4', 8, 20)] };   // hops 5-7 never answered between B and C
  const f = routeFog([H, A, B, C], v, '198.51.100.9');
  assert.deepEqual([...f.keys()], [3]); assert.equal(f.get(3).n, 3); assert.equal(f.get(3).frac, 1);   // the B -> C segment: 3 hops did not reply
  const tail = routeFog([H, A, B, C, D], { ...v, hops: [...v.hops, hp('198.51.100.9', 12, 45)] }, '198.51.100.9', 45);
  assert.deepEqual([...tail.keys()], [3, 4]); assert.equal(tail.get(4).n, 3);   // the missing tail is hops 9-11 up to the destination at 12
  assert.match(tail.get(4).how, /^latency suggests/);   // the destination's round trip is known: size it by latency
  const noRtt = routeFog([H, A, B, C, D], v, '198.51.100.9');
  assert.equal(noRtt.get(4).n, null); assert.equal(noRtt.get(4).conf, 0.4);   // no round trip, no destination hop number: a rough tail
  assert.equal(routeFog([H, A, B], v, 'x').size, 0);   // the first segment leaves home: never fog
  assert.equal(routeFog([H, A, B, UNLOCATED], v, 'x').size, 0);   // nothing to the placeholder
  assert.equal(routeFog([H, A, B, C], { path: [A, B, C], hops: [hp('a', 2), hp('b', 3), hp('c', 4)] }, 'x').size, 0);   // consecutive hop numbers: no gap
  assert.equal(routeFog([H], null, 'x').size, 0);
  assert.deepEqual(fogRanges([H, A, B, C], f, (a, b) => Math.abs(a[0] - b[0])).map((r) => r.map((x) => +x.toFixed(3))), [[0.667, 1]]);
  assert.deepEqual(fogRanges([H, A, B], new Map([[2, { frac: 0.5 }]]), (a, b) => Math.abs(a[0] - b[0])).map((r) => r.map((x) => +x.toFixed(3))), [[0.5, 0.75]]);   // half of the last segment only
  assert.deepEqual(fogRanges([H, A], new Map(), () => 1), []);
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

test('GeoIP section: one row per source, the used one marked, disagreement said, what placed it', () => {
  const D = 86400, km = (a, b) => Math.abs(a[0] - b[0]) * 100;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  assert.equal(builtAgo(0.5 * D), 'built today'); assert.equal(builtAgo(12 * D), 'built 12 days ago'); assert.equal(builtAgo(427 * D), 'built 14 months ago');
  assert.equal(builtAgo(3 * 365 * D), 'built 3 years ago'); assert.equal(builtAgo(null), '');
  assert.deepEqual(geoSourceInfo({ name: 'IPinfo API', kind: 'live', age: 2 * D }), { text: 'IPinfo API \u00b7 live \u00b7 2d ago', tone: 'ok' });
  assert.equal(geoSourceInfo({ name: 'IPinfo API', kind: 'cached-live', age: 7200 }).text, 'IPinfo API \u00b7 cached \u00b7 2h ago');
  assert.deepEqual(geoSourceInfo({ name: 'GeoLite2-City', kind: 'file', age: 427 * D }), { text: 'GeoLite2-City \u00b7 built 14 months ago', tone: 'stale' });
  assert.equal(geoSourceInfo({ name: 'GeoLite2-City', kind: 'file', age: 100 * D }).tone, 'ok');
  assert.deepEqual(geoSourceInfo({ name: 'hints file', kind: 'rule', age: null }), { text: 'hints file', tone: 'ok' });
  assert.equal(geoSourceInfo({ name: 'mystery' }).text, 'mystery');
  assert.equal(geoSrcOf({}), null); assert.equal(geoSrcOf(null), null);
  assert.equal(geoSrcOf({ geo: { geo_src_name: 'X', geo_src_kind: 'file', geo_src_age: 5 } }).name, 'X');
  assert.equal(geoSrcOf({ geo_src_name: 'Y', geo: { geo_src_name: 'X' } }).name, 'Y');
  assert.equal(voteWhen({ kind: 'live', age: 2 * D }), 'live, 2d'); assert.equal(voteWhen({ kind: 'cached-live', age: 10800 }), 'cached, 3h'); assert.equal(voteWhen({ kind: 'file', age: 427 * D }), 'built 14 months ago'); assert.equal(voteWhen({}), '');
  const votes = [{ source: 'GeoLite2-City', kind: 'file', age: 427 * D, lon: 10, lat: 0, city: 'Near', cc: 'XX', radius: 50 }, { source: 'IPinfo API', kind: 'live', age: 2 * D, lon: 0, lat: 0, city: 'Home', cc: 'YY', radius: '', chosen: true },
    { source: 'Other<b>', kind: 'file', age: 10 * D, lon: 40, lat: 0, city: '' }];
  const rows = geoVoteRows(votes, km);
  assert.deepEqual(rows.map((r) => [r.source, r.chosen, r.km]), [['IPinfo API', true, 0], ['GeoLite2-City', false, 1000], ['Other<b>', false, 4000]]);
  assert.equal(rows[0].radius, null); assert.equal(rows[1].radius, 50); assert.equal(rows[1].when, 'built 14 months ago');
  assert.equal(geoSpread(votes, km), 4000); assert.equal(geoSpread([votes[0]], km), 0); assert.equal(geoSpread(null, km), 0); assert.equal(GEO_AGREE_KM, 300);
  assert.equal(geoSourceHtml({}, km, esc), '');   // nothing from the server: no section
  const html = geoSourceHtml({ geo_src_name: 'IPinfo API', geo_src_kind: 'live', geo_src_age: 2 * D, geo_votes: votes }, km, esc);
  assert.match(html, /^<details class="geo-sect" data-sect="geoip"><summary><b>GeoIP<\/b> <span class="note guess">3 sources \u00b7 disagree by 4,000 km<\/span><\/summary>/);   // closed unless asked, the summary says it all
  assert.ok(/^<details class="geo-sect" data-sect="geoip" open>/.test(geoSourceHtml({ geo_src_name: 'X', geo_src_kind: 'live' }, km, esc, true)));
  assert.match(html, /location source: IPinfo API \u00b7 live \u00b7 2d ago/);
  assert.match(html, /<th>Source<\/th><th>Place<\/th><th>Fix<\/th><th>Radius<\/th><th title="distance from the fix that was used, in km">\u0394 used<\/th>/);
  assert.ok(!/<th>answer<\/th>/.test(html));
  assert.match(html, /<tr class="geo-used"><td title="live, 2d">IPinfo API \u00b7 live<div class="note">live, 2d<\/div><\/td><td>Home, YY<\/td><td class="num">0\.00, 0\.00<\/td><td class="num"><\/td><td class="num">used<\/td>/);   // no radius given
  assert.match(html, /<tr class="geo-far"><td title="[^"]*">Other&lt;b&gt;/); assert.match(html, /<td class="num">1,000 km<\/td>/); assert.match(html, /<td class="num">50 km<\/td>/);
  assert.match(html, /databases disagree by 4,000 km/); assert.match(html, /placed by IPinfo API/); assert.ok(!html.includes('<b>Other'));
  assert.match(geoSourceHtml({ geo_src_name: 'IPinfo API', geo_src_kind: 'live', geo_votes: [{ source: 'Dead.mmdb', kind: 'file' }, votes[1]] }, km, esc), /<td><span class="note">no answer<\/span><\/td>/);   // a source with nothing to say
  const stale = geoSourceHtml({ geo_src_name: 'GeoLite2-City', geo_src_kind: 'file', geo_src_age: 427 * D, geo_votes: [votes[0]] }, km, esc);
  assert.match(stale, /old database/); assert.match(stale, /<span class="note guess">GeoLite2 City<\/span>/); assert.ok(!/disagree/.test(stale));
  const rule = geoSourceHtml({ geo: { geo_src_name: 'hostname rule', geo_src_kind: 'rule', geo_votes: [{ ...votes[0], chosen: false }, { ...votes[1], chosen: false }] } }, km, esc);
  assert.match(rule, /placed by hostname rule: the databases above were ignored/); assert.ok(!/class="geo-used"/.test(rule));
  assert.match(geoSourceHtml({ geo_src_name: 'IPinfo API', geo_src_kind: 'live', geo_votes: [votes[1], { ...votes[0], lon: 1 }] }, km, esc), /2 sources \u00b7 agree/);
  assert.ok(!/old database/.test(geoSourceHtml({ geo_src_name: 'IPinfo API', geo_src_kind: 'live', geo_src_age: 5 }, km, esc)));
  // shortened names, the summary, and the open-state memory that survives re-renders
  assert.equal(shortSource({ source: 'GeoLite2-City.mmdb', kind: 'file' }), 'GeoLite2 City'); assert.equal(shortSource({ source: 'IPinfo API', kind: 'cached-live' }), 'IPinfo API \u00b7 cached');
  assert.equal(shortSource({ db: 'ipinfo_lite.mmdb' }), 'ipinfo lite'); assert.equal(shortSource({}), '?');
  assert.deepEqual(geoSummary(null, [votes[1], { ...votes[0], lon: 1 }], km), { text: '2 sources \u00b7 agree', caution: false });
  assert.equal(geoSummary({ name: 'IPinfo API', kind: 'live' }, [], km).text, 'IPinfo API \u00b7 live');
  const mem = {};
  assert.equal(sectionOpen(mem, 'geoip'), false); assert.equal(sectionOpen(mem, 'geoip', true), true);   // never touched: the default
  setSectionOpen(mem, 'geoip', true); assert.equal(sectionOpen(mem, 'geoip'), true);
  assert.equal(sectionOpen(mem, 'geoip', false), true);   // a re-render with another default does not undo the user's choice
  setSectionOpen(mem, 'geoip', false); assert.equal(sectionOpen(mem, 'geoip', true), false);   // closed by the user stays closed
  assert.equal(sectionOpen(null, 'x', true), true); assert.equal(sectionOpen(mem, 'other'), false);
});

test('guard: no packet path ends at UNLOCATED, at 0,0, or fades over open water', () => {
  const H = [-79, 43], A = [-75, 45], B = [2, 48], D = [10, 50], host = (ll, extra = {}) => ({ ll, ...extra }), NULLI = [0, 0], near0 = [0.3, -0.2];
  assert.equal(isDrawable(NULLI), false); assert.equal(isDrawable(near0), false); assert.equal(isDrawable([0, 2]), true); assert.equal(nearLL([0.2, 0.2], [0, 0]), true);
  // each failure mode: a destination at the placeholder, at 0,0, one marked unknown late, hops at the placeholder or 0,0 in the route, no coordinates
  const cases = [
    packetPath(H, { path: [A, B] }, host(UNLOCATED)), packetPath(H, { path: [A, B] }, host(NULLI)), packetPath(H, { path: [A, B] }, host(D, { unknown: true })),
    packetPath(H, { path: [A, NULLI, B, UNLOCATED] }, host(D)), packetPath(H, { full: [NULLI, A], path: [UNLOCATED] }, host(D)),
    packetPath(H, { path: [A, B] }, host(null)), packetPath(H, { path: [UNLOCATED, NULLI] }, host(UNLOCATED, { unknown: true })), packetPath(H, null, host(D)),
  ];
  for (const r of cases) if (r) assert.ok(r.pts.every(isDrawable), JSON.stringify(r));
  for (const i of [0, 1, 5]) assert.deepEqual(cases[i], { pts: [H, A, B], kind: 'fade' });   // no real place for the destination: only as far as the route is known
  assert.deepEqual(cases[2].pts, [H, A, B]); assert.equal(cases[2].kind, 'fade');   // marked unknown late: only as far as the route is known
  assert.deepEqual(cases[3].pts, [H, A, B, D]);   // the bad hops are skipped, the destination is still the real one
  assert.equal(cases[6], null);
  // a random sweep: whatever mix of good and bad points, nothing drawn ends on a bad one
  let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647, pick = () => [[A, B, D, UNLOCATED, NULLI, near0, [NaN, 1], null][Math.floor(rnd() * 8)]];
  for (let i = 0; i < 300; i++) {
    const path = Array.from({ length: Math.floor(rnd() * 5) }, () => pick()[0]).filter(Boolean);
    const r = packetPath(H, { path }, host(pick()[0], { unknown: rnd() < 0.3 }));
    if (r) assert.ok(r.pts.every(isDrawable), JSON.stringify(r));
  }
  // a fading packet is cut back to the last point on land
  const land = (ll) => ll[0] > -80 && ll[0] < -70 || ll[0] > 0;   // two "continents"
  assert.deepEqual(trimToLand([H, A, [-40, 45], [-30, 45]], land), [H, A]);   // the last two points are sea
  assert.deepEqual(trimToLand([H, A, [-40, 45], B], land), [H, A, [-40, 45], B]);   // ends on land: kept whole
  assert.equal(trimToLand([H, [-40, 45]], land), null); assert.equal(trimToLand([H], land), null);
});

test('fogDensity / fogAt: zero at the ends, thickest in the centre, symmetric, the same shape for any stretch', () => {
  assert.equal(fogDensity(0), 0); assert.equal(fogDensity(1), 0); assert.equal(fogDensity(-0.3), 0); assert.equal(fogDensity(1.4), 0); assert.equal(fogDensity(NaN), 0);   // endpoints and outside: none
  assert.equal(fogDensity(0.5), 1);   // the centre is the thickest
  for (const t of [0.02, 0.1, 0.22, 0.3, 0.45]) assert.ok(Math.abs(fogDensity(t) - fogDensity(1 - t)) < 1e-12, `symmetry at ${t}`);
  let prev = 0; for (let t = 0.01; t <= 0.5; t += 0.01) { const d = fogDensity(t); assert.ok(d >= prev - 1e-12 && d <= 1, `monotone up to the centre at ${t}`); prev = d; }
  assert.equal(fogDensity(0.22), 1); assert.equal(fogDensity(0.78), 1); assert.equal(fogDensity(0.4), 1);   // a plateau between the ramps
  assert.ok(fogDensity(0.11) > 0.4 && fogDensity(0.11) < 0.6);   // halfway up the ramp: about half (smoothstep)
  assert.ok(fogDensity(0.05) < 0.15);   // eases in slowly: the line fades out gently
  assert.equal(fogDensity(0.1, 0.5), 0.2 * 0.2 * (3 - 2 * 0.2));   // a wider ramp: all ramp, no plateau
  assert.equal(fogDensity(0.5, 0.9), 1);   // the ramp is capped at half the stretch
  assert.ok(fogDensity(0.01) > 0 && fogDensity(0.99) > 0);   // a very short stretch still has its fade
  // for a packet: the thickest of the fog it is in, 0 outside, matching the drawn fog (ranges as fogRanges gives them)
  const r = [[0.2, 0.6], [0.7, 0.9]];
  assert.equal(fogAt(r, 0.1), 0); assert.equal(fogAt(r, 0.2), 0); assert.equal(fogAt(r, 0.4), 1); assert.equal(fogAt(r, 0.6), 0); assert.equal(fogAt(r, 0.8), 1); assert.equal(fogAt(r, 0.95), 0);
  assert.ok(Math.abs(fogAt(r, 0.25) - fogDensity(0.125)) < 1e-12); assert.equal(fogAt([], 0.5), 0); assert.equal(fogAt(null, 0.5), 0); assert.equal(fogAt([[0.5, 0.5]], 0.5), 0);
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

const HL = require('../../pewpew/static/lib.js');
const hEsc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

test('pctText: sensible rounding, <0.1%, and a dash with no packets', () => {
  assert.equal(HL.pctText(0, 0), '–');
  assert.equal(HL.pctText(0, 1000), '0%');
  assert.equal(HL.pctText(1, 10000), '<0.1%');
  assert.equal(HL.pctText(1, 1000), '0.1%');
  assert.equal(HL.pctText(8, 1000), '0.8%');
  assert.equal(HL.pctText(21, 1000), '2.1%');
  assert.equal(HL.pctText(99, 1000), '9.9%');
  assert.equal(HL.pctText(123, 1000), '12%');
  assert.equal(HL.pctText(1000, 1000), '100%');
});

test('healthTone: thresholds are strictly above the constants', () => {
  assert.equal(HL.healthTone(null), 'none');
  assert.equal(HL.healthTone({ total: 0, errors: 0, warnings: 0 }), 'none');
  assert.equal(HL.healthTone({ total: 1000, errors: 10, warnings: 50 }), 'ok');       // exactly 1% and 5%
  assert.equal(HL.healthTone({ total: 1000, errors: 11, warnings: 0 }), 'err');
  assert.equal(HL.healthTone({ total: 1000, errors: 0, warnings: 51 }), 'warn');
  assert.equal(HL.healthTone({ total: 1000, errors: 11, warnings: 900 }), 'err');      // an error outranks a warning
  assert.deepEqual([HL.HEALTH_WARN_PCT, HL.HEALTH_ERR_PCT], [5, 1]);
});

test('healthChip: the one-line summary', () => {
  assert.equal(HL.healthChip({ total: 1000, errors: 8, warnings: 21 }), '0.8% errors · 2.1% warnings');
  assert.equal(HL.healthChip({ total: 0, errors: 0, warnings: 0 }), 'no packets yet');
  assert.equal(HL.healthChip(undefined), 'no packets yet');
});

const HCLASSES = [{ id: 'tcp_reset', label: 'TCP reset', level: 'error', note: 'n', measurable: true },
  { id: 'dns_error', label: 'DNS failure', level: 'error', note: 'n', measurable: true },
  { id: 'retransmission', label: 'TCP retransmission', level: 'warning', note: 'n', measurable: true },
  { id: 'bad_checksum', label: 'Bad checksum', level: 'error', note: 'off by default', measurable: false }];
const HWIN = { '5m': { total: 100, errors: 1, warnings: 2, classes: { tcp_reset: 1, retransmission: 2 } },
  '1h': { total: 1000, errors: 8, warnings: 21, classes: { tcp_reset: 3, dns_error: 5, retransmission: 21 } },
  all: { total: 5000, errors: 8, warnings: 21, classes: { tcp_reset: 3, dns_error: 5, retransmission: 21 } } };

test('healthRows: seen first by hour count, quiet ones apart, unmeasurable never as zero', () => {
  const r = HL.healthRows(HCLASSES, HWIN);
  assert.deepEqual(r.seen.map((c) => c.id), ['retransmission', 'dns_error', 'tcp_reset']);
  assert.deepEqual(r.quiet, []);
  assert.deepEqual(r.blind.map((c) => c.id), ['bad_checksum']);
  assert.equal(r.seen[0].counts.all, 21);
  const q = HL.healthRows(HCLASSES, { '5m': { total: 1, classes: {} }, '1h': { total: 1, classes: {} }, all: { total: 1, classes: {} } });
  assert.equal(q.seen.length, 0);
  assert.deepEqual(q.quiet.map((c) => c.id), ['tcp_reset', 'dns_error', 'retransmission']);
  assert.deepEqual(HL.healthRows(undefined, HWIN), { seen: [], quiet: [], blind: [] });
});

test('healthSpark: per-minute shares, zero for a quiet minute', () => {
  assert.deepEqual(HL.healthSpark([[60, 100, 2, 10], [120, 0, 0, 0]]), [{ t: 60, e: 2, w: 10 }, { t: 120, e: 0, w: 0 }]);
  assert.deepEqual(HL.healthSpark(undefined), []);
});

test('healthHtml: loading, demo label, not-measurable line, host chips, escaping', () => {
  assert.match(HL.healthHtml(null, hEsc), /loading/);
  const data = { feed: 'tshark', synthetic: true, feed_note: '', classes: HCLASSES, self: { windows: HWIN, series: [] },
    top: [{ ip: '198.51.100.7', packets: 400, errors: 40, warnings: 0 }] };
  const html = HL.healthHtml(data, hEsc, (ip) => `<b>${ip}</b>`);
  assert.match(html, /0\.8% errors · 2\.1% warnings/);
  assert.match(html, /hl-ok/);                                      // 0.8% errors and 2.1% warnings are inside the limits
  assert.match(html, /demo data/);
  assert.match(html, /not measurable from this feed: <span title="off by default">Bad checksum/);
  assert.doesNotMatch(html, /Bad checksum[^<]*<\/td>/);                // not a table row with a 0%
  assert.match(html, /data-node="198\.51\.100\.7"[^>]*>&lt;b&gt;198\.51\.100\.7&lt;\/b&gt; · 10%/);
  const bad = HL.healthHtml({ ...data, synthetic: false, self: { windows: { ...HWIN, '1h': { total: 1000, errors: 50, warnings: 0, classes: {} } }, series: [] } }, hEsc);
  assert.match(bad, /hl-err/);
  assert.doesNotMatch(bad, /demo data/);
  assert.match(HL.healthHtml(data, hEsc, (ip) => ip, false), /<details class="health" data-sect="health">/);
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

test('healthRows / healthHtml: notes follow the real classes, and connections affected is shown', () => {
  const classes = [{ id: 'capture_gap', label: 'Capture gaps', level: 'info', note: 'n', measurable: true },
    { id: 'retransmission', label: 'TCP retransmission', level: 'warning', note: 'n', measurable: true }];
  const win = (flows, bad) => ({ total: 1000, errors: 0, warnings: 10, classes: { capture_gap: 500, retransmission: 10 }, flows, flows_bad: bad });
  const windows = { '5m': win(40, 1), '1h': win(400, 12), all: win(4000, 100) };
  assert.deepEqual(HL.healthRows(classes, windows).seen.map((c) => c.id), ['retransmission', 'capture_gap']);   // fewer packets, but the warning first
  const html = HL.healthHtml({ feed: 'tshark', synthetic: false, classes, self: { windows, series: [] }, top: [] }, hEsc);
  assert.match(html, /connections affected<\/td><td class="num" title="1 of 40 connections">2\.5%<\/td><td class="num" title="12 of 400 connections">3\.0%<\/td><td class="num" title="100 of 4,000 connections">2\.5%/);
  assert.match(html, /<tr class="hl-info"><td title="n">Capture gaps <span class="note">not counted above<\/span>/);
  const none = HL.healthHtml({ feed: 'flow', classes, self: { windows: { '5m': { total: 1, errors: 0, warnings: 0, classes: {} }, '1h': { total: 1, errors: 0, warnings: 0, classes: {} }, all: { total: 1, errors: 0, warnings: 0, classes: {} } }, series: [] }, top: [] }, hEsc);
  assert.doesNotMatch(none, /connections affected/);                  // a server without flow counts shows no such row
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

const { traceHost, traceTarget, traceRows, traceSummary, traceHistoryAdd } = require('../../pewpew/static/lib.js');
test('traceTarget: names and addresses are told apart, a URL is cut to its host, non-public addresses say why', () => {
  assert.deepEqual(traceTarget('Example.com'), { host: 'Example.com', kind: 'name', ok: true, why: '' });
  assert.equal(traceHost('https://user@example.com:8443/a?b#c'), 'example.com');
  assert.equal(traceHost('[2001:db8::1]:443'), '2001:db8::1');
  assert.equal(traceHost('example.com.'), 'example.com');
  assert.equal(traceTarget('1.1.1.1').kind, 'ip4');
  assert.ok(traceTarget('1.1.1.1').ok && traceTarget('2606:4700:4700::1111').ok);
  assert.equal(traceTarget('2606:4700:4700::1111').kind, 'ip6');
  for (const [ip, kind] of [['10.0.0.1', 'private'], ['192.168.1.1', 'private'], ['172.20.0.1', 'private'], ['127.0.0.1', 'loopback'], ['169.254.1.1', 'link-local'],
    ['224.0.0.1', 'multicast'], ['100.64.0.1', 'carrier-grade'], ['::1', 'loopback'], ['fe80::1', 'link-local'], ['fd00::1', 'private'], ['::ffff:10.0.0.1', 'private'],
    ['192.0.2.1', 'private']]) {
    const t = traceTarget(ip);
    assert.equal(t.ok, false, ip);
    assert.ok(t.why.includes(kind) && t.why.includes('only public addresses'), ip + ' ' + t.why);
  }
  assert.equal(traceTarget('172.32.0.1').ok, true);   // just outside 172.16/12
  assert.equal(traceTarget('100.128.0.1').ok, true);   // just outside the CGNAT block
  for (const bad of ['', '   ', 'bad host!', '999.1.1.1', '-x.example', 'a'.repeat(300)]) assert.equal(traceTarget(bad).ok, false, bad);
  assert.equal(traceTarget('bad host!').why, 'that is not a host name or an IP address');
  assert.equal(traceTarget('').why, '');
});
const THOP = (ttl, ip, extra = {}) => ({ ttl, ip, rtt: ip ? ttl * 2.5 : null, geo: ip ? { city: 'Testville', cc: 'XA' } : null, ...extra });
test('traceRows: TTL order, a hop with no reply is a silent row, the location carries its source', () => {
  const rows = traceRows([THOP(3, '203.0.113.3', { asn: 64500, as_name: 'Example Net', how: ['hostname'] }), THOP(1, '198.51.100.1'), THOP(2, '')]);
  assert.deepEqual(rows.map((r) => [r.ttl, r.silent]), [[1, false], [2, true], [3, false]]);
  assert.deepEqual([rows[2].place, rows[2].src, rows[2].asn, rows[2].net, rows[2].rtt], ['Testville, XA', 'hostname', 64500, 'Example Net', 7.5]);
  assert.equal(rows[0].src, 'GeoIP');   // no placement evidence: the database fix
  assert.equal(rows[1].place, '');
  assert.deepEqual(traceRows(null), []);
});
test('traceSummary: hops, last round trip, countries and networks in order, and where it went blind', () => {
  const hops = [THOP(1, '198.51.100.1', { asn: 64500, as_name: 'A' }), THOP(2, ''), THOP(3, ''), THOP(4, '203.0.113.4', { asn: 64501, as_name: 'B', geo: { cc: 'XB' } }),
    THOP(5, '203.0.113.5', { asn: 64501, as_name: 'B' }), THOP(6, '')];
  const s = traceSummary(hops, '203.0.113.9');
  assert.deepEqual([s.hops, s.total, s.rtt, s.reached], [3, 6, 12.5, false]);
  assert.deepEqual(s.countries, ['XA', 'XB']);
  assert.deepEqual(s.nets, [{ asn: '64500', name: 'A' }, { asn: '64501', name: 'B' }]);
  assert.deepEqual(s.blind, { from: 6, n: 1, to: 6, end: true });   // it ends in silence
  const done = traceSummary([...hops.slice(0, 5), THOP(6, '203.0.113.9')], '203.0.113.9');
  assert.equal(done.reached, true);
  assert.deepEqual(done.blind, { from: 2, n: 2, to: 3, end: false });   // the longest gap in the middle
  assert.deepEqual(traceSummary([], 'x'), { hops: 0, total: 0, rtt: null, reached: false, countries: [], nets: [], blind: null });
});
test('traceHistoryAdd: newest first, one per target, capped, input untouched', () => {
  const a = { target: 'a.example' }, b = { target: 'b.example' };
  const l1 = traceHistoryAdd([], a), l2 = traceHistoryAdd(l1, b), l3 = traceHistoryAdd(l2, { target: 'a.example', n: 2 });
  assert.deepEqual(l2.map((e) => e.target), ['b.example', 'a.example']);
  assert.deepEqual(l3, [{ target: 'a.example', n: 2 }, b]);
  assert.equal(l2.length, 2);
  const many = Array.from({ length: 12 }, (_, i) => ({ target: 't' + i })).reduce((l, e) => traceHistoryAdd(l, e), []);
  assert.equal(many.length, 8);
  assert.equal(many[0].target, 't11');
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

test('traceFailure: an old server, no answer, and the server\'s own reason are told apart', () => {
  const { traceFailure } = require('../../pewpew/static/lib.js');
  assert.equal(traceFailure(0, null), 'the server did not answer');
  assert.equal(traceFailure(null, null), 'the server did not answer');
  for (const st of [404, 405, 501]) assert.match(traceFailure(st, null), /older than the page: restart pewpew-map/);
  assert.match(traceFailure(404, { error: 'not found' }), /restart pewpew-map/);   // an old server's own 404 is still an old server
  assert.equal(traceFailure(400, { error: '192.168.1.1 is a private address: only public addresses can be traced here' }), '192.168.1.1 is a private address: only public addresses can be traced here');
  assert.equal(traceFailure(429, { error: 'too many traces started; try again in 2 s' }), 'too many traces started; try again in 2 s');
  assert.equal(traceFailure(429, null), 'too many traces started; try again shortly');
  assert.equal(traceFailure(400, { error: 'x.example does not resolve' }), 'x.example does not resolve');
  assert.equal(traceFailure(500, null), 'the server answered 500');
  assert.equal(traceFailure(403, {}), 'the server refused the request');
});

test('pingSummary and pingText: min, average and loss; each reply as it comes; no reply when all are lost', () => {
  const { pingSummary, pingText } = require('../../pewpew/static/lib.js');
  assert.deepEqual(pingSummary([10, null, 20, 30]), { n: 4, got: 3, min: 10, avg: 20, loss: 25 });
  assert.deepEqual(pingSummary([null, null]), { n: 2, got: 0, min: null, avg: null, loss: 100 });
  assert.deepEqual(pingSummary([]), { n: 0, got: 0, min: null, avg: null, loss: 0 });
  assert.deepEqual(pingSummary(undefined), { n: 0, got: 0, min: null, avg: null, loss: 0 });
  assert.equal(pingText([]), '');
  assert.equal(pingText([12.34]), '12 ms');   // one reply so far, whole ms from ten up
  assert.equal(pingText([1.234, null]), '1.2 \u00b7 - ms');
  assert.equal(pingText([10, 11, null, 13]), '10 \u00b7 11 \u00b7 - \u00b7 13 ms\nmin 10 \u00b7 avg 11 \u00b7 loss 25%');
  assert.equal(pingText([null, null, null, null]), 'no reply');
  assert.equal(pingText([null, null]), '- \u00b7 - ms');   // not all in yet: no verdict
  assert.deepEqual(traceRows([{ ttl: 1, ip: '8.8.8.8', pings: [5] }])[0].pings, [5]);
  assert.deepEqual(traceRows([{ ttl: 1, ip: '8.8.8.8' }])[0].pings, []);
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

test('routeInk: the selected route is pink and every colour in modes.js stays well clear of it', () => {
  const { SELECTED_ROUTE_COLOR, routeInk } = require('../../pewpew/static/lib.js');
  assert.equal(routeInk(true, '#5eead4'), SELECTED_ROUTE_COLOR);
  assert.equal(routeInk(false, '#5eead4'), '#5eead4');
  const src = require('fs').readFileSync(require('path').join(__dirname, '../../pewpew/static/js/modes.js'), 'utf8').split('const PORTS')[0];
  const hexes = [...new Set(src.match(/#[0-9a-fA-F]{6}/g))], rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  assert.ok(hexes.length > 10);
  for (const h of hexes) {   // the colour-by modes, the legend, the encryption and direction keys, the node kinds
    const d = Math.hypot(...rgb(h).map((v, i) => v - rgb(SELECTED_ROUTE_COLOR)[i]));
    assert.ok(d >= 95, `${h} is too close to the selected route colour (${Math.round(d)})`);
  }
  const [r, g, b] = rgb(SELECTED_ROUTE_COLOR);
  assert.ok(r > 200 && b > 120 && g < 80, 'a clear pink: strong red and blue, little green');
});

test('traceFit: the turn and zoom that bring a path into view; none for fewer than two places', () => {
  const { traceFit } = require('../../pewpew/static/lib.js');
  assert.equal(traceFit([]), null);
  assert.equal(traceFit([[1, 2]]), null);
  assert.equal(traceFit([[1, 2], [NaN, 3]]), null);   // an unusable point is left out
  const us = traceFit([[-122.4, 37.8], [-74, 40.7]]);   // San Francisco to New York: the globe turns to the middle of the country
  assert.ok(us.centre[0] < -90 && us.centre[0] > -105 && us.centre[1] > 38 && us.centre[1] < 45);
  assert.ok(Math.abs(us.rot[0] + us.centre[0]) < 1e-9 && us.rot[1] < 0);   // d3 rotates by the negative of the point it centres
  assert.ok(us.gz > 1.5 && us.gz <= 3);
  const near = traceFit([[10, 10], [10.0001, 10]]);   // two places a few metres apart: the zoom stops at the limit
  assert.equal(near.gz, 3);
  assert.equal(traceFit([[10, 10], [10.0001, 10]], 5).gz, 5);
  assert.equal(traceFit([[0, 0], [180, 0]]).gz, 1);   // opposite sides: the whole globe
  const far = traceFit([[-122, 37], [151, -34]]);   // across the Pacific, over the date line: the middle is on the far side, and gz is 1
  assert.ok(far.gz < 1.3);
  assert.ok(Math.abs(Math.abs(far.centre[0]) - 180) < 40);
  const tall = traceFit([[0, 80], [0, 89]]);   // the rotation's latitude stays within the globe's limit
  assert.ok(Math.abs(tall.rot[1]) <= 70);
  // every point lies within the zoomed area: its distance from the middle, as a share of the radius, stays inside the 1.16-radius area
  for (const pts of [[[-122, 37], [-74, 40]], [[2, 48], [13, 52], [30, 59]], [[0, 0], [90, 0]]]) {
    const f = traceFit(pts);
    assert.ok(Math.sin(Math.min(f.spread, Math.PI / 2)) * f.gz <= 1.16 * 0.8 + 1e-9);
  }
});

test('lerpRot: turns the short way round, over the date line too', () => {
  const { lerpRot } = require('../../pewpew/static/lib.js');
  assert.deepEqual(lerpRot([10, 0], [30, 20], 0), [10, 0]);
  assert.deepEqual(lerpRot([10, 0], [30, 20], 1), [30, 20]);
  assert.deepEqual(lerpRot([10, 0], [30, 20], 0.5), [20, 10]);
  assert.equal(lerpRot([170, 0], [-170, 0], 0.5)[0] % 360, 180);   // 20 degrees east across the line, not 340 back
  assert.equal(lerpRot([-170, 0], [170, 0], 0.5)[0], -180);
  for (let i = 0; i <= 10; i++) assert.ok(Math.abs(lerpRot([170, 0], [-170, 0], i / 10)[0] - 170) <= 20 + 1e-9);   // no jump along the way
});

test('traceViewport: the globe sits in what the panel leaves free, beside it or below it', () => {
  const { traceViewport } = require('../../pewpew/static/lib.js');
  const wide = traceViewport(1280, 800, { right: 492, bottom: 700 }, 0);
  assert.ok(wide.cx - wide.r * 1.16 >= 492 + 12 - 1 && wide.cx + wide.r * 1.16 <= 1280 + 1);   // clear of the panel, inside the page
  assert.equal(wide.cx, (504 + 1280) / 2);
  assert.ok(wide.cy - wide.r * 1.16 >= 59 && wide.cy + wide.r * 1.16 <= 800 + 1);
  const narrow = traceViewport(600, 900, { right: 588, bottom: 300 }, 0);   // narrow: the panel is across the top
  assert.equal(narrow.cx, 300);
  assert.ok(narrow.cy - narrow.r * 1.16 >= 300);
  const side = traceViewport(1280, 800, { right: 492, bottom: 700 }, 900);   // a hop panel on the right takes its share too
  assert.equal(side.cx, (504 + 900) / 2);
  assert.equal(traceViewport(1280, 800, null, 0).cx, 640);   // no panel: the page's middle
  assert.ok(traceViewport(100, 100, { right: 90, bottom: 90 }, 0).r > 0);   // never a zero or negative radius
});

test('Trace state: entering gives a clean globe, leaving puts back exactly what was there', () => {
  const { traceSave, traceEnter, traceRestore } = require('../../pewpew/static/lib.js');
  const zt = { globe: { k: 1.4, x: 3, y: 4 }, flat: { k: 2, x: 9, y: 8 }, home: { k: 1, x: 0, y: 0 } };
  const zt0 = JSON.parse(JSON.stringify(zt)), S = { view: 'home', globe: false, gz: 1.4, spin: true, showInfra: true, paused: true, rot: [33, -12], zt, sel: { type: 'host', ip: '192.0.2.1' } };
  const snap = traceSave(S);
  traceEnter(S, [-122.4, 37.8]);
  assert.deepEqual([S.globe, S.spin, S.showInfra, S.gz], [true, false, false, 1]);
  assert.deepEqual(S.rot, [122.4, -37.8]);   // turned to home
  assert.equal(S.paused, true);   // the pause state is the user's: the tool neither sets nor clears it
  S.rot[0] = 99; S.zt.globe = { k: 3, x: 0, y: 0 }; S.gz = 3; S.paused = false;   // the tool moves the camera, the user zooms and unpauses
  traceRestore(S, snap);
  assert.deepEqual([S.globe, S.gz, S.spin, S.showInfra, S.paused], [false, 1.4, true, true, true]);
  assert.deepEqual(S.rot, [33, -12]);
  assert.deepEqual(S.zt, zt0);
  assert.equal(snap.sel, S.sel);   // the selection is handed back for the caller to reselect
  snap.rot[0] = 0; assert.deepEqual(S.rot, [33, -12]);   // the saved copy is not shared with the live one
  traceEnter(S, null); assert.deepEqual(S.rot, [0, -20]);   // no home known: a plain default
  traceEnter(S, [0, 89]); assert.equal(S.rot[1], -70);
});

test('hopSourceBadge: a place a site rule chose is labelled as that, GeoIP wording stays for GeoIP', () => {
  const { hopSourceBadge } = require('../../pewpew/static/lib.js');
  const rule = { geo_conf: 'low', place: { value: { via: 'asn' }, how: ['Example Net sites: nearest of 3 sites to previous hop (Toronto)'] } };
  const b = hopSourceBadge(rule);
  assert.equal(b.text, 'site rule');
  assert.match(b.cls, /\brule\b/);
  assert.match(b.title, /Example Net sites: nearest of 3 sites/);
  assert.equal(hopSourceBadge({ geo_conf: 'low', place: { value: { via: 'geoip' } } }).text, 'GeoIP guess');
  assert.equal(hopSourceBadge({ geo_conf: 'medium', place: { value: { via: 'geoip' } } }).text, 'GeoIP ~');
  assert.equal(hopSourceBadge({ geo_conf: 'low' }).text, 'GeoIP guess');
  assert.equal(hopSourceBadge({ geo_conf: 'high', place: { value: { via: 'asn' } } }), null);
  assert.equal(hopSourceBadge(null), null);
});

test('hop method: only the TCP-found hops are marked; the trace says what the TCP retry came to', () => {
  const { hopMethodTag, hopMethodTip, traceMethodNote, traceRows } = require('../../pewpew/static/lib.js');
  assert.equal(hopMethodTag({ method: 'tcp' }), 'tcp');
  assert.equal(hopMethodTag({ method: 'udp' }), '');   // the default probe is not marked
  assert.equal(hopMethodTag({}), '');   // a trace saved before the method was kept
  assert.equal(hopMethodTag(null), '');
  assert.match(hopMethodTip({ method: 'tcp' }), /TCP-SYN/);
  assert.equal(hopMethodTip({ method: 'udp' }), '');
  assert.deepEqual(traceRows([{ ttl: 1, ip: '8.8.8.8', method: 'tcp' }, { ttl: 2, ip: '' }]).map((r) => r.method), ['tcp', '']);
  assert.equal(traceMethodNote(null), '');
  assert.equal(traceMethodNote({ hops: [] }), '');
  assert.match(traceMethodNote({ method: 'tcp', tcp_port: 443 }), /port 443\) got further/);
  assert.match(traceMethodNote({ method: 'tcp' }), /port 443/);   // the port missing: the first one tried
  assert.match(traceMethodNote({ tried: [{ port: 443 }, { port: 80 }] }), /port 443, 80\) were tried and got no further/);
});

test('fog from the hop estimate: hops between the last answer and the estimate are the unseen share, latency is the fallback', () => {
  const { routeFog, fogSpan } = require('../../pewpew/static/lib.js');
  const H = [0, 0], A = [10, 10], B = [20, 20], C = [30, 30], D = [40, 40], hp = (ip, ttl, rtt) => [{ ip, ttl, rtt }];
  const v = { path: [A, B, C], hops: [hp('192.0.2.1', 2, 5), [...hp('192.0.2.2', 3, 8), ...hp('192.0.2.3', 4, 9)], hp('192.0.2.4', 8, 20)] };   // the last answer is hop 8
  const est = routeFog([H, A, B, C, D], v, '198.51.100.9', null, 14);
  assert.equal(est.get(4).n, 6);   // 14 - 8
  assert.equal(+est.get(4).frac.toFixed(3), 0.429);   // 6 of 14 hops unseen
  assert.equal(est.get(4).conf, 0.7);
  assert.match(est.get(4).how, /^about 6 hops unseen: the packets from this host suggest about 14 hops away, and the trace answered up to hop 8/);
  assert.match(routeFog([H, A, B, C, D], v, '198.51.100.9', 45, 14).get(4).how, /^about 6 hops unseen/);   // the estimate comes before the latency
  assert.match(routeFog([H, A, B, C, D], v, '198.51.100.9', 45, null).get(4).how, /^latency suggests/);   // no estimate: latency as before
  assert.match(routeFog([H, A, B, C, D], v, '198.51.100.9', 45, 8).get(4).how, /^latency suggests/);   // an estimate no further than the last answer says nothing
  assert.match(routeFog([H, A, B, C, D], v, '198.51.100.9', 45, 5).get(4).how, /^latency suggests/);
  assert.equal(routeFog([H, A, B, C, D], v, '198.51.100.9', null, 8).get(4).n, null);   // and without latency: the old rough tail
  const known = routeFog([H, A, B, C, D], { ...v, hops: [...v.hops, hp('198.51.100.9', 12, 45)] }, '198.51.100.9', null, 30);
  assert.equal(known.get(4).n, 3);   // the destination's own hop number is saved: it, not the estimate, sizes the tail
  assert.match(fogSpan({ n: 1, tail: true, lastTtl: 8, est: 9 }).how, /^about 1 hop unseen/);   // singular
  assert.equal(fogSpan({ n: 20, tail: true, lastTtl: 1, est: 40 }).frac, 39 / 40);
  assert.ok(fogSpan({ tail: true, lastTtl: 5, est: 5000 }).frac <= 1);   // never more than all of it
  assert.equal(fogSpan({ n: 2 }).frac, 1);   // a middle gap ignores the estimate
});

test('hop count words and the suspect note: about N hops; a note only when the trace is far from the estimate', () => {
  const { hopsAbout, traceLastTtl, traceSuspect } = require('../../pewpew/static/lib.js');
  assert.equal(hopsAbout(7), 'about 7 hops');
  assert.equal(hopsAbout(1), 'about 1 hop');
  assert.equal(hopsAbout(0), 'about 0 hops');
  assert.equal(hopsAbout(null), '');
  assert.equal(hopsAbout(undefined), '');
  assert.equal(traceLastTtl([{ ip: 'a', ttl: 3 }, { ip: '', ttl: 9 }, { ip: 'b', ttl: 7 }, { ttl: 12 }]), 7);   // silent hops do not count
  assert.equal(traceLastTtl([]), 0);
  assert.equal(traceLastTtl(null), 0);
  assert.equal(traceSuspect(10, 12), '');
  assert.equal(traceSuspect(10, 14), '');   // four apart is still fine
  assert.match(traceSuspect(10, 15), /reached hop 10, but the packets from this host suggest about 15 hops away/);
  assert.match(traceSuspect(30, 8), /hop 30/);
  assert.equal(traceSuspect(0, 8), '');   // nothing answered: no comparison
  assert.equal(traceSuspect(10, null), '');
  assert.equal(traceSuspect(10, 18, 10), '');   // a wider gap
});

test('probable places: an unannounced address shows "probably <city> area", never a precise city', () => {
  const { hopSourceBadge, hopWhere, hopDotNote, PROBABLE_NOTE } = require('../../pewpew/static/lib.js');
  const h = { geo_conf: 'low', geo: { city: 'Toronto', cc: 'CA' },
    place: { value: { via: 'asn', probable: true, radius_km: 40 }, how: ['Example Net sites: probable Toronto metro area (unannounced address), not a precise location'] } };
  assert.equal(hopWhere(h), 'probably Toronto area');
  const b = hopSourceBadge(h);
  assert.equal(b.text, 'probable area');
  assert.match(b.cls, /\bprobable\b/);
  assert.ok(b.title.startsWith(PROBABLE_NOTE));
  assert.match(PROBABLE_NOTE, /probable metro area, not a precise location/);
  assert.equal(hopDotNote([h, h]), PROBABLE_NOTE);
  // an announced site-rule place and a GeoIP place are unchanged
  const ann = { geo_conf: 'low', geo: { city: 'Montreal', cc: 'CA' }, place: { value: { via: 'asn', probable: false }, how: ['x'] } };
  assert.equal(hopWhere(ann), 'Montreal, CA');
  assert.equal(hopSourceBadge(ann).text, 'site rule');
  assert.equal(hopWhere({ geo: { city: 'Paris', cc: 'FR' } }), 'Paris, FR');
  assert.notEqual(hopDotNote([h, ann]), PROBABLE_NOTE);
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

test('fog path width: idle is thin, use fattens it (monotone, clamped), eased frame to frame, bad input is idle', () => {
  const { fogUsageWidth, easeWidth, FOG_W_MIN, FOG_W_MAX } = require('../../pewpew/static/lib.js');
  assert.equal(fogUsageWidth(0, 0), FOG_W_MIN);
  assert.ok(FOG_W_MIN > 0 && FOG_W_MIN < FOG_W_MAX);
  let prev = fogUsageWidth(0, 0);
  for (const pps of [0.1, 1, 5, 20, 80, 200, 300]) { const w = fogUsageWidth(pps, 0); assert.ok(w > prev, 'pps ' + pps); prev = w; }
  prev = fogUsageWidth(0, 0);
  for (const bps of [100, 1e4, 1e5, 1e6, 3e6]) { const w = fogUsageWidth(0, bps); assert.ok(w > prev, 'bps ' + bps); prev = w; }
  assert.equal(fogUsageWidth(1e9, 1e12), FOG_W_MAX);   // clamped at the top
  assert.equal(fogUsageWidth(300, 0), FOG_W_MAX);
  for (const bad of [NaN, -5, null, undefined, Infinity, 'x']) assert.equal(fogUsageWidth(bad, bad), FOG_W_MIN);
  assert.equal(fogUsageWidth(50, 0, 1, 3) > 1 && fogUsageWidth(50, 0, 1, 3) < 3, true);   // own bounds
  assert.equal(easeWidth(null, 1.5, 16), 1.5);   // the first frame starts at the target
  const a = easeWidth(0.5, 1.5, 16), b = easeWidth(a, 1.5, 16);
  assert.ok(a > 0.5 && a < b && b < 1.5);   // eases up, never overshoots
  const c = easeWidth(1.5, 0.5, 16); assert.ok(c < 1.5 && c > 0.5);   // and down
  assert.ok(easeWidth(0.5, 1.5, 100000) < 1.5);   // a stalled frame is capped at one second of easing, not a jump
  assert.equal(easeWidth(0.7, 0.7, 16), 0.7);
  assert.equal(easeWidth(0.7, NaN, 16), 0.7);
  assert.equal(easeWidth(NaN, NaN, 16), FOG_W_MIN);
  assert.equal(easeWidth(0.5, 1.5, 0), 0.5);
});

test('Trace tool: only its own hop dots answer the pointer, tooltips stay in the window', () => {
  const { TRACE_LAYERS, liveHitAllowed, placeTip, traceHopTipHtml } = require('../../pewpew/static/lib.js');
  assert.deepEqual(TRACE_LAYERS, ['tracehop']);
  for (const t of ['host', 'cluster', 'route', 'hop', 'flow', 'ix', 'fac', 'landing', 'backbone', 'home', 'internet', 'ispnode', 'isplink', 'switch', 'fog', 'packet']) {
    assert.equal(liveHitAllowed(t, true), false, t + ' is not live in Trace');
    assert.equal(liveHitAllowed(t, false), true, t + ' is live outside it');
  }
  assert.equal(liveHitAllowed('tracehop', true), true);
  const vw = 1000, vh = 700, w = 300, h = 80;
  assert.deepEqual(placeTip(100, 100, w, h, vw, vh), { left: 114, top: 114 });   // room: below right of the pointer
  assert.equal(placeTip(900, 100, w, h, vw, vh).left, 900 - 14 - w);   // near the right edge: flips left
  assert.equal(placeTip(100, 650, w, h, vw, vh).top, 650 - 14 - h);   // near the bottom: flips up
  for (const [x, y] of [[0, 0], [999, 699], [500, 350], [990, 10], [10, 690]]) {
    const p = placeTip(x, y, w, h, vw, vh); assert.ok(p.left >= 8 && p.left + w <= vw - 8 && p.top >= 8 && p.top + h <= vh - 8, `${x},${y}`);
  }
  const p = placeTip(5, 5, 2000, 900, vw, vh); assert.deepEqual([p.left, p.top], [8, 8]);   // bigger than the window: pinned to the corner, never negative
  const esc = (s) => String(s).replace(/</g, '&lt;');
  const tip = traceHopTipHtml([{ ip: '203.0.113.9', name: 'r1.example.net', ttl: 4, asn: 64500, city: 'Chicago', cc: 'US' }, { ip: '203.0.113.10', ttl: 6 }], [-87.6, 41.9], esc);
  assert.match(tip, /<b>Chicago, US<\/b> · traceroute hop · TTL 4–6/);
  assert.match(tip, /r1\.example\.net · AS64500/);
  assert.match(traceHopTipHtml([{ ip: '203.0.113.9' }], [-87.65, 41.88], esc), /<b>41\.9, -87\.7<\/b>/);   // no city: the place as numbers
  assert.match(traceHopTipHtml([], [1, 2], esc), /traceroute hop/);
  assert.match(traceHopTipHtml(null, [1, 2], esc), /<b>2\.0, 1\.0<\/b>/);
});

test('legend: shown in the Internet and Home views, hidden in This machine and while the Trace tool is open', () => {
  const { legendShown, LEGEND_VIEWS } = require('../../pewpew/static/lib.js');
  assert.equal(legendShown('global', false), true);
  assert.equal(legendShown('home', false), true);
  assert.equal(legendShown('machine', false), false);
  assert.equal(legendShown('global', true), false);   // the Trace tool, which sits on the Internet view
  assert.equal(legendShown('nonsense', false), false);
  assert.deepEqual(Object.keys(LEGEND_VIEWS).sort(), ['global', 'home', 'machine']);
});
