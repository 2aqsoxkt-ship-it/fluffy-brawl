import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultGamePreferences, readGamePreferences, saveGamePreferences, PREFERENCES_KEY } from '../src/game/preferences.ts';

test('blood bars default to all, migrate old saves, and retain the player’s visibility choice', () => {
  const backing = new Map([['fb_sound', '0'], [PREFERENCES_KEY, '{"renderMode":"smooth"}']]);
  const storage = { getItem: key => backing.get(key), setItem: (key, value) => backing.set(key, value) };
  assert.equal(defaultGamePreferences(false).healthBars, 'all');
  const old = readGamePreferences(storage, false);
  assert.equal(old.sound, false);
  assert.equal(old.voice, true);
  assert.equal(readGamePreferences({ getItem: () => '{"voice":false}' }, false).voice, false);
  assert.equal(old.renderMode, 'smooth');
  assert.equal(old.healthBars, 'all');
  for (const healthBars of ['self', 'hidden', 'all']) {
    assert.ok(saveGamePreferences({ ...old, healthBars }, storage));
    assert.equal(readGamePreferences(storage, false).healthBars, healthBars);
  }
  backing.set(PREFERENCES_KEY, '{"healthBars":"health cheat"}');
  assert.equal(readGamePreferences(storage, false).healthBars, 'all');
});
