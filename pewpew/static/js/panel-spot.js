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
// How far the hosts there typically are: hops from the TTL their packets arrived with (hop_est), latency from pings already on file
// (--ping-hosts). Never from traceroute reply times, and nothing is probed for this.
function spotTypicalRows(hs) {
  const hosts = (n) => `${n} host${n === 1 ? '' : 's'}`, none = (why) => `<span class="note" title="${esc(why)}">no measurement</span>`;
  const hops = typicalOf(hs.map((h) => S.portsOf.get(h.ip)?.hop_est ?? h.hop_est)), ping = typicalOf(hs.map((h) => h.pingMs ?? S.portsOf.get(h.ip)?.ping));
  const row = (text, n, from, tip) => `<span title="${esc(tip)}">about ${esc(text)} <span class="note">median of ${hosts(n)}, ${from}</span></span>`;
  return [
    ['hops', hops ? row(String(Math.round(hops.median)), hops.n, 'TTL', `an estimate from the TTL each host's packets arrived with; the way back can differ from the way out. ${hops.n} of ${hosts(hs.length)} have one.`)
      : none('no host here has sent enough packets to estimate a hop count')],
    ['latency', ping ? row(`${ping.median < 10 ? ping.median.toFixed(1) : Math.round(ping.median)} ms`, ping.n, 'ping', `round trip, the fastest of three echo requests to each host, at most a day old. ${ping.n} of ${hosts(hs.length)} have one.`)
      : none(S.caps.ping ? 'no host here has been pinged (only busy hosts that plain GeoIP places are)' : 'active ping is off (--ping-hosts), and traceroute times are not used')],
  ];
}
// Coordinates, the airport codes of the city (from pewpath's city list: one airport per city), and what is typical of its hosts.
function spotFactsHtml(want, at, hs) {
  const air = want ? cityAirports(want, S.cities) : [];
  const rows = [];
  if (isDrawable(at)) rows.push(['lat, lon', `${(+at[1]).toFixed(2)}, ${(+at[0]).toFixed(2)}`]);
  if (want) rows.push(['airport', air.length ? air.map((a) => [a.iata && `IATA ${esc(a.iata)}`, a.icao && `ICAO ${esc(a.icao)}`].filter(Boolean).join(' · ')).join('<br>') : '<span class="note">none known</span>']);
  if (hs.length) rows.push(...spotTypicalRows(hs));
  return rows.length ? panelHtml({ sections: [{ kv: rows }] }, esc) : '';
}
const SPOT_GROUP_ROWS = 4;   // rows of one network before "show all"
// A row is a name line (with the address only when the name does not spell it, and the age) and at most one line of what is its own.
function spotRow(ip, name, age, own, mark = '') {
  const full = name || ip, addr = full !== ip && !nameHasIp(full, ip);
  return `<tr><td><span class="peer" data-node="${esc(ip)}" title="${esc(full === ip ? ip : `${full} · ${ip}`)}">${mark}<span class="lbl">${esc(shortHost(full))}</span></span>${addr ? ` <span class="note">${esc(ip)}</span>` : ''}` +
    `${own.length ? `<div>${own.join(' ')}</div>` : ''}</td><td class="num note">${esc(age)}</td></tr>`;
}
const spotFacts = (h) => ({ where: placeMark(h).key, ports: S.portsOf.get(h.ip)?.ports || [], apps: S.portsOf.get(h.ip)?.apps || [] });
const portsText = (ports) => portChips(ports, esc, (p) => PORTS[p] || '');
function spotHostRow(h, shared) {
  const f = spotFacts(h), own = [];
  if (!shared.where) own.push(placeMark.html(placeMark(h)));
  if (!shared.ports && f.ports.length) own.push(portsText(f.ports));
  if (!shared.apps && f.apps.length) own.push(appChips(f.apps, esc));
  return spotRow(h.ip, label(h), h.seen ? agoShort((performance.now() - h.seen) / 1000) : '', own, h.act > 0.05 ? '<span class="in">●</span> ' : '');
}
function spotRouterRow(r) {
  const own = ['<span class="tag">router</span>'];
  if (!r.asn && r.as_name) own.push(`<span class="note">${esc(r.as_name)}</span>`);
  if (r.ttl != null) own.push(`<span class="note">ttl ${esc(r.ttl)}</span>`);
  own.push(placeMark.html(placeMark(r)));
  return spotRow(r.ip, r.name, r.tracedAt ? `traced ${agoShort(Date.now() / 1000 - r.tracedAt)}` : '', own);
}
// The networks seen here: one group per ASN holding its hosts and its routers, so no network is listed twice.
function spotNetworksHtml(sel, hs, rts) {
  const groups = groupByAsn(hs, rts), open = sel.openNets || (sel.openNets = new Set()), count = (n, what) => (n ? `${n} ${what}${n === 1 ? '' : 's'}` : '');
  const nets = groups.filter((x) => x.asn).length, bare = groups.filter((x) => !x.asn).reduce((a, x) => a + x.hosts.length + x.routers.length, 0);
  return `<h3>Networks observed here (${nets}${bare ? ` + ${bare} without ASN` : ''})</h3>` + (groups.length ? groups.map((x) => {
    const shared = sharedHostFacts(x.hosts.map(spotFacts)), all = open.has(x.key);
    const above = sel.topShown || new Set(), listed = x.hosts.filter((h) => !above.has(h.ip)), upThere = x.hosts.length - listed.length;
    const rows = [...listed.map((h) => spotHostRow(h, shared)), ...x.routers.map(spotRouterRow)];
    const common = [shared.where && `<span class="note">all ${placeMark.html(placeMark(x.hosts[0]))}</span>`, shared.ports && portsText(shared.ports), shared.apps && appChips(shared.apps, esc)].filter(Boolean);
    return `<div class="netgroup">${x.asn ? asnLinkHtml(x.asn, String(x.name).split(' - ').pop(), esc, hashHue) : '<b>No ASN</b>'} <span class="note">${[count(x.hosts.length, 'host'), count(x.routers.length, 'router'), x.guesses ? `${x.guesses} placed by guess` : ''].filter(Boolean).join(' · ')}</span>` +
      `${common.length ? `<div>${common.join(' ')}</div>` : ''}${upThere ? `<div class="note">↑ ${upThere} in Top routes</div>` : ''}</div>` +
      `<table class="hops">${(all ? rows : rows.slice(0, SPOT_GROUP_ROWS)).join('')}</table>` +
      (rows.length > SPOT_GROUP_ROWS ? `<div class="chips"><span class="chip" data-netall="${esc(x.key)}">${all ? 'show fewer' : `show all ${rows.length}`}</span></div>` : '');
  }).join('') : '<div class="note">none known</div>');
}
const SPOT_CITIES = 4;   // adjacent cities, and network pairs under each, before "show all"
// The cities one step away on saved routes, and which networks carry each step.
function spotNeighboursHtml(sel, want) {
  const cities = cityNeighbours(want, S.routes), all = !!sel.allCities;
  const who = (x) => (x ? asnLinkHtml(x.asn, String(x.name).split(' - ').pop(), esc, hashHue) : '<span class="note">no ASN</span>');
  const row = (l) => `<tr><td>${who(l.near)} → ${who(l.far)}<div>${l.near && l.far ? `<span class="tag" title="${+l.near.asn === +l.far.asn ? 'one network on both sides' : 'the traffic changes network between the two cities'}">${+l.near.asn === +l.far.asn ? 'backbone' : 'handoff'}</span>` : ''}` +
    `${l.missing ? ' <span class="tag guess" title="hops between the two never answered or have no place">via missing hops</span>' : ''}${l.guess ? ' <span class="tag geo-guess" title="a hop here is placed by guess">guess</span>' : ''}</div></td><td class="num">${l.n}</td></tr>`;
  const one = (c) => `<div class="netgroup">${placeLink(c.city, c.cc, c.ll)} <span class="note">${c.n} route${c.n === 1 ? '' : 's'}</span></div>` +
    `<table class="hops">${(all ? c.links : c.links.slice(0, SPOT_CITIES)).map(row).join('')}</table>${!all && c.links.length > SPOT_CITIES ? `<div class="note">+${c.links.length - SPOT_CITIES} more</div>` : ''}`;
  const more = cities.length > SPOT_CITIES || cities.some((c) => c.links.length > SPOT_CITIES);
  return `<h3>Adjacent cities (${cities.length})</h3>` + (cities.length
    ? (all ? cities : cities.slice(0, SPOT_CITIES)).map(one).join('') + (more ? `<div class="chips"><span class="chip" data-allcities="1">${all ? 'show fewer' : `show all ${cities.length}`}</span></div>` : '')
    : '<div class="note">no saved route goes from here to another city</div>');
}
$('#panel-body').addEventListener('click', (e) => {
  if (!e.target.closest('[data-allcities]') || !S.sel || S.sel.type !== 'place') return;
  S.sel.allCities = !S.sel.allCities;
  renderPlace(S.sel);
});
// Internet exchanges PeeringDB lists in the city, from the overlay data the server already holds (nothing is asked for on a click).
function spotExchangesHtml(want) {
  const ixs = cityExchanges(want, S.infra && S.infra.ixps);
  return `<h3>Internet exchanges (${ixs.length})</h3>` + (ixs.length
    ? `<table class="hops">${ixs.map(({ x, i }) => `<tr class="go" data-ix="${i}" title="open this exchange"><td>${esc(x.name)}</td><td class="num">${x.nets.toLocaleString()} members</td></tr>`).join('')}</table>`
    : `<div class="note">${S.infra && S.infra.ixps.length ? 'none known' : 'none known: no exchange data loaded'}</div>`);
}
$('#panel-body').addEventListener('click', (e) => {
  const b = e.target.closest('[data-netall]');
  if (!b || !S.sel || S.sel.type !== 'place') return;
  const open = S.sel.openNets, key = b.dataset.netall;
  if (open.has(key)) open.delete(key); else open.add(key);
  renderPlace(S.sel);
});
function renderPlace(sel) {
  if (S.sel !== sel) return;
  const city = sel.city ? placeMembers({ city: sel.city, cc: sel.cc, ll: sel.at }, S.hosts, S.hopDots, isRemote) : null;   // a place link: the whole city
  if (city) sel.routers = city.routers;
  const c = city ? city.hosts : clusters.get(sel.key) || sel.ips.map((ip) => S.hosts.get(ip)).filter(Boolean);
  placeOrder(sel.ips, c);   // newcomers at the same spot join the list, last
  const hs = sel.ips.map((ip) => S.hosts.get(ip)).filter(Boolean), rts = sel.routers || [];
  if (!city && !hs.length && !rts.length) { $('#panel-body').innerHTML = '<div class="empty">nothing here any more (it may have aged out)</div>'; return; }
  const g = (hs[0] || {}).geo || {}, r0 = rts[0] || {};
  const place = (g.city ? placeText(g.city, g.cc, regionOf(g.city, g.cc, [g.lon, g.lat])) : placeText(r0.city, r0.cc)) || g.country || 'this spot';
  const n = hs.length + rts.length, what = hs.length === n ? `${n} destination${n === 1 ? '' : 's'}` : `${n} node${n === 1 ? '' : 's'}`;
  const srcAll = [...new Set(hs.map((h) => locTag(h)[0]).concat(rts.map((r) => locSource((r.how || [])[0] || 'GeoIP'))))], srcs = srcAll.slice(0, 2).join(', ') + (srcAll.length > 2 ? ` +${srcAll.length - 2}` : '');
  loadPorts(sel);
  sel.topShown = null;
  const scroll = $('#panel').scrollTop;
  // the city this spot is, when it has one: what the airports and exchanges are looked up by
  const named = g.city ? { city: g.city, cc: g.cc, ll: [g.lon, g.lat] } : r0.city ? { city: r0.city, cc: r0.cc, ll: placeLL(r0.city, r0.cc) } : null;
  const want = sel.city ? { city: sel.city, cc: sel.cc, ll: sel.at } : sel.title ? null : named;
  const at = sel.city ? sel.at : !sel.title && hs[0] && isRemote(hs[0]) ? hs[0].ll : want && want.ll;
  // the pane's own place: not a link to itself; its full names in the tooltip
  const full = want ? placeFull(want.city, want.cc, regionOf(want.city, want.cc, want.ll)) : '';
  const title = `<span${full ? ` title="${esc(full)}"` : ''}>${esc(sel.title || place)}</span>`;
  $('#panel-body').innerHTML = `<h2>${title}</h2>
    <div class="${sel.sub ? 'sub' : 'note'}"${sel.sub || !n ? '' : ` title="how they were located: ${esc(srcAll.join(', '))}"`}>${sel.sub ? esc(sel.sub) : n ? `${what} · by ${esc(srcs)}` : 'no host or router seen here'}</div>
    ${spotFactsHtml(want, at, hs)}
    ${want ? cityRoutesHtml(sel, want, hs.map((h) => h.ip)) : ''}
    ${spotNetworksHtml(sel, hs, rts)}
    ${want ? spotNeighboursHtml(sel, want) : ''}
    ${want ? spotExchangesHtml(want) : ''}`;
  $('#panel').scrollTop = scroll;
}
