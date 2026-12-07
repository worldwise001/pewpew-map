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
// Draw the last hour: errors red, warnings amber, each as a share of that minute's packets, scaled to the worst minute (at least 5%).
function drawHealthSpark() {
  const c = $('#health-spark');
  if (!c || !healthData) return;
  const w = c.clientWidth, h = c.clientHeight;
  c.width = w * DPR; c.height = h * DPR;
  const g = c.getContext('2d'); g.scale(DPR, DPR);
  const pts = healthSpark(healthData.self.series), max = Math.max(5, ...pts.map((p) => p.e + p.w));
  const bw = w / Math.max(1, pts.length);
  pts.forEach((p, i) => {
    const he = (p.e / max) * (h - 8), hw = (p.w / max) * (h - 8);
    g.fillStyle = '#fbbf24'; g.fillRect(i * bw, h - 3 - he - hw, Math.max(1, bw - 0.5), hw);
    g.fillStyle = '#f87171'; g.fillRect(i * bw, h - 3 - he, Math.max(1, bw - 0.5), he);
  });
  g.fillStyle = '#7d8ba3'; g.font = '10px -apple-system, sans-serif'; g.fillText('errors + warnings, per minute, peak ' + pctText(max, 100), 6, 12);
}
