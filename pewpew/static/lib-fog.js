/* pewpew helpers: fog (the hidden-hop gaps of a route and how thick to draw them). js/render-routes.js draws it. */
'use strict';

// {frac: how much of the segment from its start is fog (0..1), conf: how sure (0..1, the fog's strength), how: words for the tooltip}.
// n: hops missing (null: not known), tail: the segment runs to the destination, lastRtt / destRtt: ms at the last placed hop and
// measured to the destination (null: not known), lastTtl: hop number of the last placed hop, km: length of the segment.
function fogSpan({ n = null, tail = false, lastRtt = null, destRtt = null, lastTtl = null, km = 0, est = null }) {
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x)), ms = (v) => (v < 10 ? v.toFixed(1) : String(Math.round(v)));
  if (!tail) return { frac: 1, conf: clamp(0.5 + 0.1 * (n || 1), 0.5, 1), how: n ? `${n} hop${n === 1 ? '' : 's'} did not reply here` : 'some hops did not reply here' };
  if (est != null && lastTtl != null && est > lastTtl) {   // the passive hop-count estimate says how many hops lie beyond the last answer: the share of the way that is unseen
    const miss = est - lastTtl, frac = clamp(miss / est, 0.06, 1);
    return { frac, conf: 0.7, how: `about ${miss} hop${miss === 1 ? '' : 's'} unseen: the packets from this host suggest about ${est} hops away, and the trace answered up to hop ${lastTtl}` };
  }
  if (destRtt != null && lastRtt != null && km > 0) {
    const extra = Math.max(0, destRtt - lastRtt), frac = clamp(Math.min(km, extra * FIBRE_KM_PER_RTT_MS) / km, 0.06, 1);
    return { frac, conf: 0.9, how: `latency suggests ~${Math.round(frac * 100)}% of the path is unseen (${ms(destRtt)} ms to the destination, ${ms(lastRtt)} ms at the last hop that answered)` };
  }
  const frac = n ? clamp(n / (n + (lastTtl || n)), 0.15, 1) : 0.5;
  return { frac, conf: 0.4, how: `${n ? '~' + n + ' hops' : 'some hops'} missing; no direct latency to go by, so this is a rough guess` };
}
// The round-trip time to a destination measured directly: a ping, else the best reply time of the destination's own hop in its trace.
function destRttOf(h, v, ip) {
  if (h && h.pingMs != null) return +h.pingMs;
  const r = ((v && v.hops) || []).flat().filter((x) => x && x.ip === ip && x.rtt != null).map((x) => +x.rtt);
  return r.length ? Math.min(...r) : null;
}
// routeFog(pts, v, dest, destRtt, hopEst) takes the points a route is drawn through (home first, as routePts gives them), v its saved route
// ({path, hops}: hops[i] are the hops at dot path[i]), dest the destination's address and destRtt its measured round trip (or null),
// and returns Map segment index i (the segment pts[i-1] -> pts[i], i >= 2: the first one leaves home) -> {n, frac, conf, how}, n being
// how many hops did not reply there (the hop numbers between two dots that no saved hop has; null for a tail whose destination hop
// number was not saved: then hopEst, the hop count estimated from the TTL of the destination's packets, gives it when it is past the last
// answer). A segment ending at the placeholder or at nothing placed is never fog.
function routeFog(pts, v, dest, destRtt = null, hopEst = null) {
  const fog = new Map(), path = (v && v.path) || [], hops = (v && v.hops) || [];
  if (!path.length || pts.length < 3) return fog;
  const near = (ll) => { let bi = -1, bd = 0.6; path.forEach((p, i) => { const d = Math.hypot((p[0] - ll[0]) * Math.cos(ll[1] * Math.PI / 180), p[1] - ll[1]); if (d < bd) { bd = d; bi = i; } }); return bi; };
  const ttls = hops.map((g) => (g || []).filter((h) => h && h.ttl != null).map((h) => +h.ttl)), covered = new Set(ttls.flat());
  const hi = (i) => (ttls[i] && ttls[i].length ? Math.max(...ttls[i]) : null), lo = (i) => (ttls[i] && ttls[i].length ? Math.min(...ttls[i]) : null);
  const rttOf = (i) => { const r = (hops[i] || []).filter((h) => h && h.rtt != null).map((h) => +h.rtt); return r.length ? Math.min(...r) : null; };
  const missing = (a, b) => { let n = 0; for (let t = a + 1; t < b; t++) if (!covered.has(t)) n++; return n; };
  for (let k = 2; k < pts.length; k++) {
    if (!isDrawable(pts[k]) || !isDrawable(pts[k - 1])) continue;
    const ia = near(pts[k - 1]), ib = near(pts[k]);
    if (ia < 0) continue;
    if (ib > ia) { const a = hi(ia), b = lo(ib), n = a != null && b != null ? missing(a, b) : 0; if (n > 0) fog.set(k, { n, ...fogSpan({ n, km: kmLL(pts[k - 1], pts[k]) }) }); }
    else if (ib < 0 && k === pts.length - 1) {   // the destination's own dot, past where the route stopped being placed
      const dh = hops.flat().find((h) => h && h.ip === dest && h.ttl != null), a = hi(ia);
      const est = !dh && hopEst != null && a != null && hopEst > a ? hopEst : null;   // the destination's own hop number is unknown: its estimate stands in
      const n = dh && a != null ? missing(a, +dh.ttl) : est != null ? est - a : null;
      if (n === 0) continue;
      fog.set(k, { n, ...fogSpan({ n, tail: true, lastRtt: rttOf(ia), destRtt, lastTtl: a, km: kmLL(pts[k - 1], pts[k]), est }) });
    }
  }
  return fog;
}
// How thick the fog is at position t (0..1) along a fogged stretch: 0 at both ends, fully fogged from `ramp` of the way in until
// `ramp` before the far end, easing smoothly in between (so the line fades into the fog and back out of it). Symmetric; 0 outside 0..1.
// A short stretch has the same shape as a long one: the ramps are a share of its length.
function fogDensity(t, ramp = 0.22) {
  if (!(t > 0 && t < 1)) return 0;
  const x = Math.min(1, Math.min(t, 1 - t) / Math.max(0.05, Math.min(0.5, ramp)));
  return x * x * (3 - 2 * x);   // smoothstep
}
// The fog a packet is in at position t (0..1 of its whole path): the thickest density over the fogged ranges (fogRanges), 0 outside them.
function fogAt(ranges, t) {
  let d = 0;
  for (const [x, y] of ranges || []) if (y > x && t > x && t < y) d = Math.max(d, fogDensity((t - x) / (y - x)));
  return d;
}
// The stretches of a path (0..1 of its length) that are fog, for dimming a packet inside them. dist(a, b) is the length of a segment.
function fogRanges(pts, fog, dist) {
  if (!fog || !fog.size) return [];
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.max(0.002, dist(pts[i - 1], pts[i])));
  const total = cum[cum.length - 1], out = [];
  for (const [k, f] of fog) out.push([cum[k - 1] / total, (cum[k - 1] + (cum[k] - cum[k - 1]) * (f.frac == null ? 1 : f.frac)) / total]);
  return out;
}

