'use strict';
// geometry.js: geometry helpers
// ------------------------------------------------------------------ geometry
function vertexTs(p) {  // t values where a multi-hop path turns
  if (p.path) { if (!p.path.vts) p.path.vts = p.path.cum.slice(1, -1).map((c) => c / p.path.total); return p.path.vts; }
  if (p.nodes) { const n = p.nodes.length - 1; return Array.from({ length: Math.max(0, n - 1) }, (_, i) => (i + 1) / n); }
  return [];
}
function projPos(p, t) {
  if (p.path) return pathPoint(p.path, t);
  if (p.v === 'g') return arcPoint(p.a, p.b, t);
  if (p.nodes) {
    const segs = p.nodes.length - 1, f = Math.min(segs - 1e-9, t * segs), i = Math.floor(f), u = p.nodes[i], v = p.nodes[i + 1], tt = f - i;
    return [u.x + (v.x - u.x) * tt, u.y + (v.y - u.y) * tt, true, i];
  }
  return [p.a.x + (p.b.x - p.a.x) * t, p.a.y + (p.b.y - p.a.y) * t, true];
}
function strokeArc(a, b, steps = 28) { // draws only the visible parts
  let pen = false;
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const p = arcPoint(a, b, i / steps);
    if (p[2]) { pen ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); pen = true; } else pen = false;
  }
  ctx.stroke();
}

function strokeArcPart(a, b, t0, t1, steps = 6) { // the part of the arc between t0 and t1 of its length
  let pen = false;
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const p = arcPoint(a, b, t0 + (t1 - t0) * i / steps);
    if (p[2]) { pen ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); pen = true; } else pen = false;
  }
  ctx.stroke();
}

// A tab left open for days must not keep every host it ever saw: forget remote hosts and links idle for
// an hour. The server forgets them after 30-40 minutes, so by then a host that comes back is announced
// again as new (forgetting sooner would drop its events: the server wouldn't resend its details).
const IDLE_FORGET_MS = 60 * 60e3;
setInterval(() => {
  const cutoff = performance.now() - IDLE_FORGET_MS;
  if (cutoff <= 0) return;
  for (const [k, l] of S.links) if (l.last < cutoff) S.links.delete(k);
  for (const [ip, h] of S.hosts) if (isRemote(h) && h.seen < cutoff && !selHas(ip)) S.hosts.delete(ip);
}, 60e3);

