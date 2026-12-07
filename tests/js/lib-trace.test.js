'use strict';
// Tests for the helpers in pewpew/static/lib-trace.js (run with: node --test tests/js, no dependencies). Fixtures use documentation IP ranges only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { traceSegStyle, traceHost, traceTarget, traceRows, traceSummary, traceHistoryAdd } = require('../../pewpew/static/lib.js');

const km = ([a, b], [c, d]) => Math.hypot(a - c, b - d) * 111;   // flat stand-in for great-circle

test('traceSegStyle: solid between observed hops, dashed next to a guessed one, scaled by zoom', () => {
  const lo = { geo_conf: 'low' }, hi = { geo_conf: 'high' };
  assert.deepEqual(traceSegStyle(hi, hi, 2), { dash: [] });
  assert.deepEqual(traceSegStyle(null, { ip: 'x', ttl: '★' }, 1), { dash: [] });
  assert.deepEqual(traceSegStyle(hi, lo, 2), { dash: [2, 1.5] });
  assert.deepEqual(traceSegStyle(lo, null, 1), { dash: [4, 3] });
});
const flat = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * 111;   // fake km, fine for the test
const NYC = [-74, 40.7], CHI = [-87.6, 41.9], DAL = [-96.8, 32.8];

// ---- trunk edges (shape taken from live saved routes: first placed hop at ttl 8+, a busy Cleveland-Chicago pair on one network)
const CLE = [-81.7, 41.5], BOS = [-71.1, 42.4];
const TH = (ip, asn, ttl) => ({ ip, asn, as_name: 'Net' + asn, ttl });
// origin-side point, then the trunk pair, then a destination-side point: a trunk sits in the middle
const route = (i, dasn, tail = 5, asn = 174) => [`203.0.113.${i}`, { dasn, tail,
  path: [BOS, CLE, CHI, DAL], hops: [[TH('192.0.2.1', asn, 7)], [TH('192.0.2.2', asn, 9)], [TH('192.0.2.3', asn, 10)], [TH('192.0.2.4', asn, 12)]] }];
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

test('hop method: only the TCP-found hops are marked; the trace says what the TCP retry came to', () => {
  const { hopMethodTag, hopMethodTip, traceMethodNote, traceRows } = require('../../pewpew/static/lib.js');
  assert.equal(hopMethodTag({ method: 'tcp' }), 'tcp');
  assert.equal(hopMethodTag({ method: 'udp' }), '');   // the default probe is not marked
  assert.equal(hopMethodTag({}), '');   // a trace saved before the method was kept
  assert.equal(hopMethodTag(null), '');
  assert.match(hopMethodTip({ method: 'tcp' }), /TCP SYN/);
  assert.equal(hopMethodTip({ method: 'udp' }), '');
  assert.deepEqual(traceRows([{ ttl: 1, ip: '8.8.8.8', method: 'tcp' }, { ttl: 2, ip: '' }]).map((r) => r.method), ['tcp', '']);
  assert.equal(traceMethodNote(null), '');
  assert.equal(traceMethodNote({ hops: [] }), '');
  assert.match(traceMethodNote({ method: 'tcp', tcp_port: 443 }), /port 443\) reached further/);
  assert.match(traceMethodNote({ method: 'tcp' }), /port 443/);   // the port missing: the first one tried
  assert.match(traceMethodNote({ tried: [{ port: 443 }, { port: 80 }] }), /port 443, 80\) tried, no further/);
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
  assert.match(traceSuspect(10, 15), /reached hop 10; received TTL suggests about 15 hops/);
  assert.match(traceSuspect(30, 8), /hop 30/);
  assert.equal(traceSuspect(0, 8), '');   // nothing answered: no comparison
  assert.equal(traceSuspect(10, null), '');
  assert.equal(traceSuspect(10, 18, 10), '');   // a wider gap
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
  assert.match(tip, /<b>Chicago, US<\/b> · TTL 4–6/);
  assert.match(tip, /r1\.example\.net · AS64500 \+1/);
  assert.doesNotMatch(tip, /click/);
  assert.match(traceHopTipHtml([{ ip: '203.0.113.9' }], [-87.65, 41.88], esc), /<b>41\.9, -87\.7<\/b>/);   // no city: the place as numbers
  assert.match(traceHopTipHtml([], [1, 2], esc), /· hop$/);
  assert.match(traceHopTipHtml(null, [1, 2], esc), /<b>2\.0, 1\.0<\/b>/);
});

