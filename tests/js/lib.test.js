'use strict';
// Run with `node --test` (no dependencies). Fixtures use documentation IP ranges only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { coordsHtml, panelHtml, unflipFeature, orderBadges, zs, deviceNaming, hopIxsOf, cablesNearOf, placeOrder, createPanelNav,
  GEO_GUESS_NOTE, landingVisible, landingRadius, cableUrl, landingUrl, landingCables, cableFacts, nearbyOf, dataAge, landingNote, hopIsGuess, hopDotIsGuess, traceSegStyle, geoVotesNote, geoConfNote, hopDotNote, homeQuery } = require('../../pewpew/static/lib.js');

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
