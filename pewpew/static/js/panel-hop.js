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
  const at = rs.find((r) => r.city), routes = routeRows([...d.dests], S.routes, S.hosts).length;
  $('#panel-body').innerHTML = panelHtml({
    title: hopDotLabel(d), titleHtml: at ? placeLink(at.city, at.cc, d.ll) : hopDotLink(d), tag: 'hop', at: at ? null : d.ll,
    sub: `${rs.length} router${rs.length === 1 ? '' : 's'} \u00b7 ${routes} route${routes === 1 ? '' : 's'}`,
    badges: badgesSection(rs.flatMap((r) => r.badges || []), 'hop:' + key),
    sections: [
      { h: 'Routers here', html: hopListHtml(rs.slice().sort((a, b) => String(a.asn || a.owner || '').localeCompare(String(b.asn || b.owner || '')) || (a.ttl || 0) - (b.ttl || 0)), { place: 'mark',
        attrs: (r) => ` class="go" data-node="${esc(r.ip)}" title="click for the traffic through this router"`,
        extra: (r) => `${r.ix ? `<div><span class="tag ix" title="${esc(r.ix)}">IX ${ixLink(r.ix)}</span></div>` : ''}${r.provider ? `<div class="note" title="${esc(r.provider.confidence)} confidence">${esc(r.provider.value)}</div>` : ''}` }, esc) },
      { note: [...new Set(rs.map((r) => (r.how || [])[0] || 'GeoIP'))].join(' · ') },
      ...[...new Map(rs.filter((r) => geoSrcOf(r)).map((r) => [geoSrcOf(r).name + '|' + geoSrcOf(r).kind, r])).values()].map((r) => ({ html: geoSourceHtml(r, kmBetween, esc, sectionOpen(sectMemory, 'geoip')) })),   // one line per source the routers here were placed by
      hopDotNote(rs) ? { note: hopDotNote(rs) + '.', cls: 'guess' } : null,
      { h: `Routes (${routes})`, html: routeChooserHtml([...d.dests]) }] }, esc);
}
// The hosts whose saved traceroutes pass through one router.
function destsThrough(ip) {
  const out = new Set();
  for (const [dest, v] of S.routes) if ((v.hops || []).some((g) => (g || []).some((h) => h.ip === ip))) out.add(dest);
  return out;
}
// "Previous hop" and "Next hop" of one router: a row per neighbouring router, which opens it.
const ADJ_ROWS = 8;
function adjacentHtml(ip) {
  const a = routerNeighbours(S.routes, ip), me = routerOf(ip) || {}, count = (n) => `${n} route${n === 1 ? '' : 's'}`;
  const row = (e) => {
    const h = e.hop, name = h.name || h.ip, net = shortNet(h.as_name || h.owner || '');
    const handoff = h.asn && me.asn && String(h.asn) !== String(me.asn) ? '<span title="handoff: another network than this router\u2019s" aria-label="handoff">\u21c4 handoff</span>' : '';
    const gap = e.gaps ? `<span title="hops between the two did not answer or have no place, on ${count(e.gaps)}">via missing hops</span>` : '';
    const under = [net ? esc(net) : '', handoff, gap].filter(Boolean).join(' \u00b7 ');
    return `<tr class="go" data-node="${esc(h.ip)}" title="${esc([name, h.name ? h.ip : '', h.asn ? `AS${h.asn} ${h.as_name || ''}` : h.owner || ''].filter(Boolean).join(' \u00b7 '))}">` +
      `<td class="line">${h.city ? `<b>${esc(h.city)}</b> ` : ''}${esc(name)}${under ? `<div class="note">${under}</div>` : ''}</td><td class="num">${count(e.n)}</td></tr>`;
  };
  const group = (title, list, tail) => (list.length || tail ? `<h3>${title}</h3>${list.length ? `<table class="hops adj">${list.slice(0, ADJ_ROWS).map(row).join('')}</table>` : ''}` +
    `${list.length > ADJ_ROWS ? `<div class="note">+${list.length - ADJ_ROWS} more</div>` : ''}${tail ? `<div class="note">${tail}</div>` : ''}` : '');
  const tail = [a.ends.dest ? `destination of ${count(a.ends.dest)}` : '', a.ends.none ? `no reply past it on ${count(a.ends.none)}` : ''].filter(Boolean).join(' \u00b7 ');
  return group('\u2190 Previous hop', a.prev, '') + group('Next hop \u2192', a.next, tail);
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
// What only a router has, on top of the host panel: the traffic of every host whose path crosses it and the hops next to it.
function routerSections(ip, dests) {
  const traffic = S.through.get(ip)?.t;
  const rows = [...dests].map((x) => ({ ip: x, h: S.hosts.get(x), t: (traffic || {})[x] }))
    .sort((a, b) => ((b.t?.in || 0) + (b.t?.out || 0)) - ((a.t?.in || 0) + (a.t?.out || 0)));
  const tot = rows.reduce((a, x) => [a[0] + (x.t?.in || 0), a[1] + (x.t?.out || 0)], [0, 0]);
  return [
    { h: `Traffic (${rows.length} host${rows.length === 1 ? '' : 's'})`, table: { head: ['host', '\u2193 in', '\u2191 out', 'ports'], rows: rows.map((x) => ({
      cls: 'go', attrs: ` data-node="${esc(x.ip)}"`,
      cells: [`${x.h?.act > 0.05 ? '<span class="in">●</span> ' : ''}<span class="host">${esc(x.h ? label(x.h) : x.ip)}</span>`, x.t ? `<span class="nw">${fmtB(x.t.in)}</span>` : traffic ? '–' : '…', x.t ? `<span class="nw">${fmtB(x.t.out)}</span>` : traffic ? '–' : '…',
        portChips(x.t?.ports, esc, (p) => PORTS[p] || '', 3) + (x.t?.apps?.length ? ` ${appChips(x.t.apps, esc, 2)}` : '')] })) },
      html: `<div class="note" title="Bytes since pewpew started, in from and out to the hosts above: those with a saved traceroute through this router, highlighted on the map. Not all of it need have gone this way.">\u2193 ${fmtB(tot[0])} \u00b7 \u2191 ${fmtB(tot[1])} since start</div>` },
    { html: adjacentHtml(ip) }];
}
// Any router is a node like any host: the same panel, with zero traffic of its own.
function openNode(ip) { selectIp(ip); }
