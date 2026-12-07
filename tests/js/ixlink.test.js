'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { ixLinkHtml } = require('../../pewpew/static/lib.js');

const esc = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

test('ixLinkHtml: a PeeringDB exchange page opens in a new tab; anything else is plain, escaped text', () => {
  const a = ixLinkHtml('Example <IX>', 'https://www.peeringdb.com/ix/7', esc);
  assert.match(a, /^<a class="ix-link" href="https:\/\/www\.peeringdb\.com\/ix\/7" target="_blank" rel="noopener noreferrer"/);
  assert.match(a, /Example &lt;IX> \u2197<\/a>$/);
  for (const url of [undefined, '', 'https://www.peeringdb.com/fac/7', 'https://example.net/ix/7', 'javascript:alert(1)', 'https://www.peeringdb.com/ix/7"x']) {
    assert.equal(ixLinkHtml('Example <IX>', url, esc), 'Example &lt;IX>');
  }
});
