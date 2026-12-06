/* pewpew — live packet map. Canvas renderer, two views (home LAN graph / global map). */
'use strict';

const CAT = {
  tls:  { c: '#38bdf8', l: 'TLS / HTTPS' },
  quic: { c: '#a78bfa', l: 'QUIC' },
  http: { c: '#fbbf24', l: 'HTTP' },
  dns:  { c: '#34d399', l: 'DNS / mDNS' },
  ssh:  { c: '#f472b6', l: 'SSH' },
  icmp: { c: '#facc15', l: 'ICMP' },
  lan:  { c: '#94a3b8', l: 'ARP / DHCP / SSDP' },
  tcp:  { c: '#60a5fa', l: 'TCP other' },
  udp:  { c: '#fb7185', l: 'UDP other' },
};
const KIND_COLOR = { self: '#38bdf8', gateway: '#f59e0b', local: '#a3e635', multicast: '#64748b',
                     internet: '#c084fc', remote: '#f43f5e' };
const PORTS = { 20: 'ftp-data', 21: 'ftp', 22: 'ssh', 23: 'telnet', 25: 'smtp', 53: 'dns', 67: 'dhcp', 68: 'dhcp',
  80: 'http', 110: 'pop3', 123: 'ntp', 137: 'netbios', 138: 'netbios', 143: 'imap', 161: 'snmp', 443: 'https',
  445: 'smb', 465: 'smtps', 514: 'syslog', 546: 'dhcpv6', 547: 'dhcpv6', 554: 'rtsp', 587: 'submission',
  853: 'dns-over-tls', 993: 'imaps', 995: 'pop3s', 1883: 'mqtt', 1900: 'ssdp', 3389: 'rdp', 3478: 'stun',
  5223: 'apns', 5228: 'google-push', 5353: 'mdns', 5355: 'llmnr', 7000: 'airplay', 8008: 'chromecast',
  8009: 'chromecast', 8080: 'http-alt', 8443: 'https-alt', 8883: 'mqtts', 32400: 'plex', 41641: 'tailscale',
  51820: 'wireguard' };
const TZ_HOME = { // rough default home location from browser timezone (shift-click map to set precisely)
  'America/Los_Angeles': [-122.4, 37.77], 'America/Denver': [-104.99, 39.74], 'America/Phoenix': [-112.07, 33.45],
  'America/Chicago': [-87.63, 41.88], 'America/New_York': [-74.0, 40.71], 'America/Toronto': [-79.38, 43.65],
  'America/Vancouver': [-123.12, 49.28], 'America/Anchorage': [-149.9, 61.2], 'Pacific/Honolulu': [-157.86, 21.3],
  'America/Mexico_City': [-99.13, 19.43], 'America/Sao_Paulo': [-46.63, -23.55], 'Europe/London': [-0.13, 51.5],
  'Europe/Paris': [2.35, 48.86], 'Europe/Berlin': [13.4, 52.52], 'Europe/Amsterdam': [4.9, 52.37],
  'Europe/Madrid': [-3.7, 40.42], 'Europe/Rome': [12.5, 41.9], 'Europe/Stockholm': [18.07, 59.33],
  'Asia/Tokyo': [139.69, 35.68], 'Asia/Seoul': [126.98, 37.57], 'Asia/Shanghai': [121.47, 31.23],
  'Asia/Singapore': [103.82, 1.35], 'Asia/Kolkata': [77.21, 28.61], 'Australia/Sydney': [151.21, -33.87],
  'Pacific/Auckland': [174.76, -36.85] };
const UNLOCATED = [-128, -52]; // southern Pacific — parking spot for IPs with no geo

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtB = (n) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return (i ? n.toFixed(1) : n) + ' ' + u[i]; };
const fmtBits = (bps) => { const u = ['b', 'Kb', 'Mb', 'Gb']; let i = 0; while (bps >= 1000 && i < 3) { bps /= 1000; i++; } return (i ? bps.toFixed(1) : Math.round(bps)) + ' ' + u[i]; };
const ago = (t) => { const s = Math.max(0, Date.now() / 1000 - t); return s < 60 ? Math.round(s) + 's ago' : s < 3600 ? Math.round(s / 60) + 'm ago' : (s / 3600).toFixed(1) + 'h ago'; };
const isV6 = (ip) => ip.includes(':');

// ------------------------------------------------------------------ state
const S = {
  view: localStorage.getItem('pewpew.view') || 'global',
  hosts: new Map(),       // ip -> host
  links: new Map(),       // "a|b" -> {a,b,act,last,cat}
  devices: new Map(),     // home-view nodes
  devLinks: new Map(),
  proj: [], flashes: [],
  hidden: new Set(JSON.parse(localStorage.getItem('pewpew.hidden') || '[]')),
  sel: null, hover: null, paused: false, info: {},
  zt: { home: d3.zoomIdentity, global: d3.zoomIdentity },
  home: JSON.parse(localStorage.getItem('pewpew.home') || 'null')
        || TZ_HOME[Intl.DateTimeFormat().resolvedOptions().timeZone] || [0, 20],
  homeSet: !!localStorage.getItem('pewpew.home'),
  buckets: new Map(), devDirty: true,
};
const homeNode = { gx: 0, gy: 0 };
const internetNode = { key: 'internet', kind: 'internet', label: 'Internet', ips: [], act: 0 };

// ------------------------------------------------------------------ canvas & projection
const cv = $('#map'), ctx = cv.getContext('2d');
let W = 0, H = 0, DPR = 1;
const projection = d3.geoNaturalEarth1();
let world = null, landPath = null, borderPath = null, gratPath = null, spherePath = null;

