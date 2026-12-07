'use strict';
// interaction.js: hit testing, click, hover, controls
// ------------------------------------------------------------------ interaction
const zoom = d3.zoom().scaleExtent([0.4, 2000])
  .filter((e) => !e.shiftKey && !S.dragNode && (e.type !== 'mousedown' || e.button === 0))
  .on('zoom', (e) => {
    S.lastInteract = performance.now();
    const key = sceneKey();
    if (e.sourceEvent && key === 'home') S.homeUserZoom = true;   // the view is theirs now: the tree stops refitting it
    if (key === 'globe') {
      const prev = S.zt.globe;
      if (e.transform.k !== prev.k) S.gz = Math.max(0.6, Math.min(2000, e.transform.k));
      else {
        const deg = 180 / (Math.PI * ortho.scale());
        S.rot[0] += (e.transform.x - prev.x) * deg * 1.2;
        S.rot[1] = Math.max(-85, Math.min(85, S.rot[1] - (e.transform.y - prev.y) * deg * 1.2));
      }
    }
    S.zt[key] = e.transform;
  });
d3.select(cv).call(zoom).on('dblclick.zoom', null);

// Every node whose dot lies under the pointer: destinations and the routers of traceroute hop dots. Dots stack when
// places are close or the map is zoomed out, so one click lists them all instead of picking one.
function nodesAt(mx, my) {
  const out = { hosts: [], routers: [] };
  if (sceneKey() === 'home') return out;
  const z = sceneKey() === 'flat' ? S.zt.flat : null;
  const [wx, wy] = z ? z.invert([mx, my]) : [mx, my];
  const tol = hitPx(z ? z.k : 1) / (z ? z.k : 1), cut = idleCut();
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
    const pts = routePts(ip, v), out = [], fog = fogOf(ip, v, pts), fogAt = [];   // fogAt: [first sample, last sample, hops that did not reply]
    for (let i = 1; i < pts.length; i++) {
      const from = out.length;
      for (let j = i === 1 ? 0 : 1; j <= 6; j++) out.push(arcPoint(pts[i - 1], pts[i], j / 6));
      if (fog.has(i)) fogAt.push([from, out.length - 1, fog.get(i).how]);
    }
    polys.push({ ip, pts: out, seen: 0, fogAt });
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
  return { type: 'route', ip: live[0] || r.best.ip, group: live.length ? live : [r.best.ip], fog: fz ? { how: fz[2] } : null };   // fog: the pointer is on a bridge over hops that did not reply
}
function routeTip(ip, n, fog) {
  const v = S.routes.get(ip), h = S.hosts.get(ip);
  if (!v) return '';
  const routers = new Set();
  for (const g of v.hops || []) for (const x of g || []) if (x && x.ip && x.ip !== ip) routers.add(x.ip);
  const inward = !!h && h.inb > (h.outb || 0), asn = h?.asn?.asn ? `AS${esc(h.asn.asn)} ${esc(h.asn.name || '')}` : '';
  const fogNote = fog ? `<span class="ip">fog: ${esc(fog.how)}</span><br>` : '';
  return fogNote + `<b>${esc(h ? label(h) : ip)}</b> · route${n > 1 ? ` <span class="ip">(+${n - 1} more share this stretch)</span>` : ''}<br>` +
    (asn ? `<span class="ip">${asn}</span><br>` : '') +
    `<span class="ip">${(v.hops || []).length} hops · ${routers.size} router${routers.size === 1 ? '' : 's'} · ${inward ? 'inbound' : 'outbound'}` +
    `${v.at ? ' · traced ' + esc(agoShort(Date.now() / 1000 - v.at)) : ''}</span>${n > 1 ? '<br><span class="ip">click to list them</span>' : ''}`;
}
function hitTest(mx, my) {
  const scene = sceneKey();
  if (scene !== 'home') {
    const z = scene === 'flat' ? S.zt.flat : null;
    const [wx, wy] = z ? z.invert([mx, my]) : [mx, my];
    const k = z ? z.k : 1, tol = hitPx(k) / k;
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
    const ih = infraHit(wx, wy, tol * 0.8, z ? k : S.gz);
    if (ih) return ih;
    const rh = routeHit(wx, wy, Math.max(7, hitPx(k) * 0.6) / k);
    if (rh) return rh;
    let bl = null; bd = 5 / k;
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
    return bl ? { type: 'flow', a: bl.a, b: bl.b } : trunkHit(wx, wy, 6 / k) || backboneHit(wx, wy, 5 / k);
  }
  const z = S.zt.home, [wx, wy] = z.invert([mx, my]);
  let best = null, bd = 20 / Math.max(1, z.k) + 6;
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

let downAt = null;
cv.addEventListener('pointerdown', (e) => {
  downAt = [e.clientX, e.clientY]; S.lastInteract = performance.now();
  if (S.view !== 'home' || e.button !== 0 || e.shiftKey) return;
  const z = S.zt.home, [wx, wy] = z.invert([e.clientX, e.clientY]);   // any node of the force graph can be dragged
  const best = nodeAt([...S.devices.values(), ...legacyNet(), ...S.ispNodes.filter((n) => !n.tree)], wx, wy, z.k);   // the ISP tree is static: only the LAN, the router and WAN drag
  if (best) S.dragNode = best;
});
addEventListener('pointermove', (e) => {
  const d = S.dragNode;
  if (!d || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) < 4) return;   // a short press stays a click
  const [wx, wy] = S.zt.home.invert([e.clientX, e.clientY]);
  d.fx = wx; d.fy = wy; d.pinned = true; sim.alphaTarget(0.15);
  if (d.kind === 'gateway') followGateway(d);   // held while dragged, and left where it is dropped
});
addEventListener('pointerup', () => { if (S.dragNode) { S.dragNode = null; sim.alphaTarget(0); } });
cv.addEventListener('dblclick', (e) => {   // double-click a node to let it float again (the gateway and Internet return to their anchors)
  if (S.view !== 'home') return;
  const z = S.zt.home, [wx, wy] = z.invert([e.clientX, e.clientY]);
  const d = nodeAt([...S.devices.values(), ...legacyNet(), ...S.ispNodes], wx, wy, z.k);
  if (d && d.pinned) { unpinNode(d); sim.alpha(Math.max(sim.alpha(), 0.3)); }
});
cv.addEventListener('click', (e) => {
  if (downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
  if (e.shiftKey && S.view === 'global') {
    const scene = sceneKey();
    const ll = scene === 'globe' ? ortho.invert([e.clientX, e.clientY]) : flat.invert(S.zt.flat.invert([e.clientX, e.clientY]));
    if (ll && isFinite(ll[0])) {
      setHome(ll, 'set by you', true);
    }
    return;
  }
  const hit = hitTest(e.clientX, e.clientY);
  if (!hit) return select(null);
  if (hit.type === 'host' || hit.type === 'cluster' || hit.type === 'hop') {
    const all = nodesAt(e.clientX, e.clientY);
    if (all.hosts.length + all.routers.length > 1)
      return select({ type: 'place', key: 'at:' + all.hosts.concat(all.routers).map((n) => n.ip).join(','), ips: all.hosts.map((h) => h.ip), routers: all.routers });
  }
  if (hit.type === 'cluster') return select({ type: 'place', key: hit.key, ips: (clusters.get(hit.key) || []).slice().sort((a, b) => b.act - a.act).map((h) => h.ip) });
  if (hit.type === 'home') {
    const selfDev = S.devices.get('self');
    return select(selfDev ? { type: 'host', ip: selfDev.primary, ips: selfDev.ips, dev: 'self' } : null);
  }
  if (hit.type === 'internet') return showHandoffs();
  if (hit.type === 'ispnode') return clickIspNode(hit.id);
  if (hit.type === 'switch') return showSwitch(S.devices.get(hit.dev));
  if (hit.type === 'hop') return showHop(hit.key);
  if (hit.type === 'route') {
    if (hit.group.length > 1) return select({ type: 'routes', key: 'routes:' + hit.group.join(','), ips: hit.group, title: `${hit.group.length} routes share this stretch`,
      stretch: sharedStretch(hit.group.map((ip) => routePts(ip, S.routes.get(ip)))) });
    return select({ type: 'host', ip: hit.ip });
  }
  if (hit.near && hit.near.length > 1) return showInfraGroup(hit.near);
  if (hit.type === 'ix' || hit.type === 'fac') return showInfraItem(hit);
  if (hit.type === 'landing') return showLanding(hit);
  if (hit.type === 'backbone') return showBackbone(hit.key);
  select(hit);
});
cv.addEventListener('mousemove', (e) => {
  const hit = hitTest(e.clientX, e.clientY);
  cv.classList.toggle('hot', !!hit);
  const tip = $('#tip');
  const hot = hit?.type === 'route' ? hit.group.slice(0, 1) : [];   // the one the click would pick, not the whole bundle
  if (hot.length !== S.hotRoutes.size || hot.some((ip) => !S.hotRoutes.has(ip))) S.hotRoutes = new Set(hot);
  if (!hit) { tip.style.display = 'none'; return; }
  let html = '';
  if (hit.type === 'route') html = routeTip(hit.ip, hit.group.length, hit.fog);
  else
  if (hit.type === 'host') {
    const h = S.hosts.get(hit.ip), dev = hit.dev && S.devices.get(hit.dev);
    const g = h?.geo, geo = g && (g.city || g.country) ? ' · ' + esc([g.city, g.country].filter(Boolean).join(', ')) : '';
    const asn = h?.asn ? `<br><span class="ip">AS${esc(h.asn.asn)} ${esc(h.asn.name || '')}</span>` : '';
    const inb = h?.inb ? `<br><span class="scan">${h.inb.toLocaleString()} inbound packets</span>` : '';
    const where = h && isRemote(h) ? `<br><span class="ip">📍 ${esc(locTag(h)[1])}</span>` : '';
    const dh = dev ? dev.ips.map((ip) => S.hosts.get(ip)).filter(Boolean) : h ? [h] : [];   // a device's addresses: any one may carry the MAC or vendor
    const mk = h && !isRemote(h) && !dh.some((x) => x.vendor) ? makerNote((dh.find((x) => x.mac) || {}).mac, '') : '';
    const maker = mk ? `<br><span class="ip">${makerHtml((dh.find((x) => x.mac) || {}).mac, '', esc)}</span>` : '';
    html = `<b>${esc(dev ? dev.label : label(h))}</b>${geo}<br><span class="ip">${esc(hit.ip)}</span>${asn}${where}${maker}${inb}`;
  } else if (hit.type === 'flow') {
    const l = S.links.get(hit.a + '|' + hit.b);
    const rate = l ? rateText((l.rwP || 0) / RATE_TAU, (l.rwB || 0) * 8 / RATE_TAU) : '';
    html = `<b>${esc(label(S.hosts.get(hit.a)))}</b> ⇄ <b>${esc(label(S.hosts.get(hit.b)))}</b>` +
      (l && l.name ? `<br><span class="ip">for ${esc(l.name)}</span>` : '') + (rate ? `<br><span class="ip">${esc(rate)}</span>` : '');
  }
  else if (hit.type === 'isplink') {   // a link on the way out: the traffic of every destination behind it
    const l = S.ispLinks[hit.i];
    if (l) { const r = sumRates(l.dests, S.hosts), t = rateText(r.pps, r.bps); html = `<b>${esc(l.a.label || l.a.name || 'router')}</b> → <b>${esc(l.b.label || 'WAN')}</b><br><span class="ip">${l.dests.size} destination${l.dests.size === 1 ? '' : 's'}${t ? ' · ' + esc(t) : ' · idle'}</span>`; }
  }
  else if (hit.type === 'hop') {
    const d = S.hopDots.get(hit.key);
    if (d) {
      const rs = [...d.routers.values()];
      html = `<b>${esc(hopDotLabel(d))}</b> · traceroute hop<br>` + rs.slice(0, 3).map((r) =>
        `<span class="ip">${esc(r.name || r.ip)}${r.asn ? ' · AS' + esc(r.asn) : ''}</span>`).join('<br>') +
        `<br><span class="ip">📍 ${esc([...new Set(rs.map((r) => (r.how || [])[0] || 'GeoIP'))].join(' · '))}</span>` +
        (hopDotNote(rs) ? `<br><span class="ip guess">${esc(hopDotNote(rs))}</span>` : '') +
        `<br><span class="ip">on the path to ${d.dests.size} host${d.dests.size === 1 ? '' : 's'}</span>`;
    }
  }
  else if (hit.type === 'cluster') {
    const c = clusters.get(hit.key) || [];
    html = `<b>${c.length} hosts here</b> · click to list them<br>` +
      c.slice().sort((a, b) => b.act - a.act).slice(0, 6).map((h) => `<span class="ip">${esc(label(h))}</span>`).join('<br>') +
      (c.length > 6 ? `<br><span class="ip">…and ${c.length - 6} more</span>` : '');
  }
  else if (hit.type === 'ix' || hit.type === 'fac') {
    const x = (hit.type === 'ix' ? S.infra.ixps : S.infra.facilities)[hit.i];
    html = `<b>${esc(x.name)}</b><br><span class="ip">${hit.type === 'ix' ? 'internet exchange' : 'interconnection facility'} · ` +
      `${esc(x.city)} · ${x.nets.toLocaleString()} networks</span>`;
  }
  else if (hit.type === 'landing') {
    const l = S.infra.landings[hit.i];
    html = `<b>${esc(l.name)}</b><br><span class="ip">cable landing area · ${l.cables.length} cable${l.cables.length === 1 ? '' : 's'} (approximate) · click for the list</span>`;
  }
  else if (hit.type === 'backbone') {
    const e = S.bbEdges.get(hit.key);
    if (e) html = `<b>${esc(e.as_name || 'AS' + e.asn)}</b> · seen link<br><span class="ip">AS${esc(e.asn)} · ${e.n} route${e.n === 1 ? '' : 's'} · inferred from traceroutes · click for details</span>`;
  }
  else if (hit.type === 'ispnode') {
    const n = S.ispNodes.find((x) => x.key === hit.id);
    const rt = `${n?.dests.size} route${n?.dests.size === 1 ? '' : 's'}`;
    const ttl = n?.ttls?.length ? 'TTL ' + (n.ttls.length > 1 && n.kind !== 'router' ? n.ttls[0] + '–' + n.ttls[n.ttls.length - 1] : n.ttls.join(', ')) : '';
    if (n?.kind === 'wan') { const isp = ispChoice(); html = `<b>WAN</b>${n.ip ? ' · <span class="ip">' + esc(n.ip) + '</span>' : ''}<br><span class="ip">${isp ? esc((isp.name || '') + ' (AS' + isp.asn + ')') + ' · ' + esc(S.ispAuto && isp === S.ispAuto ? 'from your public IP (a guess behind CGNAT/VPN)' : isp.how) : 'ISP not known yet'} · not a router: your side of the way out · click for where traffic leaves your ISP</span>`; }
    else if (n?.kind === 'run') html = `<b>${esc(n.label)}</b> · one path through ${esc(n.net || 'your ISP')}<br><span class="ip">${esc(n.sub)} · ${ttl} · ${rt}${n.ips.length ? '<br>' + n.ips.map(esc).join(' → ') : ''}<br>click to show them</span>`;
    else if (n?.kind === 'more') html = `<b>${esc(n.label)}</b> · routers of step ${n.layer} that did not fit<br><span class="ip">${rt} · click to list them</span>`;
    else if (n?.other) html = `<b>Other</b> · ${n.dests.size} destination${n.dests.size === 1 ? '' : 's'}<br><span class="ip">everything that does not go through a named network above, and routes with no usable hop · click to choose one</span>`;
    else if (n?.kind === 'exit') html = `<b>${esc(n.label)}</b> · ${n.dests.size} destination${n.dests.size === 1 ? '' : 's'}<br><span class="ip">entered ${n.entries.slice(0, 3).map((e) => [e.city, e.name || e.ip, e.ttls.length ? 'TTL ' + e.ttls.join(', ') : ''].filter(Boolean).map(esc).join(' · ')).join(' ; ')}${n.entries.length > 3 ? ' ; …' : ''}<br>${ttl} · click to choose one${n.asns && n.asns.length > 1 ? '<br>' + n.asns.slice(0, 8).map((x) => `AS${esc(x.asn)} ${esc(x.name)} · ${x.dests.size}`).join('<br>') + (n.asns.length > 8 ? '<br>…' : '') : ''}</span>`;
    else if (n) html = `<b>${esc(n.net || n.name || n.ip)}</b>${n.unannounced ? ' <span class="ip">(unannounced)</span>' : ''}${n.ip ? ' · <span class="ip">' + esc(n.ip) + '</span>' : ''}<br>` +
      `<span class="ip">${esc(n.name)}${n.name ? ' · ' : ''}${n.as_name && !n.unannounced ? esc(n.as_name) + ' · ' : ''}${n.city ? esc(n.city) + ' · ' : ''}${ttl || 'TTL unknown'} · ${rt} · click to choose one</span>`;
  }
  else if (hit.type === 'home') html = '<b>Home</b> — click for this machine';
  else if (hit.type === 'internet') html = '<b>Other</b> — traffic whose route never left your ISP’s routers or has no saved path; click to see where traffic leaves your ISP';
  if (hit.type === 'ispnode' && html) { const n = S.ispNodes.find((x) => x.key === hit.id), r = n && sumRates(n.dests, S.hosts), t = r && rateText(r.pps, r.bps); html += `<br><span class="ip">now: ${t ? esc(t) : 'idle'}</span>`; }
  tip.innerHTML = html; tip.style.display = 'block';
  tip.style.left = Math.min(innerWidth - 280, e.clientX + 14) + 'px'; tip.style.top = (e.clientY + 14) + 'px';
});
cv.addEventListener('mouseleave', () => { $('#tip').style.display = 'none'; S.hotRoutes = new Set(); });

function applyZoom() { d3.select(cv).call(zoom.transform, S.zt[sceneKey()]); }
function switchView(v) {
  S.view = v; save('view', v);
  S.proj.length = 0; S.flashes.length = 0;
  document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  $('#globe').style.display = v === 'global' ? '' : 'none';
  applyZoom(); updateHint();
}
function toggleGlobe() {
  S.globe = !S.globe; save('globe', S.globe);
  S.proj.length = 0; S.flashes.length = 0;
  $('#globe').classList.toggle('on', S.globe);
  $('#globe').textContent = S.globe ? '🌐 Globe' : '▭ Flat';
  applyZoom(); updateHint();
}
function setMode(m) { S.mode = m; save('mode', m); $('#color').value = m; buildLegend(); }
function toggleInbound() { S.inboundOnly = !S.inboundOnly; save('inbound', S.inboundOnly); $('#inbound').classList.toggle('on', S.inboundOnly); S.proj.length = 0; }
function updateUnplaced() {
  let n = 0;
  for (const h of S.hosts.values()) if (isRemote(h) && h.unknown) n++;
  const b = $('#approx');
  b.textContent = `◌ ${n} unknown`;
  b.title = `${n} host(s) with no known place (unplaced, edge or anycast): not drawn on the map, and never pinged. Click to list them (u).`;
  b.hidden = !n;
}
// Hosts whose place is unknown. They are not drawn and nothing probes them: this only lists what pewpew has seen.
function showUnknown() {
  const hs = [...S.hosts.values()].filter((h) => isRemote(h) && h.unknown).sort((a, b) => b.act - a.act || b.last - a.last);
  unselect();
  panelView(() => showUnknown());
  S.sel = { type: 'unknown' };
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = panelHtml({
    title: `${hs.length} unknown location${hs.length === 1 ? '' : 's'}`, tag: 'not drawn', sub: 'unplaced hosts, and edge or anycast boxes with no place of their own',
    sections: [
      { table: { head: ['host', 'network', 'why unknown'], rows: hs.slice(0, 300).map((h) => ({
        cls: 'go', attrs: ` data-node="${esc(h.ip)}"`,
        cells: [`${esc(label(h))}${label(h) !== h.ip ? `<div class="ip">${esc(h.ip)}</div>` : ''}`,
          `${h.asn?.asn ? 'AS' + esc(h.asn.asn) + ' ' : ''}${esc(h.asn?.name || '')}`,
          esc((h.plHow || [])[0] || (h.geo?.country || h.geo?.cc ? 'country only (' + (h.geo.country || h.geo.cc) + ')' : 'no GeoIP answer'))] })) } },
      hs.length > 300 ? { note: `Showing the busiest 300 of ${hs.length}.` } : null,
      { note: 'Click a host for its details. Nothing here is pinged or traced for the sake of this list.' }] }, esc);
}
setInterval(updateUnplaced, 2000);
function setFade(v) {
  S.fade = v; save('fade', v);
  $('#fade').classList.toggle('on', v);
  $('#fade').textContent = v ? '◐ Fade idle' : '● Keep bright';
}
function togglePause() { S.paused = !S.paused; $('#pause').classList.toggle('on', S.paused); $('#pause').textContent = S.paused ? '▶' : '❚❚'; }
document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
// Display settings live in a popover behind the gear; every control keeps its id and handler.
function setSettings(open) { $('#settings').hidden = !open; $('#gear').classList.toggle('on', open); $('#gear').setAttribute('aria-expanded', open); }
// The home button: fly to where home is on the map and open home's own panel.
function goHome() {
  const selfDev = S.devices.get('self');
  if (S.home) flyTo(S.home);
  if (selfDev) select({ type: 'host', ip: selfDev.primary, ips: selfDev.ips, dev: 'self' });
}
$('#gohome').addEventListener('click', goHome);
$('#gear').addEventListener('click', (e) => { e.stopPropagation(); setSettings($('#settings').hidden); });
document.addEventListener('click', (e) => { if (!$('#settings').hidden && !e.target.closest('#settings')) setSettings(false); });
$('#globe').addEventListener('click', toggleGlobe);
$('#color').addEventListener('change', (e) => setMode(e.target.value));
// How often a path with live traffic is traced again: the server owns it; this page remembers the choice and re-sends it.
$('#retrace').addEventListener('change', (e) => { save('retrace', +e.target.value); api(`/api/autotrace?active_refresh_min=${+e.target.value}`).catch(() => {}); });
$('#refreshall').addEventListener('change', (e) => { save('refreshall', +e.target.value); api(`/api/autotrace?refresh_min=${+e.target.value}`).catch(() => {}); });
(async () => {
  const want = store('retrace', null), all = store('refreshall', null);
  const q = [want == null ? '' : `active_refresh_min=${+want}`, all == null ? '' : `refresh_min=${+all}`].filter(Boolean).join('&');
  try {
    const a = await api('/api/autotrace' + (q ? '?' + q : ''));
    if (a && a.active_refresh_min != null) $('#retrace').value = String(a.active_refresh_min);
    if (a && a.refresh_min != null) $('#refreshall').value = String(a.refresh_min);
  } catch { /* auto-trace is off */ }
})();
$('#inbound').addEventListener('click', toggleInbound);
$('#fade').addEventListener('click', () => setFade(!S.fade));
$('#infra').addEventListener('click', () => setInfra(!S.showInfra));
$('#backbone').addEventListener('click', () => setBackbone(!S.showBackbone));
$('#trunks').addEventListener('click', () => setTrunks(!S.showTrunks));
$('#trunk-list').addEventListener('click', () => showTrunks());
$('#bundles').addEventListener('click', () => showBundles());
$('#approx').addEventListener('click', showUnknown);
$('#pause').addEventListener('click', togglePause);
$('#close').addEventListener('click', () => select(null));
$('#back').addEventListener('click', () => panelBack());
$('#traceq').addEventListener('click', () => showTraceQueue());
document.addEventListener('keydown', (e) => {
  if (['INPUT', 'SELECT'].includes(e.target.tagName)) return;
  const keys = Object.keys(MODES);
  if (e.key === '1' || e.key === 'h') switchView('home');
  else if (e.key === '2' || e.key === 'g') switchView('global');
  else if (e.key === '3' || e.key === 'f') { if (S.view !== 'global') switchView('global'); toggleGlobe(); }
  else if (e.key === 'c') setMode(keys[(keys.indexOf(S.mode) + 1) % keys.length]);
  else if (e.key === 'i') toggleInbound();
  else if (e.key === 'a') S.spin = !S.spin;
  else if (e.key === 'd') setFade(!S.fade);
  else if (e.key === 'n') setInfra(!S.showInfra);
  else if (e.key === 'b') setBackbone(!S.showBackbone);
  else if (e.key === 't') setTrunks(!S.showTrunks);
  else if (e.key === 'u') showUnknown();
  else if (e.key === 'l') locateHome(true);
  else if (e.key === 'r') { S.follow = !S.follow; save('follow', S.follow); S.proj.length = 0; }
  else if (e.key === ' ') { e.preventDefault(); togglePause(); }
  else if (e.key === ',') setSettings($('#settings').hidden);
  else if (e.key === 'Escape') { if (!$('#settings').hidden) setSettings(false); else select(null); }
  else if (e.key === 'Backspace' && !$('#panel').hidden) { e.preventDefault(); panelBack(); }
  else if (e.key === '0') { S.gz = 1; d3.select(cv).transition().duration(400).call(zoom.transform, d3.zoomIdentity); }
});
function buildLegend() {
  const el = $('#legend'); el.innerHTML = '';
  const hidden = new Set(S.hidden[S.mode] || []);
  for (const [k, [c, l]] of Object.entries(MODES[S.mode].classes)) {
    const s = document.createElement('span');
    s.innerHTML = `<i style="background:${c};box-shadow:0 0 6px ${c}"></i>${esc(l)}`;
    s.classList.toggle('off', hidden.has(k));
    s.onclick = () => {
      hidden.has(k) ? hidden.delete(k) : hidden.add(k);
      S.hidden[S.mode] = [...hidden]; save('hidden2', S.hidden);
      s.classList.toggle('off', hidden.has(k));
    };
    el.appendChild(s);
  }
}
function updateHint() {
  $('#hint').innerHTML = S.view === 'global'
    ? `drag to ${S.globe ? 'spin' : 'pan'} · scroll to zoom · click a dot or arc · <b>shift-click</b> to ${S.homeSet ? 'move' : 'set'} home · l locate me · 1/2/3 views · c colours · i inbound · r routes · 0 reset`
    : 'drag to pan · click a device or link · click WAN for where traffic leaves your ISP · click a ☁ for its destinations · 1/2/3 views · c colours · i inbound · 0 reset';
  if (S.view === 'global' && S.showInfra && S.infra?.cables.length) $('#hint').innerHTML += `<br><span class="credit">${esc(S.infra.attribution)}</span>`;
}

