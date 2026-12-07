'use strict';
// mapkey.js: the Map key tab of the settings page: one collapsible section per view, each line a swatch, a term and a sentence. The
// content and the swatches are in mapkey-data.js; the colours come from the constants the renderer draws with, and the colour-mode
// chips are the bottom legend's (read-only here). Built the first time the tab shows (ISP_COLOR and friends are loaded by then).
const mapKey = { built: false, section: '' };
const mkEl = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
function mkRow(swatch, term, text) {
  const row = mkEl('div', 'mkrow'), sw = mkEl('div', 'mksw'), body = mkEl('div');
  sw.innerHTML = swatch;   // markup from mapkey-data.js only: constants, no page data
  body.append(mkEl('span', 'mkterm', term), ' ', mkEl('span', 'mktext', text));
  row.append(sw, body);
  return row;
}
function mkDetails(id, title) { const d = mkEl('details'); d.dataset.mk = id; d.append(mkEl('summary', null, title)); return d; }
function buildMapKey() {
  const pg = $('#spage-mapkey');
  const colours = { pink: SELECTED_ROUTE_COLOR, modes: MODES, kind: KIND_COLOR, isp: ISP_COLOR, health: HEALTH_COLORS, hue: hashHue };
  let n = 0;
  for (const sec of mapKeySections(colours)) {
    const d = mkDetails(sec.id, sec.title);
    for (const g of sec.groups) { d.append(mkEl('h4', null, g.title)); for (const [sw, term, text] of g.items) d.append(mkRow(mkSwatch(sw, 'mk' + n++), term, text)); }
    pg.append(d);
  }
  const modes = mkDetails('modes', 'Colour modes (c)');
  for (const [id, m] of Object.entries(MODES)) {
    const h = mkEl('h4', null, m.label); h.dataset.mode = id;
    const chips = mkEl('div', 'legendchips');
    for (const [colour, name] of Object.values(m.classes)) { const s = mkEl('span'), i = mkEl('i'); i.style.background = colour; s.append(i, name); chips.append(s); }
    modes.append(h, chips);
  }
  const toggles = mkDetails('switches', 'Switches');
  for (const id of MK_TOGGLES) { const s = settingById(id), keys = settingKeys(id); toggles.append(mkRow(keys ? `<kbd>${esc(keys)}</kbd>` : '', s.label, s.desc)); }
  pg.append(modes, toggles);
  mapKey.built = true;
}
// Called when the settings page opens or its tab changes: open the section for what is on screen (once per change of view, so a section
// the reader opened or closed stays that way) and mark the colour mode in use.
function mapKeyShown() {
  const pg = $('#spage-mapkey');
  if (pg.hidden || $('#settings').hidden) return;
  if (!mapKey.built) buildMapKey();
  const want = mapKeySection(S.view, typeof TR !== 'undefined' && TR.on);
  if (want !== mapKey.section) { mapKey.section = want; for (const d of pg.querySelectorAll('details')) d.open = d.dataset.mk === want; }
  for (const h of pg.querySelectorAll('h4[data-mode]')) h.textContent = MODES[h.dataset.mode].label + (h.dataset.mode === S.mode ? ' (in use)' : '');
}
