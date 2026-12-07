'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { hopMethodTag, hopMethodTip, hopListHtml, traceMethodNote } = require('../../pewpew/static/lib.js');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

test('a hop of a Trace tool run says which methods answered it, and lists the other addresses seen there', () => {
  const h = { ttl: 3, ip: '192.0.2.1', method: 'udp', methods: ['udp', 'icmp'], rtt: 2, also: [{ ip: '198.51.100.7', name: 'r<2>.example.net', methods: ['tcp'] }] };
  assert.equal(hopMethodTag(h), 'udp icmp');
  assert.equal(hopMethodTip(h), 'answered UDP, ICMP echo probes');
  const html = hopListHtml([h], { place: 'full' }, esc);
  assert.match(html, /also r&lt;2>\.example\.net 198\.51\.100\.7 · tcp/);
  assert.equal(hopMethodTag({ methods: [] }), '');
});

test('the note of a Trace tool run: sent together, who reached the target, what cannot be sent', () => {
  assert.equal(traceMethodNote({ probes: [] }), 'UDP, TCP and ICMP probes are sent together');
  assert.equal(traceMethodNote({ probes: [{ method: 'udp', reached: true }, { method: 'tcp', port: 443, reached: true }, { method: 'icmp', reached: true }] }),
    'UDP, TCP and ICMP probes are sent together');
  assert.equal(traceMethodNote({ probes: [{ method: 'udp', reached: false }, { method: 'tcp', port: 443, reached: false }, { method: 'icmp', reached: false }, { method: 'tcp', port: 80, reached: true }] }),
    'UDP, TCP and ICMP probes are sent together; TCP port 80 tried too; only TCP reached the target');
  assert.equal(traceMethodNote({ probes: [{ method: 'icmp', unavailable: true }, { method: 'udp', reached: true }, { method: 'tcp', port: 443, reached: true }] }),
    'ICMP probes cannot be sent from this system');
});
