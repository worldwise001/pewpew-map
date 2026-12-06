/* pewpew — live network map. Canvas renderer: home LAN graph, 3D globe, flat world map. */
'use strict';
// Pure helpers (zs, deviceNaming, hopIxsOf, cablesNearOf, placeOrder, createPanelNav, hopIsGuess, traceSegStyle, geoVotesNote, homeQuery) live in lib.js,
// loaded first by index.html and exercised by tests/js.

// ------------------------------------------------------------------ colour modes
const MODES = {
  app: { label: 'application', key: (e) => e.cat, classes: {
    tls: ['#38bdf8', 'TLS / HTTPS'], quic: ['#a78bfa', 'QUIC'], http: ['#fbbf24', 'HTTP'], dns: ['#34d399', 'DNS / mDNS'],
    ssh: ['#f472b6', 'SSH'], icmp: ['#facc15', 'ICMP'], lan: ['#94a3b8', 'ARP / DHCP / SSDP'], tcp: ['#60a5fa', 'TCP other'],
    udp: ['#fb7185', 'UDP other'] } },
  transport: { label: 'transport', key: (e) => (['tcp', 'udp', 'icmp', 'l2'].includes(e.tr) ? e.tr : 'other'), classes: {
    tcp: ['#60a5fa', 'TCP'], udp: ['#f59e0b', 'UDP'], icmp: ['#facc15', 'ICMP'], l2: ['#94a3b8', 'ARP / L2'],
    other: ['#c084fc', 'other (GRE, ESP, IGMP…)'] } },
  enc: { label: 'encryption', key: (e) => e.enc, classes: {
    enc: ['#34d399', 'encrypted'], plain: ['#f97316', 'plaintext'], ctl: ['#94a3b8', 'control (ICMP/ARP)'],
    unk: ['#a78bfa', 'unknown'] } },
  health: { label: 'errors', key: (e) => ['ok', 'warn', 'err'][e.err] || 'ok', classes: {
    ok: ['#38bdf8', 'ok'], warn: ['#facc15', 'warning (retransmit, TTL exceeded)'],
    err: ['#ef4444', 'error (RST, unreachable, DNS fail)'] } },
  cast: { label: 'cast', key: (e) => e.cast || 'u', classes: {
    u: ['#38bdf8', 'unicast'], m: ['#c084fc', 'multicast (fan-out to group)'], b: ['#f59e0b', 'broadcast (fan-out to all)'] } },
  dir: { label: 'direction', key: (e) => e.dir, classes: {
    out: ['#38bdf8', 'outbound'], in: ['#34d399', 'inbound'], scan: ['#f43f5e', 'scan / probe'], lan: ['#94a3b8', 'LAN'],
    transit: ['#a78bfa', 'transit'] } },
};
const KIND_COLOR = { self: '#38bdf8', gateway: '#f59e0b', local: '#a3e635', owned: '#f472b6', multicast: '#64748b', switch: '#22d3ee',
                     internet: '#c084fc', remote: '#f43f5e' };
const ENC_KEYS = [['enc', '#34d399', 'encrypted'], ['plain', '#f97316', 'plaintext'], ['ctl', '#94a3b8', 'control'], ['unk', '#a78bfa', 'unknown']];
const DIR_KEYS = [['out', '#38bdf8', 'out'], ['in', '#34d399', 'in'], ['scan', '#f43f5e', 'scan'], ['lan', '#94a3b8', 'LAN'], ['transit', '#a78bfa', 'transit']];
const PORTS = { 20: 'ftp-data', 21: 'ftp', 22: 'ssh', 23: 'telnet', 25: 'smtp', 53: 'dns', 67: 'dhcp', 68: 'dhcp',
  80: 'http', 110: 'pop3', 123: 'ntp', 137: 'netbios', 138: 'netbios', 143: 'imap', 161: 'snmp', 443: 'https',
  445: 'smb', 465: 'smtps', 514: 'syslog', 546: 'dhcpv6', 547: 'dhcpv6', 554: 'rtsp', 587: 'submission',
  853: 'dns-over-tls', 993: 'imaps', 995: 'pop3s', 1883: 'mqtt', 1900: 'ssdp', 3306: 'mysql', 3389: 'rdp',
  3478: 'stun', 5223: 'apns', 5228: 'google-push', 5353: 'mdns', 5355: 'llmnr', 5432: 'postgres', 5900: 'vnc',
  6379: 'redis', 7000: 'airplay', 8006: 'proxmox', 8008: 'chromecast', 8009: 'chromecast', 8080: 'http-alt',
  8443: 'https-alt', 8883: 'mqtts', 9090: 'prometheus', 9100: 'node-exporter', 27017: 'mongodb', 32400: 'plex',
  41641: 'tailscale', 51820: 'wireguard' };
const TZ_HOME = {
  'America/Los_Angeles': [-122.4, 37.77], 'America/Denver': [-104.99, 39.74], 'America/Phoenix': [-112.07, 33.45],
  'America/Chicago': [-87.63, 41.88], 'America/New_York': [-74.0, 40.71], 'America/Toronto': [-79.38, 43.65],
  'America/Vancouver': [-123.12, 49.28], 'America/Anchorage': [-149.9, 61.2], 'Pacific/Honolulu': [-157.86, 21.3],
  'America/Mexico_City': [-99.13, 19.43], 'America/Sao_Paulo': [-46.63, -23.55], 'Europe/London': [-0.13, 51.5],
  'Europe/Paris': [2.35, 48.86], 'Europe/Berlin': [13.4, 52.52], 'Europe/Amsterdam': [4.9, 52.37],
  'Europe/Madrid': [-3.7, 40.42], 'Europe/Rome': [12.5, 41.9], 'Europe/Stockholm': [18.07, 59.33],
  'Asia/Tokyo': [139.69, 35.68], 'Asia/Seoul': [126.98, 37.57], 'Asia/Shanghai': [121.47, 31.23],
  'Asia/Singapore': [103.82, 1.35], 'Asia/Kolkata': [77.21, 28.61], 'Australia/Sydney': [151.21, -33.87],
  'Pacific/Auckland': [174.76, -36.85] };
const UNLOCATED = [-128, -52];
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtB = (n) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return (i ? n.toFixed(1) : n) + ' ' + u[i]; };
const fmtBits = (bps) => { const u = ['b', 'Kb', 'Mb', 'Gb']; let i = 0; while (bps >= 1000 && i < 3) { bps /= 1000; i++; } return (i ? bps.toFixed(1) : Math.round(bps)) + ' ' + u[i]; };
const ago = (t) => { const s = Math.max(0, Date.now() / 1000 - t); return s < 60 ? Math.round(s) + 's ago' : s < 3600 ? Math.round(s / 60) + 'm ago' : s < 86400 ? (s / 3600).toFixed(1) + 'h ago' : (s / 86400).toFixed(1) + 'd ago'; };
const isV6 = (ip) => ip.includes(':');
const alpha = (hex, a) => hex + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0');
const hashHue = (n) => `hsl(${(n * 137.508) % 360} 75% 62%)`;
const api = (url) => fetch(url, { headers: { 'X-Pewpew': '1' } }).then((r) => r.json());

// ------------------------------------------------------------------ state
const params = new URLSearchParams(location.search);
const EMBED = params.has('embed');
const store = (k, d) => { if (EMBED) return d; try { return JSON.parse(localStorage.getItem('pewpew.' + k)) ?? d; } catch { return d; } };
const save = (k, v) => { if (!EMBED) localStorage.setItem('pewpew.' + k, JSON.stringify(v)); };
const S = {
  view: params.get('view') === 'home' ? 'home' : params.get('view') ? 'global' : store('view', 'global'),
  globe: params.get('view') === 'flat' ? false : store('globe', true),
  mode: params.get('color') in MODES ? params.get('color') : store('mode', 'app'),
  inboundOnly: params.has('inbound') ? params.get('inbound') !== '0' : store('inbound', false),
  spin: params.has('spin') ? params.get('spin') !== '0' : EMBED,
  fade: params.has('fade') ? params.get('fade') !== '0' : store('fade', true),
  showInfra: params.has('infra') ? params.get('infra') !== '0' : store('infra', false),
  showBackbone: params.has('backbone') ? params.get('backbone') !== '0' : store('backbone', false),
  showTrunks: params.has('trunks') ? params.get('trunks') !== '0' : store('trunks', false),
  bbEdges: new Map(), bbList: [], bbMax: 1, trunks: [], trMax: 1, trunkAll: false,
  hidden: store('hidden2', {}),
  hosts: new Map(), links: new Map(), devices: new Map(), devLinks: new Map(),
  proj: [], flashes: [], sel: null, paused: false, info: {}, caps: {},
  zt: { home: d3.zoomIdentity, flat: d3.zoomIdentity, globe: d3.zoomIdentity },
  rot: [0, -20], gz: 1, lastInteract: 0,
  home: store('home', null) || TZ_HOME[Intl.DateTimeFormat().resolvedOptions().timeZone] || [0, 20],
  homeSet: !!store('home', null), homeSrc: store('home', null) ? 'set by you' : 'timezone guess', hi: null, ping: null, devDirty: true,
  ipinfo: new Map(), traces: new Map(), asn: new Map(), shodan: new Map(), asnOpen: null,
  plQueue: new Map(), plTimer: null,
  ispAuto: null, ispAsking: null, ispOpen: new Set(), ispNodes: [], ispLinks: [], ispSig: '', hotRoutes: new Set(), litRoutes: new Set(), treeOpen: new Set(), stretch: null, routes: new Map(), routes24: new Map(), portsOf: new Map(), hopDots: new Map(), keep: store('keep', []), through: new Map(), pops: {}, popAsn: {}, cities: [], topo: null, swAdj: new Map(), groups: new Map(), follow: params.has('routes') ? params.get('routes') !== '0' : store('follow', true),
};
if (params.has('lat') && params.has('lon')) { S.home = [+params.get('lon'), +params.get('lat')]; S.homeSet = true; S.homeSrc = 'set by you'; }
S.rot = [-S.home[0], -Math.max(-60, Math.min(60, S.home[1] - 15))];
const internetNode = { key: 'internet', kind: 'internet', label: 'Internet', ips: [], act: 0 };
const homeNode = { ll: S.home, gx: 0, gy: 0 };
if (EMBED) document.body.classList.add('embed');
if (params.get('bg') === 'transparent') document.body.classList.add('transparent');

const sceneKey = () => (S.view === 'home' ? 'home' : S.globe ? 'globe' : 'flat');
const isRemote = (h) => h && h.kind === 'remote';

// ------------------------------------------------------------------ canvas & projections
const cv = $('#map'), ctx = cv.getContext('2d');
let W = 0, H = 0, DPR = 1;
const flat = d3.geoNaturalEarth1();
const ortho = d3.geoOrthographic().clipAngle(90).precision(0.5);
let FINE_ASN = new Set();   // datacenter networks: traced address by address, never via a /24 neighbour (from /api/pops)
let world110 = null, world50 = null, flatPaths = null, lakesGeo = null;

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
  internetNode.fx = W / 2; internetNode.fy = EMBED ? 60 : 100;
  sim.force('x', d3.forceX(W / 2).strength(0.03)).force('y', d3.forceY(H / 2 + 40).strength(0.05));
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
function useWorld(w) {
  landGeo = topojson.feature(w, w.objects.countries);
  bordersGeo = topojson.mesh(w, w.objects.countries, (a, b) => a !== b);
}
function useGlobeWorld(w) {
  globeLand = topojson.feature(w, w.objects.countries);
  globeBorders = topojson.mesh(w, w.objects.countries, (a, b) => a !== b);
}
fetch('https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json').then((r) => r.json())
  .then((w) => { world110 = w; useWorld(w); if (!globeLand) useGlobeWorld(w); resize(); }).catch(() => console.warn('world map failed to load'));
fetch('https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json').then((r) => r.json())
  .then((w) => { world50 = w; useGlobeWorld(w); resize(); }).catch(() => {});
// Lakes: the country polygons include their lakes as land (the Great Lakes are only a border line), so the
// Natural Earth lakes are drawn over the land in the sea colour. 110m at once, 50m when it arrives.
const LAKES = 'https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@v5.1.2/geojson/ne_';
function useLakes(fc) {
  lakesGeo = { type: 'FeatureCollection', features: fc.features.map((f) => unflipFeature(f, d3.geoArea)) };   // GeoJSON winds the other way round
  resize();
}
fetch(LAKES + '110m_lakes.geojson').then((r) => r.json()).then((fc) => { if (!lakesGeo) useLakes(fc); }).catch(() => {});
fetch(LAKES + '50m_lakes.geojson').then((r) => r.json()).then(useLakes).catch(() => {});
// 10m: per-country bounding circles let the globe skip every country that is out of view.
function load10() {
  if (world10Started) return;
  world10Started = true;
  fetch('https://cdn.jsdelivr.net/npm/world-atlas@2/countries-10m.json').then((r) => r.json()).then((w) => {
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

// ------------------------------------------------------------------ hosts
function label(h) {
  if (!h) return '?';
  if (h.label) return h.label;
  if (!isRemote(h) && h.hostname) return h.hostname + (h.kind === 'self' ? ' (this machine)' : '');
  if (h.kind === 'self') return 'This machine';
  if (h.names && h.names.length) return h.names[h.names.length - 1];
  if (h.vendor) return h.vendor + ' device';
  return h.ip;
}
// Where a remote host sits is decided by the server (pewpath.place, via /api/placement): this page sends what
// only it knows (the ping time, its route's last placed hop, home) and draws what comes back. Until the verdict
// arrives the host is held back (unplaced), so nothing flashes on a country centroid.
function placeGlobal(h) {
  if (!isRemote(h)) { h.ll = S.home; return; }
  const g = h.geo || {}, rt = S.routes.get(h.ip), last = rt && rt.path[rt.path.length - 1];
  // a ping, else the round trip our traceroute measured to the host itself
  const traced = rt && (rt.hops || []).flat().filter((x) => x && x.ip === h.ip && x.rtt != null).map((x) => x.rtt);
  const rtt = h.pingMs != null ? Math.round(h.pingMs) : traced && traced.length ? Math.round(Math.min(...traced)) : null;
  const sig = JSON.stringify([g.lat, g.lon, g.radius, g.loc_src, g.anycast, g.cdn, g.edge, h.asn && h.asn.asn, rtt, last,
    S.homeSet ? S.home : null]);
  if (h.plSig !== sig) { h.plSig = sig; queuePlacement(h, rtt, last); }
  applyPlacement(h);
}
function queuePlacement(h, rtt, last) {
  S.plQueue.set(h.ip, [h.ip, rtt, last || null, h.plSig]);
  if (!S.plTimer) S.plTimer = setTimeout(flushPlacements, 60);
}
async function flushPlacements() {
  S.plTimer = null;
  const batch = [...S.plQueue.values()].slice(0, 60);
  for (const e of batch) S.plQueue.delete(e[0]);
  if (S.plQueue.size) S.plTimer = setTimeout(flushPlacements, 60);
  if (!batch.length) return;
  try {
    const q = encodeURIComponent(JSON.stringify(batch.map((e) => e.slice(0, 3))));
    const r = await (await fetch('/api/placement?q=' + q + homeQuery(S.homeSet, S.home))).json();
    for (const [ip, sig] of batch.map((e) => [e[0], e[3]])) {
      const h = S.hosts.get(ip);
      if (h && r[ip] && h.plSig === sig) { h.pl = r[ip].value; h.plHow = r[ip].how || []; applyPlacement(h); }
    }
  } catch { for (const e of batch) { const h = S.hosts.get(e[0]); if (h && h.plSig === e[3]) h.plSig = null; } }   // retried on the next update
}
// pure drawing from the verdict: where the dot goes (anycast/edge hosts sit beside home), and its stacking key
function applyPlacement(h) {
  const v = h.pl, g = h.geo || {};
  h.anycast = !!(v && v.anycast); h.edge = !!(v && v.edge);
  h.pop = v ? v.pop : null; h.pingBad = !!(v && v.ping_bad);
  h.locBy = v ? ({ name: 'hostname', unplaced: 'geoip' }[v.via] || v.via) : 'geoip';   // pewpath.place's names for the two
  h.unplaced = v ? v.unplaced : true;
  h.unknown = h.unplaced || ((h.anycast || h.edge) && !h.pop);   // an edge or anycast box has no place of its own: unknown, like an unplaced host
  h.coarse = v ? v.coarse : true;  // hollow dot = a guess
  const base = h.pop ? [h.pop.lon, h.pop.lat]
    : h.anycast || h.edge ? [S.home[0] + 2.5, S.home[1] + 1.5]
    : v && v.at ? v.at
    : g.lat != null ? [g.lon, g.lat] : UNLOCATED;
  h.bkey = base[0].toFixed(1) + ',' + base[1].toFixed(1);   // hosts with the same key stack on one dot; clicking it lists them in the panel
  h.ll = base;
  [h.gx, h.gy] = flat(h.ll);
}
// a host the map can show right now: one with an unknown place is never drawn (the "unknown" button lists them)
const shown = (h) => !h.unknown;
function upsertHost(m) {
  let h = S.hosts.get(m.ip);
  if (!h) { h = { act: 0, seen: 0, inb: 0 }; S.hosts.set(m.ip, h); }
  const changed = h.kind !== m.kind || h.mac !== m.mac || h.names?.length !== m.names?.length || h.label !== m.label || h.hostname !== m.hostname;
  Object.assign(h, m);
  placeGlobal(h);
  if (!isRemote(h) && changed) S.devDirty = true;
  return h;
}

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
    if (d.kind === 'gateway') { d.fx = W / 2; d.fy = Math.max(230, H * 0.36); } else { d.fx = d.fy = null; }
  }
  rebuildDevLinks();
  rebuildIspNodes();   // sets the nodes and every link of the simulation
  sim.alpha(Math.max(sim.alpha(), 0.3));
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
function homePath(da, db, gw) { // node sequence a packet takes on the home graph
  if (!da || !db || da === db) return null;
  if (da === internetNode) { const p = homePath(db, da, gw); return p && p.reverse(); }
  let target = db, tail = [];
  if (db === internetNode) {
    if (!gw || da === gw || da.kind === 'owned') return [da, internetNode];
    target = gw; tail = [internetNode];
  }
  const sa = swOf(da), sb = swOf(target);
  const mid = sa && sb ? swPath(sa, sb) : sa ? [sa] : sb ? [sb] : [];
  const out = [];
  for (const n of [da, ...mid, target, ...tail]) if (n && out[out.length - 1] !== n) out.push(n);
  return out;
}
// The way out of the house, past the gateway: the routers seen on the saved traces (ispRouterGraph), one node per router, joined
// as the hops were seen, then the handoff groups. They are ordinary nodes of the force simulation (draggable, pushed apart
// like the rest), with a soft pull along the way from the gateway to the Internet node, deeper hops further along, and links
// that lengthen with depth. Long single-path runs are one "n routers" node until clicked.
const ISP_COLOR = { router: '#5eead4', run: '#64748b', 'exchange': '#c084fc', 'transit': '#60a5fa', 'peer': '#f472b6', 'cloud / CDN': '#fbbf24', 'other': '#94a3b8' };
const ispRadius = (n) => (n.kind === 'run' ? 7 : 5 + Math.min(7, Math.sqrt(n.dests.size) * 0.9));
function setSimNodes() { sim.nodes([...S.devices.values(), internetNode, ...S.ispNodes]); setSimLinks(); }
function setSimLinks() { sim.force('link').links([...S.devLinks.values(), ...S.ispLinks]); }
function rebuildIspNodes() {
  const gw = gatewayDev(), isp = ispChoice();
  let g = null;
  if (gw && gw.fx != null && isp && S.routes.size) g = ispRouterGraph(S.routes, S.hosts, isp.asn, (ip) => (S.hosts.get(ip)?.inb || 0) + (S.hosts.get(ip)?.outb || 0), S.ispOpen);
  if (!g || !g.nodes.length) { S.ispNodes = []; S.ispLinks = []; S.ispSig = ''; setSimNodes(); return; }
  const byId = new Map([['gw', gw], ['internet', internetNode]]);
  const prev = new Map(S.ispNodes.map((n) => [n.key, n]));
  const span = g.maxDepth + 2;   // depths 1..maxDepth are routers, then the handoffs, then the Internet
  const near = new Map();   // a new node first appears next to a neighbour that is already placed
  for (const l of g.links) { const o = prev.get(l.a); if (o && !prev.has(l.b)) near.set(l.b, o); }
  S.ispNodes = g.nodes.map((n) => {
    const t = Math.min(1, n.depth / span), old = prev.get(n.id), nb = near.get(n.id);
    const o = { ...n, key: n.id, depthT: n.depth,
      tx: gw.fx + (internetNode.fx - gw.fx) * t + 70, ty: gw.fy + (internetNode.fy - gw.fy) * t,
      x: old ? old.x : nb ? nb.x + 12 : gw.fx + 30 + Math.random() * 20, y: old ? old.y : nb ? nb.y - 12 : gw.fy + (Math.random() - 0.5) * 20,
      vx: old ? old.vx : 0, vy: old ? old.vy : 0, act: 0 };
    if (old) { o.fx = old.fx; o.fy = old.fy; }   // keeps a drag pin
    o.color = ISP_COLOR[n.kind === 'handoff' ? n.handoff : n.kind]; o.r = ispRadius(n);
    byId.set(n.id, o); return o;
  });
  S.ispLinks = g.links.filter((l) => byId.has(l.a) && byId.has(l.b)).map((l) => ({ a: byId.get(l.a), b: byId.get(l.b), source: byId.get(l.a), target: byId.get(l.b), isp: true, dests: l.dests, act: 0 }));
  const sig = S.ispNodes.map((n) => n.key).join('|');
  setSimNodes();
  if (sig !== S.ispSig) { S.ispSig = sig; sim.alpha(Math.max(sim.alpha(), 0.3)); }
}
setInterval(() => { if (S.view === 'home' && !S.paused) rebuildIspNodes(); }, 15000);
const ispActOf = (dests) => { let a = 0; for (const ip of dests) a += S.hosts.get(ip)?.act || 0; return a; };
function clickIspNode(id) {
  const n = S.ispNodes.find((x) => x.key === id); if (!n) return;
  if (n.kind === 'run') { S.ispOpen.add(n.ids[0]); rebuildIspNodes(); return; }
  openRoutes('home:' + id, [...n.dests], n.kind === 'handoff' ? `handed off to ${n.handoff}` : `through your ISP's router ${n.label}${n.sub ? ' · ' + n.sub : ''}`);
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
  const path = homePath(devOf(l.a), devOf(l.b), gw);
  if (!path) return [];
  const out = [];
  for (let i = 1; i < path.length; i++) out.push(devLink(path[i - 1], path[i], path.length === 2 ? [l.a, l.b] : null));
  return out;
}
const sim = d3.forceSimulation([])
  .force('link', d3.forceLink([]).id((d) => d.key).distance((l) => (l.isp ? 50 + 10 * Math.min(6, Math.max(l.source.depthT || 0, l.target.depthT || 0)) : l.target === internetNode || l.source === internetNode ? 170 : l.structural ? 90 : 130)).strength((l) => (l.isp ? 0.3 : l.structural ? 0.35 : 0.12)))
  .force('ispx', d3.forceX((d) => d.tx ?? 0).strength((d) => (d.tx == null ? 0 : 0.05)))   // a gentle pull of the ISP nodes outward from the gateway, in columns
  .force('ispy', d3.forceY((d) => d.ty ?? 0).strength((d) => (d.ty == null ? 0 : 0.12)))
  .force('charge', d3.forceManyBody().strength(-700).distanceMax(600))
  .force('collide', d3.forceCollide((d) => (d.tx != null ? 14 + (d.r || 8) : 48)))
  .alphaDecay(0.02).velocityDecay(0.35).stop();

// ------------------------------------------------------------------ events
function linkFor(s, d) {
  const k = s < d ? s + '|' + d : d + '|' + s;
  let l = S.links.get(k);
  if (!l) { l = { k, a: s < d ? s : d, b: s < d ? d : s, act: 0, last: 0, e: null, errAct: 0, inb: false }; S.links.set(k, l); l.isNew = true; }
  return l;
}
const colorOf = (e) => (MODES[S.mode].classes[MODES[S.mode].key(e)] || ['#94a3b8'])[0];
const hiddenNow = (e) => !!(S.hidden[S.mode] || []).includes(MODES[S.mode].key(e));

let lastStats = null, statT = performance.now(), inCount = 0;
function onBatch(msg) {
  for (const m of msg.meta) upsertHost(m);
  for (const [a, b, n] of msg.fn || []) linkFor(a, b).name = n;  // what the connection was for (SNI / DNS)
  const now = performance.now();
  if (S.devDirty) rebuildDevices();
  const gw = gatewayDev();
  for (const [s, d, cat, n, bytes, tr, enc, err, dir, cast] of msg.ev) {
    const e = { s, d, cat, n, bytes, tr, enc, err, dir, cast: cast || 'u' };
    const hs = S.hosts.get(s), hd = S.hosts.get(d);
    if (!hs || !hd) continue;
    const inbound = dir === 'in' || dir === 'scan';
    if (inbound) { inCount += n; (isRemote(hs) ? hs : hd).inb += n; }
    else if (dir === 'out') { const r = isRemote(hs) ? hs : isRemote(hd) ? hd : null; if (r) r.outb = (r.outb || 0) + n; }
    const bump = Math.min(3, 0.4 + Math.log10(1 + bytes) * 0.35);
    hs.act += bump; hd.act += bump; hs.seen = hd.seen = now;
    hs.win = (hs.win || 0) + n; hd.win = (hd.win || 0) + n;   // packets in the last minute or so (decays: see WIN_TAU)
    const l = linkFor(s, d);
    l.act += bump; l.last = now; l.e = e; if (err) l.errAct = Math.max(l.errAct, err); if (inbound) l.inb = true;
    const dl = devLinksFor(l, gw);
    if (l.isNew) { l.isNew = false; setSimLinks(); sim.alpha(Math.max(sim.alpha(), .1)); }
    for (const x of dl) if (x) { x.act += bump; x.e = e; }
    const ds = devOf(s), dd = devOf(d);
    if (ds) { ds.act += bump; ds.seen = now; } if (dd) { dd.act += bump; dd.seen = now; }
    if (e.cast !== 'u' && ds) { if (!S.groups.has(d)) S.groups.set(d, new Set()); S.groups.get(d).add(ds.key); }
    if (S.paused || hiddenNow(e) || (S.inboundOnly && !inbound)) continue;
    if (e.cast !== 'u') { if (S.view === 'home' && ds) fanOut(e, ds, gw, now); continue; }
    spawn(e, hs, hd, ds, dd, gw, now);
  }
  if (lastStats && now - statT > 900) {
    const dt = (now - statT) / 1000;
    $('#st-pps').textContent = Math.round((msg.stats.pkts - lastStats.pkts) / dt).toLocaleString();
    $('#st-bps').textContent = fmtBits((msg.stats.bytes - lastStats.bytes) * 8 / dt);
    $('#st-in').textContent = Math.round(inCount / dt).toLocaleString();
    $('#st-hosts').textContent = msg.stats.hosts.toLocaleString();
    lastStats = msg.stats; statT = now; inCount = 0;
  } else if (!lastStats) { lastStats = msg.stats; statT = now; }
}

const MAX_PROJ = 2500;
function spawn(e, hs, hd, ds, dd, gw, now) {
  if (S.proj.length > MAX_PROJ) return;
  const count = S.proj.length > MAX_PROJ * 0.6 ? 1 : Math.min(e.n, 4);
  const size = Math.min(3.2, 1.1 + Math.log10(1 + e.bytes / e.n) * 0.55);
  const color = colorOf(e);
  for (let i = 0; i < count; i++) {
    const t0 = now + Math.random() * 110;
    if (S.view === 'global') {
      const rs = isRemote(hs), rd = isRemote(hd);
      if (rs === rd || !shown(rs ? hs : hd)) return;
      const known = routeFor(rs ? hs : hd);   // null while untraced, and for a trace that placed nothing
      if (S.follow && !known) return;   // no packets travel until the route is known: they would cut straight across
      const a = rs ? hs.ll : S.home, b = rd ? hd.ll : S.home;
      const route = viaCables(known || [S.home, (rs ? hs : hd).ll]);
      if (route.length > 2) {  // bounce through the traceroute hops / along undersea cables (reversed for inbound)
        const P = makePath(rs ? route.slice().reverse() : route);
        S.proj.push({ v: 'g', path: P, a, b, t0, dur: Math.max(1200, Math.min(4200, 900 + P.total * 900 + P.pts.length * 90)), color, size, err: e.err, seg: 0 });
      } else {
        const dist = d3.geoDistance(a, b);
        S.proj.push({ v: 'g', a, b, t0, dur: Math.max(700, Math.min(2000, 600 + dist * 700)), color, size, err: e.err });
      }
    } else {
      const nodes = homePath(ds, dd, gw);
      if (!nodes) return;
      S.proj.push({ v: 'h', nodes, a: nodes[0], b: nodes[nodes.length - 1], t0, dur: 420 + 260 * (nodes.length - 1), color, size, err: e.err });
    }
  }
}
// Multicast / broadcast: one copy per receiver, travelling sender -> switches -> each receiver.
function fanOut(e, ds, gw, now) {
  if (S.proj.length > MAX_PROJ) return;
  let rx = [...S.devices.values()].filter((d) => d !== ds && d.kind !== 'switch');
  if (e.cast === 'm') {
    const members = S.groups.get(e.d);
    const known = members ? rx.filter((d) => members.has(d.key)) : [];
    if (known.length) rx = known;  // else: no IGMP knowledge -> flooded like broadcast
  }
  if (rx.length > 30) rx = rx.sort(() => Math.random() - 0.5).slice(0, 30);
  const color = colorOf(e), t0 = now + Math.random() * 80;
  S.flashes.push({ at: null, node: ds, t0: now, color, big: false, ring: true, p: { v: 'h' } });
  for (const r of rx) {
    const nodes = homePath(ds, r, gw);
    if (nodes) S.proj.push({ v: 'h', nodes, a: ds, b: r, t0, dur: 420 + 260 * (nodes.length - 1), color, size: 1.3, err: e.err, cast: e.cast });
  }
}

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
  const pts = [S.home, ...(r.full || r.path)];   // every placed hop, in order: packets follow the traced line
  const last = pts[pts.length - 1];
  if (!h.unknown && d3.geoDistance(last, h.ll) > 0.004) pts.push(h.ll);  // finish at the target's own dot, unless it has no place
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

// ------------------------------------------------------------------ geometry
function vertexTs(p) {  // t values where a multi-hop path turns
  if (p.path) { if (!p.path.vts) p.path.vts = p.path.cum.slice(1, -1).map((c) => c / p.path.total); return p.path.vts; }
  if (p.nodes) { const n = p.nodes.length - 1; return Array.from({ length: Math.max(0, n - 1) }, (_, i) => (i + 1) / n); }
  return [];
}
function projPos(p, t) {
  if (p.path) return pathPoint(p.path, t);
  if (p.v === 'g') return arcPoint(p.a, p.b, t);
  if (p.nodes) {
    const segs = p.nodes.length - 1, f = Math.min(segs - 1e-9, t * segs), i = Math.floor(f), u = p.nodes[i], v = p.nodes[i + 1], tt = f - i;
    return [u.x + (v.x - u.x) * tt, u.y + (v.y - u.y) * tt, true, i];
  }
  return [p.a.x + (p.b.x - p.a.x) * t, p.a.y + (p.b.y - p.a.y) * t, true];
}
function strokeArc(a, b, steps = 28) { // draws only the visible parts
  let pen = false;
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const p = arcPoint(a, b, i / steps);
    if (p[2]) { pen ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); pen = true; } else pen = false;
  }
  ctx.stroke();
}

