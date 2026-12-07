/* pewpew — "what's been hit" page: windowed traffic history from the server's SQLite rollups. */
'use strict';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtB = (n) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return (i ? n.toFixed(1) : n) + ' ' + u[i]; };
const ago = (t) => { const s = Math.max(0, Date.now() / 1000 - t); return s < 90 ? 'now' : s < 3600 ? Math.round(s / 60) + 'm ago' : s < 86400 ? (s / 3600).toFixed(1) + 'h ago' : (s / 86400).toFixed(1) + 'd ago'; };
for (const [name, value] of Object.entries(PAL)) document.documentElement.style.setProperty(`--c-${name}`, value);
const ENC = [['enc', PAL.green], ['plain', PAL.amber], ['ctl', PAL.grey], ['unk', PAL.violet]];
const DIR = [['out', PAL.blue], ['in', PAL.green], ['scan', PAL.rose], ['lan', PAL.grey], ['transit', PAL.violet]];
const PORTS = { 22: 'ssh', 23: 'telnet', 25: 'smtp', 53: 'dns', 80: 'http', 123: 'ntp', 443: 'https', 445: 'smb',
  993: 'imaps', 1900: 'ssdp', 3306: 'mysql', 3389: 'rdp', 5353: 'mdns', 5432: 'postgres', 5900: 'vnc', 6379: 'redis',
  8006: 'proxmox', 8080: 'http-alt', 8443: 'https-alt', 51820: 'wireguard' };

const qs = new URLSearchParams(location.search);
for (const k of ['window', 'group', 'dir']) if (qs.get(k)) $('#' + k).value = qs.get(k);
if (qs.get('q')) $('#q').value = qs.get('q');
let data = null, sortKey = 'bytes', sortDir = -1, timer = null;

// The location column may come from DB-IP, whose licence wants a link back on the page.
fetch('/api/info').then((r) => r.json()).then((i) => {
  if (i.dbip) $('#credit').innerHTML = '<a href="https://db-ip.com" target="_blank" rel="noopener noreferrer">IP Geolocation by DB-IP</a>';
}).catch(() => {});