function resize() {
  DPR = window.devicePixelRatio || 1;
  W = innerWidth; H = innerHeight;
  cv.width = W * DPR; cv.height = H * DPR;
  projection.fitExtent([[16, 56], [W - 16, H - 40]], { type: 'Sphere' });
  const gp = d3.geoPath(projection);
  spherePath = new Path2D(gp({ type: 'Sphere' }));
  gratPath = new Path2D(gp(d3.geoGraticule10()));
  if (world) {
    landPath = new Path2D(gp(topojson.feature(world, world.objects.countries)));
    borderPath = new Path2D(gp(topojson.mesh(world, world.objects.countries, (a, b) => a !== b)));
  }
  [homeNode.gx, homeNode.gy] = projection(S.home);
  for (const h of S.hosts.values()) placeGlobal(h);
  internetNode.fx = W / 2; internetNode.fy = 100;
  sim.force('x', d3.forceX(W / 2).strength(0.03)).force('y', d3.forceY(H / 2 + 40).strength(0.05));
  S.devDirty = true;
}

fetch('https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json')
  .then((r) => r.json()).then((w) => { world = w; resize(); })
  .catch(() => console.warn('world map failed to load; drawing graticule only'));

// ------------------------------------------------------------------ hosts
function label(h) {
  if (!h) return '?';
  if (h.kind === 'self') return 'This machine';
  if (h.names && h.names.length) return h.names[h.names.length - 1];
  if (h.vendor) return h.vendor;
  return h.ip;
}

function placeGlobal(h) {
  if (h.kind !== 'remote') return;
  const ll = (h.geo && h.geo.lat != null) ? [h.geo.lon, h.geo.lat] : UNLOCATED;
  const key = ll[0].toFixed(1) + ',' + ll[1].toFixed(1);
  if (h.bkey !== key) { // new location bucket -> spiral slot so co-located IPs don't stack exactly
    h.bkey = key;
    h.slot = S.buckets.get(key) || 0;
    S.buckets.set(key, h.slot + 1);
  }
  const p = projection(ll) || [0, 0];
  const a = h.slot * 2.4, r = 1.6 * Math.sqrt(h.slot);
  h.gx = p[0] + r * Math.cos(a); h.gy = p[1] + r * Math.sin(a);
}

function upsertHost(m) {
  let h = S.hosts.get(m.ip);
  if (!h) { h = { act: 0, seen: 0 }; S.hosts.set(m.ip, h); }
  const kindChanged = h.kind !== m.kind || h.mac !== m.mac || h.names?.length !== m.names?.length;
  Object.assign(h, m);
  placeGlobal(h);
  if (h.kind !== 'remote' && kindChanged) S.devDirty = true;
  return h;
}

// ------------------------------------------------------------------ home-view devices (merge a host's IPv6 addrs into its IPv4 node by MAC)
function rebuildDevices() {
  S.devDirty = false;
  const macOwner = new Map();
  for (const h of S.hosts.values())
    if (h.kind !== 'remote' && h.kind !== 'self' && !isV6(h.ip) && h.mac && !macOwner.has(h.mac)) macOwner.set(h.mac, h.ip);
  const keyOf = (h) => {
    if (h.kind === 'remote') return 'internet';
    if (h.kind === 'self') return 'self';
    if (h.kind === 'multicast') return isV6(h.ip) ? 'mcast6' : h.ip;
    if (isV6(h.ip) && h.mac) return macOwner.get(h.mac) || 'mac:' + h.mac;
    return h.ip;
  };
  const rank = { self: 4, gateway: 3, local: 2, multicast: 1 };
  for (const d of S.devices.values()) { d.ips = []; d.kind = null; }
  for (const h of S.hosts.values()) {
    const k = keyOf(h); h.dev = k;
    if (k === 'internet') continue;
    let d = S.devices.get(k);
    if (!d) {
      d = { key: k, ips: [], act: 0, x: W / 2 + (Math.random() - .5) * 200, y: H / 2 + (Math.random() - .5) * 200 };
      S.devices.set(k, d);
    }
    d.ips.push(h.ip);
    if (!d.kind || rank[h.kind] > rank[d.kind]) d.kind = h.kind;
  }
  for (const [k, d] of S.devices) if (!d.ips.length) S.devices.delete(k);
  for (const d of S.devices.values()) {
    const hs = d.ips.map((ip) => S.hosts.get(ip));
    const v4 = hs.find((h) => !isV6(h.ip)) || hs[0];
    d.primary = v4.ip;
    const named = hs.find((h) => h.names && h.names.length);
    if (d.kind === 'self') d.label = 'This machine';
    else if (d.kind === 'gateway') d.label = 'Router' + (v4.vendor ? ' · ' + v4.vendor : '');
    else if (d.key === 'mcast6') d.label = 'IPv6 multicast';
    else if (d.kind === 'multicast') d.label = d.primary === '255.255.255.255' || d.primary.endsWith('.255') ? 'broadcast' : 'multicast ' + d.primary;
    else d.label = named ? label(named) : (v4.vendor || d.primary);
    d.sub = d.kind === 'self' || d.kind === 'gateway' ? d.primary : (d.label === d.primary ? '' : d.primary);
    if (d.kind === 'gateway') { d.fx = W / 2; d.fy = Math.max(230, H * 0.36); } else { d.fx = d.fy = null; }
  }
  rebuildDevLinks();
  const nodes = [...S.devices.values(), internetNode];
  sim.nodes(nodes);
  sim.force('link').links([...S.devLinks.values()]);
  sim.alpha(Math.max(sim.alpha(), 0.3)).restart();
}

function gatewayDev() { for (const d of S.devices.values()) if (d.kind === 'gateway') return d; return null; }

function devOf(ip) {
  const h = S.hosts.get(ip);
  if (!h) return null;
  if (h.kind === 'remote') return internetNode;
  return S.devices.get(h.dev) || null;
}

