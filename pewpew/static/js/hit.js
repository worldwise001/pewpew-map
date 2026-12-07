'use strict';
// hit.js: what is under the pointer (node dots, saved routes, cables), used by click and hover
// Every node whose dot lies under the pointer: destinations and the routers of traceroute hop dots. Dots stack when
// places are close or the map is zoomed out, so one click lists them all instead of picking one.
function nodesAt(mx, my) {
  const out = { hosts: [], routers: [] };
  if (sceneKey() === 'home') return out;
  const z = sceneKey() === 'flat' ? S.zt.flat : null;
  const [wx, wy] = z ? z.invert([mx, my]) : [mx, my];
  const tol = pointPx(z ? z.k : 1) / (z ? z.k : 1), cut = idleCut();
  for (const h of S.hosts.values()) {
    if (!visibleRemote(h, cut)) continue;
    const p = pt(h.ll);
    if (p && Math.hypot(wx - p[0], wy - p[1]) < tol) out.hosts.push(h);
  }
  out.hosts.sort((a, b) => (b.seen || 0) - (a.seen || 0) || b.act - a.act);   // the ones heard from most recently first
  if (S.follow) {
    const seen = new Set(out.hosts.map((h) => h.ip));
    for (const d of S.hopDots.values()) {
      const p = pt(d.ll);
      if (!p || Math.hypot(wx - p[0], wy - p[1]) >= tol) continue;
      // a router was probably hit when a host whose saved route crosses it was heard from: its last-seen is theirs
      let last = 0, traced = 0;
      for (const ip of d.dests) { last = Math.max(last, S.hosts.get(ip)?.seen || 0); traced = Math.max(traced, S.routes.get(ip)?.at || 0); }
      for (const r of d.routers.values()) if (!seen.has(r.ip) && !r.dest) { seen.add(r.ip); out.routers.push({ ...r, lastSeen: last, tracedAt: traced }); }
    }
    out.routers.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0) || (a.ttl || 0) - (b.ttl || 0));
  }
  return out;
}
// The saved traceroute under a world point, same sampling as the drawing; routes sharing the stretch come back as `group`.
// The projected samples of every route are kept until the routes, the places or the view change: rebuilding ~700
// polylines on every mousemove cost several ms and a pile of garbage each time.
let hitPolys = null, hitSig = '', hitAt = 0;
function routePolys() {
  let ok = 0;
  for (const [ip] of S.routes) if (!S.hosts.has(ip) || routeHostOk(S.hosts.get(ip))) ok++;
  const a = S.globe ? ortho([10, 20]) : flat([10, 20]), b = S.globe ? ortho([-80, 40]) : flat([-80, 40]);
  const sig = [S.routesGen, ok, S.hosts.size, S.globe, S.rot[0], S.rot[1], a[0], a[1], b[0], b[1], S.home[0], S.home[1]].join('|');
  const now = performance.now();
  if (hitPolys && sig === hitSig && now - hitAt < 3000) return hitPolys;   // 3 s at most: a host's dot may have moved
  const polys = [];
  for (const [ip, v] of S.routes) {
    const h = S.hosts.get(ip);
    if (h && !routeHostOk(h)) continue;
    const pts = routePts(ip, v), out = [], fog = fogOf(ip, v, pts), fogAt = [], segAt = [];   // fogAt: [first sample, last sample, hops that did not reply]; segAt: [first, last, index of the segment's end]
    for (let i = 1; i < pts.length; i++) {
      const from = out.length;
      for (let j = i === 1 ? 0 : 1; j <= 6; j++) out.push(arcPoint(pts[i - 1], pts[i], j / 6));
      if (fog.has(i)) fogAt.push([from, out.length - 1, fog.get(i).how]);
      segAt.push([i === 1 ? 1 : from, out.length - 1, i]);
    }
    polys.push({ ip, pts: out, seen: 0, fogAt, segAt, ll: pts });
  }
  hitSig = sig; hitAt = now; return (hitPolys = polys);
}
function routeHit(wx, wy, tol) {
  if (!S.follow || !S.routes.size) return null;
  const polys = routePolys();
  for (const p of polys) p.seen = S.hosts.get(p.ip)?.seen || 0;
  const r = routesNear(polys, wx, wy, tol, tol / 4);
  if (!r) return null;
  const live = r.group.map((h) => h.ip).filter((ip) => S.hosts.has(ip));   // a host that aged out has nothing to list or select
  const poly = polys.find((q) => q.ip === r.best.ip), fz = poly && poly.fogAt.find((f) => r.best.at >= f[0] && r.best.at <= f[1]);
  const sg = poly && poly.segAt.find((f) => r.best.at >= f[0] && r.best.at <= f[1]), seg = sg && isDrawable(poly.ll[sg[2] - 1]) && llKey(poly.ll[sg[2] - 1]) !== llKey(poly.ll[sg[2]]) ? { key: segKey(poly.ll[sg[2] - 1], poly.ll[sg[2]]), ip: r.best.ip } : null;   // the stretch under the pointer
  return { type: 'route', ip: live[0] || r.best.ip, group: live.length ? live : [r.best.ip], fog: fz ? { how: fz[2] } : null, seg };   // fog: the pointer is on a bridge over hops that did not reply
}
function routeTip(ip, n, fog, seg) {
  const v = S.routes.get(ip), h = S.hosts.get(ip);
  if (!v) return '';
  const routers = new Set();
  for (const g of v.hops || []) for (const x of g || []) if (x && x.ip && x.ip !== ip) routers.add(x.ip);
  const inward = !!h && h.inb > (h.outb || 0), asn = h?.asn?.asn ? `AS${esc(h.asn.asn)} ${esc(h.asn.name || '')}` : '';
  const fogNote = fog ? `<span class="ip">fog: ${esc(fog.how)}</span><br>` : '';
  return fogNote + `<b>${esc(h ? label(h) : ip)}</b> · route${n > 1 ? ` <span class="ip">(+${n - 1} more share this stretch)</span>` : ''}<br>` +
    (asn ? `<span class="ip">${asn}</span><br>` : '') +
    `<span class="ip">${(v.hops || []).length} hops · ${routers.size} router${routers.size === 1 ? '' : 's'} · ${inward ? 'inbound' : 'outbound'}` +
    `${v.at ? ' · traced ' + esc(agoShort(Date.now() / 1000 - v.at)) : ''}</span>${seg ? '<br><span class="ip">click for this segment</span>' : n > 1 ? '<br><span class="ip">click to list them</span>' : ''}`;
}
// A city name on the map: the country code comes from the city list.
function cityHit(mx, my) {
  const b = labelAt(cityBoxes, mx, my);
  if (!b) return null;
  const row = S.cities.find((c) => c[0] === b.name && Math.abs(c[1] - b.ll[0]) < 0.7 && Math.abs(c[2] - b.ll[1]) < 0.7);
  return { type: 'city', name: b.name, ll: b.ll, cc: row?.[5] };
}
// The live host-to-home arc under a world point.
function flowHit(wx, wy, k) {
  let bl = null, bd = 5 / k;
  for (const l of S.links.values()) {
    if (l.act < 0.05) continue;
    const r = linkVisible(l); if (!r) continue;
    let prev = null;
    for (let i = 0; i <= 16; i++) {
      const p = arcPoint(S.home, r.ll, i / 16);
      if (prev && p[2] && prev[2]) { const d = segDist(wx, wy, prev[0], prev[1], p[0], p[1]); if (d < bd) { bd = d; bl = l; } }
      prev = p;
    }
  }
  return bl ? { type: 'flow', a: bl.a, b: bl.b } : null;
}
function hitTest(mx, my) {
  if (typeof TR !== 'undefined' && TR.on) return traceHit(mx, my);   // the live layers are not drawn in the Trace tool: nothing of theirs answers
  const scene = sceneKey();
  if (scene !== 'home') {
    const z = scene === 'flat' ? S.zt.flat : null;
    const [wx, wy] = z ? z.invert([mx, my]) : [mx, my];
    const k = z ? z.k : 1, tol = pointPx(k) / k;
    const hp = pt(S.home), homeD = hp ? Math.hypot(wx - hp[0], wy - hp[1]) : Infinity;
    let best = null, bd = tol;
    const cut = idleCut();
    rebuildClusters(cut);
    for (const h of S.hosts.values()) {
      if (!visibleRemote(h, cut)) continue;
      const p = pt(h.ll); if (!p) continue;
      const d = Math.hypot(wx - p[0], wy - p[1]);
      if (d < bd) { bd = d; best = h; }
    }
    if (homeD < tol * 1.3 && homeD <= bd) return { type: 'home' };   // nearest wins: CDN/edge dots sit close to home
    if (best) {
      const c = clusterOf(best);
      return c && c.length > 1 ? { type: 'cluster', key: best.bkey, n: c.length } : { type: 'host', ip: best.ip };
    }
    if (S.follow) {
      let bh = null; bd = tol;
      for (const d of S.hopDots.values()) {
        const p = pt(d.ll); if (!p) continue;
        const dd = Math.hypot(wx - p[0], wy - p[1]);
        if (dd < bd) { bd = dd; bh = d; }
      }
      if (bh) return { type: 'hop', key: bh.key };
    }
    // points (exchanges, facilities, landings, city names) before every line
    return pickHit(() => infraHit(wx, wy, tol * 0.8, z ? k : S.gz), () => cityHit(mx, my),
      () => routeHit(wx, wy, Math.max(7, hitPx(k) * 0.6) / k), () => flowHit(wx, wy, k), () => backboneHit(wx, wy, 5 / k));
  }
  const z = S.zt.home, [wx, wy] = z.invert([mx, my]);
  let best = null, bd = 20 / Math.max(1, z.k) + 9;
  for (const d of [...S.devices.values(), ...legacyNet(), ...S.ispNodes]) {
    const dd = Math.hypot(wx - d.x, wy - d.y);
    if (dd < bd) { bd = dd; best = d; }
  }
  if (best === internetNode) return { type: 'internet' };
  if (best && best.kind !== undefined && S.ispNodes.includes(best)) return { type: 'ispnode', id: best.key };
  if (best && best.kind === 'switch') return { type: 'switch', dev: best.key };
  if (best) return { type: 'host', ip: best.primary, ips: best.ips, dev: best.key };
  let bl = null; bd = 6 / z.k;
  for (const l of S.devLinks.values()) {
    if (!l.pair) continue;
    const d = segDist(wx, wy, l.source.x, l.source.y, l.target.x, l.target.y);
    if (d < bd) { bd = d; bl = l; }
  }
  if (bl) { const [a, b] = bl.pair[0] < bl.pair[1] ? bl.pair : [bl.pair[1], bl.pair[0]]; return { type: 'flow', a, b }; }
  let il = -1; bd = 6 / z.k;
  S.ispLinks.forEach((l, i) => { const d = segDist(wx, wy, l.source.x, l.source.y, l.target.x, l.target.y); if (d < bd) { bd = d; il = i; } });
  if (il >= 0) return { type: 'isplink', i: il };
  return null;
}
