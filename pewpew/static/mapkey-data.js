'use strict';
/* pewpew: what the viewport's marks mean, as data for the settings page's Map key tab (pure: no DOM, no page state). js/mapkey.js
   draws it. Colours the renderer keeps in a constant (MODES, KIND_COLOR, ISP_COLOR, HEALTH_COLORS, SELECTED_ROUTE_COLOR) are passed in;
   colours it writes inline are copied into MK_INK with the file that draws them, and tests/js/mapkey.test.js fails when they drift. */

// name: [colour, file under pewpew/static that draws it]
const MK_INK = {
  host: ['#f43f5e', 'js/render-core.js'], nogeo: ['#94a3b8', 'js/render-core.js'], home: ['#38bdf8', 'js/render-hosts.js'],
  hop: ['#cbd5e1', 'js/render-hosts.js'], hub: ['#94a3b8', 'js/infra.js'], name: ['#fda4af', 'js/render-hosts.js'], city: ['#e2e8f0', 'js/render-hosts.js'],
  route: ['#5eead4', 'js/render-routes.js'], fog: ['#cbd5e1', 'js/render-routes.js'], stretch: ['#a7f3d0', 'js/render-routes.js'],
  fow: ['rgb(108,124,162)', 'js/fog-of-war.js'], error: ['#ef4444', 'js/render-home.js'], ping: ['rgb(250,204,21)', 'js/infra.js'],
  cable: ['#38bdf8', 'js/infra.js'], landing: ['#22d3ee', 'js/infra.js'], ix: ['#fbbf24', 'js/infra.js'], facility: ['#a78bfa', 'js/infra.js'],
  structural: ['#22d3ee', 'js/render-home.js'], wanlink: ['#38bdf8', 'js/render-home.js'], pulse: ['#5eead4', 'js/view-trace.js'],
  bps: ['#38bdf8', 'js/view-machine.js'], pps: ['#34d399', 'js/view-machine.js'], sent: ['#38bdf8', 'css/machine.css'], recv: ['#3b2a55', 'css/machine.css'],
  enc: ['#34d399', 'css/machine.css'], plain: ['#f97316', 'css/machine.css'],
};
const MK_ASN = [17, 4242];   // two invented AS numbers: their hues stand for "coloured by network"