function devLink(a, b, pair) {
  if (!a || !b || a === b) return null;
  const k = a.key < b.key ? a.key + '|' + b.key : b.key + '|' + a.key;
  let l = S.devLinks.get(k);
  if (!l) { l = { key: k, source: a, target: b, act: 0, pair: null, cat: 'udp' }; S.devLinks.set(k, l); }
  if (pair) l.pair = pair;
  return l;
}

function rebuildDevLinks() {
  S.devLinks.clear();
  const gw = gatewayDev();
  for (const l of S.links.values()) devLinksFor(l, gw);
}

function devLinksFor(l, gw) {
  const da = devOf(l.a), db = devOf(l.b);
  if (!da || !db) return [];
  if (da === internetNode || db === internetNode) {
    const loc = da === internetNode ? db : da;
    if (!gw || loc === gw) return [devLink(loc, internetNode, [l.a, l.b])];
    return [devLink(loc, gw, [l.a, l.b]), devLink(gw, internetNode, null)];
  }
  return [devLink(da, db, [l.a, l.b])];
}

const sim = d3.forceSimulation([])
  .force('link', d3.forceLink([]).id((d) => d.key).distance((l) => l.target === internetNode || l.source === internetNode ? 170 : 130).strength(0.12))
  .force('charge', d3.forceManyBody().strength(-700).distanceMax(600))
  .force('collide', d3.forceCollide(48))
  .alphaDecay(0.02).velocityDecay(0.35)
  .stop(); // ticked manually in the render loop

// ------------------------------------------------------------------ events
function linkFor(s, d) {
  const k = s < d ? s + '|' + d : d + '|' + s;
  let l = S.links.get(k);
  if (!l) { l = { k, a: s < d ? s : d, b: s < d ? d : s, act: 0, last: 0, cat: 'udp', cats: {} }; S.links.set(k, l); l.isNew = true; }
  return l;
}

let lastStats = null, statT = performance.now();
function onBatch(msg) {
  for (const m of msg.meta) upsertHost(m);
  const now = performance.now();
  if (S.devDirty) rebuildDevices();
  const gw = gatewayDev();
  for (const [s, d, cat, n, bytes] of msg.ev) {
    const hs = S.hosts.get(s), hd = S.hosts.get(d);
    if (!hs || !hd) continue;
    const bump = Math.min(3, 0.4 + Math.log10(1 + bytes) * 0.35);
    hs.act += bump; hd.act += bump; hs.seen = hd.seen = now;
    const l = linkFor(s, d);
    l.act += bump; l.last = now;
    l.cats[cat] = (l.cats[cat] || 0) + n;
    if (l.cats[cat] >= (l.cats[l.cat] || 0)) l.cat = cat;
    let dl = [];
    if (l.isNew) { l.isNew = false; dl = devLinksFor(l, gw); sim.force('link').links([...S.devLinks.values()]); sim.alpha(Math.max(sim.alpha(), .1)); }
    else dl = devLinksFor(l, gw);
    for (const x of dl) if (x) { x.act += bump; x.cat = l.cat; }
    const ds = devOf(s), dd = devOf(d);
    if (ds) ds.act += bump; if (dd) dd.act += bump;
    if (S.paused || S.hidden.has(cat)) continue;
    spawn(hs, hd, ds, dd, gw, cat, n, bytes, now);
  }
  // stats
  if (lastStats && now - statT > 900) {
    const dt = (now - statT) / 1000;
    $('#st-pps').textContent = Math.round((msg.stats.pkts - lastStats.pkts) / dt).toLocaleString();
    $('#st-bps').textContent = fmtBits((msg.stats.bytes - lastStats.bytes) * 8 / dt);
    $('#st-hosts').textContent = msg.stats.hosts.toLocaleString();
    lastStats = msg.stats; statT = now;
  } else if (!lastStats) { lastStats = msg.stats; statT = now; }
}

const MAX_PROJ = 2500;
function spawn(hs, hd, ds, dd, gw, cat, n, bytes, now) {
  const crowd = S.proj.length > MAX_PROJ * 0.6;
  const count = crowd ? 1 : Math.min(n, 4);
  if (S.proj.length > MAX_PROJ) return;
  const size = Math.min(3.2, 1.1 + Math.log10(1 + bytes / n) * 0.55);
  const color = CAT[cat].c;
  for (let i = 0; i < count; i++) {
    const t0 = now + Math.random() * 110;
    if (S.view === 'global') {
      const rs = hs.kind === 'remote', rd = hd.kind === 'remote';
      if (rs === rd) return; // global view only shows internet-bound traffic
      const a = rs ? hs : homeNode, b = rd ? hd : homeNode;
      const dist = Math.hypot(a.gx - b.gx, a.gy - b.gy);
      S.proj.push({ v: 'g', a, b, t0, dur: Math.max(650, Math.min(1900, 500 + dist * 1.4)), color, size, hit: rd ? hd : null });
    } else {
      if (!ds || !dd || ds === dd) return;
      let via = null;
      if ((ds === internetNode || dd === internetNode) && gw && ds !== gw && dd !== gw) via = gw;
      S.proj.push({ v: 'h', a: ds, b: dd, via, t0, dur: via ? 1100 : 750, color, size });
    }
  }
}