// A tab left open for days must not keep every host it ever saw: forget remote hosts and links idle for
// an hour. The server forgets them after 30-40 minutes, so by then a host that comes back is announced
// again as new (forgetting sooner would drop its events: the server wouldn't resend its details).
const IDLE_FORGET_MS = 60 * 60e3;
setInterval(() => {
  const cutoff = performance.now() - IDLE_FORGET_MS;
  if (cutoff <= 0) return;
  for (const [k, l] of S.links) if (l.last < cutoff) S.links.delete(k);
  for (const [ip, h] of S.hosts) if (isRemote(h) && h.seen < cutoff && !selHas(ip)) S.hosts.delete(ip);
}, 60e3);

// ------------------------------------------------------------------ infrastructure overlay
// Submarine cables (TeleGeography), IXPs and big facilities (PeeringDB), from /api/infra.
// Ocean crossings are routed along the closest plausible cable instead of a straight line.
let cablesGeo = null, cableSegs = [];
const cableCache = new Map(), cableHot = new Map();
async function loadInfra() {
  try {
    const d = await (await fetch('/api/infra')).json();
    if (d.loading && !d.cables.length) { setTimeout(loadInfra, 20000); return; }
    S.infra = d;
    cableSegs = [];
    for (const c of d.cables) for (const line of c.lines) {
      let len = 0;
      for (let i = 1; i < line.length; i++) len += d3.geoDistance(line[i - 1], line[i]);
      cableSegs.push({ coords: line, a: line[0], b: line[line.length - 1], name: c.name, color: c.color, len });
    }
    cablesGeo = { type: 'MultiLineString', coordinates: cableSegs.map((x) => x.coords) };
    cableCache.clear();
    if (flatPaths) flatPaths.cables = new Path2D(d3.geoPath(flat)(cablesGeo));
    $('#infra').title = 'Undersea cables (routes are a best guess), internet exchanges and major facilities (n)\n' + (d.attribution || '');
    updateHint();
  } catch { setTimeout(loadInfra, 30000); }
}
function cableFor(a, b) {
  const D = d3.geoDistance(a, b);
  if (D < 0.18) return null;                                    // < ~1100 km: not an ocean crossing worth rerouting
  const key = a[0].toFixed(1) + ',' + a[1].toFixed(1) + '|' + b[0].toFixed(1) + ',' + b[1].toFixed(1);
  if (cableCache.has(key)) return cableCache.get(key);
  let best = null;
  const mid = d3.geoInterpolate(a, b)(0.5);
  if (!landGeo || !d3.geoContains(landGeo, mid)) {              // overland: terrestrial fibre, keep it straight
    let bs = Infinity;
    for (const s of cableSegs) {
      if (s.len < D * 0.3) continue;                             // too short to be the crossing
      if (s.len > d3.geoDistance(s.a, s.b) * 1.5) continue;      // a loop (the Gulf of Mexico cable's U): regional, not a crossing
      for (const rev of [false, true]) {
        const e1 = rev ? s.b : s.a, e2 = rev ? s.a : s.b;
        const d1 = d3.geoDistance(a, e1), d2 = d3.geoDistance(e2, b);
        if (d1 > 0.2 || d2 > 0.2) continue;                      // both landings within ~1300 km of the ends
        const score = d1 + d2 + Math.abs(s.len - D) * 0.3;
        if (score < bs) { bs = score; best = { s, rev }; }
      }
    }
    if (best && best.s.len + d3.geoDistance(a, best.rev ? best.s.b : best.s.a) > D * 1.8) best = null;  // a silly detour
  }
  cableCache.set(key, best);
  return best;
}
function viaCables(pts) {
  if (!S.showInfra || !cableSegs.length || !pts || pts.length < 2) return pts;
  const out = [pts[0]], now = performance.now();
  for (let i = 1; i < pts.length; i++) {
    const c = cableFor(pts[i - 1], pts[i]);
    if (c) {
      const cs = c.rev ? c.s.coords.slice().reverse() : c.s.coords;
      for (const p of cs) out.push(p);
      cableHot.set(c.s, now);
    }
    out.push(pts[i]);
  }
  return out;
}
// ---- exchanges and cables, from the infra data
let ixIndexAt = null, ixIndex = new Map();
function ixIdx(name) {   // exchange name -> index into S.infra.ixps
  if (!S.infra) return undefined;
  if (ixIndexAt !== S.infra) { ixIndexAt = S.infra; ixIndex = new Map(S.infra.ixps.map((x, i) => [x.name, i])); }
  return ixIndex.get(name);
}
const kmBetween = (a, b) => d3.geoDistance(a, b) * 6371;
const hopIxs = (h) => hopIxsOf(h, S.infra, ixIdx, kmBetween);
const cablesNear = (lon, lat, maxKm, n) => cablesNearOf(cableSegs, lon, lat, kmBetween, maxKm, n);
// Highlights: the exchanges a selected host's path crosses, and an opened exchange's nearby cables.
function drawInfraHighlight(k, gp) {
  if (!S.infra) return;
  const ixs = new Set(S.hi && S.hi.ix !== undefined ? [S.hi.ix] : []);
  const t = S.sel && S.sel.type === 'host' ? S.traces.get(S.sel.ip) : null;
  if (t && t.hops) for (const h of t.hops) for (const x of hopIxs(h)) if (x.i !== undefined) ixs.add(x.i);
  if (S.hi && S.hi.cables && S.hi.cables.size) {
    ctx.strokeStyle = '#38bdf8cc'; ctx.lineWidth = 1.8 / k; ctx.beginPath();
    for (const s of cableSegs) {
      if (!S.hi.cables.has(s.name)) continue;
      if (gp) gp({ type: 'LineString', coordinates: s.coords });
      else s.coords.forEach((c, i) => { const p = flat(c); i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); });
    }
    ctx.stroke();
  }
  if (S.hi && S.hi.landing !== undefined) {
    const l = S.infra.landings[S.hi.landing], p = l && pt([l.lon, l.lat]);
    if (p) { ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 1.6 / k; ctx.beginPath(); ctx.arc(p[0], p[1], 9 / zs(k), 0, 7); ctx.stroke(); }
  }
  ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 1.6 / k;
  for (const i of ixs) {
    const x = S.infra.ixps[i], p = x && pt([x.lon, x.lat]); if (!p) continue;
    ctx.beginPath(); ctx.arc(p[0], p[1], (8 + Math.sqrt(x.nets) * 0.25) / zs(k), 0, 7); ctx.stroke();
  }
}
// Spin or pan the map to a place and pulse a ring there (clicking a traceroute hop in the panel).
function flyTo(ll) {
  if (S.view === 'home') switchView('global');
  S.lastInteract = performance.now();
  S.ping = { ll, t0: performance.now() };
  if (S.globe) {
    const from = S.rot.slice(), to = [-ll[0], Math.max(-85, Math.min(85, -ll[1]))];
    const dl = ((to[0] - from[0] + 540) % 360) - 180, t0 = performance.now();   // the short way round
    S.gz = Math.max(S.gz, 3); S.zt.globe = d3.zoomIdentity.scale(S.gz); cv.__zoom = S.zt.globe;
    const step = (now) => {
      const t = Math.min(1, (now - t0) / 700), e = t * (2 - t);
      S.rot[0] = from[0] + dl * e; S.rot[1] = from[1] + (to[1] - from[1]) * e; S.lastInteract = now;
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  } else {
    const p = flat(ll), k = Math.max(S.zt.flat.k, 6);
    d3.select(cv).transition().duration(700).call(zoom.transform, d3.zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-p[0], -p[1]));
  }
}
function drawPing(k) {
  const g = S.ping; if (!g) return;
  const t = (performance.now() - g.t0) / 2400;
  if (t >= 1) { S.ping = null; return; }
  const p = pt(g.ll); if (!p) return;
  ctx.lineWidth = 2 / k;
  for (const o of [0, 0.4]) {
    const u = (t + o) % 1;
    ctx.strokeStyle = `rgba(250,204,21,${(1 - u) * 0.9})`; ctx.beginPath(); ctx.arc(p[0], p[1], (5 + 40 * u) / zs(k), 0, 7); ctx.stroke();
  }
}
// Major interconnection and cloud hubs: where most CDN PoPs and datacenters cluster. Public, well-known
// places, drawn as faint rings so you can tell "Ashburn" from "somewhere in Virginia" at a glance.
const HUBS = [
  ['Ashburn', -77.49, 39.04], ['New York', -74.0, 40.71], ['Chicago', -87.63, 41.88], ['Dallas', -96.8, 32.78],
  ['Atlanta', -84.39, 33.75], ['Miami', -80.19, 25.76], ['Denver', -104.99, 39.74], ['Los Angeles', -118.24, 34.05],
  ['San Jose', -121.89, 37.34], ['Seattle', -122.33, 47.61], ['Hillsboro', -122.99, 45.52], ['Columbus', -82.99, 39.96],
  ['Toronto', -79.38, 43.65], ['São Paulo', -46.63, -23.55], ['London', -0.13, 51.51], ['Amsterdam', 4.9, 52.37],
  ['Frankfurt', 8.68, 50.11], ['Paris', 2.35, 48.86], ['Marseille', 5.37, 43.3], ['Madrid', -3.7, 40.42],
  ['Milan', 9.19, 45.46], ['Stockholm', 18.07, 59.33], ['Dublin', -6.26, 53.35], ['Johannesburg', 28.05, -26.2],
  ['Dubai', 55.27, 25.2], ['Mumbai', 72.88, 19.08], ['Chennai', 80.27, 13.08], ['Singapore', 103.82, 1.35],
  ['Hong Kong', 114.17, 22.32], ['Tokyo', 139.69, 35.69], ['Osaka', 135.5, 34.69], ['Seoul', 126.98, 37.57],
  ['Sydney', 151.21, -33.87],
];
function drawHubs(k) {
  const r = dotPx(k, 3) / k;
  ctx.strokeStyle = '#94a3b866'; ctx.lineWidth = 0.9 / k; ctx.beginPath();
  for (const [, lon, lat] of HUBS) {
    const p = pt([lon, lat]); if (!p) continue;
    ctx.moveTo(p[0] + r, p[1]); ctx.arc(p[0], p[1], r, 0, 7);
  }
  ctx.stroke();
}
// parts: 'base' = faint cables, IXPs, facilities (static for a given view); 'hot' = cables carrying traffic now
function drawInfra(k, gp, c = ctx, parts = 'base hot') {
  if (!S.showInfra || !S.infra) return;
  if (parts.includes('base')) {
    c.lineWidth = 0.6 / k; c.strokeStyle = '#38bdf81f';
    c.setLineDash([4 / k, 3 / k]);   // dashed: cable routes are a best guess, not surveyed paths
    if (gp) { c.beginPath(); gp(cablesGeo); c.stroke(); } else if (flatPaths.cables) c.stroke(flatPaths.cables);
    c.setLineDash([]);
    const sk = zs(k);
    c.fillStyle = '#a78bfa66';
    for (const f of S.infra.facilities) {
      const p = pt([f.lon, f.lat]); if (!p) continue;
      const r = (1.2 + Math.sqrt(f.nets) * 0.06) / sk;
      c.fillRect(p[0] - r, p[1] - r, 2 * r, 2 * r);
    }
    c.strokeStyle = '#fbbf24cc'; c.fillStyle = '#fbbf2433'; c.lineWidth = 1.2 / k;
    for (const x of S.infra.ixps) {
      const p = pt([x.lon, x.lat]); if (!p) continue;
      c.beginPath(); c.arc(p[0], p[1], (3 + Math.sqrt(x.nets) * 0.25) / sk, 0, 7); c.fill(); c.stroke();
    }
    const zk = gp ? S.gz : k;                                     // the globe draws at k = 1; its zoom is S.gz
    if (landingVisible(zk) && S.infra.landings) {   // cable landing areas: small cyan dots
      const r = dotPx(zk, landingRadius(zk)) / k;
      c.strokeStyle = '#22d3eee6'; c.fillStyle = '#22d3ee40'; c.lineWidth = 1 / k; c.beginPath();
      for (const l of S.infra.landings) {
        const p = pt([l.lon, l.lat]); if (!p) continue;
        c.moveTo(p[0] + r, p[1]); c.arc(p[0], p[1], r, 0, 7);
      }
      c.fill(); c.stroke();
    }
  }
  if (parts.includes('hot')) {
    const now = performance.now();
    for (const [seg, t] of cableHot) {                            // cables carrying traffic right now
      if (now - t > 3000) { cableHot.delete(seg); continue; }
      c.lineWidth = 1.6 / k; c.strokeStyle = alpha(seg.color || '#38bdf8', 0.75);
      if (gp) { c.beginPath(); gp({ type: 'LineString', coordinates: seg.coords }); c.stroke(); }
      else { c.beginPath(); seg.coords.forEach((x, i) => { const p = flat(x); i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]); }); c.stroke(); }
    }
  }
}
function infraHit(wx, wy, tol, zk) {
  if (!S.showInfra || !S.infra) return null;
  let best = null, bd = tol;
  const near = [];
  const lists = [['ix', S.infra.ixps], ['fac', S.infra.facilities]];
  if (landingVisible(zk)) lists.push(['landing', S.infra.landings || []]);
  for (const [kind, list] of lists) list.forEach((x, i) => {
    const p = pt([x.lon, x.lat]); if (!p) return;
    const d = Math.hypot(wx - p[0], wy - p[1]);
    if (d < tol) near.push({ type: kind, i, d });
    if (d < bd) { bd = d; best = { type: kind, i }; }
  });
  if (best && near.length > 1) best.near = near.sort((a, b) => a.d - b.d).slice(0, 30);   // everything drawn at this spot
  return best;
}
// Several exchanges, facilities and cable landing areas drawn at one spot: listed together like the destinations
// at a place, one row each, click one for its details.
function showInfraGroup(items) {
  unselect();
  panelView(() => showInfraGroup(items));
  const I = S.infra, rows = items.map(({ type, i }) => {
    const x = (type === 'ix' ? I.ixps : type === 'fac' ? I.facilities : I.landings)[i];
    if (!x) return null;
    const note = type === 'landing' ? `cable landing area · ${(x.cables || []).length} cable${(x.cables || []).length === 1 ? '' : 's'}`
      : type === 'ix' ? `IXP · ${x.nets.toLocaleString()} members` : `facility · ${x.nets.toLocaleString()} networks`;
    return { type, i, name: x.name, note };
  }).filter(Boolean);
  const cables = new Set();
  for (const { type, i } of items) if (type === 'landing') for (const c of landingCables(I, I.landings[i])) cables.add(c.name);
  S.hi = cables.size ? { cables } : null;
  $('#panel').hidden = false;
  const first = rows[0] && (rows[0].type === 'ix' ? I.ixps : rows[0].type === 'fac' ? I.facilities : I.landings)[rows[0].i];
  $('#panel-body').innerHTML = `<h2>${rows.length} place${rows.length === 1 ? "" : "s"} here</h2>
    <div class="sub">exchanges, facilities and cable landing areas drawn at this spot</div>${first ? coordsHtml([first.lon, first.lat]) : ''}
    <table class="hops">${rows.map((r) => `<tr class="go" data-infra="${r.type}:${r.i}"><td><span class="lbl">${esc(r.name)}</span><br><span class="note">${esc(r.note)}</span></td></tr>`).join('')}</table>
    <div class="note">click one for its details</div>`;
}
function showInfraItem(hit) {
  const x = (hit.type === 'ix' ? S.infra.ixps : S.infra.facilities)[hit.i];
  unselect();
  if (!x) return select(null);
  panelView(() => showInfraItem(hit));
  const cabs = cablesNear(x.lon, x.lat);
  S.hi = { ix: hit.type === 'ix' ? hit.i : undefined, cables: new Set(cabs.map((c) => c[0])) };
  $('#panel').hidden = false;
  const what = hit.type === 'ix' ? 'exchange' : 'facility';
  $('#panel-body').innerHTML = panelHtml({
    title: x.name, tag: hit.type === 'ix' ? 'IXP' : 'facility', sub: [x.city, x.cc].filter(Boolean).join(', '), at: [x.lon, x.lat],
    sections: [
      { kv: [[hit.type === 'ix' ? 'members' : 'networks', x.nets.toLocaleString()], x.ixs ? ['exchanges here', String(x.ixs)] : null,
        ['source', `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">PeeringDB ↗</a>`]].filter(Boolean) },
      cabs.length ? { h: 'Undersea cables landing nearby (best guess)', table: { rows: cabs.map(([n, km]) => ({ cells: [esc(n), `<span class="rtt">${Math.round(km)} km</span>`] })) } } : null,
      cabs.length ? { note: `Cables with an end within 400 km of this ${what}'s city, highlighted on the map. A cable may land further out and reach the city overland, so this is a guide, not a route.` } : null,
      { note: hit.type === 'ix' ? 'An internet exchange: networks meet here to swap traffic directly (peering).' : 'A carrier hotel / interconnection facility: where networks physically connect.' }] }, esc);
}
// A cable landing area: the cables that land there (click one to highlight just that cable), exchanges and facilities
// within 50 km, and where the data came from. Landing points are towns; the cable list is approximate unless exact.
function showLanding(hit) {
  const l = (S.infra.landings || [])[hit.i];
  unselect();
  if (!l) return select(null);
  panelView(() => showLanding(hit));
  const rows = landingCables(S.infra, l);
  const near = (list) => nearbyOf(list, l.lon, l.lat, kmBetween, 50, 6);
  const ixs = near(S.infra.ixps), facs = near(S.infra.facilities);
  S.hi = { landing: hit.i, cables: new Set(rows.map((c) => c.name)), all: new Set(rows.map((c) => c.name)) };
  const age = dataAge((S.infra.fetched_at || {}).cables, Date.now() / 1000, 400);
  const exact = rows.some((c) => c.exact);
  $('#panel').hidden = false;
  const cableRows = rows.map((c) => ({ cls: 'go', attrs: ` data-cable="${esc(c.name)}"`,
    cells: [`${esc(c.name)}<div class="note">${esc(cableFacts(c))}</div>`, `<a href="${esc(cableUrl(c.id))}" target="_blank" rel="noopener noreferrer">↗</a>`] }));
  const ixRows = ixs.map(({ i, km }) => ({ cls: 'go', attrs: ` data-ix="${i}"`, cells: [esc(S.infra.ixps[i].name), `${Math.round(km)} km`] }));
  const facRows = facs.map(({ i, km }) => ({ cls: 'go', attrs: ` data-fac="${i}"`,
    cells: [`${esc(S.infra.facilities[i].name)}<div class="note">${esc(S.infra.facilities[i].city || '')} · ${S.infra.facilities[i].nets.toLocaleString()} networks</div>`, `${Math.round(km)} km`] }));
  $('#panel-body').innerHTML = panelHtml({
    title: l.name, tag: 'cable landing', sub: 'a town where undersea cables come ashore', at: [l.lon, l.lat],
    sections: [
      rows.length ? { h: `Cables landing here (${rows.length})`, table: { rows: cableRows } } : { note: 'No cable route ends within 5 km of this point in the data we have.' },
      rows.length ? { note: `${landingNote(rows)} Click a cable to highlight it.` } : null,
      ixs.length ? { h: 'Exchanges within 50 km', table: { rows: ixRows } } : null,
      facs.length ? { h: 'Facilities within 50 km', table: { rows: facRows } } : null,
      ixs.length || facs.length ? { note: 'Distances are from the landing town to PeeringDB’s declared locations: a guide, not a route.' } : null,
      { kv: [['source', `<a href="${esc(landingUrl(l.id))}" target="_blank" rel="noopener noreferrer">TeleGeography ↗</a>`],
        ['data', `<span class="${age.stale ? 'warn' : ''}">${esc(age.text)}${age.stale ? ' (stale)' : ''}${exact ? ' · per-cable details' : ''}</span>`]] }],
    foot: S.infra.attribution || '' }, esc);
}
function setInfra(v) {
  S.showInfra = v; save('infra', v); $('#infra').classList.toggle('on', v); cableCache.clear(); S.proj.length = 0; updateHint();
}

