'use strict';
// hosts.js: host records, placement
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
    : h.anycast || h.edge ? UNLOCATED   // no place of its own: never a real-looking coordinate (it used to sit beside home), so any drawer that forgets to skip it is caught by isDrawable
    : v && v.at ? v.at
    : g.lat != null ? [g.lon, g.lat] : UNLOCATED;
  if (!isDrawable(base) && !h.pop) h.unknown = true;   // whatever the verdict said, the placeholder is never a place
  h.bkey = base[0].toFixed(1) + ',' + base[1].toFixed(1);   // hosts with the same key stack on one dot; clicking it lists them in the panel
  h.ll = base;
  [h.gx, h.gy] = flat(h.ll);
}
// a host the map can show right now: one with an unknown place is never drawn (the "unknown" button lists them)
const shown = (h) => isPlaced(h);
function upsertHost(m) {
  let h = S.hosts.get(m.ip);
  if (!h) { h = { act: 0, seen: 0, inb: 0 }; S.hosts.set(m.ip, h); }
  const changed = h.kind !== m.kind || h.mac !== m.mac || h.names?.length !== m.names?.length || h.label !== m.label || h.hostname !== m.hostname;
  Object.assign(h, m);
  noteRegion(m.geo);   // for "City, ON, CA"
  placeGlobal(h);
  if (!isRemote(h) && changed) S.devDirty = true;
  return h;
}

