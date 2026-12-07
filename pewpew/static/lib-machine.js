/* pewpew helpers: the This machine view and packet health (health classes and their sparkline, protocol and encryption shares, top talkers, headline numbers, the loading banner). */
'use strict';

// The loading banner: shown while the page is young, no packet has moved lately and the traceroute backlog is
// well above what the workers can chew through (more than twice their number). Returns the text, or null.
const LOADING_MAX_S = 300, LOADING_BACKLOG_X = 2;
function loadingBanner({ backlog, workers, recentPackets, sinceLoad }) {
  if (!(backlog > LOADING_BACKLOG_X * Math.max(1, workers || 0)) || recentPackets > 0 || !(sinceLoad < LOADING_MAX_S)) return null;
  return `Loading route data… ${backlog.toLocaleString('en-US')} traces queued; packets will appear as routes resolve`;
}
// ------------------------------------------------------------------ packet health (the Health section of this machine's panel)
// Tone thresholds, in percent of packets: more warnings than this is amber, more errors than this is red.
const HEALTH_WARN_PCT = 5, HEALTH_ERR_PCT = 1;
const HEALTH_WINDOWS = [['5m', 'last 5 min'], ['1h', 'last hour'], ['all', 'since start']];
// 'none' with no packets, else 'err' above HEALTH_ERR_PCT errors, 'warn' above HEALTH_WARN_PCT warnings, else 'ok'.
function healthTone(win) {
  if (!win || !win.total) return 'none';
  const e = (win.errors / win.total) * 100, w = (win.warnings / win.total) * 100;
  return e > HEALTH_ERR_PCT ? 'err' : w > HEALTH_WARN_PCT ? 'warn' : 'ok';
}
// The one-line chip: "0.8% errors · 2.1% warnings", or "no packets yet".
function healthChip(win) {
  return win && win.total ? `${pctText(win.errors, win.total)} errors · ${pctText(win.warnings, win.total)} warnings` : 'no packets yet';
}
// Per-class rows for the table. `classes` is the server's capability list [{id, label, level, note, measurable}], `windows` its windows.
// seen: measurable classes with a count in any window, most in the last hour first; quiet: measurable ones never seen;
// blind: the ones this feed cannot see (never shown as 0%).
function healthRows(classes, windows) {
  const count = (c, w) => (windows[w] && windows[w].classes && windows[w].classes[c.id]) || 0;
  const seen = [], quiet = [], blind = [];
  for (const c of classes || []) {
    if (!c.measurable) { blind.push(c); continue; }
    const row = { ...c, counts: Object.fromEntries(HEALTH_WINDOWS.map(([w]) => [w, count(c, w)])) };
    (row.counts.all > 0 || row.counts['1h'] > 0 ? seen : quiet).push(row);
  }
  const info = (c) => c.level === 'info' ? 1 : 0;   // notes (capture gaps, routine resets) come after the real errors and warnings
  seen.sort((a, b) => info(a) - info(b) || b.counts['1h'] - a.counts['1h'] || b.counts.all - a.counts.all);
  return { seen, quiet, blind };
}
// The last hour as per-minute shares for the sparkline: [{t, e, w}] in percent (0 for a minute with no packets).
function healthSpark(series) {
  return (series || []).map(([t, total, e, w]) => ({ t, e: total ? (e / total) * 100 : 0, w: total ? (w / total) * 100 : 0 }));
}
// The colours of errors and warnings, shared by the bars, their legend and (in style.css, .hl-err / .hl-warn) the table.
const HEALTH_COLORS = { err: '#ef4444', warn: '#facc15' };   // the health colour mode's own (js/modes.js)
// The minute of the series under x pixels of a chart w wide on the fixed axis (lib.js timeX), or null. series: [[minute start s, total, errors, warnings]].
function sparkAt(series, now, w, x, span = WINDOW_MS) {
  const T = now - span + (x / w) * span;
  const s = (series || []).find(([t]) => t * 1000 <= T && T < t * 1000 + 60000);
  return s ? { t: s[0], total: s[1], errors: s[2], warnings: s[3] } : null;
}
// The tooltip of one bar: the minute, then each share and its packet count. timeText(seconds) formats the minute.
function sparkTip(m, timeText) {
  if (!m) return '';
  if (!m.total) return `${timeText(m.t)}: no packets`;
  return `${timeText(m.t)}: errors ${pctText(m.errors, m.total)} (${m.errors.toLocaleString('en-US')}), warnings ${pctText(m.warnings, m.total)} (${m.warnings.toLocaleString('en-US')}) of ${m.total.toLocaleString('en-US')} packets`;
}
// The Health section as HTML: the chip, the windows, the classes, what cannot be measured, the worst remote hosts. data: the /api/health
// body (null while loading); label(ip) names a host for its chip; esc escapes. open: whether the <details> is open.
function healthHtml(data, esc, label = (ip) => ip, open = true) {
  const head = (chip, tone) => `<summary><b>Health</b> <span class="hl-chip hl-${tone}">${esc(chip)}</span></summary>`;
  if (!data) return `<details class="health" data-sect="health"${open ? ' open' : ''}>${head('loading…', 'none')}</details>`;
  const w = data.self.windows, tone = healthTone(w['1h']);
  const { seen, quiet, blind } = healthRows(data.classes, w);
  const head3 = HEALTH_WINDOWS.map(([k, t]) => `<th title="${esc(w[k].total.toLocaleString('en-US'))} packets">${esc(t)}</th>`).join('');
  const cell = (lvl, k) => {
    const t = w[k].total, n = w[k][lvl], limit = lvl === 'errors' ? HEALTH_ERR_PCT : HEALTH_WARN_PCT;
    const cls = !t ? 'none' : (n / t) * 100 > limit ? (lvl === 'errors' ? 'err' : 'warn') : 'ok';
    return `<td class="num hl-${cls}" title="${esc(n.toLocaleString('en-US'))} of ${esc(t.toLocaleString('en-US'))} packets">${esc(pctText(n, t))}</td>`;
  };
  const total = (lvl) => HEALTH_WINDOWS.map(([k]) => cell(lvl, k)).join('');
  const flows = w['1h'].flows != null ? `<tr class="hl-total"><td title="connections first seen in the window, and how many of them had their first error or warning in it">connections affected</td>${
    HEALTH_WINDOWS.map(([k]) => `<td class="num" title="${esc((w[k].flows_bad || 0).toLocaleString('en-US'))} of ${esc((w[k].flows || 0).toLocaleString('en-US'))} connections">${esc(pctText(w[k].flows_bad || 0, w[k].flows || 0))}</td>`).join('')}</tr>` : '';
  const rows = seen.map((r) => `<tr class="${r.level === 'info' ? 'hl-info' : ''}"><td title="${esc(r.note)}">${esc(r.label)} <span class="note">${r.level === 'info' ? 'not counted above' : r.level}</span></td>` +
    HEALTH_WINDOWS.map(([k]) => `<td class="num" title="${esc(r.counts[k].toLocaleString('en-US'))} packets">${esc(pctText(r.counts[k], w[k].total))}</td>`).join('') + '</tr>').join('');
  const sub = [data.synthetic ? '<div class="note guess">demo data: these packets are made up</div>' : '',
    `<div class="note">${esc(w.all.total.toLocaleString('en-US'))} packets since start (this machine only); shares are of these</div>`].join('');
  const quietLine = quiet.length ? `<div class="note">none seen: ${quiet.map((c) => esc(c.label)).join(', ')}</div>` : '';
  const blindLine = blind.length ? `<div class="note">not measurable from this feed: ${blind.map((c) => `<span title="${esc(c.note)}">${esc(c.label)}</span>`).join(', ')}${data.feed_note ? ' (' + esc(data.feed_note) + ')' : ''}</div>` : '';
  const top = (data.top || []).length ? `<h4>Most errors by host <span class="empty">(click to jump)</span></h4><div class="chips">${data.top.map((t) =>
    `<span class="chip" data-node="${esc(t.ip)}" title="${esc(t.errors.toLocaleString('en-US'))} error packets of ${esc(t.packets.toLocaleString('en-US'))}">${esc(label(t.ip))} · ${esc(pctText(t.errors, t.packets))}</span>`).join('')}</div>` : '';
  return `<details class="health" data-sect="health"${open ? ' open' : ''}>${head(healthChip(w['1h']), tone)}${sub}
    <table class="hops hl-tbl"><tr><th></th>${head3}</tr>
    <tr class="hl-total"><td>errors</td>${total('errors')}</tr><tr class="hl-total"><td>warnings</td>${total('warnings')}</tr>${flows}${rows}</table>
    ${quietLine}${blindLine}<canvas class="spark" id="health-spark" title="errors (red) and warnings (amber) as a share of packets, per minute, last ${WINDOW_MS / 60000} minutes"></canvas>
    <div class="hl-legend"><span><i style="background:${HEALTH_COLORS.err}"></i>errors</span><span><i style="background:${HEALTH_COLORS.warn}"></i>warnings</span><span class="note">share of packets that minute; errors at the bottom, warnings stacked; hover for values</span></div>${top}</details>`;
}

