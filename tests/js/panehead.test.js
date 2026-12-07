'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { paneHeaderParts, paneHeaderHtml } = require('../../pewpew/static/lib.js');
const esc = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

test('paneHeaderParts: one clean line, tags without duplicates, optional subtitle', () => {
  assert.deepEqual(paneHeaderParts({ title: '  AS8075\n  MICROSOFT ', tags: ['network', 'network', ' '], sub: ' autonomous  system ' }),
    { title: 'AS8075 MICROSOFT', tags: ['network'], sub: 'autonomous system', tip: 'AS8075 MICROSOFT · network · autonomous system' });
  assert.deepEqual(paneHeaderParts({ title: 'host', tags: 'hop' }).tags, ['hop']);   // one tag as a string
  assert.equal(paneHeaderParts({}).title, 'Details');
  assert.equal(paneHeaderParts(null).title, 'Details');
  assert.equal(paneHeaderParts({ title: '' , tags: [], sub: '' }).tip, 'Details');
});

test('paneHeaderHtml: the name, then a second line only when there is a chip or subtitle; all escaped', () => {
  const plain = paneHeaderHtml({ title: 'Traceroute queue' }, esc);
  assert.equal(plain, '<h2 class="pt" title="Traceroute queue">Traceroute queue</h2>');
  const full = paneHeaderHtml({ title: '<b>x</b>', tags: ['hop'], sub: '1.2.3.4 & more' }, esc);
  assert.match(full, /<h2 class="pt" title="&lt;b>x&lt;\/b> · hop · 1\.2\.3\.4 &amp; more">&lt;b>x&lt;\/b><\/h2>/);
  assert.match(full, /<span class="tag">hop<\/span><span class="sub" title="1\.2\.3\.4 &amp; more">1\.2\.3\.4 &amp; more<\/span>/);
  assert.doesNotMatch(full, /<b>/);
  assert.match(paneHeaderHtml({ title: 'a', tags: ['x'] }, esc), /<div class="pm"><span class="tag">x<\/span><\/div>/);   // no empty subtitle
});

test('long names are the stylesheet\'s job: the full text is always in the tooltip', () => {
  const long = 'x'.repeat(300), h = paneHeaderHtml({ title: long, tags: ['host'] }, esc);
  assert.ok(h.includes(`title="${long} · host"`));
});
