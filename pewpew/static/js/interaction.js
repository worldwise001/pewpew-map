'use strict';
// interaction.js: pointer events on the map canvas (dragging a node, click to select, hover tooltip)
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
  if (hit.type === 'city') return openCity(hit.name, hit.cc, hit.ll);
  if (hit.type === 'ispnode') return clickIspNode(hit.id);
  if (hit.type === 'isplink') {   // an edge of the way out: a stretch of a route (segment pane), or a cloud's route (route pane)
    const l = S.ispLinks[hit.i], ends = (n) => ({ kind: n.kind, ips: n.ips || (n.ip ? [n.ip] : []) });
    const t = l && ispEdgeTarget({ a: ends(l.a), b: ends(l.b), dests: l.dests }, S.routes, S.home);
    if (!t) return;
    if (t.type === 'route') openRoute(t.ip); else openSegment(t.key, t.ip);
    S.ispSel = { link: ispLinkKey(l), sel: S.sel };   // drawn pink while its pane is open
    return;
  }
  if (hit.type === 'switch') return showSwitch(S.devices.get(hit.dev));
  if (hit.type === 'hop') return showHop(hit.key);
  if (hit.type === 'route') {
    if (hit.seg) return openSegment(hit.seg.key, hit.seg.ip);   // the stretch under the pointer has its own pane; its routes are listed there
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
  S.hoverKey = hoverKey(hit);   // the render loop rings that node: no redraw here
  S.ispHot = hit?.type === 'isplink' ? ispLinkKey(S.ispLinks[hit.i]) : '';   // the edge a click would open: drawn pink, the others dim
  const tip = $('#tip');
  const hot = hit?.type === 'route' ? hit.group.slice(0, 1) : [];   // the one the click would pick, not the whole bundle
  if (hot.length !== S.hotRoutes.size || hot.some((ip) => !S.hotRoutes.has(ip))) S.hotRoutes = new Set(hot);
  if (!hit) { tip.style.display = 'none'; return; }
  let html = '';
  if (hit.type === 'tracehop') html = traceHopTip(hit);
  else if (hit.type === 'route') html = routeTip(hit.ip, hit.group.length, hit.fog, !!hit.seg);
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
    else if (n?.kind === 'exit') html = `<b>${esc(n.label)}</b> · ${n.dests.size} destination${n.dests.size === 1 ? '' : 's'}<br><span class="ip">${SHOW_ISP_HOPS ? `entered ${n.entries.slice(0, 3).map((e) => [e.city, e.name || e.ip, e.ttls.length ? 'TTL ' + e.ttls.join(', ') : ''].filter(Boolean).map(esc).join(' · ')).join(' ; ')}${n.entries.length > 3 ? ' ; …' : ''}<br>` : ''}${ttl} · click to choose one</span>`;
    else if (n) html = `<b>${esc(n.net || n.name || n.ip)}</b>${n.unannounced ? ' <span class="ip">(unannounced)</span>' : ''}${n.ip ? ' · <span class="ip">' + esc(n.ip) + '</span>' : ''}<br>` +
      `<span class="ip">${esc(n.name)}${n.name ? ' · ' : ''}${n.as_name && !n.unannounced ? esc(n.as_name) + ' · ' : ''}${n.city ? esc(n.city) + ' · ' : ''}${ttl || 'TTL unknown'} · ${rt} · click to choose one</span>`;
  }
  else if (hit.type === 'city') html = `<b>${esc(hit.name)}</b>`;
  else if (hit.type === 'home') html = '<b>Home</b> — click for this machine';
  else if (hit.type === 'internet') html = '<b>Other</b> — traffic whose route never left your ISP’s routers or has no saved path; click to see where traffic leaves your ISP';
  if (hit.type === 'ispnode' && html) { const n = S.ispNodes.find((x) => x.key === hit.id), r = n && sumRates(n.dests, S.hosts), t = r && rateText(r.pps, r.bps); html += `<br><span class="ip">now: ${t ? esc(t) : 'idle'}</span>`; }
  if (html) html += clickHint(hit);
  tip.innerHTML = html; tip.style.display = 'block';
  const tw = tip.offsetWidth, th = tip.offsetHeight, tp = placeTip(e.clientX, e.clientY, tw, th, innerWidth, innerHeight);   // inside the window, flipped at an edge
  tip.style.left = tp.left + 'px'; tip.style.top = tp.top + 'px';
});
cv.addEventListener('mouseleave', () => { $('#tip').style.display = 'none'; S.hotRoutes = new Set(); S.hoverKey = ''; });
