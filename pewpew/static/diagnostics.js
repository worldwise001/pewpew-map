'use strict';
/* pewpew: the plain-text summary the About page's "Copy diagnostics" button puts on the clipboard (pure: no DOM, no page state).
   It is built only from the fields named here, so a field that is not named (an address, a token, a path, the home place, a MAC)
   cannot get in, whatever the server or the page hands over. */

// "3 h 5 min": a run time in seconds.
function uptimeText(sec) {
  const s = Math.max(0, Math.floor(+sec || 0)), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${m} min`;
  return m ? `${m} min` : `${s} s`;
}
const _day = (epoch) => (epoch ? new Date(epoch * 1000).toISOString().slice(0, 10) : 'unknown');
// "pewpew-map 0.1.0 (abc1234, modified)": the big line of the About page.
function versionLine(about) {
  const p = (about && about.pewpew) || {}, g = p.git;
  return `pewpew-map ${p.version || '?'}${g && g.commit ? ` (${g.commit}${g.dirty ? ', modified' : ''})` : ''}`;
}
function pewpathLine(about) {
  const p = (about && about.pewpath) || {};
  return `pewpath ${p.version || '?'}${p.kind ? ` (${p.kind})` : ''}`;
}
// counts: {hosts, routes} from the page; sources: /api/info's `sources`; now: epoch seconds (for ages).
function diagnosticsText(about, sources, counts, now = Date.now() / 1000, ago = (s) => `${Math.round(s / 86400)} d`) {
  const a = about || {}, cap = a.capture || {}, lines = [versionLine(a), pewpathLine(a)];
  lines.push(`capture: ${cap.source || '?'}${cap.iface ? ' on ' + cap.iface : ''}; history ${cap.retention ? Math.round(cap.retention / 3600) + ' h' : '?'}; apps ${cap.apps ? 'on' : 'off'}`);
  if (a.uptime != null) lines.push(`uptime: ${uptimeText(a.uptime)}`);
  for (const g of a.geo || []) {
    lines.push(g.kind === 'api' ? 'geo: IPinfo API (live)'
      : `geo: ${g.type || g.kind} (${g.kind}${g.flavour ? ', ' + g.flavour : ''}), built ${_day(g.built)}${g.built ? ', ' + ago(now - g.built) + ' old' : ''}`);
  }
  if (!(a.geo || []).length) lines.push('geo: none');
  const ip = a.ipinfo;
  if (ip) lines.push(`ipinfo api usage: ${ip.used ?? '?'} of ${ip.limit ?? '?'} in ${ip.month || '?'}`);
  const ss = (sources || []).map((s) => `${s.name}${s.ok === false ? ' (failing)' : s.stale ? ' (stale)' : ''}`);
  if (ss.length) lines.push(`sources: ${ss.join(', ')}`);
  if (counts) lines.push(`hosts: ${counts.hosts ?? '?'}; saved routes: ${counts.routes ?? '?'}`);
  return lines.join('\n') + '\n';
}
if (typeof module !== 'undefined') module.exports = { uptimeText, versionLine, pewpathLine, diagnosticsText };
