/* pewpew helpers: places (what may be drawn where, distances, where a hop is and how sure the map is, GeoIP sources and votes, cable landings and exchanges near a point). */
'use strict';

// The exchanges a trace hop tells us about: `lan` = the address is on the exchange's peering LAN (solid),
// `likely` = the two networks meeting here are both members of an exchange near this hop (a hint only).
// `infra` is S.infra, `ixIdx(name)` maps an exchange name to its index, `km(a, b)` is great-circle km.
function hopIxsOf(h, infra, ixIdx, km) {
  const out = [];
  if (h.ix) out.push({ name: h.ix.name, i: ixIdx(h.ix.name), via: 'lan' });
  else if (h.ix_guess && infra && h.geo && h.geo.lat != null) {
    const near = h.ix_guess.map((n) => ixIdx(n)).filter((i) => i !== undefined)
      .map((i) => ({ i, km: km([h.geo.lon, h.geo.lat], [infra.ixps[i].lon, infra.ixps[i].lat]) }))
      .filter((c) => c.km < 400).sort((a, b) => a.km - b.km).slice(0, 2);
    for (const c of near) out.push({ name: infra.ixps[c.i].name, i: c.i, via: 'likely', km: Math.round(c.km) });
  }
  return out;
}

// Cables with an end near a place (cable-geo lines end at landing stations): [[name, km], ...] nearest first.
function cablesNearOf(segs, lon, lat, km, maxKm = 400, n = 12) {
  const best = new Map();
  for (const s of segs) for (const e of [s.a, s.b]) {
    const d = km([lon, lat], e);
    if (d <= maxKm && d < (best.get(s.name) ?? Infinity)) best.set(s.name, d);
  }
  return [...best].sort((a, b) => a[1] - b[1]).slice(0, n);
}

// Router locations from plain GeoIP are a weak hint (often the owner's registered address, or stale): pewpath
// marks every placed hop `geo_conf` "high" (a name, exchange, cloud range or hint chose it) or "low".
const GEO_GUESS_NOTE = 'GeoIP guess: often the owner\u2019s registered address, or stale';
const hopIsGuess = (h) => !!h && h.geo_conf === 'low';
// One dot stands for every router at that spot: it is a guess only when nothing there is confirmed.
const hopDotIsGuess = (routers) => routers.length > 0 && routers.every(hopIsGuess);

