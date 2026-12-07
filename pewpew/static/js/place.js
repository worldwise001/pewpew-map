'use strict';
// place.js: place names as links. Every pane renders a city through placeLink (lib.js placeLinkHtml); a click centres the map on it
// and opens the spot pane (panel-spot.js) for the whole city: its hosts and routers, and its busiest routes. It is one step in
// the pane history, so Back works.
const placeSeen = { at: 0, by: new Map() };
// Where a named city is, for a row that only has the name: a router or host the page already put there, an exchange or facility
// in it, else the city list when only one city has that name. null: the name stays plain text.
function placeLL(city, cc) {
  if (!city) return null;
  const key = city + '|' + (cc || ''), now = performance.now();
  if (now - placeSeen.at > 5000) { placeSeen.at = now; placeSeen.by.clear(); }
  if (placeSeen.by.has(key)) return placeSeen.by.get(key);
  const want = { city, cc }, find = () => {
    for (const d of S.hopDots.values()) for (const r of d.routers.values()) if (r.city && atPlace(want, { city: r.city, cc: r.cc })) return d.ll;
    for (const h of S.hosts.values()) { const g = h.geo || {}; if (g.city && g.lat != null && atPlace(want, { city: g.city, cc: g.cc })) return [g.lon, g.lat]; }
    for (const x of S.infra ? [...S.infra.ixps, ...S.infra.facilities] : []) if (x.city && atPlace(want, { city: x.city, cc: x.cc })) return [x.lon, x.lat];
    const named = S.cities.filter((c) => c[0] === city);
    return named.length === 1 ? [named[0][1], named[0][2]] : null;
  };
  const ll = find();
  placeSeen.by.set(key, ll);
  return ll;
}
const placeLink = (city, cc, ll, text) => placeLinkHtml(city, cc, isDrawable(ll) ? ll : placeLL(city, cc), esc, text);
// A hop dot by its coordinates, named after its city (the coordinates themselves when it has none).
function hopDotLink(d) {
  const r = [...d.routers.values()][0] || {};
  return placeLink(r.city, r.cc, d.ll, hopDotLabel(d));
}
function openCity(city, cc, ll) {
  if (S.view !== 'global') switchView('global');
  flyTo(ll);
  const key = `city:${city}|${cc || ''}`;
  if (S.sel && S.sel.type === 'place' && S.sel.key === key && !$('#panel').hidden) return;   // already open: only centre it again
  select({ type: 'place', key, city, cc, at: ll, ips: [], title: placeText(city, cc, regionOf(city, cc, ll)) });
}
// The routes that end in the city or have a hop there, from the saved routes the page holds (the search's own index only has traces
// older than the server's last start), ranked by use (topRoutes) and lit on the map. ending: the ips of the hosts there.
function cityRoutesHtml(sel, want, ending) {
  const p = placeRoutes(want, S.routes);
  const rows = topRoutes(p.dests, ending.filter((ip) => S.routes.has(ip)), S.hosts, performance.now(), routeHostOk);
  if (!rows.length) return '<h3>Top routes</h3><div class="note">no saved traceroute ends or has a hop here</div>';
  if (S.hotRoutes.size && sel.topOrder) {   // the pointer is on a row: hold the order, newcomers last
    const was = new Map(sel.topOrder.map((ip, i) => [ip, i])), at = (r) => (was.has(r.ip) ? was.get(r.ip) : was.size);
    rows.sort((a, b) => at(a) - at(b));
  }
  sel.topOrder = rows.map((r) => r.ip);
  S.litRoutes = new Set(sel.topOrder);
  const cut = segmentListCut(rows.length, sel.allRoutes);
  const row = (r) => {
    const h = S.hosts.get(r.ip), name = label(h);
    return `<tr class="go" data-openroute="${esc(r.ip)}" data-route="${esc(r.ip)}" title="open this route"><td class="host">${esc(name)}${name !== r.ip ? `<div class="ip">${esc(r.ip)}</div>` : ''}</td>` +
      `<td class="note nw">${r.ends ? 'ends here' : 'through'}</td><td class="num">${esc(r.live ? rateText(r.pps, r.bps).split(' · ')[0] : `${r.packets.toLocaleString()} pkts`)}</td><td class="num">${r.age === Infinity ? '' : esc(agoShort(r.age))}</td></tr>`;
  };
  return `<h3>Top routes (${rows.length})</h3><table class="hops">${rows.slice(0, cut.n).map(row).join('')}</table>` +
    (cut.note ? `<div class="note">${cut.note}</div>` : '') + (cut.toggle ? `<div class="chips"><span class="chip" data-allroutes="1">${cut.toggle}</span></div>` : '') +
    (p.guesses ? `<div class="note">${p.guesses} of ${p.hops} hop${p.hops === 1 ? '' : 's'} here placed by guess</div>` : '');
}
$('#panel-body').addEventListener('click', (e) => {
  if (!e.target.closest('[data-allroutes]') || !S.sel || S.sel.type !== 'place') return;
  S.sel.allRoutes = !S.sel.allRoutes;
  renderPlace(S.sel);
});
// Capture, so a row or chip that opens something of its own does not also act on a click on the place inside it.
document.addEventListener('click', (e) => {
  const a = e.target.closest ? e.target.closest('.place-link') : null;
  if (!a) return;
  e.preventDefault(); e.stopPropagation();
  if (!$('#settings').hidden) setSettings(false);
  openCity(a.dataset.place, a.dataset.cc, a.dataset.at.split(',').map(Number));
}, true);
