import { onPageLoad } from './page-lifecycle';
import { glassBlur, glassEngine, hasStaticGlassBackground } from '../lib/glass-policy';

const SOLID_QUERY = '(prefers-reduced-transparency: reduce), (forced-colors: active), (prefers-contrast: more)';
const GLASS_CLASSES = ['is-closing', 'is-hidden', 'glass-surface--static'];
const MAX_DIRECT_CONTEXTS = 6;

// Upstream buildNativeMap(..., compact=true) computes size = clamp(64..512, ceil(max(w, h) * 0.75))
// and fills quadrants 0..(size >> 1)-1 and mirrored size-1..(size >> 1)+1. When size is odd,
// the center row and column (size >> 1) stay RGBA(0,0,0,0), creating a crosshair seam.
// Scale the map's input dimensions proportionally until compact size is even (keeping exact aspect/radius ratios).
const compactMapSize = (side: number) => Math.max(64, Math.min(512, Math.ceil(side * 0.75)));
const evenCompactMapDimensions = (width: number, height: number, radius: number) => {
  const maxSide = Math.max(width, height);
  if (compactMapSize(maxSide) % 2 === 0) return { width, height, radius };
  let evenSide = maxSide + 1;
  while (compactMapSize(evenSide) % 2 !== 0) evenSide += 1;
  const ratio = evenSide / maxSide;
  return {
    width: width >= height ? evenSide : width * ratio,
    height: height >= width ? evenSide : height * ratio,
    radius: radius * ratio,
  };
};

const hasClassToken = (value: string | null, token: string) =>
  !!value && value.trim().split(/\s+/).includes(token);

const isRelevantMutation = (record: MutationRecord) => {
  if (record.attributeName !== 'class') {
    return !(record.target instanceof Element && record.target.classList.contains('selection-slider'));
  }
  const target = record.target instanceof Element ? record.target : null;
  if (!target || target.classList.contains('selection-slider')) return false;
  const current = target.getAttribute('class');
  return GLASS_CLASSES.some((token) => hasClassToken(record.oldValue, token) !== hasClassToken(current, token));
};

const isRelevantTransitionTarget = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return false;
  if (target.classList.contains('selection-slider')) return false;
  return target.matches('[data-glass], .glass-menu, .search-panel, dialog, [data-article-toc]')
    || !!target.querySelector('[data-glass]');
};

let library: Promise<any> | undefined;
const loadLibrary = () => library ??= new Promise((resolve, reject) => {
  const script = document.createElement('script');
  script.src = '/vendor/simple-liquid-glass/simple-liquid-glass-5.6.0.js';
  script.onload = () => resolve((window as unknown as { SimpleGlassPreview: any }).SimpleGlassPreview);
  script.onerror = () => { script.remove(); library = undefined; reject(new Error('Optional WebGL material unavailable')); };
  document.head.append(script);
});

if (typeof window !== 'undefined' && glassEngine(navigator.userAgent) === 'webkit' && !matchMedia(SOLID_QUERY).matches) {
  void loadLibrary().catch(() => { /* Native CSS material is the complete fallback. */ });
}

let directContextCount = 0;

interface DirectPresenter {
  canvas: HTMLCanvasElement;
  prepare: (width: number, height: number) => null;
  present: (left: number, top: number, width: number, height: number, dpr: number) => void;
  release: () => void;
}

const createDirectPresenter = (holder: HTMLElement): DirectPresenter | undefined => {
  if (directContextCount >= MAX_DIRECT_CONTEXTS) return undefined;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.dataset.liquidGlassWebgl = '';
  canvas.style.cssText = 'display:block;position:absolute;left:-20px;top:-20px;pointer-events:none';
  holder.append(canvas);
  directContextCount += 1;
  let gl: WebGLRenderingContext | null = null;
  let released = false;
  return {
    canvas,
    prepare(width: number, height: number) {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      } else {
        gl ??= canvas.getContext('webgl');
        if (gl && !gl.isContextLost()) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, width, height);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
      }
      return null;
    },
    present(left: number, top: number, width: number, height: number, dpr: number) {
      const cssW = `${width / dpr}px`;
      const cssH = `${height / dpr}px`;
      const cssL = `${left / dpr}px`;
      const cssT = `${top / dpr}px`;
      if (canvas.style.width !== cssW) canvas.style.width = cssW;
      if (canvas.style.height !== cssH) canvas.style.height = cssH;
      if (canvas.style.left !== cssL) canvas.style.left = cssL;
      if (canvas.style.top !== cssT) canvas.style.top = cssT;
    },
    release() {
      if (released) return;
      released = true;
      directContextCount = Math.max(0, directContextCount - 1);
      try {
        (gl ?? canvas.getContext('webgl'))?.getExtension('WEBGL_lose_context')?.loseContext();
      } catch { /* Context may already be lost. */ }
      gl = null;
      canvas.remove();
      canvas.width = canvas.height = 0;
    },
  };
};

