'use strict';
/* pewpew: the one table behind the settings page, the keyboard handler, the help line and the docs (pure: no DOM, no page state).
   js/keys.js turns a key press into one of these entries; js/settings.js draws the settings page from SETTINGS. */

// Every setting and action the person can reach. kind: toggle (on/off), select (a list of values), choice (view buttons),
// action (a button that does something once). `store` is the localStorage key (js/state.js save()); `default` is what
// "Reset to defaults" puts back. `sec` is the section of the settings page. noKey explains a setting with no shortcut.
const SETTINGS = [
  { id: 'view', sec: 'View', kind: 'choice', label: 'View', desc: 'Home shows the LAN as a graph; Internet shows where the traffic goes.', default: 'global', store: 'view',
    options: [['machine', 'This machine'], ['home', 'Home (LAN)'], ['global', 'Internet']] },
  { id: 'goHome', sec: 'View', kind: 'action', label: 'Centre on home', desc: "Fly to where home is on the map and open this computer's panel.", noKey: true },
  { id: 'globe', sec: 'View', kind: 'toggle', label: 'Globe', desc: 'Draw the Internet view as a globe, or as a flat map.', default: true, store: 'globe' },
  { id: 'trace', sec: 'View', kind: 'action', label: 'Trace a host or IP', desc: 'Open the Trace tool: type a host name or a public IP address and watch its traceroute drawn hop by hop on the globe.' },
  { id: 'unknown', sec: 'View', kind: 'action', label: 'Unplaced hosts', desc: 'List the hosts with no known place; they are never drawn on the map.' },
  { id: 'locate', sec: 'View', kind: 'action', label: 'Locate me', desc: 'Ask the browser where this computer is and use it as home.' },
  { id: 'resetZoom', sec: 'View', kind: 'action', label: 'Reset zoom', desc: 'Back to the default zoom and position.' },
  { id: 'infra', sec: 'Layers', kind: 'toggle', label: 'Cables & IXPs', desc: 'Undersea cables (routes are a best guess), internet exchanges and major facilities.', default: false, store: 'infra' },
  { id: 'backbone', sec: 'Layers', kind: 'toggle', label: 'Seen links', desc: 'Links seen between places on saved traceroutes, as thin faint lines. Inferred from traceroutes, not fibre paths.', default: false, store: 'backbone' },
  { id: 'trunks', sec: 'Layers', kind: 'toggle', label: 'Busy routes', desc: 'The busiest middle sections shared by routes to different networks, drawn bright over the seen links.', default: false, store: 'trunks' },
  { id: 'follow', sec: 'Layers', kind: 'toggle', label: 'Route lines', desc: 'Draw saved traceroutes, and send packets along them where a route is known.', default: true, store: 'follow' },
  { id: 'trunkList', sec: 'Layers', kind: 'action', label: 'Busy route list', desc: 'List the busy routes.', noKey: true },
  { id: 'bundles', sec: 'Layers', kind: 'action', label: 'Route bundles', desc: "List the routers of each network in each city, seen across saved traceroutes; your ISP's way out first.", noKey: true },
  { id: 'mm_numbers', sec: 'This machine', kind: 'toggle', label: 'Numbers', desc: 'The big current numbers: packets/s, in, out, flows, hosts talking.', default: true, store: null, noKey: true },
  { id: 'mm_charts', sec: 'This machine', kind: 'toggle', label: 'Charts', desc: 'Throughput and packet-rate charts for the last hour.', default: true, store: null, noKey: true },
  { id: 'mm_health', sec: 'This machine', kind: 'toggle', label: 'Health', desc: 'Error and warning shares, per flow, 5 min / 1 h / since start.', default: true, store: null, noKey: true },
  { id: 'mm_talkers', sec: 'This machine', kind: 'toggle', label: 'Top talkers', desc: 'Remote hosts by bytes.', default: true, store: null, noKey: true },
  { id: 'mm_apps', sec: 'This machine', kind: 'toggle', label: 'Top applications', desc: 'Programs behind the busiest peers (needs --apps).', default: true, store: null, noKey: true },
  { id: 'mm_protos', sec: 'This machine', kind: 'toggle', label: 'Protocol split', desc: 'DNS, QUIC, TLS, HTTP, SSH and the rest.', default: true, store: null, noKey: true },
  { id: 'mm_enc', sec: 'This machine', kind: 'toggle', label: 'Encrypted vs plain', desc: 'Share of bytes that were encrypted.', default: true, store: null, noKey: true },
  { id: 'mm_capture', sec: 'This machine', kind: 'toggle', label: 'Capture source', desc: 'Where the packets come from and how long they are kept.', default: true, store: null, noKey: true },
  { id: 'fogStyle', sec: 'Layers', kind: 'select', label: 'Fog style', desc: 'What stands for places a route cannot see into: fog on each path where hops did not reply, a fog of war over the map that clears where routes and traffic have been, or none.', default: 'path', store: 'fogstyle', noKey: true,
    options: [['path', 'path fog (current)'], ['war', 'fog of war'], ['none', 'none']] },
  { id: 'spin', sec: 'Motion', kind: 'toggle', label: 'Spin globe', desc: 'Turn the globe slowly while nobody is touching it.', default: false, store: 'spin' },
  { id: 'fade', sec: 'Motion', kind: 'toggle', label: 'Fade idle', desc: "Fade dots that haven't been hit recently, or keep them all bright.", default: true, store: 'fade' },
  { id: 'inbound', sec: 'Filters', kind: 'toggle', label: 'Inbound only', desc: 'Only show remote-initiated traffic.', default: false, store: 'inbound' },
  { id: 'mode', sec: 'Filters', kind: 'select', label: 'Colour packets by', desc: 'What the colours mean; the legend at the bottom filters classes.', default: 'app', store: 'mode' },
  { id: 'hidden', sec: 'Filters', kind: 'action', label: 'Hidden classes', desc: 'Legend entries you switched off; show them all again.', noKey: true },
  { id: 'paused', sec: 'Data', kind: 'toggle', label: 'Pause', desc: 'Stop drawing new packets (the data keeps arriving).', default: false, store: null },
  { id: 'retrace', sec: 'Data', kind: 'select', label: 'Re-trace busy paths', desc: "Trace a busy host's path (1 MB or more in the last 10 minutes) again once its route is this old.", store: 'retrace', noKey: true,
    options: [['0', 'refresh only'], ['10', 'every 10 min'], ['15', 'every 15 min'], ['30', 'every 30 min'], ['60', 'every hour'], ['120', 'every 2 hours']] },
  { id: 'refreshall', sec: 'Data', kind: 'select', label: 'Refresh every route', desc: 'Trace any other host again once its saved route is this old and it shows traffic again.', store: 'refreshall', noKey: true,
    options: [['60', 'after 1 hour'], ['360', 'after 6 hours'], ['1440', 'after a day']] },
  { id: 'hits', sec: 'Data', kind: 'link', label: 'Hits page', desc: "What's been hit, over a time window.", href: '/hits', noKey: true },
  { id: 'traceq', sec: 'Data', kind: 'action', label: 'Traceroute queue', desc: 'What the background tracer is running, and what is next.', noKey: true },
  { id: 'settings', sec: 'Panels', kind: 'action', label: 'Settings', desc: 'Open or close this page.' },
  { id: 'close', sec: 'Panels', kind: 'action', label: 'Close', desc: 'Close the settings page, else the detail panel.' },
  { id: 'back', sec: 'Panels', kind: 'action', label: 'Back', desc: 'Back one step in the detail panel.' },
  { id: 'search', sec: 'Panels', kind: 'action', label: 'Search', desc: 'Focus the search box (Esc clears it). Text matches names, addresses, networks and cities; keywords via:name, via:asn, via:geoip, via:ix, via:edge, via:anycast, via:unplaced and probable list hops by how they were placed.' },
];
const SETTING_SECTIONS = ['View', 'Layers', 'Motion', 'Filters', 'This machine', 'Data', 'Panels'];

