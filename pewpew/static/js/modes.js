'use strict';
// modes.js: colour modes and palettes (also the file map, see docs/static-files.md)
/* pewpew — live network map. Canvas renderer: home LAN graph, 3D globe, flat world map. */
// Pure helpers (zs, deviceNaming, hopIxsOf, cablesNearOf, placeOrder, createPanelNav, hopIsGuess, traceSegStyle, geoVotesNote, homeQuery) live in lib.js,
// loaded first by index.html and exercised by tests/js.

// ------------------------------------------------------------------ colour modes
// CSS reads the palette (lib-colors.js) as --c-<name>.
for (const [name, value] of Object.entries(PAL)) document.documentElement.style.setProperty(`--c-${name}`, value);
const MODES = {
  app: { label: 'application', key: (e) => e.cat, classes: {
    tls: [PAL.blue, 'TLS / HTTPS'], quic: [PAL.violet, 'QUIC'], http: [PAL.amber, 'HTTP'], dns: [PAL.green, 'DNS / mDNS'],
    ssh: [PAL.pink, 'SSH'], icmp: [PAL.yellow, 'ICMP'], lan: [PAL.grey, 'ARP / DHCP / SSDP'], tcp: [PAL.deepblue, 'TCP other'],
    udp: [PAL.rose, 'UDP other'] } },
  transport: { label: 'transport', key: (e) => (['tcp', 'udp', 'icmp', 'l2'].includes(e.tr) ? e.tr : 'other'), classes: {
    tcp: [PAL.deepblue, 'TCP'], udp: [PAL.amber, 'UDP'], icmp: [PAL.yellow, 'ICMP'], l2: [PAL.grey, 'ARP / L2'],
    other: [PAL.violet, 'other (GRE, ESP, IGMP…)'] } },
  enc: { label: 'encryption', key: (e) => e.enc, classes: {
    enc: [PAL.green, 'encrypted'], plain: [PAL.amber, 'plaintext'], ctl: [PAL.grey, 'control (ICMP/ARP)'],
    unk: [PAL.violet, 'unknown'] } },
  health: { label: 'errors', key: (e) => ['ok', 'warn', 'err'][e.err] || 'ok', classes: {
    ok: [PAL.blue, 'ok'], warn: [PAL.yellow, 'warning (retransmit, zero window, name not found, TTL exceeded)'],
    err: [PAL.red, 'error (reset that kills or is refused, unreachable, DNS fail)'] } },
  cast: { label: 'cast', key: (e) => e.cast || 'u', classes: {
    u: [PAL.blue, 'unicast'], m: [PAL.violet, 'multicast (fan-out to group)'], b: [PAL.amber, 'broadcast (fan-out to all)'] } },
  dir: { label: 'direction', key: (e) => e.dir, classes: {
    out: [PAL.blue, 'outbound'], in: [PAL.green, 'inbound'], scan: [PAL.rose, 'scan / probe'], lan: [PAL.grey, 'LAN'],
    transit: [PAL.violet, 'transit'] } },
};
const KIND_COLOR = { self: PAL.blue, gateway: PAL.amber, local: PAL.lime, owned: PAL.pink, multicast: PAL.dimgrey, switch: PAL.blue,
                     internet: PAL.blue, remote: PAL.rose };
const ENC_KEYS = [['enc', PAL.green, 'encrypted'], ['plain', PAL.amber, 'plaintext'], ['ctl', PAL.grey, 'control'], ['unk', PAL.violet, 'unknown']];
const DIR_KEYS = [['out', PAL.blue, 'out'], ['in', PAL.green, 'in'], ['scan', PAL.rose, 'scan'], ['lan', PAL.grey, 'LAN'], ['transit', PAL.violet, 'transit']];
const PORTS = { 20: 'ftp-data', 21: 'ftp', 22: 'ssh', 23: 'telnet', 25: 'smtp', 53: 'dns', 67: 'dhcp', 68: 'dhcp',
  80: 'http', 110: 'pop3', 123: 'ntp', 137: 'netbios', 138: 'netbios', 143: 'imap', 161: 'snmp', 443: 'https',
  445: 'smb', 465: 'smtps', 514: 'syslog', 546: 'dhcpv6', 547: 'dhcpv6', 554: 'rtsp', 587: 'submission',
  853: 'dns-over-tls', 993: 'imaps', 995: 'pop3s', 1883: 'mqtt', 1900: 'ssdp', 3306: 'mysql', 3389: 'rdp',
  3478: 'stun', 5223: 'apns', 5228: 'google-push', 5353: 'mdns', 5355: 'llmnr', 5432: 'postgres', 5900: 'vnc',
  6379: 'redis', 7000: 'airplay', 8006: 'proxmox', 8008: 'chromecast', 8009: 'chromecast', 8080: 'http-alt',
  8443: 'https-alt', 8883: 'mqtts', 9090: 'prometheus', 9100: 'node-exporter', 27017: 'mongodb', 32400: 'plex',
  41641: 'tailscale', 51820: 'wireguard' };
const TZ_HOME = {
  'America/Los_Angeles': [-122.4, 37.77], 'America/Denver': [-104.99, 39.74], 'America/Phoenix': [-112.07, 33.45],
  'America/Chicago': [-87.63, 41.88], 'America/New_York': [-74.0, 40.71], 'America/Toronto': [-79.38, 43.65],
  'America/Vancouver': [-123.12, 49.28], 'America/Anchorage': [-149.9, 61.2], 'Pacific/Honolulu': [-157.86, 21.3],
  'America/Mexico_City': [-99.13, 19.43], 'America/Sao_Paulo': [-46.63, -23.55], 'Europe/London': [-0.13, 51.5],
  'Europe/Paris': [2.35, 48.86], 'Europe/Berlin': [13.4, 52.52], 'Europe/Amsterdam': [4.9, 52.37],
  'Europe/Madrid': [-3.7, 40.42], 'Europe/Rome': [12.5, 41.9], 'Europe/Stockholm': [18.07, 59.33],
  'Asia/Tokyo': [139.69, 35.68], 'Asia/Seoul': [126.98, 37.57], 'Asia/Shanghai': [121.47, 31.23],
  'Asia/Singapore': [103.82, 1.35], 'Asia/Kolkata': [77.21, 28.61], 'Australia/Sydney': [151.21, -33.87],
  'Pacific/Auckland': [174.76, -36.85] };
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtB = (n) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return (i ? n.toFixed(1) : n) + ' ' + u[i]; };
const fmtBits = (bps) => { const u = ['b', 'Kb', 'Mb', 'Gb']; let i = 0; while (bps >= 1000 && i < 3) { bps /= 1000; i++; } return (i ? bps.toFixed(1) : Math.round(bps)) + ' ' + u[i]; };
const ago = (t) => { const s = Math.max(0, Date.now() / 1000 - t); return s < 60 ? Math.round(s) + 's ago' : s < 3600 ? Math.round(s / 60) + 'm ago' : s < 86400 ? (s / 3600).toFixed(1) + 'h ago' : (s / 86400).toFixed(1) + 'd ago'; };
const isV6 = (ip) => ip.includes(':');
const alpha = (hex, a) => hex + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0');
const hashHue = (n) => `hsl(${(n * 137.508) % 360} 75% 62%)`;
const api = (url) => fetch(url, { headers: { 'X-Pewpew': '1' } }).then((r) => r.json());

