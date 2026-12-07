'use strict';
// home.js: home-view devices (LAN graph)
// ------------------------------------------------------------------ home-view devices
function rebuildDevices() {
  S.devDirty = false;
  const macOwner = new Map();
  // A MAC identifies one device, except the router's (it fronts routed traffic from other subnets) and any
  // MAC seen on several IPv4 addresses (repeaters, proxies): those never merge hosts.
  const macN = new Map();
  for (const h of S.hosts.values()) if (!isRemote(h) && !isV6(h.ip) && h.mac) macN.set(h.mac, (macN.get(h.mac) || 0) + 1);
  for (const h of S.hosts.values()) if (h.kind === 'gateway' && h.mac && !isV6(h.ip)) macOwner.set(h.mac, h.ip);
  for (const h of S.hosts.values())
    if (!isRemote(h) && h.kind !== 'self' && !isV6(h.ip) && h.mac && !macOwner.has(h.mac) && macN.get(h.mac) === 1) macOwner.set(h.mac, h.ip);
  const keyOf = (h) => {
    if (isRemote(h)) return 'internet';
    if (h.kind === 'self') return 'self';
    if (h.kind === 'multicast') return null;  // groups aren't places: packets fan out to members instead
    if (isV6(h.ip) && h.mac && h.kind !== 'owned') return macOwner.get(h.mac) || 'mac:' + h.mac;
    return h.ip;
  };
  const rank = { self: 5, gateway: 4, owned: 3, local: 2 };
  for (const d of S.devices.values()) { d.ips = []; d.kind = null; }
  const topo = S.topo;
  if (topo) for (const sw of topo.switches) {
    const k = 'sw:' + sw.id;
    let d = S.devices.get(k);
    if (!d) { d = { key: k, act: 0, x: W / 2 + (Math.random() - .5) * 120, y: H / 2 + (Math.random() - .5) * 120 }; S.devices.set(k, d); }
    Object.assign(d, { ips: [], kind: 'switch', label: sw.name, sub: [sw.model, sw.ip].filter(Boolean).join(' · '), sw: d, info: sw });
  }
  for (const h of S.hosts.values()) {
    const k = keyOf(h); h.dev = k;
    if (k === 'internet' || k === null) continue;
    let d = S.devices.get(k);
    if (!d) { d = { key: k, ips: [], act: 0, seen: performance.now(), x: W / 2 + (Math.random() - .5) * 200, y: H / 2 + (Math.random() - .5) * 200 }; S.devices.set(k, d); }
    d.ips.push(h.ip);
    if (!d.kind || (rank[h.kind] || 0) > (rank[d.kind] || 0)) d.kind = h.kind;
  }
  for (const [k, d] of S.devices) if (!d.ips.length && d.kind !== 'switch') S.devices.delete(k);
  S.swAdj = new Map();
  if (topo) for (const l of topo.links) {
    const a = 'sw:' + l.a, b = 'sw:' + l.b;
    if (!S.swAdj.has(a)) S.swAdj.set(a, new Set()); if (!S.swAdj.has(b)) S.swAdj.set(b, new Set());
    S.swAdj.get(a).add(b); S.swAdj.get(b).add(a);
  }
  for (const d of S.devices.values()) {
    if (d.kind === 'switch') continue;
    const hs = d.ips.map((ip) => S.hosts.get(ip));
    d.sw = null; d.port = '';
    if (topo) for (const h of hs) {
      const mac = h.mac || (topo.ip_mac || {})[h.ip];
      const at = mac && topo.attach[mac.toLowerCase()];
      if (at) { d.sw = S.devices.get('sw:' + at.switch) || null; d.port = at.port; break; }
    }
    Object.assign(d, deviceNaming(d, hs, label, isV6));
    if (!d.pinned) unpinNode(d);   // the gateway holds its anchor, every other node floats, unless dragged and left there
  }
  rebuildDevLinks();
  rebuildIspNodes();   // sets the nodes and every link of the simulation
  sim.alpha(Math.max(sim.alpha(), 0.3));
}
// The far end of the way out (where Other settles, and the direction the WAN node and the ISP hops lie in), and the WAN node's
// own spot: pinned a fixed distance beyond the router, so that pair holds the whole graph in place.
const homeAnchor = () => [W / 2, EMBED ? 60 : 100];
// The ISP side is a static tree growing UPWARD from WAN (ispTreeSpots): deeper hops higher, siblings spread sideways, clouds
// as the leaves at the top. Its nodes are not force-directed: each glides to the spot the layout gives it (gx, gy), so a new
// node slides things aside instead of jerking them. Only the LAN below the router is simulated.
const gatewayY = () => Math.max(300, H * 0.62), lanY = () => H * 0.76;
function glideTree() {   // a force: runs every tick, pinning each tree node a step closer to its spot
  const w = S.ispByKey.get('wan');
  if (!w || w.x == null) return;
  for (const d of S.ispNodes) {
    if (!d.tree || d.gx == null) continue;
    const tx = w.x + d.gx, ty = w.y + d.gy;   // a moved WAN carries the whole tree
    d.x += (tx - d.x) * 0.2; d.y += (ty - d.y) * 0.2;
    if (Math.abs(tx - d.x) < 0.2 && Math.abs(ty - d.y) < 0.2) { d.x = tx; d.y = ty; }
    d.fx = d.x; d.fy = d.y; d.vx = d.vy = 0;
  }
}
function wanPos(gw) { const [ax, ay] = homeAnchor(); return wanSpot({ x: gw.fx, y: gw.fy }, { x: ax, y: ay }); }
// Let go of a node: back to floating, or for the gateway and the WAN node back to their pinned spots.
function unpinNode(d) {
  d.pinned = false;
  if (d.kind === 'gateway') { d.fx = W / 2; d.fy = gatewayY(); }
  else if (d.kind === 'wan') { const gw = gatewayDev(); if (gw) [d.fx, d.fy] = wanPos(gw); }
  else d.fx = d.fy = null;
}
const gatewayDev = () => { for (const d of S.devices.values()) if (d.kind === 'gateway') return d; return null; };
function devOf(ip) {
  const h = S.hosts.get(ip);
  if (!h) return null;
  return isRemote(h) ? internetNode : S.devices.get(h.dev) || null;
}
const swOf = (d) => (d && d.kind === 'switch' ? d : d && d.sw) || null;
function swPath(a, b) { // BFS over switch-to-switch links
  if (a === b) return [a];
  const prev = new Map([[a.key, null]]), q = [a.key];
  while (q.length) {
    const k = q.shift();
    if (k === b.key) break;
    for (const n of S.swAdj.get(k) || []) if (!prev.has(n)) { prev.set(n, k); q.push(n); }
  }
  if (!prev.has(b.key)) return [a, b];
  const out = [];
  for (let k = b.key; k; k = prev.get(k)) out.unshift(S.devices.get(k));
  return out;
}
// What follows the gateway for traffic to remote host rh: its observed path through the ISP's nodes, ending at the network it
// entered (or at Other when its route never left the ISP's routers). Nothing past the gateway for a host with no saved path.
// With no ISP graph at all (or no host), straight to Other as before.
// When the gateway is dragged, the WAN node follows unless it has been placed by hand.
function followGateway(gw) { const w = S.ispByKey.get('wan'); if (w && !w.pinned && gw.fx != null) [w.fx, w.fy] = wanPos(gw); }
function ispTail(rh) {
  if (!rh || !S.ispNodes.length) return [internetNode];
  const ns = (S.ispPaths.get(rh.ip) || []).map((k) => S.ispByKey.get(k)).filter(Boolean);
  if (!ns.length) return [];
  return ns;
}
function homePath(da, db, gw, rh) { // node sequence a packet takes on the home graph; rh: the remote host, for the way out
  if (!da || !db || da === db) return null;
  if (da === internetNode) { const p = homePath(db, da, gw, rh); return p && p.reverse(); }
  let target = db, tail = [];
  if (db === internetNode) {
    if (da.kind === 'owned') return [da, internetNode];
    tail = ispTail(rh);
    if (!gw || da === gw) return tail.length ? [da, ...tail] : null;
    target = gw;
  }
  const sa = swOf(da), sb = swOf(target);
  const mid = sa && sb ? swPath(sa, sb) : sa ? [sa] : sb ? [sb] : [];
  const out = [];
  for (const n of [da, ...mid, target, ...tail]) if (n && out[out.length - 1] !== n) out.push(n);
  return out.length > 1 ? out : null;
}
// The way out of the house, past the gateway: the routers seen on the saved traces (ispRouterGraph), one node per router, joined
// as the hops were seen, then one Internet end per distinct exit. They are ordinary nodes of the force simulation (draggable, pushed apart
// like the rest), with a soft pull along the way from the gateway to the Internet node, deeper hops further along, and links
// that lengthen with depth. Long single-path runs are one "n routers" node until clicked.
const ISP_COLOR = { wan: '#94a3b8', router: '#5eead4', unannounced: '#3d8f88', run: '#64748b', more: '#64748b', exit: '#38bdf8' };
const ispRadius = (n) => (n.kind === 'run' || n.kind === 'more' ? 7 : n.layered ? 5 + Math.min(4, Math.sqrt(n.dests.size) * 0.5) : n.kind === 'wan' ? 11 : n.kind === 'exit' ? 9 : 5 + Math.min(7, Math.sqrt(n.dests.size) * 0.9));
// Before the ISP graph exists (no ISP known, no saved routes) a lone cloud stands for everything beyond the router.
const legacyNet = () => (S.ispNodes.length ? [] : [internetNode]);
function setSimNodes() { sim.nodes([...S.devices.values(), ...legacyNet(), ...S.ispNodes]); setSimLinks(); }
function setSimLinks() { sim.force('link').links([...S.devLinks.values(), ...S.ispLinks]); }
// The machine's public address, once, from the self host's detail (the server's CDN trace): it labels the WAN node and gives the
// ISP guess when nothing else has. Shown only in this browser.
async function ensureWan() {
  const self = S.devices.get('self');
  if (!self || S.wanAsking || S.wan || (S.wanAt && performance.now() - S.wanAt < 60000)) return;
  S.wanAt = performance.now(); S.wanAsking = true;
  try {
    const d = await (await fetch('/api/host?ip=' + encodeURIComponent(self.primary), { signal: AbortSignal.timeout(8000) })).json();
    if (d.wan_ip) { S.wan = d.wan_ip; loadIsp(d.wan_ip); rebuildIspNodes(); }
  } catch { /* try again in a minute */ }
  S.wanAsking = false;
}
// Zoom the Home view to take in the whole tree and the LAN beneath it, whenever the tree's shape changes, until the user
// zooms or pans by hand (then the view is theirs).
function fitHome(spots, gw, wan) {
  if (S.homeUserZoom || S.view !== 'home' || !spots.size) return;
  const { k, cx, cy } = fitScale(spots, wan, gw.fy + 240, W, H);
  d3.select(cv).transition().duration(500).call(zoom.transform, d3.zoomIdentity.translate(W / 2 - k * cx, H / 2 - k * cy).scale(k));
}
function rebuildIspNodes() {
  const gw = gatewayDev(), isp = ispChoice();
  let g = null;
  if (gw && gw.fx != null && isp && S.routes.size) g = ispRouterGraph(S.routes, S.hosts, isp.asn, (ip) => (S.hosts.get(ip)?.inb || 0) + (S.hosts.get(ip)?.outb || 0), S.ispOpen, 99, [isp.name], { layers: true, cap: 8, expand: layersOpen(S.ispLayers, isp.asn) });
  if (!g || !g.nodes.length) { S.ispNodes = []; S.ispLinks = []; S.ispPaths = new Map(); S.ispByKey = new Map(); S.ispSig = ''; setSimNodes(); return; }
  g = addWan(tagOrgs(g), S.wan || '');
  if (!SHOW_ISP_HOPS) g = hideHops(g);   // clouds of one organisation sit side by side (still one node per network)
  S.ispPaths = ispPaths(g);
  ensureWan();
  const byId = new Map([['gw', gw], ['internet', internetNode]]);
  const prev = new Map(S.ispNodes.map((n) => [n.key, n]));
  const [ax, ay] = homeAnchor(), span = g.maxDepth + 2;
  [internetNode.tx, internetNode.ty] = [ax, ay];
  if (internetNode.x == null) [internetNode.x, internetNode.y] = [ax, ay];   // depths 1..maxDepth are routers, then the exits
  const w0 = S.ispByKey.get('wan'), wanAt = w0 && w0.pinned ? [w0.fx, w0.fy] : wanPos(gw);   // a dragged WAN carries the tree with it
  // Text keeps its size when the view zooms out, so what the layout must leave room for grows as 1/zoom: lay out, see what zoom
  // that needs, and lay out again with the gaps and width that zoom implies (a few rounds settle it).
  const layout = (k) => ispLayers(g, { x: wanAt[0], y: wanAt[1] }, wanAt[0], { w: W / k, top: EMBED ? 130 : 160, margin: 40, minGap: slantGap() / k, right: 120 / k, rowMin: 44 / k, leafGap: 130 / k });
  let spots = layout(1);
  for (let i = 0; i < 3; i++) { const k = fitScale(spots, wanAt, gw.fy + 240, W, H).k; if (k > 0.99) break; spots = layout(k); }
  const near = new Map();   // a new node first appears next to a neighbour that is already placed
  for (const l of g.links) { const o = prev.get(l.a); if (o && !prev.has(l.b)) near.set(l.b, o); }
  S.ispNodes = g.nodes.map((n) => {
    const t = Math.min(1, (n.depth + (n.kind === 'wan' ? 0.5 : 0)) / span), old = prev.get(n.id), nb = near.get(n.id);
    const sp = n.kind === 'wan' ? null : spots.get(n.id), tn = sp;
    const o = { ...n, key: n.id, isp: true, depthT: n.depth, tree: !!tn, lv: n.layer || 0, gx: sp ? sp.x - wanAt[0] : null, gy: sp ? sp.y - wanAt[1] : null,   // the spot, relative to WAN
      tx: gw.fx + (ax - gw.fx) * t + 70, ty: gw.fy + (ay - gw.fy) * t,
      x: old ? old.x : tn && nb ? nb.x : tn ? wanAt[0] : nb ? nb.x + 12 : gw.fx + 30 + Math.random() * 20, y: old ? old.y : tn && nb ? nb.y : tn ? wanAt[1] : nb ? nb.y - 12 : gw.fy + (Math.random() - 0.5) * 20,
      vx: old ? old.vx : 0, vy: old ? old.vy : 0, act: 0 };
    if (old) { o.fx = old.fx; o.fy = old.fy; o.pinned = old.pinned; }   // keeps a drag pin
    if (n.kind === 'wan' && !o.pinned) { [o.fx, o.fy] = wanPos(gw); o.x = o.fx; o.y = o.fy; }   // pinned beyond the router
    o.color = ISP_COLOR[n.kind === 'router' && n.unannounced ? 'unannounced' : n.kind]; o.r = ispRadius(n);
    byId.set(n.id, o); return o;
  });
  S.ispByKey = new Map(S.ispNodes.map((n) => [n.key, n]));
  S.devLinks.delete([gw.key, internetNode.key].sort().join('|'));   // the lone cloud only stands in until the graph exists
  S.ispLinks = g.links.filter((l) => byId.has(l.a) && byId.has(l.b)).map((l) => ({ a: byId.get(l.a), b: byId.get(l.b), source: byId.get(l.a), target: byId.get(l.b), isp: true, dests: l.dests, act: 0 }));
  const sig = S.ispNodes.map((n) => n.key).join('|');
  setSimNodes();
  if (sig !== S.ispSig) { S.ispSig = sig; sim.alpha(Math.max(sim.alpha(), 0.3)); fitHome(spots, gw, wanAt); }
}
setInterval(() => { if (S.view === 'home' && !S.paused) rebuildIspNodes(); }, 15000);
const ispActOf = (dests) => { let a = 0; for (const ip of dests) a += S.hosts.get(ip)?.act || 0; return a; };
// Steps of the ISP stretch the user expanded (all collapsed by default), kept by network and step number and remembered across reloads.
try { S.ispLayers = layersFromJson(localStorage.getItem('pewpew.ispLayers') || '[]'); } catch { S.ispLayers = new Set(); }
$('#panel-body').addEventListener('click', (e) => {
  const a = e.target.closest('[data-layer]'); if (!a) return;
  e.preventDefault(); const L = +a.dataset.layer;
  const isp = ispChoice(); if (!isp) return;
  S.ispLayers = toggleLayer(S.ispLayers, isp.asn, L);
  try { localStorage.setItem('pewpew.ispLayers', layersToJson(S.ispLayers)); } catch { /* private mode: it just will not persist */ }
  rebuildIspNodes();
});
function clickIspNode(id) {
  const n = S.ispNodes.find((x) => x.key === id); if (!n) return;
  if (n.kind === 'wan') {   // the Home panel, whose ISP sections include where traffic leaves the ISP
    const me = S.devices.get('self');
    select(me ? { type: 'host', ip: me.primary, ips: me.ips, dev: 'self' } : null);
    setTimeout(() => [...document.querySelectorAll('#panel-body h3')].find((h) => /Where traffic leaves/.test(h.textContent))?.scrollIntoView({ block: 'start' }), 500);
    return;
  }
  if (n.kind === 'run') { S.ispOpen.add(n.ids[0]); rebuildIspNodes(); return; }
  const rateNote = () => { const r = sumRates(n.dests, S.hosts), t = rateText(r.pps, r.bps); return `<div class="note">now: ${t ? esc(t) : 'idle'} · all ${n.dests.size} destination${n.dests.size === 1 ? '' : 's'} behind it</div>`; };
  const via = n.kind === 'exit' ? () => {   // the ISP routing behind this cloud's destinations (Other's included): where each last passed the trunk
    if (!SHOW_ISP_HOPS) return rateNote();   // the hops are not drawn, so nothing to say about them
    const rows = viaIsp([...n.dests], S.ispNodes);
    return rateNote() + '<h3>Through your ISP</h3>' + rows.map((r) => `<div class="note">${r.id ? `last through <b>${esc(r.label)}</b>${r.sub ? ' · ' + esc(r.sub) : ''} <span class="tag">step ${r.steps}</span>` : 'no ISP router seen'}`
      + ` → ${esc(n.label)} · ${r.dests.length} destination${r.dests.length === 1 ? '' : 's'}</div>`).join('');
  } : null;
  const toggle = n.layer && (n.n > 1 || n.layered || n.kind === 'more') ? () => `<div class="note"><a href="#" data-layer="${n.layer}">${n.layered || n.kind === 'more' ? 'collapse' : 'expand'} step ${n.layer} ${n.layered || n.kind === 'more' ? 'into one node' : 'into its routers'}</a></div>` : () => '';
  const routers = n.ips && n.ips.length > 1 ? () => {   // a grouped step: every router in it, in TTL order, with what passes through it
    const rows = groupRouters(n.ips, S.routes);
    return rateNote() + toggle() + `<h3>${rows.length} router${rows.length === 1 ? '' : 's'} in this step</h3>` + rows.map((r) => `<div class="note"><b>${esc(r.name || r.ip)}</b>${r.name ? ` · ${esc(r.ip)}` : ''} <span class="tag">TTL ${r.ttl ?? '?'}</span> `
      + `${r.city ? esc(r.city) + ' · ' : ''}${r.dests.length} destination${r.dests.length === 1 ? '' : 's'}</div>`).join('');
  } : null;
  openRoutes('home:' + id, [...n.dests], n.kind === 'exit' ? `${n.label}${n.ttls.length ? ' · TTL ' + n.ttls[0] + (n.ttls.length > 1 ? '–' + n.ttls[n.ttls.length - 1] : '') : ''}` : `through ${n.label}${n.ip ? ' · ' + n.ip : ''}${n.sub ? ' · ' + n.sub : ''}`, routers || (n.layered ? () => rateNote() + toggle() : via));
}
function devLink(a, b, pair) {
  if (!a || !b || a === b) return null;
  const k = a.key < b.key ? a.key + '|' + b.key : b.key + '|' + a.key;
  let l = S.devLinks.get(k);
  if (!l) { l = { key: k, source: a, target: b, act: 0, pair: null, e: null }; S.devLinks.set(k, l); }
  if (pair) l.pair = pair;
  return l;
}
function rebuildDevLinks() {
  S.devLinks.clear();
  for (const d of S.devices.values()) if (d.kind !== 'switch' && d.sw) devLink(d, d.sw, null).structural = true;
  for (const [a, ns] of S.swAdj) for (const b of ns) { const l = devLink(S.devices.get(a), S.devices.get(b), null); if (l) l.structural = true; }
  const gw = gatewayDev();
  for (const l of S.links.values()) devLinksFor(l, gw);
}
function devLinksFor(l, gw) {
  const ha = S.hosts.get(l.a), hb = S.hosts.get(l.b);
  let path = homePath(devOf(l.a), devOf(l.b), gw, ha && isRemote(ha) ? ha : hb && isRemote(hb) ? hb : null);
  if (!path) return [];
  const viaIsp = path.some((n) => n.isp);
  path = path.filter((n) => !n.isp && !(viaIsp && n === internetNode));   // the ISP's links glow on their own; only the home side makes device links
  if (path.length < 2) return [];
  const out = [];
  for (let i = 1; i < path.length; i++) out.push(devLink(path[i - 1], path[i], path.length === 2 ? [l.a, l.b] : null));
  return out;
}
// Link length and strength: a base per kind of link, scaled by how busy the link is (linkPull): busy links sit closer.
const linkDist = (l) => (l.isp ? (l.target === internetNode ? 150 : l.target.tree ? 60 : 50 + 10 * Math.min(6, Math.max(l.source.depthT || 0, l.target.depthT || 0)))
  : l.target === internetNode || l.source === internetNode ? 170 : l.structural ? 90 : 130) * linkPull(l.act).scale;