// ------------------------------------------------------------------ geometry helpers
function ctrl(ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, d = Math.hypot(dx, dy) || 1;
  let nx = -dy / d, ny = dx / d;
  if (ny > 0) { nx = -nx; ny = -ny; }
  const lift = Math.min(d * 0.28, 160);
  return [(ax + bx) / 2 + nx * lift, (ay + by) / 2 + ny * lift];
}
function bez(ax, ay, cx, cy, bx, by, t) {
  const u = 1 - t;
  return [u * u * ax + 2 * u * t * cx + t * t * bx, u * u * ay + 2 * u * t * cy + t * t * by];
}
function projPos(p, t) {
  if (p.v === 'g') {
    const c = ctrl(p.a.gx, p.a.gy, p.b.gx, p.b.gy);
    return bez(p.a.gx, p.a.gy, c[0], c[1], p.b.gx, p.b.gy, t);
  }
  if (p.via) {
    const [u, v, tt] = t < 0.5 ? [p.a, p.via, t * 2] : [p.via, p.b, (t - 0.5) * 2];
    return [u.x + (v.x - u.x) * tt, u.y + (v.y - u.y) * tt];
  }
  return [p.a.x + (p.b.x - p.a.x) * t, p.a.y + (p.b.y - p.a.y) * t];
}
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
const alpha = (hex, a) => hex + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0');

// ------------------------------------------------------------------ render
let lastFrame = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now;
  const decay = Math.exp(-dt / 1.6);
  for (const h of S.hosts.values()) h.act *= decay;
  for (const l of S.links.values()) l.act *= decay;
  for (const d of S.devices.values()) d.act *= decay;
  for (const l of S.devLinks.values()) l.act *= decay;
  internetNode.act *= decay;

  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.fillStyle = '#04060c'; ctx.fillRect(0, 0, W, H);
  const z = S.zt[S.view];
  ctx.setTransform(DPR * z.k, 0, 0, DPR * z.k, DPR * z.x, DPR * z.y);
  if (S.view === 'global') drawGlobal(now, z.k); else { sim.tick(); clampNodes(); drawHome(now, z.k); }
  drawProjectiles(now, z.k);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  if (S.view === 'global') drawGlobalLabels(z); else drawHomeLabels(z);
  requestAnimationFrame(frame);
}

function clampNodes() { // keep the LAN graph inside the viewport (below the top bar, above the legend)
  for (const d of S.devices.values()) {
    if (d.x == null) continue;
    d.x = Math.max(60, Math.min(W - 60, d.x));
    d.y = Math.max(150, Math.min(H - 80, d.y));
  }
}

function selHas(ip) {
  const s = S.sel; if (!s) return false;
  if (s.type === 'host') return s.ips ? s.ips.includes(ip) : s.ip === ip;
  return s.a === ip || s.b === ip;
}

function drawGlobal(now, k) {
  ctx.fillStyle = '#060b17'; ctx.fill(spherePath);
  ctx.lineWidth = 0.5 / k; ctx.strokeStyle = '#0f1c33'; ctx.stroke(gratPath);
  if (landPath) {
    ctx.fillStyle = '#122039'; ctx.fill(landPath);
    ctx.lineWidth = 0.5 / k; ctx.strokeStyle = '#24406b'; ctx.stroke(borderPath);
  }
  ctx.lineWidth = 0.8 / k; ctx.strokeStyle = '#1a2d4d'; ctx.stroke(spherePath);

  // persistent arcs for recently active remote links
  const selActive = !!S.sel;
  for (const l of S.links.values()) {
    const ha = S.hosts.get(l.a), hb = S.hosts.get(l.b);
    if (!ha || !hb) continue;
    const r = ha.kind === 'remote' ? ha : hb.kind === 'remote' ? hb : null;
    if (!r || (ha.kind === 'remote' && hb.kind === 'remote')) continue;
    const isSel = S.sel && (S.sel.type === 'flow' ? S.sel.a === l.a && S.sel.b === l.b : selHas(l.a) || selHas(l.b));
    const a = selActive ? (isSel ? 0.75 : 0.03) : Math.min(0.45, 0.05 + l.act * 0.12);
    if (a < 0.04 && !isSel) continue;
    const c = ctrl(homeNode.gx, homeNode.gy, r.gx, r.gy);
    ctx.beginPath(); ctx.moveTo(homeNode.gx, homeNode.gy); ctx.quadraticCurveTo(c[0], c[1], r.gx, r.gy);
    ctx.strokeStyle = alpha(CAT[l.cat].c, a); ctx.lineWidth = (isSel ? 1.6 : 0.8) / k; ctx.stroke();
  }
  // remote endpoints
  const idle = now - 10 * 60e3;
  ctx.globalCompositeOperation = 'lighter';
  for (const h of S.hosts.values()) {
    if (h.kind !== 'remote' || h.seen < idle) continue;
    const r = (1.6 + Math.min(4, h.act * 0.9)) / Math.sqrt(k);
    const dim = selActive && !selHas(h.ip) && !(S.sel.type === 'host' && S.sel.peers?.has(h.ip));
    ctx.fillStyle = alpha(h.geo && h.geo.lat != null ? '#f43f5e' : '#94a3b8', dim ? 0.25 : 0.9);
    ctx.beginPath(); ctx.arc(h.gx, h.gy, r, 0, 7); ctx.fill();
    if (h.act > 0.3 && !dim) {
      ctx.fillStyle = alpha('#f43f5e', Math.min(0.35, h.act * 0.1));
      ctx.beginPath(); ctx.arc(h.gx, h.gy, r * 3, 0, 7); ctx.fill();
    }
    if (selHas(h.ip)) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2 / k; ctx.beginPath(); ctx.arc(h.gx, h.gy, r + 4 / k, 0, 7); ctx.stroke(); }
  }
  // home
  const pulse = 4 + 3 * Math.sin(now / 300);
  ctx.fillStyle = '#38bdf8'; ctx.beginPath(); ctx.arc(homeNode.gx, homeNode.gy, 3.5 / Math.sqrt(k), 0, 7); ctx.fill();
  ctx.strokeStyle = '#38bdf866'; ctx.lineWidth = 1 / k;
  ctx.beginPath(); ctx.arc(homeNode.gx, homeNode.gy, (6 + pulse) / Math.sqrt(k), 0, 7); ctx.stroke();
  ctx.globalCompositeOperation = 'source-over';
}

