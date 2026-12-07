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
    S.ispSel = { link: ispLinkKey(l), sel: S.sel };   // drawn in the selected colour while its pane is open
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
  S.hoverKey = hoverKey(hit);   // the render loop rings that node: no redraw here
  cv.classList.toggle('hot', !!hit && !(hit.type === 'ispnode' && !S.hoverKey));   // a node with no key is not clickable
  S.ispHot = hit?.type === 'isplink' ? ispLinkKey(S.ispLinks[hit.i]) : '';   // the edge a click would open: drawn in the selected colour, the others dim
  const tip = $('#tip');
  const hot = hit?.type === 'route' ? hit.group.slice(0, 1) : [];   // the one the click would pick, not the whole bundle
  if (hot.length !== S.hotRoutes.size || hot.some((ip) => !S.hotRoutes.has(ip))) S.hotRoutes = new Set(hot);
  if (!hit) { tip.style.display = 'none'; return; }
  let html = '';
  const count = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  if (hit.type === 'tracehop') html = traceHopTip(hit);
  else if (hit.type === 'route') html = routeTip(hit.ip, hit.group.length, hit.fog, !!hit.seg);
  else if (hit.type === 'host') {
    const h = S.hosts.get(hit.ip), dev = hit.dev && S.devices.get(hit.dev), remote = h && isRemote(h);
    const g = h?.geo, geo = g && (g.city || g.country) ? ' · ' + esc([g.city, g.cc || g.country].filter(Boolean).join(', ')) : '';
    const dh = dev ? dev.ips.map((ip) => S.hosts.get(ip)).filter(Boolean) : h ? [h] : [];   // a device's addresses: any one may carry the MAC or vendor
    const mac = (dh.find((x) => x.mac) || {}).mac;
    const maker = h && !remote && !dh.some((x) => x.vendor) && makerNote(mac, '') ? makerHtml(mac, '', esc) : '';
    const m = remote ? placeMark(h) : null, tag = m ? locTag(h)[0].replace('≈', '') : '';
    const facts = [m ? `${placeMark.html(m)} ${esc(m.key === 'doubtful' ? tag + ' guess' : tag)}` : '', maker, h?.inb ? `<span class="scan">↙ ${h.inb.toLocaleString()} pkts</span>` : ''];
    html = tipHtml(`<b>${esc(dev ? dev.label : label(h))}</b>${geo}`, [esc(hit.ip), esc(asnShort(h?.asn?.asn, h?.asn?.name))].filter(Boolean).join(' · '), facts.filter(Boolean).join(' · '));
  } else if (hit.type === 'flow') {
    const l = S.links.get(hit.a + '|' + hit.b);
    const rate = l ? rateText((l.rwP || 0) / RATE_TAU, (l.rwB || 0) * 8 / RATE_TAU) : '';
    html = tipHtml(`<b>${esc(label(S.hosts.get(hit.a)))}</b> ⇄ <b>${esc(label(S.hosts.get(hit.b)))}</b>`, [l?.name, rate].filter(Boolean).map(esc).join(' · '));
  } else if (hit.type === 'isplink') {   // a link on the way out: the traffic of every destination behind it
    const l = S.ispLinks[hit.i];
    if (l) { const r = sumRates(l.dests, S.hosts); html = tipHtml(`<b>${esc(l.a.label || l.a.name || 'router')}</b> → <b>${esc(l.b.label || 'WAN')}</b>`, `${count(l.dests.size, 'dest', 'dests')} · ⚡ ${esc(rateText(r.pps, r.bps) || 'idle')}`, 'click: segment'); }
  } else if (hit.type === 'hop') {
    const d = S.hopDots.get(hit.key);
    if (d) html = hopTipHtml([...d.routers.values()], hopDotLabel(d), 'hop', [count(d.dests.size, 'host')], esc);
  } else if (hit.type === 'cluster') {
    const c = clusters.get(hit.key) || [];
    html = tipHtml(`<b>${count(c.length, 'host')}</b>`, ...c.slice().sort((a, b) => b.act - a.act).slice(0, 2).map((h) => esc(label(h))), c.length > 2 ? `+${c.length - 2}` : '');
  } else if (hit.type === 'ix' || hit.type === 'fac') {
    const x = (hit.type === 'ix' ? S.infra.ixps : S.infra.facilities)[hit.i];
    html = tipHtml(`<b>${esc(x.name)}</b>`, `${hit.type === 'ix' ? 'IXP' : 'facility'} · ${esc(x.city)} · ${count(x.nets, 'net')}`);
  } else if (hit.type === 'landing') {
    const l = S.infra.landings[hit.i];
    html = tipHtml(`<b>${esc(l.name)}</b>`, `cable landing · ~${count(l.cables.length, 'cable')}`);
  } else if (hit.type === 'backbone') {
    const e = S.bbEdges.get(hit.key);
    if (e) html = tipHtml(`<b>${esc(shortNet(e.as_name) || 'AS' + e.asn)}</b> · seen link`, `AS${esc(e.asn)} · ${count(e.n, 'route')} · inferred`, 'click: details');
  } else if (hit.type === 'ispnode') {
    const n = S.ispNodes.find((x) => x.key === hit.id);
    if (n) {
      const r = sumRates(n.dests, S.hosts), rate = '⚡ ' + (rateText(r.pps, r.bps) || 'idle');
      const ttl = n.ttls?.length ? 'TTL ' + (n.ttls.length > 1 && n.kind !== 'router' ? n.ttls[0] + '–' + n.ttls[n.ttls.length - 1] : n.ttls.join(', ')) : '';
      const last = (...parts) => [...parts, rate].filter(Boolean).map(esc).join(' · ');
      if (n.kind === 'wan') {
        const isp = ispChoice(), guess = isp && S.ispAuto && isp === S.ispAuto;   // from the public IP: a guess behind CGNAT or a VPN
        html = tipHtml(`<b>WAN</b>${n.ip ? ' · ' + esc(n.ip) : ''}`, isp ? esc(asnShort(isp.asn, isp.name)) + (guess ? ' ~guess' : '') : 'ISP unknown', last());
      } else if (n.kind === 'run') html = tipHtml(`<b>${esc(n.label)}</b> · ${esc(shortNet(n.net) || 'your ISP')}`, n.ips.map(esc).join(' → '), last(ttl, count(n.dests.size, 'route')));
      else if (n.kind === 'more') html = tipHtml(`<b>${esc(n.label)}</b> · step ${n.layer}`, last(count(n.dests.size, 'route')));
      else if (n.other) html = tipHtml('<b>Other</b>', 'no named network or saved path', last(count(n.dests.size, 'dest', 'dests')));
      else if (n.kind === 'exit') {
        const e = SHOW_ISP_HOPS && n.entries[0];
        html = tipHtml(`<b>${esc(n.label)}</b>`, e ? ['↳ ' + (e.city || e.name || e.ip), n.entries.length > 1 ? `+${n.entries.length - 1}` : ''].filter(Boolean).map(esc).join(' ') : '', last(ttl, count(n.dests.size, 'dest', 'dests')));
      } else html = tipHtml(`<b>${esc(n.city || shortNet(n.net) || n.name || n.ip)}</b>`, [n.name || n.ip, n.unannounced ? 'unannounced' : shortNet(n.as_name)].filter(Boolean).map(esc).join(' · '), last(ttl, count(n.dests.size, 'route')));
    }
  } else if (hit.type === 'switch') html = `<b>${esc(S.devices.get(hit.dev)?.label || 'switch')}</b> · switch`;
  else if (hit.type === 'city') html = `<b>${esc(hit.name)}</b>`;
  else if (hit.type === 'home') html = '<b>Home</b> · this machine';
  else if (hit.type === 'internet') html = tipHtml('<b>Other</b>', 'no named network or saved path', 'click: ISP exits');
  tip.innerHTML = html; tip.style.display = 'block';
  const tw = tip.offsetWidth, th = tip.offsetHeight, tp = placeTip(e.clientX, e.clientY, tw, th, innerWidth, innerHeight);   // inside the window, flipped at an edge
  tip.style.left = tp.left + 'px'; tip.style.top = tp.top + 'px';
});
cv.addEventListener('mouseleave', () => { $('#tip').style.display = 'none'; S.hotRoutes = new Set(); S.hoverKey = ''; });
