'use strict';
// events.js: event batches from the server
// ------------------------------------------------------------------ events
function linkFor(s, d) {
  const k = s < d ? s + '|' + d : d + '|' + s;
  let l = S.links.get(k);
  if (!l) { l = { k, a: s < d ? s : d, b: s < d ? d : s, act: 0, last: 0, e: null, errAct: 0, inb: false }; S.links.set(k, l); l.isNew = true; }
  return l;
}
const colorOf = (e) => (MODES[S.mode].classes[MODES[S.mode].key(e)] || ['#94a3b8'])[0];
const hiddenNow = (e) => !!(S.hidden[S.mode] || []).includes(MODES[S.mode].key(e));

// Counts of what happened to each event, readable as pewDebug in the console (pewDebug.reset() clears them).
const pewDebug = window.pewDebug = { reset() { for (const k of Object.keys(this)) if (typeof this[k] === 'number') this[k] = 0; } };
const dbg = (k) => { pewDebug[k] = (pewDebug[k] || 0) + 1; };
let lastStats = null, statT = performance.now();
// pewpew's own traffic was switched on or off: forget the hosts and links that were only that.
function onOwn(own) {
  S.includeOwn = own.include;
  for (const [a, b] of own.flows) S.links.delete(a + '|' + b);
  if (own.hosts.some((ip) => selHas(ip))) select(null);
  for (const ip of own.hosts) S.hosts.delete(ip);
  S.devDirty = true;
  syncSettings();
}
function onBatch(msg) {
  if (msg.own) { onOwn(msg.own); return; }
  for (const m of msg.meta) upsertHost(m);
  for (const [a, b, n] of msg.fn || []) linkFor(a, b).name = n;  // what the connection was for (SNI / DNS)
  const now = performance.now();
  if (S.devDirty) rebuildDevices();
  const gw = gatewayDev();
  for (const [s, d, cat, n, bytes, tr, enc, err, dir, cast] of msg.ev) {
    const e = { s, d, cat, n, bytes, tr, enc, err, dir, cast: cast || 'u' };
    const hs = S.hosts.get(s), hd = S.hosts.get(d);
    dbg('events');
    if (!hs || !hd) { dbg('drop:no host record'); continue; }
    const inbound = dir === 'in' || dir === 'scan';
    if (inbound) (isRemote(hs) ? hs : hd).inb += n;
    else if (dir === 'out') { const r = isRemote(hs) ? hs : isRemote(hd) ? hd : null; if (r) r.outb = (r.outb || 0) + n; }
    const bump = Math.min(3, 0.4 + Math.log10(1 + bytes) * 0.35);
    hs.act += bump; hd.act += bump; hs.seen = hd.seen = now;
    hs.rwP = (hs.rwP || 0) + n; hd.rwP = (hd.rwP || 0) + n; hs.rwB = (hs.rwB || 0) + bytes; hd.rwB = (hd.rwB || 0) + bytes;   // current packet and byte rates (rateOf)
    hs.win = (hs.win || 0) + n; hd.win = (hd.win || 0) + n;   // packets in the last minute or so (decays: see WIN_TAU)
    const l = linkFor(s, d);
    l.rwP = (l.rwP || 0) + n; l.rwB = (l.rwB || 0) + bytes;
    l.act += bump; l.last = now; l.e = e; if (err) l.errAct = Math.max(l.errAct, err); if (inbound) l.inb = true;
    const dl = devLinksFor(l, gw);
    if (l.isNew) { l.isNew = false; setSimLinks(); sim.alpha(Math.max(sim.alpha(), .1)); }
    for (const x of dl) if (x) { x.act += bump; x.e = e; }
    const ds = devOf(s), dd = devOf(d);
    if (ds) { ds.act += bump; ds.seen = now; } if (dd) { dd.act += bump; dd.seen = now; }
    if (e.cast !== 'u' && ds) { if (!S.groups.has(d)) S.groups.set(d, new Set()); S.groups.get(d).add(ds.key); }
    if (S.paused || hiddenNow(e) || (S.inboundOnly && !inbound)) { dbg('drop:paused, hidden class or inbound-only'); continue; }
    if (e.cast !== 'u') { dbg('multicast/broadcast'); if (S.view === 'home' && ds) fanOut(e, ds, gw, now); continue; }
    if (S.view === 'machine') continue;   // no map to draw packets on
    S.lastShot = now;
    spawn(e, hs, hd, ds, dd, gw, now);
  }
  if (lastStats && now - statT > 900) {
    const dt = (now - statT) / 1000;
    const snap = statSnapshot(lastStats, msg.stats, dt);
    const txt = statText(snap, fmtBits);
    $('#st-pps').textContent = txt.pps; $('#st-bps').textContent = txt.bps; $('#st-hosts').textContent = txt.hosts;
    lastStats = msg.stats; statT = now;
    if (typeof onStatTick === 'function') onStatTick(snap);   // the This machine view updates on this same tick
  } else if (!lastStats) { lastStats = msg.stats; statT = now; }
}

