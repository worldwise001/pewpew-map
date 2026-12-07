'use strict';
// Place links and what belongs to a place (run with: node --test tests/js). Fixtures use documentation IP ranges only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { placeLinkHtml, atPlace, placeMembers, placeRoutes, hopWhereHtml, endText, panelHtml, paneHeaderHtml, nodeSummary } = require('../../pewpew/static/lib.js');
const esc = (x) => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const TORONTO = [-79.38, 43.65], OTTAWA = [-75.7, 45.42], LONDON = [-0.13, 51.51], LONDON_ON = [-81.25, 42.98];

test('placeLinkHtml: a city with a position is a link; its text can differ', () => {
  const h = placeLinkHtml('Toronto', 'CA', TORONTO, esc);
  assert.match(h, /^<span class="place-link" data-place="Toronto" data-cc="CA" data-at="-79\.38,43\.65" title="show Toronto, Canada on the map">Toronto, CA<\/span>$/);
  assert.match(placeLinkHtml('Toronto', 'CA', TORONTO, esc, 'Toronto'), />Toronto<\/span>$/);
});

test('placeLinkHtml: no city or no position stays plain text', () => {
  assert.equal(placeLinkHtml('', 'CA', TORONTO, esc), 'CA');                       // country only
  assert.equal(placeLinkHtml('Toronto', 'CA', null, esc), 'Toronto, CA');
  assert.equal(placeLinkHtml('Toronto', 'CA', [null, null], esc), 'Toronto, CA');
  assert.equal(placeLinkHtml('Toronto', 'CA', [0, 0], esc), 'Toronto, CA');        // what a missing coordinate becomes
  assert.equal(placeLinkHtml('', '', null, esc, 'no single place'), 'no single place');
  assert.equal(placeLinkHtml(undefined, undefined, undefined, esc), '');
});

test('placeLinkHtml: every value is escaped', () => {
  const h = placeLinkHtml('<b>"x', '"c', TORONTO, esc, '<i>');
  assert.doesNotMatch(h, /<b>|<i>/);
  assert.match(h, /data-place="&lt;b>&quot;x" data-cc="&quot;c"/);
  assert.equal(placeLinkHtml('', '', null, esc, '<i>'), '&lt;i>');
});

test('atPlace: same name and country, accents aside; two cities of one name stay apart', () => {
  assert.ok(atPlace({ city: 'Montréal', cc: 'CA' }, { city: 'montreal', cc: 'ca' }));
  assert.ok(atPlace({ city: 'São Paulo/SP', cc: 'BR' }, { city: 'São Paulo', cc: 'BR' }));   // an exchange's city carries its state
  assert.ok(atPlace({ city: 'London', cc: 'GB', ll: LONDON }, { city: 'London', ll: LONDON }));
  assert.ok(!atPlace({ city: 'London', cc: 'GB', ll: LONDON }, { city: 'London', cc: 'CA', ll: LONDON_ON }));
  assert.ok(!atPlace({ city: 'London', ll: LONDON }, { city: 'London', ll: LONDON_ON }));
  assert.ok(!atPlace({ city: 'Toronto', ll: TORONTO }, { city: 'Ottawa', ll: TORONTO }));
  assert.ok(atPlace({ city: 'Toronto', ll: TORONTO }, { ll: [-79.4, 43.7] }));     // no name: by position
  assert.ok(!atPlace({ city: 'Toronto', ll: TORONTO }, { ll: OTTAWA }));
});

test('placeMembers: placed remote hosts, busiest first, and routers; not the LAN, unknown places or the destination hop', () => {
  const host = (ip, over) => [ip, { ip, ll: TORONTO, geo: { city: 'Toronto', cc: 'CA' }, act: 0, ...over }];
  const hosts = new Map([host('192.0.2.1'), host('192.0.2.2', { act: 3 }), host('192.0.2.3', { unknown: true }), host('192.0.2.4', { local: true }),
    host('192.0.2.5', { geo: { city: 'Ottawa' }, ll: OTTAWA }), host('192.0.2.6', { pop: { city: 'Toronto' }, geo: {} })]);
  const hopDots = new Map([['t', { ll: TORONTO, routers: new Map([['198.51.100.2', { ip: '198.51.100.2', city: 'Toronto', cc: 'CA', ttl: 4 }],
    ['198.51.100.1', { ip: '198.51.100.1', city: 'Toronto', cc: 'CA', ttl: 2 }], ['192.0.2.1', { ip: '192.0.2.1', city: 'Toronto', dest: true }]]) }],
  ['o', { ll: OTTAWA, routers: new Map([['203.0.113.1', { ip: '203.0.113.1', city: 'Ottawa' }]]) }]]);
  const m = placeMembers({ city: 'Toronto', cc: 'CA', ll: TORONTO }, hosts, hopDots, (h) => !h.local);
  assert.deepEqual(m.hosts.map((h) => h.ip), ['192.0.2.2', '192.0.2.1', '192.0.2.6']);
  assert.deepEqual(m.routers.map((r) => r.ip), ['198.51.100.1', '198.51.100.2']);
});

