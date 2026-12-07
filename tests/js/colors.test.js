'use strict';
// The palette (pewpew/static/lib-colors.js) measured, not eyeballed: colours drawn together stay apart in normal vision and under simulated
// protanopia, deuteranopia and tritanopia (Machado, Oliveira and Fernandes 2009, severity 1), and every colour reads on the dark map.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PAL, SELECTED_ROUTE_COLOR } = require('../../pewpew/static/lib-colors.js');

const MACHADO = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
const linear = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
function oklab(hex, kind) {
  const rgb = linear(hex), [r, g, b] = MACHADO[kind].map((row) => Math.max(0, Math.min(1, row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2])));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const apart = (a, b, kind) => 100 * Math.hypot(...oklab(a, kind).map((v, i) => v - oklab(b, kind)[i]));
const luminance = (hex) => { const [r, g, b] = linear(hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };

// Colours that share a view and mean different things. floor: the least OKLab distance (x100) in any of the four visions; 8 is the usual target.
const GROUPS = {
  'colour by application': ['blue violet amber green pink yellow grey deepblue rose', 8],
  'colour by transport': ['deepblue amber yellow grey violet', 8],
  'colour by encryption': ['green amber grey violet', 8],
  'colour by errors': ['blue yellow red', 15],
  'colour by cast': ['blue violet amber', 8],
  'colour by direction': ['blue green rose grey violet', 8],
  'Home node kinds': ['blue amber lime pink dimgrey rose', 5.5],   // multicast against remote: each node is named
  'Home ISP chain': ['grey teal blue dimgrey', 6],                // folded hops say "N hops"
  'table text': ['errtext warntext', 12],
};
for (const [name, [list, floor]] of Object.entries(GROUPS)) {
  test(`${name}: every pair stays apart in each vision`, () => {
    const keys = list.split(' ');
    for (const kind of Object.keys(MACHADO)) {
      keys.forEach((a, i) => keys.slice(i + 1).forEach((b) => {
        const d = apart(PAL[a], PAL[b], kind);
        assert.ok(d >= floor, `${a} and ${b}: ${d.toFixed(1)} under ${kind}, wants ${floor}`);
      }));
    }
  });
}

// Saved routes (teal), hop dots and fog (neutral) and landings (tan) differ from the selection by weight too: wider, solid, ringed.
test('the selected colour stays apart from every traffic, state and node colour', () => {
  for (const kind of Object.keys(MACHADO)) {
    for (const key of 'blue deepblue violet green lime yellow amber red rose pink grey'.split(' ')) {
      const d = apart(SELECTED_ROUTE_COLOR, PAL[key], kind);
      assert.ok(d >= 8, `${key}: ${d.toFixed(1)} under ${kind}`);
    }
  }
});

test('every colour has at least 3:1 contrast on the map\'s land', () => {
  const land = luminance('#16294a');
  for (const [name, hex] of Object.entries(PAL)) assert.ok((luminance(hex) + 0.05) / (land + 0.05) >= 3, name);
});

test('CSS takes its meaning colours from the palette, by name', () => {
  const dir = path.join(__dirname, '..', '..', 'pewpew', 'static');
  for (const file of ['css/panes.css', 'css/machine.css', 'view-trace.css', 'hits.css']) {
    for (const [, name] of fs.readFileSync(path.join(dir, file), 'utf8').matchAll(/var\(--c-([a-z]+)\)/g)) assert.ok(PAL[name], `${file}: --c-${name}`);
  }
});
