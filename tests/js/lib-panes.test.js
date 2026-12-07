'use strict';
// Tests for the helpers in pewpew/static/lib-panes.js (run with: node --test tests/js, no dependencies). Fixtures use documentation IP ranges only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPanelNav, orderBadges, panelHtml } = require('../../pewpew/static/lib.js');

const label = (h) => h.label || h.hostname || h.names[0];

test('panel back-stack: push on open, pop on back, reset on close, no push while going back', () => {
  const nav = createPanelNav();
  const log = [];
  const open = (n) => { const f = () => { log.push(n); nav.view(f, true); }; f(); return f; };
  nav.view(() => {}, false);                    // first view: panel was closed, nothing to push
  assert.equal(nav.stack.length, 0);
  const a = open('a'), b = open('b'); open('c');
  assert.equal(nav.stack.length, 3);            // placeholder, a, b
  assert.equal(nav.goBack(), true);             // reopens b
  assert.equal(log.at(-1), 'b');
  assert.equal(nav.stack.length, 2);            // re-showing b did not push c back
  nav.reset();
  assert.equal(nav.goBack(), false);
  assert.equal(nav.cur, null);
  void a; void b;
});

test('panel back-stack: capped', () => {
  const nav = createPanelNav(3);
  for (let i = 0; i < 10; i++) nav.view(() => i, true);
  assert.equal(nav.stack.length, 3);
});

test('orderBadges: cautions first, then provider/cloud/network, placement last; de-duplicated; capped with the rest kept', () => {
  const b = (kind, label, tone = 'info', confidence = 'high') => ({ kind, label, tone, confidence });
  const r = orderBadges([b('placement', 'GeoIP only', 'caution'), b('datacenter', 'possible datacenter (2)', 'info', 'low'), b('cloud', 'AWS us-east-2'),
    b('provider', 'Amazon Web Services'), b('anonymizer', 'Tor exit', 'caution'), b('reputation', 'listed: level 2', 'caution', 'medium'),
    b('network_type', 'datacenter'), b('provider', 'Amazon Web Services', 'info', 'low')]);
  assert.deepEqual(r.shown.map((x) => x.label), ['Tor exit', 'listed: level 2', 'Amazon Web Services', 'AWS us-east-2', 'datacenter',
    'possible datacenter (2)', 'GeoIP only']);   // one provider chip, the stronger one kept
  assert.equal(r.shown.find((x) => x.label === 'Amazon Web Services').confidence, 'high');
  assert.equal(r.more.length, 0);
  const many = Array.from({ length: 11 }, (_, i) => b('provider', 'P' + i));
  const c = orderBadges(many);
  assert.equal(c.shown.length, 8);
  assert.equal(c.more.length, 3);
  assert.equal(c.all.length, 11);
  assert.equal(orderBadges(many, 99).more.length, 0);
});

test('orderBadges: nothing in, nothing out', () => {
  for (const x of [undefined, null, [], [null, {}]]) assert.deepEqual(orderBadges(x), { shown: [], more: [], all: [] });
});


test('panelHtml lays every section out the same way and escapes text', () => {
  const esc = (x) => String(x).replace(/</g, '&lt;');
  const h = panelHtml({ title: 'A<b', tag: 'hop', sub: 's', sections: [
    { h: 'Info', kv: [['k', '<i>v</i>']] },
    { h: 'Rows', table: { head: ['a'], rows: [{ cls: 'go', attrs: ' data-x="1"', cells: ['c1'] }] } },
    { h: 'Chips', chips: [{ text: 'x<', attrs: ' data-goto="1"' }] }, { note: 'n<' }, null], foot: 'f' }, esc);
  assert.match(h, /<h2>A&lt;b<span class="tag">hop<\/span><\/h2>/);
  assert.match(h, /<dt>k<\/dt><dd><i>v<\/i><\/dd>/);
  assert.match(h, /<tr class="go" data-x="1"><td>c1<\/td><\/tr>/);
  assert.match(h, /<span class="chip" data-goto="1">x&lt;<\/span>/);
  assert.match(h, /<div class="note">n&lt;<\/div>/);
  assert.match(h, /<div class="note">f<\/div>/);
});

test('nodeRoles says what an address is, and it can be several things', () => {
  const { nodeRoles } = require('../../pewpew/static/lib.js');
  assert.deepEqual(nodeRoles({ traffic: true }), ['destination']);
  assert.deepEqual(nodeRoles({ router: true }), ['hop']);
  assert.deepEqual(nodeRoles({ traffic: true, router: true, paths: 3 }), ['destination', 'hop']);
  assert.deepEqual(nodeRoles({ traffic: true, router: true, paths: 0 }), ['destination']);   // only its own trace reaches it
  assert.deepEqual(nodeRoles({ router: true, ix: 'DE-CIX Frankfurt' }), ['hop at DE-CIX Frankfurt (exchange)']);   // a member's port, not the exchange
  assert.deepEqual(nodeRoles({ traffic: true, pop: true, anycast: true }), ['destination', 'CDN PoP']);
  assert.deepEqual(nodeRoles({ local: 'device', traffic: true }), ['device']);
  assert.deepEqual(nodeRoles({}), ['node']);
});

