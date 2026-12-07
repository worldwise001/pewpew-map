'use strict';
// view-trace.js: the Trace tool. A magnifying-glass button opens a view of its own on the globe (or the flat map): type a host name or
// an IP address, press Run, and the traceroute is drawn hop by hop with the saved routes' styling (hops as nodes, fog where hops did
// not reply) while a panel on the left lists the hops as they arrive and sums the trace up. It is not the live traffic scene: no hosts,
// links or packets are drawn. The server (POST /api/trace, customtrace.py) resolves names, accepts public addresses only and keeps the
// run in memory, so it never reaches the map's routes or the saved traces; the recent list here is memory only too. Clicking a hop opens
// the ordinary hop panel (its dot is registered in S.hopDots while this view is open). The pure parts are in lib.js (traceTarget,
// traceRows, traceSummary, traceHistoryAdd).
const TR = { pulses: [], pingSeen: new Map(), on: false, prev: null, text: '', meta: null, trace: null, busy: false, err: '', hist: [], timer: null, sig: '', fitted: 0, added: new Map(), gen: -1, run: 0 };
const trEl = (id) => document.getElementById(id);

function buildTraceBar() {
  const bar = document.createElement('aside');
  bar.id = 'tracebar'; bar.hidden = true; bar.setAttribute('aria-label', 'Trace');
  bar.innerHTML = '<button id="tr-close" title="Close (esc)" aria-label="Close the Trace tool">✕</button><h2>Trace</h2>' +
    '<form id="tr-form" autocomplete="off"><input id="tr-q" type="text" spellcheck="false" placeholder="host name or IP address" aria-label="Host name or IP address to trace">' +
    '<button id="tr-run" type="submit">Run</button><button id="tr-cancel" type="button" hidden>Cancel</button></form>' +
    '<div id="tr-msg" class="note" role="status"></div><div id="tr-body"></div><div id="tr-hist"></div>';
  document.body.append(bar);
  const input = trEl('tr-q');
  input.addEventListener('input', () => { TR.text = input.value; showTraceMsg(); });
  trEl('tr-form').addEventListener('submit', (e) => { e.preventDefault(); runTrace(input.value); });
  trEl('tr-cancel').addEventListener('click', cancelTrace);
  trEl('tr-close').addEventListener('click', () => closeTrace());
  bar.addEventListener('click', (e) => {
    const h = e.target.closest('[data-trhist]'), r = e.target.closest('tr[data-trip]');
    if (h) { input.value = h.dataset.trhist; runTrace(h.dataset.trhist); } else if (r) openTraceHop(r.dataset.trip);
  });
}
buildTraceBar();

function showTraceMsg() {   // under the input: what a typed target is, or why it cannot be traced
  const t = traceTarget(TR.text), el = trEl('tr-msg');
  let text = '';
  if (TR.err) text = TR.err;
  else if (TR.text.trim() && !t.ok) text = t.why;
  else if (TR.meta) text = TR.meta.name ? `${TR.meta.name} resolves to ${TR.meta.ip}${TR.meta.addresses.length > 1 ? ` (the first of ${TR.meta.addresses.length} addresses)` : ''}` : `tracing ${TR.meta.ip}`;
  el.textContent = text; el.className = 'note' + (TR.err || (TR.text.trim() && !t.ok) ? ' bad' : '');
}
function setBusy(b) { TR.busy = b; trEl('tr-run').disabled = b; trEl('tr-cancel').hidden = !b; trEl('tr-q').readOnly = b; }