test('placeRoutes: routes with a hop there, newest first, and how many of the hops are GeoIP guesses', () => {
  const hop = (ip, city, over) => ({ ip, city, cc: 'CA', ...over });
  const routes = new Map([
    ['192.0.2.1', { at: 1, path: [OTTAWA, TORONTO], hops: [[hop('198.51.100.1', 'Ottawa')], [hop('198.51.100.2', 'Toronto', { geo_conf: 'low' })]] }],
    ['192.0.2.2', { at: 2, path: [TORONTO], hops: [[hop('198.51.100.2', 'Toronto', { geo_conf: 'low' }), hop('198.51.100.3', 'Toronto')]] }],
    ['192.0.2.3', { at: 3, path: [OTTAWA], hops: [[hop('198.51.100.1', 'Ottawa')]] }]]);
  assert.deepEqual(placeRoutes({ city: 'Toronto', cc: 'CA', ll: TORONTO }, routes), { dests: ['192.0.2.2', '192.0.2.1'], hops: 2, guesses: 1 });
  assert.deepEqual(placeRoutes({ city: 'Paris' }, routes), { dests: [], hops: 0, guesses: 0 });
});

test('hopWhereHtml: the city is the link, "probably ... area" stays outside it', () => {
  const geo = { city: 'Toronto', cc: 'CA', lat: 43.65, lon: -79.38 };
  assert.match(hopWhereHtml({ geo }, esc), />Toronto, CA<\/span>$/);
  assert.match(hopWhereHtml({ geo, place: { value: { probable: true } } }, esc), /^probably <span class="place-link"[^>]*>Toronto<\/span> area$/);
  assert.equal(hopWhereHtml({ geo: { cc: 'CA' } }, esc), 'CA');
  assert.equal(hopWhereHtml({}, esc), '');
});

test('endText: the text form is unchanged, and a pane can link its city', () => {
  const x = { asn: 64501, as_name: 'Transit <Alpha>', ip: '192.0.2.7', city: 'Toronto', cc: 'CA', ttl: 6 };
  assert.equal(endText(x), 'Transit <Alpha> (AS64501) · 192.0.2.7 · Toronto, hop 6');
  const h = endText(x, esc, (e) => placeLinkHtml(e.city, e.cc, TORONTO, esc, e.city));
  assert.match(h, /^Transit &lt;Alpha> \(AS64501\) · 192\.0\.2\.7 · <span class="place-link"[^>]*>Toronto<\/span>, hop 6$/);
});

test('headings and summary rows take the linked form in place of the text', () => {
  const link = placeLinkHtml('Toronto', 'CA', TORONTO, esc);
  const html = panelHtml({ title: 'Toronto, CA', titleHtml: link, sub: 'x', subHtml: link, sections: [{ h: 'Beyond Toronto', hHtml: 'Beyond ' + link }] }, esc);
  assert.equal(html.split('class="place-link"').length - 1, 3);
  const head = paneHeaderHtml({ title: 'Toronto, CA', titleHtml: link, sub: 'Toronto, CA', subHtml: link }, esc);
  assert.match(head, /<h2 class="pt" title="Toronto, CA · Toronto, CA"><span class="place-link"/);
  assert.match(head, /<span class="sub" title="Toronto, CA"><span class="place-link"/);
  const rows = nodeSummary({ ip: '192.0.2.1', remote: true, where: 'Toronto, CA', whereHtml: link, how: [], paths: 0, rtts: [] }, esc);
  assert.ok(rows.find((r) => r[0] === 'location')[1].startsWith('<span class="place-link"'));
});

const { groupByAsn, cityAirports, cityExchanges } = require('../../pewpew/static/lib.js');

test('groupByAsn: one group per network with its hosts and routers, largest first, no ASN last, guesses counted', () => {
  const h = (ip, asn, coarse) => ({ ip, asn: asn ? { asn, name: 'Example ' + asn } : null, coarse });
  const r = (ip, asn, over) => ({ ip, asn, as_name: asn ? 'Example ' + asn : 'EXAMPLE-ACCESS', ...over });
  const g = groupByAsn([h('192.0.2.1', 64501), h('192.0.2.2', null, true)], [r('198.51.100.1', 64500, { geo_conf: 'low' }), r('198.51.100.2', 64500), r('198.51.100.3', null)]);
  assert.deepEqual(g.map((x) => [x.asn, x.name, x.hosts.length, x.routers.length, x.guesses]),
    [[64500, 'Example 64500', 0, 2, 1], [64501, 'Example 64501', 1, 0, 0], [null, '', 1, 1, 1]]);
  assert.deepEqual(groupByAsn([], []), []);
});

