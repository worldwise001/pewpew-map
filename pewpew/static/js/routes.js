'use strict';
// routes.js: observed backbone routes
// ------------------------------------------------------------------ observed backbone routes
// Edges between located traceroute hops, per network (pure aggregation in lib.js). Inferred from saved traceroutes:
// a traceroute shows which places a network's routers sit in, not the fibre between them, so edges are drawn dashed.
function rebuildBackbone() {
  if (!S.showBackbone) return;
  S.bbEdges = backboneEdges(S.routes, kmBetween);
  S.bbList = [...S.bbEdges.values()].sort((a, b) => a.n - b.n);   // busiest drawn last, on top
  S.bbMax = S.bbList.length ? S.bbList[S.bbList.length - 1].n : 1;
}
function setBackbone(v) {
  S.showBackbone = v; save('backbone', v); $('#backbone').classList.toggle('on', v);
  if (v) rebuildBackbone(); else if (S.sel && S.sel.type === 'backbone') select(null);
  S.proj.length = 0;
}
// The seen links, neutral (nothing is coloured by network) and wider the more routes use them. The opened one is drawn in the selected colour, with the layer off too (the busy route list opens them).
function drawBackbone(k) {
  const selKey = S.sel && S.sel.type === 'backbone' ? S.sel.key : null;
  const list = S.showBackbone ? S.bbList : selKey && S.bbEdges.has(selKey) ? [S.bbEdges.get(selKey)] : [];
  if (!list.length) return;
  ctx.lineCap = 'round';
  for (const e of list) {
    const on = e.key === selKey, st = backboneStyle(e.n, S.bbMax);
    ctx.strokeStyle = routeInk(on, PAL.neutral);
    ctx.globalAlpha = on ? 1 : st.alpha;
    ctx.lineWidth = (on ? SEL_W : st.w) / k;
    ctx.setLineDash(on ? [] : [4 / k, 3 / k]);   // dashed: inferred from traceroutes, not a surveyed path
    strokeArc(e.a, e.b, 14);
  }
  ctx.setLineDash([]); ctx.globalAlpha = 1;
}
// The nearest edge within `tol` px of a world point (wx, wy), or null.
function backboneHit(wx, wy, tol) {
  if (!S.showBackbone) return null;
  const h = nearestEdge(S.bbList, wx, wy, tol);
  return h ? { type: 'backbone', key: h.key } : null;
}
function nearestEdge(list, wx, wy, tol) {
  let best = null, bd = tol;
  for (const e of list) {
    let prev = null;
    for (let i = 0; i <= 14; i++) {
      const p = arcPoint(e.a, e.b, i / 14);
      if (prev && p[2] && prev[2]) { const d = segDist(wx, wy, prev[0], prev[1], p[0], p[1]); if (d <= bd) { bd = d; best = e; } }
      prev = p;
    }
  }
  return best;
}
const netLink = (asn, name) => asnLinkHtml(asn, name, esc);
function showBackbone(key) {
  const e = S.bbEdges.get(key);
  unselect();
  if (!e) return select(null);
  panelView(() => showBackbone(key));
  S.sel = { type: 'backbone', key };
  const spot = (ll) => S.hopDots.get(ll[0].toFixed(1) + ',' + ll[1].toFixed(1));
  const placeName = (ll) => { const d = spot(ll); return d ? hopDotLabel(d) : `${ll[1].toFixed(1)}, ${ll[0].toFixed(1)}`; };
  const routerRows = (m) => [...m.values()].sort((a, b) => b.n - a.n).map(({ hop, n }) => ({
    cls: 'go', attrs: ` data-node="${esc(hop.ip)}" title="click for the traffic through this router"`,
    cells: [`<div class="host">${esc(hop.name || hop.ip)}${hop.name ? `<div class="ip">${esc(hop.ip)}</div>` : ''}</div>`, netLink(hop.asn, hop.as_name), String(n)] }));
  const placeHtml = (ll) => { const d = spot(ll); return d ? hopDotLink(d) : esc(placeName(ll)); };
  const peerSection = (title, side, end) => {
    const hHtml = `Beyond ${placeHtml(end)}`;
    const nets = peerNetworks(side);
    return nets.length ? { h: title, hHtml, table: { head: ['network', 'router', 'routes'], rows: nets.flatMap((p) => p.routers.slice(0, 4).map((r, i) => ({
      cls: 'go', attrs: ` data-node="${esc(r.hop.ip)}"`,
      cells: [i ? '' : netLink(p.asn, p.as_name) + (p.asn === e.asn ? ' <span class="note">same network</span>' : ''), `<div class="host">${esc(r.hop.name || r.hop.ip)}${r.hop.name ? `<div class="ip">${esc(r.hop.ip)}</div>` : ''}</div>`, String(r.n)] }))).slice(0, 24) } }
      : { h: title, hHtml, note: 'none seen: the edge is at the start or end of every route that uses it' };
  };
  const dests = [...e.dests];
  const peers = [peerSection(`Beyond ${placeName(e.a)}`, e.sideA, e.a), peerSection(`Beyond ${placeName(e.b)}`, e.sideB, e.b)];
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = panelHtml({
    title: e.as_name || 'AS' + e.asn, tag: 'seen link', sub: `AS${e.asn} · ${Math.round(e.km).toLocaleString('en-US')} km`,
    at: e.mid,
    sections: [
      { h: 'Endpoints', table: { rows: [e.a, e.b].map((ll, i) => ({
        cls: 'go', attrs: ` data-ll="${ll[0]},${ll[1]}" title="click to fly there and open this location"`,
        cells: [`${(i ? e.hb : e.ha).size ? placeMark.html(dotMark([...(i ? e.hb : e.ha).values()].map((x) => x.hop))) + ' ' : ''}<b>${placeHtml(ll)}</b> <span class="note">${ll[1].toFixed(2)}, ${ll[0].toFixed(2)}</span>` +
          [...(i ? e.hb : e.ha).values()].slice(0, 3).map((x) => `<div class="ip host">${esc(x.hop.name || x.hop.ip)}</div>`).join('')] })) } },
      { h: `Routes (${e.n})`, chips: dests.slice(0, 40).map((ip) => ({ text: S.hosts.has(ip) ? label(S.hosts.get(ip)) : ip, attrs: ` data-node="${esc(ip)}"` })) },
      { html: `<details class="more" data-sect="route-more"${sectionOpen(sectMemory, 'route-more') ? ' open' : ''}><summary>Routers & peers</summary>
        <h3>Edge routers</h3>
        <table class="hops"><tr><th>router</th><th>network</th><th>routes</th></tr>${[...routerRows(e.ha), ...routerRows(e.hb)].map((r) => `<tr class="${r.cls}"${r.attrs}>${r.cells.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>
        ${peers.map((p) => panelHtml({ title: '', sections: [p] }, esc).replace('<h2></h2>', '')).join('')}
        </details>` },
      { note: 'Inferred: routers of this network appeared consecutively at these two places on saved routes. Not a fibre path.' },
      { note: 'Peers: networks and routers adjacent to this edge on those routes.' }] }, esc);
  flyTo(e.mid);
}

// The common trunk routes as a list; a row flies to the pair and opens its busiest network's edge panel (showBackbone).
function showTrunks() {
  unselect();
  panelView(() => showTrunks());
  S.sel = { type: 'trunks' };
  const placeName = (ll) => { const d = S.hopDots.get(ll[0].toFixed(1) + ',' + ll[1].toFixed(1)); return d ? hopDotLabel(d) : `${ll[1].toFixed(1)}, ${ll[0].toFixed(1)}`; };
  const placeHtml = (ll) => { const d = S.hopDots.get(ll[0].toFixed(1) + ',' + ll[1].toFixed(1)); return d ? hopDotLink(d) : esc(placeName(ll)); };
  S.bbEdges = backboneEdges(S.routes, kmBetween);   // fresh, and present even when no layer is on (showBackbone reads it)
  const all = trunkEdges(S.bbEdges, S.trunkAll ? 2 : TRUNK_MIN);
  const hopRange = (t) => t.ttlMin == null ? '' : t.ttlMin === t.ttlMax ? `${t.ttlMed}` : `${t.ttlMed} (${t.ttlMin}–${t.ttlMax})`;
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = panelHtml({
    title: `${all.length} busy route${all.length === 1 ? '' : 's'}`, 
    sections: [
      { note: `Place pairs shared by routes to ${S.trunkAll ? 2 : TRUNK_MIN}+ networks, excluding path ends.` },
      { html: `<label class="note"><input type="checkbox" id="trunk-all"${S.trunkAll ? ' checked' : ''}> show all edges (2 networks instead of ${TRUNK_MIN})</label>` },
      all.length ? { table: { head: ['network', 'from → to', 'km', 'paths', 'hop'], rows: all.slice(0, 100).map((t) => ({
        cls: 'go', attrs: ` data-trunk="${esc(t.top)}" data-mid="${t.mid[0]},${t.mid[1]}" title="click to fly there and open this route"`,
        cells: [t.nets.slice(0, 2).map((n) => netLink(n.asn, n.as_name)).join('<br>') + (t.nets.length > 2 ? `<div class="ip">+${t.nets.length - 2} more</div>` : ''),
          `${placeHtml(t.a)} → ${placeHtml(t.b)}`, Math.round(t.km).toLocaleString('en-US'), `${t.paths}<div class="ip">${t.dnets} networks</div>`, esc(hopRange(t))] })) } }
        : { note: 'None yet: needs saved traceroutes sharing a middle section. "show all edges" lowers the threshold to 2 networks.' },
      all.length > 100 ? { note: `Showing the busiest 100 of ${all.length}.` } : null,
      { note: 'Inferred from traceroutes, not cable. hop: median TTL where the pair was crossed (range in brackets). Paths: saved routes, each counted once.' }] }, esc);
}
// Routers of one network in one city, from every saved traceroute, as one row each. The home network (the one the first
// public router of most routes belongs to) is the way out of the house, so its bundles come first.
function showBundles() {
  unselect();
  panelView(() => showBundles());
  S.sel = { type: 'bundles' };
  const { isp, bundles } = bundleRoutes(S.routes);
  const ispName = bundles.find((b) => b.isp)?.as_name;
  const dotFor = (b) => { for (const d of S.hopDots.values()) for (const ip of b.routers.keys()) if (d.routers.has(ip)) return d; return null; };
  const rng = (lo, hi, f = (x) => x) => lo == null ? '' : lo === hi ? f(lo) : `${f(lo)}–${f(hi)}`;
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = panelHtml({
    title: `${bundles.length} route bundle${bundles.length === 1 ? '' : 's'}`, 
    sections: [
      { note: isp ? `Your network looks like AS${isp}${ispName ? ' ' + ispName : ''}: its routers are the way out of the house.` : 'Routers of one network in one city.' },
      bundles.length ? { table: { head: ['network', 'city', 'routers', 'hop', 'rtt', 'paths'], rows: bundles.slice(0, 150).map((b) => {
        const d = dotFor(b);
        return { cls: 'go', attrs: d ? ` data-bundle="${esc(d.key)}" title="click to fly there and open the routers"` : '',
          cells: [netLink(b.asn, b.as_name) + (b.isp ? '<div class="ip">your ISP</div>' : ''), b.city ? placeLink(b.city, b.cc, d?.ll) : 'unplaced',
            b.routers.size, esc(rng(b.ttlMin, b.ttlMax)), esc(rng(b.rttMin, b.rttMax, (x) => x.toFixed(1) + ' ms')), b.dests.size] };
      }) } } : { note: 'None yet: needs saved traceroutes.' },
      bundles.length > 150 ? { note: `Showing the first 150 of ${bundles.length}.` } : null,
      { note: 'One row per network and city over all saved traceroutes. paths: destinations whose routes cross it. Locations are per router (hostname, IXP or GeoIP); hollow dots are still guesses.' }] }, esc);
}
document.addEventListener('click', (e) => {
  const el = e.target.closest('tr[data-bundle]');
  if (!el || e.target.closest('.asn-link')) return;
  const d = S.hopDots.get(el.dataset.bundle);
  if (d) { flyTo(d.ll); showHop(d.key); }
});
document.addEventListener('change', (e) => {
  if (e.target.id !== 'trunk-all') return;
  S.trunkAll = e.target.checked; showTrunks();
});