// What the GeoIP databases consulted say about each other: `votes` is geo.geo_votes ([{db, lat, lon}, ...]),
// `km(a, b)` great-circle km between [lon, lat] points. '' with fewer than two databases.
function geoVotesNote(votes, km) {
  if (!votes || votes.length < 2) return '';
  let spread = 0;
  for (let i = 0; i < votes.length; i++) for (let j = i + 1; j < votes.length; j++)
    spread = Math.max(spread, km([votes[i].lon, votes[i].lat], [votes[j].lon, votes[j].lat]));
  return spread <= 300 ? `${votes.length} GeoIP databases agree`
    : `${votes.length} GeoIP databases disagree (${Math.round(spread)} km apart): not precise`;
}
// Note for a hop panel/tooltip by confidence; '' when it needs none (high, or unknown).
function geoConfNote(conf) {
  return conf === 'low' ? GEO_GUESS_NOTE
    : conf === 'medium' ? 'GeoIP, corroborated by other databases or same-network hops; no hostname evidence' : '';
}
// The badge under a hop's place, saying what decided it: {text, title, cls} or null when it needs none. A place a site rule
// chose (a network's interconnect metros: the path and the ping, not a lookup) is labelled as that, not as GeoIP, although its
// record started as a GeoIP one.
const PROBABLE_NOTE = 'unannounced address: probable metro area, not a precise location';
const hopProbable = (h) => !!(h && h.place && h.place.value && h.place.value.probable);
// The place text of a hop: the city, or for an unannounced address only "probably <city> area" (never a precise city).
function hopWhere(h) {
  const g = (h && h.geo) || {};
  if (hopProbable(h) && g.city) return `probably ${g.city} area`;
  return placeText(g.city, g.cc, regionOf(g.city, g.cc, [g.lon, g.lat]));
}
// The same with the city as a place link; "probably ... area" stays outside the link.
function hopWhereHtml(h, esc) {
  const g = (h && h.geo) || {}, ll = [g.lon, g.lat];
  if (hopProbable(h) && g.city) return `probably ${placeLinkHtml(g.city, g.cc, ll, esc, g.city)} area`;
  return placeLinkHtml(g.city, g.cc, ll, esc);
}
function hopSourceBadge(h) {   // two tags only: a guess, or just the probable area; how the place was chosen is in the title
  const note = geoConfNote(h && h.geo_conf);
  if (!note) return null;
  const how = (h.place && h.place.how) || [];
  if (hopProbable(h)) return { text: 'probable area', title: `${PROBABLE_NOTE} (${how.join('; ')})`, cls: 'geo-guess' };
  const rule = h.place && h.place.value && h.place.value.via === 'asn';
  return { text: 'guess', title: rule ? how.join('; ') || 'placed by a rule for this network\u2019s sites' : note, cls: 'geo-guess' };
}
// Note for the dot standing for these routers: the weakest case that holds for all of them ('' if any is high).
function hopDotNote(routers) {
  if (routers.length && routers.every(hopProbable)) return PROBABLE_NOTE;
  if (hopDotIsGuess(routers)) return geoConfNote('low');
  return routers.length && routers.every((r) => r.geo_conf === 'low' || r.geo_conf === 'medium') ? geoConfNote('medium') : '';
}
// A dot's note as the short tag a pane shows, the whole sentence in its title; null when there is no note.
const dotNoteTag = (note) => (note ? { text: note === PROBABLE_NOTE ? 'probable area' : 'guess', title: note } : null);
// Query suffix with the user's own home, for the server's round-trip-time bound on each hop. A guessed home
// (timezone, server's guess) is never sent: it would wrongly reject good hops.
const homeQuery = (homeSet, home) => homeSet && home ? `&lat=${home[1]}&lon=${home[0]}` : '';

// ---- cable landing areas (from /api/infra: landings [{id, name, lon, lat, cables: [ci]}], cable_info [{id, name, rfs, len, owners, ...}])
// A landing is a TOWN (TeleGeography's landing point), not a station building. Which cables land there is an approximation
// (a cable route's end near the point) unless the cable's info says `exact`.
const LANDING_MIN_K = 2.5;   // below this zoom the landing markers would only clutter the map
const landingVisible = (k) => k >= LANDING_MIN_K;
// Half-diagonal in px of a landing diamond at zoom k, before dividing by zs(k): small, a little larger when zoomed in.
const landingRadius = (k) => (k < 6 ? 2.6 : 3.4);
const cableUrl = (id) => `https://www.submarinecablemap.com/submarine-cable/${encodeURIComponent(id)}`;
const landingUrl = (id) => `https://www.submarinecablemap.com/landing-point/${encodeURIComponent(id)}`;
// The cables that land at a landing, as rows for the panel (newest RFS first, planned ones last, then by name).
function landingCables(infra, landing) {
  const rows = (landing.cables || []).map((ci) => infra.cable_info[ci]).filter(Boolean);
  return rows.slice().sort((a, b) => (a.planned ? 1 : 0) - (b.planned ? 1 : 0) || (b.rfs || 0) - (a.rfs || 0) || a.name.localeCompare(b.name));
}
// "RFS 2018 · 6,605 km · Meta, Microsoft" (what the source gave: nothing at all without cable details).
function cableFacts(c) {
  return [c.planned ? 'planned' : '', c.rfs ? 'RFS ' + c.rfs : '', c.len ? c.len.toLocaleString('en-US') + ' km' : '', c.owners || '']
    .filter(Boolean).join(' · ');
}
// Items of `list` ({lon, lat}) within maxKm of a place, nearest first: [{i, km}, ...]. `km(a, b)` is great-circle km.
function nearbyOf(list, lon, lat, km, maxKm = 50, n = 8) {
  const out = [];
  list.forEach((x, i) => { const d = km([lon, lat], [x.lon, x.lat]); if (d <= maxKm) out.push({ i, km: d }); });
  return out.sort((a, b) => a.km - b.km).slice(0, n);
}
// The note under a landing's cable list: says plainly that the link is a guess unless every listed cable is exact.
function landingNote(rows, matchKm = 5) {
  const guess = rows.some((c) => !c.exact);
  return guess ? `Approximate: cables whose route ends within ${matchKm} km. --cable-details gives TeleGeography\u2019s exact list.`
    : 'Landing list from TeleGeography\u2019s per-cable data.';
}