function drawGlobalLabels(z) {
  const sx = (x) => x * z.k + z.x, sy = (y) => y * z.k + z.y;
  ctx.font = '600 11px -apple-system, sans-serif'; ctx.textBaseline = 'middle';
  ctx.fillStyle = '#7dd3fc'; ctx.fillText(S.homeSet ? 'HOME' : 'HOME (approx)', sx(homeNode.gx) + 12, sy(homeNode.gy));
  const unloc = projection(UNLOCATED);
  if (unloc) { ctx.fillStyle = '#475569'; ctx.font = '10px -apple-system, sans-serif'; ctx.fillText('unlocated IPs', sx(unloc[0]) - 30, sy(unloc[1]) + 22); }
  const top = [...S.hosts.values()].filter((h) => h.kind === 'remote' && (h.act > 0.5 || selHas(h.ip)))
    .sort((a, b) => b.act - a.act).slice(0, 14);
  ctx.font = '11px -apple-system, sans-serif';
  const placed = [];
  for (const h of top) {
    const x = sx(h.gx) + 7, y = sy(h.gy) - 7;
    if (placed.some(([px, py]) => Math.abs(px - x) < 90 && Math.abs(py - y) < 13)) continue;
    placed.push([x, y]);
    const t = label(h);
    ctx.fillStyle = '#04060cbb'; ctx.fillRect(x - 2, y - 7, ctx.measureText(t).width + 4, 14);
    ctx.fillStyle = selHas(h.ip) ? '#fff' : '#fda4af'; ctx.fillText(t, x, y);
  }
}

