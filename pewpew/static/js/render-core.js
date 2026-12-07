'use strict';
// render-core.js: render loop, fade, globe base layer, drawGlobe/drawFlat
// ------------------------------------------------------------------ render loop
// Dots grow with the traffic through them over a window of about a minute (a decayed byte count), not the last packet.
const WIN_TAU = 45;   // seconds: a packet counts for roughly this long (winSize is in lib.js)
let lastFrame = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now;
  const decay = Math.exp(-dt / 1.6);
  const wdecay = Math.exp(-dt / WIN_TAU);
  const rdecay = Math.exp(-dt / RATE_TAU);
  for (const h of S.hosts.values()) { h.act *= decay; if (h.win) h.win *= wdecay; if (h.rwP) { h.rwP *= rdecay; h.rwB *= rdecay; if (h.rwP < 0.01) h.rwP = h.rwB = 0; } }
  for (const l of S.links.values()) { if (l.rwP) { l.rwP *= rdecay; l.rwB *= rdecay; if (l.rwP < 0.01) l.rwP = l.rwB = 0; } l.act *= decay; l.errAct *= Math.exp(-dt / 6); }
  for (const d of S.devices.values()) d.act *= decay;
  for (const l of S.devLinks.values()) l.act *= decay;
  internetNode.act *= decay;

  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!document.body.classList.contains('transparent')) { ctx.fillStyle = '#04060c'; ctx.fillRect(0, 0, W, H); }
  const scene = sceneKey();
  if (TR.on) { drawTraceView(now); requestAnimationFrame(frame); return; }   // the Trace tool's own view (view-trace.js)
  if (S.view === 'machine') { requestAnimationFrame(frame); return; }   // metrics only: nothing to draw
  if (scene === 'globe') {
    if (S.spin && now - S.lastInteract > 4000 && !S.sel) S.rot[0] += dt * 4;
    setupOrtho();
    drawGlobe(now);
    drawTrace(now, 1);
    drawProjectiles(now, 1);
    drawGlobalLabels(null);
  } else {
    const z = S.zt[scene];
    ctx.setTransform(DPR * z.k, 0, 0, DPR * z.k, DPR * z.x, DPR * z.y);
    if (scene === 'flat') { drawFlat(now, z.k); drawTrace(now, z.k); } else { sim.tick(); clampNodes(); drawHome(now, z.k); }
    drawProjectiles(now, scene === 'flat' ? zs(z.k) : 1);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    if (scene === 'flat') drawGlobalLabels(z); else drawHomeLabels(z);
  }
  requestAnimationFrame(frame);
}
function clampNodes() {
  for (const d of S.devices.values()) {
    if (d.x == null) continue;
    d.x = Math.max(60, Math.min(W - 60, d.x));
    d.y = Math.max(EMBED ? 60 : 150, Math.min(H - 80, d.y));
  }
}
function selHas(ip) {
  const s = S.sel; if (!s) return false;
  if (s.type === 'host') return (s.ips ? s.ips.includes(ip) : s.ip === ip) || !!(s.dests && s.dests.has(ip));   // a router also lights the hosts whose path crosses it
  if (s.type === 'place') return s.ips.includes(ip);
  if (s.type === 'hop') return !!S.hopDots.get(s.key)?.dests.has(ip);  // highlight hosts whose route passes here
  return s.a === ip || s.b === ip;
}
// Dots that haven't been hit lately fade out (toggle with the ◐ button / d key).
const FADE_MS = 5 * 60e3, FADE_FLOOR = 0.12;
const idleCut = () => S.fade ? performance.now() - 10 * 60e3 : -Infinity;
function freshness(seen, now = performance.now()) {
  if (!S.fade) return 1;
  const t = Math.min(1, Math.max(0, (now - (seen || 0)) / FADE_MS));
  return FADE_FLOOR + (1 - FADE_FLOOR) * (1 - t) * (1 - t);  // eases out: bright for a while, then dims
}
function linkVisible(l) {
  const ha = S.hosts.get(l.a), hb = S.hosts.get(l.b);
  if (!ha || !hb || isRemote(ha) === isRemote(hb)) return null;
  if (S.inboundOnly && !l.inb) return null;
  if (l.e && hiddenNow(l.e)) return null;
  const r = isRemote(ha) ? ha : hb;
  return shown(r) ? r : null;
}
function linkColor(l) {
  if (S.mode === 'health' && l.errAct > 0.3) return l.errAct > 1.3 ? '#ef4444' : '#facc15';
  return l.e ? colorOf(l.e) : '#64748b';
}
function remoteDotColor(h) {
  if (S.mode === 'dir' && h.inb) return '#f43f5e';
  return h.geo && h.geo.lat != null ? '#f43f5e' : '#94a3b8';
}

