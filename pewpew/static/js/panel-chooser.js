'use strict';
// panel-chooser.js: spot ports, route chooser
// Everything drawn at one spot: the panel lists each destination there, busiest first when opened.
// The order then stays put (newcomers go last) so rows don't jump under the pointer.
// The ports each host at a spot was reached on, with whether they were encrypted: asked for the hosts listed, once every 10 s.
function loadPorts(sel, again = renderPlace) {
  const stale = sel.ips.filter((ip) => !S.portsOf.has(ip) || Date.now() - S.portsOf.get(ip).at > 10000).slice(0, 200);
  if (!stale.length || sel.portsAsked && Date.now() - sel.portsAsked < 3000) return;
  sel.portsAsked = Date.now();
  api('/api/through?ips=' + stale.map(encodeURIComponent).join(',')).then((t) => {
    for (const ip of stale) S.portsOf.set(ip, { at: Date.now(), ports: (t[ip] || {}).ports || [], apps: (t[ip] || {}).apps || [], hop_est: (t[ip] || {}).hop_est, ping: (t[ip] || {}).ping, pkts: (t[ip] || {}).pkts, last: (t[ip] || {}).last });
    again(sel);
  }).catch(() => {});
}
// The route chooser: one row per saved route ending at a placed host, most recently heard from first. Hovering a row draws
// that whole route on the map; choosing it opens the destination's page and its trace.
function routeChooserHtml(ips, ttls, after) {   // ttls: per-route [lo, hi] hop numbers inside the shared stretch, when there is one
  const rows = routeRows(ips, S.routes, S.hosts), now = Date.now() / 1000;
  if (!rows.length) return '<div class="note">no routes to a placed host</div>';
  const differs = after && commonEnd(after).others > 0;   // the next hop after the stretch is a column only when routes disagree
  const appOf = (ip) => S.portsOf.get(ip)?.apps || [], withApps = rows.some((r) => appOf(r.ip).length);   // the app column appears once any destination has a guess
  return panelHtml({ sections: [{ table: { head: ['destination', ...withApps ? ['likely app'] : [], 'network', 'hops', ...ttls ? ['in stretch'] : [], ...differs ? ['after the stretch'] : [], 'dir', 'now', 'traced', 'seen'], rows: rows.map((r) => {
    const h = S.hosts.get(r.ip);
    return { cls: 'go', attrs: ` data-openroute="${esc(r.ip)}" data-route="${esc(r.ip)}" title="open the route to ${esc(r.ip)}"`, cells: [
      `<div class="host">${esc(label(h))}${label(h) !== r.ip ? `<div class="ip">${esc(r.ip)}</div>` : ''}</div>`, ...withApps ? [appChips(appOf(r.ip), esc, 1)] : [],
      r.asn ? `<span style="color:${hashHue(r.asn)}">AS${esc(r.asn)}</span> ${esc(r.asName)}` : '',
      r.hops ? `${r.hops}<div class="ip">${r.routers} router${r.routers === 1 ? '' : 's'}</div>` : '<span class="note">no replies</span>', ...ttls ? [ttls.has(r.ip) ? 'hop ' + ttlText(ttls.get(r.ip)) : ''] : [], ...differs ? [after.has(r.ip) ? `<span class="note">${endText(after.get(r.ip), esc, (x) => placeLink(x.city, x.cc, null, x.city))}</span>` : ''] : [], r.inward ? '↙ in' : '↗ out',
      ((rr) => esc(rateText(rr.pps, rr.bps)))(rateOf(h)), r.tracedAt ? esc(agoShort(now - r.tracedAt)) : '', r.seen ? esc(agoShort((performance.now() - r.seen) / 1000)) : ''] };
  }) } }] }, esc);
}