// ---- "This machine" view: the small computations behind its numbers and charts (js/view-machine.js draws them)
// A protocol name (as Wireshark names it) in one of the view's categories.
function protoCategory(name) {
  const n = String(name || '').toLowerCase();
  if (/^(tls|ssl|dtls)/.test(n)) return 'tls';
  if (n.startsWith('quic')) return 'quic';
  if (n.startsWith('http')) return 'http';
  if (/^(dns|mdns|llmnr)/.test(n)) return 'dns';
  if (n.startsWith('ssh')) return 'ssh';
  return 'other';
}
const PROTO_LABELS = { tls: 'TLS', quic: 'QUIC', http: 'HTTP', dns: 'DNS', ssh: 'SSH', other: 'other' };
// parts: [[id, label, n]] -> [{id, label, n, pct}], biggest first, empty parts dropped; pct is a share of the sum (0 when the sum is 0).
function shareSplit(parts) {
  const rows = (parts || []).filter(([, , n]) => n > 0), total = rows.reduce((a, [, , n]) => a + n, 0);
  return rows.map(([id, label, n]) => ({ id, label, n, pct: total ? (n * 100) / total : 0 })).sort((a, b) => b.n - a.n);
}
// protos: [[name, packets]] (a host's /api/host `protos`) in the dns / quic / tls / http / ssh / other split.
function protoSplit(protos) {
  const by = new Map();
  for (const [name, n] of protos || []) { const k = protoCategory(name); by.set(k, (by.get(k) || 0) + n); }
  return shareSplit([...by].map(([k, n]) => [k, PROTO_LABELS[k], n]));
}
// ---- the protocol breakdown with a small "other"
// A protocol name as the capture gives it, without the version: TLSv1.3 -> TLS, SSHv2 -> SSH, HTTP2 -> HTTP; anything else as is.
function protoName(name) {
  const n = String(name || '?');
  if (/^tlsv?[\d.]*$/i.test(n)) return 'TLS';
  if (/^sshv?[\d.]*$/i.test(n)) return 'SSH';
  if (/^http/i.test(n)) return 'HTTP';
  return n;
}
// protos: [[name, packets]] and gen: [[ 'tcp/8443', packets ]] (bare TCP/UDP/Data packets by service port; the host's /api/host `protos`
// and `protos_gen`) -> [[name, packets]] with versions merged, and the bare transport entries replaced by their ports (what the ports do not
// account for stays as TCP / UDP).
function protoNames(protos, gen) {
  const GENERIC = new Set(['TCP', 'UDP', 'Data']), by = new Map();
  let bare = 0;
  for (const [name, n] of protos || []) { if (GENERIC.has(name)) bare += n; else by.set(protoName(name), (by.get(protoName(name)) || 0) + n); }
  let named = 0;
  for (const [label, n] of gen || []) { by.set(label, (by.get(label) || 0) + n); named += n; }
  if (bare - named > 0) by.set('TCP/UDP, other ports', bare - named);
  return [...by];
}
// Rows [{label, n}] biggest first -> the rows to show: every protocol is named except the smallest ones, which are folded into one
// "other" row only while that tail stays at or under maxPct of the total (a tail of one row is just named); with the default 0 nothing is folded.
// Ties keep the label order.
const OTHER_FOLD_ABOVE = 0;   // percent: fold the smallest protocols into "other" while they stay at or under this share; 0 = never fold, show all
function foldTail(rows, maxPct = OTHER_FOLD_ABOVE) {
  const all = (rows || []).filter((r) => r.n > 0).sort((a, b) => b.n - a.n || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  const total = all.reduce((a, r) => a + r.n, 0);
  if (!total) return [];
  let k = all.length, tail = 0;   // (with maxPct 0 nothing is small enough: the loop does not run)   // k rows named; the rest is the tail
  while (k > 0 && (tail + all[k - 1].n) * 100 <= maxPct * total) { tail += all[k - 1].n; k--; }
  const rest = all.length - k;
  const named = rest <= 1 ? all : all.slice(0, k);
  const out = named.map((r) => ({ id: r.label, label: r.label, n: r.n, pct: (r.n * 100) / total }));
  if (rest > 1) out.push({ id: 'other', label: 'other', n: tail, pct: (tail * 100) / total, members: all.slice(k).map((r) => r.label) });
  return out;
}
// A colour for a protocol that does not change between ticks: a fixed table for the well-known ones, otherwise a hue from the name.
// The app colour mode's colours (js/modes.js), so a protocol is the same colour here as on the map.
const PROTO_COLORS = { TLS: '#38bdf8', QUIC: '#a78bfa', HTTP: '#fbbf24', DNS: '#34d399', mDNS: '#34d399', SSH: '#f472b6', ICMP: '#facc15', ARP: '#94a3b8', NTP: '#2dd4bf', DHCP: '#94a3b8', SSDP: '#94a3b8', other: '#64748b' };
function protoColor(label) {
  if (PROTO_COLORS[label]) return PROTO_COLORS[label];
  let h = 0;
  for (let i = 0; i < label.length; i++) h = (h * 31 + label.charCodeAt(i)) >>> 0;
  return `hsl(${h % 360} 55% 60%)`;
}
// The whole thing for the view: the folded rows with a colour each.
const protoBreakdown = (protos, gen, maxPct = OTHER_FOLD_ABOVE) => foldTail(protoNames(protos, gen).map(([label, n]) => ({ label, n })), maxPct).map((r) => ({ ...r, color: protoColor(r.label) }));
// enc: {enc, plain, ctl, unk} bytes -> encrypted vs plain vs control vs unknown, with shares.
function encSplit(enc) {
  const e = enc || {};
  return shareSplit([['enc', 'encrypted', e.enc || 0], ['plain', 'plaintext', e.plain || 0], ['ctl', 'control', e.ctl || 0], ['unk', 'unknown', e.unk || 0]]);
}
// The n biggest rows by valueOf(row), biggest first; ties keep their order.
function topN(rows, n, valueOf = (r) => r[1]) {
  return (rows || []).map((r, i) => [r, i]).sort((a, b) => valueOf(b[0]) - valueOf(a[0]) || a[1] - b[1]).slice(0, n).map((x) => x[0]);
}
// Applications from /api/through ({ip: {apps: [{name, count}]}}): packets per program over the listed hosts, busiest first.
function appTotals(through, ips, n = 6) {
  const by = new Map();
  for (const ip of ips || []) for (const a of ((through || {})[ip] || {}).apps || []) by.set(a.name, (by.get(a.name) || 0) + a.count);
  return topN([...by], n);
}
// The last hour of this machine's packets per second, from /api/health `self.series` ([minute, total, errors, warnings]).
const healthPps = (series) => (series || []).map(([, total]) => (total || 0) / 60);
// One reading of the live totals (the SSE `stats`: cumulative pkts and bytes, host count) against the previous one, dtSec apart:
// the packets per second, bits per second and host count shown in the top bar. The This machine view reads the very same snapshot.
function statSnapshot(prev, stats, dtSec) {
  return { pkts: stats.pkts, bytes: stats.bytes, hosts: stats.hosts, pps: rateBetween(prev.pkts, stats.pkts, dtSec), bps: rateBetween(prev.bytes, stats.bytes, dtSec) * 8 };
}
// The text of the three headline figures, built once for both the bar and the This machine view (so rounding, units and grouping match).
const statText = (snap, fmtBits) => ({ pps: Math.round(snap.pps).toLocaleString(), bps: fmtBits(snap.bps), hosts: snap.hosts.toLocaleString() });
// Top talkers with the direction split. peers: [[ip, total bytes both ways]], peersOut: {ip: bytes this machine sent to it}; received is
// the rest. sort: 'total' (default), 'out' (sent) or 'in' (received); the biggest n. outPct is the sent share of the total, for the bar.
function talkerRows(peers, peersOut, sort = 'total', n = 8) {
  const key = sort === 'out' || sort === 'in' ? sort : 'total';
  const rows = (peers || []).map(([ip, total]) => { const out = Math.min(total, Math.max(0, (peersOut || {})[ip] || 0)); return { ip, total, out, in: total - out, outPct: total ? (out / total) * 100 : 0 }; });
  return rows.sort((a, b) => b[key] - a[key] || b.total - a.total || (a.ip < b.ip ? -1 : 1)).slice(0, n);
}
// The two numbers of a row as text, with the same byte formatter as the rest of the view.
const talkerText = (row, fmtB) => ({ up: '\u2191 ' + fmtB(row.out), down: '\u2193 ' + fmtB(row.in) });

if (typeof module !== 'undefined') Object.assign(module.exports, { LOADING_MAX_S, loadingBanner, HEALTH_WARN_PCT, HEALTH_ERR_PCT, HEALTH_WINDOWS, healthTone, healthChip, healthRows, healthSpark, HEALTH_COLORS, sparkAt, sparkTip, healthHtml, protoCategory, shareSplit, protoSplit, protoName, protoNames, OTHER_FOLD_ABOVE, foldTail, protoColor, protoBreakdown, encSplit, topN, appTotals, healthPps, statSnapshot, statText, talkerRows, talkerText });
