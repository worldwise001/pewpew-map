'use strict';
// search.js: the top-bar search box: DNS name, IP (exact, prefix, CIDR), ASN or network name, route
// Matching and ranking are pure and live in lib.js (searchGroups); this file builds the entries from what the page
// already knows (hosts, saved routes and their hops), draws the dropdown with DOM nodes (no innerHTML), and opens
// the result with the existing panels.
const searchBox = { input: $('#q'), list: $('#q-results'), entries: [], builtAt: 0, builtKey: '', groups: [], flat: [], active: -1, open: new Set(), places: [], placesKey: null, placesTimer: 0 };
searchBox.input.placeholder = 'Search name, IP, route, ASN, city   /';
const SEARCH_HINT = 'Keywords: via:name  via:asn (site rule)  via:geoip  via:ix  via:edge  via:anycast  via:unplaced  probable  \u00b7 e.g. \u201cprobable toronto\u201d, \u201cvia:name cork\u201d';

// Places: hops by where the rules put them (the server's hop_places table). Asked for a via:/probable keyword; the
// answer is kept per query so typing on does not flash it away, and an old answer never replaces a newer query's.
function askPlaces(parsed) {
  const key = parsed.keywords ? placeQuery(parsed) : null;   // a plain city name is answered from the page (cityMatches)
  if (key === searchBox.placesKey) return;
  searchBox.placesKey = key;
  clearTimeout(searchBox.placesTimer);
  if (key === null) { searchBox.places = []; return; }
  searchBox.placesTimer = setTimeout(() => {
    api('/api/search/places?' + key).then((r) => { if (searchBox.placesKey === key) { searchBox.places = (r && r.places) || []; renderSearch(); } }).catch(() => {});
  }, 150);
}
function pickPlace(p) {
  searchBox.list.hidden = true; searchBox.input.blur();
  const count = ` (${p.hops} hop${p.hops === 1 ? '' : 's'}${p.probable ? ', ' + p.probable + ' probable' : ''})`;
  openRoutes('place:' + p.city + ':' + p.cc, p.dests, `Routes through ${p.city}${p.cc ? ', ' + p.cc : ''}${count}`, undefined, `Routes through ${placeLink(p.city, p.cc)}${esc(count)}`);
}

// A city name typed in the box: the cities it names (searchCities), picked like a place link in a pane.
function cityMatches(parsed) {
  if (!cityQuery(parsed)) return [];
  const seen = [];
  for (const h of S.hosts.values()) {
    if (!isRemote(h) || h.unknown) continue;
    const g = h.pop || h.geo || {};
    if (g.city) seen.push({ city: g.city, cc: g.cc, ll: h.ll });
  }
  for (const d of S.hopDots.values()) for (const r of d.routers.values()) if (r.city && !r.dest) seen.push({ city: r.city, cc: r.cc, ll: d.ll });
  return searchCities(parsed.text, seen, S.cities.map((c) => ({ city: c[0], cc: c[5], ll: [c[1], c[2]], iata: c[3], icao: c[4] })));
}
function pickCity(c) {
  searchBox.list.hidden = true; searchBox.input.blur();
  openCity(c.city, c.cc, c.ll);
}
function renderCityRows(list, cities) {
  if (!cities.length) return;
  list.append(el('h4', null, `Cities (${cities.length})`));
  for (const c of cities) {
    const region = regionOf(c.city, c.cc, c.ll), row = el('div', 'row'), main = el('div', 'main', (c.code ? c.code + ' · ' : '') + placeText(c.city, c.cc, region));
    row.title = placeFull(c.city, c.cc, region);
    main.append(el('div', 'sub', c.n ? `${c.n} host${c.n === 1 ? '' : 's'} and routers here` : 'nothing seen here'));
    row.append(main);
    row.setAttribute('role', 'option');
    row.addEventListener('mousedown', (ev) => { ev.preventDefault(); pickCity(c); });
    searchBox.flat.push({ city: c, row }); list.append(row);
  }
}

