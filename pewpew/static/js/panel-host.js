'use strict';
// panel-host.js: host panel
function renderHost(d, sel) {
  const dev = sel.dev && S.devices.get(sel.dev);
  const rtr = d.node_only ? routerOf(d.ip) : null;   // a router seen in a traceroute: no traffic of its own
  const title = dev ? dev.label : d.node_only ? (rtr?.name || d.names[0] || d.ip) : label(d);
  sel.dests = rtr ? destsThrough(d.ip) : null;
  if (rtr) loadThrough(d.ip);
  const g = d.geo || {};
  const cl = g.cloud || {};
  const rt = S.routes.get(d.ip), lastHop = lastHopOf(rt);   // a saved route may have no hops at all (a trace nothing answered)
  const hh = S.hosts.get(d.ip);
  if (hh && d.hop_est != null) hh.hop_est = d.hop_est;   // the live estimate: the fog of its route uses it
  const geoTxt = [g.city, g.country || g.cc].filter(Boolean).join(', ');
  const loc = d.node_only && rtr ? [rtr.city, rtr.cc].filter(Boolean).join(', ') || 'on the path, city unknown'
    : hh?.pop ? `${hh.pop.city} (${hh.pop.code})`
    : g.anycast || hh?.anycast ? 'no single place'
    : hh?.locBy === 'edge' ? 'no fixed place'
    : hh?.locBy === 'traceroute' ? 'last traceroute hop'
    : hh?.unplaced ? (g.country || g.cc ? `${g.country || g.cc} (country only)` : '')
    : geoTxt;
  // the same text with its city as a link; country-only, anycast and edge places have none and stay plain
  const whereHtml = d.node_only && rtr ? (rtr.city ? placeLink(rtr.city, rtr.cc, rtr.ll) : '')
    : hh?.pop ? `${placeLink(hh.pop.city, '', hh.ll, hh.pop.city)} (${esc(hh.pop.code)})`
    : loc && loc === geoTxt && g.city ? placeLink(g.city, g.cc, [g.lon, g.lat], geoTxt) : '';
  // how it was placed: pewpath's sentences, the same ones the map tooltip shows
  const nodeLocBy = d.node_only ? (rtr?.how || []).join(' · ') : '';   // a router: how its traceroute hop was placed
  const toHost = hh?.locBy === 'traceroute' && rt ? `${lastHop && lastHop.ix ? ` · ${lastHop.ix}` : ''}${rt.tail ? ` · ${rt.tail} hop${rt.tail > 1 ? 's' : ''} short` : ''}` : '';
  const placedBy = hh && isRemote(hh) ? locTag(hh)[1] + toHost : '';
  const portLab = (r) => `${{ enc: '🔒', plain: '❗' }[r[2]] || '❓'} ${r[0]}${PORTS[r[0]] ? ' ' + PORTS[r[0]] : ''}`;   // lock: encrypted, !: in the clear, ?: unknown
  const hl = S.hosts.get(d.ip);
  const others = destsThrough(d.ip); others.delete(d.ip);
  if (others.size && !rtr) loadThrough(d.ip);
  const thru = S.through.get(d.ip)?.t, ex = d.probable?.exchange?.value;
  const thruBytes = thru ? [...others].reduce((a, x) => a + (thru[x]?.in || 0) + (thru[x]?.out || 0), 0) : 0;
  const [prov, provHow, provKey] = providerOf(d, rtr?.ix);
  const roles = nodeRoles({ local: isRemote(d) ? '' : d.kind, traffic: !d.node_only || !!rtr?.dest, router: !!rtr && !rtr.dest, paths: others.size,
    ix: (ex && !Array.isArray(ex) && ex.name) || rtr?.ix || '', pop: !!hh?.pop, anycast: !!(g.anycast || hh?.anycast), edge: hh?.locBy === 'edge' });
  const summary = nodeSummary({ ip: d.ip, remote: isRemote(d), where: loc, whereHtml, how: (nodeLocBy || placedBy || '').split(' · ').filter(Boolean),
    paths: others.size, bytes: thruBytes ? fmtB(thruBytes) : null,
    rtts: rttsThrough(d.ip), pingMs: hh?.pingMs, provider: prov, providerHow: provHow, providerKey: provKey }, esc);
  const exName = d.probable?.exchange?.value?.name || rtr?.ix;   // the exchange whose peering LAN holds this address
  if (exName) summary.push(['exchange', ixLink(exName)]);
  const trafficHtml = d.node_only ? '' : `
    <h3>Traffic · last 60s</h3><canvas class="spark" id="spark"></canvas>
    <dl class="kv" style="margin-top:6px"><dt>sent</dt><dd><span class="out">↑</span> ${fmtB(d.bytes_out)}</dd>
      <dt>received</dt><dd><span class="in">↓</span> ${fmtB(d.bytes_in)}</dd><dt>packets</dt><dd>${d.pkts.toLocaleString()}</dd></dl>
    <h3>Direction (packets)</h3>${stack(d.dirs, DIR_KEYS, (n) => n.toLocaleString())}
    <h3>Encryption (bytes)</h3>${stack(d.enc, ENC_KEYS)}
    ${d.errs.length ? `<h3>Errors</h3>${bars(d.errs, (n) => n.toLocaleString())}` : ''}
    <h3>Protocols</h3>${bars((d.protos || []).slice(0, 10), (n) => n.toLocaleString())}
    <h3>Ports</h3>${bars(d.ports, (n) => n.toLocaleString(), '', (r) => r[0], portLab)}
    <h3>Conversations <span class="empty">(click to jump)</span></h3>
    ${bars(d.peers, fmtB, 'peer', (r) => r[0], (r) => { const l = label(S.hosts.get(r[0])); return l === r[0] ? r[0] : `${l}  (${r[0]})`; })}
`;
  const packetsHtml = d.node_only ? '' : `<div class="pk-last"><h3>Recent packets</h3>${pktTable(d.recent, sel.ips || [d.ip])}</div>`;   // always the last thing in the panel
  // under the name: the place; bare coordinates only when there is no city to name
  const spot = d.node_only ? rtr?.ll || null : isRemote(d) && isPlaced(hl) && !hl.unplaced ? hl.ll : null;
  const town = spot && (d.node_only ? rtr : hl.geo)?.city ? (d.node_only ? rtr : hl.geo) : null;
  $('#panel-body').innerHTML = panelHtml({
    title, tag: roles,   // destination, hop, anycast...: badges by the name
    sub: town ? placeText(town.city, town.cc, regionOf(town.city, town.cc, spot)) : '', subHtml: town ? placeLink(town.city, town.cc, spot) : '',
    at: town ? null : spot,
    badges: badgesSection(d.badges, 'host:' + d.ip) + (d.node_only ? '' : protoBadges((d.protos || []).slice(0, 10), esc) + (d.apps?.length ? `<div class="bdgs">${appChips(d.apps, esc)}</div>` : '')),
    sections: [{ kv: summary }, ...(isRemote(d) ? [{ html: geoSourceHtml(d, kmBetween, esc, sectionOpen(sectMemory, 'geoip')) }] : []), { html: `
    ${sel.ips && sel.ips.length > 1 ? `<h3>Addresses</h3><div class="chips">${sel.ips.map((ip) => `<span class="chip ${ip === d.ip ? 'on' : ''}" data-switch="${esc(ip)}">${esc(ip)}</span>`).join('')}</div>` : ''}
    ${d.label || d.names.length || d.mac || !d.node_only ? '<h3>Identity</h3>' : ''}<dl class="kv">
      ${d.label ? `<dt>label</dt><dd>${esc(d.label)}</dd>` : ''}
      ${d.names.length ? `<dt>names</dt><dd>${d.names.map(esc).join('<br>')}</dd>` : ''}
      ${d.wan_ip ? `<dt>internet IP</dt><dd><span class="ip">${esc(d.wan_ip)}</span><div class="note">public address; shared by everything behind your NAT</div></dd>` : ''}
      ${d.mac ? `<dt>MAC</dt><dd>${esc(d.mac)}${d.vendor ? ' · ' + esc(d.vendor) : makerNote(d.mac, '') ? ' · ' + makerHtml(d.mac, '', esc) : ''}</dd>` : ''}
      ${macChange(d.macs) ? `<dt>MAC changed</dt><dd>${esc(macChange(d.macs))}</dd>` : ''}
      ${d.node_only ? '' : `<dt>first seen</dt><dd>${ago(d.first)}</dd><dt>last seen</dt><dd>${ago(d.last)}</dd>`}</dl>
    ${networkSection(d)}
    ${isRemote(d) ? traceSection(d.ip, d.hop_est ?? null) : ''}
    ${rt && !routeHops(rt).length ? '<div class="note">no traceroute replies yet</div>' : ''}
    ${trafficHtml}` }, ...(sel.dev === 'self' ? [{ html: healthSection() }, { html: routesOutHtml() }] : []), ...(rtr ? routerSections(d.ip, sel.dests) : []), { html: packetsHtml }] }, esc);
  $('#panel-body').classList.toggle('pinned', !d.node_only);
  if (sel.dev === 'self') loadIsp(d.wan_ip);
  if (!d.node_only) drawSpark($('#spark'), d.rate);
  if (sel.dev === 'self') drawHealthSpark();
}
function renderFlow(d) {
  const la = label(d.a), lb = label(d.b);
  $('#panel-body').innerHTML = `
    <h2>${esc(la)} ⇄ ${esc(lb)}</h2><div class="sub">${esc(d.a.ip)} ⇄ ${esc(d.b.ip)}</div>
    ${d.names && d.names.length ? `<h3>Hostnames</h3><dl class="kv">${d.names.map(([n, how]) =>
      `<dt>${how === 'sni' ? 'TLS/HTTP name' : 'DNS lookup'}</dt><dd>${esc(n)}</dd>`).join('')}</dl>` : ''}
    <h3>Endpoints <span class="empty">(click to jump)</span></h3>
    <div class="chips"><span class="chip" data-node="${esc(d.a.ip)}">${esc(la)}</span><span class="chip" data-node="${esc(d.b.ip)}">${esc(lb)}</span></div>
    <h3>Volume</h3><dl class="kv">
      <dt>${esc(la).slice(0, 14)} →</dt><dd>${fmtB(d.ab)}</dd><dt>← ${esc(lb).slice(0, 14)}</dt><dd>${fmtB(d.ba)}</dd>
      <dt>packets</dt><dd>${d.pkts.toLocaleString()}</dd><dt>active</dt><dd>${ago(d.first)} → ${ago(d.last)}</dd></dl>
    <h3>Encryption</h3>${stack(d.enc, ENC_KEYS)}
    ${d.errs.length ? `<h3>Errors</h3>${bars(d.errs, (n) => n.toLocaleString())}` : ''}
    <h3>Protocols</h3>${bars((d.protos || []).slice(0, 10), (n) => n.toLocaleString())}
    <h3>Recent packets</h3>${pktTable(d.recent, null)}`;
}
function drawSpark(c, rate) {
  if (!c) return;
  const w = c.clientWidth, h = c.clientHeight;
  c.width = w * DPR; c.height = h * DPR;
  const g = c.getContext('2d'); g.scale(DPR, DPR);
  const nowS = Math.floor(Date.now() / 1000), N = 60;
  const m = new Map(rate.map((r) => [r[0], r[1]]));
  const vals = Array.from({ length: N }, (_, i) => m.get(nowS - N + 1 + i) || 0);
  const max = Math.max(1, ...vals);
  g.beginPath(); g.moveTo(0, h);
  vals.forEach((v, i) => g.lineTo((i / (N - 1)) * w, h - 3 - (v / max) * (h - 8)));
  g.lineTo(w, h); g.closePath(); g.fillStyle = alpha(PAL.blue, 0.2); g.fill(); g.strokeStyle = PAL.blue; g.lineWidth = 1.2; g.stroke();
  g.fillStyle = '#7d8ba3'; g.font = '10px -apple-system, sans-serif'; g.fillText('peak ' + fmtBits(max * 8) + '/s', 6, 12);
}
