'use strict';
// focusDests (pewpew/static/lib-routes.js): which saved routes the open pane highlights. Documentation addresses only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { focusDests } = require('../../pewpew/static/lib.js');

const A = '192.0.2.1', B = '192.0.2.2', C = '198.51.100.3';
const has = (ip) => ip === A || ip === B;

test('focusDests: a host, device, route, place or flow pane names the destinations that have a saved route', () => {
  assert.deepEqual(focusDests({ type: 'host', ip: A }, has), [A]);
  assert.deepEqual(focusDests({ type: 'host', ip: C }, has), []);   // never traced: nothing highlighted
  assert.deepEqual(focusDests({ type: 'host', ip: A, ips: [A, B, C] }, has), [A, B]);   // a device's addresses
  assert.deepEqual(focusDests({ type: 'route', ip: B }, has), [B]);
  assert.deepEqual(focusDests({ type: 'place', ips: [C, B, A, B] }, has), [B, A]);   // every host at the spot, once each
  assert.deepEqual(focusDests({ type: 'flow', a: '10.0.0.2', b: A }, has), [A]);
});

test('focusDests: no pane or another kind highlights nothing, and a crowded place is capped', () => {
  for (const sel of [null, undefined, { type: 'segment' }, { type: 'asn' }, { type: 'hop', key: 'x' }, { type: 'place' }]) assert.deepEqual(focusDests(sel, () => true), []);
  const ips = Array.from({ length: 100 }, (_, i) => `203.0.113.${i + 1}`);
  assert.equal(focusDests({ type: 'place', ips }, () => true).length, 40);
  assert.deepEqual(focusDests({ type: 'place', ips }, () => true, 2), ips.slice(0, 2));
});
