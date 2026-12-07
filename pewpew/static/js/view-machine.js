'use strict';
// view-machine.js: the "This machine" view: numbers and charts for this computer, no map. Data we already have: this machine's host
// detail (/api/host: bytes in and out, protocols, encryption, busiest peers, the last minute), the Health section (panel-health.js),
// /api/through for the programs behind the busiest peers (only with --apps), and a small ring of throughput samples kept here
// (one per stats tick for the length of the chart window: no per-packet storage). The pure sums and scalings are in lib.js. Nothing is rebuilt wholesale: each
// block updates its own numbers, and a list is rebuilt only when its content changed, so scroll position and focus stay.
const MM_BLOCKS = [['numbers', 'Numbers'], ['charts', 'Charts'], ['health', 'Health'], ['talkers', 'Top talkers'], ['apps', 'Top applications'],
  ['protos', 'Protocol split'], ['enc', 'Encrypted vs plain'], ['capture', 'Capture source']];
const mm = { show: store('mm', {}), detail: null, prev: null, rates: null, ring: [], snap: null, through: null, throughAt: 0, sigs: {}, ymax: {}, sort: store('mmSort', 'total'), timer: null, busy: false };
const mmOn = (id) => mm.show[id] !== false;
const mmEl = (id) => document.getElementById('mm-' + id);
const mmNode = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const MM_RING_CAP = WINDOW_MS / 1000 + 60;   // the window in one-second ticks, and a minute over

function setMmBlock(id, on) {
  mm.show[id] = on; save('mm', mm.show);
  const el = document.getElementById('mmb-' + id);
  if (el) el.hidden = !on;
  if (typeof syncSettings === 'function') syncSettings();
  renderMachine();
}
function resetMachine() { mm.show = {}; save('mm', mm.show); MM_BLOCKS.forEach(([id]) => { const el = document.getElementById('mmb-' + id); if (el) el.hidden = false; }); }
for (const [id] of MM_BLOCKS) { SET_STATE['mm_' + id] = () => mmOn(id); SET_RUN['mm_' + id] = () => setMmBlock(id, !mmOn(id)); }

function buildMachine() {
  const root = $('#machine');
  const card = (id, title, ...kids) => { const c = mmNode('section', 'mmcard'); c.id = 'mmb-' + id; c.hidden = !mmOn(id); c.append(mmNode('h3', null, title), ...kids); return c; };
  const big = (id, label) => { const d = mmNode('div', 'mmbig'); d.append(mmNode('b', null, '-'), mmNode('span', null, label)); d.firstChild.id = 'mm-' + id; return d; };
  const nums = mmNode('div', 'mmnums'); nums.append(big('pps', 'pkt/s'), big('bps', 'bit/s'), big('in', 'in'), big('out', 'out'), big('hosts', 'hosts'), big('flows', 'flows (5 min)'), big('talking', 'hosts talking'));
  const chart = (id, label) => { const d = mmNode('div', 'mmchart'); d.append(mmNode('div', 'mmcap', label)); const c = mmNode('canvas'); c.id = 'mm-' + id; d.append(c); return d; };
  const sortBar = () => {
    const d = mmNode('div', 'mmsort'); d.append(mmNode('span', null, 'sort by'));
    for (const [k, t] of [['total', 'total'], ['out', 'sent'], ['in', 'received']]) { const b = mmNode('button', null, t); b.dataset.sort = k; b.classList.toggle('on', mm.sort === k); d.append(b); }
    return d;
  };
  const list = (id) => { const d = mmNode('div', 'mmlist'); d.id = 'mm-' + id; return d; };
  root.replaceChildren(
    card('numbers', 'Now', nums),
    card('charts', 'Last 15 minutes', chart('spark-bps', 'throughput, 10 s buckets (starts when this page opened)'), chart('spark-pps', 'packets per second, 10 s buckets (before this page opened: per minute)')),
    card('health', 'Health', list('health')),
    card('talkers', 'Top talkers', mmNode('div', 'mmcap', 'remote hosts, bytes sent \u2191 and received \u2193 since the server started; click one for its panel'), sortBar(), list('talkers')),
    card('apps', 'Top applications', mmNode('div', 'mmcap', 'the programs on this machine behind the busiest peers (--apps)'), list('apps')),
    card('protos', 'Protocols', mmNode('div', 'mmcap', 'every protocol seen, by share of packets; bare TCP/UDP is named by port; scroll for the rest'), list('protos')),
    card('enc', 'Encrypted vs plain', list('enc')),
    card('capture', 'Capture', list('capture')));
}

