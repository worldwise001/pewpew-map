'use strict';
// panel-isp.js: Home / ISP panel, handoffs
// Our own ISP and the pathways that stay inside it. The ISP is the network that announces this machine's public IP, found
// once from /api/host; failing that, the network of the first public router on most saved routes (bundleRoutes); and the user
// can set it, because both guesses can be wrong (VPN, CGNAT, a router that hides its hops).
let lastIsp = null, lastTree = null;
function ispNameOf(asn) {   // a name for an ASN from any saved route's hops
  for (const v of S.routes.values()) for (const g of v.hops || []) for (const h of g || []) if (h && String(h.asn) === String(asn) && h.as_name) return h.as_name;
  return '';
}
const ispChoice = () => {
  const set = store('ispAsn', null);
  if (set) return { asn: String(set), name: ispNameOf(set), how: 'set by you' };
  if (S.ispAuto) return S.ispAuto;
  const { isp, bundles } = bundleRoutes(S.routes);
  return isp ? { asn: String(isp), name: bundles.find((b) => b.asn === isp)?.as_name || '', how: "the network of the first public router on most saved routes (your public IP's network is not known yet)" } : null;
};
async function loadIsp(wan) {
  if (!wan || S.ispAuto || S.ispAsking === wan) return;
  S.ispAsking = wan;
  try {
    const d = await (await fetch('/api/host?ip=' + encodeURIComponent(wan), { signal: AbortSignal.timeout(8000) })).json();
    if (d.asn?.asn) { S.ispAuto = { asn: String(d.asn.asn), name: d.asn.name || '', how: "from your public IP's ASN" }; rebuildIspNodes(); }
  } catch { /* try again on the next refresh */ }
  S.ispAsking = null;
}
function treeRowsHtml(root, limit = 12) {
  const rows = [], walk = (n, left) => {
    for (const c of n.children.slice(0, left)) {
      const open = S.treeOpen.has(c.id) || (c.depth === 0 && !S.treeOpen.has('-' + c.id)), kids = c.children.length;
      rows.push(`<div class="tnode" style="padding-left:${c.depth * 14}px"><span class="ttog" ${kids ? `data-tog="${esc(c.id)}"` : ''}>${kids ? (open ? '▾' : '▸') : '·'}</span>` +
        `<span class="tbr" data-branch="${esc(c.id)}" title="light these routes on the map and list the ${c.dests.size} destination${c.dests.size === 1 ? '' : 's'}">` +
        `<span style="color:${hashHue(c.asn)}">AS${esc(c.asn)}</span> ${esc(c.as_name.split(' - ').pop() || '')}${c.city ? ' · ' + esc(c.city) : ''}</span>` +
        `<span class="note"> ${c.dests.size} dest · ${c.pk.toLocaleString()} pkts</span>${rateSpan(c.dests)}</div>`);
      if (open && kids) walk(c, 8);
    }
    if (n.children.length > left) rows.push(`<div class="note" style="padding-left:${(n.depth + 1) * 14}px">…and ${n.children.length - left} more</div>`);
  };
  walk(root, limit);
  return rows.join('');
}
// The handoff groups, each with every network under it (none cut off), busiest first. The count of destinations and packets comes
// before the name, so a long network name that gets cut off never hides it.
const rateSpan = (dests) => { const r = sumRates(dests, S.hosts), t = rateText(r.pps, r.bps); return t ? ` <span class="note">${esc(t)}</span>` : ''; };   // current rate of the destinations behind a row
// Consecutive networks of one organisation (as ispRoutes tags them) form a group; a lone network is a group of one.
function orgGroups(nets) {
  const by = new Map();
  for (const n of nets) { const k = n.org ? n.org.key : 'n:' + n.id; if (!by.has(k)) by.set(k, []); by.get(k).push(n); }
  return [...by.values()];
}
function handoffTreeHtml(r, kinds) {
  return kinds.map((k) => {
    const g = r.handoffs.get(k), open = S.treeOpen.has('h:' + k) || !S.treeOpen.has('-h:' + k);
    return `<div class="tnode"><span class="ttog" data-tog="h:${esc(k)}">${open ? '▾' : '▸'}</span><span class="note">${esc(destPkts(g.dests.size, g.pk))}</span>&nbsp;&nbsp;` +
      `<span class="tbr" data-handoff="${esc(k)}" title="list the ${g.dests.size} destinations that leave your ISP this way"><b>${esc(k)}</b></span>${rateSpan(g.dests)}</div>` +
      (open ? orgGroups(g.nets).map((grp) => {
        const pad = grp.length > 1 ? 28 : 14;
        const rows = grp.map((n) => {
          const eo = S.treeOpen.has('e:' + n.id), ev = n.ev;
          return `<div class="tnode" style="padding-left:${pad}px"><span class="ttog" data-tog="e:${esc(n.id)}" title="${eo ? 'hide' : 'show'} why it is counted as ${esc(k)}">${eo ? '▾' : '▸'}</span><span class="note">${esc(destPkts(n.dests.size, n.pk))}</span>&nbsp;&nbsp;` +
            `<span class="tbr" data-handoff="${esc(n.id)}"><span style="color:${hashHue(n.asn)}">AS${esc(n.asn)}</span> ${esc(n.as_name.split(' - ').pop() || '')}${n.ix ? ' · ' + esc(n.ix) : ''}${n.city ? ' · ' + esc(n.city) : ''}</span> ` +
            `<span class="note" title="${esc(ev.why)}">${esc(k)} \u00b7 ${esc(ev.tag)}${ev.n > 1 ? ` (${ev.n})` : ''}</span>${rateSpan(n.dests)}</div>` +
            (eo ? `<div class="note" style="padding-left:${pad + 28}px">${esc(ev.why)}</div>` : '');
        }).join('');
        if (grp.length < 2) return rows;
        const dests = new Set(grp.flatMap((n) => [...n.dests])), pk = grp.reduce((a, n) => a + (n.pk || 0), 0);   // the header sums its networks
        return `<div class="tnode" style="padding-left:14px"><span class="note">${esc(destPkts(dests.size, pk))}</span>&nbsp;&nbsp;<b>${esc(grp[0].org.label)}</b> <span class="note">${grp.length} networks</span>${rateSpan(dests)}</div>` + rows;
      }).join('') : '');
  }).join('');
}
// Clicking the Internet node: where traffic leaves the ISP, by what it hands off to; the globe is a button here.
function showHandoffs() {
  unselect();
  panelView(() => showHandoffs());
  S.sel = { type: 'handoffs' };
  $('#panel').hidden = false;
  renderHandoffs();
}
function renderHandoffs() {
  if (S.sel?.type !== 'handoffs') return;
  const isp = ispChoice(), scroll = $('#panel').scrollTop;
  let body;
  if (!isp) body = '<div class="note">none yet: it needs saved traceroutes (background traces)</div>';
  else {
    const r = lastIsp = ispRoutes(S.routes, S.hosts, isp.asn, (ip) => (S.hosts.get(ip)?.inb || 0) + (S.hosts.get(ip)?.outb || 0));
    lastTree = r.trunk;
    const kinds = HANDOFF_KINDS.filter((k) => r.handoffs.has(k));
    body = `<div class="sub">where traffic leaves <span style="color:${hashHue(isp.asn)}">AS${esc(isp.asn)}</span> ${esc(isp.name)} (${esc(isp.how)})</div>` +
      (kinds.length ? `<div class="tree">${handoffTreeHtml(r, kinds)}</div>` : '<div class="note">no routes leave it yet</div>') +
      '<div class="note">Click a group or a network for its destinations. Handoff kinds are guesses from evidence: an exchange address, a BGP relationship if one was saved, or the network\'s type; transit and peer are not read from any contract or full BGP data. Open a network\'s arrow for why.</div>';
  }
  $('#panel-body').innerHTML = `<h2>Where traffic leaves your ISP<span class="tag">internet</span></h2>${body}` +
    '<div style="margin-top:14px"><button data-act2="globe" class="tog">🌐 Show on the globe</button></div>';
  $('#panel').scrollTop = scroll;
}
const rerenderPanel = () => (S.sel?.type === 'handoffs' ? renderHandoffs() : S.sel?.type === 'asn' ? renderAsn(S.sel) : S.sel && refreshPanel());
