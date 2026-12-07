'use strict';
// settings.js: the settings page (behind the gear), built from the table in shortcuts.js. It only builds the page and keeps its
// state in step (syncSettings): what a setting does lives where it always did (interaction.js, infra.js, routes.js ...), and
// every control keeps the id those files look for. Loaded before interaction.js so the ids exist when it wires them.
const SET_ELID = { mode: 'color', trunkList: 'trunk-list', unknown: 'approx' };   // the ids the older code uses
const setEl = (id) => document.getElementById(SET_ELID[id] || id);
// What each toggle or select currently is (read from the page's state, so a key press and a click both show up).
const SET_STATE = {
  view: () => S.view, globe: () => S.globe, infra: () => S.showInfra, backbone: () => S.showBackbone, trunks: () => S.showTrunks, follow: () => S.follow,
  spin: () => S.spin, fade: () => S.fade, inbound: () => S.inboundOnly, paused: () => S.paused, mode: () => S.mode,
};
// Which controls do their own click (the older handlers); the rest are wired by js/keys.js through data-run.
const SET_LEGACY = new Set(['globe', 'mode', 'inbound', 'infra', 'backbone', 'trunks', 'trunkList', 'bundles', 'fade', 'retrace', 'refreshall', 'view', 'unknown', 'traceq']);
function settingRow(s) {
  const row = document.createElement('div');
  row.className = 'srow'; row.dataset.setting = s.id;
  let ctl;
  if (s.kind === 'choice') {
    ctl = document.createElement('div'); ctl.className = 'seg'; ctl.setAttribute('role', 'tablist');
    for (const [v, t] of s.options) { const b = document.createElement('button'); b.dataset.view = v; b.textContent = t; ctl.append(b); }
  } else if (s.kind === 'select') {
    ctl = document.createElement('label'); ctl.className = 'sel'; ctl.append(s.label);
    const sel = document.createElement('select'); sel.id = SET_ELID[s.id] || s.id;
    const opts = s.id === 'mode' ? Object.keys(MODES).map((k) => [k, MODES[k].label]) : s.options;
    for (const [v, t] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.append(o); }
    ctl.append(sel);
  } else if (s.kind === 'link') {
    ctl = document.createElement('a'); ctl.className = 'btn'; ctl.href = s.href; ctl.textContent = s.label + ' \u2197';
  } else {
    ctl = document.createElement('button'); ctl.className = s.kind === 'toggle' ? 'tog' : ''; ctl.textContent = s.label;
    if (SET_LEGACY.has(s.id)) ctl.id = SET_ELID[s.id] || s.id; else ctl.dataset.run = s.id;
    if (s.kind === 'toggle') ctl.setAttribute('aria-pressed', 'false');
  }
  const keys = settingKeys(s.id), head = document.createElement('div');
  head.className = 'shead'; head.append(ctl);
  if (keys) { const k = document.createElement('kbd'); k.textContent = keys; head.append(k); }
  const note = document.createElement('div'); note.className = 'sdesc'; note.textContent = s.desc;
  const state = document.createElement('div'); state.className = 'sstate';
  row.append(head, note, state);
  return row;
}
function buildSettings() {
  const root = $('#settings');
  const top = document.createElement('div'); top.className = 'stop';
  const title = document.createElement('b'); title.textContent = 'Settings';
  const reset = document.createElement('button'); reset.id = 'settings-reset'; reset.textContent = 'Reset to defaults'; reset.title = 'Put every setting below back to its default';
  const tabs = document.createElement('div'); tabs.className = 'stabs'; tabs.setAttribute('role', 'tablist');
  const pages = new Map();
  for (const [id, t] of [['settings', 'Settings'], ['keys', 'Shortcuts'], ['mapkey', 'Map key'], ['about', 'About']]) {
    const b = document.createElement('button'); b.dataset.tab = id; b.textContent = t; b.setAttribute('role', 'tab'); tabs.append(b);
    const pg = document.createElement('div'); pg.className = 'spage'; pg.id = 'spage-' + id; pg.hidden = true; pages.set(id, pg);
  }
  top.append(title, reset);
  const main = pages.get('settings');
  for (const sec of SETTING_SECTIONS) {
    const list = SETTINGS.filter((s) => s.sec === sec && sec !== 'Panels');
    if (!list.length) continue;
    const h = document.createElement('h4'); h.textContent = sec; main.append(h);
    for (const s of list) main.append(settingRow(s));
  }
  const kt = document.createElement('table'); kt.className = 'skeys';
  for (const sc of SHORTCUTS) {
    const tr = document.createElement('tr'), k = document.createElement('td'), d = document.createElement('td');
    const kb = document.createElement('kbd'); kb.textContent = keysText(sc); k.append(kb);
    const s = settingById(sc.target);
    d.textContent = sc.op === 'set' ? `${s.label}: ${(s.options.find(([v]) => v === sc.value) || [])[1] || sc.value}` : `${s.label}${sc.op === 'cycle' ? ' (next)' : ''}`;
    tr.append(k, d); kt.append(tr);
  }
  pages.get('keys').append(kt);
  root.replaceChildren(top, tabs, ...pages.values());
  showSettingsTab(store('settingsTab', 'settings'));
}
function showSettingsTab(id) {
  document.querySelectorAll('#settings .stabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === id));
  document.querySelectorAll('#settings .spage').forEach((p) => { p.hidden = p.id !== 'spage-' + id; });
  save('settingsTab', id);
  if (typeof aboutShown === 'function') aboutShown(id === 'about' && !$('#settings').hidden);
  if (typeof mapKeyShown === 'function') mapKeyShown();
}
// Update what the page shows without rebuilding it (a rebuild would drop focus and scroll position).
function syncSettings() {
  for (const s of SETTINGS) {
    const get = SET_STATE[s.id], row = document.querySelector(`.srow[data-setting="${s.id}"]`);
    if (!row || !get) continue;
    const v = get(), el = row.querySelector('select, button.tog');
    if (s.kind === 'toggle' && el) { el.classList.toggle('on', !!v); el.setAttribute('aria-pressed', String(!!v)); }
    else if (s.kind === 'select' && el && el.value !== String(v)) el.value = String(v);
    else if (s.kind === 'choice') row.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  }
  const hid = Object.values(S.hidden || {}).reduce((n, a) => n + (a || []).length, 0);
  const hrow = document.querySelector('.srow[data-setting="hidden"] .sstate');
  if (hrow) hrow.textContent = hid ? `${hid} hidden` : 'none hidden';
}
buildSettings();