// The globe's static layers (sphere, graticule, land, borders, cable/IXP overlay) only change when the
// view does. Projecting them through d3 every frame allocated ~50 MB/s, so they are drawn once into an
// offscreen canvas and redrawn only when the rotation, zoom, size or data changes.
const GRATICULE = d3.geoGraticule10();
const globeBase = document.createElement('canvas');
let globeBaseKey = '', globeMoveKey = '', globeMoveAt = 0;
function globeBaseLayer() {
  const [cx, cy] = ortho.translate(), R = ortho.scale();
  const rk = S.rot[0].toFixed(2) + S.rot[1].toFixed(2) + R.toFixed(1), nowT = performance.now();
  if (rk !== globeMoveKey) { globeMoveKey = rk; globeMoveAt = nowT; }
  const fine = !!feats10 && S.gz >= ZOOM10 && nowT - globeMoveAt > 250;   // 10m only while the globe is at rest
  const key = [S.rot[0].toFixed(2), S.rot[1].toFixed(2), R.toFixed(1), cx, cy, W, H, DPR, !!globeLand, fine, !!world50, !!lakesGeo,
    S.showInfra && S.infra ? S.infra.cables.length + S.infra.ixps.length + (S.infra.landings || []).length : 0].join();
  if (key === globeBaseKey) return globeBase;
  globeBaseKey = key;
  if (globeBase.width !== W * DPR || globeBase.height !== H * DPR) { globeBase.width = W * DPR; globeBase.height = H * DPR; }
  const c = globeBase.getContext('2d');
  c.setTransform(DPR, 0, 0, DPR, 0, 0); c.clearRect(0, 0, W, H);
  const glow = c.createRadialGradient(cx, cy, R * 0.95, cx, cy, R * 1.18);
  glow.addColorStop(0, '#38bdf833'); glow.addColorStop(1, '#38bdf800');
  c.fillStyle = glow; c.beginPath(); c.arc(cx, cy, R * 1.18, 0, 7); c.fill();
  const shade = c.createRadialGradient(cx - R * 0.35, cy - R * 0.35, R * 0.1, cx, cy, R);
  shade.addColorStop(0, '#0d1b33'); shade.addColorStop(1, '#050a16');
  c.fillStyle = shade; c.beginPath(); c.arc(cx, cy, R, 0, 7); c.fill();
  const gp = d3.geoPath(ortho, c);
  c.beginPath(); gp(GRATICULE); c.strokeStyle = '#13233f'; c.lineWidth = 0.5; c.stroke();
  if (fine) {   // 10m: only the countries whose bounding circle meets the visible cap
    const view = [-S.rot[0], -S.rot[1]], vr = Math.asin(Math.min(1, Math.hypot(W, H) / 2 / R));
    c.beginPath();
    for (const x of feats10) if (d3.geoDistance(view, x.c) < vr + x.r) gp(x.f);
    c.fillStyle = '#16294a'; c.fill(); c.strokeStyle = '#2a4a7a'; c.lineWidth = 0.5; c.stroke();
  } else if (globeLand) {
    c.beginPath(); gp(globeLand); c.fillStyle = '#16294a'; c.fill();
    c.beginPath(); gp(globeBorders); c.strokeStyle = '#2a4a7a'; c.lineWidth = 0.5; c.stroke();
  }
  if (lakesGeo) { c.beginPath(); gp(lakesGeo); c.fillStyle = '#081225'; c.fill(); }   // lakes over the land
  drawInfra(1, gp, c, 'base');
  c.beginPath(); c.arc(cx, cy, R, 0, 7); c.strokeStyle = '#2a4a7a'; c.lineWidth = 1; c.stroke();
  return globeBase;
}
function drawGlobe(now) {
  if (S.gz >= ZOOM10) load10();
  ctx.drawImage(globeBaseLayer(), 0, 0, W, H);
  if (S.fogStyle === 'war') fowGlobe(now);
  if (cableHot.size) drawInfra(1, d3.geoPath(ortho, ctx), ctx, 'hot');
  drawHubs(1);
  drawInfraHighlight(1, d3.geoPath(ortho, ctx));
  drawBackbone(1);
  drawTrunks(1);
  drawLinksAndDots(now, 1);
  drawPing(1);
}
function drawFlat(now, k) {
  if (k >= ZOOM10) load10();
  ctx.fillStyle = '#060b17'; ctx.fill(flatPaths.sphere);
  ctx.lineWidth = 0.5 / k; ctx.strokeStyle = '#0f1c33'; ctx.stroke(flatPaths.grat);
  const fine = k >= ZOOM10 && flatPaths.land10;
  if (flatPaths.land) {
    ctx.fillStyle = '#122039'; ctx.fill(fine ? flatPaths.land10 : flatPaths.land);
    if (flatPaths.lakes) { ctx.fillStyle = '#060b17'; ctx.fill(flatPaths.lakes); }   // water over the land
    ctx.lineWidth = 0.5 / k; ctx.strokeStyle = '#24406b'; ctx.stroke(fine ? flatPaths.borders10 : flatPaths.borders);
  }
  if (S.fogStyle === 'war') fowFlat(now);   // the fog is only the surface: cables, hubs, routes and packets are all drawn after it
  drawInfra(k, null);
  ctx.lineWidth = 0.8 / k; ctx.strokeStyle = '#1a2d4d'; ctx.stroke(flatPaths.sphere);
  drawHubs(k);
  drawInfraHighlight(k, null);
  drawBackbone(k);
  drawTrunks(k);
  drawLinksAndDots(now, k);
  drawPing(k);
}