function mini(obj, keys) {
  const total = Object.values(obj || {}).reduce((a, b) => a + b, 0);
  if (!total) return '';
  return `<div class="mini" title="${esc(keys.filter(([k]) => obj[k]).map(([k]) => `${k} ${Math.round(100 * obj[k] / total)}%`).join(' · '))}">` +
    keys.filter(([k]) => obj[k]).map(([k, c]) => `<i style="width:${(100 * obj[k] / total).toFixed(1)}%;background:${c}"></i>`).join('') + '</div>';
}
function describe(r, group) {
  const m = r.meta || {};
  if (group === 'pair') {
    const [a, b] = r.meta || [];
    const n = (x) => (x && (x.label || (x.names || []).slice(-1)[0])) || (x && x.ip) || '?';
    const names = (r.names || []).map(([x, how]) => how === 'sni' ? x : x + ' (dns)');
    return { label: `${n(a)} ⇄ ${n(b)}`, sub: names.length ? `for ${names.join(', ')} · ${r.key}` : r.key, where: '', ip: null };
  }
  if (group === 'asn') {
    const a = m.asn || {};
    return { label: r.key === 'unknown' ? 'unknown network' : `${r.key} ${a.name || ''}`, sub: `${r.ip_count} hosts`, where: '', ip: null };
  }
  if (group === 'country') return { label: r.key, sub: `${r.ip_count} hosts`, where: '', ip: null };
  const ip = (r.ips || [])[0];
  const name = m.label || (m.names || []).slice(-1)[0] || m.vendor || '';
  const g = m.geo || {};
  const where = [g.city, g.country].filter(Boolean).join(', ');
  const asn = m.asn ? `AS${m.asn.asn} ${m.asn.name || ''}` : '';
  return { label: group === 'service' ? `${name || ip} → ${r.key.split(':').slice(1).join(':')}` : name || ip,
           sub: group === 'service' ? r.key : ip, where: [where, asn].filter(Boolean).join(' · '), ip, kind: m.kind };
}
function render() {
  if (!data) return;
  const group = data.group, q = $('#q').value.trim().toLowerCase();
  let rows = data.rows.map((r) => ({ ...r, d: describe(r, group) }));
  if (q) rows = rows.filter((r) => JSON.stringify([r.key, r.d, r.ports, r.meta]).toLowerCase().includes(q));
  rows.sort((a, b) => {
    const va = sortKey === 'label' ? a.d.label : sortKey === 'where' ? a.d.where : a[sortKey];
    const vb = sortKey === 'label' ? b.d.label : sortKey === 'where' ? b.d.where : b[sortKey];
    return (va > vb ? 1 : va < vb ? -1 : 0) * sortDir;
  });
  const maxB = Math.max(1, ...rows.map((r) => r.bytes));
  const totals = rows.reduce((t, r) => { t.b += r.bytes; t.p += r.pkts; t.s += r.dirs.scan || 0; t.e += r.errs; return t; }, { b: 0, p: 0, s: 0, e: 0 });
  const h = data.history;
  $('#summary').innerHTML = `<b>${rows.length.toLocaleString()}</b> ${esc($('#group').selectedOptions[0].text)} rows` +
    `${data.total_rows > data.rows.length ? ` (top ${data.rows.length} of ${data.total_rows})` : ''} · <b>${fmtB(totals.b)}</b> · <b>${totals.p.toLocaleString()}</b> packets` +
    ` · <b class="scan">${totals.s.toLocaleString()}</b> scan packets · <b class="err">${totals.e.toLocaleString()}</b> error packets` +
    ` · history kept since ${h.first ? new Date(h.first * 1000).toLocaleString() : '—'}`;
  document.querySelectorAll('th').forEach((th) => th.classList.toggle('sorted', th.dataset.k === sortKey));
  $('#t tbody').innerHTML = rows.slice(0, 1000).map((r) => {
    const ports = (r.ports || []).slice(0, 5).map(([p, n]) => `<span class="tag" title="${n} pkts">${p}${PORTS[p] ? ' ' + PORTS[p] : ''}</span>`).join('');
    return `<tr class="${r.d.ip ? 'link' : ''}" data-ip="${esc(r.d.ip || '')}">
      <td><div class="name">${esc(r.d.label)}</div><div class="ip">${esc(r.d.sub || '')}</div></td>
      <td>${esc(r.d.where)}</td>
      <td class="num">${fmtB(r.bytes)}<div class="vol" style="width:${(100 * r.bytes / maxB).toFixed(1)}%"></div></td>
      <td class="num">${r.pkts.toLocaleString()}</td>
      <td>${mini(r.dirs, DIR)}</td><td>${mini(r.enc, ENC)}</td>
      <td class="num">${r.errs ? `<span class="err">${r.errs}</span>` : ''}${r.warns ? ` <span class="warn">${r.warns}⚠</span>` : ''}</td>
      <td>${ports}</td><td class="num">${r.peer_count || ''}</td><td class="num">${ago(r.last)}</td></tr>`;
  }).join('') || '<tr><td colspan="10" class="empty">nothing in this window yet</td></tr>';
}
async function load() {
  const p = new URLSearchParams({ window: $('#window').value, group: $('#group').value, dir: $('#dir').value });
  if ($('#q').value) p.set('q', $('#q').value);
  history.replaceState(null, '', '?' + p);
  try { data = await (await fetch('/api/hits?' + p)).json(); render(); } catch (e) { $('#summary').textContent = 'failed to load: ' + e; }
}
function schedule() { clearInterval(timer); if ($('#auto').checked) timer = setInterval(load, 5000); }
for (const id of ['window', 'group', 'dir']) $('#' + id).addEventListener('change', load);
$('#q').addEventListener('input', render);
$('#auto').addEventListener('change', schedule);
document.querySelector('thead').addEventListener('click', (e) => {
  const k = e.target.closest('th')?.dataset.k; if (!k) return;
  sortDir = sortKey === k ? -sortDir : (k === 'label' || k === 'where' ? 1 : -1); sortKey = k; render();
});
$('#t tbody').addEventListener('click', (e) => {
  const ip = e.target.closest('tr')?.dataset.ip;
  if (ip) location.href = '/#ip=' + encodeURIComponent(ip);
});
load(); schedule();