// Key -> target. op: toggle | set (to `value`) | cycle (through the setting's values) | run. `short` is the word in the help line.
// `key` strings are KeyboardEvent.key values; ' ' is the space bar.
const SHORTCUTS = [
  { keys: ['m'], target: 'view', op: 'set', value: 'machine', short: 'this machine' },
  { keys: ['1', 'h'], target: 'view', op: 'set', value: 'home', short: 'home view' },
  { keys: ['2', 'g'], target: 'view', op: 'set', value: 'global', short: 'internet view' },
  { keys: ['3', 'f'], target: 'globe', op: 'toggle', short: 'globe/flat', needs: 'global' },   // `needs`: switch to that view first
  { keys: ['c'], target: 'mode', op: 'cycle', short: 'colours' },
  { keys: ['i'], target: 'inbound', op: 'toggle', short: 'inbound' },
  { keys: ['a'], target: 'spin', op: 'toggle', short: 'spin' },
  { keys: ['d'], target: 'fade', op: 'toggle', short: 'fade' },
  { keys: ['n'], target: 'infra', op: 'toggle', short: 'cables' },
  { keys: ['b'], target: 'backbone', op: 'toggle', short: 'links' },
  { keys: ['t'], target: 'trunks', op: 'toggle', short: 'busy routes' },
  { keys: ['e'], target: 'trace', op: 'run', short: 'trace' },
  { keys: ['u'], target: 'unknown', op: 'run', short: 'unplaced' },
  { keys: ['l'], target: 'locate', op: 'run', short: 'locate me' },
  { keys: ['r'], target: 'follow', op: 'toggle', short: 'route lines' },
  { keys: [' '], target: 'paused', op: 'toggle', short: 'pause', label: 'Space' },
  { keys: [','], target: 'settings', op: 'run', short: 'settings' },
  { keys: ['Escape'], target: 'close', op: 'run', short: 'close', label: 'Esc' },
  { keys: ['Backspace'], target: 'back', op: 'run', short: 'back', label: 'Backspace' },
  { keys: ['0'], target: 'resetZoom', op: 'run', short: 'reset zoom' },
  { keys: ['/'], target: 'search', op: 'run', short: 'search' },
];

