'use strict';
// The page is classic <script> tags sharing one global scope, so two guards keep a split safe: every script index.html lists exists
// (and is listed once), and no top-level name is defined by two files (the second would silently replace the first).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const STATIC = path.join(__dirname, '..', '..', 'pewpew', 'static');
const html = fs.readFileSync(path.join(STATIC, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]).filter((s) => !/^(https?:)?\/\//.test(s));
// /vendor/ files are third-party and not in git (CI and a fresh clone have none): for those, check the fetch script provides them.
const own = scripts.filter((s) => !s.startsWith('/vendor/'));
const fetcher = fs.readFileSync(path.join(STATIC, '..', '..', 'scripts', 'fetch_vendor.py'), 'utf8');

test('index.html lists at least the page scripts, each once, each present', () => {
  assert.ok(scripts.length > 10);
  assert.equal(new Set(scripts).size, scripts.length, 'a script is listed twice');
  for (const s of own) assert.ok(fs.existsSync(path.join(STATIC, s)), `${s} is listed in index.html but missing`);
  for (const s of scripts.filter((x) => !own.includes(x))) assert.ok(fetcher.includes(`("${s.slice('/vendor/'.length)}",`), `${s} is listed in index.html but scripts/fetch_vendor.py does not fetch it`);
});

test('every .js file under js/ is loaded by index.html (no orphan files)', () => {
  const listed = new Set(scripts.map((s) => s.split('?')[0]));
  for (const f of fs.readdirSync(path.join(STATIC, 'js')).filter((n) => n.endsWith('.js'))) assert.ok(listed.has('js/' + f), `js/${f} is not loaded by index.html`);
});

test('every lib-*.js file is loaded by index.html, and lib.js (the Node loader) is not', () => {
  const listed = new Set(scripts.map((s) => s.split('?')[0]));
  const libs = fs.readdirSync(STATIC).filter((n) => /^lib-.*\.js$/.test(n));
  assert.ok(libs.length > 0);
  for (const f of libs) assert.ok(listed.has(f), `${f} is not loaded by index.html`);
  assert.ok(!listed.has('lib.js'), 'lib.js is the loader for Node: the page loads the lib-*.js files');
});

test('every stylesheet a page links exists, and every css/*.css file is linked by index.html, in the same order as hits.html', () => {
  const sheets = (page) => [...fs.readFileSync(path.join(STATIC, page), 'utf8').matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]).filter((s) => !/^(https?:)?\/\//.test(s));
  const main = sheets('index.html'), hits = sheets('hits.html');
  for (const s of [...main, ...hits]) assert.ok(fs.existsSync(path.join(STATIC, s)), `${s} is linked but missing`);
  const shared = (list) => list.filter((s) => s.startsWith('css/'));
  assert.deepEqual(shared(main).slice().sort(), fs.readdirSync(path.join(STATIC, 'css')).filter((n) => n.endsWith('.css')).map((n) => 'css/' + n).sort());
  assert.deepEqual(shared(hits), shared(main), 'the order of the css/ files decides which rule wins: both pages load them alike');
});

// Names defined at the top level of a file (column 0): function, class, const, let, var (comma lists of a single const/let/var line are read too).
function topLevelNames(src) {
  const names = [];
  for (const line of src.split('\n')) {
    let m = /^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(line) || /^class\s+([A-Za-z_$][\w$]*)/.exec(line);
    if (m) { names.push(m[1]); continue; }
    m = /^(?:const|let|var)\s+(.*)$/.exec(line);
    if (!m) continue;
    const rest = m[1];
    if (/^[{[]/.test(rest)) { const d = /^[{[]([^}\]]*)[}\]]/.exec(rest); if (d) for (const part of d[1].split(',')) { const n = part.split(':').pop().split('=')[0].trim(); if (/^[A-Za-z_$][\w$]*$/.test(n)) names.push(n); } continue; }
    // `a = 1, b = 2;` on one line: split at depth 0 commas
    let depth = 0, cur = '', parts = [];
    for (const ch of rest) {
      if ('([{'.includes(ch)) depth++; else if (')]}'.includes(ch)) depth--;
      if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
    }
    parts.push(cur);
    for (const p of parts) { const n = /^\s*([A-Za-z_$][\w$]*)\s*(=|$|;)/.exec(p); if (n) names.push(n[1]); }
  }
  return names;
}

test('no top-level name is defined in two script files', () => {
  const seen = new Map(), dup = [];
  for (const s of own.map((x) => x.split('?')[0])) {
    if (!s.endsWith('.js')) continue;
    for (const n of new Set(topLevelNames(fs.readFileSync(path.join(STATIC, s), 'utf8')))) {
      if (seen.has(n)) dup.push(`${n}: ${seen.get(n)} and ${s}`); else seen.set(n, s);
    }
  }
  assert.deepEqual(dup, []);
});

test('topLevelNames reads the shapes the files use', () => {
  const src = ['function a() {}', 'async function b() {}', 'const c = 1, d = (x, y) => x, e = [1, 2];', 'let f;', 'class G {}', '  const nested = 1;', 'const { h, i: j } = obj;', '// const comment = 1;'].join('\n');
  assert.deepEqual(topLevelNames(src), ['a', 'b', 'c', 'd', 'e', 'f', 'G', 'h', 'j']);
});
