'use strict';
// panel-segment.js: the segment pane. A click on the line between two adjacent places of a saved route (globe, flat map, or a "shared stretch"
// link) opens it in the same side pane as hosts, hops and networks (Back and Esc work). It answers, for that one stretch A -> B: what the two
// ends are (each opens its hop pane), how much longer a reply from B takes than from A (the last run, and min / median / max over the stored
// runs of the routes that cross it), how far apart they are and whether that is physically possible, which networks it crosses, which routes
// share it (each opens its route pane), what traffic goes over it, whether it is a bridge over hops that never answered, and how old its
// newest trace is. The segment is drawn in the selected colour and the other routes dim (render-routes.js). The numbers come from what the page holds plus /api/runs.
const SEG_ROUTES = 6;    // routes whose stored runs are fetched to size the reply-time difference
const segRuns = new Map();   // dest ip -> {at, runs} from /api/runs, kept a minute
function openSegment(key, ip) { select({ type: 'segment', key, ip }); }
function segmentLists() {
  const out = [];
  for (const [ip, v] of S.routes) { const h = S.hosts.get(ip); if (h && !routeHostOk(h)) continue; out.push({ ip, v, pts: routePts(ip, v), at: v.at || 0 }); }
  return out;
}
// One end of a segment as the pane shows it: Home, a hop dot (its routers, its place and how it was placed) or the destination's own dot.
// `side` (segmentSides) narrows a hop end to the routers of the routes on this segment; without it the end is the whole city's dot.
function segEnd(ll, dest, side) {
  if (kmBetween(ll, S.home) < 1) return { kind: 'home', label: 'Home', ll };
  let d = side ? null : S.hopDots.get(llKey(ll));
  if (side && side.length) d = { ...(S.hopDots.get(llKey(side[0].at)) || { key: llKey(side[0].at), ll: side[0].at, dests: new Set() }), routers: new Map(side.map((x) => [x.hop.ip, x.hop])) };
  if (d) {
    const rs = side ? [...d.routers.values()] : [...d.routers.values()].sort((a, b) => (a.ttl || 0) - (b.ttl || 0));
    return { kind: 'hop', label: hopDotLabel(d).split(',')[0], key: d.key, d, rs, note: hopDotNote(rs), ll };
  }
  const h = S.hosts.get(dest);
  return { kind: 'dest', label: h ? label(h) : dest || `${(+ll[1]).toFixed(1)}, ${(+ll[0]).toFixed(1)}`, ip: dest, ll };
}
// The networks the segment's link joins, a row per pair, most routes first.
const SEG_PAIRS = 8;
function segPairsHtml(pairs) {
  const net = (n) => (n ? `<span title="${esc(n.name)}">${asnLinkHtml(n.asn, shortNet(n.name), esc)}</span>` : '<span class="note">no ASN</span>');
  const row = (p) => {
    const nets = p.kind === 'backbone' ? net(p.from) : p.from && p.to ? `${net(p.from)} → ${net(p.to)}` : net(p.from || p.to);
    const mark = p.kind === 'handoff' ? '<span title="the two ends are in different networks">⇄ handoff</span>' : p.kind === 'backbone' ? '<span title="both ends are in one network">backbone</span>' : '';
    const gap = p.bridged ? `<span title="hops between the two did not answer, so another network may sit between them">${p.bridged === p.n ? 'hops missing' : `hops missing on ${p.bridged}`}</span>` : '';
    return `<tr><td class="host">${nets}${mark || gap ? `<div class="note">${[mark, gap].filter(Boolean).join(' · ')}</div>` : ''}</td><td class="num">${p.n} route${p.n === 1 ? '' : 's'}</td></tr>`;
  };
  if (!pairs.length) return '<div class="note">no ASN for either end</div>';
  return `<table class="hops">${pairs.slice(0, SEG_PAIRS).map(row).join('')}</table>${pairs.length > SEG_PAIRS ? `<div class="note">+${pairs.length - SEG_PAIRS} rarer pairs</div>` : ''}`;
}
// An end's short name; a hop's is its city, so that is a place link. Home and a destination's own name are not places.
const segEndHtml = (e) => (e.kind === 'hop' ? placeLink((e.rs[0] || {}).city, (e.rs[0] || {}).cc, e.d.ll, e.label) : esc(e.label));
function segFetchRuns(ips, again) {
  for (const ip of ips) {
    const have = segRuns.get(ip);
    if (have && Date.now() - have.at < 60000) continue;
    segRuns.set(ip, { at: Date.now(), runs: have ? have.runs : null });
    api(`/api/runs?ip=${encodeURIComponent(ip)}`).then((d) => { segRuns.set(ip, { at: Date.now(), runs: d.runs || [] }); again(); }).catch(() => {});
  }
}
function renderSegment(sel) {
  if (S.sel !== sel) return;
  const lists = segmentLists(), mine = lists.find((r) => r.ip === sel.ip), seg = routeSegs(mine ? mine.pts : []).find((s) => s.key === sel.key)
    || (lists.flatMap((r) => routeSegs(r.pts)).find((s) => s.key === sel.key));
  if (!seg) { $('#panel-body').innerHTML = '<h2>Segment</h2><div class="empty">no saved route includes this segment</div>'; return; }
  const scroll = $('#panel').scrollTop, now = Date.now() / 1000, routes = segmentRoutes(lists, sel.key);
  const dest = (mine && mine.pts[mine.pts.length - 1] && llKey(mine.pts[mine.pts.length - 1]) === llKey(seg.b) ? mine.ip : null) || (routes.find((r) => llKey(r.pts[r.pts.length - 1]) === llKey(seg.b)) || {}).ip;
  const sides = segmentSides(lists, sel.key, (ip) => { const n = S.hosts.get(ip)?.asn; return n && n.asn ? { asn: String(n.asn), name: n.name || '' } : null; });
  const A = segEnd(seg.a, null, sides.a), B = segEnd(seg.b, dest, sides.b);
  // the runs of the first few routes: the reply-time difference between the two ends, run by run
  const top = routes.slice(0, SEG_ROUTES);
  segFetchRuns(top.map((r) => r.ip), () => renderSegment(sel));
  const deltas = [];
  for (const r of top) { const runs = (segRuns.get(r.ip) || {}).runs; if (!runs) continue; const [ga, pb] = sides.ips.get(r.ip) || [[], []], pa = A.kind === 'home' ? 'home' : ga; if (pa.length && pb.length) deltas.push(...segmentDeltas(runs, pa, pb)); }
  deltas.sort((a, b) => b.started - a.started);
  const st = runStats(deltas.map((d) => d.ms)), last = deltas.length ? deltas[0].ms : null, km = kmBetween(seg.a, seg.b), fl = segmentFloor(km, st.n ? st.median : last);
  const ms = (x) => (x == null ? '' : x < 10 && x > -10 ? x.toFixed(1) : String(Math.round(x)));
  const loading = top.some((r) => !(segRuns.get(r.ip) || {}).runs);
  const fog = mine ? fogOf(mine.ip, mine.v, mine.pts).get(seg.i) : null;
  const endRow = (e, which) => {
    const r0 = (e.rs || [])[0] || {}, g = (e.kind === 'dest' && S.hosts.get(e.ip)?.geo) || {};
    const where = e.kind === 'hop' ? hopDotLink(e.d) : e.kind === 'home' ? 'this machine' : S.hosts.get(e.ip)?.unplaced ? esc(g.city || '') : placeLink(g.city, g.cc, [g.lon, g.lat], g.city || '');
    const attrs = e.kind === 'hop' ? ` class="go" data-hopkey="${esc(e.key)}" title="open this hop"` : e.kind === 'dest' ? ` class="go" data-node="${esc(e.ip)}" title="open this host"` : '';
    // how the end was placed: the shared location mark, the source, and the reasoning in the tooltip
    const m = e.kind === 'hop' && e.rs.length ? dotMark(e.rs) : e.kind === 'dest' && S.hosts.get(e.ip) ? placeMark(S.hosts.get(e.ip)) : null;
    const src = e.kind === 'hop' ? locSource((r0.how || [])[0] || 'GeoIP') : '';
    const word = !m ? '' : m.key === 'probable' ? m.label : m.key === 'doubtful' ? `${src} guess`.trim() : src;
    const names = e.kind === 'hop' && e.rs.length ? `<div class="ip">${esc(e.rs.slice(0, 2).map((r) => r.name || r.ip).join(', '))}${e.rs.length > 2 ? ` +${e.rs.length - 2}` : ''}</div>` : '';
    const under = m ? `<span title="${esc(e.note || m.explanation)}">${placeMark.html(m)} ${esc(word)}</span>` : '';
    return `<tr${attrs}><td class="num">${which}</td><td class="host">${e.kind === 'dest' ? `${esc(e.label)}<div>${where}</div>` : where}${names}${under ? `<div class="note">${under}</div>` : ''}</td></tr>`;
  };
  const traceAt = Math.max(0, ...routes.map((r) => r.at)), dests = routes.map((r) => r.ip).filter((ip) => S.hosts.has(ip)), sum = sumRates(dests, S.hosts);
  const sent = dests.reduce((a, ip) => a + (S.hosts.get(ip).outb || 0), 0), recv = dests.reduce((a, ip) => a + (S.hosts.get(ip).inb || 0), 0), seenAt = Math.max(0, ...dests.map((ip) => S.hosts.get(ip).seen || 0));
  const cut = segmentListCut(routes.length, sel.all), routeRowsHtml = routes.slice(0, cut.n).map((r) => { const h = S.hosts.get(r.ip);
    return `<tr class="go" data-openroute="${esc(r.ip)}" title="open this route"><td class="host">${esc(h ? label(h) : r.ip)}${h && label(h) !== r.ip ? `<div class="ip">${esc(r.ip)}</div>` : ''}</td><td class="num">${(r.v.hops || []).length} hops</td><td class="num">${r.at ? esc(agoShort(now - r.at)) : ''}</td></tr>`; }).join('');
  const traffic = segmentTraffic(dests.length, rateText(sum.pps, sum.bps), sent, recv, seenAt ? agoShort((performance.now() - seenAt) / 1000) : '');
  const tag = dotNoteTag(A.note || B.note);
  $('#panel-body').innerHTML = `<h2>${segEndHtml(A)} → ${segEndHtml(B)}</h2><div class="sub">${esc(Math.round(km).toLocaleString())} km${tag ? ` · <span title="${esc(tag.title)}">${tag.text}</span>` : ''}</div>
    <div class="chips"><span class="tag">${routes.length} route${routes.length === 1 ? '' : 's'}</span><span class="tag">${traceAt ? `traced ${esc(agoShort(now - traceAt))}` : 'never traced'}</span>${last != null ? `<span class="tag">${esc(ms(last))} ms</span>` : ''}${fog ? '<span class="tag">hops missing</span>' : ''}${fl.verdict === 'implausible' ? '<span class="tag guess">faster than light allows</span>' : ''}</div>
    <h3>Destination routes (${routes.length})</h3><div class="note">newest first; click for the route</div><table class="hops">${routeRowsHtml}</table>${cut.note ? `<div class="note">${cut.note}</div>` : ''}${cut.toggle ? `<div class="chips"><span class="chip" data-segall="1">${cut.toggle}</span></div>` : ''}
    <h3>Endpoints</h3><table class="hops">${endRow(A, 'from')}${endRow(B, 'to')}</table>
    <h3>RTT & distance</h3><dl class="kv">
      <dt>reply time</dt><dd>${st.n ? `${esc(ms(last))} ms last run (B − A)<div class="note">${st.n} stored run${st.n === 1 ? '' : 's'}: min ${esc(ms(st.min))}, median ${esc(ms(st.median))}, max ${esc(ms(st.max))} ms</div>` : loading ? '<span class="note">loading the stored runs…</span>' : '<span class="note">no stored run with replies from both ends</span>'}</dd>
      <dt>distance</dt><dd>${esc(Math.round(km).toLocaleString())} km, so at least ${esc(ms(fl.floorMs))} ms there and back through fibre</dd></dl>
    ${fl.verdict === 'implausible' ? `<div class="note guess">Δ ${esc(ms(fl.deltaMs))} ms is below fibre propagation for this distance. Reply times include router delay and asymmetric return paths; one end may be misplaced.</div>` : ''}
    ${fog ? `<div class="note guess">Bridges unanswered hops: ${esc(fog.how)}.${fog.n != null ? ` ${fog.n} hop${fog.n === 1 ? '' : 's'} ${/about|~/.test(fog.how) ? 'estimated' : 'missing'}.` : ''}</div>` : ''}
    <h3>Networks</h3>${segPairsHtml(sides.pairs)}
    <h3>Traffic</h3><dl class="kv"><dt>destinations</dt><dd>${esc(traffic.destinations)}</dd>
      <dt>packets</dt><dd>${esc(traffic.packets)}</dd></dl>`;
  $('#panel').scrollTop = scroll;
}
$('#panel-body').addEventListener('click', (e) => {
  const hop = e.target.closest('[data-hopkey]'), rt = e.target.closest('[data-openroute]'), sg = e.target.closest('[data-seg]');
  if (e.target.closest('.asn-link')) return;
  if (e.target.closest('[data-segall]') && S.sel && S.sel.type === 'segment') { S.sel.all = !S.sel.all; return renderSegment(S.sel); }
  if (hop) showHop(hop.dataset.hopkey);
  else if (rt && typeof openRoute === 'function') openRoute(rt.dataset.openroute);
  else if (sg) openSegment(sg.dataset.seg, sg.dataset.route || null);
});
