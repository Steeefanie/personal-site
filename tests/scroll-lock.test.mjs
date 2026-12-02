import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const source = stripTypeScriptTypes(readFileSync(new URL('../src/lib/scroll-lock.ts', import.meta.url), 'utf8'))
  .replace(/export type [^\n]+\n/g, '')
  .replace(/export const /g, 'const ');

class FakeElement {
  constructor({ allow = false, slider = false, scrollHeight = 400, clientHeight = 400, scrollTop = 0, parent = null } = {}) {
    this.allow = allow;
    this.slider = slider;
    this.scrollHeight = scrollHeight;
    this.clientHeight = clientHeight;
    this.scrollTop = scrollTop;
    this.parent = parent;
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (selector.includes('data-scroll-lock-allow') && cur.allow) return cur;
      if (selector.includes('has-selection-slider') && cur.slider) return cur;
      cur = cur.parent;
    }
    return null;
  }
}

function createHarness({ scrollY = 240, innerHeight = 844, vvHeight = 844, vvTop = 0, vvScale = 1 } = {}) {
  const props = new Map();
  const classes = new Set();
  const docListeners = new Map();
  const winListeners = new Map();
  const vvListeners = new Map();
  const scrollCalls = [];

  const root = {
    style: {
      scrollBehavior: '',
      setProperty: (k, v) => props.set(k, v),
      removeProperty: (k) => props.delete(k),
    },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      has: (c) => classes.has(c),
    },
  };
  const visualViewport = {
    height: vvHeight,
    offsetTop: vvTop,
    scale: vvScale,
    addEventListener: (type, fn) => vvListeners.set(type, fn),
    removeEventListener: (type, fn) => { if (vvListeners.get(type) === fn) vvListeners.delete(type); },
  };
  const windowObj = {
    scrollY,
    innerHeight,
    visualViewport,
    scrollTo: (opts) => scrollCalls.push({ ...opts }),
    dispatchEvent: () => true,
    addEventListener: (type, fn) => winListeners.set(type, fn),
    removeEventListener: (type, fn) => { if (winListeners.get(type) === fn) winListeners.delete(type); },
  };
  const documentObj = {
    documentElement: root,
    body: { offsetHeight: 1600 },
    addEventListener: (type, fn) => docListeners.set(type, fn),
    removeEventListener: (type, fn) => { if (docListeners.get(type) === fn) docListeners.delete(type); },
  };

  const sandbox = {
    window: windowObj,
    document: documentObj,
    Element: FakeElement,
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    requestAnimationFrame: (fn) => { fn(); return 1; },
  };
  vm.runInNewContext(`${source}\nglobalThis.__exports = { lockPageScroll, unlockPageScroll };`, sandbox);
  return {
    ...sandbox.__exports,
    props,
    classes,
    docListeners,
    winListeners,
    vvListeners,
    visualViewport,
    scrollCalls,
  };
}

function makeTouchEvent(target, clientX, clientY, count = 1) {
  let prevented = false;
  return {
    target,
    touches: Array.from({ length: count }, () => ({ clientX, clientY })),
    preventDefault() { prevented = true; },
    get defaultPrevented() { return prevented; },
  };
}

