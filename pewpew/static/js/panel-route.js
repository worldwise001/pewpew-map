'use strict';
// panel-route.js: the route pane, one saved route (a destination host) in the side pane (Back and Esc work). Reached from the segment pane's
// list, the "routes through here" lists and the search. It holds the hop-by-hop table (the same one the host panel's Path section has,
// hopTableHtml), a summary (hops, the last reply time, the networks crossed, the probe that found each hop, where it went blind, about how
// many hops the TTL of its packets suggests), its segments (each opens the segment pane), the other stored runs with what changed between
// them, the destination's traffic and a link to its host pane, and a Re-trace button. Hops open as nodes as in the host panel.
function openRoute(ip) { select({ type: 'route', ip }); }
function routeRetrace(ip) {
  S.traces.set(ip, { status: 'running', hops: [], started: Date.now() / 1000 });
  api(`/api/trace?ip=${encodeURIComponent(ip)}&start=1${homeQuery(S.homeSet, S.home)}`).then((t) => S.traces.set(ip, t.error ? { status: 'error', error: t.error, hops: [] } : t));
  setTimeout(loadRoutes, 20000); setTimeout(loadRoutes, 45000);
}
function renderRoute(sel) {
  if (S.sel !== sel) return;
  const ip = sel.ip, v = S.routes.get(ip), h = S.hosts.get(ip), now = Date.now() / 1000, scroll = $('#panel').scrollTop;
  let t = S.traces.get(ip);
  if (!t && !sel.asked) { sel.asked = true; api(`/api/trace?ip=${encodeURIComponent(ip)}${homeQuery(S.homeSet, S.home)}`).then((x) => { if (x.status !== 'none') S.traces.set(ip, x); renderRoute(sel); }).catch(() => {}); }
  if (t && t.status === 'running') api(`/api/trace?ip=${encodeURIComponent(ip)}${homeQuery(S.homeSet, S.home)}`).then((x) => { if (S.sel === sel && x.status !== 'none') S.traces.set(ip, x); }).catch(() => {});
  t = S.traces.get(ip);
  segFetchRuns([ip], () => renderRoute(sel));
  const runs = (segRuns.get(ip) || {}).runs, hops = t && t.hops ? t.hops : [], s = traceSummary(hops, ip), est = h && h.hop_est != null ? h.hop_est : null;
  const name = h ? label(h) : ip, answered = hops.filter((x) => x.ip), methods = new Map();
  for (const x of answered) methods.set(x.method || 'unrecorded', (methods.get(x.method || 'unrecorded') || 0) + 1);
  const suspect = traceSuspect(traceLastTtl(hops), est);
  const sub = [v && v.at ? `traced ${agoShort(now - v.at)}` : t && t.started ? `traced ${agoShort(now - t.started)}` : 'not traced', `${s.hops} of ${s.total} hops answered`].join(' · ');
  const summary = hops.length ? `<dl class="kv"><dt>hops</dt><dd>${s.hops} answered of ${s.total}${s.rtt != null ? `, last reply ${esc(s.rtt.toFixed(1))} ms` : ''}${s.reached ? ', the destination replied' : ', the destination did not reply'}</dd>
      ${est != null ? `<dt>distance</dt><dd>${esc(hopsAbout(est))} away <span class="note">(an estimate from the TTL of its packets)</span></dd>` : ''}
      ${s.nets.length ? `<dt>networks</dt><dd>${s.nets.map((n) => asnLinkHtml(n.asn, (n.name || '').split(' - ').pop(), esc, hashHue)).join(' → ')}</dd>` : ''}
      ${s.countries.length ? `<dt>countries</dt><dd>${s.countries.map(esc).join(' → ')}</dd>` : ''}
      <dt>probes</dt><dd>${[...methods].map(([m, n]) => `${n} by ${esc(m === 'unrecorded' ? 'an older trace (method not kept)' : m)}`).join(', ')}${traceMethodNote(t) ? `<div class="note">${esc(traceMethodNote(t))}</div>` : ''}</dd>
      ${s.blind ? `<dt>goes blind</dt><dd>${s.blind.n === 1 ? `at hop ${s.blind.from}` : `at hops ${s.blind.from}-${s.blind.to}`}${s.blind.end ? ': nothing answered to the end' : ' (later hops answered)'}</dd>` : ''}</dl>` : '<div class="note">no hop answered, or the route has not been traced yet</div>';
  // the segments, each opening its own pane
  const pts = v ? routePts(ip, v) : [], segs = routeSegs(pts), fog = v ? fogOf(ip, v, pts) : new Map();
  const segRows = segs.map((x) => `<tr class="go" data-seg="${esc(x.key)}" data-route="${esc(ip)}" title="open this segment"><td class="num">${x.i}</td><td>${esc(segEnd(x.a, null).label)} → ${esc(segEnd(x.b, x.i === pts.length - 1 ? ip : null).label)}</td>` +
    `<td class="num">${Math.round(kmBetween(x.a, x.b)).toLocaleString()} km</td><td>${fog.has(x.i) ? '<span class="tag guess">hops missing</span>' : ''}</td></tr>`).join('');
  // the stored runs, newest first, with what changed from the run before
  const runRows = (runs || []).map((r, i) => {
    const older = runs[i + 1], d = older ? runDiff(older, r) : null, last = traceLastTtl(r.hops), reached = r.hops.some((x) => x.ip === ip);
    const ch = d ? (d.changed.length ? d.changed.slice(0, 4).map((c) => `hop ${c.ttl}: ${esc(c.from || 'no reply')} → ${esc(c.to || 'no reply')}`).join('<br>') + (d.changed.length > 4 ? `<br>+${d.changed.length - 4} more` : '') : 'same hops') : '<span class="note">oldest stored</span>';
    return `<tr><td>${esc(agoShort(now - r.started))}${r.status !== 'done' ? `<div class="ip">${esc(r.status)}</div>` : ''}</td><td class="num">${r.hops.filter((x) => x.ip).length} / ${r.hops.length}${reached ? '' : '<div class="ip">not reached</div>'}${last ? `<div class="ip">to hop ${last}</div>` : ''}</td><td class="ip">${ch}</td></tr>`;
  }).join('');
  const sr = sumRates([ip], S.hosts), nowRate = rateText(sr.pps, sr.bps);
  const traffic = h ? `<dl class="kv"><dt>packets</dt><dd>↑ ${(h.outb || 0).toLocaleString()} sent, ↓ ${(h.inb || 0).toLocaleString()} received since this page opened${nowRate ? ` · ${esc(nowRate)} now` : ''}</dd>
      <dt>host</dt><dd><span class="chip" data-node="${esc(ip)}" title="open the host pane">${esc(name)}</span></dd></dl>` : '<div class="note">no traffic seen with this host since this page opened</div>';
  $('#panel-body').innerHTML = `<h2>${esc(name)}<span class="tag">route</span></h2>${name !== ip ? `<div class="sub">${esc(ip)}</div>` : ''}<div class="note">${esc(sub)}</div>
    <div class="actions">${t && t.status === 'running' ? '<button disabled>tracing…</button>' : '<button data-rtrace="1">Re-trace</button>'}</div>
    <h3>Summary</h3>${summary}
    ${suspect ? `<div class="note guess">${esc(suspect)}; only a note: routers that never answer make a trace look shorter</div>` : ''}
    <h3>Hops</h3>${hops.length ? hopTableHtml(t) : '<div class="note">no trace yet</div>'}
    ${segRows ? `<h3>Segments (${segs.length})</h3><div class="note">click one for its own pane</div><table class="hops">${segRows}</table>` : ''}
    <h3>Trace history${runs ? ` (${runs.length})` : ''}</h3>${runs ? (runs.length ? `<table class="hops"><tr><th>when</th><th>hops</th><th>changes</th></tr>${runRows}</table>` : '<div class="note">no stored run</div>') : '<div class="note">loading…</div>'}
    <h3>Destination traffic</h3>${traffic}`;
  $('#panel').scrollTop = scroll;
}
$('#panel-body').addEventListener('click', (e) => {
  const b = e.target.closest('[data-rtrace]');
  if (b && S.sel && S.sel.type === 'route') { e.stopImmediatePropagation(); routeRetrace(S.sel.ip); renderRoute(S.sel); }
}, true);
