import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const source = stripTypeScriptTypes(readFileSync(new URL('../src/scripts/webgl-glass.ts', import.meta.url), 'utf8'))
  .replace(/^import \{[^}]+\} from [^;]+;\s*/gm, '')
  .replace(/import\.meta\.env\.DEV/g, 'false');
const policySource = stripTypeScriptTypes(readFileSync(new URL('../src/lib/glass-policy.ts', import.meta.url), 'utf8'));
const { glassBlur, glassEngine, hasStaticGlassBackground } = await import(`data:text/javascript;base64,${Buffer.from(policySource).toString('base64')}`);
const mapSource = stripTypeScriptTypes(readFileSync(new URL('../src/lib/glass-map.ts', import.meta.url), 'utf8'));
const { GLASS_REFRACTION, webglBlur } = await import(`data:text/javascript;base64,${Buffer.from(mapSource).toString('base64')}`);

class FakeElement {
  constructor(tagName = 'DIV', { classes = [], dataset = {}, width = 200, height = 56, radius = '28px' } = {}) {
    this.tagName = tagName;
    this.dataset = { ...dataset };
    this.attributes = new Map();
    this.children = [];
    this.childNodes = [];
    this.style = { cssText: '', isolation: '', opacity: '', width: '', height: '', left: '', top: '' };
    this.isConnected = true;
    this.width = 0;
    this.height = 0;
    this._classes = new Set(classes);
    this._rect = { left: 0, top: 0, right: width, bottom: height, width, height };
    this._radius = radius;
    this._listeners = new Map();
    this.classList = {
      contains: (name) => this._classes.has(name),
      add: (name) => this._classes.add(name),
      remove: (name) => this._classes.delete(name),
    };
  }
  getAttribute(name) {
    if (name === 'class') return [...this._classes].join(' ');
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name, value) { this.attributes.set(name, value); }
  append(...nodes) { this.children.push(...nodes); }
  remove() { this.removed = true; }
  closest() { return null; }
  matches(selector) {
    return selector.split(',').some((part) => {
      const s = part.trim();
      if (s === '[data-glass]') return this.dataset.glass !== undefined;
      if (s.startsWith('.')) return this._classes.has(s.slice(1));
      return false;
    });
  }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { ...this._rect }; }
  addEventListener(type, fn) { this._listeners.set(type, fn); }
  removeEventListener(type, fn) { if (this._listeners.get(type) === fn) this._listeners.delete(type); }
  dispatchEvent(event) { this._lastEvent = event?.type; }
  getContext() {
    return {
      FRAMEBUFFER: 1,
      COLOR_BUFFER_BIT: 2,
      isContextLost: () => false,
      bindFramebuffer() {},
      viewport() {},
      clearColor() {},
      clear() {},
      getExtension: () => ({ loseContext() {} }),
    };
  }
}