async function runTrace(text) {
  if (TR.busy) return;
  const t = traceTarget(text);
  TR.err = ''; TR.text = text;
  if (!t.ok) { TR.err = t.why || 'type a host name or an IP address'; showTraceMsg(); return; }
  setBusy(true); clearTimeout(TR.timer); TR.pulses = []; TR.pingSeen.clear(); TR.trace = null; TR.meta = null; TR.sig = ''; TR.fitted = 0; clearTraceDots(); renderTraceBody();
  const run = ++TR.run, fail = (status, body) => { TR.err = traceFailure(status, body); setBusy(false); TR.sig = ''; showTraceMsg(); renderTraceBody(); };
  let r, d = null;
  try {
    r = await fetch('/api/trace', { method: 'POST', headers: { 'X-Pewpew': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ target: t.host }), signal: AbortSignal.timeout(20000) });
  } catch { if (run === TR.run) fail(0, null); return; }
  try { d = await r.json(); } catch { /* an older server answers in HTML */ }
  if (run !== TR.run) return;
  if (!r.ok || !d || d.error) { fail(r.status, d); return; }
  TR.meta = { ...d, typed: t.host, at: Date.now() };
  showTraceMsg(); pollTrace(run);
}
async function pollTrace(run) {
  if (run !== TR.run || !TR.on) { if (run === TR.run) setBusy(false); return; }
  try {
    const d = await api(`/api/trace/custom?ip=${encodeURIComponent(TR.meta.ip)}${homeQuery(S.homeSet, S.home)}`);
    if (run !== TR.run) return;
    TR.trace = d; applyTrace();
    if (d.status !== 'running') { finishTrace(d); return; }
  } catch { /* the server may be restarting: keep asking */ }
  TR.timer = setTimeout(() => pollTrace(run), 500);
}
function finishTrace(d) {
  setBusy(false);
  const s = traceSummary(d.hops, TR.meta.ip);
  if (d.status === 'cancelled') TR.err = 'cancelled';
  else if (d.status === 'error') TR.err = d.error || 'the trace failed';
  if (d.status === 'done' || d.status === 'cancelled') TR.hist = traceHistoryAdd(TR.hist, { target: TR.meta.typed, ip: TR.meta.ip, name: TR.meta.name, at: Date.now(), hops: s.hops, rtt: s.rtt, reached: s.reached });
  showTraceMsg(); renderTraceBody(); renderTraceHist();
}
function cancelTrace() {
  if (!TR.busy || !TR.meta) return;
  fetch('/api/trace', { method: 'POST', headers: { 'X-Pewpew': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ cancel: TR.meta.ip }) }).catch(() => {});
}

// A route's dots become hop dots, so a click opens the ordinary hop panel. The saved ones they replace come back on close
// (and loadRoutes rebuilds S.hopDots from scratch: applyTrace puts them back).
function clearTraceDots() {
  for (const [key, old] of TR.added) { if (old) S.hopDots.set(key, old); else S.hopDots.delete(key); }
  TR.added.clear();
}
function traceRoute() { return (TR.trace && TR.trace.route) || null; }
function applyTrace() {
  const rt = traceRoute();
  if (rt) {
    clearTraceDots();
    rt.path.forEach((ll, i) => {
      const key = ll[0].toFixed(1) + ',' + ll[1].toFixed(1);
      let d = S.hopDots.get(key);
      if (!TR.added.has(key)) { TR.added.set(key, d || null); d = { key, ll, routers: new Map(), dests: new Set() }; S.hopDots.set(key, d); }
      for (const hop of (rt.hops || [])[i] || []) if (hop.ip) d.routers.set(hop.ip, hop);
    });
    TR.gen = S.routesGen;
  }
  notePings(); renderTraceBody(); fitTrace();
}
// A pulse at a hop's dot whenever one of its pings is answered (only for hops drawn on the globe).
function notePings() {
  const rt = traceRoute(); if (!rt) return;
  const at = new Map();
  rt.path.forEach((ll, i) => { for (const h of (rt.hops || [])[i] || []) if (h.ip) at.set(h.ip, ll); });
  for (const h of TR.trace.hops) {
    const n = (h.pings || []).filter((x) => x != null).length, was = TR.pingSeen.get(h.ip) || 0;
    if (n > was && at.has(h.ip)) TR.pulses.push({ ll: at.get(h.ip), t0: performance.now() });
    TR.pingSeen.set(h.ip, n);
  }
}
function drawPulses(now, k) {
  TR.pulses = TR.pulses.filter((p) => now - p.t0 < 1000);
  for (const p of TR.pulses) {
    const s = pt(p.ll); if (!s) continue;
    const f = (now - p.t0) / 1000;
    ctx.beginPath(); ctx.arc(s[0], s[1], (4 + 16 * f) / zs(k), 0, 7);
    ctx.strokeStyle = '#5eead4'; ctx.lineWidth = 1.6 / k; ctx.globalAlpha = 0.9 * (1 - f); ctx.stroke(); ctx.globalAlpha = 1;
  }
}
function openTraceHop(ip) {
  for (const [key, d] of S.hopDots) if (TR.added.has(key) && d.routers.has(ip)) return showHop(key);
}

