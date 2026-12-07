'use strict';
// panel.js: detail panel core (selection, back history, loading a pane, kept traces); shared sections are panel-sections.js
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
