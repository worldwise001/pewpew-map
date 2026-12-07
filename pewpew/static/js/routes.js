'use strict';
// routes.js: observed backbone routes
// ------------------------------------------------------------------ observed backbone routes
// Edges between located traceroute hops, per network (pure aggregation in lib.js). Inferred from saved traceroutes:
// a traceroute shows which places a network's routers sit in, not the fibre between them, so edges are drawn dashed.
function rebuildBackbone() {
  if (!S.showBackbone && !S.showTrunks) return;
  S.bbEdges = backboneEdges(S.routes, kmBetween);
  S.trunks = S.showTrunks ? trunkEdges(S.bbEdges, S.trunkAll ? 2 : TRUNK_MIN) : [];
  S.trMax = S.trunks.length ? S.trunks[0].paths : 1;
  S.bbList = [...S.bbEdges.values()].sort((a, b) => a.n - b.n);   // busiest drawn last, on top
  S.bbMax = S.bbList.length ? S.bbList[S.bbList.length - 1].n : 1;
}
function setBackbone(v) {
  S.showBackbone = v; save('backbone', v); $('#backbone').classList.toggle('on', v);
  if (v) rebuildBackbone(); else if (S.sel && S.sel.type === 'backbone' && !S.showTrunks) select(null);
  S.proj.length = 0;
}
// Trunk routes: the busiest middle place-pairs (lib.js trunkEdges), drawn over the backbone overlay, thicker, brighter, solid.
function setTrunks(v) {
  S.showTrunks = v; save('trunks', v); $('#trunks').classList.toggle('on', v);
  if (v) rebuildBackbone(); else S.trunks = [];
  S.proj.length = 0;
}
function drawBackbone(k, trunk = false) {
  const list = trunk ? S.trunks : S.showBackbone ? S.bbList : [];
  if (!list.length) return;
  const selKey = S.sel && S.sel.type === 'backbone' ? S.sel.key : null;
  ctx.lineCap = 'round';
  for (const e of list) {
    const on = trunk ? e.top === selKey : e.key === selKey;
    const st = trunk ? trunkStyle(e.paths, S.trMax) : backboneStyle(e.n, S.bbMax);
    ctx.strokeStyle = hashHue(trunk ? e.nets[0].asn : e.asn);
    ctx.globalAlpha = on ? 1 : st.alpha;
    ctx.lineWidth = (st.w + (on ? 1.2 : 0)) / k;
    ctx.setLineDash(on || trunk ? [] : [5 / k, 4 / k]);   // backbone dashed: inferred from traceroutes, not a surveyed path
    strokeArc(e.a, e.b, 14);
  }
  ctx.setLineDash([]); ctx.globalAlpha = 1;
}
const drawTrunks = (k) => drawBackbone(k, true);
function trunkHit(wx, wy, tol) {
  const h = nearestEdge(S.showTrunks ? S.trunks : [], wx, wy, tol);
  return h ? { type: 'backbone', key: h.top } : null;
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
const netLink = (asn, name) => `${asn ? `<span class="asn-link" data-asn="${esc(asn)}" style="color:${hashHue(asn)}">AS${esc(asn)}</span> ` : ''}${esc(name || '')}`;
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
    cells: [`${esc(hop.name || hop.ip)}${hop.name ? `<div class="ip">${esc(hop.ip)}</div>` : ''}`, netLink(hop.asn, hop.as_name), String(n)] }));
  const peerSection = (title, side) => {
    const nets = peerNetworks(side);
    return nets.length ? { h: title, table: { head: ['network', 'router', 'routes'], rows: nets.flatMap((p) => p.routers.slice(0, 4).map((r, i) => ({
      cls: 'go', attrs: ` data-node="${esc(r.hop.ip)}"`,
      cells: [i ? '' : netLink(p.asn, p.as_name) + (p.asn === e.asn ? ' <span class="note">same network</span>' : ''), `${esc(r.hop.name || r.hop.ip)}${r.hop.name ? `<div class="ip">${esc(r.hop.ip)}</div>` : ''}`, String(r.n)] }))).slice(0, 24) } }
      : { h: title, note: 'none seen: the edge is at the start or end of every route that uses it' };
  };
  const dests = [...e.dests];
  const peers = [peerSection(`Beyond ${placeName(e.a)}`, e.sideA), peerSection(`Beyond ${placeName(e.b)}`, e.sideB)];
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = panelHtml({
    title: e.as_name || 'AS' + e.asn, tag: 'seen link', sub: `AS${e.asn} · ${placeName(e.a)} ↔ ${placeName(e.b)} · ${Math.round(e.km).toLocaleString('en-US')} km apart`,
    at: e.mid,
    sections: [
      { h: 'The two ends', table: { rows: [e.a, e.b].map((ll, i) => ({
        cls: 'go', attrs: ` data-ll="${ll[0]},${ll[1]}" title="click to fly there and open this location"`,
        cells: [`<b>${esc(placeName(ll))}</b><div class="ip">${ll[1].toFixed(2)}, ${ll[0].toFixed(2)}</div>`,
          [...(i ? e.hb : e.ha).values()].slice(0, 3).map((x) => esc(x.hop.name || x.hop.ip)).join('<br>')] })) } },
      { h: `Routes using it (${e.n})`, chips: dests.slice(0, 40).map((ip) => ({ text: S.hosts.has(ip) ? label(S.hosts.get(ip)) : ip, attrs: ` data-node="${esc(ip)}"` })) },
      { html: `<details class="more" data-sect="route-more"${sectionOpen(sectMemory, 'route-more') ? ' open' : ''}><summary>More detail: observed routers and routing peers</summary>
        <h3>Routers at the ends</h3>
        <table class="hops"><tr><th>router</th><th>network</th><th>routes</th></tr>${[...routerRows(e.ha), ...routerRows(e.hb)].map((r) => `<tr class="${r.cls}"${r.attrs}>${r.cells.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>
        ${peers.map((p) => panelHtml({ title: '', sections: [p] }, esc).replace('<h2></h2>', '')).join('')}
        </details>` },
      { note: 'Inferred from traceroutes: this joins two places where routers of this network appeared one after another on saved routes. It is not a physical fibre path, and the real path between the ends may differ.' },
      { note: 'Peers are the networks and routers seen just before and after this edge on those routes. Click a router for the traffic through it.' }] }, esc);
  flyTo(e.mid);
}

// The common trunk routes as a list; a row flies to the pair and opens its busiest network's edge panel (showBackbone).
function showTrunks() {
  unselect();
  panelView(() => showTrunks());
  S.sel = { type: 'trunks' };
  const placeName = (ll) => { const d = S.hopDots.get(ll[0].toFixed(1) + ',' + ll[1].toFixed(1)); return d ? hopDotLabel(d) : `${ll[1].toFixed(1)}, ${ll[0].toFixed(1)}`; };
  S.bbEdges = backboneEdges(S.routes, kmBetween);   // fresh, and present even when no layer is on (showBackbone reads it)
  const all = trunkEdges(S.bbEdges, S.trunkAll ? 2 : TRUNK_MIN);
  const hopRange = (t) => t.ttlMin == null ? '' : t.ttlMin === t.ttlMax ? `${t.ttlMed}` : `${t.ttlMed} (${t.ttlMin}–${t.ttlMax})`;
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = panelHtml({
    title: `${all.length} busy route${all.length === 1 ? '' : 's'}`, tag: 'busy routes', sub: `place pairs that routes to ${S.trunkAll ? 2 : TRUNK_MIN}+ different networks share, away from both ends of the path`,
    sections: [
      { html: `<label class="note"><input type="checkbox" id="trunk-all"${S.trunkAll ? ' checked' : ''}> show all edges (2 networks instead of ${TRUNK_MIN})</label>` },
      all.length ? { table: { head: ['network', 'from → to', 'km', 'paths', 'hop'], rows: all.slice(0, 100).map((t) => ({
        cls: 'go', attrs: ` data-trunk="${esc(t.top)}" data-mid="${t.mid[0]},${t.mid[1]}" title="click to fly there and open this route"`,
        cells: [t.nets.slice(0, 2).map((n) => netLink(n.asn, n.as_name)).join('<br>') + (t.nets.length > 2 ? `<div class="ip">+${t.nets.length - 2} more</div>` : ''),
          `${esc(placeName(t.a))} → ${esc(placeName(t.b))}`, Math.round(t.km).toLocaleString('en-US'), `${t.paths}<div class="ip">${t.dnets} networks</div>`, esc(hopRange(t))] })) } }
        : { note: 'No busy route yet: it needs saved traceroutes (background traces) that share a middle section. Turn on "show all edges" to see pairs two networks share.' },
      all.length > 100 ? { note: `Showing the busiest 100 of ${all.length}.` } : null,
      { note: 'Inferred from traceroutes, as the seen links are: places and the networks seen between them, not cable. "hop" is the median hop number where the pair was crossed (range in brackets). Paths counts saved routes, each once.' }] }, esc);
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
    title: `${bundles.length} route bundle${bundles.length === 1 ? '' : 's'}`, tag: 'route bundles',
    sub: isp ? `your network looks like AS${isp}${ispName ? ' ' + ispName : ''}: its routers are the way out of the house` : 'routers of one network in one city',
    sections: [
      bundles.length ? { table: { head: ['network', 'city', 'routers', 'hop', 'rtt', 'paths'], rows: bundles.slice(0, 150).map((b) => {
        const d = dotFor(b);
        return { cls: 'go', attrs: d ? ` data-bundle="${esc(d.key)}" title="click to fly there and open the routers"` : '',
          cells: [netLink(b.asn, b.as_name) + (b.isp ? '<div class="ip">your ISP</div>' : ''), esc(b.city ? `${b.city}${b.cc ? ', ' + b.cc : ''}` : 'unplaced'),
            b.routers.size, esc(rng(b.ttlMin, b.ttlMax)), esc(rng(b.rttMin, b.rttMax, (x) => x.toFixed(1) + ' ms')), b.dests.size] };
      }) } } : { note: 'No bundles yet: it needs saved traceroutes (background traces).' },
      bundles.length > 150 ? { note: `Showing the first 150 of ${bundles.length}.` } : null,
      { note: 'One row per network and city, over every saved traceroute. "paths" counts the destinations whose routes cross it. Placement is each router\'s own (name, exchange or GeoIP), so a hollow dot on the map is still a guess.' }] }, esc);
}
document.addEventListener('click', (e) => {
  const el = e.target.closest('tr[data-bundle]');
  if (!el || e.target.closest('.asn-link')) return;
  const d = S.hopDots.get(el.dataset.bundle);
  if (d) { flyTo(d.ll); showHop(d.key); }
});
document.addEventListener('change', (e) => {
  if (e.target.id !== 'trunk-all') return;
  S.trunkAll = e.target.checked; rebuildBackbone(); S.proj.length = 0; showTrunks();
});

