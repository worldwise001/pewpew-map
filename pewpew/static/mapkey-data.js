'use strict';
/* pewpew: what the viewport's marks mean, as data for the settings page's Map key tab (pure: no DOM, no page state). js/mapkey.js
   draws it. Colours the renderer keeps in a constant (MODES, KIND_COLOR, ISP_COLOR, HEALTH_COLORS, SELECTED_ROUTE_COLOR) are passed in;
   the others are named in MK_INK with the file that draws them, and tests/js/mapkey.test.js fails when they drift. */

// name: [palette name (lib-colors.js), file under pewpew/static that draws it]
const MK_PAL = typeof PAL !== 'undefined' ? PAL : require('./lib-colors.js').PAL;
const MK_INK = {
  host: ['rose', 'js/render-core.js'], home: ['blue', 'js/render-hosts.js'], hop: ['neutral', 'js/render-hosts.js'],
  route: ['teal', 'js/render-routes.js'], fog: ['neutral', 'js/render-routes.js'], error: ['red', 'js/render-home.js'],
  cable: ['blue', 'js/infra.js'], landing: ['tan', 'js/infra.js'], ix: ['tan', 'js/infra.js'], facility: ['tan', 'js/infra.js'],
  pulse: ['teal', 'js/view-trace.js'], bps: ['blue', 'js/view-machine.js'], pps: ['green', 'js/view-machine.js'],
  sent: ['blue', 'css/machine.css'], recv: ['green', 'css/machine.css'], enc: ['green', 'css/machine.css'], plain: ['amber', 'css/machine.css'],
};

// the location marks tooltips and panes use (placeMark, lib-trace.js)
const MK_MARKS = typeof placeMark !== 'undefined' ? placeMark.all : require('./lib.js').placeMark.all;

const mkEsc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---- swatches: small inline SVG (viewBox 48x18) or the page's own chip classes. spec: {t, ...}. `id` makes gradient names unique.
function mkSvg(body) { return `<svg viewBox="0 0 48 18" width="48" height="18" aria-hidden="true" focusable="false">${body}</svg>`; }
const mkCircle = (x, y, r, fill, extra = '') => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"${extra}/>`;
const mkRing = (x, y, r, color, w = 1.2, extra = '') => mkCircle(x, y, r, 'none', ` stroke="${color}" stroke-width="${w}"${extra}`);
const mkLine = (x0, x1, color, w = 1.5, extra = '') => `<line x1="${x0}" y1="9" x2="${x1}" y2="9" stroke="${color}" stroke-width="${w}"${extra}/>`;
const mkText = (x, y, text, color, size = 10) => `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" text-anchor="middle">${mkEsc(text)}</text>`;
const MK_SHAPES = {
  // r: radius; hollow; ring: 'sel' (rotating dashed, css/settings.css) | 'home' | 'dash'; glyph: drawn inside a dark disc
  dot: ({ c, r = 4, hollow, ring, selColor, glyph }) => mkSvg(
    (glyph ? mkCircle(24, 9, r, '#0a1222', ` stroke="${c}" stroke-width="1.6"`) + mkText(24, 12.5, glyph, c)
      : hollow ? mkRing(24, 9, r, c, 1.4) : mkCircle(24, 9, r, c)) +
    (ring === 'sel' ? mkRing(24, 9, r + 3.5, selColor, 1.8, ' stroke-dasharray="4 3" class="mkspin"') : '') +
    (ring === 'home' ? mkRing(24, 9, r + 4.5, c, 1, ' opacity=".5"') : '') +
    (ring === 'dash' ? mkRing(24, 9, r + 3, c, 1.2, ' stroke-dasharray="2 2"') : '')),
  line: ({ c, w = 1.5, dash, op = 1 }) => mkSvg(mkLine(3, 45, c, w, `${dash ? ` stroke-dasharray="${dash}"` : ''} opacity="${op}"`)),
  packet: ({ c }) => mkSvg(mkLine(6, 34, c, 2.4, ' opacity=".75"') + mkCircle(35, 9, 2.4, '#fff')),
  burst: ({ c, r = 7 }) => mkSvg(mkRing(24, 9, r, c, 1.6) + mkCircle(24, 9, 2, c)),
  pulse: ({ c }) => mkSvg(mkRing(24, 9, 3, c, 1.4) + mkRing(24, 9, 6, c, 1.2, ' opacity=".6"') + mkRing(24, 9, 8.5, c, 1, ' opacity=".3"')),
  // the line fading into a soft grey band and back out
  fog: ({ c, line }, id) => mkSvg(`<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="3" y1="0" x2="45" y2="0"><stop offset="0" stop-color="${c}" stop-opacity="0"/>` +
    `<stop offset=".3" stop-color="${c}" stop-opacity=".55"/><stop offset=".7" stop-color="${c}" stop-opacity=".55"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs>` +
    `<rect x="3" y="5" width="42" height="8" rx="4" fill="url(#${id})"/>` + mkLine(1, 8, line, 1.2) + mkLine(40, 47, line, 1.2)),
  text: ({ c, s }) => mkSvg(mkText(24, 13, s, c, 11)),
  // a symbol that means something by itself: named for a screen reader and on hover
  mark: ({ c, s, label }) => `<svg viewBox="0 0 48 18" width="48" height="18" role="img" aria-label="${mkEsc(label)}"><title>${mkEsc(label)}</title>${mkText(24, 13, s, c, 12)}</svg>`,
  square: ({ c, w = 8, h = 8 }) => mkSvg(`<rect x="${24 - w / 2}" y="${9 - h / 2}" width="${w}" height="${h}" fill="${c}"/>`),
  split: ({ a, b, share = 0.65 }) => mkSvg(`<rect x="4" y="5" width="40" height="8" rx="4" fill="${b}"/><rect x="4" y="5" width="${40 * share}" height="8" rx="4" fill="${a}"/>`),
};
const mkSwatch = (spec, id) => MK_SHAPES[spec.t](spec, id);

