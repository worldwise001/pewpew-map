'use strict';
// paths.js: traceroute-following paths
// ------------------------------------------------------------------ traceroute-following paths
// The saved traceroute that stands for a host: its own, or a /24 neighbour's of the same network.
function savedRoute(h) {
  if (!h) return null;
  let r = S.routes.get(h.ip);
  if (!r && !isV6(h.ip) && !FINE_ASN.has(h.asn?.asn)) {   // a /24 neighbour's trace, unless this is a datacenter network
    const n = S.routes24.get(h.ip.split('.').slice(0, 3).join('.'));
    if (n && (n.dasn == null || n.dasn === h.asn?.asn)) r = n;   // and only when it belongs to the same network
  }
  return r || null;
}
function routeFor(h) {
  if (!S.follow || !h) return null;
  const r = savedRoute(h);
  if (!r) return null;
  const pts = [S.home, ...(r.full || r.path).filter(isDrawable)];   // every placed hop, in order: packets follow the traced line
  const last = pts[pts.length - 1];
  if (isPlaced(h) && d3.geoDistance(last, h.ll) > 0.004) pts.push(h.ll);  // finish at the target's own dot, unless it has no place
  return pts.length > 2 ? pts : null;
}
function makePath(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.max(0.002, d3.geoDistance(pts[i - 1], pts[i])));
  return { pts, cum, total: cum[cum.length - 1] };
}
function pathPoint(P, t) {
  const d = t * P.total;
  let i = 1;
  while (i < P.cum.length - 1 && P.cum[i] < d) i++;
  const seg = P.cum[i] - P.cum[i - 1];
  const p = arcPoint(P.pts[i - 1], P.pts[i], seg ? (d - P.cum[i - 1]) / seg : 1);
  p.push(i - 1);
  return p;
}
// Home location, best first: shift-click (saved) > browser geolocation > server's guess
// (GeoIP of the public IP, else nearest CDN PoP) > timezone. Coordinates are rounded to
// ~10 km and only ever kept in this browser.
const HOME_RANK = { 'set by you': 4, 'your location': 3, server: 2, 'timezone guess': 1 };
function setHome(ll, src, persist) {
  const rank = (x) => HOME_RANK[x] || HOME_RANK.server;
  if (!persist && rank(src) < rank(S.homeSrc)) return;
  S.home = [Math.round(ll[0] * 10) / 10, Math.round(ll[1] * 10) / 10];
  S.homeSrc = src;
  S.homeSet = src === 'set by you' || src === 'your location';
  if (persist) save('home', S.home);
  if (S.homeSet && S.traces) { S.traces.clear(); loadRoutes(); }   // the round-trip-time bound depends on where home is
  for (const h of S.hosts.values()) { if (!isRemote(h)) h.ll = S.home; else placeGlobal(h); }
  [homeNode.gx, homeNode.gy] = flat(S.home); updateHint();
}
function locateHome(ask) {
  if (S.homeSrc === 'set by you' && !ask) return;
  if (!navigator.geolocation || !window.isSecureContext || EMBED) return;  // Grafana iframes / plain-http LAN: server guess
  navigator.geolocation.getCurrentPosition(
    (p) => setHome([p.coords.longitude, p.coords.latitude], 'your location', !!ask),
    () => { /* denied or unavailable: keep the server's guess */ },
    { maximumAge: 3600e3, timeout: 15000, enableHighAccuracy: false });
}
async function loadCities() {
  try { S.cities = (await (await fetch('/api/cities')).json()).cities || []; } catch (e) { /* labels are optional */ }
}
async function loadPops() {
  try {
    const r = await (await fetch('/api/pops')).json();
    S.pops = r.pops || {}; S.popAsn = r.asn || {}; FINE_ASN = new Set(r.fine_asns || []);
    if (r.me && !params.has('lat')) setHome([r.me.lon, r.me.lat], r.me.src, false);
    for (const h of S.hosts.values()) if (isRemote(h)) placeGlobal(h);
  } catch { /* server restarting */ }
}
let lastRoutesTxt = '';
async function loadRoutes() {
  try {
    const txt = await (await fetch('/api/routes?' + homeQuery(S.homeSet, S.home).slice(1))).text();
    if (txt === lastRoutesTxt && S.routes.size) {   // nothing new: keep the parsed routes, their dots and cached geometry (600 KB of JSON every 20 s was most of the garbage)
      for (const [ip, v] of S.routes) v.dasn = S.hosts.get(ip)?.asn?.asn;
      return;
    }
    lastRoutesTxt = txt;
    const r = JSON.parse(txt);
    S.routes.clear(); S.routes24.clear(); S.hopDots.clear(); S.routesGen = (S.routesGen || 0) + 1;
    for (const [ip, v] of Object.entries(r)) {
      S.routes.set(ip, v);
      // one clickable dot per traceroute location, shared by every route that passes it
      v.path.forEach((ll, i) => {
        const key = ll[0].toFixed(1) + ',' + ll[1].toFixed(1);
        let d = S.hopDots.get(key);
        if (!d) { d = { key, ll, routers: new Map(), dests: new Set() }; S.hopDots.set(key, d); }
        // the last hop of a trace is the destination answering, not a router: flagged, until another path crosses it
        for (const hop of (v.hops || [])[i] || []) if (hop.ip) { if (hop.ip !== ip) d.routers.set(hop.ip, hop); else if (!d.routers.has(ip)) d.routers.set(ip, { ...hop, dest: true }); }
        d.dests.add(ip);
      });
      v.dasn = S.hosts.get(ip)?.asn?.asn;
      if (!isV6(ip)) S.routes24.set(ip.split('.').slice(0, 3).join('.'), v);
    }
    for (const h of S.hosts.values()) if (isRemote(h)) placeGlobal(h);
    rebuildBackbone();
    rebuildIspNodes();
  } catch { /* server restarting */ }
}

