'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { MK_INK, mapKeySections, mapKeySection, mkSwatch } = require('../../pewpew/static/mapkey-data.js');

const STATIC = path.join(__dirname, '..', '..', 'pewpew', 'static');
const read = (f) => fs.readFileSync(path.join(STATIC, f), 'utf8');
// stand-ins for the renderer's constants: any colour will do, each distinct
const any = new Proxy({}, { get: (_, k) => `#${String(k).length}abcde` });
const modes = Object.fromEntries(['app', 'cast'].map((m) => [m, { classes: new Proxy({}, { get: () => ['#123456', 'x'] }) }]));
const sections = mapKeySections({ pink: '#ffaaee', modes, kind: any, isp: any, health: any });
const items = sections.flatMap((s) => s.groups.flatMap((g) => g.items));

test('every colour copied from the renderer is still in the file that draws it', () => {
  for (const [name, [colour, file]] of Object.entries(MK_INK)) {
    const src = read(file).replace(/\s/g, '').toLowerCase();
    const rgb = /^rgb\((\d+),(\d+),(\d+)\)$/.exec(colour);
    const forms = rgb ? [colour, `rgba(${rgb[1]},${rgb[2]},${rgb[3]},`, `[${rgb[1]},${rgb[2]},${rgb[3]}]`] : [colour];
    assert.ok(forms.some((f) => src.includes(f.toLowerCase())), `${name}: ${colour} is no longer in ${file}`);
  }
});

test('every view has a section, and each line has a swatch, a term and one short sentence', () => {
  for (const [view, trace] of [['global', false], ['home', false], ['machine', false], ['global', true]]) {
    assert.ok(sections.some((s) => s.id === mapKeySection(view, trace)), `${view} ${trace}`);
  }
  assert.equal(mapKeySection('machine', true), 'trace');
  assert.equal(new Set(sections.map((s) => s.id)).size, sections.length);
  for (const [spec, term, text] of items) {
    assert.ok(term && term.length <= 28, term);
    assert.ok(text && text.length <= 100, `${term}: ${text.length} characters`);
    const svg = mkSwatch(spec, 'x');
    assert.ok(svg.startsWith('<svg '), term);
    assert.ok(!/undefined|NaN|\[object/.test(svg), `${term}: ${svg}`);
  }
});

test('gradient ids come from the caller, and the layers have their own section', () => {
  assert.match(mkSwatch({ t: 'fog', c: '#fff', line: '#000' }, 'mk7'), /id="mk7".*url\(#mk7\)/);
  assert.ok(sections.some((s) => s.id === 'layers'));
});