// ---- the content: what a reader needs to read the picture, one short line each. Everything else is on hover or in the panes.
// c: {selected, modes: MODES, kind: KIND_COLOR, isp: ISP_COLOR, health: HEALTH_COLORS}
// A section: {id, title, groups: [{title, items: [[swatch spec, term, one short line]]}]}.
function mapKeySections(c) {
  const ink = Object.fromEntries(Object.entries(MK_INK).map(([k, v]) => [k, MK_PAL[v[0]]]));
  const dot = (col, o) => ({ t: 'dot', c: col, ...o }), line = (col, o) => ({ t: 'line', c: col, ...o });
  const packet = { t: 'packet', c: c.modes.app.classes.tls[0] };
  const mark = (s) => ({ t: 'text', c: ink.hop, s });
  const selected = (col) => [dot(col, { ring: 'sel', selColor: c.selected }), 'Rotating ring', 'Selected.'];
  return [
    { id: 'map', title: 'Globe and flat map', groups: [
      { title: 'Dots', items: [
        [dot(ink.host), 'Host', 'Bigger = more traffic.'],
        [dot(ink.host, { hollow: true }), 'Hollow', 'Location is a guess.'],
        [dot(ink.hop), 'Router hop', 'On a traced route.'],
        [dot(ink.home, { ring: 'home' }), 'Home', 'Your location.'],
        selected(ink.host),
      ] },
      { title: 'Location marks', items: MK_MARKS.map((m) => [{ t: 'mark', c: ink.hop, s: m.symbol, label: m.label }, m.label[0].toUpperCase() + m.label.slice(1), m.explanation]) },
      { title: 'Lines', items: [
        [line(ink.route, { op: 0.5 }), 'Traced route', 'From a saved traceroute.'],
        [packet, 'Traffic', 'Colour: the legend, bottom left.'],
        [line(c.selected, { w: 2.4 }), 'Selected', 'The route you are looking at.'],
        [{ t: 'fog', c: ink.fog, line: ink.route }, 'Fog', 'Hops did not reply. Wider = more traffic.'],
        [line(ink.route, { dash: '4 3' }), 'Dashed', 'Path is a guess.'],
        [{ t: 'burst', c: ink.error }, 'Red burst', 'Network error.'],
      ] },
    ] },
    { id: 'home', title: 'Home (LAN) graph', groups: [
      { title: 'Nodes', items: [
        [dot(c.kind.self, { glyph: ' ', r: 7 }), 'This machine', 'The capture host.'],
        [dot(c.kind.gateway, { glyph: ' ', r: 7 }), 'Router', 'Your default gateway.'],
        [dot(c.kind.local, { glyph: ' ', r: 5 }), 'LAN device', 'Dims when idle.'],
        [dot(c.isp.wan, { glyph: '⌂', ring: 'dash', r: 6 }), 'WAN', 'Your side of the uplink.'],
        [dot(c.isp.router, { glyph: ' ', r: 5 }), 'ISP router', 'From saved traceroutes.'],
        [dot(c.isp.exit, { glyph: '☁', r: 7 }), 'Network', 'First one past your ISP.'],
        selected(c.kind.local),
      ] },
      { title: 'Links', items: [
        [packet, 'Traffic', 'Wider = more.'],
        [line(c.selected, { w: 2.5 }), 'Selected', 'The link you are looking at.'],
      ] },
    ] },
    { id: 'trace', title: 'Trace tool', groups: [
      { title: 'Globe', items: [
        [dot(c.kind.self), 'Home', 'Where the trace starts.'],
        [dot(c.selected), 'Hop', 'Labelled with its TTL.'],
        [dot(c.selected, { hollow: true }), 'Hollow hop', 'Location is a guess.'],
        [line(c.selected, { w: 2 }), 'Path', 'To the target.'],
        [{ t: 'fog', c: ink.fog, line: c.selected }, 'Fog', 'Hops did not reply.'],
        [{ t: 'pulse', c: ink.pulse }, 'Pulse', 'A ping reply from that hop.'],
        selected(c.selected),
      ] },
    ] },
    { id: 'machine', title: 'This machine', groups: [
      { title: 'Charts and bars', items: [
        [line(ink.bps, { w: 2 }), 'Throughput', 'Last 15 minutes.'],
        [line(ink.pps, { w: 2 }), 'Packets/s', 'Last 15 minutes.'],
        [{ t: 'split', a: ink.sent, b: ink.recv }, 'Top talker bar', 'Sent (blue), received (green).'],
        [{ t: 'split', a: ink.enc, b: ink.plain }, 'Encrypted vs plain', 'Share of bytes.'],
        [{ t: 'split', a: c.health.err, b: c.health.warn, share: 0.35 }, 'Health', 'Errors and warnings.'],
      ] },
    ] },
    { id: 'layers', title: 'Layers (cables, IXPs, links)', groups: [
      { title: 'Off by default', items: [
        [line(ink.cable, { w: 1, dash: '4 3', op: 0.6 }), 'Submarine cable (n)', 'Route approximate.'],
        [dot(ink.landing, { r: 3 }), 'Cable landing (n)', 'Shown when zoomed in.'],
        [dot(ink.ix, { r: 5 }), 'IXP (n)', 'Internet exchange.'],
        [{ t: 'square', c: ink.facility, w: 7, h: 7 }, 'Facility (n)', 'Interconnection datacenter.'],
        [line(ink.hop, { w: 2.5, dash: '5 4', op: 0.7 }), 'Seen link (b)', 'Between hops on traced routes. Inferred, not fibre.'],
      ] },
    ] },
    // What the map concludes from reply times (lib-geo.js FIBRE_KM_PER_RTT_MS, lib-routes.js segmentFloor, lib-fog.js fogSpan,
    // pewpath's ping_rules_out, drop_impossible_geo, drop_backtracking_geo and, from 0.5.0, its site rules).
    { id: 'timing', title: 'Timing (reply times and distance)', groups: [
      { title: 'Assumed', items: [
        [mark('200'), 'Light in fibre only', '200 km per ms one way, 100 per ms of round trip, over the straight great-circle line.'],
        [mark('max'), 'A bound, not a measure', 'A reply time caps how far something can be. It does not say how far it is.'],
      ] },
      { title: 'Used for', items: [
        [mark('Δ'), 'Segment warning', 'A reply-time step over 1 ms under the fibre minimum is flagged in the segment pane.'],
        [mark('✕'), 'Ruling out a place', 'Too far for its reply time (past 100 km slack and its error radius): not drawn there.'],
        [mark('0.6×'), 'GeoIP backtrack', 'A GeoIP hop 1,000+ km on that replies too soon (0.6× fibre, 25 ms jitter) is unplaced.'],
        [{ t: 'fog', c: ink.fog, line: ink.route }, 'Foggy tail', 'With no hop-count estimate, the extra reply time sets how much of the end is fog.'],
        [mark('1.5×'), 'Farther site', 'pewpath 0.5.0+ only: needs a reply time of 1.5× the straight-line fibre minimum.'],
      ] },
      { title: 'Ignored', items: [
        [mark('–'), 'Longer real paths', 'Fibre does not run straight, on land or under the sea.'],
        [mark('–'), 'Router and queue delay', 'Adds time. Some routers also answer late.'],
        [mark('–'), 'Return path', 'The reply may come back another way.'],
        [mark('–'), 'Cable types, copper', 'Not modelled: no separate speed for submarine, land fibre or copper.'],
        [mark('–'), 'Microwave, air', 'Not modelled: about 300 km per ms, so it can beat the fibre bound.'],
        [mark('–'), 'Satellite', 'Not modelled: adds a large delay.'],
      ] },
    ] },
  ];
}
// The section for what is on screen.
const mapKeySection = (view, traceOn) => (traceOn ? 'trace' : view === 'home' ? 'home' : view === 'machine' ? 'machine' : 'map');

if (typeof module !== 'undefined') module.exports = { MK_INK, mapKeySections, mapKeySection, mkSwatch };
