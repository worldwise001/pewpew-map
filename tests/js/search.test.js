'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ipToBig, parseIpQuery, parseAsnQuery, ipRank, textRank, entryRank, searchGroups } = require('../../pewpew/static/lib.js');

test('ipToBig: IPv4 and IPv6 forms, invalid ones are null', () => {
  assert.deepEqual(ipToBig('192.0.2.1'), { v: 4, n: 3221225985n });
  assert.equal(ipToBig('256.0.0.1'), null);
  assert.equal(ipToBig('2001:db8::1').n, ipToBig('2001:0db8:0:0:0:0:0:1').n);
  assert.equal(ipToBig('2001:db8::1').v, 6);
  assert.equal(ipToBig('::').n, 0n);
  assert.equal(ipToBig('1::2::3'), null);
  assert.equal(ipToBig('hello'), null);
});

test('parseIpQuery: exact, prefix, CIDR, and what is not an address', () => {
  assert.equal(parseIpQuery('192.0.2.1').kind, 'exact');
  assert.deepEqual(parseIpQuery('203.0.'), { kind: 'prefix', text: '203.0.' });
  assert.deepEqual(parseIpQuery('64.2'), { kind: 'prefix', text: '64.2' });
  assert.equal(parseIpQuery('198.51.100.0/24').kind, 'cidr');
  assert.equal(parseIpQuery('198.51.100.0/33'), null);
  assert.equal(parseIpQuery('2001:db8::/32').kind, 'cidr');
  assert.deepEqual(parseIpQuery('2606:4700:'), { kind: 'prefix', text: '2606:4700:' });
  assert.equal(parseIpQuery('6939'), null);
  assert.equal(parseIpQuery('example.com'), null);
  assert.equal(parseIpQuery(''), null);
});

test('ipRank: exact 3, prefix and CIDR 2, otherwise 0, across IPv6 spellings', () => {
  assert.equal(ipRank('192.0.2.1', parseIpQuery('192.0.2.1')), 3);
  assert.equal(ipRank('192.0.2.10', parseIpQuery('192.0.2.1')), 0);
  assert.equal(ipRank('192.0.2.10', parseIpQuery('192.0.2.')), 2);
  assert.equal(ipRank('198.51.100.77', parseIpQuery('198.51.100.0/24')), 2);
  assert.equal(ipRank('198.51.101.77', parseIpQuery('198.51.100.0/24')), 0);
  assert.equal(ipRank('2001:db8::1', parseIpQuery('2001:0db8:0:0:0:0:0:1')), 3);
  assert.equal(ipRank('2001:db8:1::5', parseIpQuery('2001:db8::/32')), 2);
  assert.equal(ipRank('192.0.2.1', parseIpQuery('2001:db8::/32')), 0);   // a family never matches the other
});

test('parseAsnQuery: AS forms and plain digits', () => {
  assert.deepEqual(parseAsnQuery('AS6939'), { n: 6939, as: true });
  assert.deepEqual(parseAsnQuery('as 6939'), { n: 6939, as: true });
  assert.deepEqual(parseAsnQuery('6939'), { n: 6939, as: false });
  assert.equal(parseAsnQuery('hurricane'), null);
  assert.equal(parseAsnQuery('203.0.'), null);
});

test('textRank: exact > start/word start > substring, case-insensitive', () => {
  assert.equal(textRank('Example.COM', 'example.com'), 3);
  assert.equal(textRank('example.com', 'exam'), 2);
  assert.equal(textRank('ae1.router.example.com', 'router'), 2);
  assert.equal(textRank('myrouter.example.com', 'router'), 1);
  assert.equal(textRank('example.com', 'nope'), 0);
});

