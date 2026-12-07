'use strict';
// Tests for the helpers in pewpew/static/lib-geo.js (run with: node --test tests/js, no dependencies). Fixtures use documentation IP ranges only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { hopIxsOf, cablesNearOf, GEO_GUESS_NOTE, hopIsGuess, hopDotIsGuess, geoVotesNote, geoConfNote, homeQuery, hopDotNote, landingCables,
  cableFacts, nearbyOf, landingNote, landingVisible, landingRadius, cableUrl, landingUrl, unflipFeature, coordsHtml, panelHtml, greatCircleMid,
  UNLOCATED, knownPath, isDrawable, packetPath, fogSpan, destRttOf, kmLL, FIBRE_KM_PER_RTT_MS, geoSrcOf, builtAgo, geoSourceInfo, geoVoteRows,
  geoSourceHtml, voteWhen, geoSpread, GEO_AGREE_KM, shortSource, sectionOpen, setSectionOpen, geoSummary, trimToLand, nearLL } = require('../../pewpew/static/lib.js');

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

test('coordsHtml prints latitude, longitude; panelHtml shows `at`', () => {
  assert.match(coordsHtml([-74.171, 40.742]), />40\.74, -74\.17</);
  assert.equal(coordsHtml(null), '');
  assert.equal(coordsHtml([undefined, 3]), '');
  assert.match(panelHtml({ title: 't', at: [10, 20] }, String), /class="sub coords"[^>]*>20\.00, 10\.00</);
});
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

// ---- trunk edges (shape taken from live saved routes: first placed hop at ttl 8+, a busy Cleveland-Chicago pair on one network)
const CLE = [-81.7, 41.5], BOS = [-71.1, 42.4];
const TH = (ip, asn, ttl) => ({ ip, asn, as_name: 'Net' + asn, ttl });
// origin-side point, then the trunk pair, then a destination-side point: a trunk sits in the middle
const route = (i, dasn, tail = 5, asn = 174) => [`203.0.113.${i}`, { dasn, tail,
  path: [BOS, CLE, CHI, DAL], hops: [[TH('192.0.2.1', asn, 7)], [TH('192.0.2.2', asn, 9)], [TH('192.0.2.3', asn, 10)], [TH('192.0.2.4', asn, 12)]] }];

test('locSource: a placement sentence boiled down to its source', () => {
  const { locSource, airportCodes } = require('../../pewpew/static/lib.js');
  assert.equal(locSource('name: New York (hint: Hurricane Electric site code)'), 'hint');
  assert.equal(locSource('name: New York (IATA code)'), 'IATA code');
  assert.equal(locSource('GeoIP: Toronto ±20 km, matches name'), 'GeoIP');
  assert.equal(locSource('IX: DE-CIX Frankfurt'), 'exchange');
  assert.equal(locSource('record placed by ipinfo'), 'ipinfo');
  assert.equal(locSource('record placed by geoip'), 'GeoIP');
  assert.equal(locSource(''), 'unplaced');
  assert.deepEqual(airportCodes(['Chicago', -87.6, 41.9, 'ORD', 'KORD']), ['ORD', 'KORD']);
  assert.deepEqual(airportCodes(['London', 0, 51, 'LHR', '']), ['LHR']);
  assert.deepEqual(airportCodes(undefined), []);
});

test('knownPath: home then every placed hop; never the placeholder; null when nothing was placed', () => {
  const H = [0, 0], A = [1, 1], B = [2, 2];
  assert.deepEqual(knownPath(H, { full: [A, B], path: [A] }), [H, A, B]);   // the full path wins
  assert.deepEqual(knownPath(H, { path: [A, UNLOCATED, B] }), [H, A, B]);
  assert.equal(knownPath(H, { path: [], full: [] }), null);
  assert.equal(knownPath(H, { path: [UNLOCATED] }), null);
  assert.equal(knownPath(H, null), null);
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

test('hopSourceBadge: one "guess" tag, with how the place was chosen in its title', () => {
  const { hopSourceBadge } = require('../../pewpew/static/lib.js');
  const rule = { geo_conf: 'low', place: { value: { via: 'asn' }, how: ['Example Net sites: nearest of 3 sites to previous hop (Toronto)'] } };
  const b = hopSourceBadge(rule);
  assert.equal(b.text, 'guess');
  assert.match(b.title, /Example Net sites: nearest of 3 sites/);
  assert.equal(hopSourceBadge({ geo_conf: 'low', place: { value: { via: 'geoip' } } }).text, 'guess');
  assert.equal(hopSourceBadge({ geo_conf: 'medium', place: { value: { via: 'geoip' } } }).text, 'guess');
  assert.equal(hopSourceBadge({ geo_conf: 'low' }).text, 'guess');
  assert.equal(hopSourceBadge({ geo_conf: 'high', place: { value: { via: 'asn' } } }), null);
  assert.equal(hopSourceBadge(null), null);
});

test('probable places: an unannounced address shows "probably <city> area", never a precise city', () => {
  const { hopSourceBadge, hopWhere, hopDotNote, PROBABLE_NOTE } = require('../../pewpew/static/lib.js');
  const h = { geo_conf: 'low', geo: { city: 'Toronto', cc: 'CA' },
    place: { value: { via: 'asn', probable: true, radius_km: 40 }, how: ['Example Net sites: probable Toronto metro area (unannounced address), not a precise location'] } };
  assert.equal(hopWhere(h), 'probably Toronto area');
  const b = hopSourceBadge(h);
  assert.equal(b.text, 'probable area');
  assert.ok(b.title.startsWith(PROBABLE_NOTE));
  assert.match(PROBABLE_NOTE, /probable metro area, not a precise location/);
  assert.equal(hopDotNote([h, h]), PROBABLE_NOTE);
  // an announced site-rule place and a GeoIP place are unchanged
  const ann = { geo_conf: 'low', geo: { city: 'Montreal', cc: 'CA' }, place: { value: { via: 'asn', probable: false }, how: ['x'] } };
  assert.equal(hopWhere(ann), 'Montreal, CA');
  assert.equal(hopSourceBadge(ann).text, 'guess');
  assert.equal(hopWhere({ geo: { city: 'Paris', cc: 'FR' } }), 'Paris, FR');
  assert.notEqual(hopDotNote([h, ann]), PROBABLE_NOTE);
});

test('dotNoteTag: a short tag with the sentence as its title', () => {
  const { dotNoteTag, geoConfNote, PROBABLE_NOTE } = require('../../pewpew/static/lib.js');
  assert.equal(dotNoteTag(''), null);
  assert.deepEqual(dotNoteTag(PROBABLE_NOTE), { text: 'probable area', title: PROBABLE_NOTE });
  assert.deepEqual(dotNoteTag(geoConfNote('medium')), { text: 'guess', title: geoConfNote('medium') });
});