// What told us where a dot is: a short tag for map labels, a sentence for tooltips.
// [short tag, sentence] for how a host was placed. The sentence is pewpath's own (`how` of its placement fact):
// this page has no wording of its own for it, so the tooltip, the panel and the library never disagree.
const LOC_TAG = { pop: 'PoP', anycast: 'anycast', edge: 'edge', traceroute: 'trace', cloud: 'cloud', registry: 'RDAP', hint: 'hint',
  asn: 'ASN', ix: 'IX', country: '≈country' };
function locTag(h) {
  const g = h.geo || {};
  const tag = h.locBy === 'hostname' ? (g.loc_how?.startsWith('hint') ? 'hint' : 'rDNS')
    : LOC_TAG[h.locBy] || (h.pingBad ? '≈ping' : +g.radius >= 500 || g.lat == null ? '≈country' : 'GeoIP');
  return [tag, h.plHow && h.plHow.length ? h.plHow.join(' · ') : 'not placed yet'];
}

// ------------------------------------------------------------------ render loop
// Dots grow with the traffic through them over a window of about a minute (a decayed byte count), not the last packet.
const WIN_TAU = 45;   // seconds: a packet counts for roughly this long (winSize is in lib.js)
let lastFrame = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now;
  const decay = Math.exp(-dt / 1.6);
  const wdecay = Math.exp(-dt / WIN_TAU);
  for (const h of S.hosts.values()) { h.act *= decay; if (h.win) h.win *= wdecay; }
  for (const l of S.links.values()) { l.act *= decay; l.errAct *= Math.exp(-dt / 6); }
  for (const d of S.devices.values()) d.act *= decay;
  for (const l of S.devLinks.values()) l.act *= decay;
  internetNode.act *= decay;

  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!document.body.classList.contains('transparent')) { ctx.fillStyle = '#04060c'; ctx.fillRect(0, 0, W, H); }
  const scene = sceneKey();
  if (scene === 'globe') {
    if (S.spin && now - S.lastInteract > 4000 && !S.sel) S.rot[0] += dt * 4;
    setupOrtho();
    drawGlobe(now);
    drawTrace(now, 1);
    drawProjectiles(now, 1);
    drawGlobalLabels(null);
  } else {
    const z = S.zt[scene];
    ctx.setTransform(DPR * z.k, 0, 0, DPR * z.k, DPR * z.x, DPR * z.y);
    if (scene === 'flat') { drawFlat(now, z.k); drawTrace(now, z.k); } else { sim.tick(); clampNodes(); drawHome(now, z.k); }
    drawProjectiles(now, scene === 'flat' ? zs(z.k) : 1);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    if (scene === 'flat') drawGlobalLabels(z); else drawHomeLabels(z);
  }
  requestAnimationFrame(frame);
}
function clampNodes() {
  for (const d of S.devices.values()) {
    if (d.x == null) continue;
    d.x = Math.max(60, Math.min(W - 60, d.x));
    d.y = Math.max(EMBED ? 60 : 150, Math.min(H - 80, d.y));
  }
}
function selHas(ip) {
  const s = S.sel; if (!s) return false;
  if (s.type === 'host') return (s.ips ? s.ips.includes(ip) : s.ip === ip) || !!(s.dests && s.dests.has(ip));   // a router also lights the hosts whose path crosses it
  if (s.type === 'place') return s.ips.includes(ip);
  if (s.type === 'hop') return !!S.hopDots.get(s.key)?.dests.has(ip);  // highlight hosts whose route passes here
  return s.a === ip || s.b === ip;
}
// Dots that haven't been hit lately fade out (toggle with the ◐ button / d key).
const FADE_MS = 5 * 60e3, FADE_FLOOR = 0.12;
const idleCut = () => S.fade ? performance.now() - 10 * 60e3 : -Infinity;
function freshness(seen, now = performance.now()) {
  if (!S.fade) return 1;
  const t = Math.min(1, Math.max(0, (now - (seen || 0)) / FADE_MS));
  return FADE_FLOOR + (1 - FADE_FLOOR) * (1 - t) * (1 - t);  // eases out: bright for a while, then dims
}
function linkVisible(l) {
  const ha = S.hosts.get(l.a), hb = S.hosts.get(l.b);
  if (!ha || !hb || isRemote(ha) === isRemote(hb)) return null;
  if (S.inboundOnly && !l.inb) return null;
  if (l.e && hiddenNow(l.e)) return null;
  const r = isRemote(ha) ? ha : hb;
  return shown(r) ? r : null;
}
function linkColor(l) {
  if (S.mode === 'health' && l.errAct > 0.3) return l.errAct > 1.3 ? '#ef4444' : '#facc15';
  return l.e ? colorOf(l.e) : '#64748b';
}
function remoteDotColor(h) {
  if (S.mode === 'dir' && h.inb) return '#f43f5e';
  return h.geo && h.geo.lat != null ? '#f43f5e' : '#94a3b8';
}

// The globe's static layers (sphere, graticule, land, borders, cable/IXP overlay) only change when the
// view does. Projecting them through d3 every frame allocated ~50 MB/s, so they are drawn once into an
// offscreen canvas and redrawn only when the rotation, zoom, size or data changes.
const GRATICULE = d3.geoGraticule10();
const globeBase = document.createElement('canvas');
let globeBaseKey = '', globeMoveKey = '', globeMoveAt = 0;
function globeBaseLayer() {
  const [cx, cy] = ortho.translate(), R = ortho.scale();
  const rk = S.rot[0].toFixed(2) + S.rot[1].toFixed(2) + R.toFixed(1), nowT = performance.now();
  if (rk !== globeMoveKey) { globeMoveKey = rk; globeMoveAt = nowT; }
  const fine = !!feats10 && S.gz >= ZOOM10 && nowT - globeMoveAt > 250;   // 10m only while the globe is at rest
  const key = [S.rot[0].toFixed(2), S.rot[1].toFixed(2), R.toFixed(1), cx, cy, W, H, DPR, !!globeLand, fine, !!world50, !!lakesGeo,
    S.showInfra && S.infra ? S.infra.cables.length + S.infra.ixps.length + (S.infra.landings || []).length : 0].join();
  if (key === globeBaseKey) return globeBase;
  globeBaseKey = key;
  if (globeBase.width !== W * DPR || globeBase.height !== H * DPR) { globeBase.width = W * DPR; globeBase.height = H * DPR; }
  const c = globeBase.getContext('2d');
  c.setTransform(DPR, 0, 0, DPR, 0, 0); c.clearRect(0, 0, W, H);
  const glow = c.createRadialGradient(cx, cy, R * 0.95, cx, cy, R * 1.18);
  glow.addColorStop(0, '#38bdf833'); glow.addColorStop(1, '#38bdf800');
  c.fillStyle = glow; c.beginPath(); c.arc(cx, cy, R * 1.18, 0, 7); c.fill();
  const shade = c.createRadialGradient(cx - R * 0.35, cy - R * 0.35, R * 0.1, cx, cy, R);
  shade.addColorStop(0, '#0d1b33'); shade.addColorStop(1, '#050a16');
  c.fillStyle = shade; c.beginPath(); c.arc(cx, cy, R, 0, 7); c.fill();
  const gp = d3.geoPath(ortho, c);
  c.beginPath(); gp(GRATICULE); c.strokeStyle = '#13233f'; c.lineWidth = 0.5; c.stroke();
  if (fine) {   // 10m: only the countries whose bounding circle meets the visible cap
    const view = [-S.rot[0], -S.rot[1]], vr = Math.asin(Math.min(1, Math.hypot(W, H) / 2 / R));
    c.beginPath();
    for (const x of feats10) if (d3.geoDistance(view, x.c) < vr + x.r) gp(x.f);
    c.fillStyle = '#16294a'; c.fill(); c.strokeStyle = '#2a4a7a'; c.lineWidth = 0.5; c.stroke();
  } else if (globeLand) {
    c.beginPath(); gp(globeLand); c.fillStyle = '#16294a'; c.fill();
    c.beginPath(); gp(globeBorders); c.strokeStyle = '#2a4a7a'; c.lineWidth = 0.5; c.stroke();
  }
  if (lakesGeo) { c.beginPath(); gp(lakesGeo); c.fillStyle = '#081225'; c.fill(); }   // lakes over the land
  drawInfra(1, gp, c, 'base');
  c.beginPath(); c.arc(cx, cy, R, 0, 7); c.strokeStyle = '#2a4a7a'; c.lineWidth = 1; c.stroke();
  return globeBase;
}
function drawGlobe(now) {
  if (S.gz >= ZOOM10) load10();
  ctx.drawImage(globeBaseLayer(), 0, 0, W, H);
  if (cableHot.size) drawInfra(1, d3.geoPath(ortho, ctx), ctx, 'hot');
  drawHubs(1);
  drawInfraHighlight(1, d3.geoPath(ortho, ctx));
  drawBackbone(1);
  drawTrunks(1);
  drawLinksAndDots(now, 1);
  drawPing(1);
}
function drawFlat(now, k) {
  if (k >= ZOOM10) load10();
  ctx.fillStyle = '#060b17'; ctx.fill(flatPaths.sphere);
  ctx.lineWidth = 0.5 / k; ctx.strokeStyle = '#0f1c33'; ctx.stroke(flatPaths.grat);
  const fine = k >= ZOOM10 && flatPaths.land10;
  if (flatPaths.land) {
    ctx.fillStyle = '#122039'; ctx.fill(fine ? flatPaths.land10 : flatPaths.land);
    if (flatPaths.lakes) { ctx.fillStyle = '#060b17'; ctx.fill(flatPaths.lakes); }   // water over the land
    ctx.lineWidth = 0.5 / k; ctx.strokeStyle = '#24406b'; ctx.stroke(fine ? flatPaths.borders10 : flatPaths.borders);
  }
  drawInfra(k, null);
  ctx.lineWidth = 0.8 / k; ctx.strokeStyle = '#1a2d4d'; ctx.stroke(flatPaths.sphere);
  drawHubs(k);
  drawInfraHighlight(k, null);
  drawBackbone(k);
  drawTrunks(k);
  drawLinksAndDots(now, k);
  drawPing(k);
}
// Hosts placed at the same spot (one city, one PoP) share a single dot with a count. Clicking it opens
// the panel with every destination there (see renderPlace).
let clusters = new Map();   // location key -> visible hosts there, rebuilt every frame
const visibleRemote = (h, cut) => isRemote(h) && h.seen >= cut && shown(h) && (!S.inboundOnly || h.inb);
function rebuildClusters(cut) {
  clusters = new Map();
  for (const h of S.hosts.values()) {
    if (!visibleRemote(h, cut)) continue;
    let c = clusters.get(h.bkey);
    if (!c) clusters.set(h.bkey, c = []);
    c.push(h);
  }
}
const clusterOf = (h) => clusters.get(h.bkey);
// the dot that stands for a cluster: its busiest host
const clusterLead = (c) => c.reduce((a, b) => (b.act > a.act || selHas(b.ip) ? b : a));

