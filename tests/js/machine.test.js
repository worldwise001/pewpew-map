'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { protoCategory, shareSplit, protoSplit, encSplit, topN, appTotals, rateBetween, ringPush, sparkPoints, healthPps, statSnapshot, statText, OTHER_FOLD_ABOVE, shareText, HEALTH_COLORS, sparkAt, sparkTip, healthHtml, protoName, protoNames, foldTail, protoColor, protoBreakdown, talkerRows, talkerText, WINDOW_MS, CHART_BUCKET_MS, barSpan, mergeSeries, timeX, timePoints, bucketMeans, ratchetMax } = require('../../pewpew/static/lib.js');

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

test('timeX: a fixed window, now at the right edge, WINDOW_MS ago at the left', () => {
  const now = 10_000_000, w = 600;
  assert.equal(timeX(now, now, w), 600);
  assert.equal(timeX(now - WINDOW_MS, now, w), 0);
  assert.equal(timeX(now - WINDOW_MS / 2, now, w), 300);
  assert.equal(timeX(now + 5000, now, w), 600);           // never right of the edge
  // a pure function of (t, now): the same sample glides left as now grows
  assert.ok(timeX(now - 1000, now + 60000, w) < timeX(now - 1000, now, w));
});

test('timePoints: only the window, placed by timestamp (a young session fills the right only)', () => {
  const now = 100 * 3600_000, w = 900, h = 50;
  const pts = timePoints([[now - 2 * WINDOW_MS, 9], [now - WINDOW_MS - 1, 9], [now - 60000, 5], [now, 10]], now, w, h, 10);
  assert.equal(pts.length, 2);                              // the two older than the window are dropped
  assert.equal(pts[1][0], 900);
  assert.ok(Math.abs(pts[0][0] - 840) < 1e-9);              // one minute = 60 px at 900 px for 15 minutes
  assert.equal(pts[1][1], 2);                               // the max fills the box down to the pad
  const young = timePoints([[now - 120000, 1], [now, 1]], now, w, h, 1);
  assert.ok(young[0][0] >= 780);                             // two minutes of data: nothing on the left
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

test('the window is one constant: 15 minutes, in 10 s buckets', () => {
  assert.equal(WINDOW_MS, 15 * 60000);
  assert.equal(CHART_BUCKET_MS, 10000);
});

test('barSpan: a minute bar on the fixed axis, clipped to the box', () => {
  const now = 50 * 60000, w = 900;
  assert.deepEqual(barSpan(now - 60000, 60000, now, w), { x: 840, width: 60 });
  assert.deepEqual(barSpan(now - WINDOW_MS, 60000, now, w), { x: 0, width: 60 });
  assert.deepEqual(barSpan(now - WINDOW_MS - 30000, 60000, now, w), { x: 0, width: 30 });   // half off the left edge
  assert.equal(barSpan(now - WINDOW_MS - 120000, 60000, now, w).width, 0);
});

test('mergeSeries: older per-minute points fill what the finer points do not cover', () => {
  const older = [[0, 1], [60000, 2], [120000, 3]], newer = [[125000, 9], [135000, 8]];
  assert.deepEqual(mergeSeries(older, newer), [[0, 1], [60000, 2], [125000, 9], [135000, 8]]);
  assert.deepEqual(mergeSeries(older, []), older);
});

test('talkerRows: sent and received per peer, sortable', () => {
  const peers = [['a', 1000], ['b', 600], ['c', 50]], out = { a: 100, b: 500, c: 70 };   // c: sent more than the total (clamped)
  const rows = talkerRows(peers, out);
  assert.deepEqual(rows.map((r) => [r.ip, r.out, r.in]), [['a', 100, 900], ['b', 500, 100], ['c', 50, 0]]);
  assert.equal(rows[0].outPct, 10);
  assert.deepEqual(talkerRows(peers, out, 'out').map((r) => r.ip), ['b', 'a', 'c']);
  assert.deepEqual(talkerRows(peers, out, 'in').map((r) => r.ip), ['a', 'b', 'c']);
  assert.deepEqual(talkerRows(peers, out, 'nonsense').map((r) => r.ip), ['a', 'b', 'c']);   // an unknown sort is by total
  assert.equal(talkerRows(peers, out, 'total', 2).length, 2);
  assert.deepEqual(talkerRows(peers, undefined).map((r) => r.out), [0, 0, 0]);               // an older server: nothing known as sent
  assert.deepEqual(talkerRows(undefined, {}), []);
});

test('talkerText: arrows and the view\'s byte formatter', () => {
  const fmt = (b) => b + ' B';
  assert.deepEqual(talkerText({ out: 12, in: 340 }, fmt), { up: '↑ 12 B', down: '↓ 340 B' });
});

const tailPct = (rows) => { const o = rows.find((r) => r.id === 'other'); return o ? o.pct : 0; };
const mk = (...ns) => ns.map((n, i) => ({ label: 'p' + i, n }));

test('foldTail: the tail folded into other stays at or under 10%', () => {
  const rows = foldTail(mk(50, 20, 10, 8, 5, 4, 3), 10);   // total 100: tail 3+4+5 = 12 > 10, so 5 is named; 3+4 = 7 folds
  assert.deepEqual(rows.map((r) => r.label), ['p0', 'p1', 'p2', 'p3', 'p4', 'other']);
  assert.equal(rows.at(-1).n, 7);
  assert.deepEqual(rows.at(-1).members, ['p5', 'p6']);
  assert.ok(tailPct(rows) <= 10);
  assert.ok(Math.abs(rows.reduce((a, r) => a + r.pct, 0) - 100) < 1e-9);
});

test('foldTail: exactly 10% still folds (at or under)', () => {
  const rows = foldTail(mk(90, 6, 4), 10);
  assert.deepEqual(rows.map((r) => r.label), ['p0', 'other']);
  assert.equal(tailPct(rows), 10);
  const over = foldTail(mk(89, 6, 5), 10);   // 6 + 5 = 11 > 10: only the 5 folds, and a tail of one is just named
  assert.deepEqual(over.map((r) => r.label), ['p0', 'p1', 'p2']);
});

test('foldTail: a single small protocol is named, not hidden in other; all-named and empty cases', () => {
  assert.deepEqual(foldTail(mk(95, 5), 10).map((r) => r.label), ['p0', 'p1']);
  assert.equal(foldTail(mk(50, 50), 10).some((r) => r.id === 'other'), false);
  assert.deepEqual(foldTail([]), []);
  assert.deepEqual(foldTail(undefined), []);
  assert.deepEqual(foldTail([{ label: 'x', n: 0 }]), []);
});

test('foldTail: ties keep label order', () => {
  const named = foldTail([{ label: 'b', n: 30 }, { label: 'a', n: 30 }, { label: 'c', n: 40 }]);
  assert.deepEqual(named.map((r) => r.label), ['c', 'a', 'b']);
  const folded = foldTail([{ label: 'b', n: 1 }, { label: 'a', n: 1 }, { label: 'big', n: 98 }], 10);   // 1% + 1% fits under 10%
  assert.deepEqual(folded.map((r) => r.label), ['big', 'other']);
  assert.deepEqual(folded[1].members, ['a', 'b']);   // members in the same order as the rows
});

test('protoName / protoNames: versions merged, bare TCP and UDP named by port', () => {
  assert.equal(protoName('TLSv1.3'), 'TLS'); assert.equal(protoName('TLSv1.2'), 'TLS'); assert.equal(protoName('SSHv2'), 'SSH'); assert.equal(protoName('HTTP2'), 'HTTP');
  assert.equal(protoName('mDNS'), 'mDNS'); assert.equal(protoName('DTLSv1.2'), 'DTLSv1.2'); assert.equal(protoName(undefined), '?');
  const names = new Map(protoNames([['TLSv1.3', 10], ['TLSv1.2', 5], ['TCP', 30], ['UDP', 8], ['QUIC', 7]], [['tcp/8443', 20], ['udp/51820', 6]]));
  assert.equal(names.get('TLS'), 15);
  assert.equal(names.get('tcp/8443'), 20); assert.equal(names.get('udp/51820'), 6);
  assert.equal(names.get('TCP/UDP, other ports'), 12);   // 38 bare packets, 26 of them with a known port
  assert.equal(names.has('TCP'), false);
  assert.deepEqual(protoNames([['TCP', 3]], undefined), [['TCP/UDP, other ports', 3]]);   // an older server: no ports to name
});

test('protoBreakdown: every protocol is shown, none folded; colours are stable', () => {
  assert.equal(OTHER_FOLD_ABOVE, 0);   // never fold by default
  const protos = [['TLSv1.3', 500], ['QUIC', 200], ['DNS', 100], ['TCP', 120], ['ARP', 40], ['NTP', 25], ['SSDP', 15], ['IGMPv3', 1]];
  const gen = [['tcp/8443', 100], ['tcp/9000', 15], ['tcp/9001', 5]];
  const rows = protoBreakdown(protos, gen);
  assert.equal(rows.some((r) => r.id === 'other'), false);
  assert.deepEqual(rows.map((r) => r.label), ['TLS', 'QUIC', 'DNS', 'tcp/8443', 'ARP', 'NTP', 'SSDP', 'tcp/9000', 'tcp/9001', 'IGMPv3']);   // biggest first, all there
  assert.ok(Math.abs(rows.reduce((a, r) => a + r.pct, 0) - 100) < 1e-9);
  const again = protoBreakdown(protos.slice().reverse(), gen.slice().reverse());
  assert.deepEqual(again.map((r) => [r.label, r.color]), rows.map((r) => [r.label, r.color]));   // same order and colours whatever the input order
  assert.equal(protoColor('TLS'), protoColor('TLS')); assert.equal(protoColor('tcp/8443'), protoColor('tcp/8443'));
  assert.notEqual(protoColor('tcp/8443'), protoColor('udp/51820'));
  assert.deepEqual(protoBreakdown([], []), []);
  assert.deepEqual(protoBreakdown(undefined, undefined), []);
  assert.equal(protoBreakdown([['A', 1]], []).length, 1);
});

test('protoBreakdown: a tiny share stays a row with its exact figure; folding only if asked', () => {
  const rows = protoBreakdown([['TLS', 100000], ['ESP', 1]], []);
  const esp = rows.find((r) => r.label === 'ESP');
  assert.ok(esp && esp.pct > 0 && esp.pct < 0.1);
  assert.equal(shareText(esp.pct), '<0.1%');
  assert.equal(rows.length, 2);
  assert.ok(protoBreakdown([['A', 90], ['B', 5], ['C', 5]], [], 10).some((r) => r.id === 'other'));   // opting in still folds
});

test('shareText: slivers, one decimal, whole percents', () => {
  assert.equal(shareText(0), '0.0%'); assert.equal(shareText(0.04), '<0.1%'); assert.equal(shareText(0.1), '0.1%');
  assert.equal(shareText(9.94), '9.9%'); assert.equal(shareText(27.4), '27%'); assert.equal(shareText(100), '100%');
});

test('sparkAt: the minute under the pointer on the fixed axis', () => {
  const now = 100 * 60000 + 30000, w = 900, series = [[98 * 60, 600, 6, 30], [99 * 60, 0, 0, 0], [100 * 60, 120, 0, 12]];
  assert.equal(sparkAt(series, now, w, 900).t, 100 * 60);                 // the right edge is now: the current minute
  assert.equal(sparkAt(series, now, w, 900 - 60 - 30).t, 99 * 60);        // one minute and a half before: the minute before
  assert.equal(sparkAt(series, now, w, 900 - 150).t, 98 * 60);
  assert.equal(sparkAt(series, now, w, 0), null);                         // before the first minute we have
  assert.equal(sparkAt([], now, w, 10), null);
});

test('sparkTip: minute, error and warning shares with their counts', () => {
  const timeText = (t) => 'T' + t;
  assert.equal(sparkTip({ t: 5880, total: 600, errors: 6, warnings: 30 }, timeText), 'T5880: errors 1.0% (6), warnings 5.0% (30) of 600 packets');
  assert.equal(sparkTip({ t: 5940, total: 0, errors: 0, warnings: 0 }, timeText), 'T5940: no packets');
  assert.equal(sparkTip(null, timeText), '');
});

test('the Health legend names both colours and the axis, from the shared constants', () => {
  const data = { self: { windows: { '5m': { total: 10, errors: 0, warnings: 0, flows: 0 }, '1h': { total: 10, errors: 0, warnings: 0, flows: 0 }, all: { total: 10, errors: 0, warnings: 0 } }, series: [] }, classes: [], top: [] };
  const html = healthHtml(data, (x) => String(x));
  assert.match(html, new RegExp(`background:${HEALTH_COLORS.err}"></i>errors`));
  assert.match(html, new RegExp(`background:${HEALTH_COLORS.warn}"></i>warnings`));
  assert.match(html, /share of packets that minute/);
  assert.notEqual(HEALTH_COLORS.err, HEALTH_COLORS.warn);
});
