'use strict';
// render-routes.js: saved traceroute lines on the map
// Every saved traceroute stays on the map as a thin faint line, whether or not its host has traffic now or is selected:
// a path you found out about does not disappear because its host went quiet. Shared stretches are drawn once.
function routePts(ip, v) {   // home, the saved path, then the host's own dot when the path stops short of it
  const pts = [S.home, ...(v.full || v.path).filter(isDrawable)], h = S.hosts.get(ip);   // a hop at the placeholder or 0,0 is not a place
  if (isPlaced(h) && d3.geoDistance(pts[pts.length - 1], h.ll) > 0.004) pts.push(h.ll);   // an unplaced host's dot is a placeholder, never a line end
  return pts;
}
// Fog stands in for the line where hops did not reply. Over the first `f.frac` of the segment the route line fades out into the fog,
// is gone in the middle and fades back in (fogDensity: thickest in the centre, nothing at the ends), the fog being a soft grey band
// as wide as the traffic over it; what is left of the segment is a faint dashed bridge. Cheap: a few short strokes per piece.
const FOG_PIECES = 8;
function drawFog(a, b, k, boost, f, wm = FOG_W_MIN) {
  const fr = f.frac == null ? 1 : f.frac;
  ctx.save(); ctx.lineCap = 'round';
  for (let i = 0; i < FOG_PIECES; i++) {
    const t0 = fr * i / FOG_PIECES, t1 = fr * (i + 1) / FOG_PIECES, d = fogDensity((i + 0.5) / FOG_PIECES);
    ctx.setLineDash([]); ctx.strokeStyle = PAL.teal; ctx.lineWidth = 0.8 * Math.max(1, wm) / k; ctx.globalAlpha = 0.17 * boost * (1 - d); if (ctx.globalAlpha > 0.01) strokeArcPart(a, b, t0, t1, 2);   // the line, fading out
    if (d < 0.02) continue;
    ctx.strokeStyle = PAL.neutral;
    ctx.lineWidth = 9 * wm / k; ctx.globalAlpha = 0.07 * boost * d; strokeArcPart(a, b, t0, t1, 2);
    ctx.lineWidth = 5 * wm / k; ctx.globalAlpha = 0.13 * boost * d; strokeArcPart(a, b, t0, t1, 2);
  }
  if (fr < 0.995) { ctx.strokeStyle = PAL.teal; ctx.setLineDash([4 / k, 3 / k]); ctx.lineWidth = 0.8 * Math.max(1, wm) / k; ctx.globalAlpha = 0.17 * boost; strokeArcPart(a, b, fr, 1); }
  ctx.restore();
}
const NO_FOG = new Map();
// The drawn width multiplier of each fog segment (key -> {w, t}), eased toward its use every frame; entries not touched this frame go.
const fogWidths = new Map();
function fogWidthOf(key, use, now) {
  const target = use ? fogUsageWidth(use.pps, use.bps) : FOG_W_MIN, e = fogWidths.get(key) || { w: null, t: now };
  e.w = easeWidth(e.w, target, now - e.t); e.t = now; fogWidths.set(key, e);
  return e.w;
}
// The fog segments of a route drawn through `pts` (see routeFog), cached on the route until its points or its destination's round trip change.
function fogOf(ip, v, pts) {
  if (S.fogStyle !== 'path') return NO_FOG;   // Fog style: none
  const rtt = destRttOf(S.hosts.get(ip), v, ip), est = S.hosts.get(ip)?.hop_est ?? null;
  const sig = pts.length + '|' + llKey(pts[pts.length - 1]) + '|' + (rtt == null ? '' : Math.round(rtt)) + '|' + (est ?? ''), c = v._fog;
  if (c && c.sig === sig) return c.map;
  const map = routeFog(pts, v, ip, rtt, est); v._fog = { sig, map }; return map;
}
// What the open pane highlights: `ips` have their saved route drawn in the selected colour here; `traced` says the selected host's own trace is drawn in the selected colour
// by drawTrace instead (trace.js), so its saved line is not drawn twice. Either one dims everything else.
function routeFocus() {
  const sel = S.sel, host = sel?.type === 'host' ? S.traces.get(sel.ip) : null, traced = !!host?.hops?.length && tracePoints(host).length > 1;
  const has = (ip) => S.routes.has(ip) && (!S.hosts.has(ip) || routeHostOk(S.hosts.get(ip))) && !(traced && ip === sel.ip);
  const ips = focusDests(sel, has);
  return { ips: new Set(ips), traced, on: traced || ips.length > 0 };
}
// What is being examined is one solid line of one width, whatever lit it; how strong it is says which of them it is.
const SEL_W = 2.2;
// Routes drawn over the faint ones: [destinations, alpha, fog boost], in the selected colour, with fog where hops did not reply.
function drawSelRoutes(sets, k, now) {
  for (const [set, a, boost] of sets) {
    if (!set.size) continue;
    ctx.lineWidth = SEL_W / k; ctx.globalAlpha = a; ctx.strokeStyle = SELECTED_ROUTE_COLOR;   // the route being examined is in the selected colour (fog keeps its own colours)
    const drawn = new Set();
    for (const ip of set) {
      const v = S.routes.get(ip); if (!v) continue;
      const pts = routePts(ip, v);
      const fog = fogOf(ip, v, pts);
      for (let i = 1; i < pts.length; i++) {
        const key = llKey(pts[i - 1]) + '>' + llKey(pts[i]);
        if (drawn.has(key)) continue;
        drawn.add(key);
        if (fog.has(i)) { const sw = ctx.strokeStyle; drawFog(pts[i - 1], pts[i], k, boost, fog.get(i), fogWidths.get(key)?.w ?? FOG_W_MIN); ctx.strokeStyle = sw; } else strokeArc(pts[i - 1], pts[i], 6);
      }
    }
  }
}
function drawSavedRoutes(k) {
  if (!S.routes.size) return;
  const focus = routeFocus();
  if (!S.follow) {   // routes are switched off: the one being examined still shows
    ctx.lineCap = 'round'; drawSelRoutes([[focus.ips, 0.9, 2.5]], k, performance.now()); ctx.globalAlpha = 1; ctx.lineCap = 'butt';
    return;
  }
  const fogUse = new Map(), selIp = S.sel?.type === 'host' ? S.sel.ip : null, seen = new Set(), fogSegs = [], now = performance.now();
  const segSel = S.sel?.type === 'segment' ? S.sel : null;   // a chosen segment: the rest of the routes dim, it is drawn in the selected colour below
  ctx.lineCap = 'round'; ctx.lineWidth = 0.8 / k; ctx.strokeStyle = PAL.teal; ctx.globalAlpha = segSel || focus.on ? 0.06 : 0.17;
  for (const [ip, v] of S.routes) {
    if (ip === selIp) continue;   // the selected host has its own, brighter trace
    if (S.hosts.has(ip) && !routeHostOk(S.hosts.get(ip))) continue;   // never a line to a host with no place
    const pts = routePts(ip, v), h = S.hosts.get(ip);
    const fog = fogOf(ip, v, pts), rate = h ? rateOf(h) : null;
    for (let i = 1; i < pts.length; i++) {
      const key = llKey(pts[i - 1]) + '>' + llKey(pts[i]);
      if (fog.has(i) && rate) { const u = fogUse.get(key) || { pps: 0, bps: 0 }; u.pps += rate.pps; u.bps += rate.bps; fogUse.set(key, u); }   // the traffic of every route over this gap
      if (fog.has(i)) { if (!seen.has(key)) { seen.add(key); fogSegs.push([pts[i - 1], pts[i], fog.get(i)]); } continue; }   // fog, not a line (drawn below)
      if (!seen.has(key)) { seen.add(key); strokeArc(pts[i - 1], pts[i], 6); }
    }
  }
  const fogKeys = new Set();
  for (const [a, b, f] of fogSegs) { const key = llKey(a) + '>' + llKey(b); fogKeys.add(key); drawFog(a, b, k, segSel || focus.on ? 0.3 : 1, f, fogWidthOf(key, fogUse.get(key), now)); }
  for (const key of fogWidths.keys()) if (!fogKeys.has(key)) fogWidths.delete(key);
  ctx.lineCap = 'round'; ctx.strokeStyle = PAL.teal;
  if (segSel) {
    for (const r of S.routes.keys()) {
      const v = S.routes.get(r), pts = routePts(r, v), s = routeSegs(pts).find((x) => x.key === segSel.key); if (!s) continue;
      const f = fogOf(r, v, pts).get(s.i);
      ctx.lineWidth = SEL_W / k; ctx.globalAlpha = 0.95; ctx.strokeStyle = SELECTED_ROUTE_COLOR;
      if (f) drawFog(s.a, s.b, k, 4, f, fogWidths.get(s.key)?.w ?? FOG_W_MIN); else strokeArc(s.a, s.b, 6);
      break;   // the same two places for every route that shares it: one drawing
    }
  }
  if (S.stretch && S.stretch.length) {   // the stretch every listed route shares
    ctx.lineWidth = SEL_W / k; ctx.globalAlpha = 0.95; ctx.strokeStyle = SELECTED_ROUTE_COLOR;   // brighter than the routes it is shared by
    for (const [a, b] of S.stretch) strokeArc(a, b, 6);
    ctx.strokeStyle = PAL.teal;
  }
  drawSelRoutes([[focus.ips, 0.9, 2.5], [S.litRoutes, 0.45, 2.5], [S.hotRoutes, 0.95, 4]], k, now);   // the open pane's, a chosen branch, the one under the pointer
  ctx.globalAlpha = 1; ctx.lineCap = 'butt';
}
