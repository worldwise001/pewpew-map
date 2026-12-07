'use strict';
// panel-hop.js: hop / router panel
function showHop(key) {
  const d = S.hopDots.get(key);
  unselect();
  if (!d) return select(null);
  panelView(() => showHop(key));
  S.sel = { type: 'hop', key };
  const hopSel = S.sel;
  loadPorts({ ips: [...d.dests] }, () => { if (S.sel === hopSel) showHop(key); });   // the likely-app column of the routes below
  const rs = [...d.routers.values()].sort((a, b) => (a.ttl || 0) - (b.ttl || 0));
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = panelHtml({
    title: hopDotLabel(d), tag: 'hop', sub: 'traceroute location', at: d.ll,
    badges: badgesSection(rs.flatMap((r) => r.badges || []), 'hop:' + key),
    sections: [
      { h: 'Routers here', table: { head: ['ttl', 'router', 'network', 'rtt'], rows: rs.map((r) => ({
        cls: 'go', attrs: ` data-node="${esc(r.ip)}" title="click for the traffic through this router"`,
        cells: [esc(r.ttl ?? ''),
          `${esc(r.name || r.ip)}${r.name ? `<div class="ip">${esc(r.ip)}</div>` : ''}${r.ix ? `<span class="tag">IX ${esc(r.ix)}</span>` : ''}${hopMethodTag(r) ? `<span class="tag" title="${esc(hopMethodTip(r))}">${esc(hopMethodTag(r))}</span>` : ''}`,
          `${r.asn ? `<span class="asn-link" data-asn="${esc(r.asn)}" style="color:${hashHue(r.asn)}">AS${esc(r.asn)}</span> ` : ''}${esc(r.as_name || '')}${r.provider ? `<div class="ip" title="${esc(r.provider.confidence)} confidence">${esc(r.provider.value)}</div>` : ''}`,
          r.rtt != null ? esc(r.rtt.toFixed(2)) + ' ms' : ''] })) } },
      { note: 'Click a router for the traffic through it, or a network for its details.' },
      { note: [...new Set(rs.map((r) => (r.how || [])[0] || 'GeoIP'))].join(' · ') },
      ...[...new Map(rs.filter((r) => geoSrcOf(r)).map((r) => [geoSrcOf(r).name + '|' + geoSrcOf(r).kind, r])).values()].map((r) => ({ html: geoSourceHtml(r, kmBetween, esc, sectionOpen(sectMemory, 'geoip')) })),   // one line per source the routers here were placed by
      hopDotNote(rs) ? { note: hopDotNote(rs) + '.', cls: 'guess' } : null,
      { h: `Routes through here (${routeRows([...d.dests], S.routes, S.hosts).length})`, html: routeChooserHtml([...d.dests]) }] }, esc);
}
// The hosts whose saved traceroutes pass through one router.
function destsThrough(ip) {
  const out = new Set();
  for (const [dest, v] of S.routes) if ((v.hops || []).some((g) => (g || []).some((h) => h.ip === ip))) out.add(dest);
  return out;
}
// The routers seen right before and right after one router in saved traceroutes (its observed routing peers),
// with how many routes showed each. Adjacent means the neighbouring located hop, so it is a guide, not a link list.
function peersOf(ip) {
  const before = new Map(), after = new Map();
  const add = (m, hop) => { if (!hop.ip || hop.ip === ip || hop.private) return; const e = m.get(hop.ip) || { hop, n: 0 }; e.n++; m.set(hop.ip, e); };
  for (const v of S.routes.values()) {
    const g = v.hops || [];
    const i = g.findIndex((grp) => (grp || []).some((h) => h.ip === ip));
    if (i < 0) continue;
    for (const h of g[i - 1] || []) add(before, h);
    for (const h of g[i + 1] || []) add(after, h);
  }
  const rows = (m, dir) => [...m.values()].map((e) => ({ dir, ...e })).sort((a, b) => b.n - a.n);
  return [...rows(before, 'before'), ...rows(after, 'after')];
}
// A router seen in a traceroute, or null.
function routerOf(ip) {
  for (const d of S.hopDots.values()) if (d.routers.has(ip)) return { ...d.routers.get(ip), ll: d.ll };   // ll: where its hop dot is drawn
  return null;
}
// Bytes each host exchanged with us, for the hosts whose paths cross one router: fetched once, kept per router.
function loadThrough(ip) {
  const have = S.through.get(ip);
  if (have && Date.now() - have.at < 5000) return;
  S.through.set(ip, { at: Date.now(), t: have?.t || null });
  const ips = [...destsThrough(ip)].slice(0, 200);
  if (!ips.length) return;
  api('/api/through?ips=' + ips.map(encodeURIComponent).join(',')).then((t) => S.through.set(ip, { at: Date.now(), t })).catch(() => {});
}
// What only a router has, on top of the host panel: the traffic of every host whose path crosses it and its routing peers.
function routerSections(ip, dests) {
  const traffic = S.through.get(ip)?.t, peers = peersOf(ip);
  const rows = [...dests].map((x) => ({ ip: x, h: S.hosts.get(x), t: (traffic || {})[x] }))
    .sort((a, b) => ((b.t?.in || 0) + (b.t?.out || 0)) - ((a.t?.in || 0) + (a.t?.out || 0)));
  const tot = rows.reduce((a, x) => [a[0] + (x.t?.in || 0), a[1] + (x.t?.out || 0)], [0, 0]);
  return [
    { h: `Traffic through here (${rows.length} host${rows.length === 1 ? '' : 's'})`, table: { head: ['host', 'from it', 'to it', 'ports'], rows: rows.map((x) => ({
      cls: 'go', attrs: ` data-node="${esc(x.ip)}"`,
      cells: [`${x.h?.act > 0.05 ? '<span class="in">●</span> ' : ''}${esc(x.h ? label(x.h) : x.ip)}`, x.t ? fmtB(x.t.in) : traffic ? '–' : '…', x.t ? fmtB(x.t.out) : traffic ? '–' : '…',
        portChips(x.t?.ports, esc, (p) => PORTS[p] || '', 3) + (x.t?.apps?.length ? ` ${appChips(x.t.apps, esc, 2)}` : '')] })) } },
    peers.length ? { h: `Routing peers seen in traceroutes (${peers.length})`, table: { head: ['', 'router', 'network', 'routes'], rows: peers.slice(0, 30).map((e) => ({
      cls: 'go', attrs: ` data-node="${esc(e.hop.ip)}"`,
      cells: [e.dir === 'before' ? 'from' : 'to', `${esc(e.hop.name || e.hop.ip)}${e.hop.name ? `<div class="ip">${esc(e.hop.ip)}</div>` : ''}`,
        `${e.hop.asn ? `AS${esc(e.hop.asn)} ` : ''}${esc(e.hop.as_name || '')}`, String(e.n)] })) } } : null,
    peers.length ? { note: '"from" routers appear just before this one on a path to the hosts above, "to" routers just after. Click one to open it.' } : null,
    { note: `Totals since start: ${fmtB(tot[0])} from these hosts, ${fmtB(tot[1])} to them. Hosts are those with a saved traceroute through this router; the map highlights them.` }];
}
// Any router is a node like any host: the same panel, with zero traffic of its own.
function openNode(ip) { selectIp(ip); }
