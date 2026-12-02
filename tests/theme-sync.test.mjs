import test from 'node:test';
import assert from 'node:assert/strict';
import { createThemeSync } from '../src/lib/theme-sync.ts';

const createMockMediaQuery = (initialDark) => {
  let matches = initialDark;
  const listeners = new Set();
  return {
    get matches() { return matches; },
    addEventListener(type, listener) {
      if (type === 'change') listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'change') listeners.delete(listener);
    },
    setDark(dark, emit = true) {
      matches = dark;
      if (emit) listeners.forEach((fn) => fn());
    },
    listenerCount() { return listeners.size; },
  };
};

test('manual toggle flips theme while system change overrides immediately', () => {
  const mql = createMockMediaQuery(false);
  let active = 'light';
  const applied = [];
  const sync = createThemeSync({
    mediaQuery: mql,
    getCurrentTheme: () => active,
    applyTheme: (theme) => { active = theme; applied.push(theme); },
  });

  assert.equal(sync.getSystemTheme(), 'light');
  assert.equal(sync.toggle(), 'dark');
  assert.equal(active, 'dark');

  // OS switches to dark while already manually dark: updates baseline without redundant reset later
  mql.setDark(true);
  assert.equal(active, 'dark');

  // OS switches back to light: overrides active theme to light
  mql.setDark(false);
  assert.equal(active, 'light');
  assert.deepEqual(applied, ['dark', 'dark', 'light']);

  sync.dispose();
  assert.equal(mql.listenerCount(), 0);
});

test('visibility/bfcache resync preserves manual override unless system theme actually changed', () => {
  const mql = createMockMediaQuery(false);
  let active = 'light';
  const applied = [];
  const sync = createThemeSync({
    mediaQuery: mql,
    getCurrentTheme: () => active,
    applyTheme: (theme) => { active = theme; applied.push(theme); },
  });

  // User manually switches to dark while system remains light
  sync.toggle();
  assert.equal(active, 'dark');

  // Returning to the tab when OS did NOT change must preserve manual dark mode
  assert.equal(sync.syncFromSystem(), false);
  assert.equal(active, 'dark');
  assert.deepEqual(applied, ['dark']);

  // OS silently changed to dark and then light while tab was suspended (no change event emitted)
  mql.setDark(true, false);
  assert.equal(sync.syncFromSystem(), true);
  assert.equal(active, 'dark');

  // User manually toggles to light; then OS changes to light->dark silently
  sync.toggle();
  assert.equal(active, 'light');
  mql.setDark(false, false);
  assert.equal(sync.syncFromSystem(), true);
  assert.equal(active, 'light');

  mql.setDark(true, false);
  assert.equal(sync.syncFromSystem(), true);
  assert.equal(active, 'dark');

  sync.dispose();
});

test('supports legacy MediaQueryList addListener/removeListener fallback', () => {
  let matches = true;
  let registered = null;
  const legacyMql = {
    get matches() { return matches; },
    addListener(fn) { registered = fn; },
    removeListener(fn) { if (registered === fn) registered = null; },
  };
  let active = 'dark';
  const sync = createThemeSync({
    mediaQuery: legacyMql,
    getCurrentTheme: () => active,
    applyTheme: (theme) => { active = theme; },
  });

  assert.equal(typeof registered, 'function');
  matches = false;
  registered();
  assert.equal(active, 'light');

  sync.dispose();
  assert.equal(registered, null);
});
