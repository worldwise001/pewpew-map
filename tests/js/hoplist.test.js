'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { hopRuns, hopListHtml } = require('../../pewpew/static/lib.js');

const esc = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const hop = (ttl, n, extra) => ({ ttl, ip: '192.0.2.' + n, asn: 64500, as_name: 'EXAMPLE - Example Transit Ltd, US', ...extra });
const hops = [{ ttl: 1, ip: '10.0.0.1', private: true }, { ttl: 2 }, { ttl: 3 }, hop(4, 4), { ttl: 5 }, hop(6, 6),
  hop(7, 7, { asn: 64501, as_name: 'Example Cable', rel: 'neighbour' }), { ttl: 8, ip: '192.0.2.8', owner: 'Example <Holdings>' }];

test('hopRuns: a network once per run, silent hops one row per run', () => {
  assert.deepEqual(hopRuns(hops).map((x) => (x.type === 'hop' ? x.hop.ttl : x.type === 'silent' ? `*${x.from}-${x.to}` : `${x.kind} ${x.asn || x.name} ${x.rel}`.trim())),
    ['private', 1, '*2-3', 'asn 64500', 4, '*5-5', 6, 'asn 64501 neighbour', 7, 'unannounced Example <Holdings>', 8]);
  assert.deepEqual(hopRuns(null), []);
});

test('hopListHtml: short network names, one mark for a probable place, everything escaped', () => {
  const probable = hop(9, 9, { rtt: 12.34, name: 'r1.example.net', geo: { city: 'Toronto', cc: 'CA', lat: 43.65, lon: -79.38 }, place: { value: { probable: true }, how: ['unannounced block'] } });
  const html = hopListHtml([...hops, probable], { place: 'full', attrs: () => ' class="go"' }, esc);
  assert.match(html, />AS64500<\/span> Example Transit<\/span>/);
  assert.match(html, /title="AS64500 EXAMPLE - Example Transit Ltd, US"/);
  assert.match(html, /⇄ linked/);
  assert.match(html, /2–3<\/td><td colspan="2"[^>]*>\* no reply/);
  assert.match(html, /12\.3 ms/);
  assert.match(html, /≈<\/span> <span[^>]*>Toronto<\/span> area/);
  assert.doesNotMatch(html, /probably/);
  assert.doesNotMatch(html, /<Holdings>/);
  assert.match(html, />unannounced<\/span>/);
});