function drawHome(now, k) {
  const selDev = S.sel && S.sel.type === 'host' ? S.sel.dev : null;
  for (const l of S.devLinks.values()) {
    const a = l.source, b = l.target;
    if (a.x == null || b.x == null) continue;
    const isSel = selDev && (a.key === selDev || b.key === selDev) || (S.sel?.type === 'flow' && l.pair && l.pair[0] === S.sel.a && l.pair[1] === S.sel.b);
    ctx.strokeStyle = alpha(CAT[l.cat]?.c || '#64748b', isSel ? 0.8 : Math.min(0.6, 0.12 + l.act * 0.15));
    ctx.lineWidth = (isSel ? 2 : 1 + Math.min(3, l.act * 0.5)) / Math.sqrt(k);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
  for (const d of [...S.devices.values(), internetNode]) {
    if (d.x == null) continue;
    const base = d.kind === 'self' ? 11 : d.kind === 'gateway' ? 12 : d === internetNode ? 16 : d.kind === 'multicast' ? 6 : 8;
    const col = KIND_COLOR[d.kind] || '#a3e635';
    ctx.globalCompositeOperation = 'lighter';
    if (d.act > 0.2) {
      ctx.fillStyle = alpha(col, Math.min(0.3, d.act * 0.06));
      ctx.beginPath(); ctx.arc(d.x, d.y, base + 4 + Math.min(10, d.act), 0, 7); ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#0a1222'; ctx.strokeStyle = col; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(d.x, d.y, base, 0, 7); ctx.fill(); ctx.stroke();
    if (d === internetNode) { ctx.fillStyle = col; ctx.font = '16px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('☁', d.x, d.y + 1); ctx.textAlign = 'left'; }
    if (selDev === d.key || (S.sel?.type === 'host' && d === internetNode && false)) {
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(d.x, d.y, base + 5, 0, 7); ctx.stroke();
    }
  }
}

function drawHomeLabels(z) {
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const d of [...S.devices.values(), internetNode]) {
    if (d.x == null) continue;
    const x = d.x * z.k + z.x, y = d.y * z.k + z.y + (d === internetNode ? 20 : 14) * z.k;
    ctx.font = '600 11px -apple-system, sans-serif'; ctx.fillStyle = d.kind === 'multicast' ? '#64748b' : '#cbd5e1';
    ctx.fillText(d.label.length > 28 ? d.label.slice(0, 27) + '…' : d.label, x, y);
    if (d.sub) { ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#64748b'; ctx.fillText(d.sub, x, y + 13); }
  }
  ctx.textAlign = 'left';
}

function drawProjectiles(now, k) {
  ctx.globalCompositeOperation = 'lighter';
  const sk = S.view === 'global' ? Math.sqrt(k) : 1;
  let w = 0;
  for (let i = 0; i < S.proj.length; i++) {
    const p = S.proj[i];
    const t = (now - p.t0) / p.dur;
    if (t >= 1) {
      const end = p.v === 'g' ? [p.b.gx, p.b.gy] : [p.b.x, p.b.y];
      if (S.flashes.length < 400) S.flashes.push({ x: end[0], y: end[1], t0: now, color: p.color, v: p.v });
      continue;
    }
    S.proj[w++] = p;
    if (t < 0) continue;
    // trail
    const tail = 0.14;
    ctx.lineCap = 'round';
    let prev = projPos(p, Math.max(0, t - tail));
    for (let j = 1; j <= 5; j++) {
      const tt = Math.max(0, t - tail + (tail * j) / 5);
      const cur = projPos(p, tt);
      ctx.strokeStyle = alpha(p.color, j / 6);
      ctx.lineWidth = (p.size * (0.3 + j * 0.14)) / sk;
      ctx.beginPath(); ctx.moveTo(prev[0], prev[1]); ctx.lineTo(cur[0], cur[1]); ctx.stroke();
      prev = cur;
    }
    ctx.fillStyle = '#ffffffdd';
    ctx.beginPath(); ctx.arc(prev[0], prev[1], (p.size * 0.7) / sk, 0, 7); ctx.fill();
  }
  S.proj.length = w;
  let fw = 0;
  for (const f of S.flashes) {
    const t = (now - f.t0) / 450;
    if (t >= 1 || (f.v === 'g') !== (S.view === 'global')) continue;
    S.flashes[fw++] = f;
    ctx.strokeStyle = alpha(f.color, 0.7 * (1 - t)); ctx.lineWidth = 1.2 / sk;
    ctx.beginPath(); ctx.arc(f.x, f.y, (2 + t * 10) / sk, 0, 7); ctx.stroke();
  }
  S.flashes.length = fw;
  ctx.globalCompositeOperation = 'source-over';
}

// ------------------------------------------------------------------ interaction
const zoom = d3.zoom().scaleExtent([0.5, 40])
  .filter((e) => !e.shiftKey && (e.type !== 'mousedown' || e.button === 0))
  .on('zoom', (e) => { S.zt[S.view] = e.transform; });
d3.select(cv).call(zoom).on('dblclick.zoom', null);

function hitTest(mx, my) {
  const z = S.zt[S.view];
  const [wx, wy] = z.invert([mx, my]);
  const tol = 9 / z.k;
  if (S.view === 'global') {
    if (Math.hypot(wx - homeNode.gx, wy - homeNode.gy) < tol * 1.3) return { type: 'home' };
    let best = null, bd = tol;
    const idle = performance.now() - 10 * 60e3;
    for (const h of S.hosts.values()) {
      if (h.kind !== 'remote' || h.seen < idle) continue;
      const d = Math.hypot(wx - h.gx, wy - h.gy);
      if (d < bd) { bd = d; best = h; }
    }
    if (best) return { type: 'host', ip: best.ip };
    let bl = null; bd = 5 / z.k;
    for (const l of S.links.values()) {
      if (l.act < 0.05) continue;
      const ha = S.hosts.get(l.a), hb = S.hosts.get(l.b);
      const r = ha?.kind === 'remote' ? ha : hb?.kind === 'remote' ? hb : null;
      if (!r || (ha.kind === 'remote' && hb.kind === 'remote')) continue;
      const c = ctrl(homeNode.gx, homeNode.gy, r.gx, r.gy);
      let prev = [homeNode.gx, homeNode.gy];
      for (let i = 1; i <= 16; i++) {
        const p = bez(homeNode.gx, homeNode.gy, c[0], c[1], r.gx, r.gy, i / 16);
        const d = segDist(wx, wy, prev[0], prev[1], p[0], p[1]);
        if (d < bd) { bd = d; bl = l; }
        prev = p;
      }
    }
    if (bl) return { type: 'flow', a: bl.a, b: bl.b };
    return null;
  }
  let best = null, bd = 20 / Math.max(1, z.k) + 6;
  for (const d of [...S.devices.values(), internetNode]) {
    const dd = Math.hypot(wx - d.x, wy - d.y);
    if (dd < bd) { bd = dd; best = d; }
  }
  if (best === internetNode) return { type: 'internet' };
  if (best) return { type: 'host', ip: best.primary, ips: best.ips, dev: best.key };
  let bl = null; bd = 6 / z.k;
  for (const l of S.devLinks.values()) {
    if (!l.pair) continue;
    const d = segDist(wx, wy, l.source.x, l.source.y, l.target.x, l.target.y);
    if (d < bd) { bd = d; bl = l; }
  }
  if (bl) return { type: 'flow', a: bl.pair[0] < bl.pair[1] ? bl.pair[0] : bl.pair[1], b: bl.pair[0] < bl.pair[1] ? bl.pair[1] : bl.pair[0] };
  return null;
}

let downAt = null;
cv.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
cv.addEventListener('click', (e) => {
  if (downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return; // was a drag
  if (e.shiftKey && S.view === 'global') {
    const [wx, wy] = S.zt.global.invert([e.clientX, e.clientY]);
    const ll = projection.invert([wx, wy]);
    if (ll && isFinite(ll[0])) {
      S.home = ll; S.homeSet = true; localStorage.setItem('pewpew.home', JSON.stringify(ll));
      [homeNode.gx, homeNode.gy] = projection(ll); updateHint();
    }
    return;
  }
  const hit = hitTest(e.clientX, e.clientY);
  if (!hit) return select(null);
  if (hit.type === 'home') {
    const selfDev = S.devices.get('self');
    return select(selfDev ? { type: 'host', ip: selfDev.primary, ips: selfDev.ips, dev: 'self' } : null);
  }
  if (hit.type === 'internet') return switchView('global');
  select(hit);
});
cv.addEventListener('mousemove', (e) => {
  const hit = hitTest(e.clientX, e.clientY);
  cv.classList.toggle('hot', !!hit);
  const tip = $('#tip');
  if (!hit) { tip.style.display = 'none'; return; }
  let html = '';
  if (hit.type === 'host') {
    const h = S.hosts.get(hit.ip);
    const dev = hit.dev && S.devices.get(hit.dev);
    const geo = h?.geo && (h.geo.city || h.geo.country) ? ' · ' + esc([h.geo.city, h.geo.country].filter(Boolean).join(', ')) : '';
    html = `<b>${esc(dev ? dev.label : label(h))}</b>${geo}<br><span class="ip">${esc(hit.ip)}</span>`;
  } else if (hit.type === 'flow') {
    html = `<b>${esc(label(S.hosts.get(hit.a)))}</b> ⇄ <b>${esc(label(S.hosts.get(hit.b)))}</b>`;
  } else if (hit.type === 'home') html = '<b>Home</b> — click for this machine';
  else if (hit.type === 'internet') html = '<b>Internet</b> — click for global view';
  tip.innerHTML = html; tip.style.display = 'block';
  tip.style.left = Math.min(innerWidth - 260, e.clientX + 14) + 'px'; tip.style.top = (e.clientY + 14) + 'px';
});
cv.addEventListener('mouseleave', () => { $('#tip').style.display = 'none'; });

function switchView(v) {
  S.view = v; localStorage.setItem('pewpew.view', v);
  S.proj.length = 0; S.flashes.length = 0;
  document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  d3.select(cv).call(zoom.transform, S.zt[v]);
  updateHint();
}
document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
$('#pause').addEventListener('click', togglePause);
function togglePause() {
  S.paused = !S.paused;
  $('#pause').classList.toggle('on', S.paused);
  $('#pause').textContent = S.paused ? '▶ Resume' : '❚❚ Pause';
}
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.key === '1' || e.key === 'h') switchView('home');
  else if (e.key === '2' || e.key === 'g') switchView('global');
  else if (e.key === ' ') { e.preventDefault(); togglePause(); }
  else if (e.key === 'Escape') select(null);
  else if (e.key === '0') d3.select(cv).transition().duration(400).call(zoom.transform, d3.zoomIdentity);
});
$('#close').addEventListener('click', () => select(null));

function buildLegend() {
  const el = $('#legend'); el.innerHTML = '';
  for (const [k, v] of Object.entries(CAT)) {
    const s = document.createElement('span');
    s.innerHTML = `<i style="background:${v.c};box-shadow:0 0 6px ${v.c}"></i>${v.l}`;
    s.classList.toggle('off', S.hidden.has(k));
    s.onclick = () => {
      S.hidden.has(k) ? S.hidden.delete(k) : S.hidden.add(k);
      s.classList.toggle('off', S.hidden.has(k));
      localStorage.setItem('pewpew.hidden', JSON.stringify([...S.hidden]));
    };
    el.appendChild(s);
  }
}
function updateHint() {
  $('#hint').innerHTML = S.view === 'global'
    ? `scroll/drag to zoom & pan · click a dot or arc for details · <b>shift-click</b> to ${S.homeSet ? 'move' : 'set'} home · 1/2 switch view · 0 reset zoom`
    : 'drag to pan · click a device or link for details · click ☁ for global · 1/2 switch view · 0 reset zoom';
}

// ------------------------------------------------------------------ detail panel
let panelTimer = null, panelReq = 0;
function select(sel) {
  S.sel = sel;
  clearInterval(panelTimer);
  if (!sel) { $('#panel').hidden = true; return; }
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = '<div class="empty">loading…</div>';
  refreshPanel();
  panelTimer = setInterval(() => { if (!S.paused) refreshPanel(); }, 1000);
}

async function refreshPanel() {
  const sel = S.sel; if (!sel) return;
  const id = ++panelReq;
  const url = sel.type === 'host' ? `/api/host?ip=${encodeURIComponent(sel.ip)}`
    : `/api/flow?a=${encodeURIComponent(sel.a)}&b=${encodeURIComponent(sel.b)}`;
  let d;
  try { d = await (await fetch(url)).json(); } catch { return; }
  if (id !== panelReq || S.sel !== sel) return;
  if (d.error) { $('#panel-body').innerHTML = `<div class="empty">${esc(d.error)}</div>`; return; }
  const scroll = $('#panel').scrollTop;
  if (sel.type === 'host') { sel.peers = new Set(d.peers.map((p) => p[0])); renderHost(d, sel); }
  else renderFlow(d);
  $('#panel').scrollTop = scroll;
}

function bars(rows, fmt, cls = '', key = (r) => r[0], lab = (r) => r[0]) {
  if (!rows.length) return '<div class="empty">none yet</div>';
  const max = Math.max(...rows.map((r) => r[1]));
  return '<div class="bars">' + rows.map((r) =>
    `<div class="${cls}" data-ip="${esc(key(r))}"><span class="lbl" title="${esc(lab(r))}">${esc(lab(r))}</span>` +
    `<span class="b" style="width:${(100 * r[1] / max).toFixed(1)}%"></span><span class="n">${fmt(r[1])}</span></div>`).join('') + '</div>';
}

function pktTable(rows, me) {
  if (!rows.length) return '<div class="empty">no packets yet</div>';
  return '<table class="pk">' + rows.slice(0, 60).map(([ts, s, d, proto, len, sp, dp, info]) => {
    const out = me ? me.includes(s) : null;
    const dir = me ? (out ? '<span class="out">↑</span>' : '<span class="in">↓</span>') : '';
    const peer = me ? (out ? d : s) : `${s} → ${d}`;
    const t = new Date(ts * 1000).toTimeString().slice(0, 8);
    return `<tr><td>${t}</td><td>${dir}</td><td>${esc(proto)}</td><td>${len}</td><td class="info">${esc(me ? label(S.hosts.get(peer)) || peer : peer)}<br>${esc(info)}</td></tr>`;
  }).join('') + '</table>';
}

function kindBadge(kind) {
  const c = KIND_COLOR[kind] || '#94a3b8';
  return `<span class="badge" style="color:${c}">${esc(kind)}</span>`;
}

function renderHost(d, sel) {
  const dev = sel.dev && S.devices.get(sel.dev);
  const title = dev ? dev.label : label(d);
  const g = d.geo || {};
  const loc = [g.city, g.country].filter(Boolean).join(', ');
  const portLab = (r) => r[0] + (PORTS[r[0]] ? ' ' + PORTS[r[0]] : '');
  const html = `
    <h2>${esc(title)}${kindBadge(d.kind)}</h2>
    <div class="sub">${esc(d.ip)}</div>
    ${sel.ips && sel.ips.length > 1 ? `<h3>Addresses</h3><div class="chips">${sel.ips.map((ip) =>
      `<span class="chip ${ip === d.ip ? 'on' : ''}" data-switch="${esc(ip)}">${esc(ip)}</span>`).join('')}</div>` : ''}
    <h3>Identity</h3>
    <dl class="kv">
      ${d.names.length ? `<dt>names</dt><dd>${d.names.map(esc).join('<br>')}</dd>` : ''}
      ${d.mac ? `<dt>MAC</dt><dd>${esc(d.mac)}${d.vendor ? ' · ' + esc(d.vendor) : ''}</dd>` : ''}
      ${d.kind === 'remote' ? `<dt>location</dt><dd>${loc ? esc(loc) : 'unknown'}${g.radius ? ` <span class="empty">(±${esc(g.radius)} km)</span>` : ''}</dd>` : ''}
      <dt>first seen</dt><dd>${ago(d.first)}</dd>
      <dt>last seen</dt><dd>${ago(d.last)}</dd>
    </dl>
    <h3>Traffic · last 60s</h3>
    <canvas class="spark" id="spark"></canvas>
    <dl class="kv" style="margin-top:6px">
      <dt>sent</dt><dd><span class="out">↑</span> ${fmtB(d.bytes_out)}</dd>
      <dt>received</dt><dd><span class="in">↓</span> ${fmtB(d.bytes_in)}</dd>
      <dt>packets</dt><dd>${d.pkts.toLocaleString()}</dd>
    </dl>
    <h3>Protocols</h3>${bars(d.protos, (n) => n.toLocaleString())}
    <h3>Ports</h3>${bars(d.ports, (n) => n.toLocaleString(), '', (r) => r[0], portLab)}
    <h3>Talking to <span class="empty">(click to jump)</span></h3>
    ${bars(d.peers, fmtB, 'peer', (r) => r[0], (r) => { const h = S.hosts.get(r[0]); const l = label(h); return l === r[0] ? r[0] : `${l}  (${r[0]})`; })}
    <h3>Recent packets</h3>${pktTable(d.recent, sel.ips || [d.ip])}`;
  $('#panel-body').innerHTML = html;
  drawSpark($('#spark'), d.rate);
}

function renderFlow(d) {
  const la = label(d.a), lb = label(d.b);
  $('#panel-body').innerHTML = `
    <h2>${esc(la)} ⇄ ${esc(lb)}</h2>
    <div class="sub">${esc(d.a.ip)} ⇄ ${esc(d.b.ip)}</div>
    <h3>Endpoints <span class="empty">(click to jump)</span></h3>
    <div class="chips"><span class="chip" data-switch-host="${esc(d.a.ip)}">${esc(la)}</span><span class="chip" data-switch-host="${esc(d.b.ip)}">${esc(lb)}</span></div>
    <h3>Volume</h3>
    <dl class="kv">
      <dt>${esc(la).slice(0, 14)} →</dt><dd>${fmtB(d.ab)}</dd>
      <dt>← ${esc(lb).slice(0, 14)}</dt><dd>${fmtB(d.ba)}</dd>
      <dt>packets</dt><dd>${d.pkts.toLocaleString()}</dd>
      <dt>active</dt><dd>${ago(d.first)} → ${ago(d.last)}</dd>
    </dl>
    <h3>Protocols</h3>${bars(d.protos, (n) => n.toLocaleString())}
    <h3>Recent packets</h3>${pktTable(d.recent, null)}`;
}

function drawSpark(c, rate) {
  const w = c.clientWidth, h = c.clientHeight;
  c.width = w * DPR; c.height = h * DPR;
  const g = c.getContext('2d'); g.scale(DPR, DPR);
  const nowS = Math.floor(Date.now() / 1000), N = 60;
  const m = new Map(rate.map((r) => [r[0], r[1]]));
  const vals = Array.from({ length: N }, (_, i) => m.get(nowS - N + 1 + i) || 0);
  const max = Math.max(1, ...vals);
  g.beginPath(); g.moveTo(0, h);
  vals.forEach((v, i) => g.lineTo((i / (N - 1)) * w, h - 3 - (v / max) * (h - 8)));
  g.lineTo(w, h); g.closePath();
  g.fillStyle = '#38bdf833'; g.fill();
  g.strokeStyle = '#38bdf8'; g.lineWidth = 1.2; g.stroke();
  g.fillStyle = '#7d8ba3'; g.font = '10px -apple-system, sans-serif';
  g.fillText('peak ' + fmtBits(max * 8) + '/s', 6, 12);
}

$('#panel-body').addEventListener('click', (e) => {
  const sw = e.target.closest('[data-switch]');
  if (sw) { S.sel.ip = sw.dataset.switch; refreshPanel(); return; }
  const sh = e.target.closest('[data-switch-host], .peer');
  if (sh) {
    const ip = sh.dataset.switchHost || sh.dataset.ip;
    const h = S.hosts.get(ip);
    const dev = h && h.kind !== 'remote' ? S.devices.get(h.dev) : null;
    select(dev ? { type: 'host', ip, ips: dev.ips, dev: dev.key } : { type: 'host', ip });
  }
});

// ------------------------------------------------------------------ boot
async function loadSnapshot() {
  const snap = await (await fetch('/api/snapshot')).json();
  S.info = snap;
  for (const m of snap.hosts) upsertHost(m);
  for (const [a, b] of snap.flows) linkFor(a, b).isNew = false;
  rebuildDevices();
  const mode = $('#mode');
  mode.textContent = `${snap.mode}${snap.mode === 'live' ? ' · ' + snap.iface : ''}${snap.geo ? '' : ' · no geo db'}`;
  mode.className = 'pill ' + (snap.geo ? 'live' : 'warn');
}

function connect() {
  const es = new EventSource('/events');
  es.onopen = () => loadSnapshot().catch(console.error);
  es.onmessage = (e) => { try { onBatch(JSON.parse(e.data)); } catch (err) { console.error(err); } };
  es.onerror = () => { const m = $('#mode'); m.textContent = 'reconnecting…'; m.className = 'pill warn'; };
}

addEventListener('resize', resize);
buildLegend();
resize();
switchView(S.view);
connect();
requestAnimationFrame(frame);