test('latencyText averages the reply times over the paths', () => {
  const { latencyText } = require('../../pewpew/static/lib.js');
  assert.equal(latencyText([], null), 'not measured');
  assert.equal(latencyText([4.26], null), '4.3 ms · 1 path');
  assert.equal(latencyText([10, 20, 30], null), 'avg 20 ms · 10–30 · 3 paths');
  assert.equal(latencyText([], 11.6), 'ping 12 ms');
  assert.equal(latencyText([10, 30], 12), 'avg 20 ms · 10–30 · 2 paths · ping 12 ms');
});

test('nodeSummary gives every remote node the same rows, escaped', () => {
  const { nodeSummary } = require('../../pewpew/static/lib.js');
  const esc = (s) => String(s).replace(/</g, '&lt;');
  const rows = nodeSummary({ ip: '192.0.2.1', remote: true, where: 'Toronto, CA', how: ['name: Toronto (CLLI code)'], roles: ['hop'],
    paths: 2, bytes: '3 MB', rtts: [5, 7], pingMs: null, provider: 'A<b' }, esc);
  assert.deepEqual(rows.map((r) => r[0]), ['IP', 'location', 'through it', 'latency', 'provider']);
  assert.equal(rows[2][1], '2 other paths · 3 MB');
  assert.match(rows[4][1], /A&lt;b/);
  assert.match(rows[1][1], /Toronto, CA <span class="note">\(name: Toronto \(CLLI code\)\)<\/span>/);   // where it is, and how we know, on one line
  const bare = nodeSummary({ ip: '192.0.2.2', remote: true, roles: ['destination'], paths: 0 }, esc);
  assert.deepEqual(bare.map((r) => r[1]).slice(1), ['unknown <span class="note">(not placed yet)</span>', 'no other traffic seen', 'not measured']);
  assert.deepEqual(nodeSummary({ ip: '10.0.0.5', remote: false, roles: ['device'] }, esc).map((r) => r[0]), ['IP']);
});

test('protoBadges: the busiest protocols seen with a host, as badges', () => {
  const { protoBadges } = require('../../pewpew/static/lib.js');
  const esc = (s) => String(s).replace(/</g, '&lt;');
  const html = protoBadges([['TLS', 1200], ['QUIC', 30], ['DNS', 0], ['HTTP', 4], ['SSH', 3], ['ICMP', 2], ['TCP', 1], ['UDP', 1]], esc);
  assert.deepEqual([...html.matchAll(/>([A-Z]+)<\/span>/g)].map((m) => m[1]), ['TLS', 'QUIC', 'HTTP', 'SSH', 'ICMP', 'TCP']);   // zero counts and the tail are left out
  assert.match(html, /title="1,200 packets"/);
  assert.equal(protoBadges([], esc), '');
  assert.equal(protoBadges(undefined, esc), '');
});

test('portChips: a lock for encrypted, ! for in the clear, ? for unknown', () => {
  const { portChips } = require('../../pewpew/static/lib.js');
  const esc = (s) => String(s).replace(/</g, '&lt;');
  const html = portChips([[443, 5000, 'enc'], [80, 12, 'plain'], [5222, 3, 'unk'], [1, 1, 'enc'], [2, 1, 'enc']], esc, (p) => ({ 443: 'https' })[p] || '', 3);
  assert.match(html, /🔒 443 https/);
  assert.match(html, /❗ 80/);
  assert.match(html, /❓ 5222/);
  assert.doesNotMatch(html, /🔒 1</);   // only the first three
  assert.match(html, /title="seen in the clear · 12 packets"/);
  assert.equal(portChips(undefined, esc), '');
});

test('appChips: worded as a guess, helpers merge, empty gives nothing', () => {
  const { appChips, appName } = require('../../pewpew/static/lib.js');
  const esc = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  assert.equal(appChips([], esc), '');
  assert.equal(appChips(undefined, esc), '');
  assert.equal(appName('Google Chrome Helper (Renderer)'), 'Google Chrome');
  const html = appChips([{ name: 'Google Chrome Helper', count: 5 }, { name: 'Google Chrome', count: 3 }, { name: 'Slack', count: 2 }, { name: 'a', count: 1 }, { name: 'b', count: 1 }], esc, 3);
  assert.match(html, /probably Google Chrome \(also Slack, a \+1\)/);
  assert.match(html, /own socket table/);
  assert.match(html, /unconnected UDP/);
  assert.doesNotMatch(appChips([{ name: '<b>', count: 1 }], esc), /<b>/);
});

