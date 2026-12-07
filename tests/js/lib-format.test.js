'use strict';
// Tests for the helpers in pewpew/static/lib-format.js (run with: node --test tests/js, no dependencies). Fixtures use documentation IP ranges only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { zs, dataAge, stretchFacts, ttlText, RATE_TAU, rateOf, sumRates, rateText, useLoaded } = require('../../pewpew/static/lib.js');

test('zs: sqrt growth up to 40x, then linear (constant on-screen size)', () => {
  assert.equal(zs(1), 1);
  assert.equal(zs(4), 2);
  assert.equal(zs(40), Math.sqrt(40));
  assert.equal(zs(80), Math.sqrt(40) * 2);
  assert.ok(Math.abs(zs(40.0001) - zs(40)) < 1e-4);   // continuous at the knee
});

test('dataAge: days, stale limit, never fetched', () => {
  const now = 1_000_000_000;
  assert.deepEqual(dataAge(now - 100, now, 7), { text: 'fetched today', stale: false });
  assert.deepEqual(dataAge(now - 86400, now, 7), { text: 'fetched 1 day ago', stale: false });
  assert.deepEqual(dataAge(now - 8 * 86400, now, 7), { text: 'fetched 8 days ago', stale: true });
  assert.deepEqual(dataAge(null, now, 7), { text: 'not fetched yet', stale: true });
  assert.equal(dataAge(now + 500, now, 7).stale, false);   // clock skew never makes data "negative"
});
const H = (ip, asn, extra = {}) => ({ ip, asn, as_name: 'Net' + asn, ...extra });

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

test('agoShort: seconds, minutes, hours, days', () => {
  const { agoShort } = require('../../pewpew/static/lib.js');
  assert.deepEqual([0, 1, 30, 120, 3600, 7200, 200000].map(agoShort), ['just now', 'just now', '30s ago', '2m ago', '60m ago', '2h ago', '2d ago']);
  assert.equal(agoShort(null), 'just now');
  assert.equal(agoShort(-5), 'just now');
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

const HL = require('../../pewpew/static/lib.js');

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

test('useLoaded: a failed load calls failed; an error in the code that uses the data is logged as itself and never calls failed', async () => {
  const seen = [], logs = [];
  const failed = () => seen.push('failed'), log = (msg, e) => logs.push([msg, e instanceof Error]);
  await useLoaded(Promise.resolve(7), (v) => seen.push(v), failed, 'map', log);
  assert.deepEqual([seen, logs], [[7], []]);
  await useLoaded(Promise.reject(new Error('404')), (v) => seen.push(v), failed, 'map', log);
  assert.deepEqual([seen, logs], [[7, 'failed'], []]);
  await useLoaded(Promise.resolve(1), () => { throw new ReferenceError('cablesGeo is not defined'); }, failed, 'world map (110m)', log);
  assert.deepEqual(seen, [7, 'failed'], 'a runtime error is not a failed load');
  assert.deepEqual(logs, [['world map (110m): cablesGeo is not defined', true]]);
  await useLoaded(Promise.reject(new Error('offline')), () => {});   // no failed handler: a failed optional download stays quiet
});

test('destPkts: no packet count when there are none', () => {
  const { destPkts } = require('../../pewpew/static/lib.js');
  assert.equal(destPkts(36, 5394), '36 dest \u00b7 5,394 pkts');
  assert.equal(destPkts(2, 0), '2 dest');
  assert.equal(destPkts(2), '2 dest');
});