const settingById = (id) => SETTINGS.find((s) => s.id === id) || null;
const shortcutFor = (key) => SHORTCUTS.find((s) => s.keys.includes(key)) || null;
const shortcutsOf = (id) => SHORTCUTS.filter((s) => s.target === id);
const keyName = (k, entry) => (entry && entry.label && entry.keys.length === 1 ? entry.label : k === ' ' ? 'Space' : k === 'Escape' ? 'Esc' : k);
// "1 / h" for the settings page: the keys of one shortcut.
const keysText = (entry) => entry.keys.map((k) => keyName(k, entry)).join(' / ');
// All of a setting's keys, as text ("" when it has none), e.g. 'n' or '1 / h, 2 / g'.
const settingKeys = (id) => shortcutsOf(id).map(keysText).join(', ');
// The default value of every setting that has one (what "Reset to defaults" restores).
const settingDefaults = () => Object.fromEntries(SETTINGS.filter((s) => 'default' in s).map((s) => [s.id, s.default]));
// The next value of a cycle: the one after `cur` in `values`, wrapping round (the first when `cur` is unknown).
const nextValue = (values, cur) => values[(values.indexOf(cur) + 1) % values.length];
// The one-line list of every key, for the help line at the bottom of the page.
const keysHint = () => SHORTCUTS.map((s) => `${s.keys.map((k) => keyName(k, s)).join('/')} ${s.short}`).join(' · ');
// Table problems, as strings (empty when it is consistent): used by the node test.
function checkTables() {
  const bad = [], ids = new Set(), seen = new Map();
  for (const s of SETTINGS) {
    if (ids.has(s.id)) bad.push('duplicate setting ' + s.id);
    ids.add(s.id);
    if (!SETTING_SECTIONS.includes(s.sec)) bad.push('unknown section ' + s.sec);
  }
  for (const sc of SHORTCUTS) {
    if (!ids.has(sc.target)) bad.push(`shortcut ${sc.keys} targets no setting: ${sc.target}`);
    for (const k of sc.keys) { if (seen.has(k)) bad.push('duplicate key ' + k); seen.set(k, sc.target); }
    if (!sc.short) bad.push('no help word for ' + sc.keys);
  }
  for (const s of SETTINGS) if (!s.noKey && !SHORTCUTS.some((sc) => sc.target === s.id)) bad.push(`setting ${s.id} has no shortcut and is not marked noKey`);
  return bad;
}
if (typeof module !== 'undefined') module.exports = { SETTINGS, SETTING_SECTIONS, SHORTCUTS, settingById, shortcutFor, shortcutsOf, keyName, keysText, settingKeys, settingDefaults, nextValue, keysHint, checkTables };