// A row of bars: [{label, pct, n}] as a stacked split.
function mmSplit(el, rows, fmt, unit = 'packets') {
  const sig = JSON.stringify(rows.map((r) => [r.id, Math.round(r.pct * 10)]));
  if (mm.sigs[el.id] === sig) return;
  mm.sigs[el.id] = sig;
  el.replaceChildren(...rows.map((r) => {
    const row = mmNode('div', 'mmbar'), fill = mmNode('i'); fill.style.width = r.pct.toFixed(1) + '%'; fill.className = 'c-' + r.id; if (r.color) fill.style.background = r.color;
    row.title = `${r.label}: ${shareText(r.pct)} of ${unit}` + (r.members ? ` (${r.members.join(', ')})` : '') + (fmt ? '' : ` (${r.n.toLocaleString()})`);
    const t = mmNode('div', 'mmtrack'); t.append(fill);
    row.append(mmNode('span', 'mmname', r.label), t, mmNode('span', 'mmval', shareText(r.pct) + (fmt ? ' · ' + fmt(r.n) : '')));
    return row;
  }));
  if (!rows.length) el.append(mmNode('div', 'mmcap', 'nothing yet'));
}
function mmRows(el, rows) {   // rows: [{ip, name, sub, val}]; click opens the host panel (data-node, handled below)
  const sig = JSON.stringify(rows);
  if (mm.sigs[el.id] === sig) return;
  mm.sigs[el.id] = sig;
  el.replaceChildren(...rows.map((r) => {
    const row = mmNode('div', r.ip ? 'mmrow go' : 'mmrow'), main = mmNode('div', 'mmmain', r.name);
    if (r.ip) row.dataset.node = r.ip;
    if (r.sub) main.append(mmNode('div', 'mmsub', r.sub));
    row.append(main, mmNode('div', 'mmval', r.val));
    return row;
  }));
  if (!rows.length) el.append(mmNode('div', 'mmcap', 'nothing yet'));
}
// A chart on a fixed time axis (lib.js timeX): the right edge is now, the left edge WINDOW_MS ago, a point sits at its timestamp.
// samples: [t ms, value]. The y maximum is ratcheted (up at once, down slowly) so the line does not rescale on every tick.
// Talkers, updated in place (the rows are clicked): a name, a sent/received bar, the two numbers. Rows are rebuilt only when the order of hosts changes.
function mmTalkers(el, rows) {
  const sig = rows.map((r) => r.ip).join();
  if (mm.sigs[el.id] !== sig) {
    mm.sigs[el.id] = sig;
    el.replaceChildren(...rows.map((r) => {
      const row = mmNode('div', 'mmrow go mmtalk'), main = mmNode('div', 'mmmain', ''), sub = mmNode('div', 'mmsub'), bar = mmNode('div', 'mmtrack mmsplit'), up = mmNode('i', 'c-out'), nums = mmNode('div', 'mmval');
      row.dataset.node = r.ip; bar.append(up); main.append(mmNode('span', 'mmname'), sub); row.append(main, bar, nums);
      return row;
    }));
    if (!rows.length) el.append(mmNode('div', 'mmcap', 'nothing yet'));
  }
  rows.forEach((r, i) => {
    const row = el.children[i]; if (!row || !row.dataset.node) return;
    const h = S.hosts.get(r.ip), asn = h && h.asn, name = label(h || { ip: r.ip, names: [], hostname: '' }), t = talkerText(r, fmtB);
    const sub = [name !== r.ip ? r.ip : '', asn && asn.asn ? 'AS' + asn.asn + ' ' + (asn.name || '').replace(/^\S+ - /, '') : ''].filter(Boolean).join(' \u00b7 ');
    const set = (n, v) => { if (n.textContent !== v) n.textContent = v; };
    set(row.querySelector('.mmname'), name); set(row.querySelector('.mmsub'), sub);
    row.querySelector('.mmsplit i').style.width = r.outPct.toFixed(1) + '%';
    set(row.querySelector('.mmval'), t.up + '  ' + t.down);
    row.title = `${name}: sent ${fmtB(r.out)}, received ${fmtB(r.in)}`;
  });
}
function mmDraw(canvas, key, samples, color, fmt, floorMax) {
  if (!canvas) return;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  const now = Date.now(), vis = samples.filter(([t]) => t >= now - WINDOW_MS), peak = Math.max(0, ...vis.map((x) => x[1]));
  const max = mm.ymax[key] = ratchetMax(mm.ymax[key] || 0, Math.max(peak, floorMax || 0), floorMax || 0);
  canvas.width = w * DPR; canvas.height = h * DPR;
  const g = canvas.getContext('2d'); g.scale(DPR, DPR);
  g.strokeStyle = '#1b2a45'; g.lineWidth = 1;
  for (const f of [1 / 3, 2 / 3]) { g.beginPath(); g.moveTo(f * w, 0); g.lineTo(f * w, h); g.stroke(); }   // 10 and 5 minutes ago
  const pts = timePoints(vis, now, w, h, max);
  if (pts.length) {
    g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.strokeStyle = color; g.lineWidth = 1.5; g.stroke();
    g.lineTo(pts[pts.length - 1][0], h); g.lineTo(pts[0][0], h); g.closePath(); g.fillStyle = color + '33'; g.fill();
  }
  if (pts.length === 1) { g.beginPath(); g.arc(pts[0][0], pts[0][1], 2.5, 0, 7); g.fillStyle = color; g.fill(); }   // one bucket so far: a dot
  g.fillStyle = '#7d8ba3'; g.font = '10px -apple-system, sans-serif';
  g.fillText(pts.length ? 'peak ' + fmt(peak) : 'collecting…', 6, 12);
  g.textAlign = 'right'; g.fillText('now', w - 4, h - 4); g.textAlign = 'left'; g.fillText('-' + WINDOW_MS / 60000 + ' min', 4, h - 4);
}
const mmSelf = () => (S.info && S.info.self && S.info.self[0]) || (S.devices.get('self') || {}).primary || null;