const mkEsc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---- swatches: small inline SVG (viewBox 48x18) or the page's own chip classes. spec: {t, ...}. `id` makes gradient names unique.
function mkSvg(body) { return `<svg viewBox="0 0 48 18" width="48" height="18" aria-hidden="true" focusable="false">${body}</svg>`; }
const mkCircle = (x, y, r, fill, extra = '') => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"${extra}/>`;
const mkRing = (x, y, r, color, w = 1.2, extra = '') => mkCircle(x, y, r, 'none', ` stroke="${color}" stroke-width="${w}"${extra}`);
const mkLine = (x0, x1, color, w = 1.5, extra = '') => `<line x1="${x0}" y1="9" x2="${x1}" y2="9" stroke="${color}" stroke-width="${w}"${extra}/>`;
const mkText = (x, y, text, color, size = 10) => `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" text-anchor="middle">${mkEsc(text)}</text>`;
const MK_SHAPES = {
  // r: radius; hollow; halo: traffic glow; ring: 'sel' | 'hover' | 'home' | 'dash'; op: opacity; glyph: drawn inside a dark disc
  dot: ({ c, r = 4, hollow, halo, ring, op = 1, glyph }) => mkSvg(
    (halo ? mkCircle(24, 9, r * 2.1, c, ' opacity=".3"') : '') +
    (ring === 'hover' ? mkCircle(24, 9, r + 5, '#fff', ' opacity=".16"') + mkRing(24, 9, r + 3.5, '#fff', 1.8) : '') +
    (glyph ? mkCircle(24, 9, r, '#0a1222', ` stroke="${c}" stroke-width="1.6"`) + mkText(24, 12.5, glyph, c)
      : hollow ? mkRing(24, 9, r, c, 1.4, ` opacity="${op}"`) : mkCircle(24, 9, r, c, ` opacity="${op}"`)) +
    (ring === 'sel' ? mkRing(24, 9, r + 3.5, '#fff') : '') +
    (ring === 'home' ? mkRing(24, 9, r + 4.5, c, 1, ' opacity=".5"') : '') +
    (ring === 'dash' ? mkRing(24, 9, r + 3, c, 1.2, ' stroke-dasharray="2 2"') : '')),
  sizes: ({ c }) => mkSvg(mkCircle(10, 9, 2, c) + mkCircle(22, 9, 4, c) + mkCircle(38, 9, 6.5, c)),
  line: ({ c, w = 1.5, dash, op = 1, arrow }) => mkSvg(mkLine(3, 45, c, w, `${dash ? ` stroke-dasharray="${dash}"` : ''} opacity="${op}"`) +
    (arrow ? `<path d="M29 9L21 4.5V13.5Z" fill="${c}"/>` : '')),
  packet: ({ c, dash, head = '#fff' }) => mkSvg(mkLine(6, 34, c, 2.4, dash ? ' stroke-dasharray="3 3"' : ' opacity=".75"') + mkCircle(35, 9, 2.4, head)),
  burst: ({ c, r = 7 }) => mkSvg(mkRing(24, 9, r, c, 1.6) + mkCircle(24, 9, 2, c)),
  pulse: ({ c }) => mkSvg(mkRing(24, 9, 3, c, 1.4) + mkRing(24, 9, 6, c, 1.2, ' opacity=".6"') + mkRing(24, 9, 8.5, c, 1, ' opacity=".3"')),
  // the line fading into a soft grey band and back out; wide: the band's width; tail: fog over the first part, then a dashed bridge
  fog: ({ c, line, wide = 8, tail }, id) => {
    const end = tail ? 28 : 45;
    return mkSvg(`<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="3" y1="0" x2="${end}" y2="0"><stop offset="0" stop-color="${c}" stop-opacity="0"/>` +
      `<stop offset=".3" stop-color="${c}" stop-opacity=".55"/><stop offset=".7" stop-color="${c}" stop-opacity=".55"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs>` +
      `<rect x="3" y="${9 - wide / 2}" width="${end - 3}" height="${wide}" rx="${wide / 2}" fill="url(#${id})"/>` +
      mkLine(1, 8, line, 1.2) + (tail ? mkLine(end, 47, line, 1.2, ' stroke-dasharray="3 4"') : mkLine(40, 47, line, 1.2)));
  },
  fow: ({ c }) => mkSvg(`<rect x="4" y="1" width="40" height="16" fill="${c}" opacity=".75"/>` +
    '<rect x="20" y="1" width="8" height="8" fill="#16294a"/><rect x="28" y="9" width="8" height="8" fill="#16294a"/><rect x="12" y="9" width="8" height="8" fill="#16294a" opacity=".6"/>'),
  square: ({ c, w = 8, h = 8, glyph }) => mkSvg(`<rect x="${24 - w / 2}" y="${9 - h / 2}" width="${w}" height="${h}" fill="${glyph ? '#0a1222' : c}" stroke="${c}" stroke-width="1.4"/>` +
    (glyph === 'ports' ? [0, 1, 2, 3].map((i) => `<rect x="${17 + i * 4}" y="10" width="2" height="3" fill="${c}"/>`).join('') : '')),
  box: ({ c }) => mkSvg(`<rect x="4" y="1" width="40" height="16" rx="5" fill="${c}" fill-opacity=".07" stroke="${c}" stroke-opacity=".35"/>` +
    mkRing(16, 9, 4, c, 1.2) + mkRing(32, 9, 4, c, 1.2)),
  split: ({ a, b, share = 0.65 }) => mkSvg(`<rect x="4" y="5" width="40" height="8" rx="4" fill="${b}"/><rect x="4" y="5" width="${40 * share}" height="8" rx="4" fill="${a}"/>`),
  text: ({ text, c = '#d7e3f4' }) => mkSvg(mkText(24, 12.5, text, c)),
  // the page's own chip classes (css/panes.css), so a chip here looks exactly like the one in a pane
  chip: ({ cls, text }) => `<span class="${mkEsc(cls)}">${mkEsc(text)}</span>`,
};
const mkSwatch = (spec, id) => MK_SHAPES[spec.t](spec, id);

