'use strict';
// place.js: place names as links. Every pane renders a city through placeLink (lib.js placeLinkHtml); a click centres the map on it
// and opens the spot pane (panel-spot.js) for the whole city: its hosts and routers, and the routes through it. It is one step in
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
  select({ type: 'place', key, city, cc, at: ll, ips: [], title: [city, cc].filter(Boolean).join(', ') });
}
// The routes with a hop in the city, from the saved routes the page holds (the search's own index only has traces older than the
// server's last start), lit on the map and listed with the same chooser as everywhere else.
function cityRoutesHtml(sel) {
  const p = placeRoutes({ city: sel.city, cc: sel.cc, ll: sel.at }, S.routes);
  if (!p.dests.length) return '<h3>Routes through</h3><div class="note">no saved traceroute has a hop placed here</div>';
  S.litRoutes = new Set(p.dests);
  loadPorts({ ips: p.dests }, () => { if (S.sel === sel) renderPlace(sel); });   // the likely-app column
  return `<h3>Routes through</h3><div class="note">${p.hops} hop${p.hops === 1 ? '' : 's'} placed here${p.guesses ? `, ${p.guesses} by GeoIP guess` : ''}; click a destination for its route</div>${routeChooserHtml(p.dests)}`;
}
// Capture, so a row or chip that opens something of its own does not also act on a click on the place inside it.
document.addEventListener('click', (e) => {
  const a = e.target.closest ? e.target.closest('.place-link') : null;
  if (!a) return;
  e.preventDefault(); e.stopPropagation();
  if (!$('#settings').hidden) setSettings(false);
  openCity(a.dataset.place, a.dataset.cc, a.dataset.at.split(',').map(Number));
}, true);
