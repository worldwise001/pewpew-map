'use strict';
const test = require('node:test');
const assert = require('node:assert');

test('layer order: the base map first, then the layers, then everything that is data', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'pewpew', 'static', 'js', 'render-core.js'), 'utf8');
  const body = (name) => { const i = src.indexOf('function ' + name + '('); return src.slice(i, src.indexOf('\n}\n', i)); };
  const order = (code, list) => { const at = list.map((s) => code.indexOf(s)); assert.ok(at.every((x) => x >= 0), String(list)); assert.deepStrictEqual([...at].sort((a, b) => a - b), at, 'order: ' + list); };
  order(body('drawGlobe'), ['globeBaseLayer()', 'drawBackbone(', 'drawTrunks(', 'drawLinksAndDots(', 'drawPing(']);
  order(body('drawFlat'), ['ctx.fill(flatPaths.sphere)', 'drawInfra(', 'drawBackbone(', 'drawLinksAndDots(']);
  const frame = src.slice(src.indexOf('function frame('), src.indexOf('function clampNodes'));   // saved routes, traces, packets and labels come after drawGlobe/drawFlat
  order(frame, ['drawGlobe(now)', 'drawTrace(now, 1)', 'drawProjectiles(now, 1)', 'drawGlobalLabels(null)']);
  assert.ok(frame.indexOf('drawTraceView') < frame.indexOf('drawGlobe(now)') && /drawTraceView\(now\); requestAnimationFrame\(frame\); return;/.test(frame), 'the Trace tool has its own view');
});