async function setup({ failDirect = false, failMap = false, solid = false } = {}) {
  const calls = [];
  const winEvents = new Map();
  const docEvents = new Map();
  let pageInit;
  let pageCleanup;
  let rafQueue = [];
  let mutationCb;
  const surfaces = [
    new FakeElement('DIV', { dataset: { glass: 'navigation' }, width: 359.7, height: 55.8 }),
    new FakeElement('DIV', { dataset: { glass: 'control' }, width: 307.2, height: 56.1 }),
  ];
  const root = new FakeElement('MAIN');
  const html = new FakeElement('HTML');
  const head = new FakeElement('HEAD');
  const body = new FakeElement('BODY');
  const media = { matches: solid, addEventListener(_t, fn) { this.listeners.push(fn); }, removeEventListener() {}, listeners: [] };
  const buildSquircleLensMap = (width, height, radius) => {
    calls.push(['buildSquircleLensMap', width, height, radius]);
    if (failMap) throw new Error('map generation failed');
    return {
      map: `squircle:${width}x${height}:${radius}`,
      scale: 64,
      maxDisplacement: 32,
      neutralPoint: GLASS_REFRACTION.neutralPoint,
    };
  };
  const lib = {
    createSceneCapture(target, options) {
      calls.push(['createSceneCapture', target, options]);
      return {
        register(surface, onReady) {
          calls.push(['register', surface, target]);
          queueMicrotask(() => onReady(true));
          return { canvas: new FakeElement('CANVAS'), release() { calls.push(['backdrop.release', surface, target]); } };
        },
        destroy() { calls.push(['capture.destroy', target]); },
      };
    },
    createWebGLEngine(surface, _holder, _canvas, options, onStatus, _plugin, _disableBitmap, presenter) {
      calls.push(['createWebGLEngine', surface, options, Boolean(presenter)]);
      if (failDirect && presenter) throw new Error('direct failed');
      presenter?.prepare(200, 100);
      presenter?.present(-40, -40, 200, 100, 2);
      onStatus('active');
      return {
        update(next) { calls.push(['engine.update', surface, next]); },
        destroy() { presenter?.release(); calls.push(['engine.destroy', surface]); },
      };
    },
  };
  const windowObj = {
    SimpleGlassPreview: lib,
    devicePixelRatio: 2,
    innerHeight: 900,
    addEventListener(type, fn) { winEvents.set(type, fn); },
    removeEventListener(type) { winEvents.delete(type); },
    dispatchEvent() {},
  };
  const documentObj = {
    documentElement: html,
    head,
    body,
    hidden: false,
    querySelector: (selector) => selector === '#main-content' ? root : null,
    querySelectorAll: (selector) => selector === '[data-glass]' ? surfaces : [],
    createElement: (tag) => {
      const el = new FakeElement(tag.toUpperCase());
      if (tag === 'script') {
        Object.defineProperty(el, 'src', {
          set(value) { this._src = value; },
          get() { return this._src; },
        });
      }
      return el;
    },
    addEventListener(type, fn) { docEvents.set(type, fn); },
    removeEventListener(type, fn) { if (docEvents.get(type) === fn) docEvents.delete(type); },
  };
  head.append = (node) => {
    calls.push(['head.append', node.tagName, node.src ?? '']);
    if (node.tagName === 'SCRIPT') queueMicrotask(() => node.onload?.());
  };
  class Observer {
    constructor(cb) { if (!mutationCb) mutationCb = cb; }
    observe() {}
    disconnect() {}
  }
  const onPageLoad = (fn) => { pageInit = fn; };
  const context = {
    window: windowObj,
    document: documentObj,
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15' },
    location: { href: 'https://example.com/' },
    URL,
    Event,
    Element: FakeElement,
    matchMedia: () => media,
    dispatchEvent: () => {},
    getComputedStyle: (el) => ({ backgroundImage: 'none', visibility: 'visible', borderTopLeftRadius: el._radius ?? '28px' }),
    requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    MutationObserver: Observer,
    ResizeObserver: Observer,
    onPageLoad,
    buildSquircleLensMap,
    GLASS_REFRACTION,
    webglBlur,
    glassBlur,
    glassEngine,
    hasStaticGlassBackground,
    console,
  };
  vm.runInNewContext(source, context);
  pageInit({
    onWindow: (type, fn) => winEvents.set(type, fn),
    cleanup: (fn) => { pageCleanup = fn; },
  });
  const flush = async () => {
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      const pending = rafQueue;
      rafQueue = [];
      pending.forEach((fn) => fn());
    }
  };
  await flush();
  return { calls, surfaces, winEvents, docEvents, documentObj, flush, mutate: (records) => mutationCb?.(records), cleanup: () => pageCleanup?.() };
}

test('WebKit glass disables webfont inlining, builds squircle Snell maps, and renders directly per panel', async () => {
  const state = await setup();
  const captureCall = state.calls.find(([name]) => name === 'createSceneCapture');
  assert.ok(captureCall);
  assert.equal(captureCall[2].fontEmbedCSS, '');

  const mapCalls = state.calls.filter(([name]) => name === 'buildSquircleLensMap');
  assert.equal(mapCalls.length, 2);
  assert.deepEqual(mapCalls[0].slice(1), [360, 56, 28]);
  assert.deepEqual(mapCalls[1].slice(1), [307, 56, 28]);

  const engineCalls = state.calls.filter(([name]) => name === 'createWebGLEngine');
  assert.equal(engineCalls.length, 2);
  assert.equal(engineCalls[0][3], true);
  assert.equal(engineCalls[1][3], true);
  assert.equal(engineCalls[1][2].radius, 28);
  assert.equal(engineCalls[1][2].scale, 64);
  assert.equal(engineCalls[1][2].neutralPoint, GLASS_REFRACTION.neutralPoint);
  assert.equal(engineCalls[1][2].additiveDispersion, true);
  assert.equal(engineCalls[1][2].dispersion, GLASS_REFRACTION.dispersion * 2);
  assert.equal(engineCalls[1][2].blur, webglBlur(2, 2));
  assert.equal(state.surfaces[0].dataset.webglPresented, 'true');
  state.cleanup();
});

test('WebKit glass preserves exact square geometry when surfaces resize', async () => {
  const state = await setup();
  state.surfaces[0]._rect = { width: 123, height: 123 };
  state.winEvents.get('transitionend')({ target: state.surfaces[0] });
  await state.flush();
  const mapCall = state.calls.findLast(([name]) => name === 'buildSquircleLensMap');
  assert.deepEqual(mapCall.slice(1), [123, 123, 28]);
  state.cleanup();
});