// ---- the content. c: {pink, modes: MODES, kind: KIND_COLOR, isp: ISP_COLOR, health: HEALTH_COLORS, hue: (asn) => colour}
// A section: {id, title, groups: [{title, items: [[swatch spec, term, one short line]]}]}.
function mapKeySections(c) {
  const ink = Object.fromEntries(Object.entries(MK_INK).map(([k, v]) => [k, v[0]]));
  const as1 = c.hue(MK_ASN[0]), as2 = c.hue(MK_ASN[1]);
  const dot = (col, o) => ({ t: 'dot', c: col, ...o }), line = (col, o) => ({ t: 'line', c: col, ...o });
  const chip = (cls, text) => ({ t: 'chip', cls, text }), text = (s, col) => ({ t: 'text', text: s, c: col });
  return [
    { id: 'map', title: 'Globe and flat map', groups: [
      { title: 'Nodes', items: [
        [dot(ink.host), 'Remote host', 'Destination or source of your traffic, at its placed location.'],
        [{ t: 'sizes', c: ink.host }, 'Dot size', 'Packets in the last minute or so. Several hosts on one spot add up.'],
        [dot(ink.host, { halo: true }), 'Glow', 'Packets just now.'],
        [dot(ink.host, { hollow: true }), 'Hollow dot', 'Location is a guess.'],
        [dot(ink.nogeo), 'Grey dot', 'Placed without GeoIP coordinates.'],
        [dot(ink.host, { op: 0.25 }), 'Faded', 'Idle. With Fade idle (d): dims over 5 min, removed after 10.'],
        [dot(ink.host, { ring: 'sel' }), 'White ring', 'Selected. Everything else dims.'],
        [dot(ink.home, { ring: 'home' }), 'Home', 'Your location. The label says (≈ source) when it is a guess.'],
        [dot(as1), 'Router (traceroute hop)', 'Coloured by AS number, grey without one. Size: traffic routed through it.'],
        [dot(as2, { hollow: true }), 'Hollow router', 'Every router there is only a GeoIP guess (visible once zoomed in).'],
        [dot(ink.hub, { hollow: true, r: 5, op: 0.5 }), 'Faint ring', 'Hub city (major interconnect or cloud metro). Reference only.'],
        [text('KORD', ink.city), 'Lit city label', 'Traffic is passing through now (ICAO code, else IATA).'],
        [text('host', ink.name), 'Host name', 'Shown while the host is busy. EC2 ×n: several EC2 instances there.'],
        [dot(ink.host), 'Anycast / CDN edge', 'Drawn at the PoP serving you. Unknown PoP or no place: not drawn (u lists them).'],
      ] },
      { title: 'Routes and packets', items: [
        [line(ink.route, { op: 0.5 }), 'Saved traceroute', 'Thin faint teal. Stays after the host goes quiet.'],
        [line(ink.route, { arrow: true }), 'Arrowhead', 'Who started the connection: away from home = outbound. Shown from zoom 1.5.'],
        [line(c.modes.app.classes.tls[0]), 'Live flow', 'Home to host. Colour: colour mode of the last packet. Fades when idle.'],
        [line(c.pink, { w: 2.4 }), 'Pink route', 'The route you are examining (open pane, hover). Others dim.'],
        [line(ink.stretch, { w: 3.2, op: 0.7 }), 'Pale mint stretch', 'Common to every route in the open route list.'],
        [line(c.pink, { w: 2, dash: '4 3' }), 'Dashed trace', 'Hop-by-hop trace of the selected host; recently opened ones in AS colours.'],
        [line(c.pink, { w: 2, dash: '2 6', op: 0.5 }), 'Sparse dashes', 'Segment next to a GeoIP-guess hop.'],
        [{ t: 'packet', c: c.modes.app.classes.quic[0] }, 'Packet', 'Moves in the direction of the traffic. Colour: colour mode. Width: packet size.'],
        [{ t: 'packet', c: c.modes.app.classes.udp[0], dash: true }, 'Dashed packet', 'No traced path: straight great circle, a guess.'],
        [{ t: 'burst', c: ink.error }, 'Red burst', 'Error packet arrived (reset, unreachable, DNS failure).'],
        [{ t: 'pulse', c: ink.ping }, 'Yellow pulse', 'Locator: the map flew to a place you picked.'],
      ] },
      { title: 'Fog (hops that did not reply)', items: [
        [{ t: 'fog', c: ink.fog, line: ink.route }, 'Foggy path', 'No replies on this stretch: the path across it is unknown. Hover for the count.'],
        [{ t: 'fog', c: ink.fog, line: ink.route, wide: 3 }, 'Thin fog', 'Little traffic across the gap now.'],
        [{ t: 'fog', c: ink.fog, line: ink.route, wide: 13 }, 'Wide fog', 'Busy gap (log scale, full at about 300 pkt/s or 3 Mb/s). Packets dim inside.'],
        [{ t: 'fog', c: ink.fog, line: ink.route, tail: true }, 'Fog, then dashes', 'Unseen tail: fog covers the estimated missing share (hop estimate, RTT or hop count).'],
        [{ t: 'fow', c: ink.fow }, 'Fog of war', 'Fog style setting, replaces path fog: shaded areas have no observed route; they re-fog over hours.'],
      ] },
      { title: 'Layers (off by default)', items: [
        [line(ink.cable, { w: 1, dash: '4 3', op: 0.45 }), 'Submarine cable (n)', 'Dashed: route approximate. Lit in its own colour while a packet may be using it (a guess).'],
        [dot(ink.landing, { r: 3 }), 'Cable landing (n)', 'Shown from zoom 2.5.'],
        [dot(ink.ix, { r: 5, op: 0.6 }), 'IXP (n)', 'Internet exchange; size = member count. Amber ring: on the selected path.'],
        [{ t: 'square', c: ink.facility, w: 7, h: 7 }, 'Facility (n)', 'Interconnection datacenter; size = networks present.'],
        [line(as1, { w: 1, dash: '5 4', op: 0.7 }), 'Seen link (b)', 'Same network, two places, on a saved traceroute. Inferred, not fibre.'],
        [line(as2, { w: 3.5 }), 'Busy route (t)', 'Mid-path pair shared by routes to 3+ networks. Thicker = busier.'],
      ] },
    ] },
    { id: 'home', title: 'Home (LAN) graph', groups: [
      { title: 'Nodes', items: [
        [dot(c.kind.self, { glyph: ' ', r: 7 }), 'This machine', 'The capture host.'],
        [dot(c.kind.gateway, { glyph: ' ', r: 7 }), 'Router', 'Your default gateway.'],
        [dot(c.kind.local, { glyph: ' ', r: 5 }), 'LAN device', 'Dims when idle.'],
        [dot(c.kind.owned, { glyph: ' ', r: 5 }), 'Owned host', 'Marked with --watch.'],
        [{ t: 'square', c: c.kind.switch, w: 18, h: 12, glyph: 'ports' }, 'Switch', 'From MikroTik topology.'],
        [dot(c.isp.wan, { glyph: '⌂', ring: 'dash', r: 6 }), 'WAN', 'Synthetic, not a router: your side of the way out.'],
        [dot(c.isp.router, { glyph: ' ', r: 5 }), 'ISP router', 'From saved traceroutes. Size: destinations behind it.'],
        [dot(c.isp.unannounced, { glyph: ' ', r: 5 }), 'Unannounced router', 'Address with no ASN.'],
        [dot(c.isp.run, { glyph: ' ', ring: 'dash', r: 5 }), 'Dashed ring', 'Several routers in one node, or +N more. Click to expand or list.'],
        [dot(c.isp.exit, { glyph: '☁', r: 7 }), 'Network cloud', 'First network beyond your ISP. Other: everything else.'],
        [dot(c.kind.internet, { glyph: '☁', r: 8 }), 'Lone cloud', 'Stands for the internet until an ISP and saved routes are known.'],
        [{ t: 'box', c: ink.nogeo }, 'Grey backdrop', 'Networks of one organisation.'],
      ] },
      { title: 'Links', items: [
        [line(c.modes.app.classes.dns[0], { w: 3 }), 'LAN link', 'Colour: colour mode of the last packet. Width and brightness: traffic.'],
        [line(ink.structural, { w: 1.5, op: 0.5 }), 'Switch cabling', 'Idle topology link.'],
        [line(ink.wanlink, { w: 2.5 }), 'Router to WAN', 'Always solid; width follows traffic.'],
        [line(c.isp.router, { w: 2, op: 0.6 }), 'Way out', 'Width: destinations and traffic. Brightness: traffic.'],
        [line(c.pink, { w: 2.5 }), 'Pink link', 'Hovered or opened edge; the other way-out links dim.'],
        [{ t: 'burst', c: c.modes.cast.classes.m[0] }, 'Fan-out ring', 'Multicast or broadcast: one copy to each receiver.'],
      ] },
    ] },
    { id: 'machine', title: 'This machine', groups: [
      { title: 'Charts and bars', items: [
        [line(ink.bps, { w: 2 }), 'Throughput', 'Last 15 minutes, 10 s buckets; right edge is now.'],
        [line(ink.pps, { w: 2 }), 'Packets/s', 'Same axis.'],
        [{ t: 'split', a: ink.sent, b: ink.recv }, 'Top talker bar', 'Blue: share sent. Purple: share received.'],
        [{ t: 'split', a: ink.enc, b: ink.plain }, 'Encrypted vs plain', 'Share of bytes: green encrypted, orange in the clear.'],
        [{ t: 'split', a: c.health.err, b: c.health.warn, share: 0.35 }, 'Health', 'Errors and warnings as a share of packets.'],
      ] },
    ] },
    { id: 'trace', title: 'Trace tool', groups: [
      { title: 'Globe', items: [
        [dot(c.kind.self), 'Home', 'Where the trace starts.'],
        [dot(as1), 'Hop', 'Labelled with its TTL, coloured by AS.'],
        [dot(as2, { hollow: true }), 'Hollow hop', 'GeoIP guess.'],
        [line(ink.route, { w: 2 }), 'Teal path', 'Trace still running.'],
        [line(c.pink, { w: 2 }), 'Pink path', 'Trace finished.'],
        [{ t: 'fog', c: ink.fog, line: c.pink }, 'Fog', 'Hops that did not reply; shown whatever the Fog style.'],
        [{ t: 'pulse', c: ink.pulse }, 'Teal pulse', 'A ping reply from that hop.'],
      ] },
    ] },
    { id: 'chips', title: 'Panel tags and badges', groups: [
      { title: 'Placement and probes', items: [
        [chip('tag geo-guess', 'GeoIP guess'), 'Low confidence', 'Registry address or stale data. GeoIP ~: corroborated, no hostname evidence.'],
        [chip('tag geo-guess rule', 'site rule'), 'Site rule', 'Placed by a rule for that network’s sites, from the path and ping.'],
        [chip('tag geo-guess rule probable', 'probable area'), 'Probable area', 'Unannounced address: metro area only.'],
        [chip('tag', 'tcp'), 'TCP probe', 'Hop answered a TCP SYN after UDP stopped. UDP hops carry no tag.'],
        [chip('tag ix', 'IX: name'), 'On an exchange', 'Address is on the IXP peering LAN.'],
        [chip('tag ix guess', 'likely via'), 'Likely exchange', 'Both networks are members nearby; the path may not use it.'],
        [chip('tag', 'hops missing'), 'Segment gap', 'Hops did not reply on it. faster than light allows: RTT too low for the distance.'],
      ] },
      { title: 'Facts', items: [
        [chip('bdg info', 'cloud'), 'Blue badge', 'What the network is. Hover for evidence, click to show it.'],
        [chip('bdg caution', 'Tor exit'), 'Amber badge', 'Caution: Tor, VPN, proxy, blocklist, GeoIP only.'],
        [chip('bdg info c-low', 'probable'), 'Dashed badge', 'Low confidence.'],
        [chip('bdg proto', 'QUIC'), 'Protocol', 'Seen with this host, busiest first.'],
        [chip('tag', 'destination'), 'Role tag', 'destination, hop, anycast, CDN PoP, edge.'],
        [text('🔒❗❓'), 'Port marks', 'All encrypted; some in the clear; unknown.'],
        [text('●', ink.bps), 'Blue dot in a list', 'Traffic now.'],
      ] },
    ] },
    { id: 'use', title: 'Hover, click, legend', groups: [
      { title: 'Pointer', items: [
        [dot(ink.host, { ring: 'hover' }), 'Hover ring', 'This node is clickable. Lines and cables get a pointer and tooltip, no ring.'],
        [text('click'), 'Click', 'Node: its pane (overlapping dots: a list). Route line: that segment.'],
        [text('⇧ click'), 'Shift-click map', 'Set home there.'],
        [text('drag'), 'Drag', 'Rotate or pan. Home graph: move a node; double-click releases it.'],
        [text('legend'), 'Legend chips', 'Bottom left: click one to hide or show that class.'],
      ] },
    ] },
  ];
}
// The settings whose key and description the tab repeats under "Switches": the ones that change what is drawn.
const MK_TOGGLES = ['follow', 'infra', 'backbone', 'trunks', 'fogStyle', 'fade', 'inbound', 'mode'];
// The section to open for what is on screen.
const mapKeySection = (view, traceOn) => (traceOn ? 'trace' : view === 'home' ? 'home' : view === 'machine' ? 'machine' : 'map');

if (typeof module !== 'undefined') module.exports = { MK_INK, MK_TOGGLES, mapKeySections, mapKeySection, mkSwatch };
