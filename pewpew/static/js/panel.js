'use strict';
// panel.js: detail panel core, helpers and shared sections
// ------------------------------------------------------------------ detail panel
let panelTimer = null, panelReq = 0;
// Which collapsible sections the user has opened or closed: remembered across the panel's live re-renders, across panels and reloads.
const sectMemory = store('sections', {});
$('#panel-body').addEventListener('toggle', (e) => {
  const d = e.target, name = d.dataset && d.dataset.sect;
  if (!name || sectionOpen(sectMemory, name, !d.open) === d.open) return;   // a re-render setting its remembered state is not a choice
  setSectionOpen(sectMemory, name, d.open); save('sections', sectMemory);
}, true);
const panelNav = createPanelNav();
function panelView(reopen) {
  panelNav.view(reopen, !$('#panel').hidden);
  $('#back').hidden = !panelNav.stack.length;
}
function panelBack() {
  if (panelNav.goBack()) $('#back').hidden = !panelNav.stack.length;
}
function unselect() { S.sel = null; S.hi = null; S.stretch = null; S.hotRoutes = new Set(); S.litRoutes = new Set(); clearInterval(panelTimer); }   // clear the selection, keep the panel up
function select(sel) {
  S.sel = sel; S.hi = null; S.stretch = null; S.hotRoutes = new Set(); S.litRoutes = new Set();
  $('#panel-body').classList.remove('pinned');
  clearInterval(panelTimer);
  if (!sel) { $('#panel').hidden = true; panelNav.reset(); return; }
  panelView(() => select(sel));
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = '<div class="empty">loading…</div>';
  if (sel.type === 'host') loadExtras(sel.ip);
  if (sel.type === 'routes') { renderRoutes(sel); panelTimer = setInterval(() => { if (!S.paused) renderRoutes(sel); }, 5000); return; }
  if (sel.type === 'route') { renderRoute(sel); panelTimer = setInterval(() => { if (!S.paused) renderRoute(sel); }, 5000); return; }
  if (sel.type === 'segment') { renderSegment(sel); panelTimer = setInterval(() => { if (!S.paused) renderSegment(sel); }, 5000); return; }
  if (sel.type === 'asn') { renderAsn(sel); panelTimer = setInterval(() => { if (!S.paused) renderAsn(sel); }, 5000); return; }
  if (sel.type === 'place') { renderPlace(sel); panelTimer = setInterval(() => { if (!S.paused) renderPlace(sel); }, 1000); return; }
  refreshPanel();
  panelTimer = setInterval(() => { if (!S.paused) refreshPanel(); }, 1000);
}
function loadExtras(ip) {
  const h = S.hosts.get(ip);
  loadThrough(ip);   // asks nothing when no saved path crosses it
  if ((!h || isRemote(h)) && S.caps.online && !S.ipinfo.has(ip)) {
    S.ipinfo.set(ip, { loading: true });
    api(`/api/ipinfo?ip=${encodeURIComponent(ip)}`).then((d) => S.ipinfo.set(ip, d)).catch(() => S.ipinfo.delete(ip));
  }
  if (!S.traces.has(ip)) api(`/api/trace?ip=${encodeURIComponent(ip)}${homeQuery(S.homeSet, S.home)}`).then((t) => { if (t.status !== 'none') S.traces.set(ip, t); });
  keepTrace(ip);
}
// A trace you looked at stays drawn, faintly, after you click away. The last KEEP_TRACES hosts are remembered (and
// their traces fetched again after a reload).
const KEEP_TRACES = 40;
function keepTrace(ip) {
  if (!isRemote(S.hosts.get(ip) || { kind: 'remote' })) return;
  S.keep = [ip, ...S.keep.filter((x) => x !== ip)].slice(0, KEEP_TRACES);
  save('keep', S.keep);
}
function loadKept() {
  for (const ip of S.keep) if (!S.traces.has(ip)) api(`/api/trace?ip=${encodeURIComponent(ip)}${homeQuery(S.homeSet, S.home)}`).then((t) => { if (t.status !== 'none') S.traces.set(ip, t); }).catch(() => {});
}
async function refreshPanel() {
  const sel = S.sel; if (!sel) return;
  const id = ++panelReq;
  const url = sel.type === 'host' ? `/api/host?ip=${encodeURIComponent(sel.ip)}` : `/api/flow?a=${encodeURIComponent(sel.a)}&b=${encodeURIComponent(sel.b)}`;
  let d;
  try { d = await (await fetch(url, { signal: AbortSignal.timeout(8000) })).json(); } catch {
    // keep a panel that already has data; replace a bare "loading…" with why (the 1 s refresh keeps retrying)
    const empty = $('#panel-body .empty');
    if (id === panelReq && S.sel === sel && empty && empty.textContent.startsWith('loading')) {
      empty.textContent = "loading… pewpew isn't answering yet (slow lookups or a flaky connection); retrying";
    }
    return;
  }
  const tr = sel.type === 'host' ? S.traces.get(sel.ip) : null;
  if (tr && tr.status === 'running') { try { S.traces.set(sel.ip, await api(`/api/trace?ip=${encodeURIComponent(sel.ip)}${homeQuery(S.homeSet, S.home)}`)); } catch { /* keep last */ } }
  if (id !== panelReq || S.sel !== sel) return;
  if (d.error) { $('#panel-body').innerHTML = `<div class="empty">${esc(d.error)} (it may have aged out)</div>`; return; }
  const scroll = $('#panel').scrollTop;
  if (sel.type === 'host') { sel.peers = new Set(d.peers.map((p) => p[0])); renderHost(d, sel); } else renderFlow(d);
  $('#panel').scrollTop = scroll;
}
function bars(rows, fmt, cls = '', key = (r) => r[0], lab = (r) => r[0]) {
  if (!rows.length) return '<div class="empty">none yet</div>';
  const max = Math.max(...rows.map((r) => r[1]));
  return '<div class="bars">' + rows.map((r) => `<div class="${cls}" ${cls === 'peer' ? 'data-node' : 'data-ip'}="${esc(key(r))}"><span class="lbl" title="${esc(lab(r))}">${esc(lab(r))}</span>` +
    `<span class="b" style="width:${(100 * r[1] / max).toFixed(1)}%"></span><span class="n">${fmt(r[1])}</span></div>`).join('') + '</div>';
}
function stack(obj, keys, fmt = fmtB) {
  const total = Object.values(obj || {}).reduce((a, b) => a + b, 0);
  if (!total) return '<div class="empty">none yet</div>';
  const parts = keys.filter(([k]) => obj[k]);
  return `<div class="stack">${parts.map(([k, c]) => `<i style="width:${(100 * obj[k] / total).toFixed(2)}%;background:${c}" title="${k}"></i>`).join('')}</div>` +
    `<div class="keys">${parts.map(([k, c, l]) => `<span><b style="background:${c}"></b>${l} ${Math.round(100 * obj[k] / total)}% · ${fmt(obj[k])}</span>`).join('')}</div>`;
}
function pktTable(rows, me) {
  if (!rows.length) return '<div class="empty">no packets yet</div>';
  return '<table class="pk">' + rows.slice(0, 60).map(([ts, s, d, proto, len, sp, dp, info, enc, err, errk, dir]) => {
    const out = me ? me.includes(s) : null;
    const arrow = dir === 'scan' ? '<span class="scan">⇲</span>' : me ? (out ? '<span class="out">↑</span>' : '<span class="in">↓</span>') : '';
    const peer = me ? (out ? d : s) : `${s} → ${d}`;
    const t = new Date(ts * 1000).toTimeString().slice(0, 8);
    const lock = enc === 'enc' ? '🔒' : enc === 'plain' ? '⚠︎' : '';
    return `<tr class="e${err || 0}"><td>${t}</td><td>${arrow}</td><td>${esc(proto)} ${lock}</td><td>${len}</td><td class="info">${esc(me ? label(S.hosts.get(peer)) || peer : peer)}${errk ? ' · <b>' + esc(errk) + '</b>' : ''}<br>${esc(info)}</td></tr>`;
  }).join('') + '</table>';
}

