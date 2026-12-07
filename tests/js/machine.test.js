'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { protoCategory, shareSplit, protoSplit, encSplit, topN, appTotals, rateBetween, ringPush, sparkPoints, healthPps, statSnapshot } = require('../../pewpew/static/lib.js');

test('protoCategory: the six categories', () => {
  assert.equal(protoCategory('TLSv1.3'), 'tls');
  assert.equal(protoCategory('QUIC'), 'quic');
  assert.equal(protoCategory('HTTP2'), 'http');
  assert.equal(protoCategory('mDNS'), 'dns');
  assert.equal(protoCategory('SSHv2'), 'ssh');
  assert.equal(protoCategory('ARP'), 'other');
  assert.equal(protoCategory(''), 'other');
});

test('protoSplit: sums per category, shares add to 100, biggest first, empty ones dropped', () => {
  const s = protoSplit([['TCP', 50], ['TLSv1.2', 30], ['TLSv1.3', 10], ['DNS', 10]]);
  assert.deepEqual(s.map((x) => [x.id, x.n]), [['other', 50], ['tls', 40], ['dns', 10]]);
  assert.equal(Math.round(s.reduce((a, x) => a + x.pct, 0)), 100);
  assert.equal(s[0].pct, 50);
  assert.deepEqual(protoSplit([]), []);
  assert.deepEqual(protoSplit(null), []);
});

test('encSplit: encrypted vs plain, zero parts dropped, all zero is empty', () => {
  const s = encSplit({ enc: 75, plain: 25, ctl: 0, unk: 0 });
  assert.deepEqual(s.map((x) => [x.label, x.pct]), [['encrypted', 75], ['plaintext', 25]]);
  assert.deepEqual(encSplit({}), []);
});

test('shareSplit: no division by zero', () => {
  assert.deepEqual(shareSplit([['a', 'A', 0]]), []);
});

test('topN: biggest first, stable on ties, capped', () => {
  assert.deepEqual(topN([['a', 1], ['b', 5], ['c', 5], ['d', 3]], 3), [['b', 5], ['c', 5], ['d', 3]]);
  assert.deepEqual(topN([], 3), []);
  assert.deepEqual(topN([{ n: 2 }, { n: 9 }], 1, (r) => r.n), [{ n: 9 }]);
});

test('appTotals: programs summed over the listed hosts', () => {
  const through = { a: { apps: [{ name: 'claude', count: 10 }, { name: 'curl', count: 1 }] }, b: { apps: [{ name: 'claude', count: 5 }] }, c: {} };
  assert.deepEqual(appTotals(through, ['a', 'b', 'c', 'zz']), [['claude', 15], ['curl', 1]]);
  assert.deepEqual(appTotals({}, ['a']), []);
});

test('rateBetween, ringPush, healthPps', () => {
  assert.equal(rateBetween(100, 300, 2), 100);
  assert.equal(rateBetween(300, 100, 2), 0);   // a counter that went back
  assert.equal(rateBetween(1, 2, 0), 0);
  assert.deepEqual(ringPush([1, 2, 3], 4, 3), [2, 3, 4]);
  assert.deepEqual(healthPps([[0, 120, 0, 0], [60, 0, 0, 0]]), [2, 0]);
});

test('sparkPoints: scaled into the box, a quiet line stays low, one point sits at the right', () => {
  const p = sparkPoints([0, 5, 10], 100, 50);
  assert.deepEqual(p.map((x) => x[0]), [0, 50, 100]);
  assert.equal(p[2][1], 2);      // the biggest value touches the top padding
  assert.equal(p[0][1], 48);     // zero sits on the bottom padding
  const q = sparkPoints([1, 1], 100, 50, 100);   // floorMax: a tiny signal does not fill the box
  assert.ok(q[0][1] > 40);
  assert.deepEqual(sparkPoints([], 100, 50), []);
  assert.equal(sparkPoints([3], 100, 50)[0][0], 100);
});

test('statSnapshot: the one reading behind the top bar and the This machine view', () => {
  const s = statSnapshot({ pkts: 1000, bytes: 50000 }, { pkts: 1200, bytes: 150000, hosts: 42 }, 2);
  assert.deepEqual(s, { pkts: 1200, bytes: 150000, hosts: 42, pps: 100, bps: 400000 });
  // a counter that went backwards (server restarted) is a zero rate, not a negative one
  const r = statSnapshot({ pkts: 5000, bytes: 9e6 }, { pkts: 10, bytes: 20, hosts: 1 }, 1);
  assert.equal(r.pps, 0); assert.equal(r.bps, 0);
});