function renderTraceBody() {
  const rows = traceRows(TR.trace ? TR.trace.hops : []), s = traceSummary(TR.trace ? TR.trace.hops : [], TR.meta && TR.meta.ip);
  const sig = JSON.stringify([rows.map((r) => [r.ttl, r.ip, r.name, r.asn, r.place, r.src, r.rtt, r.pings]), TR.busy, TR.trace && TR.trace.status, TR.err]);
  if (sig === TR.sig) return;
  TR.sig = sig;
  const dotIps = new Set([...TR.added.keys()].flatMap((k) => [...S.hopDots.get(k).routers.keys()]));
  const net = (r) => (r.asn ? `<span class="asn-link" data-asn="${esc(r.asn)}" style="color:${hashHue(r.asn)}">AS${esc(r.asn)}</span> ` : '') + esc(r.net.split(' - ').pop());
  const body = rows.length ? `<table class="hops trhops"><tr><th>ttl</th><th>router</th><th>network</th><th>place</th><th>rtt</th></tr>${rows.map((r) => r.silent
    ? `<tr class="silent"><td>${esc(r.ttl)}</td><td colspan="4" class="note">no reply</td></tr>`
    : `<tr${dotIps.has(r.ip) ? ` class="go" data-trip="${esc(r.ip)}" title="click for this hop's panel"` : ' title="not placed on the map"'}><td>${esc(r.ttl)}</td>` +
      `<td>${esc(r.name || r.ip)}${r.name ? `<div class="ip">${esc(r.ip)}</div>` : ''}${r.ix ? `<span class="tag">IX ${esc(r.ix)}</span>` : ''}${r.private ? '<span class="tag">private</span>' : ''}</td>` +
      `<td>${net(r)}</td><td>${esc(r.place)}${r.src ? `<div class="ip">${esc(r.src)}</div>` : ''}</td><td class="rtt">${r.rtt == null ? '' : esc(r.rtt.toFixed(1)) + ' ms'}</td></tr>` +
      (r.pings.length ? `<tr class="pingrow"><td></td><td colspan="4" class="ip ping">ping ${esc(pingText(r.pings)).replace('\n', ' &nbsp; ')}</td></tr>` : '')).join('')}</table>`
    : (TR.busy ? '<div class="note">waiting for the first hop…</div>' : '<div class="note">Type a host name or an address and press Run. Public addresses only; names are looked up by the server, which uses the first address it finds.</div>');
  const done = TR.trace && TR.trace.status && TR.trace.status !== 'running';
  const sum = rows.length ? `<div class="trsum"><h3>${done ? 'Summary' : 'So far'}</h3>` +
    `<div><b>${s.hops}</b> of ${s.total} hops answered${s.rtt != null ? `, last reply <b>${esc(s.rtt.toFixed(1))} ms</b>` : ''}${done ? (s.reached ? ', the target replied' : ', the target did not reply') : ''}</div>` +
    (s.countries.length ? `<div>countries: ${s.countries.map(esc).join(' → ')}</div>` : '') +
    (s.nets.length ? `<div>networks: ${s.nets.map((n) => `<span style="color:${hashHue(n.asn)}">AS${esc(n.asn)}</span> ${esc((n.name || '').split(' - ').pop())}`).join(' → ')}</div>` : '') +
    (s.blind && (done || s.blind.end === false) ? `<div class="guess">went blind at ${s.blind.n === 1 ? `hop ${s.blind.from}` : `hops ${s.blind.from}–${s.blind.to}`}${s.blind.end ? ': nothing answered to the end' : ' (later hops answered)'}</div>` : '') + '</div>' : '';
  trEl('tr-body').innerHTML = body + sum;
}
function renderTraceHist() {
  trEl('tr-hist').innerHTML = TR.hist.length ? '<h3>Recent</h3>' + TR.hist.map((e) => `<button class="trh" data-trhist="${esc(e.target)}" title="trace it again">` +
    `${esc(e.target)}<span class="note"> ${e.name ? esc(e.ip) + ' · ' : ''}${e.hops} hops${e.rtt != null ? ' · ' + esc(e.rtt.toFixed(0)) + ' ms' : ''}${e.reached ? '' : ' · not reached'} · ${esc(ago(e.at / 1000))}</span></button>`).join('') : '';
}