// pewpath.describe_ip facts (/api/host `probable`): one short line each, evidence on hover; every one is a hint
// [text, evidence] of the major provider or cloud an address belongs to, or the network that announces it.
function providerOf(d, ixName) {
  const p = d.probable || {}, cl = p.cloud?.value, asn = d.asn;
  const ex = p.exchange?.value && !Array.isArray(p.exchange.value) ? p.exchange.value : ixName ? { name: ixName } : null;
  if (ex) {   // an exchange address: the block is the exchange's, the router is a member's
    return ex.member_asn ? [`AS${ex.member_asn} ${ex.member_name || ''}`.trim(), `PeeringDB lists this address as that network's port on ${ex.name}`, 'port of']
      : 'city' in ex || 'cc' in ex ? ['not listed', `on ${ex.name}'s peering network; PeeringDB names no member for this address`, 'port of']
      : ['unknown', `on ${ex.name}'s peering network; member list not loaded`, 'port of'];
  }
  const edgeCloud = !!cl && (String(cl.region || '').toUpperCase() === 'GLOBAL' || String(cl.service || '').toUpperCase() === 'CLOUDFRONT');   // a CDN edge, not a region
  if (cl) return [edgeCloud ? `${cl.provider_name} · ${cl.service} edge` : [cl.provider_name, cl.service, cl.region].filter(Boolean).join(' · '), (p.cloud.how || []).join('; ')];
  if (p.provider?.value) return [p.provider.value, (p.provider.how || []).join('; ')];
  return asn?.asn ? [`AS${asn.asn} ${asn.name || ''}`.trim(), 'the network that announces it'] : ['', ''];
}
// One reply time per saved path that crosses this address.
function rttsThrough(ip) {
  const out = [];
  for (const v of S.routes.values()) {
    const hop = (v.hops || []).flat().find((h) => h && h.ip === ip && h.rtt != null);
    if (hop) out.push(hop.rtt);
  }
  return out;
}

