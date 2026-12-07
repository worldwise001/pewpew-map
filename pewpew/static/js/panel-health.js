'use strict';
// panel-health.js: the Health section of this machine's panel: what share of its packets are errors or warnings.
// The server (health.py) counts; the maths, wording and markup are healthHtml and friends in lib.js.
let healthData = null, healthAt = 0, healthBusy = false;
const HEALTH_POLL_MS = 5000;   // the panel re-renders every second; the numbers change slowly

// Fetch when stale, never twice at once. The next panel render shows what arrived.
function loadHealth() {
  if (healthBusy || Date.now() - healthAt < HEALTH_POLL_MS) return;
  healthBusy = true; healthAt = Date.now();
  api('/api/health').then((d) => { healthData = d && d.self ? d : null; }).catch(() => {}).finally(() => { healthBusy = false; });
}
// The section for the self panel (asks for fresh numbers as a side effect).
function healthSection() {
  loadHealth();
  return healthHtml(healthData, esc, (ip) => label(S.hosts.get(ip) || { ip, names: [], hostname: '' }), sectionOpen(sectMemory, 'health', true));
}
// Draw the last WINDOW_MS (lib.js) on the fixed time axis, one bar per minute: errors red, warnings amber, each as a share of that
// minute's packets, scaled to the worst minute shown (at least 5%). The right edge is now, so the bars glide left as time passes.
function drawHealthSpark() {
  const c = $('#health-spark');
  if (!c || !healthData) return;
  const w = c.clientWidth, h = c.clientHeight, now = Date.now();
  c.width = w * DPR; c.height = h * DPR;
  const g = c.getContext('2d'); g.scale(DPR, DPR);
  const pts = healthSpark(healthData.self.series).filter((p) => (p.t + 60) * 1000 > now - WINDOW_MS), max = Math.max(5, ...pts.map((p) => p.e + p.w));
  for (const p of pts) {
    const { x, width } = barSpan(p.t * 1000, 60000, now, w), he = (p.e / max) * (h - 8), hw = (p.w / max) * (h - 8), bw = Math.max(1, width - 0.5);
    g.fillStyle = HEALTH_COLORS.warn; g.fillRect(x, h - 3 - he - hw, bw, hw);
    g.fillStyle = HEALTH_COLORS.err; g.fillRect(x, h - 3 - he, bw, he);
  }
  g.fillStyle = '#7d8ba3'; g.font = '10px -apple-system, sans-serif'; g.fillText('errors + warnings, per minute, last ' + WINDOW_MS / 60000 + ' min, peak ' + pctText(max, 100), 6, 12);
}
// Hover a bar: its minute and its shares as the canvas's own tooltip.
document.addEventListener('mousemove', (e) => {
  const c = e.target.closest ? e.target.closest('#health-spark') : null;
  if (!c || !healthData) return;
  const r = c.getBoundingClientRect(), m = sparkAt(healthData.self.series, Date.now(), r.width, e.clientX - r.left);
  const tip = sparkTip(m, (t) => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  if (c.title !== tip) c.title = tip || 'errors (red) and warnings (amber), per minute';
});
