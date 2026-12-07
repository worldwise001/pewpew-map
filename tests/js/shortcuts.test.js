'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SETTINGS, SETTING_SECTIONS, SHORTCUTS, settingById, shortcutFor, settingKeys, settingDefaults, nextValue, keysHint, keysText, checkTables } = require('../../pewpew/static/shortcuts.js');

test('the tables are consistent: every shortcut targets a setting, every keyed setting has a shortcut, no duplicate keys', () => {
  assert.deepEqual(checkTables(), []);
});

test('every shortcut target exists and every setting is reachable from a key unless it says why not', () => {
  for (const sc of SHORTCUTS) assert.ok(settingById(sc.target), sc.target);
  for (const s of SETTINGS) assert.ok(s.noKey || shortcutsFor(s.id).length, s.id);
});
const shortcutsFor = (id) => SHORTCUTS.filter((s) => s.target === id);

test('no key is used twice, and the keys the page has always had are all still there', () => {
  const keys = SHORTCUTS.flatMap((s) => s.keys);
  assert.equal(new Set(keys).size, keys.length);
  for (const k of ['1', '2', '3', 'h', 'g', 'f', 'c', 'i', 'a', 'd', 'n', 'b', 't', 'u', 'l', 'r', ' ', ',', 'Escape', 'Backspace', '0']) assert.ok(shortcutFor(k), 'missing key ' + JSON.stringify(k));
  assert.equal(shortcutFor('1').value, 'home');
  assert.equal(shortcutFor('g').value, 'global');
  assert.equal(shortcutFor('3').target, 'globe');
  assert.equal(shortcutFor('x'), null);
});

test('the help line lists every shortcut', () => {
  const hint = keysHint();
  for (const sc of SHORTCUTS) {
    assert.ok(hint.includes(sc.short), sc.short);
    for (const k of sc.keys) assert.ok(hint.includes(k === ' ' ? 'Space' : k === 'Escape' ? 'Esc' : k), k);
  }
});

test('settings state helpers: defaults, key text, cycling', () => {
  const d = settingDefaults();
  assert.equal(d.globe, true);
  assert.equal(d.infra, false);
  assert.equal(d.fade, true);
  assert.equal(d.mode, 'app');
  assert.equal(d.view, 'global');
  assert.ok(!('unknown' in d));   // an action has no default
  assert.equal(settingKeys('view'), 'm, 1 / h, 2 / g');
  assert.equal(settingKeys('paused'), 'Space');
  assert.equal(settingKeys('trunkList'), '');
  assert.equal(keysText(shortcutFor('Escape')), 'Esc');
  assert.equal(nextValue(['a', 'b', 'c'], 'b'), 'c');
  assert.equal(nextValue(['a', 'b', 'c'], 'c'), 'a');
  assert.equal(nextValue(['a', 'b'], 'zzz'), 'a');
});

test('sections are known, toggles have a boolean default, selects have a default', () => {
  for (const s of SETTINGS) {
    assert.ok(SETTING_SECTIONS.includes(s.sec), s.id);
    if (s.kind === 'toggle') assert.equal(typeof s.default, 'boolean', s.id);
    if (s.kind === 'select' && s.options && 'default' in s) assert.ok(s.options.some(([v]) => v === s.default), s.id);
  }
});
