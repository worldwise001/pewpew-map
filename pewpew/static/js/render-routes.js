'use strict';
// render-routes.js: saved traceroute lines on the map
// Arrowheads show who started the connection: pointing away from home for outbound hosts, toward it for inbound ones.
// Every saved traceroute stays on the map as a thin faint line, whether or not its host has traffic now or is selected:
// a path you found out about does not disappear because its host went quiet. Shared stretches are drawn once.
function routePts(ip, v) {   // home, the saved path, then the host's own dot when the path stops short of it
  const pts = [S.home, ...(v.full || v.path)], h = S.hosts.get(ip);
  if (h?.ll && !h.unknown && d3.geoDistance(pts[pts.length - 1], h.ll) > 0.004) pts.push(h.ll);   // an unplaced host's dot is a placeholder, never a line end
  return pts;
}
function drawSavedRoutes(k) {
  if (!S.follow || !S.routes.size) return;
  const selIp = S.sel?.type === 'host' ? S.sel.ip : null, seen = new Set(), arrows = [];
  ctx.lineCap = 'round'; ctx.lineWidth = 0.8 / k; ctx.strokeStyle = '#5eead4'; ctx.globalAlpha = 0.17;
  for (const [ip, v] of S.routes) {
    if (ip === selIp) continue;   // the selected host has its own, brighter trace
    if (S.hosts.has(ip) && !routeHostOk(S.hosts.get(ip))) continue;   // never a line to a host with no place
    const pts = routePts(ip, v), h = S.hosts.get(ip), inward = !!h && h.inb > (h.outb || 0);   // who started the connection
    for (let i = 1; i < pts.length; i++) {
      const key = llKey(pts[i - 1]) + '>' + llKey(pts[i]), akey = key + (inward ? 'i' : 'o');
      if (!seen.has(key)) { seen.add(key); strokeArc(pts[i - 1], pts[i], 6); }
      if (!seen.has(akey)) { seen.add(akey); arrows.push([pts[i - 1], pts[i], inward]); }
    }
  }
  if (S.stretch && S.stretch.length) {   // the stretch every listed route shares
    ctx.lineWidth = 3.2 / k; ctx.globalAlpha = 0.55; ctx.strokeStyle = '#a7f3d0';
    for (const [a, b] of S.stretch) strokeArc(a, b, 6);
    ctx.strokeStyle = '#5eead4';
  }
  for (const [set, w, a] of [[S.litRoutes, 1.6, 0.6], [S.hotRoutes, 2.2, 0.9]]) {   // a chosen branch, then the route under the pointer
    if (!set.size) continue;
    ctx.lineWidth = w / k; ctx.globalAlpha = a;
    const drawn = new Set();
    for (const ip of set) {
      const v = S.routes.get(ip); if (!v) continue;
      const pts = routePts(ip, v);
      for (let i = 1; i < pts.length; i++) { const key = llKey(pts[i - 1]) + '>' + llKey(pts[i]); if (!drawn.has(key)) { drawn.add(key); strokeArc(pts[i - 1], pts[i], 6); } }
    }
  }
  if ((S.globe ? S.gz : k) >= 1.5) {   // arrowheads point away from home; only once zoomed in, or they would crowd the map
    ctx.fillStyle = '#5eead4'; ctx.globalAlpha = 0.5; ctx.beginPath();
    const L = 4 / k;
    for (const [a, b, inward] of arrows) {
      const t = inward ? 0.44 : 0.56, m = arcPoint(a, b, t), n = arcPoint(a, b, t + (inward ? -0.04 : 0.04));   // inbound heads home, outbound away
      if (!m[2] || !n[2]) continue;
      const dx = n[0] - m[0], dy = n[1] - m[1], d = Math.hypot(dx, dy);
      if (d < 1e-9) continue;
      const ux = dx / d, uy = dy / d;
      ctx.moveTo(m[0] + ux * L, m[1] + uy * L);
      ctx.lineTo(m[0] - ux * L * 0.6 - uy * L * 0.6, m[1] - uy * L * 0.6 + ux * L * 0.6);
      ctx.lineTo(m[0] - ux * L * 0.6 + uy * L * 0.6, m[1] - uy * L * 0.6 - ux * L * 0.6);
      ctx.closePath();
    }
    ctx.fill();
  }
  ctx.globalAlpha = 1; ctx.lineCap = 'butt';
}
