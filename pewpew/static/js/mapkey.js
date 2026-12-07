'use strict';
// mapkey.js: the Map key tab of the settings page: the lines for the view on screen, then the other views, the layers and the timing assumptions folded away.
// The content and the swatches are in mapkey-data.js; the colours come from the constants the renderer draws with.
const mapKey = { section: '' };
const mkEl = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
function mkRow(swatch, term, text) {
  const row = mkEl('div', 'mkrow'), sw = mkEl('div', 'mksw'), body = mkEl('div');
  sw.innerHTML = swatch;   // markup from mapkey-data.js only: constants, no page data
  body.append(mkEl('span', 'mkterm', term), ' ', mkEl('span', 'mktext', text));
  row.append(sw, body);
  return row;
}
function mkDetails(title) { const d = mkEl('details'); d.append(mkEl('summary', null, title)); return d; }
function buildMapKey(current) {
  const pg = $('#spage-mapkey');
  const colours = { selected: SELECTED_ROUTE_COLOR, modes: MODES, kind: KIND_COLOR, isp: ISP_COLOR, health: HEALTH_COLORS };
  const sections = mapKeySections(colours);
  let n = 0;
  const fill = (to, sec) => {
    for (const g of sec.groups) { to.append(mkEl('h4', null, g.title)); for (const [sw, term, text] of g.items) to.append(mkRow(mkSwatch(sw, 'mk' + n++), term, text)); }
  };
  const here = mkEl('div'), others = mkDetails('Other views');
  fill(here, sections.find((s) => s.id === current));
  const own = ['layers', 'timing'];   // folds of their own, whatever the view
  for (const s of sections) if (s.id !== current && !own.includes(s.id)) { others.append(mkEl('h3', null, s.title)); fill(others, s); }
  const folds = own.map((id) => { const sec = sections.find((s) => s.id === id), fold = mkDetails(sec.title); fill(fold, sec); return fold; });
  pg.replaceChildren(here, mkEl('p', 'mktext', 'Hover anything for details. Click to open it.'), others, ...folds);
}
// Called when the settings page opens, its tab changes or the view does: rebuilt only when the view is another, so a fold the reader
// opened stays open.
function mapKeyShown() {
  const pg = $('#spage-mapkey');
  if (pg.hidden || $('#settings').hidden) return;
  const want = mapKeySection(S.view, typeof TR !== 'undefined' && TR.on);
  if (want !== mapKey.section) { mapKey.section = want; buildMapKey(want); }
}