function drawLinksAndDots(now, k) {
  const sk = zs(k), selOn = !!S.sel;
  drawSavedRoutes(k);
  for (const l of S.links.values()) {
    const r = linkVisible(l);
    if (!r) continue;
    const isSel = S.sel && (S.sel.type === 'flow' ? S.sel.a === l.a && S.sel.b === l.b : selHas(l.a) || selHas(l.b));
    const a = selOn ? (isSel ? 0.75 : 0.03) : Math.min(0.45, 0.08 + l.act * 0.12) * freshness(l.last, now);   // a path outlives its traffic by about 3.5 minutes
    if (a < 0.015 && !isSel) continue;
    ctx.strokeStyle = alpha(linkColor(l), a); ctx.lineWidth = (isSel ? 1.6 : 0.8) / k;
    const route = viaCables(routeFor(r) || [S.home, r.ll]);
    if (route.length > 2) for (let i = 1; i < route.length; i++) strokeArc(route[i - 1], route[i], 4);
    else strokeArc(S.home, r.ll, S.globe ? 24 : 16);
  }
  if (S.follow) drawHopDots(k);
  ctx.globalCompositeOperation = 'lighter';
  const cut = idleCut();
  rebuildClusters(cut);
  for (const c of clusters.values()) for (const h of (c.length > 1 ? [clusterLead(c)] : c)) {
    const p = pt(h.ll); if (!p) continue;
    const r = (1.6 + Math.max(Math.min(4, h.act * 0.9), winSize(c.length > 1 ? c.reduce((a, x) => a + (x.win || 0), 0) : h.win))) / sk;
    const dim = selOn && !selHas(h.ip) && !(S.sel.type === 'host' && S.sel.peers?.has(h.ip));
    const col = remoteDotColor(h), f = selHas(h.ip) ? 1 : freshness(h.seen, now);
    ctx.fillStyle = alpha(col, (dim ? 0.25 : 0.9) * f);
    ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 7);
    if (h.coarse) { ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 1 / k; ctx.stroke(); } else ctx.fill();  // hollow = location is a guess
    if (h.act > 0.3 && !dim) { ctx.fillStyle = alpha(col, Math.min(0.35, h.act * 0.1)); ctx.beginPath(); ctx.arc(p[0], p[1], r * 3, 0, 7); ctx.fill(); }
    if (selHas(h.ip)) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2 / k; ctx.beginPath(); ctx.arc(p[0], p[1], r + 4 / k, 0, 7); ctx.stroke(); }
  }
  const hp = pt(S.home);
  if (hp) {
    const pulse = 4 + 3 * Math.sin(now / 300);
    ctx.fillStyle = '#38bdf8'; ctx.beginPath(); ctx.arc(hp[0], hp[1], 3.5 / sk, 0, 7); ctx.fill();
    ctx.strokeStyle = '#38bdf866'; ctx.lineWidth = 1 / k; ctx.beginPath(); ctx.arc(hp[0], hp[1], (6 + pulse) / sk, 0, 7); ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
}
function hopDotLabel(d) {
  const r = [...d.routers.values()][0] || {};
  return r.city ? `${r.city}${r.cc ? ', ' + r.cc : ''}` : `${d.ll[1].toFixed(1)}, ${d.ll[0].toFixed(1)}`;
}
function drawHopDots(k) {
  for (const d of S.hopDots.values()) {
    const p = pt(d.ll); if (!p) continue;
    let through = 0;
    for (const ip of d.dests) through += S.hosts.get(ip)?.win || 0;   // traffic of the hosts whose paths cross this dot, over the window
    const px = dotPx(k, 3 + Math.min(4, winSize(through) * 0.6)), s = px / k, point = px < 2.2;   // routers and hops stay readable, and grow as traffic passes through
    const sel = S.sel?.type === 'hop' && S.sel.key === d.key;
    const r = [...d.routers.values()][0];
    const col = r?.asn ? hashHue(r.asn) : '#cbd5e1', guess = hopDotIsGuess([...d.routers.values()]);
    ctx.fillStyle = col; ctx.strokeStyle = col; ctx.lineWidth = 1.2 / k;
    ctx.globalAlpha = sel ? 1 : guess ? 0.8 : 0.95;   // zoomed out a dot is a point; a hollow ring only shows once it is big enough
    ctx.beginPath(); ctx.arc(p[0], p[1], s, 0, 7);
    ctx.save(); ctx.strokeStyle = '#04060ccc'; ctx.lineWidth = 3.2 / k; ctx.stroke(); ctx.restore();   // dark halo: visible over dots and land
    if (guess && !point) { ctx.lineWidth = 1.6 / k; ctx.stroke(); } else ctx.fill();   // hollow dot = only a GeoIP guess
    ctx.globalAlpha = 1;
    if (sel) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2 / k; ctx.beginPath(); ctx.arc(p[0], p[1], s + 4 / k, 0, 7); ctx.stroke(); }
  }
}
function toScreen(p, z) { return z ? [p[0] * z.k + z.x, p[1] * z.k + z.y] : p; }
const HUB_NAMES = new Set(HUBS.map((h) => h[0]));
// An EC2 instance, by its default name (ec2-1-2-3-4.compute-1.amazonaws.com) or by the published AWS range it sits in.
const isEc2 = (h) => /^ec2-[\d-]+\.[\w.-]*amazonaws\.com$/i.test(h.hostname || (h.names || [])[0] || '') || h.geo?.cloud?.service === 'EC2';
const nameTag = (h) => { const nm = label(h); return nm.length > 30 ? nm.slice(0, 29) + '…' : nm; };   // just the name: how it was placed is in the panel
const LABEL_FADE_MS = 1500, LABEL_MAX = 24;
const labelHot = new Map();   // ip -> last time it was busy enough to be named
// A fixed pseudo-random offset (px) from a dot for its name: the same ip always gets the same spots, attempt i the next one.
function labelSpot(ip, i) {
  let n = 0;
  for (let j = 0; j < ip.length; j++) n = (n * 31 + ip.charCodeAt(j)) | 0;
  const a = (((n >>> 0) % 360) + i * 137) * Math.PI / 180, r = 10 + ((n >>> 9) % 18) + i * 4;
  return [Math.cos(a) * r, Math.sin(a) * r];
}
function drawGlobalLabels(z) {
  ctx.font = '600 11px -apple-system, sans-serif'; ctx.textBaseline = 'middle';
  const hp = pt(S.home);
  if (hp) { const s = toScreen(hp, z); ctx.fillStyle = '#7dd3fc'; ctx.fillText(S.homeSet ? "HOME" : `HOME (≈ ${S.homeSrc})`, s[0] + 12, s[1]); }
  const k = z ? z.k : 1;
  // Names stay where they appeared and fade out: a host is named while it is busy and for 1.5 seconds after, its label
  // scattered a little (the same way every frame) around its dot, so a busy place keeps its recent names, not only the latest.
  const nowMs = Date.now();
  const hosts = [...S.hosts.values()].filter((h) => isRemote(h) && shown(h) && (!S.inboundOnly || h.inb));
  for (const h of hosts) if (h.act > 0.5) labelHot.set(h.ip, nowMs);
  for (const [ip, t] of labelHot) if (nowMs - t > LABEL_FADE_MS) labelHot.delete(ip);
  const hot = hosts.filter((h) => labelHot.has(h.ip) || selHas(h.ip))
    .sort((a, b) => (selHas(b.ip) - selHas(a.ip)) || (labelHot.get(b.ip) || 0) - (labelHot.get(a.ip) || 0));
  // EC2 instances get one "EC2 ×n" label per place instead of a long name each
  const ec2 = new Map(), top = [];
  for (const h of hot) {
    if (!isEc2(h)) { top.push({ h, t: nameTag(h), hotAt: labelHot.get(h.ip), sel: selHas(h.ip) }); continue; }
    const g = ec2.get(h.bkey);
    if (g) { g.sel = g.sel || selHas(h.ip); continue; }   // hot is sorted: the first is the most recent
    const e = { h, hotAt: labelHot.get(h.ip), sel: selHas(h.ip) };
    ec2.set(h.bkey, e); top.push(e);
  }
  for (const e of ec2.values()) e.t = `EC2 ×${hosts.filter((x) => x.bkey === e.h.bkey && isEc2(x)).length}`;
  top.splice(LABEL_MAX);
  ctx.font = '11px -apple-system, sans-serif';
  const placed = [];
  for (const { h, t, hotAt, sel } of top) {
    const p = pt(h.ll); if (!p) continue;
    const s = toScreen(p, z), tw = ctx.measureText(t).width;
    let spot = null;
    for (let i = 0; i < 6 && !spot; i++) {
      const [dx, dy] = labelSpot(h.ip, i), x = dx < 0 ? s[0] + dx - tw : s[0] + dx, y = s[1] + dy;
      if (!placed.some(([px, py, pw]) => x < px + pw && px < x + tw && Math.abs(py - y) < 13)) spot = [x, y];
    }
    if (!spot) continue;
    placed.push([spot[0], spot[1], tw]);
    ctx.globalAlpha = sel ? 1 : Math.max(0.1, 1 - (nowMs - (hotAt || nowMs)) / LABEL_FADE_MS);
    ctx.fillStyle = '#04060cbb'; ctx.fillRect(spot[0] - 2, spot[1] - 7, tw + 4, 14);
    ctx.fillStyle = sel ? '#fff' : '#fda4af'; ctx.fillText(t, spot[0], spot[1]);
    ctx.globalAlpha = 1;
  }
  // A city that traffic is passing through right now lights up with its airport code: "KORD Chicago", ICAO where there is
  // one, else IATA. Busy cities always get a label; quiet ones keep the usual crowding rules.
  const litSpots = hotSpots(), codes = new Map(S.cities.map((c) => [c[0], c[4] || c[3] || '']));
  const isHot = (lon, lat) => litSpots.some(([hx, hy]) => Math.abs(hx - lon) < 0.7 && Math.abs(hy - lat) < 0.7);
  const cityText = (name, lit) => (lit && codes.get(name) ? `${codes.get(name)} ${name}` : name);
  ctx.font = '10px -apple-system, sans-serif'; ctx.fillStyle = '#64748b';   // hub names, wherever they fit
  for (const [name, lon, lat] of HUBS) {
    const p = pt([lon, lat]); if (!p) continue;
    const lit = isHot(lon, lat), s = toScreen(p, z), x = s[0] + 6, y = s[1] + 8;
    if (x < 0 || y < 0 || x > W || y > H || (!lit && placed.some(([px, py]) => Math.abs(px - x) < 80 && Math.abs(py - y) < 12))) continue;
    placed.push([x, y]); ctx.fillStyle = lit ? '#e2e8f0' : '#64748b'; ctx.fillText(cityText(name, lit), x, y);
  }
  // more city names the closer you look: pewpath's gazetteer, most important first, wherever one fits
  const n = Math.min(S.cities.length, Math.round(40 + 70 * (k - 1)));
  ctx.fillStyle = '#475569';
  for (let i = 0; i < S.cities.length; i++) {
    const [name, lon, lat] = S.cities[i];
    if (HUB_NAMES.has(name)) continue;
    const lit = isHot(lon, lat);
    if (i >= n && !lit) continue;
    const p = pt([lon, lat]); if (!p) continue;
    const s = toScreen(p, z), x = s[0] + 5, y = s[1] + 7;
    if (x < 0 || y < 0 || x > W || y > H || (!lit && placed.some(([px, py]) => Math.abs(px - x) < 70 && Math.abs(py - y) < 11))) continue;
    placed.push([x, y]); ctx.fillStyle = lit ? '#e2e8f0' : '#475569'; ctx.fillText(cityText(name, lit), x, y);
  }
}
// Where traffic is flowing now: hosts that were hit recently and the router dots that busy paths cross, as [lon, lat].
function hotSpots() {
  const out = [];
  for (const h of S.hosts.values()) if (isRemote(h) && h.ll && h.act > 0.05) out.push(h.ll);
  for (const d of S.hopDots.values()) for (const ip of d.dests) if ((S.hosts.get(ip)?.act || 0) > 0.05) { out.push(d.ll); break; }
  return out;
}
function drawHome(now, k) {
  const selDev = S.sel && S.sel.type === 'host' ? S.sel.dev : null;
  for (const l of S.devLinks.values()) {
    const a = l.source, b = l.target;
    if (a.x == null || b.x == null) continue;
    if (!l.structural && l.e && (hiddenNow(l.e) || (S.inboundOnly && !(l.e.dir === 'in' || l.e.dir === 'scan')))) continue;
    const isSel = (selDev && (a.key === selDev || b.key === selDev)) || (S.sel?.type === 'flow' && l.pair && l.pair[0] === S.sel.a && l.pair[1] === S.sel.b);
    ctx.strokeStyle = alpha(l.e ? colorOf(l.e) : l.structural ? '#22d3ee' : '#64748b', isSel ? 0.8 : Math.min(0.6, (l.structural ? 0.22 : 0.12) + l.act * 0.15));
    ctx.lineWidth = (isSel ? 2 : 1 + Math.min(3, l.act * 0.5)) / zs(k);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
  for (const l of S.ispLinks) {   // the way out: thicker with the routes through it, brighter with the traffic of the hosts behind it
    l.act = ispActOf(l.dests);
    ctx.strokeStyle = alpha(l.b === internetNode ? l.a.color : l.b.color, Math.min(0.75, 0.25 + l.act * 0.05));
    ctx.lineWidth = (1 + Math.min(3, Math.log2(l.dests.size)) * 0.7 + Math.min(2, l.act * 0.15)) / zs(k);
    ctx.beginPath(); ctx.moveTo(l.a.x, l.a.y); ctx.lineTo(l.b.x, l.b.y); ctx.stroke();
  }
  for (const n of S.ispNodes) {
    n.act = ispActOf(n.dests);
    ctx.fillStyle = '#0a1222'; ctx.strokeStyle = n.color; ctx.lineWidth = 2;
    if (n.act > 0.5) { ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = alpha(n.color, Math.min(0.3, n.act * 0.03)); ctx.beginPath(); ctx.arc(n.x, n.y, n.r + 3 + Math.min(10, n.act), 0, 7); ctx.fill(); ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = '#0a1222'; }
    ctx.beginPath();
    if (n.kind === 'handoff') ctx.rect(n.x - 8, n.y - 8, 16, 16); else ctx.arc(n.x, n.y, n.r, 0, 7);
    ctx.fill(); ctx.stroke();
    if (n.kind === 'run') { ctx.setLineDash([2, 2]); ctx.beginPath(); ctx.arc(n.x, n.y, n.r + 3, 0, 7); ctx.stroke(); ctx.setLineDash([]); }
  }
  for (const d of [...S.devices.values(), internetNode]) {
    if (d.x == null) continue;
    const base = d.kind === 'self' ? 11 : d.kind === 'gateway' ? 12 : d === internetNode ? 16 : d.kind === 'multicast' ? 6 : 8;
    const col = KIND_COLOR[d.kind] || '#a3e635';
    // structural nodes (switches, self, gateway, internet) never fade; hosts dim when idle
    const f = d.kind === 'switch' || d.kind === 'self' || d.kind === 'gateway' || d === internetNode || selDev === d.key
      ? 1 : Math.max(0.3, freshness(d.seen, now));
    ctx.globalAlpha = f;
    if (d.act > 0.2) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = alpha(col, Math.min(0.3, d.act * 0.06));
      ctx.beginPath(); ctx.arc(d.x, d.y, base + 4 + Math.min(10, d.act), 0, 7); ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.fillStyle = '#0a1222'; ctx.strokeStyle = col; ctx.lineWidth = 2;
    ctx.beginPath();
    if (d.kind === 'switch') ctx.rect(d.x - 10, d.y - 7, 20, 14); else ctx.arc(d.x, d.y, base, 0, 7);
    ctx.fill(); ctx.stroke();
    if (d.kind === 'switch') { ctx.fillStyle = col; for (let i = -6; i <= 6; i += 4) ctx.fillRect(d.x + i - 1, d.y + 1, 2, 3); }
    if (d === internetNode) { ctx.fillStyle = col; ctx.font = '16px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('☁', d.x, d.y + 1); ctx.textAlign = 'left'; }
    if (selDev === d.key) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(d.x, d.y, base + 5, 0, 7); ctx.stroke(); }
    ctx.globalAlpha = 1;
  }
}
function drawHomeLabels(z) {
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const n of S.ispNodes) {
    const x = n.x * z.k + z.x, y = n.y * z.k + z.y + 12 * z.k;
    ctx.font = '600 11px -apple-system, sans-serif'; ctx.fillStyle = n.kind === 'run' ? '#64748b' : '#cbd5e1';
    if (n.kind === 'router' && n.dests.size < 3 && z.k < 1.5) continue;   // single-route routers are named on hover (or when zoomed in)
    ctx.fillText(n.label.length > 26 ? n.label.slice(0, 25) + '…' : n.label, x, y + (n.r - 8) * z.k);
    if (n.sub && n.kind !== 'router') { ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#64748b'; ctx.fillText(n.sub, x, y + 13); }
  }
  for (const d of [...S.devices.values(), internetNode]) {
    if (d.x == null) continue;
    const x = d.x * z.k + z.x, y = d.y * z.k + z.y + (d === internetNode ? 20 : 14) * z.k;
    ctx.font = '600 11px -apple-system, sans-serif'; ctx.fillStyle = d.kind === 'multicast' ? '#64748b' : d.kind === 'owned' ? '#f9a8d4' : '#cbd5e1';
    ctx.fillText(d.label.length > 28 ? d.label.slice(0, 27) + '…' : d.label, x, y);
    if (d.sub) { ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#64748b'; ctx.fillText(d.sub, x, y + 13); }
  }
  ctx.textAlign = 'left';
}
function drawProjectiles(now, sk) {
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  let w = 0;
  for (let i = 0; i < S.proj.length; i++) {
    const p = S.proj[i];
    const t = (now - p.t0) / p.dur;
    if (t >= 1) {
      if (S.flashes.length < 400) S.flashes.push({ p, t0: now, color: p.err === 2 ? '#ef4444' : p.color, big: p.err === 2 });
      continue;
    }
    S.proj[w++] = p;
    if (t < 0) continue;
    const direct = p.v === 'g' && !p.path;   // no traceroute path known: a straight guess, drawn dashed and a bit longer
    const tail = direct ? 0.3 : 0.14, t0 = Math.max(0, t - tail);
    // sample the tail, plus every hop vertex inside it, so the trail turns sharply at a hop
    // instead of a chord cutting the corner (which reads as the packet curving around it)
    const ts = [];
    for (let j = 0; j <= 5; j++) ts.push(t0 + ((t - t0) * j) / 5);
    for (const v of vertexTs(p)) if (v > t0 && v < t) ts.push(v);
    ts.sort((x, y) => x - y);
    let prev = projPos(p, ts[0]);
    ctx.setLineDash(direct ? [3 / sk, 3 / sk] : []);
    for (let j = 1; j < ts.length; j++) {
      const cur = projPos(p, ts[j]), f = tail ? (ts[j] - t0) / tail : 1;
      if (prev[2] && cur[2]) {
        ctx.strokeStyle = alpha(p.color, 0.15 + 0.7 * f); ctx.lineWidth = (p.size * (0.3 + 0.7 * f)) / sk;
        ctx.beginPath(); ctx.moveTo(prev[0], prev[1]); ctx.lineTo(cur[0], cur[1]); ctx.stroke();
      }
      prev = cur;
    }
    ctx.setLineDash([]);
    if (prev[3] !== undefined && prev[3] !== (p.seg || 0) && S.flashes.length < 400) {
      p.seg = prev[3];
      if (p.path) S.flashes.push({ at: p.path.pts[prev[3]], t0: now, color: p.color, hop: true, p });
      else if (p.nodes) S.flashes.push({ node: p.nodes[prev[3]], t0: now, color: p.color, hop: true, p });
    }
    if (prev[2]) {
      ctx.fillStyle = p.err === 2 ? '#fecaca' : '#ffffffdd';
      ctx.beginPath(); ctx.arc(prev[0], prev[1], (p.size * 0.7) / sk, 0, 7); ctx.fill();
    }
  }
  S.proj.length = w;
  let fw = 0;
  for (const f of S.flashes) {
    const t = (now - f.t0) / (f.big ? 700 : f.hop ? 300 : 450);
    if (t >= 1 || (f.p.v === 'g') !== (S.view === 'global')) continue;
    S.flashes[fw++] = f;
    const end = f.node ? [f.node.x, f.node.y, true] : f.at ? pt(f.at) : projPos(f.p, 1);
    if (!end || end[2] === false) continue;
    ctx.strokeStyle = alpha(f.color, (f.hop ? 0.5 : 0.7) * (1 - t)); ctx.lineWidth = (f.big ? 2 : 1.2) / sk;
    ctx.beginPath(); ctx.arc(end[0], end[1], (2 + t * (f.big ? 18 : f.ring ? 40 : f.hop ? 8 : 10)) / sk, 0, 7); ctx.stroke();
  }
  S.flashes.length = fw;
  ctx.globalCompositeOperation = 'source-over';
}

// Arrowheads show who started the connection: pointing away from home for outbound hosts, toward it for inbound ones.
// Every saved traceroute stays on the map as a thin faint line, whether or not its host has traffic now or is selected:
// a path you found out about does not disappear because its host went quiet. Shared stretches are drawn once.
function routePts(ip, v) {   // home, the saved path, then the host's own dot when the path stops short of it
  const pts = [S.home, ...(v.full || v.path)], h = S.hosts.get(ip);
  if (h?.ll && !h.unknown && d3.geoDistance(pts[pts.length - 1], h.ll) > 0.004) pts.push(h.ll);   // an unplaced host's dot is a placeholder, never a line end
  return pts;
}
function drawSavedRoutes(k) {
  if (!S.follow || !S.routes.size) return;
  const selIp = S.sel?.type === 'host' ? S.sel.ip : null, seen = new Set(), arrows = [];
  ctx.lineCap = 'round'; ctx.lineWidth = 0.8 / k; ctx.strokeStyle = '#5eead4'; ctx.globalAlpha = 0.17;
  for (const [ip, v] of S.routes) {
    if (ip === selIp) continue;   // the selected host has its own, brighter trace
    if (S.hosts.has(ip) && !routeHostOk(S.hosts.get(ip))) continue;   // never a line to a host with no place
    const pts = routePts(ip, v), h = S.hosts.get(ip), inward = !!h && h.inb > (h.outb || 0);   // who started the connection
    for (let i = 1; i < pts.length; i++) {
      const key = llKey(pts[i - 1]) + '>' + llKey(pts[i]), akey = key + (inward ? 'i' : 'o');
      if (!seen.has(key)) { seen.add(key); strokeArc(pts[i - 1], pts[i], 6); }
      if (!seen.has(akey)) { seen.add(akey); arrows.push([pts[i - 1], pts[i], inward]); }
    }
  }
  if (S.stretch && S.stretch.length) {   // the stretch every listed route shares
    ctx.lineWidth = 3.2 / k; ctx.globalAlpha = 0.55; ctx.strokeStyle = '#a7f3d0';
    for (const [a, b] of S.stretch) strokeArc(a, b, 6);
    ctx.strokeStyle = '#5eead4';
  }
  for (const [set, w, a] of [[S.litRoutes, 1.6, 0.6], [S.hotRoutes, 2.2, 0.9]]) {   // a chosen branch, then the route under the pointer
    if (!set.size) continue;
    ctx.lineWidth = w / k; ctx.globalAlpha = a;
    const drawn = new Set();
    for (const ip of set) {
      const v = S.routes.get(ip); if (!v) continue;
      const pts = routePts(ip, v);
      for (let i = 1; i < pts.length; i++) { const key = llKey(pts[i - 1]) + '>' + llKey(pts[i]); if (!drawn.has(key)) { drawn.add(key); strokeArc(pts[i - 1], pts[i], 6); } }
    }
  }
  if ((S.globe ? S.gz : k) >= 1.5) {   // arrowheads point away from home; only once zoomed in, or they would crowd the map
    ctx.fillStyle = '#5eead4'; ctx.globalAlpha = 0.5; ctx.beginPath();
    const L = 4 / k;
    for (const [a, b, inward] of arrows) {
      const t = inward ? 0.44 : 0.56, m = arcPoint(a, b, t), n = arcPoint(a, b, t + (inward ? -0.04 : 0.04));   // inbound heads home, outbound away
      if (!m[2] || !n[2]) continue;
      const dx = n[0] - m[0], dy = n[1] - m[1], d = Math.hypot(dx, dy);
      if (d < 1e-9) continue;
      const ux = dx / d, uy = dy / d;
      ctx.moveTo(m[0] + ux * L, m[1] + uy * L);
      ctx.lineTo(m[0] - ux * L * 0.6 - uy * L * 0.6, m[1] - uy * L * 0.6 + ux * L * 0.6);
      ctx.lineTo(m[0] - ux * L * 0.6 + uy * L * 0.6, m[1] - uy * L * 0.6 - ux * L * 0.6);
      ctx.closePath();
    }
    ctx.fill();
  }
  ctx.globalAlpha = 1; ctx.lineCap = 'butt';
}
// ------------------------------------------------------------------ traceroute overlay
function tracePoints(tr) {
  const pts = [{ ll: S.home, hop: null }];
  for (const h of tr.hops) if (h.geo && h.geo.lat != null) pts.push({ ll: [h.geo.lon, h.geo.lat], hop: h });
  const tgt = S.hosts.get(tr.ip);
  if (tgt && tgt.ll && (!pts.length || pts[pts.length - 1].hop?.ip !== tr.ip)) pts.push({ ll: tgt.ll, hop: { ip: tr.ip, ttl: '★' } });
  return pts;
}
function drawKeptTraces(k) {
  const sel = S.sel?.type === 'host' ? S.sel.ip : null;
  for (const ip of S.keep) {
    const tr = S.traces.get(ip);
    if (ip === sel || !tr || !tr.hops || !tr.hops.length) continue;
    const pts = tracePoints(tr);
    ctx.lineWidth = 1 / k;
    for (let i = 1; i < pts.length; i++) {
      const asn = pts[i].hop?.asn, st = traceSegStyle(pts[i - 1].hop, pts[i].hop, k);
      ctx.strokeStyle = asn ? hashHue(asn) : '#e2e8f0';
      ctx.globalAlpha = st.alpha * 0.55; ctx.setLineDash(st.dash); strokeArc(pts[i - 1].ll, pts[i].ll, 20); ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;
  }
}
function drawTrace(now, k) {
  drawKeptTraces(k);
  if (!S.sel || S.sel.type !== 'host') return;
  const tr = S.traces.get(S.sel.ip);
  if (!tr || !tr.hops || !tr.hops.length) return;
  const pts = tracePoints(tr);
  ctx.lineWidth = 2 / k;
  for (let i = 1; i < pts.length; i++) {
    const asn = pts[i].hop?.asn;
    ctx.strokeStyle = asn ? hashHue(asn) : '#e2e8f0';
    const st = traceSegStyle(pts[i - 1].hop, pts[i].hop, k);   // a hop that is only a GeoIP guess draws dim
    ctx.globalAlpha = st.alpha; ctx.setLineDash(st.dash); strokeArc(pts[i - 1].ll, pts[i].ll, 20); ctx.setLineDash([]); ctx.globalAlpha = 1;
  }
  ctx.font = `${10 / k}px -apple-system, sans-serif`; ctx.textBaseline = 'middle';
  for (const p of pts) {
    if (!p.hop) continue;
    const s = pt(p.ll); if (!s) continue;
    const col = p.hop.asn ? hashHue(p.hop.asn) : '#e2e8f0';
    ctx.beginPath(); ctx.arc(s[0], s[1], 3 / zs(k), 0, 7);
    if (hopIsGuess(p.hop)) { ctx.strokeStyle = col; ctx.lineWidth = 1.2 / k; ctx.stroke(); }   // hollow = GeoIP guess
    else { ctx.fillStyle = col; ctx.fill(); }
    const lab = (p.hop.as_change || p.hop.ttl === 1 ? `${p.hop.ttl} AS${p.hop.asn || '?'}` : String(p.hop.ttl)) + (p.hop.ix ? ` · IX ${p.hop.ix.name}` : '');
    ctx.fillStyle = '#e2e8f0'; ctx.fillText(lab, s[0] + 6 / k, s[1] - 6 / k);
  }
}

// ------------------------------------------------------------------ interaction
const zoom = d3.zoom().scaleExtent([0.4, 2000])
  .filter((e) => !e.shiftKey && !S.dragNode && (e.type !== 'mousedown' || e.button === 0))
  .on('zoom', (e) => {
    S.lastInteract = performance.now();
    const key = sceneKey();
    if (key === 'globe') {
      const prev = S.zt.globe;
      if (e.transform.k !== prev.k) S.gz = Math.max(0.6, Math.min(2000, e.transform.k));
      else {
        const deg = 180 / (Math.PI * ortho.scale());
        S.rot[0] += (e.transform.x - prev.x) * deg * 1.2;
        S.rot[1] = Math.max(-85, Math.min(85, S.rot[1] - (e.transform.y - prev.y) * deg * 1.2));
      }
    }
    S.zt[key] = e.transform;
  });
d3.select(cv).call(zoom).on('dblclick.zoom', null);

// Every node whose dot lies under the pointer: destinations and the routers of traceroute hop dots. Dots stack when
// places are close or the map is zoomed out, so one click lists them all instead of picking one.
function nodesAt(mx, my) {
  const out = { hosts: [], routers: [] };
  if (sceneKey() === 'home') return out;
  const z = sceneKey() === 'flat' ? S.zt.flat : null;
  const [wx, wy] = z ? z.invert([mx, my]) : [mx, my];
  const tol = hitPx(z ? z.k : 1) / (z ? z.k : 1), cut = idleCut();
  for (const h of S.hosts.values()) {
    if (!visibleRemote(h, cut)) continue;
    const p = pt(h.ll);
    if (p && Math.hypot(wx - p[0], wy - p[1]) < tol) out.hosts.push(h);
  }
  out.hosts.sort((a, b) => (b.seen || 0) - (a.seen || 0) || b.act - a.act);   // the ones heard from most recently first
  if (S.follow) {
    const seen = new Set(out.hosts.map((h) => h.ip));
    for (const d of S.hopDots.values()) {
      const p = pt(d.ll);
      if (!p || Math.hypot(wx - p[0], wy - p[1]) >= tol) continue;
      // a router was probably hit when a host whose saved route crosses it was heard from: its last-seen is theirs
      let last = 0, traced = 0;
      for (const ip of d.dests) { last = Math.max(last, S.hosts.get(ip)?.seen || 0); traced = Math.max(traced, S.routes.get(ip)?.at || 0); }
      for (const r of d.routers.values()) if (!seen.has(r.ip) && !r.dest) { seen.add(r.ip); out.routers.push({ ...r, lastSeen: last, tracedAt: traced }); }
    }
    out.routers.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0) || (a.ttl || 0) - (b.ttl || 0));
  }
  return out;
}
// The saved traceroute under a world point, same sampling as the drawing; routes sharing the stretch come back as `group`.
// The projected samples of every route are kept until the routes, the places or the view change: rebuilding ~700
// polylines on every mousemove cost several ms and a pile of garbage each time.
let hitPolys = null, hitSig = '', hitAt = 0;
function routePolys() {
  let ok = 0;
  for (const [ip] of S.routes) if (!S.hosts.has(ip) || routeHostOk(S.hosts.get(ip))) ok++;
  const a = S.globe ? ortho([10, 20]) : flat([10, 20]), b = S.globe ? ortho([-80, 40]) : flat([-80, 40]);
  const sig = [S.routesGen, ok, S.hosts.size, S.globe, S.rot[0], S.rot[1], a[0], a[1], b[0], b[1], S.home[0], S.home[1]].join('|');
  const now = performance.now();
  if (hitPolys && sig === hitSig && now - hitAt < 3000) return hitPolys;   // 3 s at most: a host's dot may have moved
  const polys = [];
  for (const [ip, v] of S.routes) {
    const h = S.hosts.get(ip);
    if (h && !routeHostOk(h)) continue;
    const pts = routePts(ip, v), out = [];
    for (let i = 1; i < pts.length; i++) for (let j = i === 1 ? 0 : 1; j <= 6; j++) out.push(arcPoint(pts[i - 1], pts[i], j / 6));
    polys.push({ ip, pts: out, seen: 0 });
  }
  hitSig = sig; hitAt = now; return (hitPolys = polys);
}
function routeHit(wx, wy, tol) {
  if (!S.follow || !S.routes.size) return null;
  const polys = routePolys();
  for (const p of polys) p.seen = S.hosts.get(p.ip)?.seen || 0;
  const r = routesNear(polys, wx, wy, tol, tol / 4);
  if (!r) return null;
  const live = r.group.map((h) => h.ip).filter((ip) => S.hosts.has(ip));   // a host that aged out has nothing to list or select
  return { type: 'route', ip: live[0] || r.best.ip, group: live.length ? live : [r.best.ip] };
}
function routeTip(ip, n) {
  const v = S.routes.get(ip), h = S.hosts.get(ip);
  if (!v) return '';
  const routers = new Set();
  for (const g of v.hops || []) for (const x of g || []) if (x && x.ip && x.ip !== ip) routers.add(x.ip);
  const inward = !!h && h.inb > (h.outb || 0), asn = h?.asn?.asn ? `AS${esc(h.asn.asn)} ${esc(h.asn.name || '')}` : '';
  return `<b>${esc(h ? label(h) : ip)}</b> · route${n > 1 ? ` <span class="ip">(+${n - 1} more share this stretch)</span>` : ''}<br>` +
    (asn ? `<span class="ip">${asn}</span><br>` : '') +
    `<span class="ip">${(v.hops || []).length} hops · ${routers.size} router${routers.size === 1 ? '' : 's'} · ${inward ? 'inbound' : 'outbound'}` +
    `${v.at ? ' · traced ' + esc(agoShort(Date.now() / 1000 - v.at)) : ''}</span>${n > 1 ? '<br><span class="ip">click to list them</span>' : ''}`;
}
function hitTest(mx, my) {
  const scene = sceneKey();
  if (scene !== 'home') {
    const z = scene === 'flat' ? S.zt.flat : null;
    const [wx, wy] = z ? z.invert([mx, my]) : [mx, my];
    const k = z ? z.k : 1, tol = hitPx(k) / k;
    const hp = pt(S.home), homeD = hp ? Math.hypot(wx - hp[0], wy - hp[1]) : Infinity;
    let best = null, bd = tol;
    const cut = idleCut();
    rebuildClusters(cut);
    for (const h of S.hosts.values()) {
      if (!visibleRemote(h, cut)) continue;
      const p = pt(h.ll); if (!p) continue;
      const d = Math.hypot(wx - p[0], wy - p[1]);
      if (d < bd) { bd = d; best = h; }
    }
    if (homeD < tol * 1.3 && homeD <= bd) return { type: 'home' };   // nearest wins: CDN/edge dots sit close to home
    if (best) {
      const c = clusterOf(best);
      return c && c.length > 1 ? { type: 'cluster', key: best.bkey, n: c.length } : { type: 'host', ip: best.ip };
    }
    if (S.follow) {
      let bh = null; bd = tol;
      for (const d of S.hopDots.values()) {
        const p = pt(d.ll); if (!p) continue;
        const dd = Math.hypot(wx - p[0], wy - p[1]);
        if (dd < bd) { bd = dd; bh = d; }
      }
      if (bh) return { type: 'hop', key: bh.key };
    }
    const ih = infraHit(wx, wy, tol * 0.8, z ? k : S.gz);
    if (ih) return ih;
    const rh = routeHit(wx, wy, Math.max(7, hitPx(k) * 0.6) / k);
    if (rh) return rh;
    let bl = null; bd = 5 / k;
    for (const l of S.links.values()) {
      if (l.act < 0.05) continue;
      const r = linkVisible(l); if (!r) continue;
      let prev = null;
      for (let i = 0; i <= 16; i++) {
        const p = arcPoint(S.home, r.ll, i / 16);
        if (prev && p[2] && prev[2]) { const d = segDist(wx, wy, prev[0], prev[1], p[0], p[1]); if (d < bd) { bd = d; bl = l; } }
        prev = p;
      }
    }
    return bl ? { type: 'flow', a: bl.a, b: bl.b } : trunkHit(wx, wy, 6 / k) || backboneHit(wx, wy, 5 / k);
  }
  const z = S.zt.home, [wx, wy] = z.invert([mx, my]);
  let best = null, bd = 20 / Math.max(1, z.k) + 6;
  for (const d of [...S.devices.values(), internetNode, ...S.ispNodes]) {
    const dd = Math.hypot(wx - d.x, wy - d.y);
    if (dd < bd) { bd = dd; best = d; }
  }
  if (best === internetNode) return { type: 'internet' };
  if (best && best.kind !== undefined && S.ispNodes.includes(best)) return { type: 'ispnode', id: best.key };
  if (best && best.kind === 'switch') return { type: 'switch', dev: best.key };
  if (best) return { type: 'host', ip: best.primary, ips: best.ips, dev: best.key };
  let bl = null; bd = 6 / z.k;
  for (const l of S.devLinks.values()) {
    if (!l.pair) continue;
    const d = segDist(wx, wy, l.source.x, l.source.y, l.target.x, l.target.y);
    if (d < bd) { bd = d; bl = l; }
  }
  if (bl) { const [a, b] = bl.pair[0] < bl.pair[1] ? bl.pair : [bl.pair[1], bl.pair[0]]; return { type: 'flow', a, b }; }
  return null;
}

let downAt = null;
cv.addEventListener('pointerdown', (e) => {
  downAt = [e.clientX, e.clientY]; S.lastInteract = performance.now();
  if (S.view !== 'home' || e.button !== 0 || e.shiftKey) return;
  const z = S.zt.home, [wx, wy] = z.invert([e.clientX, e.clientY]);   // a node of the force graph (not the pinned gateway or Internet) can be dragged
  let best = null, bd = 16 / Math.max(1, z.k);
  for (const d of [...S.devices.values(), ...S.ispNodes]) {
    if (d.x == null || d.kind === 'gateway') continue;
    const dd = Math.hypot(wx - d.x, wy - d.y);
    if (dd < bd) { bd = dd; best = d; }
  }
  if (best) S.dragNode = best;
});
addEventListener('pointermove', (e) => {
  const d = S.dragNode;
  if (!d || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) < 4) return;
  const [wx, wy] = S.zt.home.invert([e.clientX, e.clientY]);
  d.fx = wx; d.fy = wy; sim.alphaTarget(0.2);
});
addEventListener('pointerup', () => {
  const d = S.dragNode;
  if (!d) return;
  S.dragNode = null; sim.alphaTarget(0);
  if (d.fx != null && downAt) d.fx = d.fy = null;   // let go: it settles where it was dropped
});
cv.addEventListener('click', (e) => {
  if (downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
  if (e.shiftKey && S.view === 'global') {
    const scene = sceneKey();
    const ll = scene === 'globe' ? ortho.invert([e.clientX, e.clientY]) : flat.invert(S.zt.flat.invert([e.clientX, e.clientY]));
    if (ll && isFinite(ll[0])) {
      setHome(ll, 'set by you', true);
    }
    return;
  }
  const hit = hitTest(e.clientX, e.clientY);
  if (!hit) return select(null);
  if (hit.type === 'host' || hit.type === 'cluster' || hit.type === 'hop') {
    const all = nodesAt(e.clientX, e.clientY);
    if (all.hosts.length + all.routers.length > 1)
      return select({ type: 'place', key: 'at:' + all.hosts.concat(all.routers).map((n) => n.ip).join(','), ips: all.hosts.map((h) => h.ip), routers: all.routers });
  }
  if (hit.type === 'cluster') return select({ type: 'place', key: hit.key, ips: (clusters.get(hit.key) || []).slice().sort((a, b) => b.act - a.act).map((h) => h.ip) });
  if (hit.type === 'home') {
    const selfDev = S.devices.get('self');
    return select(selfDev ? { type: 'host', ip: selfDev.primary, ips: selfDev.ips, dev: 'self' } : null);
  }
  if (hit.type === 'internet') return showHandoffs();
  if (hit.type === 'ispnode') return clickIspNode(hit.id);
  if (hit.type === 'switch') return showSwitch(S.devices.get(hit.dev));
  if (hit.type === 'hop') return showHop(hit.key);
  if (hit.type === 'route') {
    if (hit.group.length > 1) return select({ type: 'routes', key: 'routes:' + hit.group.join(','), ips: hit.group, title: `${hit.group.length} routes share this stretch`,
      stretch: sharedStretch(hit.group.map((ip) => routePts(ip, S.routes.get(ip)))) });
    return select({ type: 'host', ip: hit.ip });
  }
  if (hit.near && hit.near.length > 1) return showInfraGroup(hit.near);
  if (hit.type === 'ix' || hit.type === 'fac') return showInfraItem(hit);
  if (hit.type === 'landing') return showLanding(hit);
  if (hit.type === 'backbone') return showBackbone(hit.key);
  select(hit);
});
cv.addEventListener('mousemove', (e) => {
  const hit = hitTest(e.clientX, e.clientY);
  cv.classList.toggle('hot', !!hit);
  const tip = $('#tip');
  const hot = hit?.type === 'route' ? hit.group.slice(0, 1) : [];   // the one the click would pick, not the whole bundle
  if (hot.length !== S.hotRoutes.size || hot.some((ip) => !S.hotRoutes.has(ip))) S.hotRoutes = new Set(hot);
  if (!hit) { tip.style.display = 'none'; return; }
  let html = '';
  if (hit.type === 'route') html = routeTip(hit.ip, hit.group.length);
  else
  if (hit.type === 'host') {
    const h = S.hosts.get(hit.ip), dev = hit.dev && S.devices.get(hit.dev);
    const g = h?.geo, geo = g && (g.city || g.country) ? ' · ' + esc([g.city, g.country].filter(Boolean).join(', ')) : '';
    const asn = h?.asn ? `<br><span class="ip">AS${esc(h.asn.asn)} ${esc(h.asn.name || '')}</span>` : '';
    const inb = h?.inb ? `<br><span class="scan">${h.inb.toLocaleString()} inbound packets</span>` : '';
    const where = h && isRemote(h) ? `<br><span class="ip">📍 ${esc(locTag(h)[1])}</span>` : '';
    const dh = dev ? dev.ips.map((ip) => S.hosts.get(ip)).filter(Boolean) : h ? [h] : [];   // a device's addresses: any one may carry the MAC or vendor
    const mk = h && !isRemote(h) && !dh.some((x) => x.vendor) ? makerNote((dh.find((x) => x.mac) || {}).mac, '') : '';
    const maker = mk ? `<br><span class="ip">${makerHtml((dh.find((x) => x.mac) || {}).mac, '', esc)}</span>` : '';
    html = `<b>${esc(dev ? dev.label : label(h))}</b>${geo}<br><span class="ip">${esc(hit.ip)}</span>${asn}${where}${maker}${inb}`;
  } else if (hit.type === 'flow') {
    const l = S.links.get(hit.a + '|' + hit.b);
    html = `<b>${esc(label(S.hosts.get(hit.a)))}</b> ⇄ <b>${esc(label(S.hosts.get(hit.b)))}</b>` +
      (l && l.name ? `<br><span class="ip">for ${esc(l.name)}</span>` : '');
  }
  else if (hit.type === 'hop') {
    const d = S.hopDots.get(hit.key);
    if (d) {
      const rs = [...d.routers.values()];
      html = `<b>${esc(hopDotLabel(d))}</b> · traceroute hop<br>` + rs.slice(0, 3).map((r) =>
        `<span class="ip">${esc(r.name || r.ip)}${r.asn ? ' · AS' + esc(r.asn) : ''}</span>`).join('<br>') +
        `<br><span class="ip">📍 ${esc([...new Set(rs.map((r) => (r.how || [])[0] || 'GeoIP'))].join(' · '))}</span>` +
        (hopDotNote(rs) ? `<br><span class="ip guess">${esc(hopDotNote(rs))}</span>` : '') +
        `<br><span class="ip">on the path to ${d.dests.size} host${d.dests.size === 1 ? '' : 's'}</span>`;
    }
  }
  else if (hit.type === 'cluster') {
    const c = clusters.get(hit.key) || [];
    html = `<b>${c.length} hosts here</b> · click to list them<br>` +
      c.slice().sort((a, b) => b.act - a.act).slice(0, 6).map((h) => `<span class="ip">${esc(label(h))}</span>`).join('<br>') +
      (c.length > 6 ? `<br><span class="ip">…and ${c.length - 6} more</span>` : '');
  }
  else if (hit.type === 'ix' || hit.type === 'fac') {
    const x = (hit.type === 'ix' ? S.infra.ixps : S.infra.facilities)[hit.i];
    html = `<b>${esc(x.name)}</b><br><span class="ip">${hit.type === 'ix' ? 'internet exchange' : 'interconnection facility'} · ` +
      `${esc(x.city)} · ${x.nets.toLocaleString()} networks</span>`;
  }
  else if (hit.type === 'landing') {
    const l = S.infra.landings[hit.i];
    html = `<b>${esc(l.name)}</b><br><span class="ip">cable landing area · ${l.cables.length} cable${l.cables.length === 1 ? '' : 's'} (approximate) · click for the list</span>`;
  }
  else if (hit.type === 'backbone') {
    const e = S.bbEdges.get(hit.key);
    if (e) html = `<b>${esc(e.as_name || 'AS' + e.asn)}</b> · seen link<br><span class="ip">AS${esc(e.asn)} · ${e.n} route${e.n === 1 ? '' : 's'} · inferred from traceroutes · click for details</span>`;
  }
  else if (hit.type === 'ispnode') {
    const n = S.ispNodes.find((x) => x.key === hit.id);
    const rt = `${n?.dests.size} route${n?.dests.size === 1 ? '' : 's'}`;
    if (n?.kind === 'run') html = `<b>${esc(n.label)}</b> · one path through your ISP<br><span class="ip">${esc(n.sub)} · TTL ${n.ttls[0]}–${n.ttls[n.ttls.length - 1]} · ${rt} · click to show them</span>`;
    else if (n?.kind === 'handoff') html = `<b>handed off to ${esc(n.handoff)}</b><br><span class="ip">${rt} · where traffic leaves your ISP (a guess from the network's type) · click to choose one</span>`;
    else if (n) html = `<b>${esc(n.name || n.ip || n.label)}</b>${n.name && n.ip ? ' · <span class="ip">' + esc(n.ip) + '</span>' : ''}<br>` +
      `<span class="ip">${esc(n.as_name || (n.asn ? 'AS' + n.asn : ''))}${n.city ? ' · ' + esc(n.city) : ''} · ${n.ttls.length ? 'TTL ' + n.ttls.join(', ') : 'TTL unknown'} · ${rt} · click to choose one</span>`;
  }
  else if (hit.type === 'home') html = '<b>Home</b> — click for this machine';
  else if (hit.type === 'internet') html = '<b>Internet</b> — click to see where traffic leaves your ISP';
  tip.innerHTML = html; tip.style.display = 'block';
  tip.style.left = Math.min(innerWidth - 280, e.clientX + 14) + 'px'; tip.style.top = (e.clientY + 14) + 'px';
});
cv.addEventListener('mouseleave', () => { $('#tip').style.display = 'none'; S.hotRoutes = new Set(); });

function applyZoom() { d3.select(cv).call(zoom.transform, S.zt[sceneKey()]); }
function switchView(v) {
  S.view = v; save('view', v);
  S.proj.length = 0; S.flashes.length = 0;
  document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  $('#globe').style.display = v === 'global' ? '' : 'none';
  applyZoom(); updateHint();
}
function toggleGlobe() {
  S.globe = !S.globe; save('globe', S.globe);
  S.proj.length = 0; S.flashes.length = 0;
  $('#globe').classList.toggle('on', S.globe);
  $('#globe').textContent = S.globe ? '🌐 Globe' : '▭ Flat';
  applyZoom(); updateHint();
}
function setMode(m) { S.mode = m; save('mode', m); $('#color').value = m; buildLegend(); }
function toggleInbound() { S.inboundOnly = !S.inboundOnly; save('inbound', S.inboundOnly); $('#inbound').classList.toggle('on', S.inboundOnly); S.proj.length = 0; }
function updateUnplaced() {
  let n = 0;
  for (const h of S.hosts.values()) if (isRemote(h) && h.unknown) n++;
  const b = $('#approx');
  b.textContent = `◌ ${n} unknown`;
  b.title = `${n} host(s) with no known place (unplaced, edge or anycast): not drawn on the map, and never pinged. Click to list them (u).`;
  b.hidden = !n;
}
// Hosts whose place is unknown. They are not drawn and nothing probes them: this only lists what pewpew has seen.
function showUnknown() {
  const hs = [...S.hosts.values()].filter((h) => isRemote(h) && h.unknown).sort((a, b) => b.act - a.act || b.last - a.last);
  unselect();
  panelView(() => showUnknown());
  S.sel = { type: 'unknown' };
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = panelHtml({
    title: `${hs.length} unknown location${hs.length === 1 ? '' : 's'}`, tag: 'not drawn', sub: 'unplaced hosts, and edge or anycast boxes with no place of their own',
    sections: [
      { table: { head: ['host', 'network', 'why unknown'], rows: hs.slice(0, 300).map((h) => ({
        cls: 'go', attrs: ` data-node="${esc(h.ip)}"`,
        cells: [`${esc(label(h))}${label(h) !== h.ip ? `<div class="ip">${esc(h.ip)}</div>` : ''}`,
          `${h.asn?.asn ? 'AS' + esc(h.asn.asn) + ' ' : ''}${esc(h.asn?.name || '')}`,
          esc((h.plHow || [])[0] || (h.geo?.country || h.geo?.cc ? 'country only (' + (h.geo.country || h.geo.cc) + ')' : 'no GeoIP answer'))] })) } },
      hs.length > 300 ? { note: `Showing the busiest 300 of ${hs.length}.` } : null,
      { note: 'Click a host for its details. Nothing here is pinged or traced for the sake of this list.' }] }, esc);
}
setInterval(updateUnplaced, 2000);
function setFade(v) {
  S.fade = v; save('fade', v);
  $('#fade').classList.toggle('on', v);
  $('#fade').textContent = v ? '◐ Fade idle' : '● Keep bright';
}
function togglePause() { S.paused = !S.paused; $('#pause').classList.toggle('on', S.paused); $('#pause').textContent = S.paused ? '▶' : '❚❚'; }
document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
// Display settings live in a popover behind the gear; every control keeps its id and handler.
function setSettings(open) { $('#settings').hidden = !open; $('#gear').classList.toggle('on', open); $('#gear').setAttribute('aria-expanded', open); }
// The home button: fly to where home is on the map and open home's own panel.
function goHome() {
  const selfDev = S.devices.get('self');
  if (S.home) flyTo(S.home);
  if (selfDev) select({ type: 'host', ip: selfDev.primary, ips: selfDev.ips, dev: 'self' });
}
$('#gohome').addEventListener('click', goHome);
$('#gear').addEventListener('click', (e) => { e.stopPropagation(); setSettings($('#settings').hidden); });
document.addEventListener('click', (e) => { if (!$('#settings').hidden && !e.target.closest('#settings')) setSettings(false); });
$('#globe').addEventListener('click', toggleGlobe);
$('#color').addEventListener('change', (e) => setMode(e.target.value));
// How often a path with live traffic is traced again: the server owns it; this page remembers the choice and re-sends it.
$('#retrace').addEventListener('change', (e) => { save('retrace', +e.target.value); api(`/api/autotrace?active_refresh_min=${+e.target.value}`).catch(() => {}); });
$('#refreshall').addEventListener('change', (e) => { save('refreshall', +e.target.value); api(`/api/autotrace?refresh_min=${+e.target.value}`).catch(() => {}); });
(async () => {
  const want = store('retrace', null), all = store('refreshall', null);
  const q = [want == null ? '' : `active_refresh_min=${+want}`, all == null ? '' : `refresh_min=${+all}`].filter(Boolean).join('&');
  try {
    const a = await api('/api/autotrace' + (q ? '?' + q : ''));
    if (a && a.active_refresh_min != null) $('#retrace').value = String(a.active_refresh_min);
    if (a && a.refresh_min != null) $('#refreshall').value = String(a.refresh_min);
  } catch { /* auto-trace is off */ }
})();
$('#inbound').addEventListener('click', toggleInbound);
$('#fade').addEventListener('click', () => setFade(!S.fade));
$('#infra').addEventListener('click', () => setInfra(!S.showInfra));
$('#backbone').addEventListener('click', () => setBackbone(!S.showBackbone));
$('#trunks').addEventListener('click', () => setTrunks(!S.showTrunks));
$('#trunk-list').addEventListener('click', () => showTrunks());
$('#bundles').addEventListener('click', () => showBundles());
$('#approx').addEventListener('click', showUnknown);
$('#pause').addEventListener('click', togglePause);
$('#close').addEventListener('click', () => select(null));
$('#back').addEventListener('click', panelBack);
$('#traceq').addEventListener('click', showTraceQueue);
document.addEventListener('keydown', (e) => {
  if (['INPUT', 'SELECT'].includes(e.target.tagName)) return;
  const keys = Object.keys(MODES);
  if (e.key === '1' || e.key === 'h') switchView('home');
  else if (e.key === '2' || e.key === 'g') switchView('global');
  else if (e.key === '3' || e.key === 'f') { if (S.view !== 'global') switchView('global'); toggleGlobe(); }
  else if (e.key === 'c') setMode(keys[(keys.indexOf(S.mode) + 1) % keys.length]);
  else if (e.key === 'i') toggleInbound();
  else if (e.key === 'a') S.spin = !S.spin;
  else if (e.key === 'd') setFade(!S.fade);
  else if (e.key === 'n') setInfra(!S.showInfra);
  else if (e.key === 'b') setBackbone(!S.showBackbone);
  else if (e.key === 't') setTrunks(!S.showTrunks);
  else if (e.key === 'u') showUnknown();
  else if (e.key === 'l') locateHome(true);
  else if (e.key === 'r') { S.follow = !S.follow; save('follow', S.follow); S.proj.length = 0; }
  else if (e.key === ' ') { e.preventDefault(); togglePause(); }
  else if (e.key === ',') setSettings($('#settings').hidden);
  else if (e.key === 'Escape') { if (!$('#settings').hidden) setSettings(false); else select(null); }
  else if (e.key === 'Backspace' && !$('#panel').hidden) { e.preventDefault(); panelBack(); }
  else if (e.key === '0') { S.gz = 1; d3.select(cv).transition().duration(400).call(zoom.transform, d3.zoomIdentity); }
});
function buildLegend() {
  const el = $('#legend'); el.innerHTML = '';
  const hidden = new Set(S.hidden[S.mode] || []);
  for (const [k, [c, l]] of Object.entries(MODES[S.mode].classes)) {
    const s = document.createElement('span');
    s.innerHTML = `<i style="background:${c};box-shadow:0 0 6px ${c}"></i>${esc(l)}`;
    s.classList.toggle('off', hidden.has(k));
    s.onclick = () => {
      hidden.has(k) ? hidden.delete(k) : hidden.add(k);
      S.hidden[S.mode] = [...hidden]; save('hidden2', S.hidden);
      s.classList.toggle('off', hidden.has(k));
    };
    el.appendChild(s);
  }
}
function updateHint() {
  $('#hint').innerHTML = S.view === 'global'
    ? `drag to ${S.globe ? 'spin' : 'pan'} · scroll to zoom · click a dot or arc · <b>shift-click</b> to ${S.homeSet ? 'move' : 'set'} home · l locate me · 1/2/3 views · c colours · i inbound · r routes · 0 reset`
    : 'drag to pan · click a device or link · click ☁ for where traffic leaves your ISP · 1/2/3 views · c colours · i inbound · 0 reset';
  if (S.view === 'global' && S.showInfra && S.infra?.cables.length) $('#hint').innerHTML += `<br><span class="credit">${esc(S.infra.attribution)}</span>`;
}

// ------------------------------------------------------------------ detail panel
let panelTimer = null, panelReq = 0;
const panelNav = createPanelNav();
function panelView(reopen) {
  panelNav.view(reopen, !$('#panel').hidden);
  $('#back').hidden = !panelNav.stack.length;
}
function panelBack() {
  if (panelNav.goBack()) $('#back').hidden = !panelNav.stack.length;
}
function unselect() { S.sel = null; S.hi = null; S.stretch = null; S.hotRoutes = new Set(); S.litRoutes = new Set(); clearInterval(panelTimer); }   // clear the selection, keep the panel up
function select(sel) {
  S.sel = sel; S.hi = null; S.stretch = null; S.hotRoutes = new Set(); S.litRoutes = new Set();
  $('#panel-body').classList.remove('pinned');
  clearInterval(panelTimer);
  if (!sel) { $('#panel').hidden = true; panelNav.reset(); return; }
  panelView(() => select(sel));
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = '<div class="empty">loading…</div>';
  if (sel.type === 'host') loadExtras(sel.ip);
  if (sel.type === 'routes') { renderRoutes(sel); panelTimer = setInterval(() => { if (!S.paused) renderRoutes(sel); }, 5000); return; }
  if (sel.type === 'place') { renderPlace(sel); panelTimer = setInterval(() => { if (!S.paused) renderPlace(sel); }, 1000); return; }
  refreshPanel();
  panelTimer = setInterval(() => { if (!S.paused) refreshPanel(); }, 1000);
}
function loadExtras(ip) {
  const h = S.hosts.get(ip);
  loadThrough(ip);   // asks nothing when no saved path crosses it
  if ((!h || isRemote(h)) && S.caps.online && !S.ipinfo.has(ip)) {
    S.ipinfo.set(ip, { loading: true });
    api(`/api/ipinfo?ip=${encodeURIComponent(ip)}`).then((d) => S.ipinfo.set(ip, d)).catch(() => S.ipinfo.delete(ip));
  }
  if (!S.traces.has(ip)) api(`/api/trace?ip=${encodeURIComponent(ip)}${homeQuery(S.homeSet, S.home)}`).then((t) => { if (t.status !== 'none') S.traces.set(ip, t); });
  keepTrace(ip);
}
// A trace you looked at stays drawn, faintly, after you click away. The last KEEP_TRACES hosts are remembered (and
// their traces fetched again after a reload).
const KEEP_TRACES = 40;
function keepTrace(ip) {
  if (!isRemote(S.hosts.get(ip) || { kind: 'remote' })) return;
  S.keep = [ip, ...S.keep.filter((x) => x !== ip)].slice(0, KEEP_TRACES);
  save('keep', S.keep);
}
function loadKept() {
  for (const ip of S.keep) if (!S.traces.has(ip)) api(`/api/trace?ip=${encodeURIComponent(ip)}${homeQuery(S.homeSet, S.home)}`).then((t) => { if (t.status !== 'none') S.traces.set(ip, t); }).catch(() => {});
}
async function refreshPanel() {
  const sel = S.sel; if (!sel) return;
  const id = ++panelReq;
  const url = sel.type === 'host' ? `/api/host?ip=${encodeURIComponent(sel.ip)}` : `/api/flow?a=${encodeURIComponent(sel.a)}&b=${encodeURIComponent(sel.b)}`;
  let d;
  try { d = await (await fetch(url, { signal: AbortSignal.timeout(8000) })).json(); } catch {
    // keep a panel that already has data; replace a bare "loading…" with why (the 1 s refresh keeps retrying)
    const empty = $('#panel-body .empty');
    if (id === panelReq && S.sel === sel && empty && empty.textContent.startsWith('loading')) {
      empty.textContent = "loading… pewpew isn't answering yet (slow lookups or a flaky connection); retrying";
    }
    return;
  }
  const tr = sel.type === 'host' ? S.traces.get(sel.ip) : null;
  if (tr && tr.status === 'running') { try { S.traces.set(sel.ip, await api(`/api/trace?ip=${encodeURIComponent(sel.ip)}${homeQuery(S.homeSet, S.home)}`)); } catch { /* keep last */ } }
  if (id !== panelReq || S.sel !== sel) return;
  if (d.error) { $('#panel-body').innerHTML = `<div class="empty">${esc(d.error)} (it may have aged out)</div>`; return; }
  const scroll = $('#panel').scrollTop;
  if (sel.type === 'host') { sel.peers = new Set(d.peers.map((p) => p[0])); renderHost(d, sel); } else renderFlow(d);
  $('#panel').scrollTop = scroll;
}
function bars(rows, fmt, cls = '', key = (r) => r[0], lab = (r) => r[0]) {
  if (!rows.length) return '<div class="empty">none yet</div>';
  const max = Math.max(...rows.map((r) => r[1]));
  return '<div class="bars">' + rows.map((r) => `<div class="${cls}" ${cls === 'peer' ? 'data-node' : 'data-ip'}="${esc(key(r))}"><span class="lbl" title="${esc(lab(r))}">${esc(lab(r))}</span>` +
    `<span class="b" style="width:${(100 * r[1] / max).toFixed(1)}%"></span><span class="n">${fmt(r[1])}</span></div>`).join('') + '</div>';
}
function stack(obj, keys, fmt = fmtB) {
  const total = Object.values(obj || {}).reduce((a, b) => a + b, 0);
  if (!total) return '<div class="empty">none yet</div>';
  const parts = keys.filter(([k]) => obj[k]);
  return `<div class="stack">${parts.map(([k, c]) => `<i style="width:${(100 * obj[k] / total).toFixed(2)}%;background:${c}" title="${k}"></i>`).join('')}</div>` +
    `<div class="keys">${parts.map(([k, c, l]) => `<span><b style="background:${c}"></b>${l} ${Math.round(100 * obj[k] / total)}% · ${fmt(obj[k])}</span>`).join('')}</div>`;
}
function pktTable(rows, me) {
  if (!rows.length) return '<div class="empty">no packets yet</div>';
  return '<table class="pk">' + rows.slice(0, 60).map(([ts, s, d, proto, len, sp, dp, info, enc, err, errk, dir]) => {
    const out = me ? me.includes(s) : null;
    const arrow = dir === 'scan' ? '<span class="scan">⇲</span>' : me ? (out ? '<span class="out">↑</span>' : '<span class="in">↓</span>') : '';
    const peer = me ? (out ? d : s) : `${s} → ${d}`;
    const t = new Date(ts * 1000).toTimeString().slice(0, 8);
    const lock = enc === 'enc' ? '🔒' : enc === 'plain' ? '⚠︎' : '';
    return `<tr class="e${err || 0}"><td>${t}</td><td>${arrow}</td><td>${esc(proto)} ${lock}</td><td>${len}</td><td class="info">${esc(me ? label(S.hosts.get(peer)) || peer : peer)}${errk ? ' · <b>' + esc(errk) + '</b>' : ''}<br>${esc(info)}</td></tr>`;
  }).join('') + '</table>';
}

// pewpath.describe_ip facts (/api/host `probable`): one short line each, evidence on hover; every one is a hint
// [text, evidence] of the major provider or cloud an address belongs to, or the network that announces it.
function providerOf(d, ixName) {
  const p = d.probable || {}, cl = p.cloud?.value, asn = d.asn;
  const ex = p.exchange?.value && !Array.isArray(p.exchange.value) ? p.exchange.value : ixName ? { name: ixName } : null;
  if (ex) {   // an exchange address: the block is the exchange's, the router is a member's
    return ex.member_asn ? [`AS${ex.member_asn} ${ex.member_name || ''}`.trim(), `PeeringDB lists this address as that network's port on ${ex.name}`, 'port of']
      : 'city' in ex || 'cc' in ex ? ['not listed', `on ${ex.name}'s peering network; PeeringDB names no member for this address`, 'port of']
      : ['unknown', `on ${ex.name}'s peering network; member list not loaded`, 'port of'];
  }
  const edgeCloud = !!cl && (String(cl.region || '').toUpperCase() === 'GLOBAL' || String(cl.service || '').toUpperCase() === 'CLOUDFRONT');   // a CDN edge, not a region
  if (cl) return [edgeCloud ? `${cl.provider_name} · ${cl.service} edge` : [cl.provider_name, cl.service, cl.region].filter(Boolean).join(' · '), (p.cloud.how || []).join('; ')];
  if (p.provider?.value) return [p.provider.value, (p.provider.how || []).join('; ')];
  return asn?.asn ? [`AS${asn.asn} ${asn.name || ''}`.trim(), 'the network that announces it'] : ['', ''];
}
// One reply time per saved path that crosses this address.
function rttsThrough(ip) {
  const out = [];
  for (const v of S.routes.values()) {
    const hop = (v.hops || []).flat().find((h) => h && h.ip === ip && h.rtt != null);
    if (hop) out.push(hop.rtt);
  }
  return out;
}

// Chips under a host/hop title (pewpew/badges.py), evidence on hover and on click (inline, not a new panel)
function badgesSection(badges, key) {
  const { shown, more, all } = orderBadges(badges, S.badgeAll === key ? 99 : 8);
  if (!shown.length) return '';
  const openLabel = S.badgeOpen && S.badgeOpen.key === key ? S.badgeOpen.label : null;
  const chip = (b) => `<button type="button" class="bdg ${esc(b.tone)} c-${esc(b.confidence)}${b.label === openLabel ? ' on' : ''}" data-bdg="${esc(b.label)}" data-bdgkey="${esc(key)}"
    title="${esc(b.title || '')}" aria-expanded="${b.label === openLabel}" aria-label="${esc(`${b.label}, ${b.confidence} confidence. ${b.title || ''}`)}">${esc(b.label)}</button>`;
  const cur = all.find((b) => b.label === openLabel);
  const detail = cur ? `<div class="bdg-detail">${esc(cur.detail || cur.title || '').replace(/\n/g, '<br>')}${/^https:\/\//.test(cur.href || '') ? ` · <a href="${esc(cur.href)}" target="_blank" rel="noopener">source</a>` : ''}</div>` : '';
  return `<div class="bdgs" role="group" aria-label="Tags">${shown.map(chip).join('')}${more.length ? `<button type="button" class="bdg more" data-bdgmore="${esc(key)}">+${more.length}</button>` : ''}</div>${detail}`;
}
document.addEventListener('click', (e) => {
  const c = e.target.closest && e.target.closest('[data-bdg], [data-bdgmore]');
  if (!c) return;
  if (c.dataset.bdgmore) S.badgeAll = c.dataset.bdgmore;
  else S.badgeOpen = S.badgeOpen && S.badgeOpen.key === c.dataset.bdgkey && S.badgeOpen.label === c.dataset.bdg ? null : { key: c.dataset.bdgkey, label: c.dataset.bdg };
  if (S.sel && S.sel.type === 'host') refreshPanel(); else if (S.sel && S.sel.type === 'hop') showHop(S.sel.key);
});

function networkSection(d) {
  if (!isRemote(d)) return '';
  const info = S.ipinfo.get(d.ip);
  const asn = (info && info.asn) || d.asn;
  let html = '<div class="sect"><h3>Network</h3><dl class="kv">';
  if (asn) html += `<dt>ASN</dt><dd><span class="asn-link" data-asn="${esc(asn.asn)}">AS${esc(asn.asn)}</span> ${esc(asn.name || '')}${asn.prefix ? ` · ${esc(asn.prefix)}` : ''}</dd>`;
  if (info && info.rdns) html += `<dt>rDNS</dt><dd>${esc(info.rdns)}</dd>`;
  const r = info && info.rdap;
  if (r && r.found) {
    html += `<dt>owner</dt><dd>${esc([r.name, ...(r.orgs || [])].filter(Boolean).join(' · '))}</dd>`;
    if (r.cidr && r.cidr.length) html += `<dt>net</dt><dd>${esc(r.cidr.join(', '))}${r.country ? ' · ' + esc(r.country) : ''}</dd>`;
    if (r.abuse && r.abuse.length) html += `<dt>abuse</dt><dd>${esc(r.abuse.join(', '))}</dd>`;
    if (r.registration) html += `<dt>registered</dt><dd>${esc(r.registration)}</dd>`;
  }
  html += '</dl>';
  if (info && info.loading) html += '<div class="note">looking up…</div>';
  if (!S.caps.online) html += '<div class="note">online lookups are off (--offline)</div>';
  if (info && info.rdap_error) html += `<div class="note">RDAP: ${esc(info.rdap_error)}</div>`;
  if (S.asnOpen) html += asnSection(S.asnOpen);
  if (S.caps.shodan) html += shodanSection(d.ip, d.shodan);
  return html + '</div>';
}
function asnSection(asn) {
  const a = S.asn.get(asn);
  if (!a || a.loading) return '<div class="note">loading peering info…</div>';
  if (a.error) return `<div class="note">${esc(a.error)}</div>`;
  let html = `<h3>AS${esc(asn)} ${esc(a.name || '')}</h3>`;
  const p = a.peeringdb;
  if (p && p.found) {
    html += `<dl class="kv"><dt>type</dt><dd>${esc(p.type || '?')}${p.scope ? ' · ' + esc(p.scope) : ''}</dd>
      <dt>policy</dt><dd>${esc(p.policy || '?')}${p.ratio ? ' · ' + esc(p.ratio) : ''}</dd>
      <dt>traffic</dt><dd>${esc(p.traffic || '?')}</dd><dt>prefixes</dt><dd>v4 ${esc(p.prefixes4 ?? '?')} · v6 ${esc(p.prefixes6 ?? '?')}</dd>
      ${p.website ? `<dt>web</dt><dd>${esc(p.website)}</dd>` : ''}</dl>`;
    if (p.ixs.length) html += `<h3>Exchanges (${p.ixs.length})</h3>` + bars(p.ixs.map((x) => [x.name, x.speed]), (n) => (n >= 1000 ? n / 1000 + 'G' : n + 'M'));
    if (p.facilities.length) html += `<h3>Facilities (${p.facilities.length})</h3><div class="note">${p.facilities.map(esc).join(' · ')}</div>`;
  } else if (p) html += '<div class="note">not in PeeringDB</div>';
  const n = a.neighbours;
  if (n) {
    html += `<h3>BGP neighbours (${n.total}: ${n.left} upstream-side, ${n.right} downstream-side)</h3>`;
    html += bars(n.top.map((x) => [x.asn, x.power || 0, x]), (v) => 'power ' + v, 'asnrow', (r) => r[0],
      (r) => `${r[2].type === 'left' ? '↑' : r[2].type === 'right' ? '↓' : '·'} AS${r[0]} ${r[2].name || ''}`);
  }
  if (a.errors && a.errors.length) html += `<div class="note">${a.errors.map(esc).join('<br>')}</div>`;
  return html;
}
function shodanSection(ip, cached) {
  const s = S.shodan.get(ip) || cached;   // `cached`: what /api/host found in the local cache (an automatic lookup, say)
  if (!s) return `<div class="actions"><button data-act="shodan">Shodan ${S.caps.shodan_mode === 'api' ? '' : '(InternetDB)'}</button></div>`;
  if (s.loading) return '<div class="note">asking Shodan…</div>';
  if (s.error) return `<div class="note">${esc(s.error)}</div>`;
  if (!s.found) return '<div class="note">Shodan: nothing known about this IP</div>';
  const ago = s._fetched ? Math.max(0, Math.round((Date.now() / 1000 - s._fetched) / 3600)) : null;
  return `<h3>Shodan</h3><dl class="kv">
    ${s.summary ? `<dt>looks like</dt><dd>${esc(s.summary)}${s.service ? ' · ' + esc(s.service) : ''}</dd>` : ''}
    <dt>open ports</dt><dd>${(s.ports || []).map((p) => `<span class="tag">${p}${PORTS[p] ? ' ' + PORTS[p] : ''}</span>`).join('') || '—'}</dd>
    ${s.hostnames?.length ? `<dt>hostnames</dt><dd>${s.hostnames.slice(0, 6).map(esc).join('<br>')}</dd>` : ''}
    ${s.tags?.length ? `<dt>tags</dt><dd>${s.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</dd>` : ''}
    ${s.org ? `<dt>org</dt><dd>${esc(s.org)}${s.isp ? ' · ' + esc(s.isp) : ''}</dd>` : ''}
    ${s.os ? `<dt>os</dt><dd>${esc(s.os)}</dd>` : ''}
    ${s.vulns?.length ? `<dt>CVEs</dt><dd>${s.vulns.slice(0, 20).map((v) => `<span class="tag bad">${esc(v)}</span>`).join('')}</dd>` : ''}
    ${s.cpes?.length ? `<dt>CPE</dt><dd class="note">${s.cpes.slice(0, 8).map(esc).join('<br>')}</dd>` : ''}
    ${s.last_update ? `<dt>scanned</dt><dd>${esc(s.last_update)}</dd>` : ''}
    ${ago !== null ? `<dt>fetched</dt><dd>${ago < 1 ? 'just now' : ago + ' h ago'}${s.origin === 'auto' ? ' · automatic' : ''}</dd>` : ''}</dl>`;
}
// "Exchanges on this path": crossed (hop on the peering LAN) first, then the likely ones.
function exchangesOnPath(t) {
  const seen = new Map();
  for (const h of t.hops) for (const x of hopIxs(h)) if (!seen.has(x.name) || x.via === 'lan') seen.set(x.name, x);
  if (!seen.size) return '';
  const chip = (x) => `<span class="tag ix${x.via === 'lan' ? '' : ' guess'}"${x.i !== undefined ? ` data-ix="${x.i}"` : ''}>${esc(x.name)}${x.via === 'lan' ? '' : ' (likely)'}</span>`;
  return `<h3>Exchanges on this path</h3><div>${[...seen.values()].sort((a, b) => (a.via === 'lan' ? 0 : 1) - (b.via === 'lan' ? 0 : 1)).map(chip).join(' ')}</div>
    <div class="note">Crossed = a hop's address is on the exchange's peering network. Likely = the two networks meeting there are both members; they may peer elsewhere.</div>`;
}
function traceSection(ip) {
  if (!S.caps.trace) return '';
  const t = S.traces.get(ip);
  let html = '<div class="sect"><h3>Path</h3><div class="actions">';
  html += t && t.status === 'running' ? '<button disabled>tracing…</button>' : `<button data-act="trace">${t ? 'Re-trace' : 'Trace route'}</button>`;
  if (t && t.started) html += `<span class="note">${t.cached ? 'saved' : 'ran'} ${ago(t.started)}${t.history && t.history.length > 1 ? ` · ${t.history.length} runs stored` : ''}</span>`;
  html += '</div>';
  if (t && t.hops && t.hops.length) {
    html += '<table class="hops">' + t.hops.map((h) => {
      const g = h.geo || {};
      const where = [g.city, g.cc].filter(Boolean).join(', ');
      const as = h.asn ? `<span class="asn-link" data-asn="${h.asn}" style="color:${hashHue(h.asn)}">AS${h.asn}</span> ${esc((h.as_name || '').slice(0, 28))}` : h.private ? '<span class="note">private</span>' : h.owner ? `<span class="note">${esc(h.owner)} (unannounced)</span>` : '';
      const rel = h.rel ? `<br><span class="tag rel-${esc(h.rel.replace(' ', '-'))}" title="BGP relationship from the previous network (RIPEstat)">→ ${esc(h.rel)}</span>` : '';
      const ix = hopIxs(h).map((x) => {
        const at = x.i !== undefined ? ` data-ix="${x.i}"` : '';
        return x.via === 'lan'
          ? `<br><span class="tag ix"${at} title="hop is on an IXP peering LAN (PeeringDB)">IX: ${esc(x.name)}${h.ix.city ? ' · ' + esc(h.ix.city) : ''}</span>`
          : `<br><span class="tag ix guess"${at} title="both networks are members of this exchange, ${x.km} km from this hop; the path may not use it">likely via ${esc(x.name)}</span>`;
      }).join('');
      const goAttrs = h.ip ? ` data-node="${esc(h.ip)}"${g.lat != null ? ` data-ll="${g.lon},${g.lat}"` : ''} title="open this address as a node, and centre the map on it"` : '';
      return `<tr class="${h.as_change ? 'asb' : ''}${h.ip ? ' go' : ''}"${goAttrs}><td class="ttl">${h.ttl}</td><td>${h.ip ? `<span class="ip">${esc(h.ip)}</span>${h.name ? `<br><span class="note">${esc(h.name)}</span>` : ''}` : '<span class="note">* no reply</span>'}</td>` +
        `<td>${as}${where ? `<br><span class="note" title="${esc((h.place?.how || []).join('; '))}">${esc(where)}</span>${geoConfNote(h.geo_conf) ? ` <span class="tag geo-guess" title="${esc(geoConfNote(h.geo_conf))}">${h.geo_conf === 'low' ? 'GeoIP guess' : 'GeoIP ~'}</span>` : ''}` : ''}${rel}${ix}</td><td class="rtt">${h.rtt != null ? h.rtt.toFixed(1) + ' ms' : ''}</td></tr>`;
    }).join('') + '</table>' + exchangesOnPath(t) +
      '<div class="note">Click a hop to open it as a node and centre the map on it. Router locations marked <i>GeoIP guess</i> are often the owner’s registered address or out of date; those are drawn hollow and dim.</div>';
  } else if (t && t.status === 'error') html += `<div class="note">${esc(t.error)}</div>`;
  return html + '</div>';
}
function renderHost(d, sel) {
  const dev = sel.dev && S.devices.get(sel.dev);
  const rtr = d.node_only ? routerOf(d.ip) : null;   // a router seen in a traceroute: no traffic of its own
  const title = dev ? dev.label : d.node_only ? (rtr?.name || d.names[0] || d.ip) : label(d);
  sel.dests = rtr ? destsThrough(d.ip) : null;
  if (rtr) loadThrough(d.ip);
  const g = d.geo || {};
  const cl = g.cloud || {};
  const rt = S.routes.get(d.ip), lastHop = rt && rt.hops[rt.hops.length - 1].slice(-1)[0];
  const hh = S.hosts.get(d.ip);
  const geoTxt = [g.city, g.country || g.cc].filter(Boolean).join(', ');
  const loc = d.node_only && rtr ? [rtr.city, rtr.cc].filter(Boolean).join(', ') || 'on the path, city unknown'
    : hh?.pop ? `${hh.pop.city} (${hh.pop.code})`
    : g.anycast || hh?.anycast ? 'no single place'
    : hh?.locBy === 'edge' ? 'no fixed place'
    : hh?.locBy === 'traceroute' ? 'last traceroute hop'
    : hh?.unplaced ? (g.country || g.cc ? `${g.country || g.cc} (country only)` : '')
    : geoTxt;
  // how it was placed: pewpath's sentences, the same ones the map tooltip shows
  const nodeLocBy = d.node_only ? (rtr?.how || []).join(' · ') : '';   // a router: how its traceroute hop was placed
  const toHost = hh?.locBy === 'traceroute' && rt ? `${lastHop && lastHop.ix ? ` · ${lastHop.ix}` : ''}${rt.tail ? ` · ${rt.tail} hop${rt.tail > 1 ? 's' : ''} short` : ''}` : '';
  const placedBy = hh && isRemote(hh) ? locTag(hh)[1] + toHost : '';
  const portLab = (r) => `${{ enc: '🔒', plain: '❗' }[r[2]] || '❓'} ${r[0]}${PORTS[r[0]] ? ' ' + PORTS[r[0]] : ''}`;   // lock: encrypted, !: in the clear, ?: unknown
  const hl = S.hosts.get(d.ip);
  const others = destsThrough(d.ip); others.delete(d.ip);
  if (others.size && !rtr) loadThrough(d.ip);
  const thru = S.through.get(d.ip)?.t, ex = d.probable?.exchange?.value;
  const thruBytes = thru ? [...others].reduce((a, x) => a + (thru[x]?.in || 0) + (thru[x]?.out || 0), 0) : 0;
  const [prov, provHow, provKey] = providerOf(d, rtr?.ix);
  const roles = nodeRoles({ local: isRemote(d) ? '' : d.kind, traffic: !d.node_only || !!rtr?.dest, router: !!rtr && !rtr.dest, paths: others.size,
    ix: (ex && !Array.isArray(ex) && ex.name) || rtr?.ix || '', pop: !!hh?.pop, anycast: !!(g.anycast || hh?.anycast), edge: hh?.locBy === 'edge' });
  const summary = nodeSummary({ ip: d.ip, remote: isRemote(d), where: loc, how: (nodeLocBy || placedBy || '').split(' · ').filter(Boolean),
    paths: others.size, bytes: thruBytes ? fmtB(thruBytes) : null,
    rtts: rttsThrough(d.ip), pingMs: hh?.pingMs, provider: prov, providerHow: provHow, providerKey: provKey }, esc);
  const trafficHtml = d.node_only ? '' : `
    <h3>Traffic · last 60s</h3><canvas class="spark" id="spark"></canvas>
    <dl class="kv" style="margin-top:6px"><dt>sent</dt><dd><span class="out">↑</span> ${fmtB(d.bytes_out)}</dd>
      <dt>received</dt><dd><span class="in">↓</span> ${fmtB(d.bytes_in)}</dd><dt>packets</dt><dd>${d.pkts.toLocaleString()}</dd></dl>
    <h3>Direction (packets)</h3>${stack(d.dirs, DIR_KEYS, (n) => n.toLocaleString())}
    <h3>Encryption (bytes)</h3>${stack(d.enc, ENC_KEYS)}
    ${d.errs.length ? `<h3>Errors & warnings</h3>${bars(d.errs, (n) => n.toLocaleString())}` : ''}
    <h3>Protocols</h3>${bars(d.protos, (n) => n.toLocaleString())}
    <h3>Ports</h3>${bars(d.ports, (n) => n.toLocaleString(), '', (r) => r[0], portLab)}
    <h3>Talking to <span class="empty">(click to jump)</span></h3>
    ${bars(d.peers, fmtB, 'peer', (r) => r[0], (r) => { const l = label(S.hosts.get(r[0])); return l === r[0] ? r[0] : `${l}  (${r[0]})`; })}
`;
  const packetsHtml = d.node_only ? '' : `<div class="pk-last"><h3>Recent packets</h3>${pktTable(d.recent, sel.ips || [d.ip])}</div>`;   // always the last thing in the panel
  $('#panel-body').innerHTML = panelHtml({
    title, tag: roles,   // destination, hop, anycast...: badges by the name
    at: d.node_only ? rtr?.ll || null : isRemote(d) && hl?.ll && !hl.unplaced ? hl.ll : null,
    badges: badgesSection(d.badges, 'host:' + d.ip) + (d.node_only ? '' : protoBadges(d.protos, esc) + (d.apps?.length ? `<div class="bdgs">${appChips(d.apps, esc)}</div>` : '')),
    sections: [{ kv: summary }, { html: `
    ${sel.ips && sel.ips.length > 1 ? `<h3>Addresses</h3><div class="chips">${sel.ips.map((ip) => `<span class="chip ${ip === d.ip ? 'on' : ''}" data-switch="${esc(ip)}">${esc(ip)}</span>`).join('')}</div>` : ''}
    ${d.label || d.names.length || d.mac || !d.node_only ? '<h3>Identity</h3>' : ''}<dl class="kv">
      ${d.label ? `<dt>label</dt><dd>${esc(d.label)}</dd>` : ''}
      ${d.names.length ? `<dt>names</dt><dd>${d.names.map(esc).join('<br>')}</dd>` : ''}
      ${d.wan_ip ? `<dt>internet IP</dt><dd><span class="ip">${esc(d.wan_ip)}</span><div class="note">what the internet sees for this network; shared by everything behind your router</div></dd>` : ''}
      ${d.mac ? `<dt>MAC</dt><dd>${esc(d.mac)}${d.vendor ? ' · ' + esc(d.vendor) : makerNote(d.mac, '') ? ' · ' + makerHtml(d.mac, '', esc) : ''}</dd>` : ''}
      ${macChange(d.macs) ? `<dt>MAC changed</dt><dd>${esc(macChange(d.macs))}</dd>` : ''}
      ${d.node_only ? '' : `<dt>first seen</dt><dd>${ago(d.first)}</dd><dt>last seen</dt><dd>${ago(d.last)}</dd>`}</dl>
    ${networkSection(d)}
    ${isRemote(d) ? traceSection(d.ip) : ''}
    ${trafficHtml}` }, ...(sel.dev === 'self' ? [{ html: routesOutHtml() }] : []), ...(rtr ? routerSections(d.ip, sel.dests) : []), { html: packetsHtml }] }, esc);
  $('#panel-body').classList.toggle('pinned', !d.node_only);
  if (sel.dev === 'self') loadIsp(d.wan_ip);
  if (!d.node_only) drawSpark($('#spark'), d.rate);
}
function renderFlow(d) {
  const la = label(d.a), lb = label(d.b);
  $('#panel-body').innerHTML = `
    <h2>${esc(la)} ⇄ ${esc(lb)}</h2><div class="sub">${esc(d.a.ip)} ⇄ ${esc(d.b.ip)}</div>
    ${d.names && d.names.length ? `<h3>Connection for</h3><dl class="kv">${d.names.map(([n, how]) =>
      `<dt>${how === 'sni' ? 'TLS/HTTP name' : 'DNS lookup'}</dt><dd>${esc(n)}</dd>`).join('')}</dl>` : ''}
    <h3>Endpoints <span class="empty">(click to jump)</span></h3>
    <div class="chips"><span class="chip" data-node="${esc(d.a.ip)}">${esc(la)}</span><span class="chip" data-node="${esc(d.b.ip)}">${esc(lb)}</span></div>
    <h3>Volume</h3><dl class="kv">
      <dt>${esc(la).slice(0, 14)} →</dt><dd>${fmtB(d.ab)}</dd><dt>← ${esc(lb).slice(0, 14)}</dt><dd>${fmtB(d.ba)}</dd>
      <dt>packets</dt><dd>${d.pkts.toLocaleString()}</dd><dt>active</dt><dd>${ago(d.first)} → ${ago(d.last)}</dd></dl>
    <h3>Encryption</h3>${stack(d.enc, ENC_KEYS)}
    ${d.errs.length ? `<h3>Errors & warnings</h3>${bars(d.errs, (n) => n.toLocaleString())}` : ''}
    <h3>Protocols</h3>${bars(d.protos, (n) => n.toLocaleString())}
    <h3>Recent packets</h3>${pktTable(d.recent, null)}`;
}
function drawSpark(c, rate) {
  if (!c) return;
  const w = c.clientWidth, h = c.clientHeight;
  c.width = w * DPR; c.height = h * DPR;
  const g = c.getContext('2d'); g.scale(DPR, DPR);
  const nowS = Math.floor(Date.now() / 1000), N = 60;
  const m = new Map(rate.map((r) => [r[0], r[1]]));
  const vals = Array.from({ length: N }, (_, i) => m.get(nowS - N + 1 + i) || 0);
  const max = Math.max(1, ...vals);
  g.beginPath(); g.moveTo(0, h);
  vals.forEach((v, i) => g.lineTo((i / (N - 1)) * w, h - 3 - (v / max) * (h - 8)));
  g.lineTo(w, h); g.closePath(); g.fillStyle = '#38bdf833'; g.fill(); g.strokeStyle = '#38bdf8'; g.lineWidth = 1.2; g.stroke();
  g.fillStyle = '#7d8ba3'; g.font = '10px -apple-system, sans-serif'; g.fillText('peak ' + fmtBits(max * 8) + '/s', 6, 12);
}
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
  $('#panel-body').innerHTML = panelHtml({
    title: hopDotLabel(d), tag: 'hop', sub: 'traceroute location', at: d.ll,
    badges: badgesSection(rs.flatMap((r) => r.badges || []), 'hop:' + key),
    sections: [
      { h: 'Routers here', table: { head: ['ttl', 'router', 'network', 'rtt'], rows: rs.map((r) => ({
        cls: 'go', attrs: ` data-node="${esc(r.ip)}" title="click for the traffic through this router"`,
        cells: [esc(r.ttl ?? ''),
          `${esc(r.name || r.ip)}${r.name ? `<div class="ip">${esc(r.ip)}</div>` : ''}${r.ix ? `<span class="tag">IX ${esc(r.ix)}</span>` : ''}`,
          `${r.asn ? `<span class="asn-link" data-asn="${esc(r.asn)}" style="color:${hashHue(r.asn)}">AS${esc(r.asn)}</span> ` : ''}${esc(r.as_name || '')}${r.provider ? `<div class="ip" title="${esc(r.provider.confidence)} confidence">${esc(r.provider.value)}</div>` : ''}`,
          r.rtt != null ? esc(r.rtt.toFixed(2)) + ' ms' : ''] })) } },
      { note: 'Click a router for the traffic through it, or a network for its details.' },
      { note: [...new Set(rs.map((r) => (r.how || [])[0] || 'GeoIP'))].join(' · ') },
      hopDotNote(rs) ? { note: hopDotNote(rs) + '.', cls: 'guess' } : null,
      { h: `Routes through here (${routeRows([...d.dests], S.routes, S.hosts).length})`, html: routeChooserHtml([...d.dests]) }] }, esc);
}
// The hosts whose saved traceroutes pass through one router.
function destsThrough(ip) {
  const out = new Set();
  for (const [dest, v] of S.routes) if ((v.hops || []).some((g) => (g || []).some((h) => h.ip === ip))) out.add(dest);
  return out;
}
// The routers seen right before and right after one router in saved traceroutes (its observed routing peers),
// with how many routes showed each. Adjacent means the neighbouring located hop, so it is a guide, not a link list.
function peersOf(ip) {
  const before = new Map(), after = new Map();
  const add = (m, hop) => { if (!hop.ip || hop.ip === ip || hop.private) return; const e = m.get(hop.ip) || { hop, n: 0 }; e.n++; m.set(hop.ip, e); };
  for (const v of S.routes.values()) {
    const g = v.hops || [];
    const i = g.findIndex((grp) => (grp || []).some((h) => h.ip === ip));
    if (i < 0) continue;
    for (const h of g[i - 1] || []) add(before, h);
    for (const h of g[i + 1] || []) add(after, h);
  }
  const rows = (m, dir) => [...m.values()].map((e) => ({ dir, ...e })).sort((a, b) => b.n - a.n);
  return [...rows(before, 'before'), ...rows(after, 'after')];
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
// What only a router has, on top of the host panel: the traffic of every host whose path crosses it and its routing peers.
function routerSections(ip, dests) {
  const traffic = S.through.get(ip)?.t, peers = peersOf(ip);
  const rows = [...dests].map((x) => ({ ip: x, h: S.hosts.get(x), t: (traffic || {})[x] }))
    .sort((a, b) => ((b.t?.in || 0) + (b.t?.out || 0)) - ((a.t?.in || 0) + (a.t?.out || 0)));
  const tot = rows.reduce((a, x) => [a[0] + (x.t?.in || 0), a[1] + (x.t?.out || 0)], [0, 0]);
  return [
    { h: `Traffic through here (${rows.length} host${rows.length === 1 ? '' : 's'})`, table: { head: ['host', 'from it', 'to it', 'ports'], rows: rows.map((x) => ({
      cls: 'go', attrs: ` data-node="${esc(x.ip)}"`,
      cells: [`${x.h?.act > 0.05 ? '<span class="in">●</span> ' : ''}${esc(x.h ? label(x.h) : x.ip)}`, x.t ? fmtB(x.t.in) : traffic ? '–' : '…', x.t ? fmtB(x.t.out) : traffic ? '–' : '…',
        portChips(x.t?.ports, esc, (p) => PORTS[p] || '', 3) + (x.t?.apps?.length ? ` ${appChips(x.t.apps, esc, 2)}` : '')] })) } },
    peers.length ? { h: `Routing peers seen in traceroutes (${peers.length})`, table: { head: ['', 'router', 'network', 'routes'], rows: peers.slice(0, 30).map((e) => ({
      cls: 'go', attrs: ` data-node="${esc(e.hop.ip)}"`,
      cells: [e.dir === 'before' ? 'from' : 'to', `${esc(e.hop.name || e.hop.ip)}${e.hop.name ? `<div class="ip">${esc(e.hop.ip)}</div>` : ''}`,
        `${e.hop.asn ? `AS${esc(e.hop.asn)} ` : ''}${esc(e.hop.as_name || '')}`, String(e.n)] })) } } : null,
    peers.length ? { note: '"from" routers appear just before this one on a path to the hosts above, "to" routers just after. Click one to open it.' } : null,
    { note: `Totals since start: ${fmtB(tot[0])} from these hosts, ${fmtB(tot[1])} to them. Hosts are those with a saved traceroute through this router; the map highlights them.` }];
}
// Any router is a node like any host: the same panel, with zero traffic of its own.
function openNode(ip) { selectIp(ip); }
// Everything drawn at one spot: the panel lists each destination there, busiest first when opened.
// The order then stays put (newcomers go last) so rows don't jump under the pointer.
// The ports each host at a spot was reached on, with whether they were encrypted: asked for the hosts listed, once every 10 s.
function loadPorts(sel, again = renderPlace) {
  const stale = sel.ips.filter((ip) => !S.portsOf.has(ip) || Date.now() - S.portsOf.get(ip).at > 10000).slice(0, 200);
  if (!stale.length || sel.portsAsked && Date.now() - sel.portsAsked < 3000) return;
  sel.portsAsked = Date.now();
  api('/api/through?ips=' + stale.map(encodeURIComponent).join(',')).then((t) => {
    for (const ip of stale) S.portsOf.set(ip, { at: Date.now(), ports: (t[ip] || {}).ports || [], apps: (t[ip] || {}).apps || [] });
    again(sel);
  }).catch(() => {});
}
// The route chooser: one row per saved route ending at a placed host, most recently heard from first. Hovering a row draws
// that whole route on the map; choosing it opens the destination's page and its trace.
function routeChooserHtml(ips, ttls) {   // ttls: per-route [lo, hi] hop numbers inside the shared stretch, when there is one
  const rows = routeRows(ips, S.routes, S.hosts), now = Date.now() / 1000;
  if (!rows.length) return '<div class="note">no routes to a placed host</div>';
  const appOf = (ip) => S.portsOf.get(ip)?.apps || [], withApps = rows.some((r) => appOf(r.ip).length);   // the app column appears once any destination has a guess
  return panelHtml({ sections: [{ table: { head: ['destination', ...withApps ? ['likely app'] : [], 'network', 'hops', ...ttls ? ['in stretch'] : [], 'dir', 'traced', 'seen'], rows: rows.map((r) => {
    const h = S.hosts.get(r.ip);
    return { cls: 'go', attrs: ` data-node="${esc(r.ip)}" data-route="${esc(r.ip)}" title="open ${esc(r.ip)} and its trace"`, cells: [
      `${esc(label(h))}${label(h) !== r.ip ? `<div class="ip">${esc(r.ip)}</div>` : ''}`, ...withApps ? [appChips(appOf(r.ip), esc, 1)] : [],
      r.asn ? `<span style="color:${hashHue(r.asn)}">AS${esc(r.asn)}</span> ${esc(r.asName)}` : '',
      `${r.hops}<div class="ip">${r.routers} router${r.routers === 1 ? '' : 's'}</div>`, ...ttls ? [ttls.has(r.ip) ? 'hop ' + ttlText(ttls.get(r.ip)) : ''] : [], r.inward ? '↙ in' : '↗ out',
      r.tracedAt ? esc(agoShort(now - r.tracedAt)) : '', r.seen ? esc(agoShort((performance.now() - r.seen) / 1000)) : ''] };
  }) } }] }, esc);
}
// Our own ISP and the pathways that stay inside it. The ISP is the network that announces this machine's public IP, found
// once from /api/host; failing that, the network of the first public router on most saved routes (bundleRoutes); and the user
// can set it, because both guesses can be wrong (VPN, CGNAT, a router that hides its hops).
let lastIsp = null, lastTree = null;
function ispNameOf(asn) {   // a name for an ASN from any saved route's hops
  for (const v of S.routes.values()) for (const g of v.hops || []) for (const h of g || []) if (h && String(h.asn) === String(asn) && h.as_name) return h.as_name;
  return '';
}
const ispChoice = () => {
  const set = store('ispAsn', null);
  if (set) return { asn: String(set), name: ispNameOf(set), how: 'set by you' };
  if (S.ispAuto) return S.ispAuto;
  const { isp, bundles } = bundleRoutes(S.routes);
  return isp ? { asn: String(isp), name: bundles.find((b) => b.asn === isp)?.as_name || '', how: "the network of the first public router on most saved routes (your public IP's network is not known yet)" } : null;
};
async function loadIsp(wan) {
  if (!wan || S.ispAuto || S.ispAsking === wan) return;
  S.ispAsking = wan;
  try {
    const d = await (await fetch('/api/host?ip=' + encodeURIComponent(wan), { signal: AbortSignal.timeout(8000) })).json();
    if (d.asn?.asn) { S.ispAuto = { asn: String(d.asn.asn), name: d.asn.name || '', how: "from your public IP's ASN" }; rebuildIspNodes(); }
  } catch { /* try again on the next refresh */ }
  S.ispAsking = null;
}
function treeRowsHtml(root, limit = 12) {
  const rows = [], walk = (n, left) => {
    for (const c of n.children.slice(0, left)) {
      const open = S.treeOpen.has(c.id) || (c.depth === 0 && !S.treeOpen.has('-' + c.id)), kids = c.children.length;
      rows.push(`<div class="tnode" style="padding-left:${c.depth * 14}px"><span class="ttog" ${kids ? `data-tog="${esc(c.id)}"` : ''}>${kids ? (open ? '▾' : '▸') : '·'}</span>` +
        `<span class="tbr" data-branch="${esc(c.id)}" title="light these routes on the map and list the ${c.dests.size} destination${c.dests.size === 1 ? '' : 's'}">` +
        `<span style="color:${hashHue(c.asn)}">AS${esc(c.asn)}</span> ${esc(c.as_name.split(' - ').pop() || '')}${c.city ? ' · ' + esc(c.city) : ''}</span>` +
        `<span class="note"> ${c.dests.size} dest · ${c.pk.toLocaleString()} pkts</span></div>`);
      if (open && kids) walk(c, 8);
    }
    if (n.children.length > left) rows.push(`<div class="note" style="padding-left:${(n.depth + 1) * 14}px">…and ${n.children.length - left} more</div>`);
  };
  walk(root, limit);
  return rows.join('');
}
function handoffTreeHtml(r, kinds) {
  return kinds.map((k) => {
    const g = r.handoffs.get(k), open = S.treeOpen.has('h:' + k) || !S.treeOpen.has('-h:' + k);
    return `<div class="tnode"><span class="ttog" data-tog="h:${esc(k)}">${open ? '▾' : '▸'}</span><span class="tbr" data-handoff="${esc(k)}" title="list the ${g.dests.size} destinations that leave your ISP this way"><b>${esc(k)}</b></span>` +
      `<span class="note"> ${g.dests.size} dest · ${g.pk.toLocaleString()} pkts</span></div>` +
      (open ? g.nets.slice(0, 10).map((n) => `<div class="tnode" style="padding-left:14px"><span class="ttog">·</span><span class="tbr" data-handoff="${esc(n.id)}">` +
        `<span style="color:${hashHue(n.asn)}">AS${esc(n.asn)}</span> ${esc(n.as_name.split(' - ').pop() || '')}${n.ix ? ' · ' + esc(n.ix) : ''}${n.city ? ' · ' + esc(n.city) : ''}</span>` +
        `<span class="note"> ${n.dests.size} dest</span></div>`).join('') + (g.nets.length > 10 ? `<div class="note" style="padding-left:14px">…and ${g.nets.length - 10} more</div>` : '') : '');
  }).join('');
}
// Clicking the Internet node: where traffic leaves the ISP, by what it hands off to; the globe is a button here.
function showHandoffs() {
  unselect();
  panelView(() => showHandoffs());
  S.sel = { type: 'handoffs' };
  $('#panel').hidden = false;
  renderHandoffs();
}
function renderHandoffs() {
  if (S.sel?.type !== 'handoffs') return;
  const isp = ispChoice(), scroll = $('#panel').scrollTop;
  let body;
  if (!isp) body = '<div class="note">none yet: it needs saved traceroutes (background traces)</div>';
  else {
    const r = lastIsp = ispRoutes(S.routes, S.hosts, isp.asn, (ip) => (S.hosts.get(ip)?.inb || 0) + (S.hosts.get(ip)?.outb || 0));
    lastTree = r.trunk;
    const kinds = HANDOFF_KINDS.filter((k) => r.handoffs.has(k));
    body = `<div class="sub">where traffic leaves <span style="color:${hashHue(isp.asn)}">AS${esc(isp.asn)}</span> ${esc(isp.name)} (${esc(isp.how)})</div>` +
      (kinds.length ? `<div class="tree">${handoffTreeHtml(r, kinds)}</div>` : '<div class="note">no routes leave it yet</div>') +
      '<div class="note">Click a group or a network for its destinations. Handoff kinds are guessed from each network\'s type (exchange from the router\'s own exchange address), not from any contract.</div>';
  }
  $('#panel-body').innerHTML = `<h2>Where traffic leaves your ISP<span class="tag">internet</span></h2>${body}` +
    '<div style="margin-top:14px"><button data-act2="globe" class="tog">🌐 Show on the globe</button></div>';
  $('#panel').scrollTop = scroll;
}
const rerenderPanel = () => (S.sel?.type === 'handoffs' ? renderHandoffs() : S.sel && refreshPanel());
function routesOutHtml() {
  const isp = ispChoice();
  if (!isp) return '<h3>Routes out from home</h3><div class="note">none yet: it needs saved traceroutes (background traces)</div>';
  const r = lastIsp = ispRoutes(S.routes, S.hosts, isp.asn, (ip) => (S.hosts.get(ip)?.inb || 0) + (S.hosts.get(ip)?.outb || 0));
  lastTree = r.trunk;
  const kinds = HANDOFF_KINDS.filter((k) => r.handoffs.has(k)), handoff = handoffTreeHtml(r, kinds);
  return `<h3>Your ISP</h3><div><span style="color:${hashHue(isp.asn)}">AS${esc(isp.asn)}</span> ${esc(isp.name)} <span class="chip" data-act2="isp" style="cursor:pointer" title="the wrong network? set the ASN yourself">correct…</span></div>
    <div class="note">${esc(isp.how)}${isp.how === 'set by you' ? '' : '; a guess, wrong behind a VPN, CGNAT or hidden hops'}</div>
    <h3>Inside it <span class="empty">(${r.trunk.dests.size} routes)</span></h3>
    ${r.trunk.children.length ? `<div class="tree">${treeRowsHtml(r.trunk)}</div>` : '<div class="note">none of the saved routes show a router of this network first</div>'}
    <h3>Where traffic leaves it</h3>${kinds.length ? `<div class="tree">${handoff}</div>` : '<div class="note">no routes leave it yet</div>'}
    <div class="note">${r.inside.size ? `${r.inside.size} route${r.inside.size === 1 ? '' : 's'} never leave it. ` : ''}${r.direct.size ? `${r.direct.size} route${r.direct.size === 1 ? '' : 's'} saved none of your ISP's routers, so the first network seen counts as where they left. ` : ''}${r.outside.size} route${r.outside.size === 1 ? '' : 's'} have no usable hop and are not listed.
      Handoff kinds are guessed from each network's type (exchange from the router's own exchange address), not from any contract.</div>`;
}
$('#panel-body').addEventListener('click', (e) => {
  const tog = e.target.closest('[data-tog]'), br = e.target.closest('[data-branch]'), ho = e.target.closest('[data-handoff]'), fix = e.target.closest('[data-act2="isp"]');
  if (e.target.closest('[data-act2="globe"]')) return switchView('global');
  if (fix) {
    const cur = ispChoice(), v = prompt("ASN of your ISP (a number like 64500; leave empty to work it out again)", cur ? cur.asn : '');
    if (v === null) return;
    const asn = v.replace(/\D/g, '');
    save('ispAsn', asn || null); rebuildIspNodes();
    if (S.sel) refreshPanel();
  } else if (tog) {
    const id = tog.dataset.tog, n = id.startsWith('h:') ? null : treeFind(lastTree, id);
    const open = id.startsWith('h:') ? S.treeOpen.has(id) || !S.treeOpen.has('-' + id) : S.treeOpen.has(id) || (n && n.depth === 0 && !S.treeOpen.has('-' + id));
    if (open) { S.treeOpen.delete(id); S.treeOpen.add('-' + id); } else { S.treeOpen.add(id); S.treeOpen.delete('-' + id); }
    rerenderPanel();
  } else if (br && lastTree) {
    const n = treeFind(lastTree, br.dataset.branch); if (!n) return;
    openRoutes('branch:' + n.id, [...n.dests], `inside your ISP, via ${n.as_name.split(' - ').pop() || 'AS' + n.asn}${n.city ? ' · ' + n.city : ''}`);
  } else if (ho && lastIsp) {
    const id = ho.dataset.handoff, k = lastIsp.handoffs.get(id);
    if (k) return openRoutes('handoff:' + id, [...k.dests], `handed off to ${id}`);
    for (const g of lastIsp.handoffs.values()) {
      const n = g.nets.find((x) => x.id === id);
      if (n) return openRoutes('handoff:' + id, [...n.dests], `handed to ${n.as_name.split(' - ').pop() || 'AS' + n.asn}${n.ix ? ' at ' + n.ix : ''}${n.city ? ' · ' + n.city : ''}`);
    }
  }
});
function openRoutes(key, ips, title) {
  const pts = routeRows(ips, S.routes, S.hosts).map((r) => routePts(r.ip, S.routes.get(r.ip)));
  select({ type: 'routes', key, ips, lit: true, stretch: sharedStretch(pts), title });
}
// Where the stretch common to the listed routes starts and ends, how long it is and how many routers lie on it.
function stretchHtml(stretch, ips) {
  const f = stretchFacts(stretch, ips, S.routes, kmBetween);
  if (!f) return '';
  const end = (ll) => {
    if (kmBetween(ll, S.home) < 1) return 'Home';
    const d = S.hopDots.get(llKey(ll));
    if (!d) return `${ll[1].toFixed(1)}, ${ll[0].toFixed(1)}`;
    const nets = [...new Map([...d.routers.values()].filter((r) => r.asn).map((r) => [r.asn, r])).values()].slice(0, 2)
      .map((r) => `${(r.as_name || '').split(' - ').pop().replace(/,.*$/, '') || 'AS' + r.asn} (AS${r.asn})`);
    return [hopDotLabel(d).split(',')[0], ...nets.length ? [nets.join(' / ')] : []].join(' · ');
  };
  return `<div class="stretch"><b>${esc(end(f.from))}</b> → <b>${esc(end(f.to))}</b><div class="note">shared stretch · ${f.ttl ? `hops ${esc(ttlText(f.ttl))} · ` : ''}${Math.round(f.km).toLocaleString()} km · ${f.routers.size} router${f.routers.size === 1 ? '' : 's'} on it</div></div>`;
}
function renderRoutes(sel) {
  if (S.sel !== sel) return;
  S.stretch = sel.stretch || null; if (sel.lit) S.litRoutes = new Set(sel.ips);
  const live = sel.ips.filter((ip) => S.routes.has(ip) && routeHostOk(S.hosts.get(ip))), scroll = $('#panel').scrollTop;
  loadPorts({ ips: live }, () => renderRoutes(sel));   // the likely-app column, from /api/through
  $('#panel-body').innerHTML = `<h2>${esc(sel.title)}<span class="tag">routes</span></h2><div class="sub">choose a destination: its page and trace open · hover a row to see its whole route</div>` +
    stretchHtml(sel.stretch, live) + routeChooserHtml(live, sel.stretch && stretchFacts(sel.stretch, live, S.routes, kmBetween)?.ttls) + `<div class="note">${live.length} route${live.length === 1 ? '' : 's'} · the bright stretch on the map is common to all of them</div>`;
  $('#panel').scrollTop = scroll;
}
$('#panel-body').addEventListener('mouseover', (e) => {
  const r = e.target.closest('[data-route]'), ip = r && r.dataset.route;
  if (ip ? !(S.hotRoutes.size === 1 && S.hotRoutes.has(ip)) : S.hotRoutes.size) S.hotRoutes = ip ? new Set([ip]) : new Set();
});
$('#panel-body').addEventListener('mouseleave', () => { S.hotRoutes = new Set(); });
function renderPlace(sel) {
  if (S.sel !== sel) return;
  const c = clusters.get(sel.key) || sel.ips.map((ip) => S.hosts.get(ip)).filter(Boolean);
  placeOrder(sel.ips, c);   // newcomers at the same spot join the list, last
  const hs = sel.ips.map((ip) => S.hosts.get(ip)).filter(Boolean), rts = sel.routers || [];
  if (!hs.length && !rts.length) { $('#panel-body').innerHTML = '<div class="empty">nothing here any more (it may have aged out)</div>'; return; }
  const g = (hs[0] || {}).geo || {}, r0 = rts[0] || {};
  const place = [g.city, g.region, g.country || g.cc].filter(Boolean).join(', ') || [r0.city, r0.cc].filter(Boolean).join(', ') || 'this spot';
  const n = hs.length + rts.length, what = hs.length === n ? `${n} destination${n === 1 ? '' : 's'}` : `${n} node${n === 1 ? '' : 's'}`;
  const srcAll = [...new Set(hs.map((h) => locTag(h)[0]).concat(rts.map((r) => locSource((r.how || [])[0] || 'GeoIP'))))], srcs = srcAll.slice(0, 3).join(', ') + (srcAll.length > 3 ? ` +${srcAll.length - 3} more` : '');
  const cityRow = S.cities.find((c) => c[0] === (g.city || r0.city)), codes = airportCodes(cityRow);   // the city's airport codes, by its name
  loadPorts(sel);
  const scroll = $('#panel').scrollTop;
  $('#panel-body').innerHTML = `<h2>${esc(sel.title || place)}${sel.title ? '' : codes.map((c) => `<span class="tag" title="airport code">${esc(c)}</span>`).join('')}</h2>
    <div class="sub">${sel.sub ? esc(sel.sub) : `${what} identified · located by ${esc(srcs)}`}</div>${sel.title ? '' : hs[0] && isRemote(hs[0]) ? coordsHtml(hs[0].ll) : ''}
    ${hs.length ? `<h3>Hosts (${hs.length})</h3><table class="hops">${hs.map((h) => {
      const org = h.asn?.name, live = h.act > 0.05 ? '<span class="in">●</span> ' : '';
      return `<tr><td><span class="peer" data-node="${esc(h.ip)}">${live}<span class="lbl">${esc(label(h))}</span></span><br>` +
        `<span class="note">${esc(h.ip)}${h.asn?.asn ? ' · AS' + esc(h.asn.asn) : ''}${org ? ' ' + esc(org) : ''} · ${esc(locTag(h)[0])}${h.seen ? ' · seen ' + esc(agoShort((performance.now() - h.seen) / 1000)) : ''}</span>` +
        `${S.portsOf.get(h.ip)?.ports?.length ? `<br>${portChips(S.portsOf.get(h.ip).ports, esc, (p) => PORTS[p] || '')}` : ''}` +
        `${S.portsOf.get(h.ip)?.apps?.length ? `<br>${appChips(S.portsOf.get(h.ip).apps, esc)}` : ''}</td></tr>`;
    }).join('')}</table>` : ''}
    ${rts.length ? `<h3>Routers (${rts.length})</h3><table class="hops">${rts.map((r) => `<tr><td><span class="peer" data-node="${esc(r.ip)}"><span class="lbl">${esc(r.name || r.ip)}</span></span><br>` +
      `<span class="note">${esc(r.ip)}${r.asn ? ' · AS' + esc(r.asn) : ''}${r.as_name ? ' ' + esc(r.as_name) : ''}${r.ttl != null ? ' · ttl ' + esc(r.ttl) : ''}${r.tracedAt ? ' · traced ' + esc(agoShort(Date.now() / 1000 - r.tracedAt)) : ''}</span></td></tr>`).join('')}</table>` : ''}
    <div class="note">click one for its details</div>`;
  $('#panel').scrollTop = scroll;
}
// Background traceroute queue (the server's AutoTracer): a header button with the counts, and a panel
// listing what is running, what is next and what just finished.
let traceQ = null, pageRev = null;
$('#reload').addEventListener('click', () => location.reload());
async function pollTraceQueue() {
  try {
    const info = await (await fetch('/api/info', { signal: AbortSignal.timeout(5000) })).json();
    traceQ = info.autotrace || null;
    if (info.rev) { if (pageRev == null) pageRev = info.rev; else if (info.rev !== pageRev) $('#reload').hidden = false; }   // the server runs newer page code
  } catch { return; }
  const b = $('#traceq');
  b.hidden = !traceQ;
  if (traceQ) {
    const a = traceQ.active.length;
    b.textContent = `↯ ${a} · ${traceQ.queued} queued`;
    b.classList.toggle('on', a > 0);
    if (S.sel === null && panelNav.cur?.isTraceQueue && !$('#panel').hidden) renderTraceQueue();
  }
}
function renderTraceQueue() {
  const q = traceQ; if (!q) return;
  const nm = (ip) => { const h = S.hosts.get(ip); return `<span class="peer" data-node="${esc(ip)}"><span class="lbl">${esc(h ? label(h) : ip)}</span></span>`; };
  const rows = (list, f) => list.length ? `<table class="hops">${list.map((r) => `<tr><td>${nm(r[0])}<br><span class="note">${esc(r[0])}${f(r)}</span></td></tr>`).join('')}</table>` : '<div class="empty">none</div>';
  const scroll = $('#panel').scrollTop;
  $('#panel-body').innerHTML = `<h2>Traceroute queue<span class="tag">auto</span></h2>
    <div class="sub">${q.workers} at a time · busiest hosts first · one trace per /24 (IPv4) or /48 (IPv6) per day</div>
    <dl class="kv"><dt>queued</dt><dd>${q.queued.toLocaleString()}</dd><dt>traced</dt><dd>${q.done.toLocaleString()}</dd>
      <dt>skipped</dt><dd>${q.skipped.toLocaleString()} <span class="note">(a neighbour in the same prefix was traced)</span></dd>
      <dt>prefixes covered</dt><dd>${q.prefixes.toLocaleString()}</dd></dl>
    <h3>Tracing now</h3>${rows(q.active, (r) => ` · ${r[1]}s`)}
    <h3>Next up</h3>${rows(q.next, (r) => ` · ${fmtB(r[1])} seen`)}
    ${q.queued > q.next.length ? `<div class="note">…and ${(q.queued - q.next.length).toLocaleString()} more</div>` : ''}
    <h3>Just finished</h3>${rows(q.recent, (r) => ` · ${r[1]}s ago`)}
    <div class="note">Results place hosts and hop dots on the map (<b>r</b> toggles routes).</div>`;
  $('#panel').scrollTop = scroll;
}
function showTraceQueue() {
  unselect();
  const view = () => showTraceQueue();
  view.isTraceQueue = true;
  panelView(view);
  $('#panel').hidden = false;
  renderTraceQueue();
}
function showSwitch(sw) {
  unselect();
  if (!sw) return select(null);
  panelView(() => showSwitch(sw));
  const ports = [...S.devices.values()].filter((d) => d.sw === sw && d.kind !== 'switch').sort((a, b) => String(a.port).localeCompare(String(b.port), undefined, { numeric: true }));
  const ups = [...(S.swAdj.get(sw.key) || [])].map((k) => S.devices.get(k));
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = panelHtml({ title: sw.label, tag: 'switch', sub: sw.sub, sections: [{ html: `<h3>Uplinks</h3>${ups.length ? ups.map((u) => `<div class="chip">${esc(u.label)}</div>`).join(' ') : '<div class="empty">none seen</div>'}
    <h3>Ports (${ports.length} devices)</h3><table class="hops">${ports.map((d) => `<tr><td class="ip">${esc(d.port)}</td><td><span class="peer" data-node="${esc(d.primary)}"><span class="lbl">${esc(d.label)}</span></span><br><span class="note">${esc(d.primary)}</span></td></tr>`).join('')}</table>
    ${S.topo?.errors?.length ? `<div class="note">${S.topo.errors.map(esc).join('<br>')}</div>` : ''}
    <div class="note">polled ${S.topo?.polled ? ago(S.topo.polled) : '—'} from the RouterOS REST API</div>` }] }, esc);
}
async function loadTopology() {
  try {
    const t = await (await fetch('/api/topology')).json();
    if (t.disabled) return;
    S.topo = t; S.devDirty = true;
  } catch { /* retry next round */ }
}
function selectIp(ip) {
  const h = S.hosts.get(ip);
  const dev = h && !isRemote(h) ? S.devices.get(h.dev) : null;
  select(dev ? { type: 'host', ip, ips: dev.ips, dev: dev.key } : { type: 'host', ip });
}
$('#panel-body').addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]');
  if (act && S.sel) {
    const ip = S.sel.ip;
    if (act.dataset.act === 'trace') {
      S.traces.set(ip, { status: 'running', hops: [], started: Date.now() / 1000 });
      api(`/api/trace?ip=${encodeURIComponent(ip)}&start=1${homeQuery(S.homeSet, S.home)}`).then((t) => S.traces.set(ip, t.error ? { status: 'error', error: t.error, hops: [] } : t));
      setTimeout(loadRoutes, 20000); setTimeout(loadRoutes, 45000);
    } else if (act.dataset.act === 'shodan') {
      S.shodan.set(ip, { loading: true });
      api(`/api/shodan?ip=${encodeURIComponent(ip)}`).then((s) => S.shodan.set(ip, s)).catch((err) => S.shodan.set(ip, { error: String(err) }));
    }
    refreshPanel(); return;
  }
  const asnEl = e.target.closest('[data-asn], .asnrow');
  if (asnEl) {
    const asn = +(asnEl.dataset.asn || asnEl.dataset.ip);
    S.asnOpen = S.asnOpen === asn && asnEl.dataset.asn ? null : asn;
    if (S.asnOpen && !S.asn.has(asn)) {
      S.asn.set(asn, { loading: true });
      api(`/api/asn?asn=${asn}`).then((a) => { S.asn.set(asn, a); refreshPanel(); });
    }
    refreshPanel(); return;
  }
  const trEl = e.target.closest('tr[data-trunk]');
  if (trEl && !e.target.closest('.asn-link')) { flyTo(trEl.dataset.mid.split(',').map(Number)); showBackbone(trEl.dataset.trunk); return; }
  const cabEl = e.target.closest('tr[data-cable]');
  if (cabEl && !e.target.closest('a') && S.hi && S.hi.all) {   // one cable of a landing, or all of them again
    const only = S.hi.cables.size === 1 && S.hi.cables.has(cabEl.dataset.cable);
    S.hi.cables = only ? new Set(S.hi.all) : new Set([cabEl.dataset.cable]);
    document.querySelectorAll('tr[data-cable]').forEach((r) => r.classList.toggle('sel', !only && r === cabEl));
    return;
  }
  const infEl = e.target.closest('tr[data-infra]');
  if (infEl) {
    const [type, i] = infEl.dataset.infra.split(':');
    if (type === 'landing') showLanding({ type, i: +i }); else showInfraItem({ type, i: +i });
    return;
  }
  const facEl = e.target.closest('[data-fac]');
  if (facEl) { showInfraItem({ type: 'fac', i: +facEl.dataset.fac }); return; }
  const ixEl = e.target.closest('[data-ix]');
  if (ixEl) { showInfraItem({ type: 'ix', i: +ixEl.dataset.ix }); return; }
  const nodeEl = e.target.closest('[data-node]');   // any IP address (hop, router, host, peer): one first-class node, one way in
  if (nodeEl && !e.target.closest('.asn-link')) {
    const ll = nodeEl.dataset.ll || nodeEl.closest('tr[data-ll]')?.dataset.ll;
    if (ll) flyTo(ll.split(',').map(Number));
    openNode(nodeEl.dataset.node);
    return;
  }
  const hopRow = e.target.closest('tr[data-ll]');
  if (hopRow) {
    const ll = hopRow.dataset.ll.split(',').map(Number);
    flyTo(ll);
    let spot = S.hopDots.get(ll[0].toFixed(1) + ',' + ll[1].toFixed(1)), best = 0.5;   // the place's own panel: routers there, who passes through
    if (!spot) for (const d of S.hopDots.values()) { const dd = Math.hypot(d.ll[0] - ll[0], d.ll[1] - ll[1]); if (dd < best) { best = dd; spot = d; } }
    if (spot) showHop(spot.key);
    return;
  }
  const sw = e.target.closest('[data-switch]');
  if (sw) { S.sel.ip = sw.dataset.switch; refreshPanel(); return; }
});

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
      { html: `<details class="more"><summary>More detail: observed routers and routing peers</summary>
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

// ------------------------------------------------------------------ boot
async function loadSnapshot() {
  const snap = await (await fetch('/api/snapshot')).json();
  S.info = snap; S.caps = snap.caps || {};
  for (const m of snap.hosts) upsertHost(m);
  for (const [a, b, n] of snap.flows) { const l = linkFor(a, b); l.isNew = false; if (n) l.name = n; }
  rebuildDevices();
  const mode = $('#mode');
  const src = snap.source === 'tshark' ? 'live · ' + snap.iface : snap.source;
  mode.textContent = src + (snap.geo ? '' : ' · no geo db');
  mode.title = `excluding udp ${(snap.excluding || []).join(', ')}` + (snap.watch?.length ? `\nwatching ${snap.watch.map((w) => w.net + (w.label ? '=' + w.label : '')).join(', ')}` : '');
  mode.className = 'pill ' + (snap.geo ? 'live' : 'warn');
  const want = new URLSearchParams(location.hash.slice(1)).get('ip');
  if (want && S.hosts.has(want)) { if (isRemote(S.hosts.get(want))) switchView('global'); selectIp(want); }
}
function connect() {
  const es = new EventSource('/events');
  es.onopen = () => loadSnapshot().catch(console.error);
  es.onmessage = (e) => { try { onBatch(JSON.parse(e.data)); } catch (err) { console.error(err); } };
  es.onerror = () => { const m = $('#mode'); m.textContent = 'reconnecting…'; m.className = 'pill warn'; };
}
addEventListener('resize', resize);
$('#color').value = S.mode;
$('#globe').classList.toggle('on', S.globe); $('#globe').textContent = S.globe ? '🌐 Globe' : '▭ Flat';
$('#inbound').classList.toggle('on', S.inboundOnly);
setFade(S.fade); setInfra(S.showInfra); setBackbone(S.showBackbone); setTrunks(S.showTrunks); loadInfra();
buildLegend(); resize(); switchView(S.view); connect();
loadRoutes(); setInterval(loadRoutes, 20000); loadKept();
// Active ping (opt-in on the server, --ping-hosts): ask about one busy host with a precise plain-GeoIP place at a time.
// The server probes each host at most once a day and spaces probes out; this only walks the list.
const pinged = new Set();
setInterval(async () => {
  if (!S.caps.ping || !S.homeSet || document.hidden) return;
  const h = [...S.hosts.values()].filter((x) => isRemote(x) && !pinged.has(x.ip) && x.geo && x.geo.lat != null && +x.geo.radius < 500 && !x.unplaced &&   // an unknown place is never pinged
    !x.geo.loc_src && !x.pop && !x.edge && !x.anycast && !x.unknown).sort((a, b) => b.act - a.act)[0];
  if (!h) return;
  try {
    const r = await api(`/api/ping?ip=${encodeURIComponent(h.ip)}`);
    if (r.pending) return;                       // try again next tick
    pinged.add(h.ip);
    if (r.rtt != null) { h.pingMs = r.rtt; placeGlobal(h); }
  } catch { pinged.add(h.ip); }
}, 4000);
pollTraceQueue(); setInterval(pollTraceQueue, 5000);
loadCities(); loadPops(); setTimeout(loadPops, 15000); setInterval(loadPops, 600000);
locateHome(false);
loadTopology(); setInterval(loadTopology, 30000);
requestAnimationFrame(frame);
