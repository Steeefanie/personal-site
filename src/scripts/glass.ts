import type { HyaliteAPI } from '../types/hyalite';
import { glassBlur, glassEngine, hasStaticGlassBackground } from '../lib/glass-policy';

// Decorative only: never capture page content or participate in interaction.
const GLASS_KINDS = new Set(['navigation', 'contents', 'control', 'menu', 'dialog', 'search']);
const OPENING_KINDS = new Set(['menu', 'contents', 'control', 'dialog', 'search']);
const collectSurfaces = () => [...document.querySelectorAll<HTMLElement>('[data-glass]')]
  .filter((element) => GLASS_KINDS.has(element.dataset.glass ?? ''));
let surfaces = collectSurfaces();
const chrome = document.querySelector<HTMLElement>('[data-top-chrome]');
let contents = document.querySelector<HTMLElement>('[data-article-toc]');
let footerLanguage = document.querySelector<HTMLElement>('[data-footer-language]');
let listingFilters = document.querySelector<HTMLElement>('[data-listing-filters]');
const solid = matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active), (prefers-contrast: more)');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const attached = new Set<HTMLElement>();
let api: HyaliteAPI | undefined;
let timer = 0;
let disposed = false;
let loading: Promise<void> | undefined;

// Both themes share geometry, dispersion and the lighting footprint. Dark glass
// skips the optional desaturation blend: its mask/composite quantization leaves
// 1-level luminance bands even on a uniform neutral backdrop. sat=1 is upstream's
// documented bypass; it does not change displacement, dispersion, blur or light.
const material = { blur: 2, materialize: 0, shade: 0.18, edgeW: 2 };
const reflection = () => document.documentElement.dataset.theme === 'dark'
  ? { edge: 0.03, rim: 0.35, sat: 1 }
  : { edge: api!.DEFAULTS.edge, rim: api!.DEFAULTS.rim, sat: api!.DEFAULTS.sat };

const release = (element: HTMLElement) => {
  delete element.dataset.glassActive;
  attached.delete(element);
  try { api?.detach(element); } catch { /* Never let decoration interrupt page controls. */ }
};

const eligible = (element: HTMLElement) => {
  if (solid.matches || document.hidden || !element.isConnected || hasStaticGlassBackground(element)) return false;
  if (document.documentElement.dataset.webglGlassPreview === 'true') return false;
  if (element.getClientRects && !element.getClientRects().length) return false;
  if (element.dataset.glass === 'navigation') {
    return chrome?.getAttribute('data-panel-open') !== 'search';
  }
  if (element.dataset.glass === 'dialog') return element.hasAttribute?.('open') || !!element.closest?.('dialog[open]');
  if (element.dataset.glass === 'search') return chrome?.getAttribute('data-panel-open') === 'search' && !element.hidden && !element.closest?.('[hidden]');
  if (element.dataset.glass === 'control' || element.dataset.glass === 'menu') return !element.closest?.('[hidden]');
  if (!contents || contents.dataset.resizing === 'true' || contents.dataset.mode === 'dock') return false;
  if (element.classList.contains('article-toc-toggle-surface')) {
    return true;
  }
  return contents.dataset.open === 'true';
};

const attachElement = (element: HTMLElement, reflectionOptions: ReturnType<typeof reflection>) => {
  try {
    // Keep upstream refraction and reflection, with the accepted narrow edge.
    api!.attach(element, {
      ...material,
      blur: glassBlur(element.dataset.glass, element.classList?.contains('article-toc-toggle-surface')),
      ...reflectionOptions,
    });
    attached.add(element);
    element.dataset.glassActive = 'true';
    // Keep filter definitions alive with the persisted chrome during body swaps.
    const definitions = document.querySelector('body > svg:has(filter[id^="hyalite-"])');
    if (definitions?.tagName?.toLowerCase() === 'svg') chrome?.append(definitions);
  } catch {
    release(element);
  }
};

const sync = (refreshExisting = true, openingOnly = false) => {
  if (!api || disposed) return;
  // Read phase: evaluate eligibility across surfaces before any DOM or filter writes.
  const toAttach: HTMLElement[] = [];
  const toRefresh: HTMLElement[] = [];
  const toRelease: HTMLElement[] = [];
  for (const element of surfaces) {
    if (openingOnly && !OPENING_KINDS.has(element.dataset.glass ?? '')) continue;
    if (eligible(element)) {
      if (!attached.has(element)) {
        toAttach.push(element);
      } else if (refreshExisting && !element.classList?.contains('is-closing') && !element.closest?.('.is-closing')) {
        toRefresh.push(element);
      }
    } else if (attached.has(element)) {
      toRelease.push(element);
    }
  }
  // Write phase: detach stale surfaces, attach new surfaces, and refresh retained ones.
  for (const element of toRelease) release(element);
  if (toAttach.length) {
    const reflectionOptions = reflection();
    for (const element of toAttach) attachElement(element, reflectionOptions);
  }
  for (const element of toRefresh) {
    try {
      api.refresh(element);
    } catch {
      release(element);
    }
  }
};

