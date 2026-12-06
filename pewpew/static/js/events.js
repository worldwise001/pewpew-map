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
    if (S.paused || hiddenNow(e) || (S.inboundOnly && !inbound)) continue;
    if (e.cast !== 'u') { if (S.view === 'home' && ds) fanOut(e, ds, gw, now); continue; }
    S.lastShot = now;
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
      const nodes = homePath(ds, dd, gw, isRemote(hs) ? hs : isRemote(hd) ? hd : null);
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

