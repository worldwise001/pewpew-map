'use strict';
// panel-queue.js: trace queue, switch, topology, selectIp
// Background traceroute queue (the server's AutoTracer): a header button with the counts, and a panel
// listing what is running, what is next and what just finished.
let traceQ = null, pageRev = null;
$('#reload').addEventListener('click', () => location.reload());
async function pollTraceQueue() {
  try {
    const info = await (await fetch('/api/info', { signal: AbortSignal.timeout(5000) })).json();
    traceQ = info.autotrace || null;
    if (info.rev) { if (pageRev == null) pageRev = info.rev; else if (info.rev !== pageRev) $('#reload').hidden = false; }   // the server runs newer page code
  } catch { return; }
  const b = $('#traceq');
  b.hidden = !traceQ;
  updateLoadingBanner();
  if (traceQ) {
    const a = traceQ.active.length;
    b.textContent = `↯ ${a} · ${traceQ.queued} queued`;
    b.classList.toggle('on', a > 0);
    if (S.sel === null && panelNav.cur?.isTraceQueue && !$('#panel').hidden) renderTraceQueue();
  }
}
// A brief, non-blocking note while the first routes resolve and nothing is moving yet (see loadingBanner in lib.js).
let loadingClosed = false;
$('#loading button').addEventListener('click', () => { loadingClosed = true; $('#loading').hidden = true; });
function updateLoadingBanner() {
  const now = performance.now();
  const text = loadingClosed || !traceQ ? null : loadingBanner({ backlog: traceQ.queued, workers: traceQ.workers,
    recentPackets: S.lastShot && now - S.lastShot < 10000 ? 1 : 0, sinceLoad: now / 1000 });
  $('#loading span').textContent = text || '';
  $('#loading').hidden = !text;
}
function renderTraceQueue() {
  const q = traceQ; if (!q) return;
  const nm = (ip) => { const h = S.hosts.get(ip); return `<span class="peer" data-node="${esc(ip)}"><span class="lbl">${esc(h ? label(h) : ip)}</span></span>`; };
  const rows = (list, f) => list.length ? `<table class="hops">${list.map((r) => `<tr><td>${nm(r[0])}<br><span class="note">${esc(r[0])}${f(r)}</span></td></tr>`).join('')}</table>` : '<div class="empty">none</div>';
  const scroll = $('#panel').scrollTop;
  $('#panel-body').innerHTML = `<h2>Traceroute queue<span class="tag">auto</span></h2>
    <div class="sub">${q.workers} at a time · busiest hosts first · one trace per /24 (IPv4) or /48 (IPv6) per ${q.refresh_min % 1440 === 0 ? (q.refresh_min === 1440 ? 'day' : q.refresh_min / 1440 + ' days') : q.refresh_min % 60 === 0 ? (q.refresh_min === 60 ? 'hour' : q.refresh_min / 60 + ' hours') : q.refresh_min + ' min'}</div>
    <dl class="kv"><dt>queued</dt><dd>${q.queued.toLocaleString()}</dd><dt>traced</dt><dd>${q.done.toLocaleString()}</dd>
      <dt>skipped</dt><dd>${q.skipped.toLocaleString()} <span class="note">(a neighbour in the same prefix was traced)</span></dd>
      <dt>prefixes covered</dt><dd>${q.prefixes.toLocaleString()}</dd></dl>
    <h3>Tracing now</h3>${rows(q.active, (r) => ` · ${r[1]}s`)}
    <h3>Next up</h3>${rows(q.next, (r) => ` · ${r[2] === 2 ? 'unplaced · ' : r[2] === 1 ? 'location unsure · ' : ''}${fmtB(r[1])} seen`)}
    ${q.queued > q.next.length ? `<div class="note">…and ${(q.queued - q.next.length).toLocaleString()} more</div>` : ''}
    <h3>Just finished</h3>${rows(q.recent, (r) => ` · ${r[1]}s ago`)}
    <div class="note">Results place hosts and hop dots on the map (<b>r</b> toggles routes).</div>`;
  $('#panel').scrollTop = scroll;
}
function showTraceQueue() {
  unselect();
  const view = () => showTraceQueue();
  view.isTraceQueue = true;
  panelView(view);
  $('#panel').hidden = false;
  renderTraceQueue();
}
function showSwitch(sw) {
  unselect();
  if (!sw) return select(null);
  panelView(() => showSwitch(sw));
  const ports = [...S.devices.values()].filter((d) => d.sw === sw && d.kind !== 'switch').sort((a, b) => String(a.port).localeCompare(String(b.port), undefined, { numeric: true }));
  const ups = [...(S.swAdj.get(sw.key) || [])].map((k) => S.devices.get(k));
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = panelHtml({ title: sw.label, tag: 'switch', sub: sw.sub, sections: [{ html: `<h3>Uplinks</h3>${ups.length ? ups.map((u) => `<div class="chip">${esc(u.label)}</div>`).join(' ') : '<div class="empty">none seen</div>'}
    <h3>Ports (${ports.length} devices)</h3><table class="hops">${ports.map((d) => `<tr><td class="ip">${esc(d.port)}</td><td><span class="peer" data-node="${esc(d.primary)}"><span class="lbl">${esc(d.label)}</span></span><br><span class="note">${esc(d.primary)}</span></td></tr>`).join('')}</table>
    ${S.topo?.errors?.length ? `<div class="note">${S.topo.errors.map(esc).join('<br>')}</div>` : ''}
    <div class="note">polled ${S.topo?.polled ? ago(S.topo.polled) : '—'} from the RouterOS REST API</div>` }] }, esc);
}
async function loadTopology() {
  try {
    const t = await (await fetch('/api/topology')).json();
    if (t.disabled) return;
    S.topo = t; S.devDirty = true;
  } catch { /* retry next round */ }
}
function selectIp(ip) {
  const h = S.hosts.get(ip);
  const dev = h && !isRemote(h) ? S.devices.get(h.dev) : null;
  select(dev ? { type: 'host', ip, ips: dev.ips, dev: dev.key } : { type: 'host', ip });
}
$('#panel-body').addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]');
  if (act && S.sel) {
    const ip = S.sel.ip;
    if (act.dataset.act === 'trace') {
      S.traces.set(ip, { status: 'running', hops: [], started: Date.now() / 1000 });
      api(`/api/trace?ip=${encodeURIComponent(ip)}&start=1${homeQuery(S.homeSet, S.home)}`).then((t) => S.traces.set(ip, t.error ? { status: 'error', error: t.error, hops: [] } : t));
      setTimeout(loadRoutes, 20000); setTimeout(loadRoutes, 45000);
    } else if (act.dataset.act === 'shodan') {
      S.shodan.set(ip, { loading: true });
      api(`/api/shodan?ip=${encodeURIComponent(ip)}`).then((s) => S.shodan.set(ip, s)).catch((err) => S.shodan.set(ip, { error: String(err) }));
    }
    refreshPanel(); return;
  }
  const asnEl = e.target.closest('[data-asn], .asnrow');
  if (asnEl) {
    const asn = +(asnEl.dataset.asn || asnEl.dataset.ip);
    S.asnOpen = S.asnOpen === asn && asnEl.dataset.asn ? null : asn;
    if (S.asnOpen && !S.asn.has(asn)) {
      S.asn.set(asn, { loading: true });
      api(`/api/asn?asn=${asn}`).then((a) => { S.asn.set(asn, a); refreshPanel(); });
    }
    refreshPanel(); return;
  }
  const trEl = e.target.closest('tr[data-trunk]');
  if (trEl && !e.target.closest('.asn-link')) { flyTo(trEl.dataset.mid.split(',').map(Number)); showBackbone(trEl.dataset.trunk); return; }
  const cabEl = e.target.closest('tr[data-cable]');
  if (cabEl && !e.target.closest('a') && S.hi && S.hi.all) {   // one cable of a landing, or all of them again
    const only = S.hi.cables.size === 1 && S.hi.cables.has(cabEl.dataset.cable);
    S.hi.cables = only ? new Set(S.hi.all) : new Set([cabEl.dataset.cable]);
    document.querySelectorAll('tr[data-cable]').forEach((r) => r.classList.toggle('sel', !only && r === cabEl));
    return;
  }
  const infEl = e.target.closest('tr[data-infra]');
  if (infEl) {
    const [type, i] = infEl.dataset.infra.split(':');
    if (type === 'landing') showLanding({ type, i: +i }); else showInfraItem({ type, i: +i });
    return;
  }
  const facEl = e.target.closest('[data-fac]');
  if (facEl) { showInfraItem({ type: 'fac', i: +facEl.dataset.fac }); return; }
  const ixEl = e.target.closest('[data-ix]');
  if (ixEl) { showInfraItem({ type: 'ix', i: +ixEl.dataset.ix }); return; }
  const nodeEl = e.target.closest('[data-node]');   // any IP address (hop, router, host, peer): one first-class node, one way in
  if (nodeEl && !e.target.closest('.asn-link')) {
    const ll = nodeEl.dataset.ll || nodeEl.closest('tr[data-ll]')?.dataset.ll;
    if (ll) flyTo(ll.split(',').map(Number));
    openNode(nodeEl.dataset.node);
    return;
  }
  const hopRow = e.target.closest('tr[data-ll]');
  if (hopRow) {
    const ll = hopRow.dataset.ll.split(',').map(Number);
    flyTo(ll);
    let spot = S.hopDots.get(ll[0].toFixed(1) + ',' + ll[1].toFixed(1)), best = 0.5;   // the place's own panel: routers there, who passes through
    if (!spot) for (const d of S.hopDots.values()) { const dd = Math.hypot(d.ll[0] - ll[0], d.ll[1] - ll[1]); if (dd < best) { best = dd; spot = d; } }
    if (spot) showHop(spot.key);
    return;
  }
  const sw = e.target.closest('[data-switch]');
  if (sw) { S.sel.ip = sw.dataset.switch; refreshPanel(); return; }
});

