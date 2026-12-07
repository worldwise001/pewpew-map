/* pewpew: every colour that carries meaning, in one place (loaded first; no DOM). The canvases read PAL; CSS reads the same values
   as --c-<name> variables, which js/modes.js and hits.js set from PAL. Chosen so that colours drawn together stay apart for
   deuteranopia, protanopia and tritanopia on the dark map; tests/js/colors.test.js measures it, so run it after changing one. */
'use strict';
const PAL = {
  mint: '#a8f0a5',      // what is selected or examined (SELECTED_ROUTE_COLOR below)
  blue: '#8ecafd',      // TLS, ok, unicast, outbound, this machine, home, switches, cables
  deepblue: '#4a77f0',  // TCP
  violet: '#bf8bfd',    // QUIC, transit, unknown, multicast, other transport
  green: '#3ac37e',     // DNS, encrypted, inbound
  lime: '#b6cf00',      // LAN device
  yellow: '#fed618',    // ICMP, warning
  amber: '#e8900c',     // HTTP, plaintext, UDP transport, broadcast, gateway
  red: '#fe3620',       // error
  rose: '#cf5c6b',      // remote host, UDP other, scan
  pink: '#fea4c6',      // SSH, other machines you own
  grey: '#808ea4',      // control and LAN chatter, WAN
  dimgrey: '#6c7b92',   // multicast address, folded hops
  teal: '#5eead4',      // saved routes, ISP routers, ping replies
  neutral: '#cbd5e1',   // router hops, seen links, fog
  tan: '#c8b88a',       // landings, IXPs, facilities
  errtext: '#ff9d8f',   // error text in tables
  warntext: '#fde68a',  // warning text in tables
};
// The route being examined (selected, listed or a finished manual trace) and the ring on a selected node. One line to change it.
const SELECTED_ROUTE_COLOR = PAL.mint;
if (typeof module !== 'undefined') Object.assign(module.exports, { PAL, SELECTED_ROUTE_COLOR });