// Fog path width by use. An idle hidden-hop gap is thin, a busy one fat: `fogUsageWidth` turns the smoothed packet and byte rates over
// the path (sumRates: already averaged over RATE_TAU, so no flicker) into a multiplier for the fog band's widths, FOG_W_MIN idle up
// to FOG_W_MAX, on a log scale so a trickle shows and a flood does not swamp the map; `easeWidth` moves the drawn width toward it a
// little each frame, so it eases up and down. The fade at both ends and the thick middle (fogDensity) are drawn per piece as before.
const FOG_W_MIN = 0.45, FOG_W_MAX = 1.9, FOG_W_FULL_PPS = 300, FOG_W_FULL_BPS = 3e6, FOG_W_EASE_MS = 900;
function fogUsageWidth(pps, bps, min = FOG_W_MIN, max = FOG_W_MAX) {
  const n = (x, full) => { x = +x; return x > 0 && Number.isFinite(x) ? Math.min(1, Math.log1p(x) / Math.log1p(full)) : 0; };
  return min + (max - min) * Math.max(n(pps, FOG_W_FULL_PPS), n(bps, FOG_W_FULL_BPS));
}
function easeWidth(cur, target, dtMs, tauMs = FOG_W_EASE_MS) {
  if (!Number.isFinite(target)) return Number.isFinite(cur) ? cur : FOG_W_MIN;
  if (!Number.isFinite(cur)) return target;
  const a = 1 - Math.exp(-Math.max(0, Math.min(+dtMs || 0, 1000)) / tauMs);
  return cur + (target - cur) * a;
}

if (typeof module !== 'undefined') Object.assign(module.exports, { fogSpan, destRttOf, routeFog, fogDensity, fogAt, fogRanges, FOG_W_MIN, FOG_W_MAX, fogUsageWidth, easeWidth });
