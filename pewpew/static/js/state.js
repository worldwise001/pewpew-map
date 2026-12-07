'use strict';
// state.js: shared state S
// ------------------------------------------------------------------ state
const params = new URLSearchParams(location.search);
const EMBED = params.has('embed');
const store = (k, d) => { if (EMBED) return d; try { return JSON.parse(localStorage.getItem('pewpew.' + k)) ?? d; } catch { return d; } };
const save = (k, v) => { if (!EMBED) localStorage.setItem('pewpew.' + k, JSON.stringify(v)); };
const S = {
  view: params.get('view') === 'home' ? 'home' : params.get('view') ? 'global' : store('view', 'global'),
  globe: params.get('view') === 'flat' ? false : store('globe', true),
  mode: params.get('color') in MODES ? params.get('color') : store('mode', 'app'),
  inboundOnly: params.has('inbound') ? params.get('inbound') !== '0' : store('inbound', false),
  spin: params.has('spin') ? params.get('spin') !== '0' : store('spin', EMBED),
  fade: params.has('fade') ? params.get('fade') !== '0' : store('fade', true),
  showInfra: params.has('infra') ? params.get('infra') !== '0' : store('infra', false),
  showBackbone: params.has('backbone') ? params.get('backbone') !== '0' : store('backbone', false),
  fogStyle: (params.get('fog') || store('fogstyle', 'path')) === 'none' ? 'none' : 'path',   // fog where hops did not reply; a stored value of a removed style is 'path'
  showTrunks: params.has('trunks') ? params.get('trunks') !== '0' : store('trunks', false),
  bbEdges: new Map(), bbList: [], bbMax: 1, trunks: [], trMax: 1, trunkAll: false,
  hidden: store('hidden2', {}),
  hosts: new Map(), links: new Map(), devices: new Map(), devLinks: new Map(),
  proj: [], flashes: [], sel: null, paused: false, info: {}, caps: {},
  zt: { home: d3.zoomIdentity, flat: d3.zoomIdentity, globe: d3.zoomIdentity },
  rot: [0, -20], gz: 1, lastInteract: 0,
  home: store('home', null) || TZ_HOME[Intl.DateTimeFormat().resolvedOptions().timeZone] || [0, 20],
  homeSet: !!store('home', null), homeSrc: store('home', null) ? 'set by you' : 'timezone guess', hi: null, ping: null, devDirty: true,
  ipinfo: new Map(), traces: new Map(), asn: new Map(), shodan: new Map(), asnOpen: null,
  plQueue: new Map(), plTimer: null,
  ispAuto: null, ispAsking: null, ispOpen: new Set(), ispNodes: [], ispLinks: [], ispPaths: new Map(), ispByKey: new Map(), ispSig: '', hotRoutes: new Set(), hoverKey: '', litRoutes: new Set(), treeOpen: new Set(), stretch: null, routes: new Map(), routes24: new Map(), portsOf: new Map(), hopDots: new Map(), through: new Map(), pops: {}, popAsn: {}, cities: [], topo: null, swAdj: new Map(), groups: new Map(), follow: params.has('routes') ? params.get('routes') !== '0' : store('follow', true),
};
if (params.has('lat') && params.has('lon')) { S.home = [+params.get('lon'), +params.get('lat')]; S.homeSet = true; S.homeSrc = 'set by you'; }
S.rot = [-S.home[0], -Math.max(-60, Math.min(60, S.home[1] - 15))];
const internetNode = { key: 'internet', kind: 'internet', label: 'Other', ips: [], act: 0 };
const homeNode = { ll: S.home, gx: 0, gy: 0 };
if (EMBED) document.body.classList.add('embed');
if (params.get('bg') === 'transparent') document.body.classList.add('transparent');

const sceneKey = () => (S.view === 'home' ? 'home' : S.globe ? 'globe' : 'flat');
const isRemote = (h) => h && h.kind === 'remote';