// Bring the path into view: turn the globe to its middle and zoom to how far it spreads (once at the first two places, again when it ends).
function fitTrace() {
  const rt = traceRoute(), pts = rt ? [S.home, ...(rt.full || rt.path).filter(isDrawable)] : [];
  if (pts.length < 2 || TR.fitted >= pts.length || !S.globe) return;
  TR.fitted = pts.length;
  const c = d3.geoCentroid({ type: 'MultiPoint', coordinates: pts }), spread = Math.max(...pts.map((p) => d3.geoDistance(c, p)));
  const gz = spread < 0.12 ? 2.4 : spread < 0.35 ? 1.7 : spread < 0.9 ? 1.25 : 1;
  const from = S.rot.slice(), to = [-c[0], Math.max(-70, Math.min(70, -c[1]))], dl = ((to[0] - from[0] + 540) % 360) - 180, g0 = S.gz, t0 = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - t0) / 700), e = t * (2 - t);
    S.rot[0] = from[0] + dl * e; S.rot[1] = from[1] + (to[1] - from[1]) * e; S.gz = g0 + (gz - g0) * e;
    S.zt.globe = d3.zoomIdentity.scale(S.gz); cv.__zoom = S.zt.globe; S.lastInteract = now;
    if (t < 1 && TR.on) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ------------------------------------------------------------------ drawing
