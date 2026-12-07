'use strict';
// Tests for the helpers in pewpew/static/lib-fog.js (run with: node --test tests/js, no dependencies). Fixtures use documentation IP ranges only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { UNLOCATED, routeFog, fogRanges, fogDensity, fogAt, fogSpan } = require('../../pewpew/static/lib.js');

const H = (ip, asn, extra = {}) => ({ ip, asn, as_name: 'Net' + asn, ...extra });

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