const MAX_PROJ = 2500;
function spawn(e, hs, hd, ds, dd, gw, now) {
  dbg('spawn calls');
  if (S.proj.length > MAX_PROJ) { dbg('drop:too many packets in flight'); return; }
  const count = S.proj.length > MAX_PROJ * 0.6 ? 1 : Math.min(e.n, 4);
  const size = Math.min(3.2, 1.1 + Math.log10(1 + e.bytes / e.n) * 0.55);
  const color = colorOf(e);
  for (let i = 0; i < count; i++) {
    const t0 = now + Math.random() * 110;
    if (S.view === 'global') {
      const rs = isRemote(hs), rd = isRemote(hd);
      if (rs === rd) { dbg('drop:local-local or remote-remote'); return; }
      const target = rs ? hs : hd;
      // as far toward the destination as is known: its route's placed hops (gaps bridged), else straight from home; a host with no place of its own fades at the last hop
      let pp = packetPath(S.home, S.follow ? savedRoute(target) : null, target);
      if (!pp) { dbg('drop:no place and no placed hop'); return; }
      if (pp.kind === 'fade' && landGeo) {   // a packet that stops short fades on land, never over open water
        const kept = trimToLand(pp.pts, (ll) => d3.geoContains(landGeo, ll));
        if (!kept) { dbg('drop:fade would end over water'); return; }
        pp = { ...pp, pts: kept };
      }
      if (!pp.pts.slice(1).every(isDrawable)) { dbg('rejected endpoint'); return; }   // never to the placeholder or 0,0 (this should not happen: the guard test)
      const known = pp.pts.length > 2 ? pp.pts : null, fade = pp.kind === 'fade' ? (rs ? 'in' : 'out') : null;
      dbg('path:' + pp.kind);
      let fogT = null;   // where along the path hops did not reply (packets dim there)
      if (known) { const r = fogRanges(pp.pts, routeFog(pp.pts, S.follow ? savedRoute(target) : null, target.ip, destRttOf(target, savedRoute(target), target.ip), target.hop_est ?? null), d3.geoDistance); if (r.length) fogT = rs ? r.map(([x, y]) => [1 - y, 1 - x]) : r; }
      const end = pp.pts[pp.pts.length - 1], a = rs ? end : S.home, b = rd ? end : S.home;   // the packet's own endpoints, never an unknown host's placeholder
      const route = viaCables(known || [S.home, target.ll]);
      if (route.length > 2) {  // bounce through the traceroute hops / along undersea cables (reversed for inbound)
        const P = makePath(rs ? route.slice().reverse() : route);
        S.proj.push({ v: 'g', tip: target.ip, path: P, a, b, t0, dur: Math.max(1200, Math.min(4200, 900 + P.total * 900 + P.pts.length * 90)), color, size, err: e.err, seg: 0, fade, fogT });
      } else {
        const dist = d3.geoDistance(a, b);
        S.proj.push({ v: 'g', tip: target.ip, a, b, t0, dur: Math.max(700, Math.min(2000, 600 + dist * 700)), color, size, err: e.err });
      }
    } else {
      const nodes = homePath(ds, dd, gw, isRemote(hs) ? hs : isRemote(hd) ? hd : null);
      if (!nodes) return;
      S.proj.push({ v: 'h', nodes, a: nodes[0], b: nodes[nodes.length - 1], t0, dur: 420 + 260 * (nodes.length - 1), color, size, err: e.err });
    }
    dbg('packets drawn');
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

