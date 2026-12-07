'use strict';
// render-home.js: Home view drawing, projectiles
// Where traffic is flowing now: hosts that were hit recently and the router dots that busy paths cross, as [lon, lat].
function hotSpots() {
  const out = [];
  for (const h of S.hosts.values()) if (isRemote(h) && isPlaced(h) && h.act > 0.05) out.push(h.ll);
  for (const d of S.hopDots.values()) for (const ip of d.dests) if ((S.hosts.get(ip)?.act || 0) > 0.05) { out.push(d.ll); break; }
  return out;
}
function drawHome(now, k) {
  const selDev = S.sel && S.sel.type === 'host' ? S.sel.dev : null;
  for (const l of S.devLinks.values()) {
    const a = l.source, b = l.target;
    if (a.x == null || b.x == null) continue;
    if (!l.structural && l.e && (hiddenNow(l.e) || (S.inboundOnly && !(l.e.dir === 'in' || l.e.dir === 'scan')))) continue;
    const isSel = (selDev && (a.key === selDev || b.key === selDev)) || (S.sel?.type === 'flow' && l.pair && l.pair[0] === S.sel.a && l.pair[1] === S.sel.b);
    ctx.strokeStyle = alpha(l.e ? colorOf(l.e) : l.structural ? '#22d3ee' : '#64748b', isSel ? 0.8 : Math.min(0.6, (l.structural ? 0.22 : 0.12) + l.act * 0.15));
    ctx.lineWidth = (isSel ? 2 : 1 + Math.min(3, l.act * 0.5)) / zs(k);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
  for (const l of S.ispLinks) {   // the way out: thicker with the routes through it, brighter with the traffic of the hosts behind it
    l.act = ispActOf(l.dests);
    const backbone = l.a.kind === 'gateway' && l.b.kind === 'wan';   // pinned to pinned: a plain solid line
    ctx.setLineDash([]);
    const pick = S.ispHot || (S.ispSel && S.sel === S.ispSel.sel ? S.ispSel.link : '');   // the hovered or opened edge: pink, the rest dim
    ctx.strokeStyle = pick === ispLinkKey(l) ? SELECTED_ROUTE_COLOR : alpha(backbone ? '#38bdf8' : l.b === internetNode ? l.a.color : l.b.color, ispLinkAlpha(l.act, backbone) * (pick ? 0.4 : 1));   // bright sky blue: it stands out from the dim hop links
    ctx.lineWidth = (1 + Math.min(3, Math.log2(Math.max(1, l.dests.size))) * 0.7 + Math.min(2, l.act * 0.15)) / zs(k);
    ctx.beginPath(); ctx.moveTo(l.a.x, l.a.y); ctx.lineTo(l.b.x, l.b.y); ctx.stroke();
  }
  for (const c of orgClusters(S.ispNodes)) {   // a faint backdrop behind an organisation's networks, drawn under them; it takes no clicks
    const m = c.ids.map((id) => S.ispByKey.get(id)).filter(Boolean);
    if (m.length < 2) continue;
    const x0 = Math.min(...m.map((n) => n.x - n.r)) - 12, x1 = Math.max(...m.map((n) => n.x + n.r)) + 12, y0 = Math.min(...m.map((n) => n.y - n.r)) - 10, y1 = Math.max(...m.map((n) => n.y + n.r)) + 10;
    ctx.fillStyle = 'rgba(148,163,184,0.07)'; ctx.strokeStyle = 'rgba(148,163,184,0.22)'; ctx.lineWidth = 1 / zs(k);
    ctx.beginPath(); ctx.roundRect(x0, y0, x1 - x0, y1 - y0, 10 / zs(k)); ctx.fill(); ctx.stroke();
  }
  for (const n of S.ispNodes) {
    n.act = ispActOf(n.dests);
    ctx.fillStyle = '#0a1222'; ctx.strokeStyle = n.color; ctx.lineWidth = 2;
    if (n.act > 0.5) { ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = alpha(n.color, Math.min(0.3, n.act * 0.03)); ctx.beginPath(); ctx.arc(n.x, n.y, n.r + 3 + Math.min(10, n.act), 0, 7); ctx.fill(); ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = '#0a1222'; }
    ctx.beginPath();
    ctx.arc(n.x, n.y, n.r, 0, 7);
    ctx.fill(); ctx.stroke();
    if (n.kind === 'exit') { ctx.fillStyle = n.color; ctx.font = '13px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('☁', n.x, n.y + 1); ctx.textAlign = 'left'; }
    if (n.kind === 'wan') {   // synthetic, not a router: a home glyph in a dashed ring
      ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.arc(n.x, n.y, n.r + 4, 0, 7); ctx.stroke(); ctx.setLineDash([]);
      ctx.font = '13px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('🏠', n.x, n.y + 1); ctx.textAlign = 'left';
    }
    if (n.kind === 'run' || n.kind === 'more') { ctx.setLineDash([2, 2]); ctx.beginPath(); ctx.arc(n.x, n.y, n.r + 3, 0, 7); ctx.stroke(); ctx.setLineDash([]); }
    if (S.hoverKey === 'n:' + n.key) hoverRing(n.x, n.y, n.r, 1);
    if (S.sel?.type === 'routes' && S.sel.key === 'home:' + n.key) selRing(n.x, n.y, n.r + (n.kind === 'wan' || n.kind === 'run' || n.kind === 'more' ? 4 : 0), 1);
  }
  for (const d of [...S.devices.values(), ...legacyNet()]) {
    if (d.x == null) continue;
    const base = d.kind === 'self' ? 11 : d.kind === 'gateway' ? 12 : d === internetNode ? 16 : d.kind === 'multicast' ? 6 : 8;
    const col = KIND_COLOR[d.kind] || '#a3e635';
    // structural nodes (switches, self, gateway, internet) never fade; hosts dim when idle
    const f = d.kind === 'switch' || d.kind === 'self' || d.kind === 'gateway' || d === internetNode || selDev === d.key
      ? 1 : Math.max(0.3, freshness(d.seen, now));
    ctx.globalAlpha = f;
    if (d.act > 0.2) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = alpha(col, Math.min(0.3, d.act * 0.06));
      ctx.beginPath(); ctx.arc(d.x, d.y, base + 4 + Math.min(10, d.act), 0, 7); ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.fillStyle = '#0a1222'; ctx.strokeStyle = col; ctx.lineWidth = 2;
    ctx.beginPath();
    if (d.kind === 'switch') ctx.rect(d.x - 10, d.y - 7, 20, 14); else ctx.arc(d.x, d.y, base, 0, 7);
    ctx.fill(); ctx.stroke();
    if (d.kind === 'switch') { ctx.fillStyle = col; for (let i = -6; i <= 6; i += 4) ctx.fillRect(d.x + i - 1, d.y + 1, 2, 3); }
    if (d === internetNode) { ctx.fillStyle = col; ctx.font = '16px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('☁', d.x, d.y + 1); ctx.textAlign = 'left'; }
    const r = base + (d.kind === 'switch' ? 3 : 0);
    if (S.hoverKey === 'n:' + d.key) hoverRing(d.x, d.y, r, 1);
    if (selDev === d.key || (S.sel?.type === 'switch' && S.sel.key === d.key) || (d === internetNode && S.sel?.type === 'handoffs')) selRing(d.x, d.y, r, 1);
    ctx.globalAlpha = 1;
  }
}
function drawHomeLabels(z) {
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const c of orgClusters(S.ispNodes)) {   // the cluster's name, small and dim, under its backdrop
    const m = c.ids.map((id) => S.ispByKey.get(id)).filter(Boolean);
    if (m.length < 2) continue;
    const x = (Math.min(...m.map((n) => n.x)) + Math.max(...m.map((n) => n.x))) / 2 * z.k + z.x, y = Math.max(...m.map((n) => n.y + n.r)) * z.k + z.y + 13;
    ctx.font = '10px sans-serif'; ctx.fillStyle = 'rgba(148,163,184,0.7)'; ctx.fillText(c.text, x, y);
  }
  for (const n of S.ispNodes) {   // a white title (the network, or the address alone) over a grey address; clouds above their leaf, hops beside the trunk
    const x = n.x * z.k + z.x, y = n.y * z.k + z.y, r = (n.r + 3) * z.k;
    if ((n.layered || n.kind === 'more') && z.k < 0.75) continue;   // zoomed out, the rows are too tight to name every router: hover for it
    const cut = (t) => (t.length > 30 ? t.slice(0, 29) + '…' : t);
    const main = cut(n.label), sub = cut(n.sub || '');
    const draw = (str, px, py, big) => {
      ctx.font = big ? '600 11px -apple-system, sans-serif' : '10px ui-monospace, Menlo, monospace';
      ctx.fillStyle = big ? (n.kind === 'run' ? '#94a3b8' : '#f1f5f9') : '#94a3b8';
      ctx.fillText(str, px, py);
    };
    if (n.kind === 'exit') {   // slanted up and to the right from just above the cloud; the leaves are spaced (slantGap) so neighbours never collide
      const cut = (t, m) => (t.length > m ? t.slice(0, m - 1) + '…' : t);
      ctx.save(); ctx.translate(x, y - r - 3); ctx.rotate(-LABEL_SLANT * Math.PI / 180); ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom'; draw(cut(n.label, 26), 0, -1, true);
      if (sub) { ctx.textBaseline = 'top'; draw(sub, 0, 1, false); }
      ctx.restore(); ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    } else if (n.layered || n.kind === 'more') {   // a router of an expanded step: under its node, short enough for its row
      const cut2 = (t) => (t.length > 15 ? t.slice(0, 14) + '…' : t);
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      draw(cut2(n.label), x, y + r + 2, true);
      if (n.sub) draw(cut2(n.sub), x, y + r + 14, false);
    } else {   // beside the node, alternating right and left by level so a vertical trunk keeps its labels apart
      const right = n.kind === 'wan' || n.lv % 2 === 1;
      ctx.textAlign = right ? 'left' : 'right'; ctx.textBaseline = 'middle';
      const px = x + (right ? 1 : -1) * (r + 5);
      draw(main, px, y - (sub ? 6 : 0), true);
      if (sub) draw(sub, px, y + 7, false);
    }
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const d of [...S.devices.values(), ...legacyNet()]) {
    if (d.x == null) continue;
    const x = d.x * z.k + z.x, y = d.y * z.k + z.y + (d === internetNode ? 20 : 14) * z.k;
    ctx.font = '600 11px -apple-system, sans-serif'; ctx.fillStyle = d.kind === 'multicast' ? '#64748b' : d.kind === 'owned' ? '#f9a8d4' : '#cbd5e1';
    ctx.fillText(d.label.length > 28 ? d.label.slice(0, 27) + '…' : d.label, x, y);
    if (d.sub) { ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#64748b'; ctx.fillText(d.sub, x, y + 13); }
  }
  ctx.textAlign = 'left';
}
function drawProjectiles(now, sk) {
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  let w = 0;
  for (let i = 0; i < S.proj.length; i++) {
    const p = S.proj[i];
    const t = (now - p.t0) / p.dur, ink = routeInk(!!p.tip && selHas(p.tip), p.color);   // a packet on the route being examined is pink
    if (t >= 1) {
      if (S.flashes.length < 400 && p.fade !== 'out') S.flashes.push({ p, t0: now, color: p.err === 2 ? '#ef4444' : ink, big: p.err === 2 });
      continue;
    }
    S.proj[w++] = p;
    if (t < 0) continue;
    const direct = p.v === 'g' && !p.path;   // no traceroute path known: a straight guess, drawn dashed and a bit longer
    let fa = p.fade === 'out' ? Math.min(1, (1 - t) * 4) : p.fade === 'in' ? Math.min(1, t * 4) : 1;
    if (p.fogT) fa *= 1 - 0.55 * fogAt(p.fogT, t);   // dims into the fog where hops did not reply, brightens on the way out (the same shape as the fog)   // fades where the route stops being known
    const tail = direct ? 0.3 : 0.14, t0 = Math.max(0, t - tail);
    // sample the tail, plus every hop vertex inside it, so the trail turns sharply at a hop
    // instead of a chord cutting the corner (which reads as the packet curving around it)
    const ts = [];
    for (let j = 0; j <= 5; j++) ts.push(t0 + ((t - t0) * j) / 5);
    for (const v of vertexTs(p)) if (v > t0 && v < t) ts.push(v);
    ts.sort((x, y) => x - y);
    let prev = projPos(p, ts[0]);
    ctx.setLineDash(direct ? [3 / sk, 3 / sk] : []);
    for (let j = 1; j < ts.length; j++) {
      const cur = projPos(p, ts[j]), f = tail ? (ts[j] - t0) / tail : 1;
      if (prev[2] && cur[2]) {
        ctx.strokeStyle = alpha(ink, (0.15 + 0.7 * f) * fa); ctx.lineWidth = (p.size * (0.3 + 0.7 * f)) / sk;
        ctx.beginPath(); ctx.moveTo(prev[0], prev[1]); ctx.lineTo(cur[0], cur[1]); ctx.stroke();
      }
      prev = cur;
    }
    ctx.setLineDash([]);
    if (prev[3] !== undefined && prev[3] !== (p.seg || 0) && S.flashes.length < 400) {
      p.seg = prev[3];
      if (p.path) S.flashes.push({ at: p.path.pts[prev[3]], t0: now, color: ink, hop: true, p });
      else if (p.nodes) S.flashes.push({ node: p.nodes[prev[3]], t0: now, color: p.color, hop: true, p });
    }
    if (prev[2] && fa > 0.05) {
      ctx.globalAlpha = fa; ctx.fillStyle = p.err === 2 ? '#fecaca' : '#ffffffdd';
      ctx.beginPath(); ctx.arc(prev[0], prev[1], (p.size * 0.7) / sk, 0, 7); ctx.fill(); ctx.globalAlpha = 1;
    }
  }
  S.proj.length = w;
  let fw = 0;
  for (const f of S.flashes) {
    const t = (now - f.t0) / (f.big ? 700 : f.hop ? 300 : 450);
    if (t >= 1 || (f.p.v === 'g') !== (S.view === 'global')) continue;
    S.flashes[fw++] = f;
    const end = f.node ? [f.node.x, f.node.y, true] : f.at ? pt(f.at) : projPos(f.p, 1);
    if (!end || end[2] === false) continue;
    ctx.strokeStyle = alpha(f.color, (f.hop ? 0.5 : 0.7) * (1 - t)); ctx.lineWidth = (f.big ? 2 : 1.2) / sk;
    ctx.beginPath(); ctx.arc(end[0], end[1], (2 + t * (f.big ? 18 : f.ring ? 40 : f.hop ? 8 : 10)) / sk, 0, 7); ctx.stroke();
  }
  S.flashes.length = fw;
  ctx.globalCompositeOperation = 'source-over';
}