const E = [
  { kind: 'host', label: 'api.example.com', ips: ['192.0.2.10'], names: ['api.example.com'], asn: 64500, asnName: 'EXAMPLE-NET Example Networks', seen: 5 },
  { kind: 'host', label: 'cdn.example.com', ips: ['192.0.2.11'], names: ['cdn.example.com'], asn: 64500, asnName: 'EXAMPLE-NET Example Networks', seen: 9 },
  { kind: 'host', label: 'v6', ips: ['2001:db8::1'], names: [], asn: 64501, asnName: 'HURRICANE Hurricane Electric', seen: 1 },
  { kind: 'asn', label: 'AS64501', ips: [], names: [], asn: 64501, asnName: 'HURRICANE Hurricane Electric', seen: 3 },
  { kind: 'route', label: 'via 198.51.100.7', ips: ['198.51.100.7'], names: ['core1.hurricane.example'], asn: 64501, asnName: 'HURRICANE Hurricane Electric', seen: 2 },
];

test('entryRank: address queries match addresses only; ASN queries the number', () => {
  assert.equal(entryRank(E[0], '192.0.2.10'), 3);
  assert.equal(entryRank(E[0], '192.0.2.'), 2);
  assert.equal(entryRank(E[0], '192.0.2.0/24'), 2);
  assert.equal(entryRank(E[0], 'example.com'), 2);   // starts a label of the name
  assert.equal(entryRank(E[0], 'ample'), 1);
  assert.equal(entryRank(E[3], 'AS64501'), 3);
  assert.equal(entryRank(E[3], '64501'), 3);
  assert.equal(entryRank(E[3], 'as6450'), 2);
  assert.equal(entryRank(E[0], 'AS64501'), 0);
  assert.equal(entryRank(E[0], ''), 0);
});

test('entryRank: a network name finds its hosts, below a name hit', () => {
  assert.ok(entryRank(E[2], 'hurricane') > 0);
  assert.equal(entryRank(E[2], 'hurricane'), 2);
  assert.equal(entryRank({ ...E[2], names: ['hurricane'] }, 'hurricane'), 3);
});

test('searchGroups: grouped by kind, best first, recency breaks ties', () => {
  const g = searchGroups(E, 'example');
  assert.equal(g[0].kind, 'host');
  assert.deepEqual(g[0].rows.map((r) => r.e.label), ['cdn.example.com', 'api.example.com']);
  const h = searchGroups(E, 'hurricane');
  assert.deepEqual(h.map((x) => x.kind), ['host', 'asn', 'route']);
  assert.equal(searchGroups(E, 'zzz').length, 0);
});

test('searchGroups: caps each group and reports how many more', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ kind: 'host', label: 'h' + i, ips: ['203.0.113.' + i], names: ['h' + i + '.test'], seen: i }));
  const g = searchGroups(many, 'h', 8);
  assert.equal(g[0].rows.length, 8);
  assert.equal(g[0].total, 20);
  assert.equal(g[0].more, 12);
  assert.equal(g[0].rows[0].e.label, 'h19');
});

test('parseSearch: keywords come out, the rest is text; unknown keywords stay text', () => {
  const { parseSearch, PLACE_VIAS } = require('../../pewpew/static/lib.js');
  assert.deepEqual(parseSearch('toronto'), { text: 'toronto', vias: [], probable: false, keywords: false });
  assert.deepEqual(parseSearch('  '), { text: '', vias: [], probable: false, keywords: false });
  assert.deepEqual(parseSearch('via:name cork'), { text: 'cork', vias: ['name'], probable: false, keywords: true });
  assert.deepEqual(parseSearch('cork VIA:Name'), { text: 'cork', vias: ['name'], probable: false, keywords: true });
  assert.deepEqual(parseSearch('probable toronto'), { text: 'toronto', vias: [], probable: true, keywords: true });
  assert.deepEqual(parseSearch('is:probable'), { text: '', vias: [], probable: true, keywords: true });
  assert.deepEqual(parseSearch('via:asn via:ix via:asn probable new york'), { text: 'new york', vias: ['asn', 'ix'], probable: true, keywords: true });
  assert.deepEqual(parseSearch('via:bogus cork'), { text: 'via:bogus cork', vias: [], probable: false, keywords: false });
  assert.deepEqual(parseSearch('via: cork'), { text: 'via: cork', vias: [], probable: false, keywords: false });
  assert.deepEqual(parseSearch('probably cork'), { text: 'probably cork', vias: [], probable: false, keywords: false });
  assert.deepEqual(parseSearch(null), { text: '', vias: [], probable: false, keywords: false });
  assert.ok(PLACE_VIAS.includes('asn') && PLACE_VIAS.includes('unplaced'));
});

