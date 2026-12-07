'use strict';
// panel-asn.js: the network (ASN) pane, in the same side pane as hosts and hops (Back and Esc work; it is one step in the pane history).
// A click on any ASN link opens it; so does an unannounced address block (no ASN, only an owner name), keyed by that name. The contents
// come from what the page already holds (asnGather in lib.js: hosts, saved routes, hops) plus /api/asn (PeeringDB and RIPE) for a number.
function openAsn(raw) {
  const t = asnTarget(raw);
  if (!t) return;
  if (t.kind === 'asn' && !S.asn.has(t.asn)) {
    S.asn.set(t.asn, { loading: true });
    api(`/api/asn?asn=${t.asn}`).then((a) => { S.asn.set(t.asn, a); if (S.sel && S.sel.type === 'asn' && S.sel.t.key === t.key) renderAsn(S.sel); }).catch(() => S.asn.set(t.asn, { error: 'no answer' }));
  }
  select({ type: 'asn', t });
}
function renderAsn(sel) {
  if (S.sel !== sel) return;
  const t = sel.t, g = asnGather(t, S.hosts, S.routes), scroll = $('#panel').scrollTop, now = Date.now() / 1000;
  const title = t.kind === 'asn' ? `<span style="color:${hashHue(t.asn)}">AS${esc(t.asn)}</span> ${esc(g.name.replace(/^\S+ - /, ''))}` : esc(t.name);
  const rtt = (r) => (r ? (r.min === r.max ? `${r.min.toFixed(1)} ms` : `${r.min.toFixed(1)} to ${r.max.toFixed(1)} ms`) : '');
  const facts = [[`${g.hosts.length} host${g.hosts.length === 1 ? '' : 's'}`], [`${g.hops.length} router${g.hops.length === 1 ? '' : 's'} on paths`], [`${g.routes.length} route${g.routes.length === 1 ? '' : 's'} cross it`],
    g.countries.length ? [g.countries.join(', ')] : null].filter(Boolean).map((x) => `<span class="tag">${esc(x[0])}</span>`).join('');
  const sub = t.kind === 'owner' || !g.name.includes(' - ') ? '' : g.name.split(' - ')[0];
  const sum = sumRates(g.hosts.map((h) => h.ip), S.hosts), tr = g.hosts.length ? `${esc(rateText(sum.pps, sum.bps))} now · ↑ ${g.sent.toLocaleString()} sent, ↓ ${g.received.toLocaleString()} received packets of its hosts since this page opened` : '';
  const hostRows = g.hosts.slice(0, 50).map((h) => `<tr class="go" data-node="${esc(h.ip)}"><td>${esc(label(h))}${label(h) !== h.ip ? `<div class="ip">${esc(h.ip)}</div>` : ''}</td><td class="num">↑ ${(h.outb || 0).toLocaleString()} ↓ ${(h.inb || 0).toLocaleString()} pkts</td></tr>`).join('');
  const routeRowsHtml = g.routes.slice(0, 50).map((r) => { const h = S.hosts.get(r.dest);
    return `<tr class="go" data-node="${esc(r.dest)}" title="open ${esc(r.dest)} and its trace"><td>${esc(h ? label(h) : r.dest)}${h && label(h) !== r.dest ? `<div class="ip">${esc(r.dest)}</div>` : ''}</td><td class="num">${r.n} hop${r.n === 1 ? '' : 's'}</td><td class="num">${r.at ? esc(agoShort(now - r.at)) : ''}</td></tr>`; }).join('');
  const hopRows = g.hops.slice(0, 50).map((e) => `<tr class="go" data-node="${esc(e.ip)}" title="${esc(e.how)}"><td>${esc(e.name || e.ip)}${e.name ? `<div class="ip">${esc(e.ip)}</div>` : ''}</td>
    <td>${esc([e.city, e.cc].filter(Boolean).join(', ') || 'not placed')}${e.src ? `<div class="ip">${esc(e.src)}</div>` : ''}</td><td class="num">${esc(rtt(e.rtt))}</td><td class="num">${e.routes}</td></tr>`).join('');
  const more = (n, shown) => (n > shown ? `<div class="note">showing the first ${shown} of ${n}</div>` : '');
  $('#panel-body').innerHTML = `<h2>${title}<span class="tag">${t.kind === 'owner' ? 'unannounced block' : 'network'}</span></h2>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}${t.kind === 'owner' ? '<div class="note">Unannounced address block: it has an owner name but no ASN, so the name is the only key.</div>' : ''}
    <div class="chips">${facts}</div>${tr ? `<div class="note">${tr}</div>` : ''}
    ${g.hosts.length ? `<h3>Hosts (${g.hosts.length})</h3><table class="hops">${hostRows}</table>${more(g.hosts.length, 50)}` : ''}
    ${g.routes.length ? `<h3>Transit routes (${g.routes.length})</h3><div class="note">newest first; click one to open its destination and trace</div><table class="hops">${routeRowsHtml}</table>${more(g.routes.length, 50)}` : '<div class="note">no saved route crosses it yet</div>'}
    ${g.hops.length ? `<h3>Routers (${g.hops.length})</h3><table class="hops"><tr><th>router</th><th>location</th><th>RTT</th><th>routes</th></tr>${hopRows}</table>${more(g.hops.length, 50)}
      <div class="note">places come from each router's own evidence (name, exchange or GeoIP); hover a row for how</div>` : ''}
    ${g.cities.length ? `<h3>Cities (${g.cities.length})</h3><div class="chips">${g.cities.slice(0, 30).map((c) => `<span class="chip" title="${c.n} router${c.n === 1 ? '' : 's'}">${esc(c.city)}${c.cc ? ', ' + esc(c.cc) : ''} · ${c.n}</span>`).join('')}</div>` : ''}
    ${t.kind === 'asn' ? asnSection(t.asn) : '<div class="note">There is no ASN to look up for this block.</div>'}`;
  $('#panel').scrollTop = scroll;
}
// A link outside the panel (the route and trunk lists in the settings page) opens the pane too, and gets the settings page out of the way.
document.addEventListener('click', (e) => {
  const a = e.target.closest ? e.target.closest('.asn-link[data-asn]') : null;
  if (!a || a.closest('#panel-body')) return;
  e.preventDefault(); e.stopPropagation();
  if (typeof setSettings === 'function') setSettings(false);
  openAsn(a.dataset.asn);
});
