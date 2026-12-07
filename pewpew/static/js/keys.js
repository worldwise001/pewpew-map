'use strict';
// keys.js: the keyboard handler and the settings page's buttons. Both read the table in shortcuts.js, so a key, its entry on the
// settings page, the help line and the docs cannot drift apart. What each target does is still done by the function that always did it.
function setFollow(v) { S.follow = v; save('follow', v); S.proj.length = 0; }
function setSpin(v) { S.spin = v; save('spin', v); }
function showHiddenClasses() { S.hidden = {}; save('hidden2', S.hidden); buildLegend(); }
// pewpew's own lookups in the map and statistics: the server owns the choice (js/events.js hears it change, for every open page).
SET_STATE.own = () => !!S.includeOwn;
function setOwn(v) {
  S.includeOwn = v;
  fetch('/api/own', { method: 'POST', headers: { 'X-Pewpew': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ include: v }) }).catch(() => {});
}
SET_STATE.fogStyle = () => S.fogStyle;
function setFogStyle(v) { S.fogStyle = v; save('fogstyle', v); }
$('#fogStyle').addEventListener('change', (e) => setFogStyle(e.target.value));
// target id -> what to do. Toggles take no argument: they flip the state the page already has.
const SET_RUN = {
  globe: () => toggleGlobe(), inbound: () => toggleInbound(), fade: () => setFade(!S.fade), infra: () => setInfra(!S.showInfra),
  backbone: () => setBackbone(!S.showBackbone), trunks: () => setTrunks(!S.showTrunks), follow: () => setFollow(!S.follow), spin: () => setSpin(!S.spin),
  own: () => setOwn(!S.includeOwn), goHome: () => goHome(), paused: () => togglePause(), unknown: () => showUnknown(), locate: () => locateHome(true), hidden: () => showHiddenClasses(),
  trunkList: () => showTrunks(), bundles: () => showBundles(), traceq: () => showTraceQueue(),
  settings: () => setSettings($('#settings').hidden), search: () => searchBox.input.focus(),
  close: () => { if (!$('#settings').hidden) setSettings(false); else select(null); },
  back: () => panelBack(),
  resetZoom: () => { S.gz = 1; d3.select(cv).transition().duration(400).call(zoom.transform, d3.zoomIdentity); },
};
// A shortcut: the view it needs, then its operation.
function runShortcut(sc) {
  if (sc.needs && S.view !== sc.needs) switchView(sc.needs);
  if (sc.op === 'set' && sc.target === 'view') switchView(sc.value);
  else if (sc.op === 'cycle' && sc.target === 'mode') setMode(nextValue(Object.keys(MODES), S.mode));
  else SET_RUN[sc.target]();
  syncSettings();
}
document.addEventListener('keydown', (e) => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
  const sc = shortcutFor(e.key);
  if (!sc) return;
  if (sc.target === 'back' && $('#panel').hidden) return;   // Backspace outside the panel is the browser's
  if (sc.target === 'back' || sc.target === 'paused' || sc.target === 'search' || sc.target === 'trace') e.preventDefault();   // the key must not land in the box that takes focus
  runShortcut(sc);
});
// The settings page: buttons without an older handler, the tabs, and the reset. Every click may change a state: show it.
$('#settings').addEventListener('click', (e) => {
  const run = e.target.closest('[data-run]'), tab = e.target.closest('[data-tab]');
  if (tab) { showSettingsTab(tab.dataset.tab); return; }
  if (run) SET_RUN[run.dataset.run]();
  if (run && run.dataset.run === 'goHome') setSettings(false);
  if (e.target.closest('#trunk-list, #bundles, #approx, #traceq')) setSettings(false);   // these open a panel: the page gets out of its way
  if (e.target.closest('#settings-reset')) resetSettings();
  syncSettings();
});
$('#settings').addEventListener('change', syncSettings);
// Put every setting back to its default through the same functions a click uses (so the page and the map follow).
function resetSettings() {
  const d = settingDefaults();
  if (S.view !== d.view) switchView(d.view);
  if (S.globe !== d.globe) toggleGlobe();
  setMode(d.mode);
  if (S.inboundOnly !== d.inbound) toggleInbound();
  setInfra(d.infra); setBackbone(d.backbone); setTrunks(d.trunks); setFollow(d.follow); setSpin(d.spin); setFade(d.fade); setFogStyle(d.fogStyle);
  if (S.paused !== d.paused) togglePause();
  if (!!S.includeOwn !== d.own) setOwn(d.own);
  showHiddenClasses();
  if (typeof resetMachine === 'function') resetMachine();
  syncSettings();
}
syncSettings();
