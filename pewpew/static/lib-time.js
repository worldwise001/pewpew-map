/* pewpew helpers: time windows and chart axes (the fixed chart window, buckets, points on a time axis, sparklines, rates between samples). */
'use strict';

// A counter's rate between two samples (never negative: a restart resets the counter).
const rateBetween = (prev, cur, dtSec) => (dtSec > 0 ? Math.max(0, (cur - prev) / dtSec) : 0);
// Keep the newest `cap` items of a ring buffer (an array), adding `item`.
function ringPush(buf, item, cap) { buf.push(item); if (buf.length > cap) buf.splice(0, buf.length - cap); return buf; }
// values -> [x, y] points in a w x h box (y down), scaled to the biggest value (at least floorMax, so a quiet line does not fill the box).
function sparkPoints(values, w, h, floorMax = 0, pad = 2) {
  const v = values || [], max = Math.max(floorMax, ...v, 0) || 1;
  return v.map((x, i) => [v.length > 1 ? (i * w) / (v.length - 1) : w, h - pad - (Math.max(0, x) / max) * (h - 2 * pad)]);
}
// A fixed time axis for the time-series charts: x is a pure function of (t, now): now is the right edge, now - WINDOW_MS the left edge, so the
// line glides left as time passes and a young session fills only the right. Samples are [t ms, value].
// The one place the length of the time-series charts is set (This machine view, and the Health sparkline), and their bucket width.
const WINDOW_MS = 15 * 60000, CHART_BUCKET_MS = 10000;
const timeX = (t, now, w, span = WINDOW_MS) => ((Math.min(t, now) - (now - span)) / span) * w;
// The samples inside the window (older ones dropped; one stamped after now is drawn at now) as [x, y] points, y scaled to max.
function timePoints(samples, now, w, h, max, span = WINDOW_MS, pad = 2) {
  const m = max > 0 ? max : 1;
  return (samples || []).filter(([t]) => t >= now - span).map(([t, v]) => [timeX(t, now, w, span), h - pad - (Math.max(0, v) / m) * (h - 2 * pad)]);
}
// A bar for the bucket that starts at t0 (width bucketMs) on the same axis: left edge and width in pixels, clipped to the box.
function barSpan(t0, bucketMs, now, w, span = WINDOW_MS) {
  const x0 = ((t0 - (now - span)) / span) * w, x1 = Math.min(w, x0 + (bucketMs / span) * w);
  return { x: Math.max(0, x0), width: Math.max(0, x1 - Math.max(0, x0)) };
}
// Older coarse samples followed by newer fine ones, both [t, v]: the older ones that end before the first newer one starts are kept.
const mergeSeries = (older, newer, bucketMs = CHART_BUCKET_MS) => (newer.length ? older.filter(([t]) => t < newer[0][0] - bucketMs / 2).concat(newer) : older.slice());
// Samples [t ms, value] -> one mean per fixed bucket, stamped at the middle of the bucket (oldest first).
function bucketMeans(samples, bucketMs = CHART_BUCKET_MS) {
  const out = new Map();
  for (const [t, v] of samples || []) { const k = Math.floor(t / bucketMs), b = out.get(k) || [0, 0]; b[0] += v; b[1]++; out.set(k, b); }
  return [...out].sort((a, b) => a[0] - b[0]).map(([k, [sum, n]]) => [k * bucketMs + bucketMs / 2, sum / n]);
}
// The y maximum of a chart: jumps up at once to a new peak, comes down slowly (a fraction of the gap per call), never below floor.
const ratchetMax = (prev, peak, floor = 0, ease = 0.02) => Math.max(floor, peak >= prev ? peak : prev + (peak - prev) * ease);

if (typeof module !== 'undefined') Object.assign(module.exports, { rateBetween, ringPush, sparkPoints, WINDOW_MS, CHART_BUCKET_MS, timeX, timePoints, barSpan, mergeSeries, bucketMeans, ratchetMax });
