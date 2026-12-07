'use strict';
// boot.js: boot
// ------------------------------------------------------------------ boot
async function loadSnapshot() {
  const snap = await (await fetch('/api/snapshot')).json();
  S.info = snap; S.caps = snap.caps || {};
  S.includeOwn = !!snap.include_own; syncSettings();
  for (const m of snap.hosts) upsertHost(m);
  for (const [a, b, n] of snap.flows) { const l = linkFor(a, b); l.isNew = false; if (n) l.name = n; }
  rebuildDevices();
  const mode = $('#mode');
  const src = snap.source === 'tshark' ? 'live · ' + snap.iface : snap.source;
  mode.textContent = src + (snap.geo ? '' : ' · no geo db');
  mode.title = `excluding udp ${(snap.excluding || []).join(', ')}` + (snap.watch?.length ? `\nwatching ${snap.watch.map((w) => w.net + (w.label ? '=' + w.label : '')).join(', ')}` : '');
  mode.className = 'pill ' + (snap.geo ? 'live' : 'warn');
  const want = new URLSearchParams(location.hash.slice(1)).get('ip');
  if (want && S.hosts.has(want)) { if (isRemote(S.hosts.get(want))) switchView('global'); selectIp(want); }
}
function connect() {
  const es = new EventSource('/events');
  es.onopen = () => loadSnapshot().catch(console.error);
  es.onmessage = (e) => { try { onBatch(JSON.parse(e.data)); } catch (err) { console.error(err); } };
  es.onerror = () => { const m = $('#mode'); m.textContent = 'reconnecting…'; m.className = 'pill warn'; };
}
addEventListener('resize', resize);
$('#color').value = S.mode;
$('#globe').classList.toggle('on', S.globe); $('#globe').textContent = S.globe ? '🌐 Globe' : '▭ Flat';
$('#inbound').classList.toggle('on', S.inboundOnly);
setFade(S.fade); setInfra(S.showInfra); setBackbone(S.showBackbone); setTrunks(S.showTrunks); loadInfra();
buildLegend(); pageReady = true; resize(); switchView(S.view); connect();
loadRoutes(); setInterval(loadRoutes, 20000); loadKept();
// Active ping (opt-in on the server, --ping-hosts): ask about one busy host with a precise plain-GeoIP place at a time.
// The server probes each host at most once a day and spaces probes out; this only walks the list.
const pinged = new Set();
setInterval(async () => {
  if (!S.caps.ping || !S.homeSet || document.hidden) return;
  const h = [...S.hosts.values()].filter((x) => isRemote(x) && !pinged.has(x.ip) && x.geo && x.geo.lat != null && +x.geo.radius < 500 && !x.unplaced &&   // an unknown place is never pinged
    !x.geo.loc_src && !x.pop && !x.edge && !x.anycast && !x.unknown).sort((a, b) => b.act - a.act)[0];
  if (!h) return;
  try {
    const r = await api(`/api/ping?ip=${encodeURIComponent(h.ip)}`);
    if (r.pending) return;                       // try again next tick
    pinged.add(h.ip);
    if (r.rtt != null) { h.pingMs = r.rtt; placeGlobal(h); }
  } catch { pinged.add(h.ip); }
}, 4000);
pollTraceQueue(); setInterval(pollTraceQueue, 5000);
loadCities(); loadPops(); setTimeout(loadPops, 15000); setInterval(loadPops, 600000);
locateHome(false);
loadTopology(); setInterval(loadTopology, 30000);
requestAnimationFrame(frame);
