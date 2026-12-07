'use strict';
// render-hosts.js: clusters, links, dots, name labels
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

// The rings to draw this frame, [x, y, r]: one per spot, after every dot so none covers it.
let selRings = [];
function ringAt(x, y, r, k) {
  const o = selRings.find((q) => Math.hypot(q[0] - x, q[1] - y) < 6 / k);
  if (o) o[2] = Math.max(o[2], r); else selRings.push([x, y, r]);
}
// Is this address the selected node itself? Not the hosts a selected router or hop only lights up (selHas).
const selNodeIp = (ip) => S.sel?.type === 'host' && (S.sel.ips ? S.sel.ips.includes(ip) : S.sel.ip === ip);
// A hop dot is the selected node: picked itself, or the router whose host pane is open.
const selHopDot = (d) => (S.sel?.type === 'hop' ? S.sel.key === d.key : S.sel?.type === 'host' && !S.hosts.has(S.sel.ip) && d.routers.has(S.sel.ip));
// The city (or shared spot) whose pane is open, as {name, ll}: it is ringed once and named in a box, not dot by dot. null otherwise.
function selCity() {
  const s = S.sel; if (s?.type !== 'place') return null;
  if (s.city) return { name: s.city, ll: s.at };
  const h = s.ips.map((ip) => S.hosts.get(ip)).find((x) => x && isPlaced(x));
  if (h) return { name: h.pop?.city || h.geo?.city || '', ll: h.ll };
  for (const r of s.routers || []) for (const d of S.hopDots.values()) if (d.routers.has(r.ip)) return { name: d.routers.get(r.ip).city || '', ll: d.ll };
  return null;
}

