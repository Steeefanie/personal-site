import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const source = stripTypeScriptTypes(readFileSync(new URL('../src/scripts/input-modality.ts', import.meta.url), 'utf8')).replace('export {};', '');
const setup = (touch = false) => {
  const document = new EventTarget();
  document.documentElement = { dataset: {} };
  const window = new EventTarget();
  const timers = new Map();
  let nextTimer = 0;
  window.setTimeout = (callback) => { timers.set(++nextTimer, callback); return nextTimer; };
  window.clearTimeout = (timer) => timers.delete(timer);
  const link = { dataset: {} };
  const selector = '.content-list-item > a[href]';
  class Element {
    closest(value) { return value === selector ? link : null; }
  }
  vm.runInNewContext(source, { document, window, Element, matchMedia: () => ({ matches: touch }) });
  const pointer = (type, pointerType) => {
    const event = new Event(type);
    event.pointerType = pointerType;
    document.dispatchEvent(event);
  };
  const click = (detail = 1) => {
    const event = new Event('click');
    Object.defineProperty(event, 'target', { value: new Element() });
    event.detail = detail;
    event.button = 0;
    document.dispatchEvent(event);
  };
  const flushTimers = () => {
    for (const callback of timers.values()) callback();
  };
  return { document, window, pointer, click, link, flushTimers };
};

test('touch disables sticky hover without clearing keyboard focus or selected controls', () => {
  const { document, pointer } = setup();
  assert.equal(document.documentElement.dataset.inputModality, 'pointer');
  pointer('pointerdown', 'touch');
  pointer('pointermove', 'touch');
  assert.equal(document.documentElement.dataset.inputModality, 'touch');
  // No blur or mutation of controls is available in this fixture.
  pointer('pointermove', 'mouse');
  assert.equal(document.documentElement.dataset.inputModality, 'pointer');
});

test('touch-first devices and local navigation retain the touch modality', () => {
  const { document, click, link } = setup(true);
  assert.equal(document.documentElement.dataset.inputModality, 'touch');
  click();
  assert.ok('touchActivated' in link.dataset);
  const event = new Event('astro:before-swap');
  event.newDocument = { documentElement: { dataset: {} } };
  document.dispatchEvent(event);
  assert.equal(event.newDocument.documentElement.dataset.inputModality, 'touch');
  assert.ok(!('touchActivated' in link.dataset));
});

test('content cards give transient feedback for a touch click and clear it before another gesture', () => {
  const { window, pointer, click, link, flushTimers } = setup();
  pointer('pointerdown', 'touch');
  pointer('pointermove', 'touch');
  pointer('pointercancel', 'touch');
  assert.ok(!('touchActivated' in link.dataset));
  click(0);
  assert.ok(!('touchActivated' in link.dataset));

  click();
  assert.ok('touchActivated' in link.dataset);
  pointer('pointerdown', 'touch');
  assert.ok(!('touchActivated' in link.dataset));

  click();
  flushTimers();
  assert.ok(!('touchActivated' in link.dataset));

  click();
  window.dispatchEvent(new Event('pagehide'));
  assert.ok(!('touchActivated' in link.dataset));

  pointer('pointerdown', 'mouse');
  click();
  assert.ok(!('touchActivated' in link.dataset));
});