// Chips under a host/hop title (pewpew/badges.py), evidence on hover and on click (inline, not a new panel)
function badgesSection(badges, key) {
  const { shown, more, all } = orderBadges(badges, S.badgeAll === key ? 99 : 8);
  if (!shown.length) return '';
  const openLabel = S.badgeOpen && S.badgeOpen.key === key ? S.badgeOpen.label : null;
  const chip = (b) => `<button type="button" class="bdg ${esc(b.tone)} c-${esc(b.confidence)}${b.label === openLabel ? ' on' : ''}" data-bdg="${esc(b.label)}" data-bdgkey="${esc(key)}"
    title="${esc(b.title || '')}" aria-expanded="${b.label === openLabel}" aria-label="${esc(`${b.label}, ${b.confidence} confidence. ${b.title || ''}`)}">${esc(b.label)}</button>`;
  const cur = all.find((b) => b.label === openLabel);
  const detail = cur ? `<div class="bdg-detail">${esc(cur.detail || cur.title || '').replace(/\n/g, '<br>')}${/^https:\/\//.test(cur.href || '') ? ` · <a href="${esc(cur.href)}" target="_blank" rel="noopener">source</a>` : ''}</div>` : '';
  return `<div class="bdgs" role="group" aria-label="Tags">${shown.map(chip).join('')}${more.length ? `<button type="button" class="bdg more" data-bdgmore="${esc(key)}">+${more.length}</button>` : ''}</div>${detail}`;
}
document.addEventListener('click', (e) => {
  const c = e.target.closest && e.target.closest('[data-bdg], [data-bdgmore]');
  if (!c) return;
  if (c.dataset.bdgmore) S.badgeAll = c.dataset.bdgmore;
  else S.badgeOpen = S.badgeOpen && S.badgeOpen.key === c.dataset.bdgkey && S.badgeOpen.label === c.dataset.bdg ? null : { key: c.dataset.bdgkey, label: c.dataset.bdg };
  if (S.sel && S.sel.type === 'host') refreshPanel(); else if (S.sel && S.sel.type === 'hop') showHop(S.sel.key);
});

