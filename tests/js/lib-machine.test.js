'use strict';
// Tests for the helpers in pewpew/static/lib-machine.js (run with: node --test tests/js, no dependencies). Fixtures use documentation IP ranges only.
const test = require('node:test');
const assert = require('node:assert/strict');
const {  } = require('../../pewpew/static/lib.js');

const label = (h) => h.label || h.hostname || h.names[0];
const NYC = [-74, 40.7], CHI = [-87.6, 41.9], DAL = [-96.8, 32.8];

// ---- trunk edges (shape taken from live saved routes: first placed hop at ttl 8+, a busy Cleveland-Chicago pair on one network)
const CLE = [-81.7, 41.5], BOS = [-71.1, 42.4];
const TH = (ip, asn, ttl) => ({ ip, asn, as_name: 'Net' + asn, ttl });
// origin-side point, then the trunk pair, then a destination-side point: a trunk sits in the middle
const route = (i, dasn, tail = 5, asn = 174) => [`203.0.113.${i}`, { dasn, tail,
  path: [BOS, CLE, CHI, DAL], hops: [[TH('192.0.2.1', asn, 7)], [TH('192.0.2.2', asn, 9)], [TH('192.0.2.3', asn, 10)], [TH('192.0.2.4', asn, 12)]] }];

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

const HL = require('../../pewpew/static/lib.js');
const hEsc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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
