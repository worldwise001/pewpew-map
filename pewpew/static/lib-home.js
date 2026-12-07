/* pewpew helpers: the Home view (device names and makers, the ISP's routers as a graph and a tree, hand-offs to other networks, organisations, open layers, layout). */
'use strict';

// Label and sub-line for a home-view device. `hs` are its hosts, `label` is the host-label function.
// A router stays "Router" (its vendor goes in the sub line); a vendor-only guess reads "<vendor> device".
// What to say about who made a device when the OUI lookup gave no vendor: just its OUI (first three octets, "a4:83:e7"), with a
// lock in front of a locally administered (randomised) MAC, whose prefix names no maker. '' when the vendor is known (it is shown
// by name) or there is no MAC.
const LOCK = '\u{1F512}', RANDOM_NOTE = 'randomised address, so the prefix does not name a maker';
function makerNote(mac, vendor) {
  if (vendor || !mac) return '';
  const o = String(mac).toLowerCase().split(/[:-]/);
  if (o.length < 3 || !o.slice(0, 3).every((x) => /^[0-9a-f]{2}$/.test(x))) return '';
  return ('26ae'.includes(o[0][1]) ? LOCK + ' ' : '') + o.slice(0, 3).join(':');   // the locally-administered bit: a phone's per-network address, a VM
}
// The same for HTML: the lock carries the explanation as its tooltip.
function makerHtml(mac, vendor, esc) {
  const t = makerNote(mac, vendor);
  return t.startsWith(LOCK) ? `<span title="${esc(RANDOM_NOTE)}">${esc(t)}</span>` : esc(t);
}
// The device panel's "MAC changed" line from the server's short history (oldest first, current last: {oui, vendor, private,
// last}). '' when it never changed. Previous MACs read by their prefix ("a4:83:e7 Acme"), a randomised one with a lock.
function macChange(macs) {
  if (!macs || macs.length < 2) return '';
  const was = (e) => (e.private ? LOCK + ' ' : '') + e.oui + (e.vendor ? ' ' + e.vendor : '');
  return 'changed \u00b7 was ' + macs.slice(0, -1).reverse().map(was).join(', then ');
}
function deviceNaming(d, hs, label, isV6) {
  const v4 = hs.find((h) => !isV6(h.ip)) || hs[0];
  const primary = v4.ip;
  const named = hs.find((h) => h.label) || hs.find((h) => h.hostname) || hs.find((h) => h.names && h.names.length);
  let name;
  if (named) name = label(named);
  else if (d.kind === 'self') name = 'This machine';
  else if (d.kind === 'gateway') name = 'Router';
  else name = v4.vendor ? v4.vendor + ' device' : primary;
  const maker = !v4.vendor && d.kind !== 'self' ? makerNote((hs.find((h) => h.mac) || {}).mac, '') : '';   // no OUI answer: say what the MAC shows
  const sub = [name.includes(primary) ? '' : primary, (named || d.kind === 'gateway') && v4.vendor ? v4.vendor : maker,
    d.port && d.port !== 'self' ? '\u21c4 ' + d.port : ''].filter(Boolean).join(' \u00b7 ');
  return { primary, label: name, sub };
}
// What a router just past our ISP's edge is, from what pewpath says of its network: an exchange (it sits on an IXP's LAN), a
// transit/backbone network, a cloud or CDN (a datacenter network), another access network (a peer), or something else.
// A guess from the network's PeeringDB-style type, not from any contract: the UI says so.
const HANDOFF_KINDS = ['exchange', 'transit', 'peer', 'cloud / CDN', 'other'];
function handoffEvidence(h) {
  const none = { kind: 'other', src: 'none', why: 'no evidence', tag: 'no evidence' };
  if (!h) return none;
  if (h.ix) { const n = h.ix.name || (typeof h.ix === 'string' ? h.ix : ''); return { kind: 'exchange', src: 'exchange', why: `exchange address${n ? ': ' + n : ''} (the router sits on that exchange's range)`, tag: n || 'exchange address' }; }
  const rel = { upstream: ['transit', 'provider'], downstream: ['peer', 'customer'], neighbour: ['peer', 'peer'] }[h.rel];
  if (rel) return { kind: rel[0], src: 'bgp', why: `BGP: this network is a ${rel[1]} of the previous network (RIPEstat)`, tag: 'BGP ' + rel[1] };
  const labels = (h.badges || []).filter((b) => b && b.kind === 'network_type').map((b) => String(b.label || '')), t = labels.join(' ').toLowerCase();
  const typed = (kind) => ({ kind, src: 'type', why: `network type: ${labels.join(', ').replace(/\?/g, '')}`, tag: labels[0].replace(/\?/g, '') });
  if (/backbone|transit|nsp/.test(t)) return typed('transit');
  if (/datacenter|cloud|content|cdn/.test(t)) return typed('cloud / CDN');
  if (/residential|isp|cable|access|eyeball/.test(t)) return typed('peer');
  if ((h.badges || []).some((b) => b && b.kind === 'anonymizer')) return { kind: 'cloud / CDN', src: 'hosting', why: 'hosting provider address', tag: 'hosting provider' };
  return none;
}
const handoffKind = (h) => handoffEvidence(h).kind;
// The one handoff kind of a network, from the evidence of each router seen (an array of handoffEvidence results). Strongest
// evidence first: an exchange address, then a BGP relationship, then the network type (or a hosting provider's address); within
// one strength the most common kind wins (ties go to the stronger kind in HANDOFF_KINDS order); 'other' only when no router
// gave any evidence. A network is never split across kinds because of the city a router sat in. Returns {kind, src, why, tag,
// votes: Map kind -> routers, n}: why is the full explanation, tag a short form for a row.
function networkKind(evs) {
  const votes = new Map();
  for (const e of evs) votes.set(e.kind, (votes.get(e.kind) || 0) + 1);
  let pool = [];
  for (const src of ['exchange', 'bgp', 'type', 'hosting']) { pool = evs.filter((e) => e.src === src || (src === 'type' && e.src === 'hosting' && !evs.some((x) => x.src === 'type'))); if (pool.length) break; }
  let best = null;
  for (const k of HANDOFF_KINDS) { const c = pool.filter((e) => e.kind === k).length; if (c && (!best || c > pool.filter((e) => e.kind === best).length)) best = k; }
  const win = best ? pool.find((e) => e.kind === best) : { kind: 'other', src: 'none', why: 'no evidence', tag: 'no evidence' };
  const n = evs.length, votesText = HANDOFF_KINDS.filter((k) => votes.get(k)).map((k) => `${votes.get(k)} ${k}`).join(', ');
  const why = n > 1 ? `${n} routers: ${votesText}. ${win.src === 'none' ? win.why : `Decided by: ${win.why}${pool.length < n ? ' (the strongest evidence wins: exchange address, then BGP, then network type)' : ''}`}` : win.why;
  return { kind: win.kind, src: win.src, why, tag: win.tag, votes, n };
}
// The pathways that stay inside our own ISP. isp: its ASN. A route counts when its first public router is the ISP's; the ISP's
// routers then form the trunk (a tree in path order, by network and city), and the first router after them is the handoff,
// grouped by kind. Routes that never show an ISP router (its hops were not saved) hand off at the first network seen and
// are also in `direct`; routes with no usable hop at all go to `outside`, routes that never leave the ISP to `inside`. Returns {trunk, handoffs: Map kind -> {kind, dests, pk, nets: [{id, asn, as_name, city, cc, ix, dests, pk}]}, outside, inside}.
function ispRoutes(routes, hosts, isp, weightOf = () => 0) {
  const trunk = { id: '', depth: -1, dests: new Set(), routers: new Set(), pk: 0, children: new Map() }, handoffs = new Map(), outside = new Set(), inside = new Set(), direct = new Set(), exits = [], leaves = [], asnEv = new Map();
  for (const [dest, v] of routes) {
    if (!routeHostOk(hosts.get(dest))) continue;
    const gs = routeGroups(dest, v), w = weightOf(dest) || 0;
    if (!gs.length) { outside.add(dest); continue; }
    let n = 0, node = trunk;
    if (String(gs[0].h.asn) === String(isp)) {   // the ISP's own routers, in path order
      trunk.dests.add(dest); trunk.pk += w;
      while (n < gs.length && String(gs[n].h.asn) === String(isp)) {
        const { key, h, ips } = gs[n];
        let c = node.children.get(key);
        if (!c) { c = { id: node.id ? node.id + '>' + key : key, asn: h.asn, as_name: h.as_name || '', city: h.city || '', cc: h.cc || '', depth: node.depth + 1,
          dests: new Set(), routers: new Set(), pk: 0, children: new Map() }; node.children.set(key, c); }
        c.dests.add(dest); ips.forEach((ip) => c.routers.add(ip)); c.pk += w;
        node = c; n++;
      }
    } else direct.add(dest);   // none of the ISP's routers were saved (hidden or unnumbered hops): the first network seen is where it left
    let next = gs[n];
    if (!next) {   // no hop past the ISP answered: where it left is the destination's own network, when that is known
      const dn = destNetOf(hosts.get(dest), isp);
      if (!dn) { inside.add(dest); continue; }
      next = { key: 'AS' + dn.asn, h: { asn: dn.asn, as_name: dn.name } };
    }
    leaves.push({ dest, w, from: node.id, next });
    const evs = asnEv.get(String(next.h.asn)) || [];
    evs.push(handoffEvidence(next.h)); asnEv.set(String(next.h.asn), evs);
  }
  const kindOf = new Map([...asnEv].map(([asn, evs]) => [asn, networkKind(evs)]));   // one kind per network, whatever its cities say
  for (const { dest, w, from, next } of leaves) {
    const ev = kindOf.get(String(next.h.asn)), kind = ev.kind;
    exits.push({ from, kind, dest });   // where it left the ISP's own routers ('' when none were saved)
    let k = handoffs.get(kind);
    if (!k) { k = { kind, dests: new Set(), pk: 0, nets: new Map() }; handoffs.set(kind, k); }
    k.dests.add(dest); k.pk += w;
    let net = k.nets.get(next.key);
    if (!net) { net = { id: kind + '#' + next.key, asn: next.h.asn, as_name: next.h.as_name || '', city: next.h.city || '', cc: next.h.cc || '', ix: next.h.ix ? (next.h.ix.name || String(next.h.ix)) : '', ev, dests: new Set(), pk: 0 }; k.nets.set(next.key, net); }
    net.dests.add(dest); net.pk += w;
  }
  for (const k of handoffs.values()) for (const net of k.nets.values()) net.org = orgOf(net.asn, net.as_name);   // the panel lists networks of one organisation together
  for (const k of handoffs.values()) k.nets = [...k.nets.values()].sort((a, b) => b.pk - a.pk || b.dests.size - a.dests.size);
  return { trunk: sortTree(trunk), handoffs, outside, inside, direct, exits };
}
// Amazon's networks, by what a hop says about itself (its ASN, AS name, owner or hostname): its unannounced routers and its
// edge addresses are still Amazon's, and they all stand for one node.
// The network a destination itself belongs to, from what the map knows of the host: Amazon's (see destAmazon), else its own ASN
// when that is not the ISP's. Used when no hop past the ISP answered, so the leaf is still named for where the traffic ends up.
const destNetOf = (h, isp) => {
  if (!h) return null;
  if (destAmazon(h)) return { asn: 16509, name: 'AMAZON-02 - Amazon.com, Inc., US', amz: true };
  const a = h.asn;
  return a && a.asn && String(a.asn) !== String(isp) ? { asn: a.asn, name: a.name || '' } : null;
};
const AMAZON_ASN = new Set(['16509', '14618', '8987', '38895']);
// A destination that is Amazon's by what the map knows of the host: its ASN, a published AWS range, or an amazonaws.com name.
const destAmazon = (h) => !!h && (AMAZON_ASN.has(String(h.asn?.asn ?? h.asn)) || h.geo?.cloud?.provider === 'aws' || AMAZON_NAME.test(h.asn?.name || '') || /amazonaws\.com\b/i.test(`${h.hostname || ''} ${(h.names || []).join(' ')}`));
// Registry network names of Amazon's: AMAZON-02, AMAZO-4, AMAZO-ZIAD ... (RDAP netnames and AS names): any word starting 'amazo'.
const AMAZON_NAME = /(^|[^a-z0-9])amazo/i;
const isAmazon = (h) => AMAZON_ASN.has(String(h.asn)) || AMAZON_NAME.test(`${h.as_name || ''} ${h.owner || ''}`) || /amazonaws\.com\b|\baws\b/i.test(h.name || '');
// The way out of the house as the routers actually seen, for the home view's force graph. One node per router (by IP; one
// per network and city when a hop has no address), linked in the order the hops were seen, so it is the observed tree of
// paths out. The ISP's stretch is the run of hops at the start of a route that belong to the ISP's ASN or are unannounced
// (no ASN, not on an exchange); the first hop beyond it is where the route left. Each distinct network entered there gets
// one 'exit' node ("Internet · Hurricane Electric (AS6939)"; its later hops are not drawn), so the tree ends in several
// Internet endpoints. Nothing is invented: a
// hop that never replied is just bridged by the link between its neighbours. Runs of `minRun`+ routers that no route
// enters, leaves or ends inside except at their ends, and that stay in one network, collapse into one 'run' node
// unless their first router's id is in `open`. Returns {nodes, links: [{a, b, dests}], maxDepth}; nodes {id, kind:
// 'router'|'run'|'exit', depth, ip, name, net, unannounced, asn, as_name, city, cc, ttls: sorted, dests: Set, pk, label, sub,
// ids and ips (run), entries (exit: [{ip, name, city, ttls}], where the network was entered)}; link end 'gw' is the gateway. Routes to hosts with no
// known place are left out (routeHostOk).
// The addresses of a collapsed run for its grey line: the first alone, or first .. last when that stays short.
const runIps = (ips) => (ips.length < 2 ? ips[0] || '' : `${ips[0]} – ${ips[ips.length - 1]}`.length <= 34 ? `${ips[0]} – ${ips[ips.length - 1]}` : ips[0]);
// group: {layers: true, expand: Set of step numbers, cap: 8} lays the stretch out in layers: every step is one 'r:L<step>' node
// (the single trunk) unless the user expanded it (`expand`, see layersOpen): then a step with 2+ routers shows each router as its
// own node (r:<address>), the busiest `cap` of them, the rest as one 'more' node. Nothing expands by itself. Links join the routers a route passed in turn.
// group: one node per step along the ISP's stretch (all its routers seen at that step, whatever their address), not one per
// router, and each cloud keeps only its busiest incoming link, so the result is a trunk with leaves rather than a mesh.
function ispRouterGraph(routes, hosts, isp, weightOf = () => 0, open = new Set(), minRun = 3, names = [], group = false) {
  const nodes = new Map(), links = new Map();
  const node = (id, init) => {
    let n = nodes.get(id);
    if (!n) { n = { id, dests: new Set(), pk: 0, ttls: new Set(), ...init }; nodes.set(id, n); }
    return n;
  };
  const touch = (n, dest, w, ttls, depth) => {
    if (!n.dests.has(dest)) { n.dests.add(dest); n.pk += w; }
    for (const t of ttls) if (t != null) n.ttls.add(t);
    if (depth != null) n.depth = Math.min(n.depth ?? depth, depth);
  };
  const link = (a, b, dest) => {
    const k = a + '>' + b;
    let l = links.get(k);
    if (!l) { l = { a, b, dests: new Set() }; links.set(k, l); }
    l.dests.add(dest);
  };
  // A hop is the ISP's when its ASN is, when it is unannounced (no ASN, not on an exchange), or when its network name is of the
  // same family as the ISP's names (the ISP's AS name, and the names of its own announced hops: EXAMPLE-ICN21 ~ Bell Canada).
  const STOP = new Set(['canada', 'communications', 'network', 'networks', 'internet', 'telecom', 'telecommunications', 'limited', 'services', 'global', 'group', 'company', 'systems', 'america', 'american']);
  const toks = (s) => (String(s || '').toLowerCase().match(/[a-z]{4,}/g) || []).filter((t) => !STOP.has(t));
  const fam = new Set(names.flatMap(toks));
  for (const [, v] of routes) for (const h of hopSeq(v)) if (String(h.asn) === String(isp)) toks(h.as_name).forEach((t) => fam.add(t));
  const ours = (h) => !isAmazon(h) && (String(h.asn) === String(isp) || (!h.asn && !h.ix) || toks(`${h.as_name || ''} ${h.owner || ''}`).some((t) => [...fam].some((f) => t.startsWith(f))));
  const ispNet = String(names[0] || '').split(' - ').pop().replace(/,.*$/, '').trim();
  const prep = (dest, v) => {   // the answering hops of a route, deduplicated, Amazon's marked (silent hops are simply absent)
    const hs = [];
    for (const h of hopSeq(v)) {
      if (!h || h.private || h.ip === dest || (!h.ip && !(h.asn && h.city))) continue;
      const key = h.ip || `${h.asn}|${h.city}`, last = hs[hs.length - 1];
      if (last && last.key === key) last.ttls.push(h.ttl); else hs.push({ key, h, ttls: [h.ttl] });
    }
    // An unannounced router after an Amazon one, or in the tail of a route to an AWS address, is Amazon's too.
    const aws = hosts.get(dest)?.geo?.cloud?.provider === 'aws';
    let lastAnn = -1;
    hs.forEach((x, j) => { x.amz = isAmazon(x.h); if (x.h.asn && !x.amz) lastAnn = j; });
    hs.forEach((x, j) => { if (!x.amz && !x.h.asn && !x.h.ix && ((j && hs[j - 1].amz) || (aws && lastAnn >= 0 && j > lastAnn))) x.amz = true; });
    return hs;
  };
  const lay = group && group.layers ? group : null, cap = lay ? lay.cap || 8 : 0;
  const layerOf = new Map(), layerKeys = new Map(), keyDests = new Map();   // layered mode: each router's step (its first), a step's routers busiest first
  if (lay) {
    for (const [dest, v] of routes) {
      if (!routeHostOk(hosts.get(dest))) continue;
      const hs = prep(dest, v);
      for (let i = 0; i < hs.length && !hs[i].amz && ours(hs[i].h); i++) {
        const k = hs[i].key;
        if (!layerOf.has(k) || i + 1 < layerOf.get(k)) layerOf.set(k, i + 1);
        if (!keyDests.has(k)) keyDests.set(k, new Set());
        keyDests.get(k).add(dest);
      }
    }
    for (const [k, L] of layerOf) { if (!layerKeys.has(L)) layerKeys.set(L, []); layerKeys.get(L).push(k); }
    for (const ks of layerKeys.values()) ks.sort((a, b) => keyDests.get(b).size - keyDests.get(a).size || (a < b ? -1 : 1));
  }
  const expanded = (L) => { const n = (layerKeys.get(L) || []).length; return !!lay && n >= 2 && !!(lay.expand && lay.expand.has(L)); };
  for (const [dest, v] of routes) {
    if (!routeHostOk(hosts.get(dest))) continue;
    const w = weightOf(dest) || 0, hs = prep(dest, v);
    const netOf = (x) => (x.amz ? 'AS16509' : x.h.asn ? 'AS' + x.h.asn : hopNet(x.h) || 'unknown');
    let prev = 'gw', i = 0;
    while (i < hs.length && !hs[i].amz && ours(hs[i].h)) {
      const { key, h, ttls } = hs[i];
      const L = lay ? layerOf.get(key) : i + 1;
      let n;
      if (lay && expanded(L)) {
        if (layerKeys.get(L).indexOf(key) < cap) n = node('r:' + key, { kind: 'router', layered: true, layer: L, ip: h.ip || '', name: h.name || '', net: ispNet || hopNet(h), unannounced: false, asn: isp, as_name: '', city: h.city || '', cc: '' });
        else { n = node('m:L' + L, { kind: 'more', layer: L, ip: '', name: '', net: ispNet || hopNet(h), asn: isp, addrs: new Set() }); if (h.ip) n.addrs.add(h.ip); }
      } else if (group) {
        n = node('r:L' + L, { kind: 'router', layer: L, ip: '', name: '', net: ispNet || hopNet(h), unannounced: false, asn: isp, as_name: '', city: '', cc: '', addrs: new Set() });
        if (h.ip) n.addrs.add(h.ip);
      } else n = node('r:' + key, { kind: 'router', ip: h.ip || '', name: h.name || '', net: hopNet(h), unannounced: !h.asn, asn: h.asn, as_name: h.as_name || '', city: h.city || '', cc: h.cc || '' });
      touch(n, dest, w, ttls, L);
      if (n.id !== prev) link(prev, n.id, dest);
      prev = n.id; i++;
    }
    const next = hs[i];
    const dn = !next && destNetOf(hosts.get(dest), isp);
    if (dn) {   // no hop past the ISP answered, but the destination's own network is known: it left towards that, off the last ISP router
      const nm = dn.amz ? 'Amazon (AS16509)' : `${String(dn.name).split(' - ').pop().replace(/,.*$/, '').trim() || 'AS' + dn.asn} (AS${dn.asn})`.replace(/^(AS\d+) \(AS\d+\)$/, '$1');
      const xa = node('x:AS' + dn.asn, { kind: 'exit', asn: dn.asn, as_name: dn.name || '', net: nm, entries: new Map() });
      touch(xa, dest, w, []);
      link(prev, xa.id, dest);
      continue;
    }
    if (!next) {   // never left the ISP's own routers, or no usable hop at all: the catch-all, hung off the gateway (WAN)
      const xo = node('x:other', { kind: 'exit', asn: null, net: 'Other', other: true, entries: new Map() });
      touch(xo, dest, w, []);
      link(prev, xo.id, dest);   // off the last ISP router it traversed (the gateway when none was seen)
      continue;
    }
    const nk = netOf(next);
    const name = next.amz ? 'Amazon (AS16509)' : (next.h.asn ? String(next.h.as_name || '').split(' - ').pop().replace(/,.*$/, '') + ` (AS${next.h.asn})` : hopNet(next.h) || 'unknown network').trim();
    const xn = node('x:' + nk, { kind: 'exit', asn: next.amz ? 16509 : next.h.asn, as_name: next.amz ? 'AMAZON-02 - Amazon.com, Inc., US' : next.h.as_name || hopNet(next.h), net: name, entries: new Map() });
    const run = [];   // the hops of that network where the route enters it
    for (let j = i; j < hs.length && netOf(hs[j]) === nk; j++) run.push(hs[j]);
    touch(xn, dest, w, run.flatMap((r) => r.ttls));
    link(prev, xn.id, dest);
    const en = xn.entries.get(next.key) || { ip: next.h.ip || '', name: next.h.name || '', city: next.h.city || '', ttls: new Set() };
    next.ttls.forEach((t) => t != null && en.ttls.add(t)); xn.entries.set(next.key, en);
  }
  if (group) {   // a cloud hangs off one hop: the one most of its destinations left the ISP at
    const best = new Map();
    for (const l of links.values()) if (nodes.get(l.b)?.kind === 'exit') { const c = best.get(l.b); if (!c || l.dests.size > c.dests.size || (l.dests.size === c.dests.size && l.a < c.a)) best.set(l.b, l); }
    for (const [k, l] of [...links]) if (nodes.get(l.b)?.kind === 'exit' && best.get(l.b) !== l) links.delete(k);
  }
  let maxDepth = 0;
  for (const n of nodes.values()) if (n.kind === 'router' || n.kind === 'more') maxDepth = Math.max(maxDepth, n.depth);
  for (const n of nodes.values()) {
    if (n.kind === 'exit') {
      n.depth = maxDepth + 1;
      n.entries = [...n.entries.values()].map((e) => ({ ...e, ttls: [...e.ttls].sort((x, y) => x - y) })).sort((x, y) => (x.ttls[0] ?? 99) - (y.ttls[0] ?? 99));
      n.label = n.net;
      n.sub = `${n.dests.size} destination${n.dests.size === 1 ? '' : 's'}`;
    } else if (n.kind === 'more') {   // the routers of an expanded step that did not fit
      n.ips = [...n.addrs].sort(); n.n = n.ips.length; n.label = `+${n.n} more`; n.sub = 'click to list';
    } else if (n.layered) {   // one router of an expanded step: its name (when known) over its address
      n.label = n.name || n.ip; n.sub = n.name ? n.ip : ''; n.ips = n.ip ? [n.ip] : []; n.n = 1;
    } else if (n.addrs) {   // a step of the trunk: the ISP's name and how many routers answered there, then their addresses
      n.ips = [...n.addrs].sort(); n.n = n.ips.length; n.ip = n.ips.length === 1 ? n.ips[0] : '';
      n.label = n.n > 1 ? `${n.net} · ${n.n} routers` : n.net || n.ip; n.sub = n.net && n.n === 1 ? n.ip : runIps(n.ips);
    } else { n.label = n.net || n.ip || `AS${n.asn}`; n.sub = n.net && n.ip ? n.ip : ''; }   // the network (or the address alone) is the title; the address is the grey line under it
    n.ttls = [...n.ttls].sort((x, y) => x - y);
  }
  const outs = new Map(), ins = new Map();
  for (const l of links.values()) {
    if (!outs.has(l.a)) outs.set(l.a, []); outs.get(l.a).push(l);
    if (!ins.has(l.b)) ins.set(l.b, []); ins.get(l.b).push(l);
  }
  const chain = (n) => {
    const i = ins.get(n.id), o = outs.get(n.id);
    return n.kind === 'router' && i && o && i.length === 1 && o.length === 1 && i[0].dests.size === n.dests.size && o[0].dests.size === n.dests.size;
  };
  const nextOf = (n) => nodes.get(outs.get(n.id)[0].b), prevOf = (n) => nodes.get(ins.get(n.id)[0].a);
  const sameNet = (x, y) => x && y && x.kind === 'router' && y.kind === 'router' && x.net === y.net;
  const alias = new Map(), seen = new Set();
  const byDepth = [...nodes.values()].filter((n) => n.kind === 'router').sort((x, y) => x.depth - y.depth);
  for (const n of byDepth) {
    if (seen.has(n.id) || !chain(n)) continue;
    const pred = prevOf(n);
    if (pred && chain(pred) && sameNet(pred, n)) continue;   // not the start of a run
    const run = [];
    for (let c = n; c && chain(c) && !seen.has(c.id) && (!run.length || sameNet(run[run.length - 1], c)); c = nextOf(c)) { run.push(c); seen.add(c.id); }
    if (run.length < minRun || open.has(run[0].id)) continue;
    const id = 'c:' + run[0].id, ttls = [...new Set(run.flatMap((r) => r.ttls))].sort((x, y) => x - y);
    const cities = [...new Set(run.map((r) => r.city).filter(Boolean))];
    nodes.set(id, { id, kind: 'run', depth: run[0].depth, ids: run.map((r) => r.id), ips: run.map((r) => r.ip).filter(Boolean), n: run.length, ttls, dests: run[0].dests, pk: run[0].pk, asn: run[0].asn, as_name: run[0].as_name, net: run[0].net, unannounced: run[0].unannounced,
      label: `${run[0].net ? run[0].net + ' · ' : ''}${run.length} routers`, sub: runIps(run.map((r) => r.ip).filter(Boolean)), cities });
    for (const r of run) { nodes.delete(r.id); alias.set(r.id, id); }
  }
  const out = new Map();
  for (const l of links.values()) {
    const a = alias.get(l.a) || l.a, b = alias.get(l.b) || l.b;
    if (a === b) continue;
    const k = a + '>' + b;
    let o = out.get(k);
    if (!o) { o = { a, b, dests: new Set() }; out.set(k, o); }
    l.dests.forEach((d) => o.dests.add(d));
  }
  const res = { nodes: [...nodes.values()], links: [...out.values()], maxDepth };
  return group ? tagOrgs(res) : res;
}
// The organisation behind a network, so one node can stand for all of its ASNs. provider: the provider fact for an address when
// there is one ('Amazon Web Services', 'Lumen (Level 3)'); then Amazon's ASNs and registry names, a small table of well-known
// ASNs, the first word of the network's name for the few big names below; else the name with legal suffixes, country code and
// trailing numbers stripped, so 'Foo Networks, Inc.' and 'FOO-NET-2 - Foo Networks LLC' meet. Returns {key, label, known}:
// known is true for the organisations named here (their node is titled for the organisation even with a single ASN).
const ORG_LABEL = { akamai: 'Akamai', google: 'Google', amazon: 'Amazon', cloudflare: 'Cloudflare', microsoft: 'Microsoft', apple: 'Apple', meta: 'Meta', fastly: 'Fastly', lumen: 'Lumen (Level 3)' };
const ORG_ASN = new Map(Object.entries({
  akamai: [20940, 16625, 12222, 17204, 21342, 21357, 34164, 35994], google: [15169, 396982, 36040, 19527, 36492, 36384, 43515], lumen: [3356, 3549, 3561, 209, 4323],
  cloudflare: [13335], microsoft: [8075, 8068, 8069, 8070, 8071], apple: [714, 6185], meta: [32934], fastly: [54113] }).flatMap(([k, v]) => v.map((a) => [a, k])));