function drawLinksAndDots(now, k) {
  const sk = zs(k), selOn = !!S.sel;
  selRings = [];
  drawSavedRoutes(k);
  for (const l of S.links.values()) {
    const r = linkVisible(l);
    if (!r) continue;
    const isSel = S.sel && (S.sel.type === 'flow' ? S.sel.a === l.a && S.sel.b === l.b : selHas(l.a) || selHas(l.b));
    const a = selOn ? (isSel ? 0.75 : 0.03) : Math.min(0.45, 0.08 + l.act * 0.12) * freshness(l.last, now);   // a path outlives its traffic by about 3.5 minutes
    if (a < 0.015 && !isSel) continue;
    ctx.strokeStyle = alpha(routeInk(!!isSel, linkColor(l)), a); ctx.lineWidth = (isSel ? 1.6 : 0.8) / k;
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
    const col = REMOTE_DOT, f = selHas(h.ip) ? 1 : freshness(h.seen, now);
    ctx.fillStyle = alpha(col, (dim ? 0.25 : 0.9) * f);
    ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 7);
    if (h.coarse) { ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 1 / k; ctx.stroke(); } else ctx.fill();  // hollow = location is a guess
    if (c.some((x) => selNodeIp(x.ip))) ringAt(p[0], p[1], r, k);
    if (S.hoverKey && S.hoverKey === (c.length > 1 ? 'cluster:' + h.bkey : 'host:' + h.ip)) hoverRing(p[0], p[1], r, k);
  }
  const hp = pt(S.home);
  if (hp) {
    ctx.fillStyle = PAL.blue; ctx.beginPath(); ctx.arc(hp[0], hp[1], 3.5 / sk, 0, 7); ctx.fill();
    ctx.strokeStyle = alpha(PAL.blue, 0.4); ctx.lineWidth = 1 / k; ctx.beginPath(); ctx.arc(hp[0], hp[1], 10 / sk, 0, 7); ctx.stroke();
    if (S.hoverKey === 'home') hoverRing(hp[0], hp[1], 3.5 / sk, k);
    if (S.sel?.dev === 'self') ringAt(hp[0], hp[1], 3.5 / sk, k);
  }
  ctx.globalCompositeOperation = 'source-over';
  const city = selCity(), at = city ? pt(city.ll) : null;   // far side of the globe: nothing
  if (at) ringAt(at[0], at[1], 3.5 / sk, k);
  for (const [x, y, r] of selRings) selRing(x, y, r, k);
}
function hopDotLabel(d) {
  const r = [...d.routers.values()][0] || {};
  return r.city ? `${r.city}${r.cc ? ', ' + r.cc : ''}` : `${d.ll[1].toFixed(1)}, ${d.ll[0].toFixed(1)}`;
}
// The ring on the node under the pointer (hover.key from hoverKey): a soft halo and a white ring wider than the dot, so it reads as clickable.
function hoverRing(x, y, r, k) {
  ctx.fillStyle = 'rgba(255,255,255,0.16)'; ctx.beginPath(); ctx.arc(x, y, r + 7 / k, 0, 7); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.8 / k; ctx.beginPath(); ctx.arc(x, y, r + 5 / k, 0, 7); ctx.stroke();
}
// The ring on the selected node, the same one everywhere: dashed, in the selected route's colour, turning (still when the system asks for
// reduced motion). It is drawn by the frame loop that redraws everything anyway: no timer of its own.
const STILL = matchMedia('(prefers-reduced-motion: reduce)');
function selRing(x, y, r, k) {
  ctx.save();
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  ctx.strokeStyle = SELECTED_ROUTE_COLOR; ctx.lineWidth = 1.8 / k; ctx.setLineDash([4 / k, 3 / k]);
  ctx.lineDashOffset = STILL.matches ? 0 : -(performance.now() / 60) / k;
  ctx.beginPath(); ctx.arc(x, y, r + 5 / k, 0, 7); ctx.stroke();
  ctx.restore();
}
function drawHopDots(k) {
  for (const d of S.hopDots.values()) {
    const p = pt(d.ll); if (!p) continue;
    let through = 0;
    for (const ip of d.dests) through += S.hosts.get(ip)?.win || 0;   // traffic of the hosts whose paths cross this dot, over the window
    const px = dotPx(k, 3 + Math.min(4, winSize(through) * 0.6)), s = px / k, point = px < 2.2;   // routers and hops stay readable, and grow as traffic passes through
    const sel = S.sel?.type === 'hop' && S.sel.key === d.key;
    const r = [...d.routers.values()][0];
    const col = routeInk(sel, PAL.neutral), guess = hopDotIsGuess([...d.routers.values()]);
    ctx.fillStyle = col; ctx.strokeStyle = col; ctx.lineWidth = 1.2 / k;
    ctx.globalAlpha = sel ? 1 : guess ? 0.8 : 0.95;   // zoomed out a dot is a point; a hollow ring only shows once it is big enough
    ctx.beginPath(); ctx.arc(p[0], p[1], s, 0, 7);
    ctx.save(); ctx.strokeStyle = '#04060ccc'; ctx.lineWidth = 3.2 / k; ctx.stroke(); ctx.restore();   // dark halo: visible over dots and land
    if (guess && !point) { ctx.lineWidth = 1.6 / k; ctx.stroke(); } else ctx.fill();   // hollow dot = only a GeoIP guess
    ctx.globalAlpha = 1;
    if (S.hoverKey === 'hop:' + d.key) hoverRing(p[0], p[1], s, k);
    if (selHopDot(d)) ringAt(p[0], p[1], s, k);
  }
}
function toScreen(p, z) { return z ? [p[0] * z.k + z.x, p[1] * z.k + z.y] : p; }
const HUB_NAMES = new Set(HUBS.map((h) => h[0]));
// An EC2 instance (long machine-made names: named only when selected), by its default name (ec2-1-2-3-4.compute-1.amazonaws.com) or by the published AWS range it sits in.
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
// Two label styles: what is active now, and the map's own background names.
const LABEL_ON = '#e2e8f0', LABEL_BG = '#64748b';
const CITY_FONT = '12px -apple-system, sans-serif';
let cityBoxes = [];   // the city names drawn in the last frame, for hit testing: only a name you can see can be clicked
// A city name at (x, y); the one under the pointer is white and underlined.
function drawCityName(name, ll, t, x, y, w, lit) {
  const hover = S.hoverKey === 'city:' + name;
  cityBoxes.push({ name, ll, x, y, w });
  ctx.fillStyle = hover ? '#fff' : lit ? LABEL_ON : LABEL_BG; ctx.fillText(t, x, y);
  if (hover) ctx.fillRect(x, y + 7, w, 1);
}
function drawGlobalLabels(z) {
  cityBoxes = [];
  ctx.font = '600 11px -apple-system, sans-serif'; ctx.textBaseline = 'middle';
  const hp = pt(S.home);
  if (hp) { const s = toScreen(hp, z); ctx.fillStyle = PAL.blue; ctx.fillText(S.homeSet ? "HOME" : `HOME (≈ ${S.homeSrc})`, s[0] + 12, s[1]); }
  const k = z ? z.k : 1;
  const city = selCity();
  // Names stay where they appeared and fade out: a host is named while it is busy and for 1.5 seconds after, its label
  // scattered a little (the same way every frame) around its dot, so a busy place keeps its recent names, not only the latest.
  const nowMs = Date.now();
  const hosts = [...S.hosts.values()].filter((h) => isRemote(h) && shown(h) && (!S.inboundOnly || h.inb));
  for (const h of hosts) if (h.act > 0.5) labelHot.set(h.ip, nowMs);
  for (const [ip, t] of labelHot) if (nowMs - t > LABEL_FADE_MS) labelHot.delete(ip);
  const hot = hosts.filter((h) => labelHot.has(h.ip) || selHas(h.ip))
    .sort((a, b) => (selHas(b.ip) - selHas(a.ip)) || (labelHot.get(b.ip) || 0) - (labelHot.get(a.ip) || 0));
  // With a city open, its boxed name is enough: no host names or counts anywhere (hover and the pane have them).
  const top = (city ? [] : hot.filter((h) => selHas(h.ip) || !isEc2(h))).slice(0, LABEL_MAX).map((h) => ({ h, t: nameTag(h), hotAt: labelHot.get(h.ip), sel: selHas(h.ip) }));
  ctx.font = '11px -apple-system, sans-serif';
  const placed = [];   // [x, y, width] of every label so far
  const clash = (x, y, w) => placed.some(([px, py, pw]) => x < px + pw + 10 && px < x + w + 10 && Math.abs(py - y) < 14);
  const codes = new Map(S.cities.map((c) => [c[0], c[4] || c[3] || '']));
  const cityText = (name, lit) => (lit && codes.get(name) ? `${codes.get(name)} ${name}` : name);
  // The selected city's name: its room is taken first, and it is drawn last, over everything.
  const cityAt = city?.name ? pt(city.ll) : null;
  let box = null;
  if (cityAt) {
    const s = toScreen(cityAt, z), t = cityText(city.name, true);
    ctx.save(); ctx.font = '600 13px -apple-system, sans-serif';
    box = { x: s[0] + 14, y: s[1], w: ctx.measureText(t).width, t };
    ctx.restore();
    placed.push([box.x - 5, box.y, box.w + 10]);
  }
  const boxed = (name, ll) => !!box && name === city.name && d3.geoDistance(ll, city.ll) < 0.02;
  for (const c of clusters.values()) {   // hosts sharing a dot: how many more than the one it stands for
    const p = c.length > 1 && !city ? pt(c[0].ll) : null; if (!p) continue;
    const s = toScreen(p, z), t = '+' + (c.length - 1), x = s[0] + 5, y = s[1] - 8;
    ctx.fillStyle = LABEL_ON; ctx.fillText(t, x, y);
    placed.push([x, y, ctx.measureText(t).width]);
  }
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
    ctx.fillStyle = sel ? '#fff' : LABEL_ON; ctx.fillText(t, spot[0], spot[1]);
    ctx.globalAlpha = 1;
  }
  // A city that traffic is passing through right now lights up with its airport code: "KORD Chicago", ICAO where there is
  // one, else IATA. Busy cities always get a label; quiet ones keep the usual crowding rules.
  const litSpots = hotSpots();
  const isHot = (lon, lat) => litSpots.some(([hx, hy]) => Math.abs(hx - lon) < 0.7 && Math.abs(hy - lat) < 0.7);
  ctx.font = CITY_FONT;   // hub names, wherever they fit
  for (const [name, lon, lat] of HUBS) {
    const p = pt([lon, lat]); if (!p) continue;
    const lit = isHot(lon, lat), s = toScreen(p, z), x = s[0] + 6, y = s[1] + 8;
    const t = cityText(name, lit), tw = ctx.measureText(t).width;
    if (boxed(name, [lon, lat]) || x < 0 || y < 0 || x > W || y > H || (!lit && clash(x, y, tw))) continue;
    placed.push([x, y, tw]); drawCityName(name, [lon, lat], t, x, y, tw, lit);
  }
  // more city names the closer you look: pewpath's gazetteer, most important first, wherever one fits
  const n = Math.min(S.cities.length, Math.round(40 + 70 * (k - 1)));
  for (let i = 0; i < S.cities.length; i++) {
    const [name, lon, lat] = S.cities[i];
    if (HUB_NAMES.has(name)) continue;
    const lit = isHot(lon, lat);
    if (i >= n && !lit) continue;
    const p = pt([lon, lat]); if (!p) continue;
    const s = toScreen(p, z), x = s[0] + 5, y = s[1] + 7;
    const t = cityText(name, lit), tw = ctx.measureText(t).width;
    if (boxed(name, [lon, lat]) || x < 0 || y < 0 || x > W || y > H || (!lit && clash(x, y, tw))) continue;
    placed.push([x, y, tw]); drawCityName(name, [lon, lat], t, x, y, tw, lit);
  }
  if (box) {
    ctx.fillStyle = 'rgba(4,6,12,0.85)'; ctx.beginPath(); ctx.roundRect(box.x - 6, box.y - 10, box.w + 12, 20, 5); ctx.fill();
    ctx.font = '600 13px -apple-system, sans-serif'; ctx.fillStyle = '#fff'; ctx.fillText(box.t, box.x, box.y);
    cityBoxes.push({ name: city.name, ll: city.ll, x: box.x, y: box.y, w: box.w });
  }
}
