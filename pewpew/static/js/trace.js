'use strict';
// trace.js: traceroute overlay
// ------------------------------------------------------------------ traceroute overlay
function tracePoints(tr) {
  const pts = [{ ll: S.home, hop: null }];
  for (const h of tr.hops) if (h.geo && h.geo.lat != null && isDrawable([h.geo.lon, h.geo.lat])) pts.push({ ll: [h.geo.lon, h.geo.lat], hop: h });
  const tgt = S.hosts.get(tr.ip);
  if (isPlaced(tgt) && (!pts.length || pts[pts.length - 1].hop?.ip !== tr.ip)) pts.push({ ll: tgt.ll, hop: { ip: tr.ip, ttl: '★' } });
  return pts;
}
function drawKeptTraces(k) {
  const sel = S.sel?.type === 'host' ? S.sel.ip : null, faint = routeFocus().on ? 0.15 : 0.55;   // others dim while a route is examined
  for (const ip of S.keep) {
    const tr = S.traces.get(ip);
    if (ip === sel || !tr || !tr.hops || !tr.hops.length) continue;
    const pts = tracePoints(tr);
    ctx.lineWidth = 1 / k;
    for (let i = 1; i < pts.length; i++) {
      const asn = pts[i].hop?.asn, st = traceSegStyle(pts[i - 1].hop, pts[i].hop, k);
      ctx.strokeStyle = asn ? hashHue(asn) : '#e2e8f0';
      ctx.globalAlpha = st.alpha * faint; ctx.setLineDash(st.dash); strokeArc(pts[i - 1].ll, pts[i].ll, 20); ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;
  }
}
function drawTrace(now, k) {
  drawKeptTraces(k);
  if (!S.sel || S.sel.type !== 'host') return;
  const tr = S.traces.get(S.sel.ip);
  if (!tr || !tr.hops || !tr.hops.length) return;
  const pts = tracePoints(tr);
  ctx.lineWidth = 2 / k;
  for (let i = 1; i < pts.length; i++) {
    ctx.strokeStyle = SELECTED_ROUTE_COLOR;   // the route being examined is pink
    const st = traceSegStyle(pts[i - 1].hop, pts[i].hop, k);   // a hop that is only a GeoIP guess draws dim
    ctx.globalAlpha = st.alpha; ctx.setLineDash(st.dash); strokeArc(pts[i - 1].ll, pts[i].ll, 20); ctx.setLineDash([]); ctx.globalAlpha = 1;
  }
  ctx.font = `${10 / k}px -apple-system, sans-serif`; ctx.textBaseline = 'middle';
  for (const p of pts) {
    if (!p.hop) continue;
    const s = pt(p.ll); if (!s) continue;
    const col = SELECTED_ROUTE_COLOR;
    ctx.beginPath(); ctx.arc(s[0], s[1], 3 / zs(k), 0, 7);
    if (hopIsGuess(p.hop)) { ctx.strokeStyle = col; ctx.lineWidth = 1.2 / k; ctx.stroke(); }   // hollow = GeoIP guess
    else { ctx.fillStyle = col; ctx.fill(); }
    const lab = (p.hop.as_change || p.hop.ttl === 1 ? `${p.hop.ttl} AS${p.hop.asn || '?'}` : String(p.hop.ttl)) + (p.hop.ix ? ` · IX ${p.hop.ix.name}` : '');
    ctx.fillStyle = '#e2e8f0'; ctx.fillText(lab, s[0] + 6 / k, s[1] - 6 / k);
  }
}