function traceFog(rt, pts) {
  const sig = pts.length + '|' + llKey(pts[pts.length - 1]), c = rt._fog;
  if (c && c.sig === sig) return c.map;
  const last = TR.trace && TR.trace.hops.filter((h) => h.ip && h.rtt != null).pop(), reached = last && TR.meta && last.ip === TR.meta.ip;
  const map = routeFog(pts, rt, TR.meta ? TR.meta.ip : '', reached ? last.rtt : null);
  rt._fog = { sig, map }; return map;
}
function drawTraceView(now) {
  const z = S.zt[S.globe ? 'globe' : 'flat'], k = S.globe ? 1 : z.k;
  if (S.globe) { setupOrtho(); ctx.drawImage(globeBaseLayer(), 0, 0, W, H); }
  else {
    ctx.setTransform(DPR * z.k, 0, 0, DPR * z.k, DPR * z.x, DPR * z.y);
    ctx.fillStyle = '#060b17'; ctx.fill(flatPaths.sphere);
    ctx.lineWidth = 0.5 / k; ctx.strokeStyle = '#0f1c33'; ctx.stroke(flatPaths.grat);
    if (flatPaths.land) {
      ctx.fillStyle = '#122039'; ctx.fill(flatPaths.land);
      if (flatPaths.lakes) { ctx.fillStyle = '#060b17'; ctx.fill(flatPaths.lakes); }
      ctx.lineWidth = 0.5 / k; ctx.strokeStyle = '#24406b'; ctx.stroke(flatPaths.borders);
    }
    ctx.lineWidth = 0.8 / k; ctx.strokeStyle = '#1a2d4d'; ctx.stroke(flatPaths.sphere);
  }
  if (S.hopDots.size && TR.gen !== S.routesGen && traceRoute()) applyTrace();   // loadRoutes rebuilt the dots
  const rt = traceRoute();
  const homeP = pt(S.home);
  if (homeP) { ctx.beginPath(); ctx.arc(homeP[0], homeP[1], 4 / zs(k), 0, 7); ctx.fillStyle = KIND_COLOR.self; ctx.fill(); }
  if (rt) {
    const pts = [S.home, ...(rt.full || rt.path).filter(isDrawable)], fog = pts.length > 2 ? traceFog(rt, pts) : new Map();
    const fin = !!(TR.trace && TR.trace.status && TR.trace.status !== 'running'), ink = routeInk(fin, '#5eead4');   // a finished path is the route being examined: pink
    ctx.lineCap = 'round'; ctx.strokeStyle = ink; ctx.lineWidth = 1.8 / k; ctx.globalAlpha = 0.8;
    for (let i = 1; i < pts.length; i++) { if (fog.has(i)) drawFog(pts[i - 1], pts[i], k, now, 2.5, fog.get(i)); else strokeArc(pts[i - 1], pts[i], 14); }
    ctx.globalAlpha = 1; ctx.strokeStyle = ink; ctx.setLineDash([]);
    ctx.font = `${10 / k}px -apple-system, sans-serif`; ctx.textBaseline = 'middle';
    rt.path.forEach((ll, i) => {
      const s = pt(ll), grp = ((rt.hops || [])[i] || []).filter((h) => h && h.ip); if (!s) return;
      const h0 = grp[0] || {}, col = fin ? ink : h0.asn ? hashHue(h0.asn) : '#e2e8f0', ttls = grp.map((h) => +h.ttl).filter(Number.isFinite);
      ctx.beginPath(); ctx.arc(s[0], s[1], 4 / zs(k), 0, 7);
      if (hopIsGuess(h0)) { ctx.strokeStyle = col; ctx.lineWidth = 1.4 / k; ctx.stroke(); } else { ctx.fillStyle = col; ctx.fill(); }
      ctx.fillStyle = '#e2e8f0'; ctx.fillText(ttls.length ? (Math.min(...ttls) === Math.max(...ttls) ? String(ttls[0]) : `${Math.min(...ttls)}–${Math.max(...ttls)}`) : '', s[0] + 7 / k, s[1] - 7 / k);
    });
    ctx.lineCap = 'butt';
    drawPulses(now, k);
  }
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
// A click on a hop's dot opens the ordinary hop panel; anything else goes on to the page's own click handling.
cv.addEventListener('click', (e) => {
  const rt = TR.on && traceRoute(); if (!rt) return;
  const z = S.zt[S.globe ? 'globe' : 'flat'], x = e.clientX, y = e.clientY;
  let best = null, bd = 11;
  for (const ll of rt.path) {
    const p = pt(ll); if (!p) continue;
    const sx = S.globe ? p[0] : p[0] * z.k + z.x, sy = S.globe ? p[1] : p[1] * z.k + z.y, d = Math.hypot(sx - x, sy - y);
    if (d < bd) { bd = d; best = ll; }
  }
  if (!best) return;
  e.stopImmediatePropagation();
  showHop(best[0].toFixed(1) + ',' + best[1].toFixed(1));
}, true);

// ------------------------------------------------------------------ open and close
// The panel hangs below the bar (which wraps on a narrow screen, so its bottom is measured), and exactly one of the globe and the magnifier
// shows as active: the magnifier while the tool is open, the globe when the Internet view is.
function placeTraceBar() { document.getElementById('tracebar').style.setProperty('--tr-top', Math.ceil($('#bar').getBoundingClientRect().bottom + 10) + 'px'); }
function syncTraceBar() {
  $('#trace').setAttribute('aria-pressed', String(TR.on));
  const g = document.querySelector('.seg [data-view="global"]'); if (g) g.classList.toggle('on', S.view === 'global' && !TR.on);
}
addEventListener('resize', () => { if (TR.on) placeTraceBar(); });
function openTrace() {
  if (!TR.on) {
    TR.prev = S.view;
    if (!$('#settings').hidden) setSettings(false);
    select(null);
    TR.internal = true; if (S.view !== 'global') switchView('global'); TR.internal = false;
    TR.on = true;
    trEl('tracebar').hidden = false; placeTraceBar(); syncTraceBar();
    renderTraceBody(); renderTraceHist(); showTraceMsg();
    if (TR.busy && TR.meta) pollTrace(TR.run);
  }
  trEl('tr-q').focus(); trEl('tr-q').select();
}
function closeTrace(keepView) {
  if (!TR.on) return;
  TR.on = false; cancelTrace(); TR.run++; clearTimeout(TR.timer); setBusy(false);   // a run left behind would hold one of the two slots
  clearTraceDots();
  select(null);
  trEl('tracebar').hidden = true;
  if (!keepView && TR.prev && TR.prev !== S.view) { TR.internal = true; switchView(TR.prev); TR.internal = false; }
  syncTraceBar(); syncSettings();
  if (!keepView) $('#trace').focus();   // back where the tool was opened from
}
SET_RUN.trace = () => (TR.on ? closeTrace() : openTrace());
$('#trace').addEventListener('click', () => (TR.on ? closeTrace() : openTrace()));
// Choosing a view (its icon or key) while the tool is open leaves the tool and goes there.
const switchViewBase = switchView;
switchView = function (v) { if (TR.on && !TR.internal) closeTrace(true); const r = switchViewBase(v); syncTraceBar(); return r; };   // eslint-disable-line no-func-assign
// Esc closes the hop panel first (keys.js), and the tool when no panel is open.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !TR.on || !$('#settings').hidden || !$('#panel').hidden) return;
  e.preventDefault(); closeTrace();
}, true);