onPageLoad((scope) => {
  const query = new URL(location.href).searchParams;
  const forced = import.meta.env.DEV && query.get('webgl-glass') === '1';
  if (!forced && glassEngine(navigator.userAgent) !== 'webkit') return;
  const root = document.querySelector<HTMLElement>('#main-content');
  if (!root) return;
  const solid = matchMedia(SOLID_QUERY);
  let disposed = false;
  let started = false;
  const cleanup: Array<() => void> = [];
  const active = new Map<HTMLElement, { release: () => void; update: () => void }>();
  scope.cleanup(() => {
    disposed = true;
    active.forEach((entry) => entry.release());
    active.clear();
    cleanup.reverse().forEach((fn) => fn());
  });

  const boot = async () => {
    if (started || disposed || solid.matches) return;
    started = true;
    const lib = await loadLibrary();
    if (disposed) return;
    const html = document.documentElement;
    html.dataset.webglGlassPreview = 'true';
    dispatchEvent(new Event('site:glass-preview-change'));
    cleanup.push(() => { delete html.dataset.webglGlassPreview; dispatchEvent(new Event('site:glass-preview-change')); });
    const style = document.createElement('style');
    style.textContent = `
      [data-webgl-presented='true']{background:transparent!important;box-shadow:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}
    `;
    document.head.append(style);
    cleanup.push(() => style.remove());

    // Flatten long layout wrappers into bounded capture tiles. This includes
    // article headings/decks/tags and avoids downsampling an entire long page.
    const sections = () => {
      const result: HTMLElement[] = [];
      const visit = (element: HTMLElement) => {
        if (element.closest('[data-liquid-glass-scene-surface], [data-liquid-glass-ignore]') || ['SCRIPT', 'STYLE'].includes(element.tagName)) return;
        const box = element.getBoundingClientRect();
        if (!box.width || !box.height) return;
        const children = [...element.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
        const directText = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
        if (box.height > Math.max(800, innerHeight) && children.length && !directText && getComputedStyle(element).backgroundImage === 'none') children.forEach(visit);
        else result.push(element);
      };
      [...root.children].forEach((element) => { if (element instanceof HTMLElement) visit(element); });
      const footer = document.querySelector<HTMLElement>('.site-footer');
      if (footer) visit(footer);
      return result;
    };
    // Skip inlining the site's 200+ subset webfonts into every foreignObject SVG
    // tile; macOS/iOS system fonts match the refracted, blurred backdrop closely
    // without stalling startup or serialization.
    const capture = lib.createSceneCapture(root, {
      sections,
      fontEmbedCSS: '',
      maxCacheBytes: 24 * 1024 * 1024,
      onCaptureError: (error: unknown) => console.warn('Optional glass background:', error),
    });
    cleanup.push(() => capture.destroy());

    const eligible = (surface: HTMLElement) => {
      if (solid.matches || document.hidden || !surface.isConnected || hasStaticGlassBackground(surface) || surface.closest('[hidden],.is-closing,[inert]')) return false;
      if (surface.closest('dialog:not([open])')) return false;
      const box = surface.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(surface).visibility !== 'hidden';
    };
    const attach = (surface: HTMLElement) => {
      const beforeIsolation = surface.style.isolation;
      surface.style.isolation = 'isolate';
      const holder = document.createElement('div');
      holder.style.cssText = 'position:absolute;inset:0;z-index:-1;overflow:hidden;border-radius:inherit;pointer-events:none;opacity:0';
      const tint = document.createElement('div');
      const panel = ['search', 'dialog'].includes(surface.dataset.glass ?? '');
      tint.style.cssText = `position:absolute;inset:0;z-index:-1;border-radius:inherit;pointer-events:none;background:var(--glass-fill,var(--glass-tint));box-shadow:var(--glass-selection-shadow)${panel ? ',var(--shadow-overlay)' : ''};opacity:0`;
      surface.append(holder, tint);
      const present = (visible: boolean) => {
        holder.style.opacity = tint.style.opacity = visible ? '1' : '0';
        if (visible) surface.dataset.webglPresented = 'true';
        else delete surface.dataset.webglPresented;
      };
      let engine: { update: (options: unknown) => void; destroy: () => void } | undefined;
      let complete = false;
      let released = false;
      let geometry = '';
      const measure = () => {
        const box = surface.getBoundingClientRect();
        const width = Math.max(1, Math.round(box.width));
        const height = Math.max(1, Math.round(box.height));
        const rawRadius = parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 28;
        const radius = Math.round(Math.min(width / 2, height / 2, rawRadius) * 2) / 2;
        return { width, height, radius, key: `${width}:${height}:${radius}` };
      };
      const options = ({ width, height, radius }: ReturnType<typeof measure>) => {
        const lens = lib.resolveLensOptions('material', { strength: 0.16, bend: 0.7, bendWidth: 0.22 });
        const mapDims = evenCompactMapDimensions(width, height, radius);
        return {
          map: lib.buildNativeMap(mapDims.width, mapDims.height, mapDims.radius, 'material', lens, false, true),
          scale: Math.hypot(width, height) / Math.SQRT2 * lens.strength,
          dispersion: 0.16,
          specular: 0,
          classic: false,
          radius,
          blur: glassBlur(surface.dataset.glass, surface.classList.contains('article-toc-toggle-surface')),
          saturation: 100,
        };
      };
      const backdrop = capture.register(surface, (ready: boolean) => {
        if (released || disposed) return;
        complete = ready;
        if (ready && !engine) {
          const onStatus = (status: string) => {
            surface.dataset.webglStatus = status;
            present(complete && status === 'active');
          };
          try {
            const size = measure();
            const initialOptions = options(size);
            const presenter = createDirectPresenter(holder);
            if (presenter) {
              try {
                engine = lib.createWebGLEngine(surface, holder, backdrop.canvas, initialOptions, onStatus, undefined, false, presenter);
              } catch {
                presenter.release();
              }
            }
            engine ??= lib.createWebGLEngine(surface, holder, backdrop.canvas, initialOptions, onStatus);
            geometry = size.key;
          } catch {
            delete surface.dataset.webglStatus;
          }
        }
        present(ready && surface.dataset.webglStatus === 'active');
      });
      return {
        update() {
          if (!engine) return;
          const size = measure();
          if (size.key === geometry) return;
          engine.update(options(size));
          geometry = size.key;
        },
        release() {
          released = true;
          engine?.destroy();
          backdrop.release();
          present(false);
          holder.remove(); tint.remove();
          surface.style.isolation = beforeIsolation;
          delete surface.dataset.webglStatus;
        },
      };
    };
    let frame = 0;
    const sync = () => {
      frame = 0;
      for (const [surface, entry] of active) if (!eligible(surface)) { entry.release(); active.delete(surface); }
      for (const surface of document.querySelectorAll<HTMLElement>('[data-glass]')) {
        if (!['navigation', 'contents', 'control', 'menu', 'dialog', 'search'].includes(surface.dataset.glass ?? '') || !eligible(surface)) continue;
        if (!active.has(surface)) active.set(surface, attach(surface));
        active.get(surface)?.update();
      }
    };
    const schedule = () => { if (!disposed && !frame) frame = requestAnimationFrame(sync); };
    const onMutation = (records: MutationRecord[]) => {
      if (records.some(isRelevantMutation)) schedule();
    };
    const onMotionEnd = (event: Event) => {
      if (isRelevantTransitionTarget(event.target)) schedule();
    };
    const observer = new MutationObserver(onMutation);
    observer.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ['hidden', 'open', 'class', 'inert', 'data-open', 'data-mode', 'data-initialized'],
    });
    const resize = new ResizeObserver(schedule);
    document.querySelectorAll<HTMLElement>('[data-glass]').forEach((surface) => resize.observe(surface));
    solid.addEventListener('change', schedule);
    document.addEventListener('visibilitychange', schedule);
    scope.onWindow('resize', schedule, { passive: true });
    scope.onWindow('animationend', onMotionEnd, true);
    scope.onWindow('transitionend', onMotionEnd, true);
    scope.onWindow('site:theme-change', () => { root.dispatchEvent(new Event('input', { bubbles: true })); schedule(); });
    cleanup.push(() => {
      cancelAnimationFrame(frame); observer.disconnect(); resize.disconnect();
      solid.removeEventListener('change', schedule); document.removeEventListener('visibilitychange', schedule);
    });
    schedule();
  };

  const onSolidChange = () => {
    if (!started && !solid.matches) {
      void boot().catch(() => { started = false; /* Native CSS material is the complete fallback. */ });
    }
  };
  solid.addEventListener('change', onSolidChange);
  cleanup.push(() => solid.removeEventListener('change', onSolidChange));
  void boot().catch(() => { started = false; /* Native CSS material is the complete fallback. */ });
});
