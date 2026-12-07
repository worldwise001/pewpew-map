'use strict';
// tips.js: one text tooltip for the icon buttons in the top bar. Text comes from data-tip, or from the shortcut table (data-tip-id:
// the setting's label and its keys; the view buttons: their data-view). It shows on hover and on keyboard focus (kept inside the
// window: centred under the button, pushed back at either edge, above it when there is no room below), after a long press on touch,
// never takes focus (pointer-events none), and replaces the browser's own title tooltip.
const tipEl = document.createElement('div');
tipEl.id = 'btip'; tipEl.setAttribute('role', 'tooltip'); tipEl.hidden = true;
document.body.append(tipEl);
let tipFor = null, tipTimer = null;
function tipText(el) {
  if (el.dataset.tip) return el.dataset.tip;
  const keys = (id, value) => shortcutsOf(id).filter((s) => value === undefined || s.value === value).map(keysText).join(', ');
  if (el.dataset.view) { const o = settingById('view').options.find(([v]) => v === el.dataset.view); return `${o[1]} view (${keys('view', el.dataset.view)})`; }
  if (el.dataset.tipId) { const s = settingById(el.dataset.tipId), k = keys(el.dataset.tipId); return k ? `${s.label} (${k})` : s.label; }
  return '';
}
function hideTip() { tipEl.hidden = true; tipFor = null; clearTimeout(tipTimer); }
function showTip(el) {
  const t = tipText(el);
  if (!t) return;
  tipFor = el; tipEl.textContent = t; tipEl.hidden = false;
  const r = el.getBoundingClientRect(), w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  const left = Math.max(6, Math.min(innerWidth - w - 6, r.left + r.width / 2 - w / 2));
  const top = r.bottom + 8 + h > innerHeight ? Math.max(6, r.top - h - 8) : r.bottom + 8;
  tipEl.style.left = left + 'px'; tipEl.style.top = top + 'px';
}
const tipTarget = (e) => (e.target.closest ? e.target.closest('[data-tip], [data-tip-id], #bar [data-view]') : null);
document.addEventListener('mouseover', (e) => { const el = tipTarget(e); if (el) showTip(el); else if (tipFor) hideTip(); });
document.addEventListener('mouseout', (e) => { if (tipFor && !tipFor.contains(e.relatedTarget)) hideTip(); });
document.addEventListener('focusin', (e) => { const el = tipTarget(e); if (el && el.matches(':focus-visible')) showTip(el); });
document.addEventListener('focusout', hideTip);
document.addEventListener('keydown', hideTip);
document.addEventListener('scroll', hideTip, true);
document.addEventListener('click', hideTip);
// a long press shows it for a moment (a touch has no hover)
document.addEventListener('touchstart', (e) => { const el = tipTarget(e); if (el) tipTimer = setTimeout(() => { showTip(el); setTimeout(hideTip, 2000); }, 500); }, { passive: true });
document.addEventListener('touchend', () => clearTimeout(tipTimer));
document.addEventListener('touchmove', () => clearTimeout(tipTimer), { passive: true });