function renderMachine() {
  if (S.view !== 'machine') return;
  const d = mm.detail, r = mm.rates;
  const sn = mm.snap;   // the snapshot the top bar was just drawn from
  const txt = sn ? statText(sn, fmtBits) : { pps: '-', bps: '-', hosts: '-' };   // the very text the bar shows
  $('#mm-pps').textContent = txt.pps; $('#mm-bps').textContent = txt.bps; $('#mm-hosts').textContent = txt.hosts;
  $('#mm-in').textContent = r ? fmtBits(r.in * 8) + '/s' : '-';
  $('#mm-out').textContent = r ? fmtBits(r.out * 8) + '/s' : '-';
  const win = healthData && healthData.self.windows['5m'];
  $('#mm-flows').textContent = win ? win.flows.toLocaleString() : '-';
  const cut = performance.now() - 60000;
  $('#mm-talking').textContent = [...S.hosts.values()].filter((h) => isRemote(h) && h.seen > cut).length.toLocaleString();
  if (mmOn('charts')) {
    // both charts: the same fixed window, one mean per 10 s bucket. The packet rate also has the server's per-minute series, which
    // fills the part from before this page opened; the throughput starts when the page did.
    const live = bucketMeans(mm.ring.map((x) => [x[0], x[1]])), hist = healthData ? healthData.self.series.map(([m, total]) => [m * 1000 + 30000, total / 60]) : [];
    mmDraw(mmEl('spark-bps'), 'bps', bucketMeans(mm.ring.map((x) => [x[0], x[2]])), '#38bdf8', fmtBits, 1000);
    mmDraw(mmEl('spark-pps'), 'pps', mergeSeries(hist, live), '#34d399', (v) => Math.round(v) + ' pkt/s', 5);
  }
  if (mmOn('health')) {
    const html = healthSection();
    if (mm.sigs.health !== html) { mm.sigs.health = html; mmEl('health').innerHTML = html; }
    drawHealthSpark();
  }
  if (d && mmOn('talkers')) mmTalkers(mmEl('talkers'), talkerRows(d.peers, d.peers_out, mm.sort, 8));
  const appsBlock = document.getElementById('mmb-apps');
  if (appsBlock) appsBlock.hidden = !mmOn('apps') || !(S.info && S.info.apps);   // no --apps: no applications
  if (mm.through && mmOn('apps') && S.info && S.info.apps) mmRows(mmEl('apps'), appTotals(mm.through, Object.keys(mm.through)).map(([name, n]) => ({ name, val: n.toLocaleString() + ' pkts' })));
  if (d && mmOn('protos')) mmSplit(mmEl('protos'), protoBreakdown(d.protos, d.protos_gen), null);
  if (d && mmOn('protos')) { const cap = $('#mmb-protos .mmcap'); const t = `every protocol seen (${mmEl('protos').querySelectorAll('.mmbar').length}), by share of packets; bare TCP/UDP is named by port; scroll for the rest`; if (cap.textContent !== t) cap.textContent = t; }
  if (d && mmOn('enc')) mmSplit(mmEl('enc'), encSplit(d.enc), fmtB, 'bytes');
  if (mmOn('capture')) {
    const i = S.info || {}, f = healthData && healthData.feed;
    mmRows(mmEl('capture'), [{ name: 'source', val: `${i.source || '?'}${i.iface ? ' · ' + i.iface : ''}` }, { name: 'feed', val: f || String(i.mode || '?') },
      { name: 'history', val: i.retention ? Math.round(i.retention / 3600) + ' h' : '?' }, { name: 'applications', val: i.apps ? 'on' : 'off' },
      ...(d ? [{ name: 'seen since start', val: `${(d.pkts || 0).toLocaleString()} pkts · ${fmtB((d.bytes_in || 0) + (d.bytes_out || 0))}` }] : [])]);
  }
}