function buildSearchEntries() {
  const key = [S.routesGen, S.routes.size, S.hosts.size].join('|');
  if (key === searchBox.builtKey && performance.now() - searchBox.builtAt < 3000) return searchBox.entries;
  const hostEnts = [], nets = new Map(), hops = new Map(), dests = [];
  const net = (asn, name) => {
    if (asn == null) return null;
    let n = nets.get(asn);
    if (!n) { n = { kind: 'asn', label: `AS${asn} ${name || ''}`.trim(), ips: [], names: [name].filter(Boolean), asn, asnName: name || '', seen: 0, hosts: new Set(), dests: new Set() }; nets.set(asn, n); }
    if (name && !n.asnName) { n.asnName = name; n.names = [name]; n.label = `AS${asn} ${name}`; }
    return n;
  };
  for (const h of S.hosts.values()) {
    const a = h.asn && h.asn.asn != null ? h.asn.asn : null;
    hostEnts.push({ kind: 'host', label: label(h), ips: [h.ip], names: [h.label, h.hostname, ...(h.names || [])].filter(Boolean), asn: a, asnName: h.asn?.name || '', seen: h.seen || 0, ip: h.ip });
    const n = net(a, h.asn?.name);
    if (n) { n.hosts.add(h.ip); n.seen = Math.max(n.seen, h.seen || 0); }
  }
  for (const [dest, v] of S.routes) {
    const h = S.hosts.get(dest), seen = h?.seen || 0;
    let dh = null;
    for (const group of v.hops || []) for (const x of group || []) {
      if (!x || !x.ip) continue;
      if (x.ip === dest) { dh = x; continue; }
      if (x.private) continue;
      let e = hops.get(x.ip);
      if (!e) { e = { kind: 'route', via: true, label: 'via ' + x.ip, ips: [x.ip], names: [x.name].filter(Boolean), asn: x.asn ?? null, asnName: x.as_name || '', seen: 0, dests: new Set(), ip: x.ip }; hops.set(x.ip, e); }
      e.dests.add(dest); e.seen = Math.max(e.seen, seen);
      if (x.asn != null) { const n = net(x.asn, x.as_name); n.dests.add(dest); n.seen = Math.max(n.seen, seen); }
    }
    const a = h?.asn?.asn ?? dh?.asn ?? null;
    if (a != null) net(a, h?.asn?.name || dh?.as_name)?.dests.add(dest);
    dests.push({ kind: 'route', label: h ? label(h) : dh?.name || dest, ips: [dest], names: [h?.label, h?.hostname, ...(h?.names || []), dh?.name].filter(Boolean), asn: a, asnName: h?.asn?.name || dh?.as_name || '',
      seen, ip: dest, hops: (v.hops || []).length });
  }
  searchBox.entries = [...hostEnts, ...nets.values(), ...dests, ...hops.values()];
  searchBox.builtKey = key; searchBox.builtAt = performance.now();
  return searchBox.entries;
}

function searchSide(e) {
  const ago = (s) => (s ? agoShort((performance.now() - s) / 1000) + ' ago' : '');
  if (e.kind === 'asn') return `${e.hosts.size} host${e.hosts.size === 1 ? '' : 's'} · ${e.dests.size} route${e.dests.size === 1 ? '' : 's'}`;
  if (e.via) return `${e.dests.size} route${e.dests.size === 1 ? '' : 's'}`;
  const h = S.hosts.get(e.ip), r = h ? rateOf(h) : null, rate = r && (r.pps || r.bps) ? rateText(r.pps, r.bps) : '';
  return [rate, ago(e.seen), e.kind === 'route' && e.hops ? e.hops + ' hops' : ''].filter(Boolean).join(' · ');
}
const SEARCH_TITLES = { host: 'Hosts', asn: 'Networks / ASNs', route: 'Routes' };

function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
function renderSearch() {
  const q = searchBox.input.value.trim(), list = searchBox.list;
  list.replaceChildren(); searchBox.flat = [];
  if (document.activeElement !== searchBox.input) { list.hidden = true; return; }
  if (!q) { list.append(el('div', 'none hint', SEARCH_HINT)); list.hidden = false; return; }
  const parsed = parseSearch(q);
  askPlaces(parsed);
  const groups = parsed.text && !parsed.keywords ? searchGroups(buildSearchEntries(), parsed.text, 1e9) : [];
  const places = searchBox.places, cities = cityMatches(parsed);
  if (!groups.length && !places.length && !cities.length) list.append(el('div', 'none', 'no match'));
  renderCityRows(list, cities);   // a city is always the first entry, so Enter takes it
  for (const g of groups) {
    const open = searchBox.open.has(g.kind), rows = open ? g.rows : g.rows.slice(0, SEARCH_CAP);
    list.append(el('h4', null, `${SEARCH_TITLES[g.kind]} (${g.total})`));
    for (const { e } of rows) {
      const row = el('div', 'row'), main = el('div', 'main', e.label);
      const sub = [e.ips[0] && e.ips[0] !== e.label ? e.ips[0] : '', e.kind !== 'asn' && e.asn != null ? `AS${e.asn}${e.asnName ? ' ' + e.asnName.replace(/^\S+ - /, '') : ''}` : ''].filter(Boolean).join(' · ');
      main.append(el('div', 'sub', sub));
      row.append(main, el('div', 'side', searchSide(e)));
      row.setAttribute('role', 'option');
      row.addEventListener('mousedown', (ev) => { ev.preventDefault(); pickSearch(e); });
      searchBox.flat.push({ e, row }); list.append(row);
    }
    if (g.total > rows.length) {
      const more = el('div', 'more', `+${g.total - rows.length} more`);
      more.addEventListener('mousedown', (ev) => { ev.preventDefault(); searchBox.open.add(g.kind); renderSearch(); });
      list.append(more);
    }
  }
  if (places.length) {
    list.append(el('h4', null, `Places (${places.length})`));
    for (const p of places) {
      const row = el('div', 'row'), main = el('div', 'main', p.city + (p.cc ? ', ' + p.cc : ''));
      main.append(el('div', 'sub', `${p.hops} hop${p.hops === 1 ? '' : 's'} on ${p.routes} route${p.routes === 1 ? '' : 's'}`));
      row.append(main, el('div', 'side', p.probable ? `${p.probable} probable` : ''));
      row.setAttribute('role', 'option');
      row.addEventListener('mousedown', (ev) => { ev.preventDefault(); pickPlace(p); });
      searchBox.flat.push({ place: p, row }); list.append(row);
    }
  }
  setSearchActive(searchBox.flat.length ? Math.min(Math.max(searchBox.active, 0), searchBox.flat.length - 1) : -1);
  list.hidden = false;
}
function setSearchActive(i) {
  searchBox.active = i;
  searchBox.flat.forEach((x, j) => x.row.classList.toggle('on', j === i));
  if (searchBox.flat[i]) searchBox.flat[i].row.scrollIntoView({ block: 'nearest' });
}

