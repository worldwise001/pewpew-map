'use strict';
// panel-spot.js: routes-out, stretch, spot (stacked) panel
function routesOutHtml() {
  const isp = ispChoice();
  if (!isp) return '<h3>Routes</h3><div class="note">none yet: needs saved traceroutes</div>';
  const r = lastIsp = ispRoutes(S.routes, S.hosts, isp.asn, (ip) => (S.hosts.get(ip)?.inb || 0) + (S.hosts.get(ip)?.outb || 0));
  lastTree = r.trunk;
  const kinds = HANDOFF_KINDS.filter((k) => r.handoffs.has(k)), handoff = handoffTreeHtml(r, kinds);
  return `<h3>Your ISP</h3><div><span style="color:${hashHue(isp.asn)}">AS${esc(isp.asn)}</span> ${esc(isp.name)} <span class="chip" data-act2="isp" style="cursor:pointer" title="the wrong network? set the ASN yourself">correct…</span></div>
    <div class="note">${esc(isp.how)}${isp.how === 'set by you' ? '' : '; a guess, wrong behind a VPN, CGNAT or hidden hops'}</div>
    <h3>Inside ISP <span class="empty">(${r.trunk.dests.size} routes)</span></h3>
    ${r.trunk.children.length ? `<div class="tree">${treeRowsHtml(r.trunk)}</div>` : '<div class="note">no saved route starts in this network</div>'}
    <h3>Egress</h3>${kinds.length ? `<div class="tree">${handoff}</div>` : '<div class="note">no routes leave it yet</div>'}
    <div class="note">${r.inside.size ? `${r.inside.size} route${r.inside.size === 1 ? '' : 's'} stay inside it. ` : ''}${r.direct.size ? `${r.direct.size} route${r.direct.size === 1 ? '' : 's'} have none of your ISP's routers; the first network seen counts as egress. ` : ''}${r.outside.size} route${r.outside.size === 1 ? '' : 's'} have no usable hop (not listed).
      Handoff kinds are guesses from evidence: an exchange address, a BGP relationship if one was saved, or the network's type; transit and peer are not read from any contract or full BGP data. Open a network's arrow for why.</div>`;
}
$('#panel-body').addEventListener('click', (e) => {
  const tog = e.target.closest('[data-tog]'), br = e.target.closest('[data-branch]'), ho = e.target.closest('[data-handoff]'), fix = e.target.closest('[data-act2="isp"]');
  if (e.target.closest('[data-act2="globe"]')) return switchView('global');
  if (fix) {
    const cur = ispChoice(), v = prompt("ASN of your ISP (a number like 64500; leave empty to work it out again)", cur ? cur.asn : '');
    if (v === null) return;
    const asn = v.replace(/\D/g, '');
    save('ispAsn', asn || null); rebuildIspNodes();
    if (S.sel) refreshPanel();
  } else if (tog) {
    const id = tog.dataset.tog, n = /^[he]:/.test(id) ? null : treeFind(lastTree, id);
    const open = id.startsWith('e:') ? S.treeOpen.has(id) : id.startsWith('h:') ? S.treeOpen.has(id) || !S.treeOpen.has('-' + id) : S.treeOpen.has(id) || (n && n.depth === 0 && !S.treeOpen.has('-' + id));
    if (open) { S.treeOpen.delete(id); S.treeOpen.add('-' + id); } else { S.treeOpen.add(id); S.treeOpen.delete('-' + id); }
    rerenderPanel();
  } else if (br && lastTree) {
    const n = treeFind(lastTree, br.dataset.branch); if (!n) return;
    const via = `inside your ISP, via ${n.as_name.split(' - ').pop() || 'AS' + n.asn}`;
    openRoutes('branch:' + n.id, [...n.dests], via + (n.city ? ' · ' + n.city : ''), undefined, esc(via) + (n.city ? ' · ' + placeLink(n.city, n.cc, null, n.city) : ''));
  } else if (ho && lastIsp) {
    const id = ho.dataset.handoff, k = lastIsp.handoffs.get(id);
    if (k) return openRoutes('handoff:' + id, [...k.dests], `handed off to ${id}`);
    for (const g of lastIsp.handoffs.values()) {
      const n = g.nets.find((x) => x.id === id);
      if (!n) continue;
      const to = `handed to ${n.as_name.split(' - ').pop() || 'AS' + n.asn}${n.ix ? ' at ' + n.ix : ''}`;
      return openRoutes('handoff:' + id, [...n.dests], to + (n.city ? ' · ' + n.city : ''), undefined, esc(to) + (n.city ? ' · ' + placeLink(n.city, n.cc, null, n.city) : ''));
    }
  }
});
function openRoutes(key, ips, title, extra, titleHtml) {   // extra: optional () => html shown above the destinations; titleHtml: the title with its place as a link
  const pts = routeRows(ips, S.routes, S.hosts).map((r) => routePts(r.ip, S.routes.get(r.ip)));
  select({ type: 'routes', key, ips, lit: true, stretch: sharedStretch(pts), title, extra, titleHtml });
}
// Where the stretch common to the listed routes starts and ends, how long it is and how many routers lie on it.
function stretchHtml(stretch, ips) {
  const f = stretchFacts(stretch, ips, S.routes, kmBetween);
  if (!f) return '';
  const e = stretchEnds(stretch, ips, S.routes), line = (what, m) => {
    const c = commonEnd(m);
    return c.top ? `<div class="note" title="${esc(what)}"><b>${what === 'before' ? 'before' : 'after'}:</b> ${endText(c.top, esc, (x) => placeLink(x.city, x.cc, null, x.city))}${c.others ? ` <span class="tag">+${c.others} other${c.others === 1 ? '' : 's'}</span>` : ''}${m.size > 1 && c.n < m.size ? ` · ${c.n} of ${m.size} routes` : ''}</div>` : '';
  };
  const end = (ll) => {
    if (kmBetween(ll, S.home) < 1) return 'Home';
    const d = S.hopDots.get(llKey(ll));
    if (!d) return `${ll[1].toFixed(1)}, ${ll[0].toFixed(1)}`;
    const nets = [...new Map([...d.routers.values()].filter((r) => r.asn).map((r) => [r.asn, r])).values()].slice(0, 2)
      .map((r) => `${(r.as_name || '').split(' - ').pop().replace(/,.*$/, '') || 'AS' + r.asn} (AS${r.asn})`);
    return [hopDotLabel(d).split(',')[0], ...nets.length ? [nets.join(' / ')] : []].join(' · ');
  };
  const endHtml = (ll) => {   // the same, with the city a link
    const text = end(ll), [first, ...rest] = text.split(' · '), d = text === 'Home' ? null : S.hopDots.get(llKey(ll)), r = d ? [...d.routers.values()][0] || {} : {};
    return [r.city ? placeLink(r.city, r.cc, d.ll, first) : esc(first), ...rest.map(esc)].join(' · ');
  };
  const segs = stretch.slice(0, 6).map(([a, b]) => `<span class="chip" data-seg="${esc(segKey(a, b))}" title="open this segment">${esc(end(a).split(' · ')[0])} → ${esc(end(b).split(' · ')[0])}</span>`).join('');
  return `<div class="stretch"><b>${endHtml(f.from)}</b> → <b>${endHtml(f.to)}</b><div class="note">shared stretch · ${f.ttl ? `hops ${esc(ttlText(f.ttl))} · ` : ''}${Math.round(f.km).toLocaleString()} km · ${f.routers.size} router${f.routers.size === 1 ? '' : 's'} on it</div>${line('before', e.before)}${line('after', e.after)}${segs ? `<div class="chips">${segs}</div>` : ''}</div>`;
}
function renderRoutes(sel) {
  if (S.sel !== sel) return;
  S.stretch = sel.stretch || null; if (sel.lit) S.litRoutes = new Set(sel.ips);
  const live = sel.ips.filter((ip) => S.routes.has(ip) && routeHostOk(S.hosts.get(ip))), scroll = $('#panel').scrollTop;
  loadPorts({ ips: live }, () => renderRoutes(sel));   // the likely-app column, from /api/through
  $('#panel-body').innerHTML = `<h2>${sel.titleHtml || esc(sel.title)}</h2><div class="note">click a destination for its pane and trace; hover to preview the route</div>` +
    stretchHtml(sel.stretch, live) + (sel.extra ? sel.extra() : '') + routeChooserHtml(live, sel.stretch && stretchFacts(sel.stretch, live, S.routes, kmBetween)?.ttls, sel.stretch && stretchEnds(sel.stretch, live, S.routes).after) + `<div class="note">${live.length} route${live.length === 1 ? '' : 's'} ; the bright stretch on the map is common to all of them</div>`;
  $('#panel').scrollTop = scroll;
}
$('#panel-body').addEventListener('mouseover', (e) => {
  const r = e.target.closest('[data-route]'), ip = r && r.dataset.route;
  if (ip ? !(S.hotRoutes.size === 1 && S.hotRoutes.has(ip)) : S.hotRoutes.size) S.hotRoutes = ip ? new Set([ip]) : new Set();
});
$('#panel-body').addEventListener('mouseleave', () => { S.hotRoutes = new Set(); });
function renderPlace(sel) {
  if (S.sel !== sel) return;
  const city = sel.city ? placeMembers({ city: sel.city, cc: sel.cc, ll: sel.at }, S.hosts, S.hopDots, isRemote) : null;   // a place link: the whole city
  if (city) sel.routers = city.routers;
  const c = city ? city.hosts : clusters.get(sel.key) || sel.ips.map((ip) => S.hosts.get(ip)).filter(Boolean);
  placeOrder(sel.ips, c);   // newcomers at the same spot join the list, last
  const hs = sel.ips.map((ip) => S.hosts.get(ip)).filter(Boolean), rts = sel.routers || [];
  if (!city && !hs.length && !rts.length) { $('#panel-body').innerHTML = '<div class="empty">nothing here any more (it may have aged out)</div>'; return; }
  const g = (hs[0] || {}).geo || {}, r0 = rts[0] || {};
  const place = [g.city, g.region, g.country || g.cc].filter(Boolean).join(', ') || [r0.city, r0.cc].filter(Boolean).join(', ') || 'this spot';
  const n = hs.length + rts.length, what = hs.length === n ? `${n} destination${n === 1 ? '' : 's'}` : `${n} node${n === 1 ? '' : 's'}`;
  const srcAll = [...new Set(hs.map((h) => locTag(h)[0]).concat(rts.map((r) => locSource((r.how || [])[0] || 'GeoIP'))))], srcs = srcAll.slice(0, 3).join(', ') + (srcAll.length > 3 ? ` +${srcAll.length - 3} more` : '');
  const cityRow = S.cities.find((c) => c[0] === (g.city || r0.city)), codes = airportCodes(cityRow);   // the city's airport codes, by its name
  loadPorts(sel);
  const scroll = $('#panel').scrollTop;
  const named = g.city ? placeLink(g.city, g.cc, [g.lon, g.lat], place) : placeLink(r0.city, r0.cc, null, place);
  $('#panel-body').innerHTML = `<h2>${sel.city ? placeLink(sel.city, sel.cc, sel.at) : sel.title ? esc(sel.title) : named}${sel.title ? '' : codes.map((c) => `<span class="tag" title="airport code">${esc(c)}</span>`).join('')}</h2>
    <div class="${sel.sub ? 'sub' : 'note'}">${sel.sub ? esc(sel.sub) : n ? `${what} identified · located by ${esc(srcs)}` : 'no host or router seen here'}</div>${sel.city ? coordsHtml(sel.at) : sel.title ? '' : hs[0] && isRemote(hs[0]) ? coordsHtml(hs[0].ll) : ''}
    ${hs.length ? `<h3>Hosts (${hs.length})</h3><table class="hops">${hs.map((h) => {
      const org = h.asn?.name, live = h.act > 0.05 ? '<span class="in">●</span> ' : '';
      return `<tr><td><span class="peer" data-node="${esc(h.ip)}">${live}<span class="lbl">${esc(label(h))}</span></span><br>` +
        `<span class="note">${esc(h.ip)}${h.asn?.asn ? ' · AS' + esc(h.asn.asn) : ''}${org ? ' ' + esc(org) : ''} · ${esc(locTag(h)[0])}${h.seen ? ' · seen ' + esc(agoShort((performance.now() - h.seen) / 1000)) : ''}</span>` +
        `${S.portsOf.get(h.ip)?.ports?.length ? `<br>${portChips(S.portsOf.get(h.ip).ports, esc, (p) => PORTS[p] || '')}` : ''}` +
        `${S.portsOf.get(h.ip)?.apps?.length ? `<br>${appChips(S.portsOf.get(h.ip).apps, esc)}` : ''}</td></tr>`;
    }).join('')}</table>` : ''}
    ${rts.length ? `<h3>Routers (${rts.length})</h3><table class="hops">${rts.map((r) => `<tr><td><span class="peer" data-node="${esc(r.ip)}"><span class="lbl">${esc(r.name || r.ip)}</span></span><br>` +
      `<span class="note">${esc(r.ip)}${r.asn ? ' · AS' + esc(r.asn) : ''}${r.as_name ? ' ' + esc(r.as_name) : ''}${r.ttl != null ? ' · ttl ' + esc(r.ttl) : ''}${r.tracedAt ? ' · traced ' + esc(agoShort(Date.now() / 1000 - r.tracedAt)) : ''}</span></td></tr>`).join('')}</table>` : ''}
    ${city ? cityRoutesHtml(sel) : ''}`;
  $('#panel').scrollTop = scroll;
}
