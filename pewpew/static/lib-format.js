/* pewpew helpers: sizes, rates and short texts (marker sizes by zoom, packet and bit rates, "3 min ago", percentages), and useLoaded for code that runs on fetched data. */
'use strict';

// Marker size divisor for zoom k: markers grow gently (√k) up to 40×, then stay the same size on screen.
// Marker size on screen for a dot meant to be `full` px across when zoomed in: a point (about a third of that) when
// zoomed out, growing to full size by k = 10. The caller divides by k to get world units.
function dotPx(k, full) { const t = Math.max(0, Math.min(1, Math.log2(Math.max(1, k)) / Math.log2(10))); return Math.max(0.9, full * (0.3 + 0.7 * t)); }
// Click radius in screen px: generous when zoomed out, where dots are points and crowd together (a click then lists
// everything under it), settling to 9 px by k = 10. The markers keep the positions they were reported at.
function hitPx(k) { const t = Math.max(0, Math.min(1, Math.log2(Math.max(1, k)) / Math.log2(10))); return 20 - 11 * t; }
// How near the pointer must be to a point (a dot) to pick it: a little more than hitPx, which lines are measured from, so a dot where
// many lines meet is easy to target.
function pointPx(k) { return hitPx(k) + 3; }
// The first finder that finds something, in the order given: points are listed before lines, so a point under the pointer wins.
function pickHit(...finders) { for (const f of finders) { const h = f(); if (h) return h; } return null; }
// The drawn label under (x, y): boxes are {x (left), y (middle), w}, 12px text; the one drawn last is on top.
function labelAt(boxes, x, y, pad = 3) {
  for (let i = boxes.length - 1; i >= 0; i--) { const b = boxes[i]; if (x >= b.x - pad && x <= b.x + b.w + pad && Math.abs(y - b.y) <= 7 + pad) return b; }
  return null;
}
// Extra marker radius in px for `packets` seen in the sliding window (decayed, see WIN_TAU in js/render-core.js): 20 packets ~ +0.7,
// 200 ~ +2.3, 20 000 ~ +6.6, never more than 7.
const winSize = (packets) => Math.min(7, Math.log10(1 + (packets || 0) / 20) * 2.2);
function zs(k) { return k <= 40 ? Math.sqrt(k) : Math.sqrt(40) * k / 40; }
// How old fetched data is: {text, stale}. `ts` and `now` in seconds; stale beyond `limitDays` (null ts: not loaded yet).
function dataAge(ts, now, limitDays) {
  if (!ts) return { text: 'not fetched yet', stale: true };
  const d = Math.max(0, Math.floor((now - ts) / 86400));
  return { text: d === 0 ? 'fetched today' : `fetched ${d} day${d === 1 ? '' : 's'} ago`, stale: d > limitDays };
}
// How long ago, short: seconds → "5s ago", "12m ago", "3h ago", "2d ago". Null or a future time gives "just now".
function agoShort(sec) {
  if (sec == null || !Number.isFinite(sec) || sec < 2) return 'just now';
  if (sec < 90) return `${Math.round(sec)}s ago`;
  if (sec < 5400) return `${Math.round(sec / 60)}m ago`;
  if (sec < 172800) return `${Math.round(sec / 3600)}h ago`;
  return `${Math.round(sec / 86400)}d ago`;
}
// How old a database file is, in words: "built 12 days ago", "built 14 months ago", "built 2 years ago".
function builtAgo(sec) {
  if (sec == null || !Number.isFinite(sec)) return '';
  const d = sec / 86400;
  if (d < 2) return 'built today';
  if (d < 60) return `built ${Math.round(d)} days ago`;
  if (d < 730) return `built ${Math.round(d / 30.4)} months ago`;
  return `built ${Math.round(d / 365)} years ago`;
}
const ttlText = (r) => !r ? '' : r[0] === r[1] ? String(r[0]) : `${r[0]}\u2013${r[1]}`;
// Current data and packet rates. Each host keeps a decaying packet and byte count (rwP, rwB: the sum of what it saw, fading with
// time constant RATE_TAU seconds), which in steady traffic equals rate x tau; dividing by tau gives a rate smoothed over a few
// seconds with no flicker.
const RATE_TAU = 5;
const rateOf = (h, tau = RATE_TAU) => ({ pps: ((h && h.rwP) || 0) / tau, bps: (((h && h.rwB) || 0) * 8) / tau });
function sumRates(ips, hosts, tau = RATE_TAU) {
  let pps = 0, bps = 0;
  for (const ip of ips) { const r = rateOf(hosts.get(ip), tau); pps += r.pps; bps += r.bps; }
  return { pps, bps };
}
// "1.2 Mb/s · 34 pkt/s": bits per second with sensible units, packets per second (one decimal below 10); '' when idle (under
// 0.05 pkt/s and 1 b/s), so a quiet node shows nothing rather than noise.
function rateText(pps, bps) {
  if (!(pps >= 0.05 || bps >= 1)) return '';
  const u = ['b', 'Kb', 'Mb', 'Gb', 'Tb']; let i = 0, v = bps;
  while (v >= 999.95 && i < u.length - 1) { v /= 1000; i++; }
  const bits = (i ? (v < 10 ? v.toFixed(1) : String(Math.round(v))) : String(Math.round(v))) + ' ' + u[i] + '/s';
  const pk = pps < 10 ? pps.toFixed(1) : Math.round(pps).toLocaleString('en-US');
  return `${bits} · ${pk} pkt/s`;
}
const mdCell = (s, n = 160) => String(s == null ? '' : s).replace(/\s+/g, ' ').replace(/[|`<>\\]/g, (c) => ({ '|': '\\|', '<': '&lt;', '>': '&gt;', '`': "'", '\\': '/' })[c]).trim().slice(0, n);

// "36 dest · 5,394 pkts": a row's count of destinations and the packets through it (left out when none), shown before the (long) name.
const destPkts = (dests, pk) => `${dests} dest${pk ? ` \u00b7 ${pk.toLocaleString('en-US')} pkts` : ''}`;
// "0.8%", "12%", "<0.1%", "0%"; '–' when there were no packets to take a share of.
function pctText(part, total) {
  if (!total) return '–';
  const p = (part / total) * 100;
  return part <= 0 ? '0%' : p < 0.1 ? '<0.1%' : p < 10 ? p.toFixed(1) + '%' : Math.round(p) + '%';
}
// A share as text: <0.1% for a sliver, one decimal under 10%, whole percent above.
const shareText = (pct) => (pct > 0 && pct < 0.1 ? '<0.1%' : pct < 10 ? pct.toFixed(1) + '%' : Math.round(pct) + '%');

// Run `use` on what a load (a promise) brings. Only a failed load calls `failed`. An error thrown by `use` is a fault in the page, not
// missing data: it is logged with its own message, never passed to `failed`.
function useLoaded(load, use, failed = () => {}, what = 'loaded data', log = console.error) {
  return load.then((v) => { try { use(v); } catch (e) { log(`${what}: ${e && e.message ? e.message : e}`, e); } }, failed);
}

if (typeof module !== 'undefined') Object.assign(module.exports, { dotPx, hitPx, pointPx, pickHit, labelAt, winSize, zs, dataAge, agoShort, builtAgo, ttlText, RATE_TAU, rateOf, sumRates, rateText, destPkts, pctText, shareText, useLoaded });
