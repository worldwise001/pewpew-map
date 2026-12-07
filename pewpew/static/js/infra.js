'use strict';
// infra.js: infrastructure overlay: exchanges and cables
// ------------------------------------------------------------------ infrastructure overlay
// Submarine cables (TeleGeography), IXPs and big facilities (PeeringDB), from /api/infra.
// Ocean crossings are routed along the closest plausible cable instead of a straight line.
let cablesGeo = null, cableSegs = [];
const cableCache = new Map(), cableHot = new Map();
async function loadInfra() {
  try {
    const d = await (await fetch('/api/infra')).json();
    if (d.loading && !d.cables.length) { setTimeout(loadInfra, 20000); return; }
    S.infra = d;
    cableSegs = [];
    for (const c of d.cables) for (const line of c.lines) {
      let len = 0;
      for (let i = 1; i < line.length; i++) len += d3.geoDistance(line[i - 1], line[i]);
      cableSegs.push({ coords: line, a: line[0], b: line[line.length - 1], name: c.name, color: c.color, len });
    }
    cablesGeo = { type: 'MultiLineString', coordinates: cableSegs.map((x) => x.coords) };
    cableCache.clear();
    if (flatPaths) flatPaths.cables = new Path2D(d3.geoPath(flat)(cablesGeo));
    $('#infra').title = 'Submarine cables (routes approximate), IXPs and major facilities (n)\n' + (d.attribution || '');
    updateHint();
  } catch { setTimeout(loadInfra, 30000); }
}
function cableFor(a, b) {
  const D = d3.geoDistance(a, b);
  if (D < 0.18) return null;                                    // < ~1100 km: not an ocean crossing worth rerouting
  const key = a[0].toFixed(1) + ',' + a[1].toFixed(1) + '|' + b[0].toFixed(1) + ',' + b[1].toFixed(1);
  if (cableCache.has(key)) return cableCache.get(key);
  let best = null;
  const mid = d3.geoInterpolate(a, b)(0.5);
  if (!landGeo || !d3.geoContains(landGeo, mid)) {              // overland: terrestrial fibre, keep it straight
    let bs = Infinity;
    for (const s of cableSegs) {
      if (s.len < D * 0.3) continue;                             // too short to be the crossing
      if (s.len > d3.geoDistance(s.a, s.b) * 1.5) continue;      // a loop (the Gulf of Mexico cable's U): regional, not a crossing
      for (const rev of [false, true]) {
        const e1 = rev ? s.b : s.a, e2 = rev ? s.a : s.b;
        const d1 = d3.geoDistance(a, e1), d2 = d3.geoDistance(e2, b);
        if (d1 > 0.2 || d2 > 0.2) continue;                      // both landings within ~1300 km of the ends
        const score = d1 + d2 + Math.abs(s.len - D) * 0.3;
        if (score < bs) { bs = score; best = { s, rev }; }
      }
    }
    if (best && best.s.len + d3.geoDistance(a, best.rev ? best.s.b : best.s.a) > D * 1.8) best = null;  // a silly detour
  }
  cableCache.set(key, best);
  return best;
}
function viaCables(pts) {
  if (!S.showInfra || !cableSegs.length || !pts || pts.length < 2) return pts;
  const out = [pts[0]], now = performance.now();
  for (let i = 1; i < pts.length; i++) {
    const c = cableFor(pts[i - 1], pts[i]);
    if (c) {
      const cs = c.rev ? c.s.coords.slice().reverse() : c.s.coords;
      for (const p of cs) out.push(p);
      cableHot.set(c.s, now);
    }
    out.push(pts[i]);
  }
  return out;
}
// ---- exchanges and cables, from the infra data
let ixIndexAt = null, ixIndex = new Map();
function ixIdx(name) {   // exchange name -> index into S.infra.ixps
  if (!S.infra) return undefined;
  if (ixIndexAt !== S.infra) { ixIndexAt = S.infra; ixIndex = new Map(S.infra.ixps.map((x, i) => [x.name, i])); }
  return ixIndex.get(name);
}
// An exchange's name, linking to its PeeringDB page when the loaded data has it. The click is the link's alone: no row around it acts.
const ixLink = (name) => ixLinkHtml(name, S.infra?.ixps[ixIdx(name)]?.url, esc);
document.addEventListener('click', (e) => { if (e.target.closest('a.ix-link')) e.stopPropagation(); }, true);
const kmBetween = (a, b) => d3.geoDistance(a, b) * 6371;
const hopIxs = (h) => hopIxsOf(h, S.infra, ixIdx, kmBetween);
const cablesNear = (lon, lat, maxKm, n) => cablesNearOf(cableSegs, lon, lat, kmBetween, maxKm, n);
// Exchanges, facilities and cable landings: one colour of their own, not one of the traffic's.
const INFRA_COLOR = PAL.tan;
// Highlights: the exchanges a selected host's path crosses, and an opened facility's nearby cables.
function drawInfraHighlight(k, gp) {
  if (!S.infra) return;
  const ixs = new Set();
  const t = S.sel && S.sel.type === 'host' ? S.traces.get(S.sel.ip) : null;
  if (t && t.hops) for (const h of t.hops) for (const x of hopIxs(h)) if (x.i !== undefined) ixs.add(x.i);
  if (S.hi && S.hi.cables && S.hi.cables.size) {
    ctx.strokeStyle = alpha(PAL.blue, 0.8); ctx.lineWidth = 1.8 / k; ctx.beginPath();
    for (const s of cableSegs) {
      if (!S.hi.cables.has(s.name)) continue;
      if (gp) gp({ type: 'LineString', coordinates: s.coords });
      else s.coords.forEach((c, i) => { const p = flat(c); i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); });
    }
    ctx.stroke();
  }
  if (S.hi && S.hi.landing !== undefined) {
    const l = S.infra.landings[S.hi.landing], p = l && pt([l.lon, l.lat]);
    if (p) selRing(p[0], p[1], 4 / zs(k), k);
  }
  ctx.strokeStyle = INFRA_COLOR; ctx.lineWidth = 1.6 / k;
  for (const i of ixs) {
    const x = S.infra.ixps[i], p = x && pt([x.lon, x.lat]); if (!p) continue;
    const r = (3 + Math.sqrt(x.nets) * 0.25) / zs(k);
    ctx.beginPath(); ctx.arc(p[0], p[1], r + 5 / k, 0, 7); ctx.stroke();
  }
}
// Spin or pan the map to a place and pulse a ring there (clicking a traceroute hop in the panel).
function flyTo(ll) {
  if (S.view === 'home') switchView('global');
  S.lastInteract = performance.now();
  S.ping = { ll, t0: performance.now() };
  if (S.globe) {
    const from = S.rot.slice(), to = [-ll[0], Math.max(-85, Math.min(85, -ll[1]))];
    const dl = ((to[0] - from[0] + 540) % 360) - 180, t0 = performance.now();   // the short way round
    S.gz = Math.max(S.gz, 3); S.zt.globe = d3.zoomIdentity.scale(S.gz); cv.__zoom = S.zt.globe;
    const step = (now) => {
      const t = Math.min(1, (now - t0) / 700), e = t * (2 - t);
      S.rot[0] = from[0] + dl * e; S.rot[1] = from[1] + (to[1] - from[1]) * e; S.lastInteract = now;
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  } else {
    const p = flat(ll), k = Math.max(S.zt.flat.k, 6);
    d3.select(cv).transition().duration(700).call(zoom.transform, d3.zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-p[0], -p[1]));
  }
}
function drawPing(k) {
  const g = S.ping; if (!g) return;
  const t = (performance.now() - g.t0) / 2400;
  if (t >= 1) { S.ping = null; return; }
  const p = pt(g.ll); if (!p) return;
  ctx.lineWidth = 2 / k;
  for (const o of [0, 0.4]) {
    const u = (t + o) % 1;
    ctx.strokeStyle = `rgba(250,204,21,${(1 - u) * 0.9})`; ctx.beginPath(); ctx.arc(p[0], p[1], (5 + 40 * u) / zs(k), 0, 7); ctx.stroke();
  }
}
// Major interconnection and cloud hubs: where most CDN PoPs and datacenters cluster. Public, well-known
// places, drawn as faint rings so you can tell "Ashburn" from "somewhere in Virginia" at a glance.
const HUBS = [
  ['Ashburn', -77.49, 39.04], ['New York', -74.0, 40.71], ['Chicago', -87.63, 41.88], ['Dallas', -96.8, 32.78],
  ['Atlanta', -84.39, 33.75], ['Miami', -80.19, 25.76], ['Denver', -104.99, 39.74], ['Los Angeles', -118.24, 34.05],
  ['San Jose', -121.89, 37.34], ['Seattle', -122.33, 47.61], ['Hillsboro', -122.99, 45.52], ['Columbus', -82.99, 39.96],
  ['Toronto', -79.38, 43.65], ['São Paulo', -46.63, -23.55], ['London', -0.13, 51.51], ['Amsterdam', 4.9, 52.37],
  ['Frankfurt', 8.68, 50.11], ['Paris', 2.35, 48.86], ['Marseille', 5.37, 43.3], ['Madrid', -3.7, 40.42],
  ['Milan', 9.19, 45.46], ['Stockholm', 18.07, 59.33], ['Dublin', -6.26, 53.35], ['Johannesburg', 28.05, -26.2],
  ['Dubai', 55.27, 25.2], ['Mumbai', 72.88, 19.08], ['Chennai', 80.27, 13.08], ['Singapore', 103.82, 1.35],
  ['Hong Kong', 114.17, 22.32], ['Tokyo', 139.69, 35.69], ['Osaka', 135.5, 34.69], ['Seoul', 126.98, 37.57],
  ['Sydney', 151.21, -33.87],
];
// parts: 'base' = faint cables, IXPs, facilities (static for a given view); 'hot' = cables carrying traffic now
function drawInfra(k, gp, c = ctx, parts = 'base hot') {
  if (!S.showInfra || !S.infra) return;
  if (parts.includes('base')) {
    c.lineWidth = 0.6 / k; c.strokeStyle = alpha(PAL.blue, 0.12);
    c.setLineDash([4 / k, 3 / k]);   // dashed: cable routes are a best guess, not surveyed paths
    if (gp) { c.beginPath(); gp(cablesGeo); c.stroke(); } else if (flatPaths.cables) c.stroke(flatPaths.cables);
    c.setLineDash([]);
    const sk = zs(k);
    c.fillStyle = INFRA_COLOR + '66';
    for (const f of S.infra.facilities) {
      const p = pt([f.lon, f.lat]); if (!p) continue;
      const r = (1.2 + Math.sqrt(f.nets) * 0.06) / sk;
      c.fillRect(p[0] - r, p[1] - r, 2 * r, 2 * r);
    }
    c.strokeStyle = INFRA_COLOR + 'cc'; c.fillStyle = INFRA_COLOR + '33'; c.lineWidth = 1.2 / k;
    for (const x of S.infra.ixps) {
      const p = pt([x.lon, x.lat]); if (!p) continue;
      c.beginPath(); c.arc(p[0], p[1], (3 + Math.sqrt(x.nets) * 0.25) / sk, 0, 7); c.fill(); c.stroke();
    }
    const zk = gp ? S.gz : k;                                     // the globe draws at k = 1; its zoom is S.gz
    if (landingVisible(zk) && S.infra.landings) {   // cable landing areas: small dots
      const r = dotPx(zk, landingRadius(zk)) / k;
      c.strokeStyle = INFRA_COLOR + 'e6'; c.fillStyle = INFRA_COLOR + '40'; c.lineWidth = 1 / k; c.beginPath();
      for (const l of S.infra.landings) {
        const p = pt([l.lon, l.lat]); if (!p) continue;
        c.moveTo(p[0] + r, p[1]); c.arc(p[0], p[1], r, 0, 7);
      }
      c.fill(); c.stroke();
    }
  }
  if (parts.includes('hot')) {
    const now = performance.now();
    for (const [seg, t] of cableHot) {                            // cables carrying traffic right now
      if (now - t > 3000) { cableHot.delete(seg); continue; }
      c.lineWidth = 1.6 / k; c.strokeStyle = alpha(PAL.blue, 0.75);   // lit: the cables' own colour, brighter
      if (gp) { c.beginPath(); gp({ type: 'LineString', coordinates: seg.coords }); c.stroke(); }
      else { c.beginPath(); seg.coords.forEach((x, i) => { const p = flat(x); i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]); }); c.stroke(); }
    }
  }
}
function infraHit(wx, wy, tol, zk) {
  if (!S.showInfra || !S.infra) return null;
  let best = null, bd = tol;
  const near = [];
  const lists = [['ix', S.infra.ixps], ['fac', S.infra.facilities]];
  if (landingVisible(zk)) lists.push(['landing', S.infra.landings || []]);
  for (const [kind, list] of lists) list.forEach((x, i) => {
    const p = pt([x.lon, x.lat]); if (!p) return;
    const d = Math.hypot(wx - p[0], wy - p[1]);
    if (d < tol) near.push({ type: kind, i, d });
    if (d < bd) { bd = d; best = { type: kind, i }; }
  });
  if (best && near.length > 1) best.near = near.sort((a, b) => a.d - b.d).slice(0, 30);   // everything drawn at this spot
  return best;
}
// Several exchanges, facilities and cable landing areas drawn at one spot: listed together like the destinations
// at a place, one row each, click one for its details.
function showInfraGroup(items) {
  unselect();
  panelView(() => showInfraGroup(items));
  const I = S.infra, rows = items.map(({ type, i }) => {
    const x = (type === 'ix' ? I.ixps : type === 'fac' ? I.facilities : I.landings)[i];
    if (!x) return null;
    const note = type === 'landing' ? `cable landing area · ${(x.cables || []).length} cable${(x.cables || []).length === 1 ? '' : 's'}`
      : type === 'ix' ? `IXP · ${x.nets.toLocaleString()} members` : `facility · ${x.nets.toLocaleString()} networks`;
    return { type, i, name: x.name, note };
  }).filter(Boolean);
  const cables = new Set();
  for (const { type, i } of items) if (type === 'landing') for (const c of landingCables(I, I.landings[i])) cables.add(c.name);
  S.hi = cables.size ? { cables } : null;
  $('#panel').hidden = false;
  const first = rows[0] && (rows[0].type === 'ix' ? I.ixps : rows[0].type === 'fac' ? I.facilities : I.landings)[rows[0].i];
  $('#panel-body').innerHTML = `<h2>${rows.length} place${rows.length === 1 ? "" : "s"} here</h2>
    <div class="note">Exchanges, facilities and cable landing areas drawn at this spot.</div>${first ? coordsHtml([first.lon, first.lat]) : ''}
    <table class="hops">${rows.map((r) => `<tr class="go" data-infra="${r.type}:${r.i}"><td><span class="lbl">${r.type === 'ix' ? ixLink(r.name) : esc(r.name)}</span><br><span class="note">${esc(r.note)}</span></td></tr>`).join('')}</table>
    <div class="note">click one for its details</div>`;
}
// A facility's pane. An exchange has none: its marker opens the city, which lists it with its PeeringDB link.
function showInfraItem(hit) {
  const x = (hit.type === 'ix' ? S.infra.ixps : S.infra.facilities)[hit.i];
  if (x && hit.type === 'ix' && x.city) return openCity(x.city, x.cc, [x.lon, x.lat]);
  if (x && hit.type === 'ix') return showInfraGroup([hit]);   // no city on record: the one-row list
  unselect();
  if (!x) return select(null);
  panelView(() => showInfraItem(hit));
  const cabs = cablesNear(x.lon, x.lat);
  S.hi = { cables: new Set(cabs.map((c) => c[0])) };
  $('#panel').hidden = false;
  $('#panel-body').innerHTML = panelHtml({
    title: x.name, tag: 'facility', sub: [x.city, x.cc].filter(Boolean).join(', '), subHtml: placeLink(x.city, x.cc, [x.lon, x.lat]), at: [x.lon, x.lat],
    sections: [
      { kv: [['networks', x.nets.toLocaleString()], x.ixs ? ['exchanges here', String(x.ixs)] : null,
        ['source', `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">PeeringDB ↗</a>`]].filter(Boolean) },
      cabs.length ? { h: 'Nearby cables', table: { rows: cabs.map(([n, km]) => ({ cells: [esc(n), `<span class="rtt">${Math.round(km)} km</span>`] })) } } : null,
      cabs.length ? { note: `Cables ending within 400 km of this facility's city, highlighted. A cable may reach the city overland: a guide, not a route.` } : null,
      { note: 'A carrier hotel / interconnection facility: where networks physically connect.' }] }, esc);
}
// A cable landing area: the cables that land there (click one to highlight just that cable), exchanges and facilities
// within 50 km, and where the data came from. Landing points are towns; the cable list is approximate unless exact.
function showLanding(hit) {
  const l = (S.infra.landings || [])[hit.i];
  unselect();
  if (!l) return select(null);
  panelView(() => showLanding(hit));
  const rows = landingCables(S.infra, l);
  const near = (list) => nearbyOf(list, l.lon, l.lat, kmBetween, 50, 6);
  const ixs = near(S.infra.ixps), facs = near(S.infra.facilities);
  S.hi = { landing: hit.i, cables: new Set(rows.map((c) => c.name)), all: new Set(rows.map((c) => c.name)) };
  const age = dataAge((S.infra.fetched_at || {}).cables, Date.now() / 1000, 400);
  const exact = rows.some((c) => c.exact);
  $('#panel').hidden = false;
  const cableRows = rows.map((c) => ({ cls: 'go', attrs: ` data-cable="${esc(c.name)}"`,
    cells: [`${esc(c.name)}<div class="note">${esc(cableFacts(c))}</div>`, `<a href="${esc(cableUrl(c.id))}" target="_blank" rel="noopener noreferrer">↗</a>`] }));
  const ixRows = ixs.map(({ i, km }) => ({ cells: [ixLinkHtml(S.infra.ixps[i].name, S.infra.ixps[i].url, esc), `${Math.round(km)} km`] }));
  const facRows = facs.map(({ i, km }) => ({ cls: 'go', attrs: ` data-fac="${i}"`,
    cells: [`${esc(S.infra.facilities[i].name)}<div class="note">${placeLink(S.infra.facilities[i].city, S.infra.facilities[i].cc, [S.infra.facilities[i].lon, S.infra.facilities[i].lat], S.infra.facilities[i].city || '')} · ${S.infra.facilities[i].nets.toLocaleString()} networks</div>`, `${Math.round(km)} km`] }));
  $('#panel-body').innerHTML = panelHtml({
    title: l.name, tag: 'cable landing', at: [l.lon, l.lat],
    sections: [
      rows.length ? { h: `Submarine cables (${rows.length})`, table: { rows: cableRows } } : { note: 'No cable route ends within 5 km of this point.' },
      rows.length ? { note: `${landingNote(rows)}` } : null,
      ixs.length ? { h: 'IXPs', table: { rows: ixRows } } : null,
      facs.length ? { h: 'Facilities', table: { rows: facRows } } : null,
      ixs.length || facs.length ? { note: 'IXPs and facilities within 50 km of the landing town, at PeeringDB’s declared locations.' } : null,
      { kv: [['source', `<a href="${esc(landingUrl(l.id))}" target="_blank" rel="noopener noreferrer">TeleGeography ↗</a>`],
        ['data', `<span class="${age.stale ? 'warn' : ''}">${esc(age.text)}${age.stale ? ' (stale)' : ''}${exact ? ' · per-cable details' : ''}</span>`]] }],
    foot: S.infra.attribution || '' }, esc);
}
function setInfra(v) {
  S.showInfra = v; save('infra', v); $('#infra').classList.toggle('on', v); cableCache.clear(); S.proj.length = 0; updateHint();
}

// What told us where a dot is: a short tag for map labels, a sentence for tooltips.
// [short tag, sentence] for how a host was placed. The sentence is pewpath's own (`how` of its placement fact):
// this page has no wording of its own for it, so the tooltip, the panel and the library never disagree.
const LOC_TAG = { pop: 'PoP', anycast: 'anycast', edge: 'edge', traceroute: 'trace', cloud: 'cloud', registry: 'RDAP', hint: 'hint',
  asn: 'ASN', ix: 'IX', country: '≈country' };
function locTag(h) {
  const g = h.geo || {};
  const tag = h.locBy === 'hostname' ? (g.loc_how?.startsWith('hint') ? 'hint' : 'rDNS')
    : LOC_TAG[h.locBy] || (h.pingBad ? '≈ping' : +g.radius >= 500 || g.lat == null ? '≈country' : 'GeoIP');
  return [tag, h.plHow && h.plHow.length ? h.plHow.join(' · ') : 'not placed yet'];
}