const schedule = () => {
  if (!api || disposed) return;
  // Read phase: collect stale attached surfaces and newly opening surfaces together.
  const toRelease: HTMLElement[] = [];
  for (const element of attached) {
    if (!eligible(element)) toRelease.push(element);
  }
  const toAttach: HTMLElement[] = [];
  for (const element of surfaces) {
    if (!OPENING_KINDS.has(element.dataset.glass ?? '') || attached.has(element)) continue;
    if (eligible(element)) toAttach.push(element);
  }
  // Write phase: detach hidden/changing surfaces immediately, then attach opening menus before next paint.
  for (const element of toRelease) release(element);
  if (toAttach.length) {
    const reflectionOptions = reflection();
    for (const element of toAttach) attachElement(element, reflectionOptions);
  }
  window.clearTimeout(timer);
  timer = window.setTimeout(sync, motion.matches ? 0 : 300);
};

const GLASS_CLASSES = ['is-closing', 'glass-surface--static'];
const OBSERVE_OPTIONS: MutationObserverInit = {
  subtree: true,
  attributes: true,
  attributeOldValue: true,
  attributeFilter: ['class', 'hidden', 'open', 'data-panel-open', 'data-open', 'data-resizing', 'data-mode'],
};
const hasClassToken = (value: string | null, token: string): boolean => {
  if (!value) return false;
  const len = token.length;
  let idx = value.indexOf(token);
  while (idx !== -1) {
    const beforeOk = idx === 0 || value.charCodeAt(idx - 1) <= 32;
    const end = idx + len;
    const afterOk = end === value.length || value.charCodeAt(end) <= 32;
    if (beforeOk && afterOk) return true;
    idx = value.indexOf(token, idx + 1);
  }
  return false;
};
const isRelevantMutation = (record: MutationRecord) => {
  if (record.attributeName !== 'class') return true;
  const target = record.target as { getAttribute?: (name: string) => string | null } | null;
  if (!target?.getAttribute) return true;
  const current = target.getAttribute('class');
  return GLASS_CLASSES.some((token) => hasClassToken(record.oldValue, token) !== hasClassToken(current, token));
};
const onMutation = (records?: MutationRecord[]) => {
  if (!records?.length || records.some(isRelevantMutation)) schedule();
};
const observeRoots = () => {
  const roots = new Set([
    chrome,
    contents,
    footerLanguage,
    listingFilters,
    ...surfaces.filter((element) => element.dataset.glass === 'dialog').map((element) => element.closest?.('dialog') ?? element),
  ]);
  for (const root of roots) {
    if (root) observer.observe(root, OBSERVE_OPTIONS);
  }
};

const observer = new MutationObserver(onMutation);
const resize = new ResizeObserver(schedule);
const initialize = async () => {
  if (!surfaces.length || solid.matches || glassEngine(navigator.userAgent) !== 'chromium') return;
  try {
    loading ??= new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/vendor/hyalite/hyalite-0.5.0.js';
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Optional glass enhancement unavailable'));
      document.head.append(script);
    });
    await loading;
    if (disposed || !window.Hyalite?.supported()) return;
    api = window.Hyalite;
    observeRoots();
    surfaces.forEach((element) => resize.observe(element));
    sync();
  } catch { /* CSS material remains fully usable when the enhancement cannot load. */ }
};

solid.addEventListener('change', () => {
  if (!api && !solid.matches) void initialize();
  else schedule();
});
motion.addEventListener('change', schedule);
addEventListener('site:glass-preview-change', schedule);
addEventListener('site:theme-change', () => {
  if (!api || disposed) return;
  // Change reflection brightness without changing displacement or color separation.
  void api.setOpts(reflection()).catch(() => { /* Decoration stays optional. */ });
});
document.addEventListener('visibilitychange', schedule);
addEventListener('pagehide', () => {
  disposed = true;
  window.clearTimeout(timer);
  observer.disconnect();
  resize.disconnect();
  for (const element of attached) release(element);
});
addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  disposed = false;
  if (api) {
    observeRoots();
    surfaces.forEach((element) => resize.observe(element));
    sync();
  } else void initialize();
});
void initialize();
document.addEventListener('astro:before-swap', () => {
  resize.disconnect();
  for (const element of attached) {
    if (element.dataset.glass !== 'navigation') { release(element); resize.unobserve(element); }
  }
});
document.addEventListener('astro:page-load', () => {
  contents = document.querySelector<HTMLElement>('[data-article-toc]');
  footerLanguage = document.querySelector<HTMLElement>('[data-footer-language]');
  listingFilters = document.querySelector<HTMLElement>('[data-listing-filters]');
  surfaces = collectSurfaces();
  if (!api) return;
  observer.disconnect();
  observeRoots();
  surfaces.forEach((element) => resize.observe(element));
  schedule();
});