test('scroll lock syncs visualViewport bounds, adapts keyboard gap, and cleans up on unlock', () => {
  const h = createHarness({ scrollY: 320, innerHeight: 844, vvHeight: 790, vvTop: 0 });
  h.lockPageScroll('search');
  assert.equal(h.classes.has('page-scroll-locked'), true);
  assert.equal(h.props.get('--page-scroll-offset'), '-320px');
  assert.equal(h.props.get('--overlay-viewport-height'), '790px');
  assert.equal(h.props.get('--overlay-viewport-top'), '0px');
  assert.equal(h.props.has('--overlay-bottom-gap'), false);

  // Simulated virtual keyboard shrinks visualViewport height by > 100px.
  h.visualViewport.height = 420;
  h.visualViewport.offsetTop = 12;
  h.vvListeners.get('resize')();
  assert.equal(h.props.get('--overlay-viewport-height'), '420px');
  assert.equal(h.props.get('--overlay-viewport-top'), '12px');
  assert.equal(h.props.get('--overlay-bottom-gap'), '12px');

  // Pinch-zoom should fall back to layout innerHeight and zero top offset.
  h.visualViewport.scale = 1.6;
  h.vvListeners.get('resize')();
  assert.equal(h.props.get('--overlay-viewport-height'), '844px');
  assert.equal(h.props.get('--overlay-viewport-top'), '0px');
  assert.equal(h.props.has('--overlay-bottom-gap'), false);

  h.unlockPageScroll('search');
  assert.equal(h.classes.has('page-scroll-locked'), false);
  assert.equal(h.props.size, 0);
  assert.equal(h.docListeners.size, 0);
  assert.equal(h.vvListeners.size, 0);
  assert.deepEqual(h.scrollCalls, [{ top: 320, behavior: 'instant' }]);
});

test('touch and wheel guards block backdrop and non-overflowing panels while allowing internal scroll', () => {
  const h = createHarness();
  h.lockPageScroll('search');
  const touchStart = h.docListeners.get('touchstart');
  const touchMove = h.docListeners.get('touchmove');
  const wheel = h.docListeners.get('wheel');

  // Backdrop drag and wheel are blocked.
  const backdrop = new FakeElement();
  touchStart(makeTouchEvent(backdrop, 100, 300));
  const backdropMove = makeTouchEvent(backdrop, 100, 220);
  touchMove(backdropMove);
  assert.equal(backdropMove.defaultPrevented, true);

  let wheelPrevented = false;
  wheel({ target: backdrop, preventDefault() { wheelPrevented = true; } });
  assert.equal(wheelPrevented, true);

  // Empty search panel (scrollHeight === clientHeight) blocks vertical touch drag and wheel.
  const emptyScroller = new FakeElement({ allow: true, scrollHeight: 600, clientHeight: 600 });
  touchStart(makeTouchEvent(emptyScroller, 100, 300));
  const emptyMove = makeTouchEvent(emptyScroller, 100, 240);
  touchMove(emptyMove);
  assert.equal(emptyMove.defaultPrevented, true);

  // Horizontal swipe inside a slider remains permitted even when scroller is empty.
  const sliderChip = new FakeElement({ slider: true, parent: emptyScroller });
  touchStart(makeTouchEvent(sliderChip, 100, 300));
  const sliderMove = makeTouchEvent(sliderChip, 160, 305);
  touchMove(sliderMove);
  assert.equal(sliderMove.defaultPrevented, false);

  // Overflowing scroller allows mid-scroll, blocks top pull-down and bottom pull-up overscroll.
  const tallScroller = new FakeElement({ allow: true, scrollHeight: 1200, clientHeight: 600, scrollTop: 100 });
  touchStart(makeTouchEvent(tallScroller, 100, 300));
  const midMove = makeTouchEvent(tallScroller, 100, 220);
  touchMove(midMove);
  assert.equal(midMove.defaultPrevented, false);

  tallScroller.scrollTop = 0;
  touchStart(makeTouchEvent(tallScroller, 100, 300));
  const topOverscroll = makeTouchEvent(tallScroller, 100, 360);
  touchMove(topOverscroll);
  assert.equal(topOverscroll.defaultPrevented, true);

  tallScroller.scrollTop = 600;
  touchStart(makeTouchEvent(tallScroller, 100, 300));
  const bottomOverscroll = makeTouchEvent(tallScroller, 100, 240);
  touchMove(bottomOverscroll);
  assert.equal(bottomOverscroll.defaultPrevented, true);

  // Multi-touch pinch gestures are never intercepted.
  const pinch = makeTouchEvent(backdrop, 100, 300, 2);
  touchMove(pinch);
  assert.equal(pinch.defaultPrevented, false);

  h.unlockPageScroll('search');
});
