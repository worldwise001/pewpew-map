'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { protoCategory, shareSplit, protoSplit, encSplit, topN, appTotals, rateBetween, ringPush, sparkPoints, healthPps, statSnapshot, statText, CHART_SPAN, timeX, timePoints, bucketMeans, ratchetMax } = require('../../pewpew/static/lib.js');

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

test('headline numbers: the view shows exactly the text of the top bar for the same snapshot', () => {
  const fmt = (b) => (b >= 1e6 ? (b / 1e6).toFixed(1) + ' Mb' : b >= 1e3 ? (b / 1e3).toFixed(1) + ' Kb' : Math.round(b) + ' b');
  for (const [prev, cur, dt] of [[{ pkts: 0, bytes: 0 }, { pkts: 1234567, bytes: 98765432, hosts: 1234 }, 1.003], [{ pkts: 10, bytes: 100 }, { pkts: 10, bytes: 100, hosts: 0 }, 1], [{ pkts: 5, bytes: 9 }, { pkts: 96, bytes: 20491, hosts: 242 }, 0.95]]) {
    const snap = statSnapshot(prev, cur, dt);
    const bar = statText(snap, fmt);                       // events.js: what #st-pps, #st-bps, #st-hosts get
    const view = statText(snap, fmt);                      // view-machine.js: what #mm-pps, #mm-bps, #mm-hosts get
    assert.deepEqual(view, bar);
    assert.equal(bar.pps, Math.round(snap.pps).toLocaleString());
    assert.equal(bar.hosts, cur.hosts.toLocaleString());
  }
});

test('headline numbers: both pages build them with statText and nothing else', () => {
  const fs = require('node:fs');
  const ev = fs.readFileSync(__dirname + '/../../pewpew/static/js/events.js', 'utf8'), vm = fs.readFileSync(__dirname + '/../../pewpew/static/js/view-machine.js', 'utf8');
  assert.match(ev, /statText\(snap, fmtBits\)/);
  assert.match(vm, /statText\(sn, fmtBits\)/);
  assert.doesNotMatch(vm, /#mm-(pps|bps|hosts)'\)\.textContent = (?!txt)/);   // no second formatting path in the view
});

test('timeX: a fixed hour, now at the right edge, an hour ago at the left', () => {
  const now = 10_000_000, w = 600;
  assert.equal(timeX(now, now, w), 600);
  assert.equal(timeX(now - CHART_SPAN, now, w), 0);
  assert.equal(timeX(now - CHART_SPAN / 2, now, w), 300);
  assert.equal(timeX(now + 5000, now, w), 600);           // never right of the edge
  // a pure function of (t, now): the same sample glides left as now grows
  assert.ok(timeX(now - 1000, now + 60000, w) < timeX(now - 1000, now, w));
});

test('timePoints: only the last hour, placed by timestamp (a young session fills the right only)', () => {
  const now = 100 * 3600_000, w = 360, h = 50;
  const pts = timePoints([[now - 2 * CHART_SPAN, 9], [now - CHART_SPAN - 1, 9], [now - 60000, 5], [now, 10]], now, w, h, 10);
  assert.equal(pts.length, 2);                              // the two older than an hour are dropped
  assert.equal(pts[1][0], 360);
  assert.ok(Math.abs(pts[0][0] - 354) < 1e-9);              // one minute = 6 px at 360 px an hour
  assert.equal(pts[1][1], 2);                               // the max fills the box down to the pad
  const young = timePoints([[now - 120000, 1], [now, 1]], now, w, h, 1);
  assert.ok(young[0][0] > 340);                             // two minutes of data: nothing on the left
  assert.deepEqual(timePoints([], now, w, h, 1), []);
});

test('bucketMeans: one mean per fixed minute, stamped mid-bucket', () => {
  const m = 60000;
  assert.deepEqual(bucketMeans([[5 * m + 1000, 10], [5 * m + 9000, 30], [6 * m, 4]], m), [[5 * m + 30000, 20], [6 * m + 30000, 4]]);
  assert.deepEqual(bucketMeans([], m), []);
});

test('ratchetMax: up at once, down slowly, never below the floor', () => {
  assert.equal(ratchetMax(10, 50, 5), 50);
  const down = ratchetMax(50, 10, 5);
  assert.ok(down < 50 && down > 40);
  assert.equal(ratchetMax(0, 0, 5), 5);
  assert.equal(ratchetMax(6, 0, 5, 1), 5);
});
