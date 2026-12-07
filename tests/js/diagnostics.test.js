'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { uptimeText, versionLine, pewpathLine, diagnosticsText } = require('../../pewpew/static/diagnostics.js');
const { agoShort } = require('../../pewpew/static/lib.js');

const SECRET = 'SENTINEL-SECRET-xyz';
const about = {
  pewpew: { version: '0.1.0', git: { commit: 'abc1234', dirty: true }, token: SECRET },
  pewpath: { version: '0.9', kind: 'local checkout', path: '/home/' + SECRET },
  capture: { source: 'tshark', iface: 'en0', apps: true, retention: 604800, home: [1.5, 2.5], ip: '10.9.9.9', mac: 'aa:bb:cc:dd:ee:ff' },
  geo: [{ kind: 'city', type: 'GeoLite2-City', flavour: 'maxmind', built: 1_700_000_000, path: '/home/' + SECRET }, { kind: 'api', type: 'IPinfo API', token: SECRET }],
  ipinfo: { month: '2026-12', used: 5, limit: 100, token: SECRET }, uptime: 3900, token: SECRET,
};

test('uptimeText and the version lines', () => {
  assert.equal(uptimeText(5), '5 s');
  assert.equal(uptimeText(125), '2 min');
  assert.equal(uptimeText(3900), '1 h 5 min');
  assert.equal(uptimeText(90000), '1 d 1 h');
  assert.equal(versionLine(about), 'pewpew-map 0.1.0 (abc1234, modified)');
  assert.equal(versionLine({ pewpew: { version: '0.1.0', git: null } }), 'pewpew-map 0.1.0');
  assert.equal(pewpathLine(about), 'pewpath 0.9 (local checkout)');
  assert.equal(versionLine(null), 'pewpew-map ?');
});

test('diagnostics: versions, commit, sources, flags and counts are in', () => {
  const t = diagnosticsText(about, [{ name: 'peeringdb', ok: true }, { name: 'cloud', ok: false }, { name: 'pops', stale: true }], { hosts: 85, routes: 757 }, 1_700_000_000 + 86400 * 4, agoShort);
  for (const want of ['pewpew-map 0.1.0 (abc1234, modified)', 'pewpath 0.9 (local checkout)', 'tshark on en0', 'history 168 h', 'apps on', 'uptime: 1 h 5 min',
    'GeoLite2-City', 'built 2023-11-14', 'IPinfo API (live)', '5 of 100 in 2026-12', 'cloud (failing)', 'pops (stale)', 'hosts: 85; saved routes: 757']) assert.ok(t.includes(want), want + '\n' + t);
});

test('diagnostics: the sentinel secrets, addresses, MACs, paths and the home place never get in', () => {
  const t = diagnosticsText(about, [{ name: 'x', ok: true, error: SECRET, url: 'http://' + SECRET }], { hosts: 1, routes: 2, ip: SECRET });
  for (const leak of [SECRET, '10.9.9.9', 'aa:bb', '/home/', '1.5', '2.5', 'token']) assert.ok(!t.includes(leak), 'leaked ' + leak);
});

test('diagnostics: copes with nothing at all', () => {
  const t = diagnosticsText(null, null, null);
  assert.ok(t.startsWith('pewpew-map ?'));
  assert.ok(t.includes('geo: none'));
});
