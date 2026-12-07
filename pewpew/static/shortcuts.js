'use strict';
/* pewpew: the one table behind the settings page, the keyboard handler, the help line and the docs (pure: no DOM, no page state).
   js/keys.js turns a key press into one of these entries; js/settings.js draws the settings page from SETTINGS. */

// Every setting and action the person can reach. kind: toggle (on/off), select (a list of values), choice (view buttons),
// action (a button that does something once). `store` is the localStorage key (js/state.js save()); `default` is what
// "Reset to defaults" puts back. `sec` is the section of the settings page. noKey explains a setting with no shortcut.
const SETTINGS = [
  { id: 'view', sec: 'View', kind: 'choice', label: 'View', desc: 'Home: LAN graph. Internet: remote hosts and routes on a map.', default: 'global', store: 'view',
    options: [['machine', 'This machine'], ['home', 'Home (LAN)'], ['global', 'Internet']] },
  { id: 'goHome', sec: 'View', kind: 'action', label: 'Centre on home', desc: 'Fly to home and open this machine\'s pane.', noKey: true },
  { id: 'globe', sec: 'View', kind: 'toggle', label: 'Globe', desc: 'Globe or flat map for the Internet view.', default: true, store: 'globe' },
  { id: 'trace', sec: 'View', kind: 'action', label: 'Trace a host or IP', desc: 'Traceroute a host or public IP, drawn hop by hop on the globe.' },
  { id: 'unknown', sec: 'View', kind: 'action', label: 'Unplaced hosts', desc: 'List hosts with no known location (never drawn).' },
  { id: 'locate', sec: 'View', kind: 'action', label: 'Locate me', desc: 'Set home from browser geolocation.' },
  { id: 'resetZoom', sec: 'View', kind: 'action', label: 'Reset zoom', desc: 'Default zoom and position.' },
  { id: 'infra', sec: 'Layers', kind: 'toggle', label: 'Cables & IXPs', desc: 'Submarine cables (routes approximate), IXPs and major facilities.', default: false, store: 'infra' },
  { id: 'backbone', sec: 'Layers', kind: 'toggle', label: 'Seen links', desc: 'Links between places seen on saved traceroutes. Inferred, not fibre paths.', default: false, store: 'backbone' },
  { id: 'trunks', sec: 'Layers', kind: 'toggle', label: 'Busy routes', desc: 'Mid-path sections shared by routes to several networks, drawn over the seen links.', default: false, store: 'trunks' },
  { id: 'follow', sec: 'Layers', kind: 'toggle', label: 'Route lines', desc: 'Draw saved traceroutes; animate packets along them.', default: true, store: 'follow' },
  { id: 'trunkList', sec: 'Layers', kind: 'action', label: 'Busy route list', desc: 'List shared mid-path sections.', noKey: true },
  { id: 'bundles', sec: 'Layers', kind: 'action', label: 'Route bundles', desc: 'Routers per network and city across saved traceroutes; your ISP\'s egress first.', noKey: true },
  { id: 'mm_numbers', sec: 'This machine', kind: 'toggle', label: 'Numbers', desc: 'Current packets/s, in, out, flows, active hosts.', default: true, store: null, noKey: true },
  { id: 'mm_charts', sec: 'This machine', kind: 'toggle', label: 'Charts', desc: 'Throughput and packet-rate charts, last hour.', default: true, store: null, noKey: true },
  { id: 'mm_health', sec: 'This machine', kind: 'toggle', label: 'Health', desc: 'Error and warning share of packets and of connections, over 5 min / 1 h / since start.', default: true, store: null, noKey: true },
  { id: 'mm_talkers', sec: 'This machine', kind: 'toggle', label: 'Top talkers', desc: 'Remote hosts by bytes.', default: true, store: null, noKey: true },
  { id: 'mm_apps', sec: 'This machine', kind: 'toggle', label: 'Top applications', desc: 'Local processes behind the busiest peers (needs --apps).', default: true, store: null, noKey: true },
  { id: 'mm_protos', sec: 'This machine', kind: 'toggle', label: 'Protocol split', desc: 'Packet share by protocol.', default: true, store: null, noKey: true },
  { id: 'mm_enc', sec: 'This machine', kind: 'toggle', label: 'Encrypted vs plain', desc: 'Share of bytes that were encrypted.', default: true, store: null, noKey: true },
  { id: 'mm_capture', sec: 'This machine', kind: 'toggle', label: 'Capture source', desc: 'Capture source and history retention.', default: true, store: null, noKey: true },
  { id: 'fogStyle', sec: 'Layers', kind: 'select', label: 'Fog style', desc: 'Mark unobserved stretches: per-path fog where hops did not reply, a map-wide fog of war cleared by observed routes and traffic, or none.', default: 'path', store: 'fogstyle', noKey: true,
    options: [['path', 'path fog (current)'], ['war', 'fog of war'], ['none', 'none']] },
  { id: 'spin', sec: 'Motion', kind: 'toggle', label: 'Spin globe', desc: 'Rotate the globe while idle.', default: false, store: 'spin' },
  { id: 'fade', sec: 'Motion', kind: 'toggle', label: 'Fade idle', desc: 'Dim idle hosts.', default: true, store: 'fade' },
  { id: 'inbound', sec: 'Filters', kind: 'toggle', label: 'Inbound only', desc: 'Remote-initiated traffic only.', default: false, store: 'inbound' },
  { id: 'mode', sec: 'Filters', kind: 'select', label: 'Colour packets by', desc: 'Packet colour key; the legend filters classes.', default: 'app', store: 'mode' },
  { id: 'hidden', sec: 'Filters', kind: 'action', label: 'Hidden classes', desc: 'Show all legend classes again.', noKey: true },
  { id: 'paused', sec: 'Data', kind: 'toggle', label: 'Pause', desc: 'Stop drawing packets; capture continues.', default: false, store: null },
  { id: 'retrace', sec: 'Data', kind: 'select', label: 'Re-trace busy paths', desc: 'Re-trace hosts that moved 1 MB or more in 10 min once their saved route is this old.', store: 'retrace', noKey: true,
    options: [['0', 'refresh only'], ['10', 'every 10 min'], ['15', 'every 15 min'], ['30', 'every 30 min'], ['60', 'every hour'], ['120', 'every 2 hours']] },
  { id: 'refreshall', sec: 'Data', kind: 'select', label: 'Refresh every route', desc: 'Re-trace other hosts with fresh traffic once their saved route is this old.', store: 'refreshall', noKey: true,
    options: [['60', 'after 1 hour'], ['360', 'after 6 hours'], ['1440', 'after a day']] },
  { id: 'own', sec: 'Data', kind: 'toggle', label: "pewpew's own traffic", desc: 'Count the lookups and downloads pewpew makes in the map and statistics. Applies to every open page.', default: false, store: null, noKey: true },
  { id: 'hits', sec: 'Data', kind: 'link', label: 'Hits page', desc: 'Hosts hit over a time window.', href: '/hits', noKey: true },
  { id: 'traceq', sec: 'Data', kind: 'action', label: 'Traceroute queue', desc: 'Background traceroutes: running and queued.', noKey: true },
  { id: 'settings', sec: 'Panels', kind: 'action', label: 'Settings', desc: 'Toggle settings.' },
  { id: 'close', sec: 'Panels', kind: 'action', label: 'Close', desc: 'Close settings, else the detail pane.' },
  { id: 'back', sec: 'Panels', kind: 'action', label: 'Back', desc: 'Back in the detail pane.' },
  { id: 'search', sec: 'Panels', kind: 'action', label: 'Search', desc: 'Focus search (Esc clears). Matches names, addresses, networks, cities. via:name, via:asn, via:geoip, via:ix, via:edge, via:anycast, via:unplaced and probable list hops by placement method.' },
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