test('placeQuery: asks the server for a city or a keyword, not for every address or short text', () => {
  const { parseSearch, placeQuery } = require('../../pewpew/static/lib.js');
  const q = (s) => placeQuery(parseSearch(s));
  assert.equal(q('toronto'), 'q=toronto');
  assert.equal(q('to'), null);
  assert.equal(q('203.0.113.7'), null);
  assert.equal(q('2001:db8::1'), null);
  assert.equal(q('AS64500'), null);
  assert.equal(q('probable'), 'probable=1');
  assert.equal(q('via:name via:asn cork'), 'q=cork&via=name%2Casn');
  assert.equal(q('probable toronto'), 'q=toronto&probable=1');
  assert.equal(q('via:ix'), 'via=ix');
});

const { cityQuery, searchCities, parseSearch } = require('../../pewpew/static/lib.js');
const TORONTO = [-79.38, 43.65], LONDON = [-0.13, 51.51], LONDON_ON = [-81.25, 42.98];

test('cityQuery: names only; keywords, addresses, AS numbers and short text keep their old search', () => {
  assert.ok(cityQuery(parseSearch('Toronto')));
  for (const q of ['via:name toronto', 'probable toronto', '192.0.2.1', '2001:db8::/32', 'AS64500', '64500', 'to']) assert.ok(!cityQuery(parseSearch(q)), q);
});

test('searchCities: observed and listed cities merge; whole names first, then the busiest; same name in two places stays two', () => {
  const seen = [{ city: 'London', cc: 'CA', ll: LONDON_ON }, { city: 'London', cc: 'GB', ll: LONDON }, { city: 'London', cc: 'GB', ll: LONDON }, { city: 'Londonderry', cc: 'GB', ll: [-7.3, 55] }];
  const known = [{ city: 'London', cc: 'GB', ll: LONDON }, { city: 'Toronto', cc: 'CA', ll: TORONTO }];
  assert.deepEqual(searchCities('london', seen, known).map((c) => [c.city, c.cc, c.n, c.exact]),
    [['London', 'GB', 2, true], ['London', 'CA', 1, true], ['Londonderry', 'GB', 1, false]]);
  assert.deepEqual(searchCities('toron', [], known).map((c) => [c.city, c.n, c.exact]), [['Toronto', 0, false]]);
  assert.deepEqual(searchCities('onto', [], known), []);   // the start of the name, not its middle
  assert.deepEqual(searchCities('montreal', [], [{ city: 'Montréal', ll: [-73.57, 45.5] }]).map((c) => c.city), ['Montréal']);
  assert.deepEqual(searchCities('nowhere', [{ city: 'Nowhere', ll: null }], []), []);
});

test('searchCities: an airport code finds its city, only as a whole code, and three cities at most', () => {
  const known = [{ city: 'Ashburn', cc: 'US', ll: [-77.49, 39.04], iata: 'IAD', icao: 'KIAD' }, { city: 'Iadville', cc: 'US', ll: [-90, 35] }];
  const seen = [{ city: 'Ashburn', cc: 'US', ll: [-77.49, 39.04] }, { city: 'Iadville', cc: 'US', ll: [-90, 35] }, { city: 'Iadville', cc: 'US', ll: [-90, 35] }];
  assert.deepEqual(searchCities('iad', seen, known).map((c) => [c.city, c.code, c.n]), [['Ashburn', 'IAD', 1], ['Iadville', '', 2]]);
  assert.deepEqual(searchCities('KIAD', seen, known).map((c) => [c.city, c.code]), [['Ashburn', 'KIAD']]);
  assert.deepEqual(searchCities('kia', [], known), []);                          // part of a code is not a code
  assert.deepEqual(searchCities('IAD', [], known)[0].n, 0);                      // listed with nothing seen there
  const many = ['Sana', 'Sandy', 'Sanger', 'Santos'].map((city, i) => ({ city, ll: [i * 10, 0] }));
  assert.equal(searchCities('san', [], many).length, 3);
});