// One tick drives everything: events.js calls this each time it redraws the top-bar counters (about once a second). The snapshot is
// appended to the throughput ring, and, while this view shows, this machine's detail is fetched and the whole view drawn from the same
// snapshot, so the counters here and in the bar always agree and change together. There is no timer of its own.
function onStatTick(snap) {
  mm.snap = snap;
  ringPush(mm.ring, [Date.now(), snap.pps, snap.bps], MM_RING_CAP);
  if (S.view === 'machine' && !document.hidden) refreshMachine();
}
async function refreshMachine() {
  if (mm.busy) { renderMachine(); return; }
  mm.busy = true;
  try {
    const ip = mmSelf();
    if (ip) {
      const d = await api('/api/host?ip=' + encodeURIComponent(ip)), t = performance.now();
      if (mm.prev) mm.rates = { in: rateBetween(mm.prev.in, d.bytes_in, (t - mm.prev.t) / 1000), out: rateBetween(mm.prev.out, d.bytes_out, (t - mm.prev.t) / 1000) };
      mm.prev = { t, in: d.bytes_in, out: d.bytes_out }; mm.detail = d;
      if (S.info && S.info.apps && Date.now() - mm.throughAt > 10000 && mmOn('apps')) {
        mm.throughAt = Date.now();
        const ips = topN(d.peers || [], 30).map((p) => p[0]);
        if (ips.length) api('/api/through?ips=' + ips.map(encodeURIComponent).join(',')).then((t2) => { mm.through = t2; }).catch(() => {});
      }
    }
  } catch { /* the server is restarting */ }
  mm.busy = false;
  renderMachine();
}
// A click on a host or hop opens its panel as everywhere else; a <details> remembers whether it was open, like in the panel.
$('#machine').addEventListener('click', (e) => {
  const sb = e.target.closest('[data-sort]');
  if (sb) { mm.sort = sb.dataset.sort; save('mmSort', mm.sort); $('#machine').querySelectorAll('[data-sort]').forEach((b) => b.classList.toggle('on', b.dataset.sort === mm.sort)); mm.sigs.talkers = ''; renderMachine(); return; }
  const n = e.target.closest('[data-node]');
  if (n) selectIp(n.dataset.node);
});
$('#machine').addEventListener('toggle', (e) => {
  const d = e.target, name = d.dataset && d.dataset.sect;
  if (!name || sectionOpen(sectMemory, name, !d.open) === d.open) return;
  setSectionOpen(sectMemory, name, d.open); save('sections', sectMemory);
}, true);
buildMachine();