// In the Home view the map is not a globe: centre the node that stands for the thing found (a LAN device, the ISP's router for
// a network, else "Other", the Internet node) and let the selection highlight it.
function centreHomeNode(n) {
  const x = n && (n.x ?? n.fx), y = n && (n.y ?? n.fy);
  if (x == null || y == null) return;
  S.homeUserZoom = true;
  const k = Math.max(S.zt.home.k, 0.8);
  d3.select(cv).transition().duration(500).call(zoom.transform, d3.zoomIdentity.translate(W / 2 - k * x, H / 2 - k * y).scale(k));
}
const homeNodeFor = (ip, asn) => (ip && !isRemote(S.hosts.get(ip) || {}) && S.hosts.get(ip) ? devOf(ip) : null)
  || (asn != null && S.ispNodes.find((n) => String(n.asn) === String(asn))) || internetNode;
function showAt(ip, asn) {   // centre on where an address is: its dot on the map, in the Home view its node
  const h = S.hosts.get(ip);
  if (S.view === 'home') { centreHomeNode(homeNodeFor(ip, asn ?? h?.asn?.asn)); return; }
  if (h && isPlaced(h)) flyTo(h.ll);   // an unplaced host is never put on the map: only its panel opens
}
const routesCrossing = (pred) => [...S.routes].filter(([, v]) => (v.hops || []).some((g) => (g || []).some((x) => x && x.ip && pred(x)))).map(([ip]) => ip);
function pickSearch(e) {
  searchBox.list.hidden = true; searchBox.input.blur();
  if (e.kind === 'host') { selectIp(e.ip); showAt(e.ip); return; }
  if (e.kind === 'asn') { openAsn(e.asn); if (S.view === 'home') showAt(null, e.asn); return; }   // its own pane: hosts, routes, routers, cities
  if (e.via) { openRoutes('via:' + e.ip, [...e.dests], 'Routes through ' + e.ip + (e.names[0] ? ' (' + e.names[0] + ')' : '')); showAt(null, e.asn); return; }
  openRoute(e.ip); showAt(e.ip);   // a destination's saved route: its own pane (hops, segments, runs), as a click in the route chooser does
}

searchBox.input.addEventListener('input', () => { searchBox.open.clear(); searchBox.active = 0; renderSearch(); });
searchBox.input.addEventListener('focus', () => { searchBox.input.select(); renderSearch(); });
searchBox.input.addEventListener('blur', () => { searchBox.list.hidden = true; });
searchBox.input.addEventListener('keydown', (ev) => {
  const n = searchBox.flat.length;
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); if (n) setSearchActive((searchBox.active + (ev.key === 'ArrowDown' ? 1 : n - 1)) % n); }
  else if (ev.key === 'Enter') { ev.preventDefault(); const x = searchBox.flat[searchBox.active]; if (x) { if (x.city) pickCity(x.city); else if (x.place) pickPlace(x.place); else pickSearch(x.e); } }
  else if (ev.key === 'Escape') { ev.preventDefault(); searchBox.input.value = ''; searchBox.list.hidden = true; searchBox.input.blur(); }
});