test('WebKit glass falls back to shared canvas when direct context creation fails', async () => {
  const state = await setup({ failDirect: true });
  const engineCalls = state.calls.filter(([name]) => name === 'createWebGLEngine');
  assert.equal(engineCalls.length, 4);
  assert.equal(engineCalls[0][3], true);
  assert.equal(engineCalls[1][3], false);
  assert.equal(state.surfaces[0].dataset.webglPresented, 'true');
  state.cleanup();
});

test('WebKit glass retains CSS material when map generation fails', async () => {
  const state = await setup({ failMap: true });
  assert.equal(state.calls.filter(([name]) => name === 'buildSquircleLensMap').length, 2);
  assert.equal(state.calls.some(([name]) => name === 'createWebGLEngine'), false);
  assert.equal(state.surfaces[0].dataset.webglPresented, undefined);
  state.cleanup();
});

test('slider transitions and unrelated class toggles do not schedule extra WebGL glass updates', async () => {
  const state = await setup();
  state.surfaces[0]._rect = { width: 420, height: 56 };
  const slider = new FakeElement('SPAN', { classes: ['selection-slider'] });
  state.winEvents.get('transitionend')({ target: slider });
  state.mutate([{
    attributeName: 'class',
    oldValue: 'primary-nav has-selection-slider',
    target: new FakeElement('NAV', { classes: ['primary-nav', 'has-selection-slider', 'is-slider-dragging'] }),
  }]);
  await state.flush();
  assert.equal(state.calls.some(([name]) => name === 'engine.update'), false);

  state.winEvents.get('transitionend')({ target: state.surfaces[0] });
  await state.flush();
  assert.equal(state.calls.filter(([name]) => name === 'engine.update').length, 1);
  state.cleanup();
});

test('overlay close lenses use dedicated overlay captures, yield over cross-origin iframes, and destroy captures on close', async () => {
  const state = await setup();

  // Search close button inside .search-panel-shell captures .search-panel-inner lazily.
  const searchInner = new FakeElement('DIV', { classes: ['search-panel-inner'] });
  const searchShell = new FakeElement('DIV', { classes: ['search-panel-shell'] });
  searchShell.querySelector = (sel) => sel === '.search-panel-inner' ? searchInner : null;
  let searchHidden = true;
  const searchClose = new FakeElement('SPAN', { classes: ['guestbook-close-surface'], dataset: { glass: 'control' }, width: 44, height: 44, radius: '50%' });
  searchClose._rect = { left: 310, top: 104, right: 354, bottom: 148, width: 44, height: 44 };
  searchClose.closest = (sel) => {
    if (sel === '.search-panel-shell') return searchShell;
    if (sel.includes('[hidden]') && searchHidden) return searchShell;
    return null;
  };

  // Guestbook close button inside .guestbook-shell captures .guestbook-layout and yields over cross-origin iframe.
  const iframe = new FakeElement('IFRAME');
  iframe.setAttribute('src', 'https://giscus.app/en/widget');
  iframe._rect = { left: 20, top: 360, right: 370, bottom: 900, width: 350, height: 540 };
  const guestbookLayout = new FakeElement('DIV', { classes: ['guestbook-layout'] });
  guestbookLayout.querySelectorAll = (sel) => sel === 'iframe' ? [iframe] : [];
  const guestbookScroll = new FakeElement('DIV', { classes: ['guestbook-scroll'] });
  guestbookScroll.querySelector = (sel) => sel === '.guestbook-layout' ? guestbookLayout : null;
  const guestbookShell = new FakeElement('DIV', { classes: ['guestbook-shell'] });
  guestbookShell.querySelector = (sel) => sel === '.guestbook-scroll' ? guestbookScroll : null;
  let guestbookOpen = false;
  const guestbookClose = new FakeElement('SPAN', { classes: ['guestbook-close-surface'], dataset: { glass: 'control' }, width: 44, height: 44, radius: '50%' });
  guestbookClose._rect = { left: 310, top: 104, right: 354, bottom: 148, width: 44, height: 44 };
  guestbookClose.closest = (sel) => {
    if (sel === '.guestbook-shell') return guestbookShell;
    if (sel === 'dialog:not([open])' && !guestbookOpen) return guestbookShell;
    return null;
  };

  state.surfaces.push(searchClose, guestbookClose);

  // Open search: dedicated capture created on searchInner, 50% radius resolves to 22px, theme-change refreshes it.
  searchHidden = false;
  state.mutate([{ attributeName: 'hidden', target: searchShell }]);
  await state.flush();
  assert.ok(state.calls.some(([name, target]) => name === 'createSceneCapture' && target === searchInner));
  assert.ok(state.calls.some(([name, el, target]) => name === 'register' && el === searchClose && target === searchInner));
  assert.equal(searchClose.dataset.webglPresented, 'true');
  const searchMap = state.calls.findLast(([name]) => name === 'buildSquircleLensMap');
  assert.deepEqual(searchMap.slice(1), [44, 44, 22]);
  state.winEvents.get('site:theme-change')();
  assert.equal(searchInner._lastEvent, 'input');

  // Close search: overlay capture destroyed cleanly while main capture stays alive.
  searchHidden = true;
  state.mutate([{ attributeName: 'hidden', target: searchShell }]);
  await state.flush();
  assert.ok(state.calls.some(([name, target]) => name === 'capture.destroy' && target === searchInner));
  assert.equal(searchClose.dataset.webglPresented, undefined);

  // Open guestbook: dedicated capture on guestbookLayout presents WebGL while above cross-origin iframe.
  guestbookOpen = true;
  state.mutate([{ attributeName: 'open', target: guestbookShell }]);
  await state.flush();
  assert.ok(state.calls.some(([name, target]) => name === 'createSceneCapture' && target === guestbookLayout));
  assert.equal(guestbookClose.dataset.webglPresented, 'true');

  // Scroll cross-origin iframe behind close button: yields back to native CSS backdrop-filter.
  iframe._rect = { left: 20, top: 90, right: 370, bottom: 630, width: 350, height: 540 };
  guestbookScroll._listeners.get('scroll')?.();
  await state.flush();
  assert.equal(guestbookClose.dataset.webglPresented, undefined);

  // Scroll back above iframe: WebGL refraction resumes immediately.
  iframe._rect = { left: 20, top: 360, right: 370, bottom: 900, width: 350, height: 540 };
  guestbookScroll._listeners.get('scroll')?.();
  await state.flush();
  assert.equal(guestbookClose.dataset.webglPresented, 'true');

  // Close guestbook: overlay capture destroyed and scroll listener removed.
  guestbookOpen = false;
  state.mutate([{ attributeName: 'open', target: guestbookShell }]);
  await state.flush();
  assert.ok(state.calls.some(([name, target]) => name === 'capture.destroy' && target === guestbookLayout));
  assert.equal(guestbookScroll._listeners.has('scroll'), false);
  state.cleanup();
});

