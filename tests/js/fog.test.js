'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../../pewpew/static/lib.js');

test('fogIndex: cells cover the globe, wrap in longitude and clamp in latitude', () => {
  assert.strictEqual(L.FOG_N, 2592);
  assert.strictEqual(L.fogIndex(-180, -90), 0);
  assert.strictEqual(L.fogIndex(179.99, 89.99), L.FOG_N - 1);
  assert.strictEqual(L.fogIndex(180, 0), L.fogIndex(-180, 0));
  assert.strictEqual(L.fogIndex(540.5, 0), L.fogIndex(-179.5, 0));
  assert.strictEqual(L.fogIndex(0, 95), L.fogIndex(0, 89.9));
  const [lon, lat] = L.fogCellLL(L.fogIndex(-122.4, 37.8));
  assert.ok(Math.abs(lon + 122.4) <= L.FOG_DEG && Math.abs(lat - 37.8) <= L.FOG_DEG);
  assert.strictEqual(L.fogIndex(lon, lat), L.fogIndex(-122.4, 37.8));
  const [x0, y0, x1, y1] = L.fogCellBox(L.fogIndex(10, 10));
  assert.ok(x0 <= 10 && 10 < x1 && y0 <= 10 && 10 < y1);
});

test('fogSegCells: a path touches every cell it crosses, in order, and the short way round', () => {
  const c = L.fogSegCells([0, 0.5], [30, 0.5], []);
  assert.strictEqual(c.length, 7);
  assert.deepStrictEqual(c, [...new Set(c)]);
  assert.strictEqual(c[0], L.fogIndex(0, 0.5));
  assert.strictEqual(c[c.length - 1], L.fogIndex(30, 0.5));
  const w = L.fogSegCells([175, 0.5], [-175, 0.5], []);   // across the antimeridian: two or three cells, not 72
  assert.ok(w.length <= 3, String(w.length));
  assert.deepStrictEqual(L.fogSegCells([10, 10], [10, 10], []), [L.fogIndex(10, 10)]);
  const g = L.fogSegCells([-122, 37], [2, 49], []);   // San Francisco to near Paris bends north of the straight line
  assert.ok(g.some((i) => L.fogCellLL(i)[1] > 55));
});

test('fogRouteCells: unique cells, null points break the line', () => {
  const cells = L.fogRouteCells([[0, 0.5], [10, 0.5], null, [100, 40]]);
  assert.ok(cells instanceof Int16Array);
  assert.strictEqual(new Set(cells).size, cells.length);
  assert.ok(cells.includes(L.fogIndex(100, 40)) && cells.includes(L.fogIndex(5, 0.5)));
  assert.ok(!cells.includes(L.fogIndex(60, 20)));   // nothing was drawn between 10,0.5 and 100,40
});

test('fogObserve / fogLevel: a cell keeps the clearest it has had; live is separate', () => {
  const g = L.fogGrid(), c = L.fogIndex(5, 5);
  assert.strictEqual(L.fogLevel(g, c), 0);
  assert.ok(L.fogObserve(g, [c], 0.4));
  assert.ok(!L.fogObserve(g, [c], 0.2));
  assert.ok(L.fogObserve(g, [c], 1));
  assert.strictEqual(g.v, 2);
  assert.ok(L.fogObserve(g, Int16Array.of(c + 1), 0.7, true));
  assert.strictEqual(L.fogLevel(g, c + 1), Math.fround(0.7));
  assert.strictEqual(g.clar[c + 1], 0);
});

test('fogDecay: clarity fades over hours, the live glow over a minute, and zeros stay put', () => {
  const g = L.fogGrid();
  assert.ok(!L.fogDecay(g, 1));
  L.fogObserve(g, [3], 1); L.fogObserve(g, [4], 1, true);
  L.fogDecay(g, 60);
  assert.ok(g.clar[3] > 0.99);
  assert.ok(g.live[4] < 0.3 && g.live[4] > 0.2);
  L.fogDecay(g, 3600 * 24 * 7);
  assert.strictEqual(g.clar[3], 0);
  assert.strictEqual(g.live[4], 0);
  assert.strictEqual(L.fogAgeLevel(0), 1);
  assert.ok(Math.abs(L.fogAgeLevel(L.FOG_TAU_CLEAR) - Math.exp(-1)) < 1e-9);
  assert.strictEqual(L.fogAgeLevel(-5), 1);
});

test('fogVisibleCells: only the hemisphere in view (plus a margin)', () => {
  const half = L.fogVisibleCells(0, 0, Math.PI / 2);
  assert.ok(half.length > L.FOG_N * 0.45 && half.length < L.FOG_N * 0.62, String(half.length));
  assert.ok(half.includes(L.fogIndex(0, 0)) && !half.includes(L.fogIndex(180, 0)));
  const small = L.fogVisibleCells(100, 40, 0.1);
  assert.ok(small.length >= 1 && small.length < 40 && small.includes(L.fogIndex(100, 40)));
  assert.strictEqual(L.fogVisibleCells(0, 0, Math.PI).length, L.FOG_N);
  const buf = []; assert.strictEqual(L.fogVisibleCells(0, 0, 0.5, buf), buf);
});

test('layer order: the fog is the surface, drawn after the base map and before everything that is data', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'pewpew', 'static', 'js', 'render-core.js'), 'utf8');
  const body = (name) => { const i = src.indexOf('function ' + name + '('); return src.slice(i, src.indexOf('\n}\n', i)); };
  const order = (code, list) => { const at = list.map((s) => code.indexOf(s)); assert.ok(at.every((x) => x >= 0), String(list)); assert.deepStrictEqual([...at].sort((a, b) => a - b), at, 'order: ' + list); };
  order(body('drawGlobe'), ['globeBaseLayer()', 'fowGlobe(', 'drawHubs(', 'drawBackbone(', 'drawTrunks(', 'drawLinksAndDots(', 'drawPing(']);
  order(body('drawFlat'), ['ctx.fill(flatPaths.sphere)', 'fowFlat(', 'drawInfra(', 'drawHubs(', 'drawBackbone(', 'drawLinksAndDots(']);
  const frame = src.slice(src.indexOf('function frame('), src.indexOf('function clampNodes'));   // saved routes, traces, packets and labels come after drawGlobe/drawFlat
  order(frame, ['drawGlobe(now)', 'drawTrace(now, 1)', 'drawProjectiles(now, 1)', 'drawGlobalLabels(null)']);
  assert.ok(frame.indexOf('drawTraceView') < frame.indexOf('drawGlobe(now)') && /drawTraceView\(now\); requestAnimationFrame\(frame\); return;/.test(frame), 'the Trace tool has its own view, with no fog');
});
