'use strict';
// about.js: the About tab of the settings page: versions, what the data comes from, licences and notices, links, and a button that
// copies a safe plain-text summary for a bug report. The facts come from /api/about (pewpew/about.py) and /api/info; the text of the
// summary is built by diagnostics.js from named fields only. Everything is drawn with textContent; nothing here prints an address,
// a token, a path or the home place.
const about = { data: null, sources: null, sig: '', timer: null };
const SUPPORT_URL = 'https://ko-fi.com/K3K41KESS8';   // a plain link: Ko-fi's own widget script is not loaded (nothing third-party runs on this page)
const ABOUT_REPO = 'https://github.com/worldwise001/pewpew-map', PEWPATH_REPO = 'https://github.com/worldwise001/pewpath';
// Licences and notices, from pewpew/static/vendor/README.md and docs/geoip.md. The texts are the files themselves (served from /vendor/LICENSES).
const ABOUT_NOTICES = [
  ['pewpew-map', 'MIT licence', ABOUT_REPO + '/blob/main/LICENSE'],
  ['d3 7.9.0, topojson-client 3.1.0', 'ISC licence', '/vendor/LICENSES/d3.txt'],
  ['world-atlas (map shapes)', 'packaging ISC; data public domain', '/vendor/LICENSES/world-atlas.txt'],
  ['Natural Earth (lakes, countries)', 'public domain. Made with Natural Earth.', '/vendor/LICENSES/natural-earth.md'],
  ['MaxMind GeoLite2', 'credit MaxMind if you publish a screenshot or page that uses the data', ABOUT_REPO + '/blob/main/docs/geoip.md#licences-and-the-repository'],
  ['DB-IP City Lite', 'CC BY 4.0: credit DB-IP', 'https://creativecommons.org/licenses/by/4.0/'],
  ['IPinfo Lite', 'CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/'],
];
const aEl = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const aLink = (text, href) => { const a = aEl('a', null, text); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a; };
function aSection(title) { const s = aEl('div', 'asec'); s.append(aEl('h4', null, title)); return s; }
function aRows(rows) {
  const t = aEl('table', 'skeys');
  for (const r of rows) { const tr = aEl('tr'); for (const c of r) tr.append(aEl('td', null, c)); t.append(tr); }
  return t;
}
function buildAbout() {
  const pg = $('#spage-about');
  const head = aEl('div', 'ahead');
  head.append(aEl('div', 'abig'), aEl('div', 'asmall'), aEl('div', 'asmall adim', 'Experimental, written almost entirely by an AI (Claude) under human direction.'));
  head.children[0].id = 'a-version'; head.children[1].id = 'a-pewpath';
  const run = aSection('This run'); run.id = 'a-run';
  const data = aSection('Data sources'); data.id = 'a-data';
  const lic = aSection('Licences and notices');
  const ul = aEl('div', 'anotices');
  for (const [name, what, href] of ABOUT_NOTICES) { const d = aEl('div'); d.append(aEl('b', null, name), ' – ', aLink(what, href)); ul.append(d); }
  lic.append(ul);
  const links = aSection('Links');
  const ld = aEl('div', 'anotices');
  for (const [t, h] of [['pewpew-map on GitHub', ABOUT_REPO], ['pewpath on GitHub', PEWPATH_REPO], ['Documentation', ABOUT_REPO + '/tree/main/docs'], ['Have a suggestion or idea?', ABOUT_REPO + '/issues/new']]) { const d = aEl('div'); d.append(aLink(t, h)); ld.append(d); }
  links.append(ld, aEl('div', 'asmall adim', 'Press , for settings, / to search; the Shortcuts tab lists every key.'));
  const copy = aEl('button', null, 'Copy diagnostics'); copy.id = 'a-copy';
  copy.title = 'Versions, data sources, flags and counts as plain text, for a bug report: no addresses, tokens, paths or home place';
  copy.addEventListener('click', copyDiagnostics);
  const kofi = aLink('☕ Support me on Ko-fi', SUPPORT_URL); kofi.className = 'akofi';
  pg.append(kofi, head, copy, run, data, lic, links);
}
function renderAbout() {
  const a = about.data;
  if (!a) return;
  $('#a-version').textContent = versionLine(a);
  $('#a-pewpath').textContent = pewpathLine(a);
  const cap = a.capture || {}, run = $('#a-run');
  run.querySelector('table')?.remove();
  run.append(aRows([['traffic source', (cap.line || '').replace(/^traffic source: /, '') || `${cap.source || '?'}${cap.iface ? ' on ' + cap.iface : ''}`], ['history', cap.retention ? `${Math.round(cap.retention / 3600)} h` : '?'],
    ['apps', cap.apps ? 'on' : 'off'], ['uptime', uptimeText(a.uptime)], ['hosts / saved routes', `${S.hosts.size} / ${S.routes.size}`]]));
  const data = $('#a-data');
  data.querySelectorAll('table, .asmall').forEach((n) => n.remove());
  const now = Date.now() / 1000, rows = (a.geo || []).map((g) => (g.kind === 'api' ? ['IPinfo API', 'live' + (a.ipinfo ? `, ${a.ipinfo.used ?? '?'} of ${a.ipinfo.limit ?? '?'} this month` : '')]
    : [`${g.type || g.kind}`, `${g.kind}, built ${g.built ? new Date(g.built * 1000).toISOString().slice(0, 10) + ', ' + agoShort(now - g.built) + ' ago' : 'unknown'}`]));
  data.append(rows.length ? aRows(rows) : aEl('div', 'asmall adim', 'no GeoIP file or API in use'));
  const src = (about.sources || []).map((s) => [s.name, `${s.ok === false ? 'failing' : s.stale ? 'stale' : 'ok'}${s.age != null ? ', ' + agoShort(s.age) + ' old' : ''}`]);
  if (src.length) { data.append(aEl('div', 'asmall adim', 'Reference data refreshed in the background:')); data.append(aRows(src)); }
}
async function refreshAbout() {
  try {
    const [a, i] = await Promise.all([api('/api/about'), api('/api/info')]);
    about.data = a; about.sources = i.sources || [];
    renderAbout();
  } catch { /* the server is restarting */ }
}
async function copyDiagnostics() {
  const text = diagnosticsText(about.data, about.sources, { hosts: S.hosts.size, routes: S.routes.size }, Date.now() / 1000, agoShort), b = $('#a-copy');
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch { /* not allowed here: fall back to a text box */ }
  if (!ok) {
    const ta = aEl('textarea'); ta.value = text; ta.readOnly = true; ta.rows = 8; ta.className = 'adiag';
    b.after(ta); ta.select(); return;
  }
  b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy diagnostics'; }, 1500);
}
// Fetch when the tab is shown, and keep it fresh while it is (the run time ticks); settings.js calls this from showSettingsTab.
function aboutShown(on) {
  clearInterval(about.timer);
  if (!on) return;
  refreshAbout();
  about.timer = setInterval(() => { if ($('#settings').hidden) clearInterval(about.timer); else refreshAbout(); }, 10000);
}
buildAbout();
