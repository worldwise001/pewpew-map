'use strict';
// fog-of-war.js: an alternative to the path fog (render-routes.js): the whole map is under fog, and a place clears as saved routes
// and traffic pass through it (Settings > Layers > Fog style). The grid and its rules are in lib.js (fog*); this file only feeds
// it from the page's routes and hosts and paints it. Built to be cheap:
//   - the grid is 2592 cells; routes are turned into cell lists once, when they change (S.routesGen) or home moves, never per frame;
//   - once a second (and only while this style is on and the globe or flat map is showing) the grid decays in one pass and
//     the hosts that are busy light their route's cells;
//   - the fog is painted into a small offscreen canvas (opaque cells, so no seams) and multiplied over the map, upscaled with
//     smoothing for the blur. The globe repaints it while it turns; at rest, and on the flat map, only when the grid changes (<= 1 Hz).
S.fogStyle = ['path', 'war', 'none'].includes(params.get('fog')) ? params.get('fog') : store('fogstyle', 'path');
const FOW = { grid: fogGrid(), cells: new Map(), sig: '', lastTick: 0, key: '', at: 0, vis: [], cv: document.createElement('canvas'), lut: null, polys: [] };
const FOW_FOG = [108, 124, 162];   // what the unknown is multiplied by (the clear are multiplied by white: unchanged)
function setFogStyle(v) {
  S.fogStyle = v; save('fogstyle', v); FOW.key = '';
  const sel = document.getElementById('fogStyle'); if (sel && sel.value !== v) sel.value = v;
}
if (typeof SET_STATE !== 'undefined') SET_STATE.fogStyle = () => S.fogStyle;
{
  const sel = document.getElementById('fogStyle');
  if (sel) { sel.value = S.fogStyle; sel.addEventListener('change', () => setFogStyle(sel.value)); }
  const rst = document.getElementById('settings-reset');
  if (rst) rst.addEventListener('click', () => setFogStyle('path'));
}
// Routes -> cell lists, and what they have earned. Placed points only: an unplaced host never reveals anything.
function fowRoutes(now) {
  const sig = S.routesGen + '|' + S.home[0] + '|' + S.home[1] + '|' + Math.floor(now / 60000);   // places can arrive late: look again every minute
  if (sig === FOW.sig) return;
  FOW.sig = sig; FOW.cells.clear();
  const nowS = Date.now() / 1000;
  for (const [ip, v] of S.routes) {
    const h = S.hosts.get(ip);
    if (h && !routeHostOk(h)) continue;
    const cells = fogRouteCells(routePts(ip, v));
    FOW.cells.set(ip, cells);
    fogObserve(FOW.grid, cells, v.at ? fogAgeLevel(nowS - v.at) : 0.5);
  }
}
function fowTick(now) {
  if (now - FOW.lastTick < 1000 || document.hidden) return;
  const dt = FOW.lastTick ? (now - FOW.lastTick) / 1000 : 0; FOW.lastTick = now;
  fowRoutes(now);
  if (dt) fogDecay(FOW.grid, dt);
  for (const h of S.hosts.values()) if (h.act > 0.05 && isRemote(h)) {   // traffic now: clear the route's places, and glow
    const cells = FOW.cells.get(h.ip); if (!cells) continue;
    fogObserve(FOW.grid, cells, 1); fogObserve(FOW.grid, cells, 1, true);
  }
}
// Colour for a clarity level: opaque, so cells next to each other leave no seam when they are painted.
function fowColor(v) {
  if (!FOW.lut) FOW.lut = Array.from({ length: 65 }, (_, i) => { const t = i / 64, k = (c) => Math.round(c + (255 - c) * t); return `rgb(${k(FOW_FOG[0])},${k(FOW_FOG[1])},${k(FOW_FOG[2])})`; });
  return FOW.lut[Math.round(v * 64)];
}
const fowSize = (c, w, h) => { if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } };
// One cell as a path: a quad when it is all in front of the globe, else through the clipping projection.
function fowCellPath(f, i, gp, vlon, vlat) {
  const [x0, y0, x1, y1] = fogCellBox(i), cs = [[x0, y0], [x0, y1], [x1, y1], [x1, y0]];
  const r = Math.PI / 180, cx = Math.cos(vlat * r) * Math.cos(vlon * r), cy = Math.cos(vlat * r) * Math.sin(vlon * r), cz = Math.sin(vlat * r);
  let front = true;
  for (const [o, a] of cs) if (Math.cos(a * r) * Math.cos(o * r) * cx + Math.cos(a * r) * Math.sin(o * r) * cy + Math.sin(a * r) * cz < 0.02) { front = false; break; }
  f.beginPath();
  if (front) { cs.forEach((c, j) => { const p = ortho(c); j ? f.lineTo(p[0], p[1]) : f.moveTo(p[0], p[1]); }); f.closePath(); }
  else { const poly = FOW.polys[i] || (FOW.polys[i] = { type: 'Polygon', coordinates: [[...cs, cs[0]]] }); gp(poly); }
}
function fowGlobe(now) {
  fowTick(now);
  const [cx, cy] = ortho.translate(), R = ortho.scale(), g = FOW.grid;
  const q = Math.max(0.05, Math.min(0.25, 46 / R)), fw = Math.ceil(W * q), fh = Math.ceil(H * q);
  const key = [S.rot[0].toFixed(2), S.rot[1].toFixed(2), R.toFixed(1), cx, cy, W, H].join();
  if (key !== FOW.key || (g.v !== FOW.v && now - FOW.at > 900)) {   // the view moved, or the grid changed (at most once a second)
    FOW.key = key; FOW.v = g.v; FOW.at = now;
    fowSize(FOW.cv, fw, fh);
    const f = FOW.cv.getContext('2d'), vlon = -S.rot[0], vlat = -S.rot[1];
    f.setTransform(1, 0, 0, 1, 0, 0); f.fillStyle = '#fff'; f.fillRect(0, 0, fw, fh);
    f.setTransform(q, 0, 0, q, 0, 0); f.lineWidth = 1 / q; f.lineJoin = 'round';
    f.fillStyle = fowColor(0); f.beginPath(); f.arc(cx, cy, R, 0, 7); f.fill();   // the whole globe is fog; only the cells that are not get painted
    const gp = d3.geoPath(ortho, f);
    for (const i of fogVisibleCells(vlon, vlat, Math.PI / 2, FOW.vis)) {
      const v = fogLevel(g, i); if (v > 0.985 || v < 0.01) continue;
      const col = fowColor(v); f.fillStyle = col; f.strokeStyle = col;
      fowCellPath(f, i, gp, vlon, vlat); f.fill(); f.stroke();
    }
  }
  const x0 = Math.max(0, cx - R), y0 = Math.max(0, cy - R), x1 = Math.min(W, cx + R), y1 = Math.min(H, cy + R);
  if (x1 <= x0 || y1 <= y0) return;
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.clip();   // the layer is white outside the globe, but clipping keeps its blurred edge off the sky
  ctx.globalCompositeOperation = 'multiply'; ctx.imageSmoothingEnabled = true;
  ctx.drawImage(FOW.cv, x0 * q, y0 * q, (x1 - x0) * q, (y1 - y0) * q, x0, y0, x1 - x0, y1 - y0);
  ctx.restore();
}
// The flat map's fog is in world coordinates: painted once per grid change, drawn under the map's own zoom.
const FOW_FLAT = { cv: document.createElement('canvas'), key: '', v: -1, at: 0, box: null };
function fowFlat(now) {
  fowTick(now);
  const g = FOW.grid, key = flat.scale() + ',' + flat.translate().join();
  if (key !== FOW_FLAT.key) { FOW_FLAT.key = key; FOW_FLAT.v = -1; FOW_FLAT.box = d3.geoPath(flat).bounds({ type: 'Sphere' }); }
  const [[bx0, by0], [bx1, by1]] = FOW_FLAT.box, q = Math.min(1, 230 / (bx1 - bx0));
  if (g.v !== FOW_FLAT.v && (FOW_FLAT.v < 0 || now - FOW_FLAT.at > 900)) {
    FOW_FLAT.v = g.v; FOW_FLAT.at = now;
    const fw = Math.ceil((bx1 - bx0) * q), fh = Math.ceil((by1 - by0) * q);
    fowSize(FOW_FLAT.cv, fw, fh);
    const f = FOW_FLAT.cv.getContext('2d');
    f.setTransform(1, 0, 0, 1, 0, 0); f.fillStyle = '#fff'; f.fillRect(0, 0, fw, fh);
    f.setTransform(q, 0, 0, q, -bx0 * q, -by0 * q); f.lineWidth = 1 / q; f.lineJoin = 'round';
    if (flatPaths && flatPaths.sphere) { f.fillStyle = fowColor(0); f.fill(flatPaths.sphere); }
    for (let i = 0; i < FOG_N; i++) {
      const v = fogLevel(g, i); if (v > 0.985 || v < 0.01) continue;
      const [x0, y0, x1, y1] = fogCellBox(i), col = fowColor(v);
      f.fillStyle = col; f.strokeStyle = col; f.beginPath();
      [[x0, y0], [x0, y1], [x1, y1], [x1, y0]].forEach((c, j) => { const p = flat(c); j ? f.lineTo(p[0], p[1]) : f.moveTo(p[0], p[1]); });
      f.closePath(); f.fill(); f.stroke();
    }
  }
  ctx.save();
  const sp = flatPaths && flatPaths.sphere; if (sp) ctx.clip(sp);
  ctx.globalCompositeOperation = 'multiply'; ctx.imageSmoothingEnabled = true;
  ctx.drawImage(FOW_FLAT.cv, bx0, by0, bx1 - bx0, by1 - by0);
  ctx.restore();
}
