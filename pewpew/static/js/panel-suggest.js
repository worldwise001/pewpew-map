'use strict';
// panel-suggest.js: the Suggestions pane. Lists networks and names the map could not identify (server: /api/suggestions,
// public names and network facts only), lets the person tick, annotate and preview them, then copy the text or open a
// prefilled GitHub issue themselves. The page sends nothing; the text shown is exactly what would be in the issue.
const sg = { groups: null, picks: new Map(), err: '' };
async function loadSuggestions() {
  sg.err = '';
  try { sg.groups = (await (await fetch('/api/suggestions', { signal: AbortSignal.timeout(20000) })).json()).groups || []; }
  catch { sg.groups = null; sg.err = 'could not load suggestions'; }
  if (panelNav.cur?.isSuggest && !$('#panel').hidden) renderSuggestions();
}
function sgPreview() {
  const issue = suggestIssue(sg.groups, sg.picks), url = suggestUrl(issue);
  $('#sg-text').textContent = issue.count ? `${issue.title}\n\n${issue.body}` : 'Tick a group above to build the text.';
  $('#sg-copy').disabled = !issue.count;
  $('#sg-open').disabled = !url;
  $('#sg-msg').textContent = !issue.count ? '' : url ? `${issue.body.length.toLocaleString()} characters.` : `Too long for a link (${issue.body.length.toLocaleString()} of ${SUGGEST_MAX_BODY.toLocaleString()} characters): untick some groups, or copy the text and paste it into a new issue.`;
  return { issue, url };
}
function renderSuggestions() {
  const g = sg.groups;
  const rows = !g ? `<div class="empty">${esc(sg.err || 'loading…')}</div>` : !g.length ? '<div class="empty">Nothing the map could not identify right now.</div>' : g.map((x, i) => {
    const p = sg.picks.get(suggestKey(x)) || {};
    return `<div class="sg-group"><label><input type="checkbox" data-sg="${i}"${p.on ? ' checked' : ''}> <b>${esc(x.pattern || (x.asn ? 'AS' + x.asn : 'unknown network'))}</b>
      <span class="note">${x.asn ? `AS${esc(x.asn)} ${esc(x.network)} · ` : ''}${x.count} address${x.count === 1 ? '' : 'es'}</span></label>
      <div class="note">${esc((x.samples || []).join(', ')) || 'no public names'}</div>
      <div class="note">why: ${esc((x.reasons || []).join('; '))}</div>
      <input type="text" class="sg-guess" data-guess="${i}" maxlength="120" placeholder="what I think this is: city / provider / type" value="${esc(p.guess || '')}"></div>`;
  }).join('');
  $('#panel-body').innerHTML = `<h2>Suggestions<span class="tag">optional</span></h2>
    <div class="sub">Networks and names the map could not identify well, most seen first (${g ? g.length : 0}).</div>
    <div class="note"><b>Nothing is sent.</b> The text below is what would go in the issue; edit it freely. Only ticked groups are included, and only public network names: no addresses, traffic, times or local names.</div>
    ${rows}
    <h3>Issue text</h3><pre id="sg-text" class="sg-text"></pre>
    <div class="actions"><button id="sg-copy">Copy</button> <button id="sg-open">Open GitHub issue</button> <button id="sg-reload">Refresh list</button></div>
    <div class="note" id="sg-msg"></div>
    <div class="note">Hostname patterns and ASN facts belong in pewpath's hints: see the <a href="https://github.com/worldwise001/pewpath/blob/main/docs/hints-format.md" target="_blank" rel="noopener noreferrer">hints format</a>.</div>`;
  sgPreview();
}
function showSuggestions() {
  unselect();
  const view = () => showSuggestions();
  view.isSuggest = true;
  panelView(view);
  $('#panel').hidden = false;
  renderSuggestions();
  if (!sg.groups) loadSuggestions();
}
$('#suggest').addEventListener('click', showSuggestions);
$('#panel-body').addEventListener('input', (e) => {
  const t = e.target, k = t.dataset && (t.dataset.sg ?? t.dataset.guess);
  if (k === undefined || !sg.groups?.[k]) return;
  const key = suggestKey(sg.groups[k]), p = sg.picks.get(key) || { on: false, guess: '' };
  if (t.dataset.sg !== undefined) p.on = t.checked; else p.guess = t.value;
  sg.picks.set(key, p);
  sgPreview();
});
$('#panel-body').addEventListener('click', async (e) => {
  const id = e.target.id;
  if (id === 'sg-reload') { sg.groups = null; renderSuggestions(); loadSuggestions(); return; }
  if (id !== 'sg-copy' && id !== 'sg-open') return;
  const { issue, url } = sgPreview();
  if (id === 'sg-open' && url) window.open(url, '_blank', 'noopener');
  else if (id === 'sg-copy' && issue.count) {
    try { await navigator.clipboard.writeText(`${issue.title}\n\n${issue.body}`); $('#sg-msg').textContent = 'Copied.'; }
    catch { $('#sg-msg').textContent = 'Could not copy: select the text above and copy it.'; }
  }
});