const ORG_WORD = { akamai: 'akamai', google: 'google', amazon: 'amazon', cloudflare: 'cloudflare', microsoft: 'microsoft', apple: 'apple', facebook: 'meta', meta: 'meta', fastly: 'fastly', lumen: 'lumen', centurylink: 'lumen' };
const LEGAL = new Set(['inc', 'llc', 'ltd', 'limited', 'gmbh', 'bv', 'ab', 'as', 'sa', 'co', 'corp', 'corporation', 'company', 'plc', 'ag', 'srl', 'sas', 'pty']);
function orgOf(asn, name = '', provider = '') {
  const words = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const word = (t) => { const w = words(t); return w[0] === 'level' && /^3/.test(w[1] || '') ? 'lumen' : ORG_WORD[w[0]]; };
  const known = (k) => ({ key: k, label: ORG_LABEL[k], known: true });
  if (provider) { const k = word(provider); if (k) return known(k); const w = words(provider).filter((x) => !LEGAL.has(x)); if (w.length) return { key: w.join(' '), label: String(provider), known: true }; }
  if (AMAZON_ASN.has(String(asn)) || AMAZON_NAME.test(name)) return known('amazon');
  if (ORG_ASN.has(+asn)) return known(ORG_ASN.get(+asn));
  const tail = String(name || '').split(' - ').pop().replace(/,\s*[A-Z]{2}\s*$/, '').trim();   // 'AKAMAI-ASN1 - Akamai International B.V., NL' -> the registered name
  const k = word(tail) || word(name);
  if (k) return known(k);
  const w = words(tail).map((x) => x.replace(/\d+$/, '')).filter((x) => x && !LEGAL.has(x));
  return { key: w.join(' ') || String(asn || tail).toLowerCase(), label: tail.replace(/,.*$/, '').trim() || 'AS' + asn, known: false };
}
// Mark each cloud (exit) node of an ispRouterGraph result with its organisation (org: {key, label, known}), which the layout
// uses to seat networks of one organisation side by side. The nodes themselves stay one per network. Returns the same graph.
function tagOrgs(g, providerOf = () => '') {
  for (const n of g.nodes) if (n.kind === 'exit' && !n.other) n.org = orgOf(n.asn, n.as_name || n.net, providerOf(n));
  return g;
}
// The organisations that have two or more cloud nodes, for the cluster label under them: [{key, label, text, ids}], ids the
// node ids of the cluster; text 'Akamai \u00b7 3 networks'.
function orgClusters(nodes) {
  const by = new Map();
  for (const n of nodes) if (n.kind === 'exit' && n.org) { if (!by.has(n.org.key)) by.set(n.org.key, { key: n.org.key, label: n.org.label, ids: [] }); by.get(n.org.key).ids.push(n.id); }
  return [...by.values()].filter((c) => c.ids.length > 1).map((c) => ({ ...c, text: `${c.label} \u00b7 ${c.ids.length} networks` }));
}
// Put a synthetic WAN node between the gateway and everything beyond it (the first ISP hops, or an exit when no hop was
// seen), so the router has one link out. g: an ispRouterGraph result; ip: the machine's public address ('' when unknown).
// The node is not a router: kind 'wan', depth 0, carrying every destination. Returns a new graph; g unchanged when empty.
function addWan(g, ip = '') {
  if (!g || !g.nodes.length) return g;
  const dests = new Set(), links = [];
  for (const l of g.links) {
    if (l.a !== 'gw') { links.push(l); continue; }
    l.dests.forEach((d) => dests.add(d));
    links.push({ a: 'wan', b: l.b, dests: l.dests });
  }
  if (!dests.size) return g;
  const wan = { id: 'wan', kind: 'wan', depth: 0, ip, dests, pk: 0, ttls: [], label: ip ? `WAN · ${ip}` : 'WAN', sub: '' };
  return { nodes: [wan, ...g.nodes], links: [{ a: 'gw', b: 'wan', dests }, ...links], maxDepth: g.maxDepth };
}
// Which steps of an ISP's stretch the user expanded, kept by a stable key (the network and the step number, never an array
// position or an address list), so new traceroute data, a poll or a relayout never changes it. All collapsed by default.
const layerKey = (net, L) => `${net}:${L}`;
const layersOpen = (state, net) => new Set([...state].filter((k) => k.startsWith(net + ':')).map((k) => +k.slice(String(net).length + 1)).filter((L) => L >= 1));
const toggleLayer = (state, net, L) => { const t = new Set(state), k = layerKey(net, L); if (t.has(k)) t.delete(k); else t.add(k); return t; };
const layersToJson = (state) => JSON.stringify([...state].sort().slice(0, 200));
function layersFromJson(text) {   // anything unreadable is "all collapsed"
  try { const a = JSON.parse(text); return new Set(Array.isArray(a) ? a.filter((k) => typeof k === 'string' && /^[^:]+:\d{1,3}$/.test(k)).slice(0, 200) : []); } catch { return new Set(); }
}
// Whether the Home graph draws the ISP's router hops (and their layers) between the WAN and the clouds. On; when false the clouds
// hang straight from the WAN (hideHops) and the hop panels and tooltip lines go quiet.
const SHOW_ISP_HOPS = true;
// The way-out graph without its hops: every router, run and "more" node goes, and each cloud (exit) hangs from the WAN by one link
// carrying all its destinations. Returns a new graph; g unchanged without a WAN node.
function hideHops(g) {
  if (!g || !g.nodes.some((n) => n.id === 'wan')) return g;
  const nodes = g.nodes.filter((n) => n.kind === 'wan' || n.kind === 'exit');
  const links = [g.links.find((l) => l.a === 'gw' && l.b === 'wan')].filter(Boolean);
  for (const n of nodes) if (n.kind === 'exit') links.push({ a: 'wan', b: n.id, dests: n.dests });
  return { nodes, links, maxDepth: 1 };
}
// How a link's recent traffic pulls its two nodes together, for the home layout. act: the link's smoothed activity (the same
// number that thickens it). Log-scaled against `max`, then quantised into 5 buckets so the layout only moves when a link
// crosses one: scale is the distance multiplier (1.3 idle ... 0.7 busiest), strength the multiplier on the link strength
// (1 ... 1.5). Monotonic, clamped, and equal inputs give equal outputs.
function linkPull(act, max = 8) {
  const t = Math.min(1, Math.max(0, Math.log1p(Math.max(0, +act || 0)) / Math.log1p(max))), bucket = Math.round(t * 4);
  return { bucket, scale: 1.3 - 0.6 * (bucket / 4), strength: 1 + 0.5 * (bucket / 4) };
}
// Opacity of a link on the way out of the house: it brightens with the traffic behind it (act), except the backbone between
// the pinned router and WAN, which is a fixed solid line at full opacity (its width alone follows traffic).
function ispLinkAlpha(act, backbone = false) { return backbone ? 1 : Math.min(0.75, 0.25 + (+act || 0) * 0.05); }
// A tidy tree over the way-out graph, rooted at the WAN node: each node hangs from its busiest incoming link (most
// destinations, then the smaller id), siblings run in a stable order (first TTL seen, then id), so a new node only shifts
// the nodes after it and traffic never reorders anything.
// Leaves take consecutive slots and a parent sits at the middle of its children, so no two nodes of one level are closer than
// one unit. Returns Map id -> {level, off, parent}: level counts outward from the root (0), off is the sideways position in
// units, the root at 0. Nodes the root cannot reach are left out.
function ispTree(g, root = 'wan') {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  if (!byId.has(root)) return new Map();
  const parent = new Map(), w = new Map();
  for (const l of g.links) {
    if (l.b === root || !byId.has(l.a) || !byId.has(l.b)) continue;
    const n = l.dests.size, cur = w.get(l.b);
    if (!cur || n > cur.n || (n === cur.n && l.a < cur.a)) { w.set(l.b, { a: l.a, n }); parent.set(l.b, l.a); }
  }
  const kids = new Map();
  for (const [c, p] of parent) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(c); }
  const ttl = (id) => byId.get(id).ttls?.[0] ?? 99;   // a stable order: the TTL a node was first seen at, then its id
  for (const ks of kids.values()) ks.sort((a, b) => ttl(a) - ttl(b) || (a < b ? -1 : 1));
  const out = new Map(), seen = new Set([root]);
  let slot = 0;
  const place = (id, level) => {
    const ks = (kids.get(id) || []).filter((k) => !seen.has(k));
    ks.forEach((k) => seen.add(k));
    if (!ks.length) { out.set(id, { level, off: slot++, parent: parent.get(id) || null }); return; }
    const hopKids = ks.filter((k) => (kids.get(k) || []).length);
    if (hopKids.length === 1) {   // a trunk: the one onward hop stays in this node's column, its leaves fan out either side (the nearer the end, the nearer the middle)
      const leaves = ks.filter((k) => k !== hopKids[0]), h = Math.floor(leaves.length / 2);
      for (const k of leaves.slice(0, h)) place(k, level + 1);
      place(hopKids[0], level + 1);
      for (const k of leaves.slice(h)) place(k, level + 1);
      out.set(id, { level, off: out.get(hopKids[0]).off, parent: parent.get(id) || null });
      return;
    }
    ks.forEach((k) => place(k, level + 1));
    out.set(id, { level, off: (out.get(ks[0]).off + out.get(ks[ks.length - 1]).off) / 2, parent: parent.get(id) || null });
  };
  place(root, 0);
  const mid = out.get(root).off;
  for (const v of out.values()) v.off -= mid;
  return out;
}
// Fixed screen positions for the tree from ispTree, growing UPWARD from the WAN node: a node `level` steps above it, `off` units
// to the side (centred on `cx`). The spacings shrink from `dx`/`dy` (to a floor) so the tree fits `box` {w, top, margin}: wide
// enough for its leaves, tall enough for its depth, never above `top`. A pure function of the tree, so equal trees give equal
// spots. Returns Map id -> {x, y}.
// Cloud names slant up and to the right at this angle (degrees); two lines of text (lineH px) stay clear of the next slanted
// label when the leaves are at least lineH / sin(angle) apart, whatever the names' lengths (they run parallel).
const LABEL_SLANT = 40;
const slantGap = (lineH = 26, deg = LABEL_SLANT) => lineH / Math.sin((deg * Math.PI) / 180);
function ispTreeSpots(tree, wan, cx, box, dx = 90, dy = 56) {
  const parents = new Set([...tree.values()].map((t) => t.parent));
  const top = Math.max(0, ...[...tree.entries()].filter(([id]) => parents.has(id)).map(([, t]) => t.level)) + 1;   // the leaves share one row above the last hop
  const lvOf = (id, t) => (parents.has(id) ? t.level : Math.max(t.level, top));
  const offs = [...tree.values()].map((t) => t.off), lv = Math.max(1, top);
  const span = Math.max(1, Math.max(...offs, 0) - Math.min(...offs, 0)), mid = offs.length ? (Math.min(...offs) + Math.max(...offs)) / 2 : 0;
  const sx = Math.max(box.minGap || 34, Math.min(dx, ((box.w || 800) - 2 * (box.margin || 80) - (box.right || 0)) / span));   // box.right: room for slanted names past the last leaf
  const sy = Math.max(26, Math.min(dy, (wan.y - (box.top ?? 60)) / lv));
  const out = new Map();
  for (const [id, t] of tree) out.set(id, { x: cx + (t.off - mid) * sx, y: wan.y - lvOf(id, t) * sy });
  return out;
}
// Fixed screen positions for the layered way out, growing UPWARD from WAN (wan {x, y}, centred on cx): step k's routers side by
// side in one row, k rows above WAN, every cloud on the top row, every row centred over WAN. Within a row the heaviest node
// (traffic, else destinations) sits in the middle, the next either side, the lightest at the edges, so the picture is
// symmetric whatever order things arrived in; a 'more' node is always last. The weight is bucketed (powers of two) and ties
// break by first TTL then id, so a node only moves when its traffic doubles or something is added. Spacing shrinks to fit box
// {w, top, margin, minGap, right, rowMin} (rows never closer than rowMin, 40 by default; then the caller zooms to fit). A pure function of the graph.
// Returns Map id -> {x, y}.
function ispLayers(g, wan, cx, box, dx = 96, dy = 64) {
  const layers = new Map(), leaves = [];
  for (const n of g.nodes) {
    if (n.id === 'wan') continue;
    if (n.kind === 'exit') leaves.push(n);
    else { const L = n.layer || n.depth || 1; if (!layers.has(L)) layers.set(L, []); layers.get(L).push(n); }
  }
  const bucket = (n) => Math.round(Math.log2(1 + (n.pk || 0) + (n.dests ? n.dests.size : 0)));
  const rank = (a, b) => (a.kind === 'more') - (b.kind === 'more') || bucket(b) - bucket(a) || (a.ttls?.[0] ?? 99) - (b.ttls?.[0] ?? 99) || (a.id < b.id ? -1 : 1);
  const centreOut = (ns) => {   // heaviest in the middle, then alternately right and left; a 'more' node stays at the far right
    const sorted = ns.slice().sort(rank), more = sorted.filter((n) => n.kind === 'more'), rest = sorted.filter((n) => n.kind !== 'more'), left = [], right = [];
    rest.slice(1).forEach((n, i) => (i % 2 ? left : right).push(n));
    const row = [...left.reverse(), ...rest.slice(0, 1), ...right, ...more];
    row.mid = left.length;   // the index of the heaviest: it sits on the centre line (the row is centred to within half a slot)
    return row;
  };
  const K = Math.max(0, ...layers.keys()), pos = new Map();
  let widest = 1;
  for (let L = 1; L <= K; L++) {
    const ns = centreOut(layers.get(L) || []);
    ns.forEach((n, i) => pos.set(n.id, i - ns.mid));
    layers.set(L, ns); widest = Math.max(widest, ns.length);
  }
  // Clouds of one organisation sit side by side in one cluster (still one node each): clusters take the centre-out order by their
  // combined weight, a little air between them; inside a cluster the nodes follow the order of the routers they hang from
  // (so edges do not cross), then their own weight.
  const par = new Map();
  for (const l of g.links) if (!par.has(l.b)) par.set(l.b, l.a);
  const byOrg = new Map();
  for (const n of leaves) { const k = n.org ? n.org.key : n.id; if (!byOrg.has(k)) byOrg.set(k, []); byOrg.get(k).push(n); }
  const weight = (n) => (n.pk || 0) + (n.dests ? n.dests.size : 0);
  const cl = centreOut([...byOrg].map(([key, ns]) => ({ id: key, kind: 'cluster', pk: ns.reduce((a, n) => a + weight(n), 0), ttls: [Math.min(...ns.map((n) => n.ttls?.[0] ?? 99))], ns })));
  for (const c of cl) c.ns.sort((a, b) => (pos.get(par.get(a.id)) ?? 0) - (pos.get(par.get(b.id)) ?? 0) || rank(a, b));
  const w = (box.w || 800) - 2 * (box.margin || 40);
  const AIR = 0.5, sx = Math.max(34, Math.min(dx, w / Math.max(1, widest - 1)));
  // The clouds never fan out past the box width: when one row would be wider, the clusters (whole, never split) wrap onto up to
  // three rows, each unit going to the row with the fewest slots so far, heaviest first, and each row is centred on the WAN.
  const slotsOf = (u) => u.ns.length, minGap = box.minGap || 34, avail = w - (box.right || 0);
  const need = leaves.length + AIR * Math.max(0, cl.length - 1), cap = Math.max(1, Math.floor(avail / minGap) + 1);
  const R = Math.max(1, Math.min(3, Math.ceil(need / cap)));
  const byRow = Array.from({ length: R }, () => ({ units: [], slots: 0 }));
  const order = cl.map((u, i) => [u, i]).sort((a, b) => b[0].pk - a[0].pk || a[1] - b[1]);   // heaviest first
  for (const [u, i] of order) { const r = byRow.reduce((m, x) => (x.slots < m.slots ? x : m), byRow[0]); r.units.push([u, i]); r.slots += slotsOf(u) + (r.units.length > 1 ? AIR : 0); }
  const widestRow = Math.max(1, ...byRow.map((r) => r.slots));
  const lg = Math.max(minGap, Math.min(dx, avail / Math.max(1, widestRow - 1)));
  const rows = K + (leaves.length ? R : 0), sy = Math.max(box.rowMin || 40, Math.min(dy, (wan.y - (box.top ?? 60)) / Math.max(1, rows)));
  const leafGap = Math.max(sy, box.leafGap || sy);   // vertical room between wrapped rows for the slanted names
  const out = new Map([['wan', { x: wan.x, y: wan.y }]]);
  for (const [L, ns] of layers) ns.forEach((n) => out.set(n.id, { x: cx + pos.get(n.id) * sx, y: wan.y - L * sy }));
  byRow.forEach((row, ri) => {
    row.units.sort((a, b) => a[1] - b[1]);   // back into left-to-right order
    let at = 0, heavy = null; const xs = new Map();
    row.units.forEach(([c, i], ui) => { if (ui) at += AIR; const x0 = at; c.ns.forEach((n) => { xs.set(n.id, at); at += 1; }); if (i === cl.mid) heavy = (x0 + at - 1) / 2; });
    const mid = R === 1 && heavy != null ? heavy : row.units.length ? (at - 1) / 2 : 0;   // one row: the heaviest cluster is centred; wrapped rows centre on their span
    for (const [id, x] of xs) out.set(id, { x: cx + (x - mid) * lg, y: wan.y - (K + 1) * sy - ri * leafGap });
  });
  return out;
}
// The zoom that takes in the whole way out (spots: a Map id -> {x, y}) and the LAN below the gateway (lanY: how far below WAN's
// row the LAN reaches, world units), in a view of w x h: 1 when it fits, down to minK. padX/padTop leave room for names that
// stick out sideways and upward. Returns {k, cx, cy}: the zoom and the world point to centre.
function fitScale(spots, wan, lanBottom, w, h, minK = 0.4, padL = 30, padR = 150, padTop = 150) {
  let x0 = wan[0] - padL, x1 = wan[0] + padR, y0 = wan[1];
  for (const p of spots.values()) { x0 = Math.min(x0, p.x - padL); x1 = Math.max(x1, p.x + padR); y0 = Math.min(y0, p.y - padTop); }
  return { k: Math.max(minK, Math.min(1, w / (x1 - x0), h / (lanBottom - y0))), cx: (x0 + x1) / 2, cy: (lanBottom + y0) / 2 };
}
// Where the WAN node sits: `dist` away from the gateway gw ({x, y}) towards the outward anchor ({x, y}); the gateway's own
// spot when they coincide.
function wanSpot(gw, anchor, dist = 95) {
  const dx = anchor.x - gw.x, dy = anchor.y - gw.y, d = Math.hypot(dx, dy);
  return d < 1 ? [gw.x, gw.y] : [gw.x + (dx / d) * dist, gw.y + (dy / d) * dist];
}
// The graph's nodes each destination passes, in path order: Map dest -> [node id, ...] from an ispRouterGraph result
// (hops, collapsed runs, then the exit last). A destination in no node of the graph has no entry.
function ispPaths(g) {
  const out = new Map();
  for (const n of g.nodes) for (const d of n.dests) { if (!out.has(d)) out.set(d, []); out.get(d).push(n); }
  const m = new Map();
  for (const [d, ns] of out) {
    ns.sort((a, b) => (a.kind === 'exit') - (b.kind === 'exit') || a.depth - b.depth);
    m.set(d, ns.map((n) => n.id));
  }
  return m;
}
// The ISP routing behind a set of destinations (those under a cloud, Other included): which step of the ISP's trunk each one
// last passed, grouped. nodes: ispRouterGraph nodes (with dests). Returns [{id, label, sub, steps, dests: [..]}] busiest first;
// id '' collects destinations no ISP router was seen for.
function viaIsp(dests, nodes) {
  const hops = nodes.filter((n) => n.kind === 'router' || n.kind === 'run' || n.kind === 'more').sort((a, b) => a.depth - b.depth), out = new Map();
  for (const d of dests) {
    const mine = hops.filter((n) => n.dests.has(d)), last = mine[mine.length - 1], id = last ? last.id : '';
    if (!out.has(id)) out.set(id, { id, label: last ? last.label : '', sub: last ? last.sub : '', steps: mine.length, dests: [] });
    out.get(id).dests.push(d);
  }
  return [...out.values()].map((r) => ({ ...r, dests: r.dests.sort() })).sort((x, y) => y.dests.length - x.dests.length || (!x.id) - (!y.id) || (x.id < y.id ? -1 : 1));
}
// A node of that tree by its id, or null.
function treeFind(root, id) {
  if (!id) return root;
  let n = root;
  for (const c of root.children) if (id === c.id || id.startsWith(c.id + '>')) { n = c; break; }
  if (n === root) return null;
  while (n.id !== id) { const nx = n.children.find((c) => id === c.id || id.startsWith(c.id + '>')); if (!nx) return null; n = nx; }
  return n;
}
const ispLinkKey = (l) => (l ? `${l.a.key || l.a.id}>${l.b.key || l.b.id}` : '');   // a link of the Home graph survives a relayout under this key
// What a click on a link of the Home graph opens. l: {a, b, dests} with each end {kind, ips} (the addresses of its routers; the WAN has
// none and stands for home). A link into a cloud opens the route pane of its most recently traced destination; a link between the WAN or a
// step and a step opens the segment pane for the stretch of a route that ends at B, keyed as routeSegs keys it (the place before B on the drawn
// line, then B's place), using the newest route through both ends. null when nothing is drawn there (the gateway link, hops with no place,
// both ends at one place). Returns {type: 'route', ip} | {type: 'segment', key, ip} | null.
function ispEdgeTarget(l, routes, home) {
  if (!l || !l.a || !l.b || l.a.kind === 'gateway') return null;
  const dests = [...(l.dests || [])].filter((ip) => routes.has(ip)).sort((x, y) => (routes.get(y).at || 0) - (routes.get(x).at || 0) || (x < y ? -1 : 1));
  if (l.b.kind === 'exit') return dests.length ? { type: 'route', ip: dests[0] } : null;
  const at = (v, ips) => (v.hops || []).findIndex((g) => (g || []).some((h) => h && ips.includes(h.ip)));
  for (const ip of dests) {
    const v = routes.get(ip), ib = at(v, l.b.ips || []);
    if (ib < 0 || !isDrawable((v.path || [])[ib])) continue;
    if (l.a.kind !== 'wan' && !(at(v, l.a.ips || []) >= 0 && at(v, l.a.ips || []) < ib)) continue;
    const pts = [home, ...(v.full || v.path || []).filter(isDrawable)], pb = v.path[ib], i = pts.findIndex((p, j) => j > 0 && llKey(p) === llKey(pb));
    if (i < 1 || llKey(pts[i - 1]) === llKey(pb)) continue;
    return { type: 'segment', key: segKey(pts[i - 1], pb), ip };
  }
  return null;
}

if (typeof module !== 'undefined') Object.assign(module.exports, { makerNote, makerHtml, macChange, deviceNaming, HANDOFF_KINDS, handoffEvidence, handoffKind, networkKind, ispRoutes, ispRouterGraph, orgOf, tagOrgs, orgClusters, addWan, layerKey, layersOpen, toggleLayer, layersToJson, layersFromJson, SHOW_ISP_HOPS, hideHops, linkPull, ispLinkAlpha, ispTree, LABEL_SLANT, slantGap, ispTreeSpots, ispLayers, fitScale, wanSpot, ispPaths, viaIsp, treeFind, ispLinkKey, ispEdgeTarget });
