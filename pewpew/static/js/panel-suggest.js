'use strict';
// panel-suggest.js: the Suggestions pane. Lists the few things worth telling the project (server: /api/suggestions): hyperspecific
// reverse-DNS names pewpath does not place, and large networks it has no facts for (public names and network facts only), lets the person tick, annotate and preview them, then copy the text or open a
// prefilled GitHub issue themselves. The page sends nothing; the text shown is exactly what would be in the issue.
const sg = { items: null, picks: new Map(), err: '' };
async function loadSuggestions() {
  sg.err = '';
  try { const d = await (await fetch('/api/suggestions', { signal: AbortSignal.timeout(20000) })).json(); sg.items = [...(d.names || []), ...(d.entities || [])]; }
  catch { sg.items = null; sg.err = 'could not load suggestions'; }
  if (panelNav.cur?.isSuggest && !$('#panel').hidden) renderSuggestions();
}
function sgPreview() {
  const issue = suggestIssue(sg.items, sg.picks), url = suggestUrl(issue);
  $('#sg-text').textContent = issue.count ? `${issue.title}\n\n${issue.body}` : 'Tick an item above to build the text.';
  $('#sg-copy').disabled = !issue.count;
  $('#sg-open').disabled = !url;
  $('#sg-msg').textContent = !issue.count ? '' : url ? `${issue.body.length.toLocaleString()} characters.` : `Too long for a link (${issue.body.length.toLocaleString()} of ${SUGGEST_MAX_BODY.toLocaleString()} characters): untick some items, or copy the text and paste it into a new issue.`;
  return { issue, url };
}
function sgRow(x, i) {
  const p = sg.picks.get(suggestKey(x)) || {};
  const title = x.kind === 'name' ? esc(x.name) : `AS${esc(x.asn)} ${esc(x.network)}`;
  const facts = x.kind === 'name'
    ? `${x.asn ? `AS${esc(x.asn)} ${esc(x.network)} · ` : ''}token ${esc((x.tokens || []).join(', '))} · on ${x.paths} saved route${x.paths === 1 ? '' : 's'}${x.size ? ' · traffic ' + esc(x.size) : ''}`
    : `${x.hosts} host${x.hosts === 1 ? '' : 's'}${x.size ? ' · traffic ' + esc(x.size) : ''} · seen ${x.seen_days ? x.seen_days + ' day' + (x.seen_days === 1 ? '' : 's') : 'today'} <span class="note">(not sent)</span>`;
  return `<div class="sg-group"><label><input type="checkbox" data-sg="${i}"${p.on ? ' checked' : ''}> <b>${title}</b></label>
    <div class="note">${facts}</div>
    <div class="note">${esc((x.reasons || []).join('; '))}</div>
    <input type="text" class="sg-guess" data-guess="${i}" maxlength="120" placeholder="what I think this is: city / provider / type" value="${esc(p.guess || '')}"></div>`;
}
function renderSuggestions() {
  const g = sg.items;
  const section = (kind, head) => { const rows = (g || []).map((x, i) => x.kind === kind ? sgRow(x, i) : '').join(''); return rows ? `<h3>${head}</h3>${rows}` : ''; };
  const rows = !g ? `<div class="empty">${esc(sg.err || 'loading…')}</div>` : !g.length ? '<div class="empty">Nothing stands out right now: no unplaced site-looking names, no large unknown networks.</div>'
    : section('name', 'Hostnames pewpath does not place') + section('entity', 'Large networks pewpath has no facts for');
  $('#panel-body').innerHTML = `<h2>Suggestions<span class="tag">optional</span></h2>
    <div class="sub">Only what stands out: site-looking reverse-DNS names no rule places, and networks with 2%+ of the traffic or 10+ hosts that pewpath has no facts for.</div>
    <div class="note"><b>Nothing is sent.</b> The text below is what would go in the issue; edit it freely. Only ticked items are included, and only public network and host names: no addresses, times, exact traffic or local names.</div>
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
  if (!sg.items) loadSuggestions();
}
// the header button is gone; showSuggestions() has no caller until the pane is wired up again or removed
$('#panel-body').addEventListener('input', (e) => {
  const t = e.target, k = t.dataset && (t.dataset.sg ?? t.dataset.guess);
  if (k === undefined || !sg.items?.[k]) return;
  const key = suggestKey(sg.items[k]), p = sg.picks.get(key) || { on: false, guess: '' };
  if (t.dataset.sg !== undefined) p.on = t.checked; else p.guess = t.value;
  sg.picks.set(key, p);
  sgPreview();
});
$('#panel-body').addEventListener('click', async (e) => {
  const id = e.target.id;
  if (id === 'sg-reload') { sg.items = null; renderSuggestions(); loadSuggestions(); return; }
  if (id !== 'sg-copy' && id !== 'sg-open') return;
  const { issue, url } = sgPreview();
  if (id === 'sg-open' && url) window.open(url, '_blank', 'noopener');
  else if (id === 'sg-copy' && issue.count) {
    try { await navigator.clipboard.writeText(`${issue.title}\n\n${issue.body}`); $('#sg-msg').textContent = 'Copied.'; }
    catch { $('#sg-msg').textContent = 'Could not copy: select the text above and copy it.'; }
  }
});
