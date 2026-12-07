'use strict';
// controls.js: the view buttons, toggles and Settings controls of the top bar, the legend and the hint
function applyZoom() { d3.select(cv).call(zoom.transform, S.zt[sceneKey()]); }
function switchView(v) {
  S.view = v; save('view', v);
  S.proj.length = 0; S.flashes.length = 0;
  document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  $('#globe').closest('.srow').style.display = v === 'global' ? '' : 'none';
  if (v === 'machine' && typeof refreshMachine === 'function') setTimeout(refreshMachine, 0);   // draw at once; later draws follow the stats tick
  $('#machine').hidden = v !== 'machine'; document.body.classList.toggle('vmachine', v === 'machine');
  applyZoom(); updateHint(); syncLegend();
}
function toggleGlobe() {
  S.globe = !S.globe; save('globe', S.globe);
  S.proj.length = 0; S.flashes.length = 0;
  $('#globe').classList.toggle('on', S.globe);
  $('#globe').textContent = S.globe ? '🌐 Globe' : '▭ Flat';
  applyZoom(); updateHint();
}
function setMode(m) { S.mode = m; save('mode', m); $('#color').value = m; buildLegend(); }
function toggleInbound() { S.inboundOnly = !S.inboundOnly; save('inbound', S.inboundOnly); $('#inbound').classList.toggle('on', S.inboundOnly); S.proj.length = 0; }
function updateUnplaced() {
  let n = 0;
  for (const h of S.hosts.values()) if (isRemote(h) && h.unknown) n++;
  const b = $('#approx');
  b.textContent = `◌ ${n} unknown`;
  b.title = `${n} host(s) with no known location (unplaced, edge or anycast); not drawn, never pinged. Click to list (u).`;
  b.hidden = !n;
}
// Hosts whose place is unknown. They are not drawn and nothing probes them: this only lists what pewpew has seen.
function showUnknown() {
  const hs = [...S.hosts.values()].filter((h) => isRemote(h) && h.unknown).sort((a, b) => b.act - a.act || b.last - a.last);
  unselect();
  panelView(() => showUnknown());
  S.sel = { type: 'unknown' };
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = panelHtml({
    title: `${hs.length} unknown location${hs.length === 1 ? '' : 's'}`, tag: 'not drawn',
    sections: [
      { note: 'Unplaced hosts, plus edge/anycast hosts with no location of their own.' },
      { table: { head: ['host', 'network', 'why unknown'], rows: hs.slice(0, 300).map((h) => ({
        cls: 'go', attrs: ` data-node="${esc(h.ip)}"`,
        cells: [`<div class="host">${esc(label(h))}${label(h) !== h.ip ? `<div class="ip">${esc(h.ip)}</div>` : ''}</div>`,
          `${h.asn?.asn ? 'AS' + esc(h.asn.asn) + ' ' : ''}${esc(h.asn?.name || '')}`,
          esc((h.plHow || [])[0] || (h.geo?.country || h.geo?.cc ? 'country only (' + (h.geo.country || h.geo.cc) + ')' : 'no GeoIP answer'))] })) } },
      hs.length > 300 ? { note: `Showing the busiest 300 of ${hs.length}.` } : null,
      { note: 'Opening this list triggers no pings or traces.' }] }, esc);
}
setInterval(updateUnplaced, 2000);
function setFade(v) {
  S.fade = v; save('fade', v);
  $('#fade').classList.toggle('on', v);
  $('#fade').textContent = v ? '◐ Fade idle' : '● Keep bright';
}
function togglePause() { S.paused = !S.paused; $('#pause').classList.toggle('on', S.paused); $('#pause').textContent = S.paused ? '▶' : '❚❚'; }
document.querySelectorAll('.seg button[data-view]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
// Display settings live in a popover behind the gear; every control keeps its id and handler.
function setSettings(open) { $('#settings').hidden = !open; $('#gear').classList.toggle('on', open); $('#gear').setAttribute('aria-expanded', open); if (open) { syncSettings(); aboutShown(store('settingsTab', 'settings') === 'about'); mapKeyShown(); } }
// The home button: fly to where home is on the map and open home's own panel.
function goHome() {
  const selfDev = S.devices.get('self');
  if (S.home) flyTo(S.home);
  if (selfDev) select({ type: 'host', ip: selfDev.primary, ips: selfDev.ips, dev: 'self' });
}
$('#gear').addEventListener('click', (e) => { e.stopPropagation(); setSettings($('#settings').hidden); });
document.addEventListener('click', (e) => { if (!$('#settings').hidden && !e.target.closest('#settings')) setSettings(false); });
$('#globe').addEventListener('click', toggleGlobe);
$('#color').addEventListener('change', (e) => setMode(e.target.value));
// How often a path with live traffic is traced again: the server owns it; this page remembers the choice and re-sends it.
$('#retrace').addEventListener('change', (e) => { save('retrace', +e.target.value); api(`/api/autotrace?active_refresh_min=${+e.target.value}`).catch(() => {}); });
$('#refreshall').addEventListener('change', (e) => { save('refreshall', +e.target.value); api(`/api/autotrace?refresh_min=${+e.target.value}`).catch(() => {}); });
(async () => {
  const want = store('retrace', null), all = store('refreshall', null);
  const q = [want == null ? '' : `active_refresh_min=${+want}`, all == null ? '' : `refresh_min=${+all}`].filter(Boolean).join('&');
  try {
    const a = await api('/api/autotrace' + (q ? '?' + q : ''));
    if (a && a.active_refresh_min != null) $('#retrace').value = String(a.active_refresh_min);
    if (a && a.refresh_min != null) $('#refreshall').value = String(a.refresh_min);
  } catch { /* auto-trace is off */ }
})();
$('#inbound').addEventListener('click', toggleInbound);
$('#fade').addEventListener('click', () => setFade(!S.fade));
$('#infra').addEventListener('click', () => setInfra(!S.showInfra));
$('#backbone').addEventListener('click', () => setBackbone(!S.showBackbone));
$('#trunk-list').addEventListener('click', () => showTrunks());
$('#bundles').addEventListener('click', () => showBundles());
$('#approx').addEventListener('click', showUnknown);
$('#pause').addEventListener('click', togglePause);
$('#close').addEventListener('click', () => select(null));
$('#back').addEventListener('click', () => panelBack());
$('#traceq').addEventListener('click', () => showTraceQueue());
// The legend shows only where the colour coding is drawn (legendShown); the Trace tool calls this on entering and leaving.
function syncLegend() { $('#legend').hidden = !legendShown(S.view, typeof TR !== 'undefined' && TR.on); }
function buildLegend() {
  const el = $('#legend'); el.innerHTML = '';
  const hidden = new Set(S.hidden[S.mode] || []);
  for (const [k, [c, l]] of Object.entries(MODES[S.mode].classes)) {
    const s = document.createElement('span');
    s.innerHTML = `<i style="background:${c};box-shadow:0 0 6px ${c}"></i>${esc(l)}`;
    s.classList.toggle('off', hidden.has(k));
    s.onclick = () => {
      hidden.has(k) ? hidden.delete(k) : hidden.add(k);
      S.hidden[S.mode] = [...hidden]; save('hidden2', S.hidden);
      s.classList.toggle('off', hidden.has(k));
    };
    el.appendChild(s);
  }
}
function updateHint() {
  // The key help is gone (Settings > Shortcuts lists every key); only the data credits owed stay: DB-IP's link while its
  // database is in use, and the cable layer's.
  const credits = [];
  if (S.info?.dbip) credits.push('<a href="https://db-ip.com" target="_blank" rel="noopener noreferrer">IP Geolocation by DB-IP</a>');
  if (S.view === 'global' && S.showInfra && S.infra?.cables.length) credits.push(esc(S.infra.attribution));
  $('#hint').innerHTML = credits.length ? `<span class="credit">${credits.join(' · ')}</span>` : '';
}

