'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { asnTarget, asnLinkHtml, asnGather } = require('../../pewpew/static/lib.js');

test('asnTarget: numbers, AS prefixes and owner names; anything else is null', () => {
  assert.deepEqual(asnTarget('8075'), { kind: 'asn', asn: 8075, key: 'asn:8075' });
  assert.deepEqual(asnTarget(' AS8075 '), { kind: 'asn', asn: 8075, key: 'asn:8075' });
  assert.deepEqual(asnTarget('as 13335'), { kind: 'asn', asn: 13335, key: 'asn:13335' });
  assert.deepEqual(asnTarget(15169), { kind: 'asn', asn: 15169, key: 'asn:15169' });
  assert.deepEqual(asnTarget('owner:ACME-ICN21'), { kind: 'owner', name: 'ACME-ICN21', key: 'owner:acme-icn21' });
  assert.deepEqual(asnTarget('Owner: Acme Canada'), { kind: 'owner', name: 'Acme Canada', key: 'owner:acme canada' });
  for (const bad of ['', null, undefined, 'owner:', 'AS', '0', 'AS0', 'abc', '4294967296', 'AS-1', '8075x']) assert.equal(asnTarget(bad), null, String(bad));
});

test('asnLinkHtml: an ASN link, an owner link for an unannounced block, or plain nothing', () => {
  const esc = (x) => String(x).replace(/</g, '&lt;');
  assert.match(asnLinkHtml(8075, 'MICROSOFT', esc), /data-asn="8075".*>AS8075<\/span> MICROSOFT/);
  const o = asnLinkHtml(null, 'ACME-ICN21', esc);
  assert.match(o, /data-asn="owner:ACME-ICN21"/);
  assert.match(o, />ACME-ICN21<\/span>/);
  assert.equal(asnLinkHtml(null, '', esc), '');
  assert.match(asnLinkHtml(null, '<b>', esc), /&lt;b>/);   // escaped
  assert.doesNotMatch(asnLinkHtml(64500, 'Example', esc), /style=/);   // one link colour, none per network
  assert.equal(asnTarget(/data-asn="([^"]*)"/.exec(o)[1]).kind, 'owner');   // the link round-trips
});

const H = (ip, asn, name, inb, outb) => [ip, { ip, asn: { asn, name }, inb, outb }];
const hop = (ip, extra) => ({ ip, rtt: 10, ...extra });
const hosts = new Map([H('1.1.1.1', 13335, 'CLOUDFLARENET - Cloudflare', 100, 50), H('1.0.0.1', 13335, 'CLOUDFLARENET - Cloudflare', 900, 100), H('8.8.8.8', 15169, 'GOOGLE', 5, 5)]);
const routes = new Map([
  ['1.1.1.1', { at: 100, hops: [[hop('192.0.2.1', { as_name: 'ACME-ICN21', city: 'Toronto', cc: 'CA', rtt: 33 })], [hop('108.1.1.1', { asn: 13335, as_name: 'CLOUDFLARENET - Cloudflare', city: 'Toronto', cc: 'CA', rtt: 5 })], [hop('108.1.1.2', { asn: 13335, as_name: 'CLOUDFLARENET - Cloudflare', cc: 'CA', rtt: 7 })]] }],
  ['1.0.0.1', { at: 200, hops: [[hop('192.0.2.1', { as_name: 'ACME-ICN21', city: 'Toronto', cc: 'CA', rtt: 31 })], [hop('108.1.1.1', { asn: 13335, as_name: 'CLOUDFLARENET - Cloudflare', city: 'Toronto', cc: 'CA', rtt: 9 })], [{ ip: '10.0.0.1', private: true }]] }],
  ['8.8.8.8', { at: 50, hops: [[hop('72.1.1.1', { asn: 15169, as_name: 'GOOGLE', city: 'Mountain View', cc: 'US' })]] }],
]);

test('asnGather: an ASN: hosts by traffic, routes newest first, routers with places and reply times', () => {
  const g = asnGather(asnTarget('AS13335'), hosts, routes);
  assert.equal(g.name, 'CLOUDFLARENET - Cloudflare');
  assert.deepEqual(g.hosts.map((h) => h.ip), ['1.0.0.1', '1.1.1.1']);   // 1000 bytes before 150
  assert.deepEqual([g.sent, g.received], [150, 1000]);
  assert.deepEqual(g.routes.map((r) => [r.dest, r.n]), [['1.0.0.1', 1], ['1.1.1.1', 2]]);   // newest first, with how many of its hops are on each
  assert.deepEqual(g.hops.map((h) => [h.ip, h.routes]), [['108.1.1.1', 2], ['108.1.1.2', 1]]);
  assert.deepEqual(g.hops[0].rtt, { min: 5, max: 9 });
  assert.deepEqual(g.cities, [{ city: 'Toronto', cc: 'CA', n: 1 }]);
  assert.deepEqual(g.countries, ['CA']);
});

test('asnGather: an unannounced block is found by its owner name, case-insensitively, and has no hosts', () => {
  const g = asnGather(asnTarget('owner:acme-icn21'), hosts, routes);
  assert.equal(g.name, 'ACME-ICN21');
  assert.deepEqual(g.hosts, []);
  assert.deepEqual(g.hops.map((h) => [h.ip, h.routes, h.city]), [['192.0.2.1', 2, 'Toronto']]);
  assert.deepEqual(g.hops[0].rtt, { min: 31, max: 33 });
  assert.deepEqual(g.routes.map((r) => r.dest), ['1.0.0.1', '1.1.1.1']);
  // an owner name never matches a hop that has an ASN
  assert.equal(asnGather(asnTarget('owner:CLOUDFLARENET - Cloudflare'), hosts, routes).hops.length, 0);
});

test('asnGather: nothing known gives empty lists, not errors; private hops are ignored', () => {
  const g = asnGather(asnTarget('AS64500'), hosts, routes);
  assert.deepEqual([g.hosts, g.hops, g.routes, g.cities, g.countries], [[], [], [], [], []]);
  assert.equal(g.name, '');
  assert.deepEqual(asnGather(asnTarget('AS1'), new Map(), new Map()).routes, []);
  assert.equal(asnGather(asnTarget('AS13335'), hosts, routes).hops.some((h) => h.ip === '10.0.0.1'), false);
});