test('appChips: the tooltip gives packet counts and when each app was last seen', () => {
  const { appChips } = require('../../pewpew/static/lib.js');
  const esc = (x) => String(x);
  const html = appChips([{ name: 'Slack', count: 1200, last: 990 }, { name: 'Slack Helper', count: 3, last: 995 }, { name: 'curl', count: 2, last: 100 }], esc, 3, 1000);
  assert.match(html, /Slack: 1,203 packets, last 5s ago/);
  assert.match(html, /curl: 2 packets, last 15m ago/);
});

test('suggestIssue: only ticked items, two small tables, cells made safe, no times or addresses', () => {
  const { suggestKey, suggestIssue } = require('../../pewpew/static/lib.js');
  const n1 = { kind: 'name', name: 'ashburnxx.example.net', tokens: ['ashburnxx'], asn: 64500, network: 'EXAMPLE-NET Example Networks', size: '1-2%', paths: 3 };
  const n2 = { kind: 'name', name: 'gw.site-12.example.org', tokens: ['site-12'], asn: 0, network: '', size: '', paths: 1 };
  const e1 = { kind: 'entity', asn: 64501, network: 'OTHER-NET', hosts: 12, size: '5-10%', seen_days: 4 };
  const items = [n1, n2, e1], picks = new Map();
  assert.deepEqual(suggestIssue(items, picks), { title: '', body: '', count: 0 });   // default: nothing selected
  picks.set(suggestKey(n1), { on: true, guess: 'Ashburn | "dc"\n<b>x</b>' });
  picks.set(suggestKey(n2), { on: false, guess: 'ignored' });
  picks.set(suggestKey(e1), { on: true, guess: '' });
  const issue = suggestIssue(items, picks);
  assert.equal(issue.count, 2);
  assert.equal(issue.title, 'Identification suggestions (2)');
  assert.match(issue.body, /\| ashburnxx\.example\.net \| ashburnxx \| AS64500 EXAMPLE-NET Example Networks \| Ashburn \\\| "dc" &lt;b&gt;x&lt;\/b&gt; \| 1-2% \|/);
  assert.match(issue.body, /\| AS64501 OTHER-NET \| - \| 5-10% \| 12 \|/);
  assert.doesNotMatch(issue.body, /site-12|ignored|seen|days/);
  assert.equal(issue.body.split('\n').filter((l) => l.startsWith('|')).length, 6);   // two tables: header, rule, one row each
  picks.delete(suggestKey(e1));
  assert.doesNotMatch(suggestIssue(items, picks).body, /Large networks/);
});

test('suggestUrl: prefilled new-issue link, none when the text is too long', () => {
  const { suggestKey, suggestIssue, suggestUrl, SUGGEST_MAX_BODY } = require('../../pewpew/static/lib.js');
  const n = { kind: 'name', name: 'ashburnxx.example.net', tokens: ['ashburnxx'], asn: 64500, network: 'N', size: '' };
  const picks = new Map([[suggestKey(n), { on: true, guess: 'Ashburn' }]]);
  const u = new URL(suggestUrl(suggestIssue([n], picks)));
  assert.equal(u.origin + u.pathname, 'https://github.com/worldwise001/pewpew-map/issues/new');
  assert.equal(u.searchParams.get('title'), 'Identification suggestions (1)');
  assert.match(u.searchParams.get('body'), /Ashburn/);
  assert.equal(suggestUrl(suggestIssue([], picks)), null);
  const many = Array.from({ length: 60 }, (_, i) => ({ ...n, name: 'h' + 'z'.repeat(150) + i + '.example.net', tokens: ['t'.repeat(30)] }));
  const pk = new Map(many.map((x) => [suggestKey(x), { on: true, guess: 'g'.repeat(100) }]));
  const big = suggestIssue(many, pk);
  assert.ok(big.body.length > SUGGEST_MAX_BODY);
  assert.equal(suggestUrl(big), null);
});

test('legend: shown in the Internet and Home views, hidden in This machine and while the Trace tool is open', () => {
  const { legendShown, LEGEND_VIEWS } = require('../../pewpew/static/lib.js');
  assert.equal(legendShown('global', false), true);
  assert.equal(legendShown('home', false), true);
  assert.equal(legendShown('machine', false), false);
  assert.equal(legendShown('global', true), false);   // the Trace tool, which sits on the Internet view
  assert.equal(legendShown('nonsense', false), false);
  assert.deepEqual(Object.keys(LEGEND_VIEWS).sort(), ['global', 'home', 'machine']);
});