test('docked TOC keeps both toggle and panel static while overlay TOC attaches toggle', async () => {
  const state = await setup();
  let mode = 'dock';
  const tocRoot = { getAttribute: (name) => name === 'data-mode' ? mode : null };
  const tocToggle = new FakeElement('SPAN', { classes: ['article-toc-toggle-surface'], dataset: { glass: 'contents' }, width: 56, height: 56, radius: '999px' });
  const tocPanel = new FakeElement('DIV', { classes: ['article-toc-panel-surface'], dataset: { glass: 'contents' }, width: 280, height: 420, radius: '28px' });
  tocToggle.closest = (sel) => sel === '[data-article-toc]' ? tocRoot : null;
  tocPanel.closest = (sel) => sel === '[data-article-toc]' ? tocRoot : null;

  state.surfaces.push(tocToggle, tocPanel);
  state.mutate([{ attributeName: 'data-mode', target: new FakeElement('DIV') }]);
  await state.flush();
  assert.equal(tocToggle.dataset.webglPresented, undefined);
  assert.equal(tocPanel.dataset.webglPresented, undefined);

  mode = 'overlay';
  state.mutate([{ attributeName: 'data-mode', target: new FakeElement('DIV') }]);
  await state.flush();
  assert.equal(tocToggle.dataset.webglPresented, 'true');
  assert.equal(tocPanel.dataset.webglPresented, 'true');

  mode = 'dock';
  state.mutate([{ attributeName: 'data-mode', target: new FakeElement('DIV') }]);
  await state.flush();
  assert.equal(tocToggle.dataset.webglPresented, undefined);
  assert.equal(tocPanel.dataset.webglPresented, undefined);
  state.cleanup();
});

test('WebKit glass releases active contexts synchronously when tab becomes hidden', async () => {
  const state = await setup();
  assert.equal(state.surfaces[0].dataset.webglPresented, 'true');
  assert.equal(state.surfaces[1].dataset.webglPresented, 'true');

  // Backgrounding the tab must release contexts immediately without waiting for throttled rAF.
  state.documentObj.hidden = true;
  state.docEvents.get('visibilitychange')?.();
  assert.equal(state.surfaces[0].dataset.webglPresented, undefined);
  assert.equal(state.surfaces[1].dataset.webglPresented, undefined);
  assert.equal(state.calls.filter(([name]) => name === 'engine.destroy').length, 2);

  // Returning to foreground schedules re-attachment cleanly.
  state.documentObj.hidden = false;
  state.docEvents.get('visibilitychange')?.();
  await state.flush();
  assert.equal(state.surfaces[0].dataset.webglPresented, 'true');
  assert.equal(state.surfaces[1].dataset.webglPresented, 'true');
  state.cleanup();
});