test('cityAirports and cityExchanges: only the city asked for, exchanges busiest first', () => {
  const cities = [['London', -0.13, 51.51, 'LHR', '', 'GB'], ['London', -81.25, 42.98, 'YXU', 'CYXU', 'CA'], ['Toronto', -79.38, 43.65, 'YYZ', 'CYYZ', 'CA']];
  assert.deepEqual(cityAirports({ city: 'London', cc: 'CA', ll: LONDON_ON }, cities), [{ iata: 'YXU', icao: 'CYXU' }]);
  assert.deepEqual(cityAirports({ city: 'Ottawa', ll: OTTAWA }, cities), []);
  const ix = (name, city, nets, lon, lat) => ({ name, city, cc: 'CA', nets, lon, lat });
  const ixps = [ix('A-IX', 'Toronto/ON', 5, ...TORONTO), ix('B-IX', 'Ottawa', 9, ...OTTAWA), ix('C-IX', 'Toronto', 30, ...TORONTO)];
  assert.deepEqual(cityExchanges({ city: 'Toronto', cc: 'CA', ll: TORONTO }, ixps).map(({ x, i }) => [x.name, i]), [['C-IX', 2], ['A-IX', 0]]);
  assert.deepEqual(cityExchanges({ city: 'Toronto' }, null), []);
});

test('topRoutes: traffic now first, then recent, then stale, however many packets the stale one has', () => {
  const { topRoutes } = require('../../pewpew/static/lib.js');
  const now = 1e7, h = (ago, packets, rwP = 0) => ({ seen: now - ago * 1000, inb: packets, outb: 0, rwP, rwB: rwP * 100 });
  const hosts = new Map([['stale', h(1800, 99999)], ['recent', h(60, 5)], ['busier', h(200, 50)], ['live', h(1, 3, 10)], ['faster', h(2, 1, 20)], ['tie', h(30, 5)]]);
  const rows = topRoutes(['stale', 'recent', 'busier', 'live', 'tie', 'gone'], ['faster', 'live'], hosts, now);
  assert.deepEqual(rows.map((r) => r.ip), ['faster', 'live', 'busier', 'tie', 'recent', 'stale']);
  assert.deepEqual(rows.map((r) => r.ends), [true, true, false, false, false, false]);
  assert.deepEqual(topRoutes(['live'], [], hosts, now, () => false), []);
});

test('city pane rows: a name that spells its address, a long one cut, and what a group of hosts shares', () => {
  const { nameHasIp, shortHost, sharedHostFacts } = require('../../pewpew/static/lib.js');
  assert.ok(nameHasIp('ec2-192-0-2-7.us-east-2.compute.example.com', '192.0.2.7'));
  assert.ok(nameHasIp('7.2.0.192.rev.example.net', '192.0.2.7'));
  assert.ok(!nameHasIp('ec2-192-0-2-77.compute.example.com', '192.0.2.7'));
  assert.ok(!nameHasIp('app.example.com', '2001:db8::7'));
  assert.equal(shortHost('app.example.com'), 'app.example.com');
  const long = 'ec2-192-0-2-7.us-east-2.compute.example.com';
  assert.equal(shortHost(long).length, 36);
  assert.ok(shortHost(long).startsWith('ec2-192-0-2-7') && shortHost(long).endsWith('.example.com'));
  const row = (where, n, app) => ({ where, ports: [[443, n, 'enc']], apps: app ? [{ name: app, count: 1 }] : [] });
  const f = sharedHostFacts([row('cloud', 2, 'Slack'), row('cloud', 3, 'Slack Helper')]);
  assert.deepEqual([f.where, f.ports, f.apps.length], ['cloud', [[443, 5, 'enc']], 2]);
  const g = sharedHostFacts([row('cloud', 2, 'Slack'), row('GeoIP', 3)]);
  assert.deepEqual([g.where, g.apps, g.ports.length], [null, null, 1]);
  assert.deepEqual(sharedHostFacts([row('cloud', 2)]), { where: null, ports: null, apps: null });
});

