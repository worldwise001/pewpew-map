'use strict';
// canvas.js: canvas, resize, projections
// ------------------------------------------------------------------ canvas & projections
const cv = $('#map'), ctx = cv.getContext('2d');
let W = 0, H = 0, DPR = 1;
const flat = d3.geoNaturalEarth1();
const ortho = d3.geoOrthographic().clipAngle(90).precision(0.5);
let FINE_ASN = new Set();   // datacenter networks: traced address by address, never via a /24 neighbour (from /api/pops)
let world110 = null, world50 = null, flatPaths = null, lakesGeo = null;

// Map data can arrive before the scripts after this one have run, and resize() needs names they define. Until boot.js has drawn
// the page once (pageReady), arriving data is only stored: that first resize() picks it up.
let pageReady = false;
function mapChanged() { if (pageReady) resize(); }
function resize() {
  DPR = window.devicePixelRatio || 1;
  W = innerWidth; H = innerHeight;
  cv.width = W * DPR; cv.height = H * DPR;
  const top = EMBED ? 10 : 56;
  flat.fitExtent([[16, top], [W - 16, H - 40]], { type: 'Sphere' });
  const gp = d3.geoPath(flat);
  flatPaths = { sphere: new Path2D(gp({ type: 'Sphere' })), grat: new Path2D(gp(d3.geoGraticule10())) };
  const w = world50 || world110;
  if (w) {
    flatPaths.land = new Path2D(gp(topojson.feature(w, w.objects.countries)));
    flatPaths.borders = new Path2D(gp(topojson.mesh(w, w.objects.countries, (a, b) => a !== b)));
  }
  if (world10) {   // cached like the others: projected once per resize, never per frame
    flatPaths.land10 = new Path2D(gp({ type: 'FeatureCollection', features: feats10.map((x) => x.f) }));
    flatPaths.borders10 = new Path2D(gp(topojson.mesh(world10, world10.objects.countries, (a, b) => a !== b)));
  }
  if (lakesGeo) flatPaths.lakes = new Path2D(gp(lakesGeo));
  if (cablesGeo) flatPaths.cables = new Path2D(gp(cablesGeo));
  [homeNode.gx, homeNode.gy] = flat(S.home);
  for (const h of S.hosts.values()) placeGlobal(h);
  if (!internetNode.pinned) { internetNode.fx = internetNode.fy = null; }   // Other floats; its soft target is set with the graph
  [internetNode.tx, internetNode.ty] = homeAnchor();
  sim.force('x', d3.forceX(W / 2).strength((d) => (d.tree ? 0 : 0.03))).force('y', d3.forceY(() => (S.ispNodes.length ? lanY() : H / 2 + 40)).strength((d) => (d.tree ? 0 : 0.05)));   // the ISP tree has fixed spots; the LAN settles below it
  S.devDirty = true;
}
const globeR = () => Math.min(W, H - (EMBED ? 20 : 100)) * 0.43 * S.gz;
function setupOrtho() {
  ortho.rotate([S.rot[0], S.rot[1], 0]).scale(globeR()).translate([W / 2, H / 2 + (EMBED ? 0 : 18)]);
}
// Basemap, progressive: 110m at once, 50m as soon as it arrives, 10m (3.6 MB) only when you zoom in. Many cable landings are
// on islands the coarser maps lack. landGeo (110m) only answers "is this overland?" for cable routing; the globe draws globeLand.
let landGeo = null, bordersGeo = null, globeLand = null, globeBorders = null;
let world10 = null, world10Started = false, feats10 = null;
const ZOOM10 = 4;   // zoom at which the 10m map is fetched and used (flat k, or globe zoom)
// Map data comes from /vendor; with --cdn the server sets window.PEWPEW_CDN (pinned jsdelivr URLs plus SRI hashes) instead.
function vendored(path) {
  const c = window.PEWPEW_CDN && window.PEWPEW_CDN[path];
  return (c ? fetch(c.url, { integrity: c.integrity, mode: 'cors' }) : fetch('/vendor/' + path)).then((r) => r.json());
}
function useWorld(w) {
  landGeo = topojson.feature(w, w.objects.countries);
  bordersGeo = topojson.mesh(w, w.objects.countries, (a, b) => a !== b);
}
function useGlobeWorld(w) {
  globeLand = topojson.feature(w, w.objects.countries);
  globeBorders = topojson.mesh(w, w.objects.countries, (a, b) => a !== b);
}
// useLoaded (lib-format.js): only a failed download shows the "missing map data" page; an error in the code below is logged as itself.
useLoaded(vendored('world/countries-110m.json'), (w) => { world110 = w; useWorld(w); if (!globeLand) useGlobeWorld(w); mapChanged(); },
  () => { console.warn('world map failed to load'); window.vendorMissing?.(); }, 'world map (110m)');
useLoaded(vendored('world/countries-50m.json'), (w) => { world50 = w; useGlobeWorld(w); mapChanged(); }, undefined, 'world map (50m)');
// Lakes: the country polygons include their lakes as land (the Great Lakes are only a border line), so the
// Natural Earth lakes are drawn over the land in the sea colour. 110m at once, 50m when it arrives.
function useLakes(fc) {
  lakesGeo = { type: 'FeatureCollection', features: fc.features.map((f) => unflipFeature(f, d3.geoArea)) };   // GeoJSON winds the other way round
  mapChanged();
}
useLoaded(vendored('lakes/ne_110m_lakes.geojson'), (fc) => { if (!lakesGeo) useLakes(fc); }, undefined, 'lakes (110m)');
useLoaded(vendored('lakes/ne_50m_lakes.geojson'), useLakes, undefined, 'lakes (50m)');
// 10m: per-country bounding circles let the globe skip every country that is out of view.
function load10() {
  if (world10Started) return;
  world10Started = true;
  vendored('world/countries-10m.json').then((w) => {
    feats10 = topojson.feature(w, w.objects.countries).features.map((f0) => {
      const f = unflipFeature(f0, d3.geoArea);   // the 10m Maldives is wound inside out and would flood the map
      const c = d3.geoCentroid(f), [[x0, y0], [x1, y1]] = d3.geoBounds(f), xe = x1 < x0 ? x1 + 360 : x1;
      const pts = [[x0, y0], [x0, y1], [xe, y0], [xe, y1], [(x0 + xe) / 2, y0], [(x0 + xe) / 2, y1], [x0, (y0 + y1) / 2], [xe, (y0 + y1) / 2]];
      return { f, c, r: Math.max(...pts.map((p) => d3.geoDistance(c, p))) + 0.05 };
    });
    world10 = w; resize();
  }).catch(() => { setTimeout(() => { world10Started = false; }, 60e3); });   // try again, at most once a minute
}

// Projector for the current global scene: screen-space points (globe) or world-space (flat).
function pt(ll) { // -> [x, y] or null when hidden behind the globe
  if (!S.globe) { const p = flat(ll); return p; }
  if (d3.geoDistance(ll, [-S.rot[0], -S.rot[1]]) > Math.PI / 2) return null;
  return ortho(ll);
}
function arcPoint(a, b, t) { // a,b: [lon,lat]; returns [x,y,visible] — straight paths, no lifted arcs
  if (!S.globe) {
    const pa = flat(a), pb = flat(b);
    return [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t, true];
  }
  const ll = d3.geoInterpolate(a, b)(t);  // great circle along the surface (the shortest path on a sphere)
  const p = ortho(ll);
  const front = Math.cos(d3.geoDistance(ll, [-S.rot[0], -S.rot[1]])) > 0;
  return [p[0], p[1], front];
}