const linkStrength = (l) => (l.isp ? (l.target === internetNode ? 0.15 : l.target.tree || l.source.tree ? 0 : 0.3) : l.structural ? 0.35 : 0.12) * linkPull(l.act).strength;
// Every couple of seconds, see whether any link has crossed into another traffic bucket; only then reshape (gently).
setInterval(() => {
  if (S.view !== 'home' || S.paused) return;
  let moved = false;
  for (const l of [...S.devLinks.values(), ...S.ispLinks]) {
    const b = linkPull(l.act).bucket;
    if (b !== l.bucket) { if (l.bucket !== undefined) moved = true; l.bucket = b; }
  }
  if (!moved) return;
  const f = sim.force('link');
  f.distance(linkDist); f.strength(linkStrength);   // re-evaluates every link
  sim.alpha(Math.max(sim.alpha(), 0.08));
}, 2000);
// The LAN side stays below the WAN node: anything that drifts up level with the tree is pushed back down.
function keepClear() {
  const w = S.ispByKey.get('wan');
  if (!w || w.y == null) return;
  const floor = w.y + 60;
  for (const d of sim.nodes()) {
    if (d.tree || d.isp || d.fx != null || d.y == null) continue;
    if (d.y < floor) { d.y += (floor - d.y) * 0.5; d.vy = Math.max(0, d.vy); }   // a firm floor, so nothing drifts up into the tree
  }
}
const sim = d3.forceSimulation([])
  .force('link', d3.forceLink([]).id((d) => d.key).distance(linkDist).strength(linkStrength))
  .force('glide', glideTree)   // the tree's nodes are not simulated: each glides to its fixed spot
  .force('ispx', d3.forceX((d) => d.tx ?? 0).strength((d) => (d.tree || d.tx == null ? 0 : 0.05)))   // the lone cloud only drifts to its anchor
  .force('ispy', d3.forceY((d) => d.ty ?? 0).strength((d) => (d.tree || d.ty == null ? 0 : 0.12)))
  .force('clear', keepClear)
  .force('charge', d3.forceManyBody().strength((d) => (d.tree ? 0 : -700)).distanceMax(600))
  .force('collide', d3.forceCollide((d) => (d.tree ? 12 : d.tx != null ? 14 + (d.r || 8) : 48)))
  .alphaDecay(0.02).velocityDecay(0.35).stop();

