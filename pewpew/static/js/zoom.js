'use strict';
// zoom.js: wheel and drag zoom of the map canvas (d3.zoom), one saved transform per scene
const zoom = d3.zoom().scaleExtent([0.4, 2000])
  .filter((e) => !e.shiftKey && !S.dragNode && (e.type !== 'mousedown' || e.button === 0))
  .on('zoom', (e) => {
    S.lastInteract = performance.now();
    const key = sceneKey();
    if (e.sourceEvent && key === 'home') S.homeUserZoom = true;   // the view is theirs now: the tree stops refitting it
    if (key === 'globe') {
      const prev = S.zt.globe;
      if (e.transform.k !== prev.k) S.gz = Math.max(0.6, Math.min(2000, e.transform.k));
      else {
        const deg = 180 / (Math.PI * ortho.scale());
        S.rot[0] += (e.transform.x - prev.x) * deg * 1.2;
        S.rot[1] = Math.max(-85, Math.min(85, S.rot[1] - (e.transform.y - prev.y) * deg * 1.2));
      }
    }
    S.zt[key] = e.transform;
  });
d3.select(cv).call(zoom).on('dblclick.zoom', null);