test('typicalOf: the median of the hosts that have a value', () => {
  const { typicalOf } = require('../../pewpew/static/lib.js');
  assert.deepEqual(typicalOf([12, undefined, 8, null, 30]), { median: 12, n: 3 });
  assert.deepEqual(typicalOf([4, 10]), { median: 7, n: 2 });
  assert.equal(typicalOf([null, undefined]), null);
});

test('cityNeighbours: the cities one step away, with the network on each side and gaps marked', () => {
  const { cityNeighbours } = require('../../pewpew/static/lib.js');
  const hop = (ttl, city, ll, asn, over) => ({ ip: `192.0.2.${ttl}`, ttl, city, cc: 'CA', asn, as_name: 'Example ' + asn, ...over, ll });
  const route = (...hops) => ({ hops: hops.map((h) => [h]), path: hops.map((h) => h.ll) });
  const T = [-79.38, 43.65], O = [-75.7, 45.42], M = [-73.57, 45.5];
  const routes = new Map([
    ['a', route(hop(1, 'Ottawa', O, 64500), hop(2, 'Toronto', T, 64501), hop(3, 'Toronto', T, 64501), hop(4, 'Montreal', M, 64501))],
    ['b', route(hop(1, 'Ottawa', O, 64500), hop(2, 'Toronto', T, 64501))],
    ['c', route(hop(1, 'Toronto', T, 64501), hop(4, 'Montreal', M, 64502, { geo_conf: 'low' }))],
  ]);
  const got = cityNeighbours({ city: 'Toronto', cc: 'CA', ll: T }, routes);
  assert.deepEqual(got.map((c) => [c.city, c.n]), [['Montreal', 2], ['Ottawa', 2]]);
  assert.deepEqual(got[1].links.map((l) => [l.near.asn, l.far.asn, l.n, l.missing, l.guess]), [[64501, 64500, 2, false, false]]);
  assert.deepEqual(got[0].links.map((l) => [l.near.asn, l.far.asn, l.missing, l.guess]), [[64501, 64501, false, false], [64501, 64502, true, true]]);
  assert.deepEqual(cityNeighbours({ city: 'Halifax', ll: [-63.57, 44.65] }, routes), []);
});

test('places as "City, ON, CA": codes where people write them, the names in full for the tooltip', () => {
  const { noteRegion, regionOf, regionAbbr, placeText, placeFull, placeLinkHtml } = require('../../pewpew/static/lib.js');
  noteRegion({ city: 'Kingston', cc: 'CA', region: 'Ontario', lat: 44.23, lon: -76.48 });   // a name without a code
  assert.equal(placeText('Kingston', 'CA'), 'Kingston, ON, CA');
  assert.equal(placeFull('Kingston', 'CA'), 'Kingston, Ontario, Canada');
  assert.match(placeLinkHtml('Kingston', 'CA', [-76.48, 44.23], esc), /title="show Kingston, Ontario, Canada on the map">Kingston, ON, CA</);
  assert.match(placeLinkHtml('Kingston', 'CA', [-76.48, 44.23], esc, 'Kingston'), />Kingston</);
  noteRegion({ city: 'Portland', cc: 'US', region_code: 'OR', region: 'Oregon', lat: 45.52, lon: -122.68 });
  noteRegion({ city: 'Portland', cc: 'US', region_code: 'ME', region: 'Maine', lat: 43.66, lon: -70.26 });
  assert.equal(placeText('Portland', 'US'), 'Portland, US');                                // two of them: neither is guessed
  assert.equal(placeText('Portland', 'US', regionOf('Portland', 'US', [-70.3, 43.7])), 'Portland, ME, US');
  assert.equal(regionAbbr('FR', { code: '75', name: 'Paris' }), '');
  assert.equal(regionAbbr('GB', { code: 'ENG', name: 'England' }), '');
  assert.equal(placeFull('Singapore', 'SG', null), 'Singapore');
  assert.equal(placeText('London', 'GB'), 'London, GB');
  assert.equal(placeText('', 'CA'), 'CA');
});

test('topRoutes: ranked by the server counts when the page has seen nothing since it opened', () => {
  const { topRoutes } = require('../../pewpew/static/lib.js');
  const hosts = new Map(['a', 'b', 'c'].map((ip) => [ip, { seen: 0, inb: 0 }]));
  const server = { a: { pkts: 5, age: 900 }, b: { pkts: 900, age: 1200 }, c: { pkts: 2, age: 30 } };
  const rows = topRoutes(['a', 'b', 'c'], [], hosts, 1e6, () => true, (ip) => server[ip]);
  assert.deepEqual(rows.map((r) => [r.ip, r.packets, r.age]), [['c', 2, 30], ['b', 900, 1200], ['a', 5, 900]]);
});