test('hoverKey names the node a click opens, not a line', () => {
  const { hoverKey } = require('../../pewpew/static/lib.js');
  assert.equal(hoverKey(null), '');
  assert.equal(hoverKey({ type: 'host', ip: '203.0.113.9' }), 'host:203.0.113.9');
  assert.equal(hoverKey({ type: 'host', ip: '192.0.2.5', dev: 'aa' }), 'n:aa');   // the Home graph's nodes
  assert.equal(hoverKey({ type: 'ispnode', id: 'x' }), 'n:x');
  assert.equal(hoverKey({ type: 'ispnode', id: 'wan' }), '');   // WAN is not clickable
  assert.equal(hoverKey({ type: 'internet' }), 'n:internet');
  assert.equal(hoverKey({ type: 'cluster', key: '1.0,2.0' }), 'cluster:1.0,2.0');
  assert.equal(hoverKey({ type: 'tracehop', i: 3 }), 'tracehop:3');
  assert.equal(hoverKey({ type: 'route', ip: 'x' }), '');   // a line is not a node
  assert.equal(hoverKey({ type: 'flow' }), '');
});

test('tooltips are short: network names, the placement mark, three lines for a hop', () => {
  const { shortNet, asnShort, placeMark, hopTipHtml, tipHtml } = require('../../pewpew/static/lib.js');
  assert.equal(shortNet('EXAMPLE - Example Transit Ltd, US'), 'Example Transit');
  assert.equal(shortNet('Example CDN, Inc.'), 'Example CDN');
  assert.ok(shortNet('A very long network name that goes on and on').length <= 22);
  assert.equal(asnShort(64500, 'Example Transit LLC'), 'AS64500 Example Transit');
  assert.equal(asnShort(null, 'x'), '');
  const key = (x) => placeMark(x).key;
  assert.equal(key({ via: 'ix' }), 'confirmed');
  assert.equal(key({ locBy: 'hostname' }), 'confirmed');
  assert.equal(key({ locBy: 'cloud' }), 'confirmed');
  assert.equal(key({ geo_conf: 'high' }), 'confirmed');
  assert.equal(key({ geo_conf: 'medium' }), 'database');
  assert.equal(key({ locBy: 'geoip', geo: { lat: 1, lon: 2 } }), 'database');
  assert.equal(key({ locBy: 'ipinfo' }), 'database');
  assert.equal(key({ geo_conf: 'low' }), 'doubtful');
  assert.equal(key({ via: 'ix', pingBad: true }), 'doubtful');
  assert.equal(key({ locBy: 'geoip', geo: { radius: 1000, lat: 1 } }), 'doubtful');
  assert.equal(key({ geo_conf: 'low', place: { value: { probable: true, via: 'geoip' } } }), 'probable');
  assert.equal(key({ locBy: 'pop' }), 'nofixed');
  assert.equal(key({ anycast: true, unplaced: true }), 'nofixed');
  assert.equal(key({ via: 'unplaced' }), 'unplaced');
  assert.equal(new Set(placeMark.all.map((m) => m.symbol)).size, placeMark.all.length);
  for (const m of placeMark.all) assert.ok(m.label && m.explanation);
  assert.match(placeMark.html(placeMark({ via: 'ix' })), /title="confirmed: .*" aria-label="confirmed"/);
  const tip = hopTipHtml([{ ip: '198.51.100.7', asn: 64500, as_name: 'Example Transit', geo_conf: 'medium' }], 'Chicago, US', 'hop', ['1 host'], (x) => x);
  assert.equal(tip.split('<br>').length, 3);
  assert.match(tip, /198\.51\.100\.7 · AS64500 Example Transit/);
  assert.match(tip, />🌐<\/span> GeoIP · 1 host/);
  assert.equal(tipHtml('<b>x</b>', '', null), '<b>x</b>');
});
