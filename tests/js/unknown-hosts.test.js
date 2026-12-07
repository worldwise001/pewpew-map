'use strict';
// Guard: a host with no known place must never be drawn, hit-tested or animated. The renderers all go through one predicate
// (shown / visibleRemote / isPlaced); this reads the sources and fails when a loop over the hosts that goes on to use their
// coordinates does not skip unknown ones, or when an unknown host is given a real-looking coordinate again.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', '..', 'pewpew', 'static', 'js');
const src = (f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n');

test('renderers and hit-tests skip hosts with no known place', () => {
  let checked = 0;
  const guard = /shown\(|visibleRemote\(|isPlaced\(|routeHostOk\(|\.unknown/;
  for (const f of ['render-hosts.js', 'hit.js', 'interaction.js', 'controls.js', 'render-home.js', 'boot.js']) {
    const lines = src(f);
    lines.forEach((l, i) => {
      if (!/hosts\.values\(\)/.test(l)) return;
      const near = lines.slice(i, i + 4).join('\n');
      if (!/\.ll\b|pt\(|\bcluster|bkey/.test(lines.slice(i, i + 12).join('\n'))) return;   // the loop does not use coordinates
      checked++;
      assert.match(near, guard, `${f}:${i + 1} loops over hosts and uses their place without skipping unknown ones`);
    });
  }
  assert.ok(checked >= 3, `only ${checked} host loops were checked: the scan no longer finds them`);
});

test('an unknown host is never parked at a real-looking coordinate', () => {
  const hosts = src('hosts.js').join('\n');
  assert.ok(!/S\.home\[0\] \+ [\d.]+/.test(hosts), 'edge/anycast hosts must not be placed beside home');
  assert.match(hosts, /h\.anycast \|\| h\.edge \? UNLOCATED/);
  assert.match(hosts, /!isDrawable\(base\)/);   // whatever the verdict said, the placeholder is never a place
});

test('spawn never draws to a host that is not placed', () => {
  const ev = src('events.js').join('\n');
  assert.match(ev, /packetPath\(S\.home/);
  assert.match(ev, /pp\.pts\.slice\(1\)\.every\(isDrawable\)/);
});