function networkSection(d) {
  if (!isRemote(d)) return '';
  const info = S.ipinfo.get(d.ip);
  const asn = (info && info.asn) || d.asn;
  let html = '<div class="sect"><h3>Network</h3><dl class="kv">';
  if (asn) html += `<dt>ASN</dt><dd><span class="asn-link" data-asn="${esc(asn.asn)}">AS${esc(asn.asn)}</span> ${esc(asn.name || '')}${asn.prefix ? ` · ${esc(asn.prefix)}` : ''}</dd>`;
  if (info && info.rdns) html += `<dt>rDNS</dt><dd>${esc(info.rdns)}</dd>`;
  const r = info && info.rdap;
  if (r && r.found) {
    html += `<dt>owner</dt><dd>${esc([r.name, ...(r.orgs || [])].filter(Boolean).join(' · '))}</dd>`;
    if (r.cidr && r.cidr.length) html += `<dt>net</dt><dd>${esc(r.cidr.join(', '))}${r.country ? ' · ' + esc(r.country) : ''}</dd>`;
    if (r.abuse && r.abuse.length) html += `<dt>abuse</dt><dd>${esc(r.abuse.join(', '))}</dd>`;
    if (r.registration) html += `<dt>registered</dt><dd>${esc(r.registration)}</dd>`;
  }
  html += '</dl>';
  if (info && info.loading) html += '<div class="note">looking up…</div>';
  if (!S.caps.online) html += '<div class="note">online lookups are off (--offline)</div>';
  if (info && info.rdap_error) html += `<div class="note">RDAP: ${esc(info.rdap_error)}</div>`;
  if (S.asnOpen) html += asnSection(S.asnOpen);
  if (S.caps.shodan) html += shodanSection(d.ip, d.shodan);
  return html + '</div>';
}
function asnSection(asn) {
  const a = S.asn.get(asn);
  if (!a || a.loading) return '<div class="note">loading peering info…</div>';
  if (a.error) return `<div class="note">${esc(a.error)}</div>`;
  let html = `<h3>AS${esc(asn)} ${esc(a.name || '')}</h3>`;
  const p = a.peeringdb;
  if (p && p.found) {
    html += `<dl class="kv"><dt>type</dt><dd>${esc(p.type || '?')}${p.scope ? ' · ' + esc(p.scope) : ''}</dd>
      <dt>policy</dt><dd>${esc(p.policy || '?')}${p.ratio ? ' · ' + esc(p.ratio) : ''}</dd>
      <dt>traffic</dt><dd>${esc(p.traffic || '?')}</dd><dt>prefixes</dt><dd>v4 ${esc(p.prefixes4 ?? '?')} · v6 ${esc(p.prefixes6 ?? '?')}</dd>
      ${p.website ? `<dt>web</dt><dd>${esc(p.website)}</dd>` : ''}</dl>`;
    if (p.ixs.length) html += `<h3>Exchanges (${p.ixs.length})</h3>` + bars(p.ixs.map((x) => [x.name, x.speed]), (n) => (n >= 1000 ? n / 1000 + 'G' : n + 'M'));
    if (p.facilities.length) html += `<h3>Facilities (${p.facilities.length})</h3><div class="note">${p.facilities.map(esc).join(' · ')}</div>`;
  } else if (p) html += '<div class="note">not in PeeringDB</div>';
  const n = a.neighbours;
  if (n) {
    html += `<h3>BGP neighbours (${n.total}: ${n.left} upstream-side, ${n.right} downstream-side)</h3>`;
    html += bars(n.top.map((x) => [x.asn, x.power || 0, x]), (v) => 'power ' + v, 'asnrow', (r) => r[0],
      (r) => `${r[2].type === 'left' ? '↑' : r[2].type === 'right' ? '↓' : '·'} AS${r[0]} ${r[2].name || ''}`);
  }
  if (a.errors && a.errors.length) html += `<div class="note">${a.errors.map(esc).join('<br>')}</div>`;
  return html;
}
function shodanSection(ip, cached) {
  const s = S.shodan.get(ip) || cached;   // `cached`: what /api/host found in the local cache (an automatic lookup, say)
  if (!s) return `<div class="actions"><button data-act="shodan">Shodan ${S.caps.shodan_mode === 'api' ? '' : '(InternetDB)'}</button></div>`;
  if (s.loading) return '<div class="note">asking Shodan…</div>';
  if (s.error) return `<div class="note">${esc(s.error)}</div>`;
  if (!s.found) return '<div class="note">Shodan: nothing known about this IP</div>';
  const ago = s._fetched ? Math.max(0, Math.round((Date.now() / 1000 - s._fetched) / 3600)) : null;
  return `<h3>Shodan</h3><dl class="kv">
    ${s.summary ? `<dt>looks like</dt><dd>${esc(s.summary)}${s.service ? ' · ' + esc(s.service) : ''}</dd>` : ''}
    <dt>open ports</dt><dd>${(s.ports || []).map((p) => `<span class="tag">${p}${PORTS[p] ? ' ' + PORTS[p] : ''}</span>`).join('') || '—'}</dd>
    ${s.hostnames?.length ? `<dt>hostnames</dt><dd>${s.hostnames.slice(0, 6).map(esc).join('<br>')}</dd>` : ''}
    ${s.tags?.length ? `<dt>tags</dt><dd>${s.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</dd>` : ''}
    ${s.org ? `<dt>org</dt><dd>${esc(s.org)}${s.isp ? ' · ' + esc(s.isp) : ''}</dd>` : ''}
    ${s.os ? `<dt>os</dt><dd>${esc(s.os)}</dd>` : ''}
    ${s.vulns?.length ? `<dt>CVEs</dt><dd>${s.vulns.slice(0, 20).map((v) => `<span class="tag bad">${esc(v)}</span>`).join('')}</dd>` : ''}
    ${s.cpes?.length ? `<dt>CPE</dt><dd class="note">${s.cpes.slice(0, 8).map(esc).join('<br>')}</dd>` : ''}
    ${s.last_update ? `<dt>scanned</dt><dd>${esc(s.last_update)}</dd>` : ''}
    ${ago !== null ? `<dt>fetched</dt><dd>${ago < 1 ? 'just now' : ago + ' h ago'}${s.origin === 'auto' ? ' · automatic' : ''}</dd>` : ''}</dl>`;
}
// "Exchanges on this path": crossed (hop on the peering LAN) first, then the likely ones.
function exchangesOnPath(t) {
  const seen = new Map();
  for (const h of t.hops) for (const x of hopIxs(h)) if (!seen.has(x.name) || x.via === 'lan') seen.set(x.name, x);
  if (!seen.size) return '';
  const chip = (x) => `<span class="tag ix${x.via === 'lan' ? '' : ' guess'}"${x.i !== undefined ? ` data-ix="${x.i}"` : ''}>${esc(x.name)}${x.via === 'lan' ? '' : ' (likely)'}</span>`;
  return `<h3>Exchanges on this path</h3><div>${[...seen.values()].sort((a, b) => (a.via === 'lan' ? 0 : 1) - (b.via === 'lan' ? 0 : 1)).map(chip).join(' ')}</div>
    <div class="note">Crossed = a hop's address is on the exchange's peering network. Likely = the two networks meeting there are both members; they may peer elsewhere.</div>`;
}
function traceSection(ip, est = null) {   // est: the hop count estimated from the TTL of the host's packets (hop_est), if any
  if (!S.caps.trace) return '';
  const t = S.traces.get(ip);
  let html = '<div class="sect"><h3>Path</h3><div class="actions">';
  html += t && t.status === 'running' ? '<button disabled>tracing…</button>' : `<button data-act="trace">${t ? 'Re-trace' : 'Trace route'}</button>`;
  if (t && t.started) html += `<span class="note">${t.cached ? 'saved' : 'ran'} ${ago(t.started)}${t.history && t.history.length > 1 ? ` · ${t.history.length} runs stored` : ''}</span>`;
  html += '</div>';
  const suspect = t && t.hops ? traceSuspect(traceLastTtl(t.hops), est) : '';
  if (est != null) html += `<div class="note" title="from the TTL of the packets it sent us, assuming it started at 64, 128 or 255; the way back can differ from the way out">${esc(hopsAbout(est))} away (an estimate from the TTL of its packets)</div>`;
  if (suspect) html += `<div class="note guess">${esc(suspect)}; only a note: routers that never answer make a trace look shorter</div>`;
  if (t && t.hops && t.hops.length) html += hopTableHtml(t);
  else if (t && t.status === 'error') html += `<div class="note">${esc(t.error)}</div>`;
  return html + '</div>';
}
// The hop-by-hop table of a trace {hops}: every hop in ttl order with its network, place, source and reply time (also the route pane's).
function hopTableHtml(t) {
  let html = '';
  {
    html += '<table class="hops">' + t.hops.map((h) => {
      const g = h.geo || {};
      const where = hopWhere(h);
      const as = h.asn ? `<span class="asn-link" data-asn="${h.asn}" style="color:${hashHue(h.asn)}">AS${h.asn}</span> ${esc((h.as_name || '').slice(0, 28))}` : h.private ? '<span class="note">private</span>' : h.owner ? `<span class="note">${esc(h.owner)} (unannounced)</span>` : '';
      const rel = h.rel ? `<br><span class="tag rel-${esc(h.rel.replace(' ', '-'))}" title="BGP relationship from the previous network (RIPEstat)">→ ${esc(h.rel)}</span>` : '';
      const ix = hopIxs(h).map((x) => {
        const at = x.i !== undefined ? ` data-ix="${x.i}"` : '';
        return x.via === 'lan'
          ? `<br><span class="tag ix"${at} title="hop is on an IXP peering LAN (PeeringDB)">IX: ${esc(x.name)}${h.ix.city ? ' · ' + esc(h.ix.city) : ''}</span>`
          : `<br><span class="tag ix guess"${at} title="both networks are members of this exchange, ${x.km} km from this hop; the path may not use it">likely via ${esc(x.name)}</span>`;
      }).join('');
      const goAttrs = h.ip ? ` data-node="${esc(h.ip)}"${g.lat != null ? ` data-ll="${g.lon},${g.lat}"` : ''} title="open this address as a node, and centre the map on it"` : '';
      return `<tr class="${h.as_change ? 'asb' : ''}${h.ip ? ' go' : ''}"${goAttrs}><td class="ttl">${h.ttl}</td><td>${h.ip ? `<span class="ip">${esc(h.ip)}</span>${hopMethodTag(h) ? ` <span class="tag" title="${esc(hopMethodTip(h))}">${esc(hopMethodTag(h))}</span>` : ''}${h.name ? `<br><span class="note">${esc(h.name)}</span>` : ''}` : '<span class="note">* no reply</span>'}</td>` +
        `<td>${as}${where ? `<br><span class="note" title="${esc((h.place?.how || []).join('; '))}">${esc(where)}</span>${hopSourceBadge(h) ? ` <span class="tag ${hopSourceBadge(h).cls}" title="${esc(hopSourceBadge(h).title)}">${hopSourceBadge(h).text}</span>` : ''}` : ''}${rel}${ix}</td><td class="rtt">${h.rtt != null ? h.rtt.toFixed(1) + ' ms' : ''}</td></tr>`;
    }).join('') + '</table>' + exchangesOnPath(t) +
      '<div class="note">Click a hop to open it as a node and centre the map on it. Router locations marked <i>GeoIP guess</i> are often the owner’s registered address or out of date; those are drawn hollow and dim.</div>';
  }
  return html;
}