// A polygon wound the wrong way means "everything except this shape" to d3, and fills the whole map with land colour.
// Some 10m world-atlas countries (the Maldives: a MultiPolygon of atolls) mix right and wrong windings, so test each
// polygon on its own. `area` is d3.geoArea (steradians) on a Polygon geometry: more than a hemisphere (2*pi) means
// the rings are inside out, so reverse them. Returns the feature unchanged when nothing needs it.
function unflipFeature(f, area) {
  const g = f.geometry;
  if (!g || (g.type !== 'Polygon' && g.type !== 'MultiPolygon')) return f;
  let changed = false;
  const fix = (rings) => {
    if (area({ type: 'Polygon', coordinates: rings }) <= 2 * Math.PI) return rings;
    changed = true;
    return rings.map((r) => r.slice().reverse());
  };
  const coords = g.type === 'Polygon' ? fix(g.coordinates) : g.coordinates.map(fix);
  return changed ? { ...f, geometry: { type: g.type, coordinates: coords } } : f;
}

// "40.74, -74.17" (latitude, longitude) for a [lon, lat] point: the one coordinate format every panel uses.
function coordsHtml(ll) {
  if (!ll || ll[0] == null || ll[1] == null || Number.isNaN(+ll[0]) || Number.isNaN(+ll[1])) return '';
  return `<div class="sub coords" title="latitude, longitude">${(+ll[1]).toFixed(2)}, ${(+ll[0]).toFixed(2)}</div>`;
}
// Which geo source produced a location, from the server's fields (geo_src_name, geo_src_kind 'live' | 'cached-live' | 'file',
// geo_src_age in seconds, geo_votes [{source, kind, age, lat, lon, city, radius, chosen}]), found on a host, a hop or its geo.
// null when the server did not say.
function geoSrcOf(x) {
  const g = (x && x.geo) || {}, pick = (k) => (x && x[k] != null ? x[k] : g[k]);
  const name = pick('geo_src_name');
  return name ? { name: String(name), kind: pick('geo_src_kind') || '', age: pick('geo_src_age'), votes: pick('geo_votes') || [] } : null;
}
// The source line: {text: "IPinfo API \u00b7 live \u00b7 2d ago" | "GeoLite2-City \u00b7 built 14 months ago", tone: 'stale' | 'ok'}; a database file
// older than a year is stale. An unknown kind is just the name.
function geoSourceInfo(s) {
  const when = s.kind === 'file' ? builtAgo(s.age) : s.age != null ? agoShort(s.age) : '';
  const kind = { live: 'live', 'cached-live': 'cached' }[s.kind] || '';
  return { text: [s.name, kind, when].filter(Boolean).join(' \u00b7 '), tone: s.kind === 'file' && s.age != null && s.age > 365 * 86400 ? 'stale' : 'ok' };
}
// How one vote's answer is dated: "live, 2d" (an API answer just fetched), "cached, 3h", "built 14 months ago" (a database file).
function voteWhen(v) {
  if (v.kind === 'file') return builtAgo(v.age);
  const a = v.age != null ? agoShort(v.age).replace(' ago', '') : '';
  return [{ live: 'live', 'cached-live': 'cached' }[v.kind] || '', a].filter(Boolean).join(', ');
}
// Every source's vote, the chosen one first, then by distance from the chosen fix: [{source, when, city, cc, lat, lon, radius, km, chosen}].
// km(a, b) is great-circle km (0 for the chosen one). Points that are not real places (the placeholder, 0,0) keep no distance.
function geoVoteRows(votes, km) {
  const chosen = (votes || []).find((v) => v.chosen) || null, first = chosen || (votes || [])[0] || null;
  return (votes || []).map((v) => ({ source: String(v.source || v.label || v.db || '?'), shortName: shortSource(v), when: voteWhen(v), city: v.city || '', cc: v.cc || '', lat: v.lat, lon: v.lon,
    radius: v.radius === '' || v.radius == null ? null : +v.radius, assumed: !!v.radius_assumed, chosen: v === chosen,
    km: first && v !== first && v.lat != null && first.lat != null ? Math.round(km([first.lon, first.lat], [v.lon, v.lat])) : 0 }))
    .sort((a, b) => (b.chosen - a.chosen) || a.km - b.km);
}
// How far apart the sources are: the greatest distance between any two votes, in km (0 with fewer than two).
function geoSpread(votes, km) {
  let m = 0; const v = (votes || []).filter((x) => x.lat != null);
  for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) m = Math.max(m, km([v[i].lon, v[i].lat], [v[j].lon, v[j].lat]));
  return Math.round(m);
}
const GEO_AGREE_KM = 300;   // the same as AGREE_KM in geo.py: closer than this the sources agree
// A source's name for a table cell: "GeoLite2 City" for GeoLite2-City.mmdb, "IPinfo API \u00b7 live" for the API answer, a file's name otherwise.
function shortSource(v) {
  const name = String(v.source || v.label || v.db || '?').replace(/\.mmdb$/i, '').replace(/[-_]+/g, ' ').trim();
  return v.kind === 'live' || v.kind === 'cached-live' ? `${name} \u00b7 ${v.kind === 'live' ? 'live' : 'cached'}` : name;
}
// One-line summary for the GeoIP header, readable while it is closed: "2 sources \u00b7 agree", "disagree by 2,113 km", "IPinfo API".
function geoSummary(s, votes, km) {
  const n = (votes || []).filter((v) => v.lat != null).length, spread = geoSpread(votes, km);
  if (n > 1) return spread > GEO_AGREE_KM ? { text: `${n} sources \u00b7 disagree by ${spread.toLocaleString('en-US')} km`, caution: true } : { text: `${n} sources \u00b7 agree`, caution: false };
  const info = s ? geoSourceInfo(s) : null;
  return { text: n === 1 && votes[0] ? shortSource(votes[0]) : info ? info.text : '', caution: !!info && info.tone === 'stale' };
}
// The GeoIP section: a collapsible block (closed unless `open`), its summary the source count and whether they agree, then the
// location source line, a table with one row per source (Source, Place, Fix, Radius, \u0394 from the used fix), a caution line when they
// disagree by more than 300 km, and what finally placed the host. '' when the server gave no source and no votes. x: a host, hop or
// geo; all text escaped. The <details> carries data-sect="geoip" so the page can remember whether the user opened it.
function geoSourceHtml(x, km, esc, open = false) {
  const s = geoSrcOf(x), g = (x && x.geo) || {}, votes = (x && x.geo_votes) || g.geo_votes || [];
  if (!s && !votes.length) return '';
  const info = s ? geoSourceInfo(s) : null, rows = geoVoteRows(votes, km), spread = geoSpread(votes, km), far = spread > GEO_AGREE_KM, sum = geoSummary(s, votes, km);
  const stale = info && info.tone === 'stale' ? ' <span class="tag geo-guess" title="a database file this old can be wrong about where networks are now">old database</span>' : '';
  const num = (c) => `<td class="num">${c}</td>`;
  const body = rows.length ? '<table class="hops geo-tbl"><tr><th>Source</th><th>Place</th><th>Fix</th><th>Radius</th><th title="distance from the fix that was used, in km">\u0394 used</th></tr>' +
    rows.map((r) => `<tr class="${r.chosen ? 'geo-used' : r.km > GEO_AGREE_KM ? 'geo-far' : ''}"><td title="${esc(r.when)}">${esc(r.shortName)}${r.when ? `<div class="note">${esc(r.when)}</div>` : ''}</td>` +
      `<td>${r.lat == null ? '<span class="note">no answer</span>' : placeLinkHtml(r.city, r.cc, [r.lon, r.lat], esc)}</td>` +
      num(r.lat != null ? esc(r.lat.toFixed(2) + ', ' + r.lon.toFixed(2)) : '') + num(r.radius != null ? esc(r.radius + ' km') + (r.assumed ? ' <span class="note" title="IPinfo gives no radius; this is our default for a city-level fix">assumed</span>' : '') : '') +
      num(r.chosen ? 'used' : r.lat != null ? esc(r.km.toLocaleString('en-US') + ' km') : '') + '</tr>').join('') + '</table>' : '';
  const src = s ? `<div class="note">location source: ${esc(info.text)}${stale}</div>` : '';
  const warn = far ? `<div class="note guess">databases disagree by ${esc(spread.toLocaleString('en-US'))} km</div>` : '';
  const ruled = s && s.kind === 'rule', final = s ? `<div class="note">placed by ${esc(s.name)}${ruled && rows.length ? ': the databases above were ignored' : ''}</div>` : '';
  return `<details class="geo-sect" data-sect="geoip"${open ? ' open' : ''}><summary><b>GeoIP</b> <span class="note${sum.caution ? ' guess' : ''}">${esc(sum.text)}</span></summary>${src}${body}${warn}${final}</details>`;
}
// A placement sentence boiled down to its source, for a crowded line: "name: New York (hint: Hurricane Electric site code)"
// is "hint", "name: Frankfurt (IATA code)" is "IATA code", "GeoIP: ..." is "GeoIP", "IX: ..." is "exchange".
function locSource(how) {
  const s = String(how || '');
  const m = /^name: .*\((.*)\)$/.exec(s);
  if (m) return m[1].startsWith('hint') ? 'hint' : m[1];
  if (/^GeoIP/.test(s)) return 'GeoIP';
  const by = /^record placed by (.+)$/.exec(s);
  if (by) return by[1] === 'geoip' ? 'GeoIP' : by[1];
  if (/^IX/.test(s)) return 'exchange';
  if (/^registry/i.test(s)) return 'registry';
  return s.split(/[:(]/)[0].trim() || 'unplaced';
}
// A city's airport codes as badge text: [IATA, ICAO] with the empty ones left out. city: an /api/cities row [name, lon, lat, iata, icao].
const airportCodes = (city) => (city ? [city[3], city[4]].filter(Boolean) : []);
// ---- observed backbone routes: edges inferred from saved traceroutes (not physical fibre paths)
const llKey = (ll) => (+ll[0]).toFixed(1) + ',' + (+ll[1]).toFixed(1);
// Great-circle midpoint of two [lon, lat] points (pure; the map's own interpolation gives the same spot).
function greatCircleMid(a, b) {
  const r = Math.PI / 180, vec = ([lo, la]) => [Math.cos(la * r) * Math.cos(lo * r), Math.cos(la * r) * Math.sin(lo * r), Math.sin(la * r)];
  const p = vec(a), q = vec(b), m = [p[0] + q[0], p[1] + q[1], p[2] + q[2]], n = Math.hypot(m[0], m[1], m[2]);
  if (n < 1e-9) return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];   // antipodal: any point on the circle will do
  return [Math.atan2(m[1], m[0]) / r, Math.asin(Math.max(-1, Math.min(1, m[2] / n))) / r];
}
// ---- where a thing may be drawn. A host with no known place sits at UNLOCATED (a spot in the south Pacific) only so that it has
// coordinates; it must never be drawn, hit-tested, linked, pinged or animated. isDrawable(ll) is false for no coordinates and for
// that placeholder (or anything within half a degree of it), isPlaced(h) for a host that is not marked unknown and has a drawable ll.
const UNLOCATED = [-128, -52];
const nearLL = (ll, at) => Math.abs(ll[0] - at[0]) < 0.5 && Math.abs(ll[1] - at[1]) < 0.5;
const isDrawable = (ll) => Array.isArray(ll) && Number.isFinite(ll[0]) && Number.isFinite(ll[1]) && !nearLL(ll, UNLOCATED) && !nearLL(ll, [0, 0]);   // [0, 0] is what a missing coordinate becomes
// A fading packet must not stop over open water: cut its path back to the last point on land (onLand(ll) says so). null when no
// point past home is on land. pts[0] is home.
function trimToLand(pts, onLand) {
  let last = -1;
  for (let i = 1; i < pts.length; i++) if (onLand(pts[i])) last = i;
  return last < 1 ? null : pts.slice(0, last + 1);
}
const isPlaced = (h) => !!h && !h.unknown && isDrawable(h.ll);
// Fog: where a saved route has hops that did not reply (or whose place is unknown) between two placed ones, or a missing tail up to
// the destination, the line there is only a bridge. How much of it is fog depends on what is known:
//   - a middle gap: the whole segment between the two placed dots is the missing part; its density grows with the hops missing there;
//   - a tail: many traces never finish (every hop past some point is blank), so the hop count says little. When the destination's own
//     round-trip time and the last placed hop's are known, the extra time bounds how far the unseen part can reach (light in fibre:
//     FIBRE_KM_PER_RTT_MS, pewpath's FIBER_KM_PER_MS of 200 one way over half a round trip), and that share of the great-circle line
//     from the last placed hop is fog; the rest is only a faint dashed bridge. Without a direct time it falls back to the hop count,
//     fainter, because that is a guess. When the host's hop count is estimated from the TTL of its packets (est, hopest.py) that comes first:
//     the hops between the last answer and the estimate are the unseen share, and the round trip is the fallback.
const FIBRE_KM_PER_RTT_MS = 100;
const kmLL = (a, b) => { const r = Math.PI / 180, dl = (b[0] - a[0]) * r, dp = (b[1] - a[1]) * r, x = Math.sin(dp / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dl / 2) ** 2; return 12742 * Math.asin(Math.min(1, Math.sqrt(x))); };

if (typeof module !== 'undefined') Object.assign(module.exports, { hopIxsOf, cablesNearOf, GEO_GUESS_NOTE, hopIsGuess, hopDotIsGuess, geoVotesNote, geoConfNote, PROBABLE_NOTE, hopProbable, hopWhere, hopWhereHtml, hopSourceBadge, hopDotNote, dotNoteTag, homeQuery, LANDING_MIN_K, landingVisible, landingRadius, cableUrl, landingUrl, landingCables, cableFacts, nearbyOf, landingNote, unflipFeature, coordsHtml, geoSrcOf, geoSourceInfo, voteWhen, geoVoteRows, geoSpread, GEO_AGREE_KM, shortSource, geoSummary, geoSourceHtml, locSource, airportCodes, greatCircleMid, UNLOCATED, nearLL, isDrawable, trimToLand, isPlaced, FIBRE_KM_PER_RTT_MS, kmLL });
