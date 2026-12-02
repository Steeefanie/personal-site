import { onPageLoad } from './page-lifecycle';
import { buildSquircleLensMap, GLASS_REFRACTION, webglBlur } from '../lib/glass-map';
import { glassBlur, glassEngine, hasStaticGlassBackground } from '../lib/glass-policy';

const SOLID_QUERY = '(prefers-reduced-transparency: reduce), (forced-colors: active), (prefers-contrast: more)';
const GLASS_CLASSES = ['is-closing', 'glass-surface--static'];
const GLASS_KINDS = new Set(['navigation', 'contents', 'control', 'menu', 'dialog', 'search']);
const PANEL_KINDS = new Set(['search', 'dialog']);
const MAX_DIRECT_CONTEXTS = 6;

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
  const active = new Map<HTMLElement, {
    release: () => void;
    read: () => { blocked: boolean; size?: { width: number; height: number; radius: number; dpr: number; key: string } };
    apply: (snapshot: { blocked: boolean; size?: { width: number; height: number; radius: number; dpr: number; key: string } }) => void;
  }>();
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
    const collectSections = (container: HTMLElement, includeFooter = false) => {
      const result: HTMLElement[] = [];
      const maxTileHeight = Math.max(800, innerHeight);
      const visit = (element: HTMLElement) => {
        if (
          element.hasAttribute?.('data-liquid-glass-scene-surface')
          || element.hasAttribute?.('data-liquid-glass-ignore')
          || element.tagName === 'SCRIPT'
          || element.tagName === 'STYLE'
        ) return;
        const box = element.getBoundingClientRect();
        if (!box.width || !box.height) return;
        if (box.height > maxTileHeight && element.children.length > 0) {
          let directText = false;
          for (let i = 0; i < element.childNodes.length; i += 1) {
            const node = element.childNodes[i];
            if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
              directText = true;
              break;
            }
          }
          if (!directText && getComputedStyle(element).backgroundImage === 'none') {
            for (let i = 0; i < element.children.length; i += 1) {
              const child = element.children[i];
              if (child instanceof HTMLElement) visit(child);
            }
            return;
          }
        }
        result.push(element);
      };
      if (!container.closest?.('[data-liquid-glass-scene-surface], [data-liquid-glass-ignore]')) {
        for (let i = 0; i < container.children.length; i += 1) {
          const child = container.children[i];
          if (child instanceof HTMLElement) visit(child);
        }
      }
      if (includeFooter) {
        const footer = document.querySelector<HTMLElement>('.site-footer');
        if (footer && !footer.closest?.('[data-liquid-glass-scene-surface], [data-liquid-glass-ignore]')) {
          visit(footer);
        }
      }
      return result;
    };
    const createCapture = (container: HTMLElement, includeFooter: boolean, maxCacheBytes: number) =>
      // Skip inlining the site's 200+ subset webfonts into every foreignObject SVG
      // tile; macOS/iOS system fonts match the refracted, blurred backdrop closely
      // without stalling startup or serialization.
      lib.createSceneCapture(container, {
        sections: () => collectSections(container, includeFooter),
        fontEmbedCSS: '',
        maxCacheBytes,
        onCaptureError: (error: unknown) => console.warn('Optional glass background:', error),
      });
    const capture = createCapture(root, true, 24 * 1024 * 1024);
    const overlayCaptures = new Map<HTMLElement, { capture: ReturnType<typeof createCapture>; refs: number }>();
    const acquireCapture = (sceneRoot: HTMLElement) => {
      if (sceneRoot === root) return capture;
      let entry = overlayCaptures.get(sceneRoot);
      if (!entry) {
        entry = { capture: createCapture(sceneRoot, false, 8 * 1024 * 1024), refs: 0 };
        overlayCaptures.set(sceneRoot, entry);
      }
      entry.refs += 1;
      return entry.capture;
    };
    const releaseCapture = (sceneRoot: HTMLElement) => {
      if (sceneRoot === root) return;
      const entry = overlayCaptures.get(sceneRoot);
      if (!entry) return;
      entry.refs -= 1;
      if (entry.refs <= 0) {
        entry.capture.destroy();
        overlayCaptures.delete(sceneRoot);
      }
    };
    cleanup.push(() => {
      overlayCaptures.forEach((entry) => entry.capture.destroy());
      overlayCaptures.clear();
      capture.destroy();
    });

    const resolveScene = (surface: HTMLElement) => {
      const searchShell = surface.closest<HTMLElement>('.search-panel-shell');
      const searchInner = searchShell?.querySelector<HTMLElement>('.search-panel-inner');
      if (searchInner) return { sceneRoot: searchInner, scrollContainer: null };
      const guestbookShell = surface.closest<HTMLElement>('.guestbook-shell');
      const guestbookScroll = guestbookShell?.querySelector<HTMLElement>('.guestbook-scroll');
      const guestbookLayout = guestbookScroll?.querySelector<HTMLElement>('.guestbook-layout');
      if (guestbookLayout && guestbookScroll) return { sceneRoot: guestbookLayout, scrollContainer: guestbookScroll };
      return { sceneRoot: root, scrollContainer: null };
    };
    const pageOrigin = new URL(location.href).origin;
    const isCrossOriginFrame = (frame: HTMLElement) => {
      const src = frame.getAttribute('src') ?? '';
      if (!src) return false;
      try {
        return new URL(src, location.href).origin !== pageOrigin;
      } catch {
        return true;
      }
    };
    const hasCrossOriginFrameBehind = (sceneRoot: HTMLElement, surface: HTMLElement) => {
      const frames = sceneRoot.querySelectorAll?.<HTMLElement>('iframe');
      if (!frames?.length) return false;
      const surfaceBox = surface.getBoundingClientRect();
      if (!surfaceBox.width || !surfaceBox.height) return false;
      for (const frame of frames) {
        if (!isCrossOriginFrame(frame)) continue;
        const frameBox = frame.getBoundingClientRect();
        if (!frameBox.width || !frameBox.height) continue;
        if (frameBox.left < surfaceBox.right && frameBox.right > surfaceBox.left
          && frameBox.top < surfaceBox.bottom && frameBox.bottom > surfaceBox.top) {
          return true;
        }
      }
      return false;
    };

    const eligible = (surface: HTMLElement) => {
      if (solid.matches || document.hidden || !surface.isConnected || hasStaticGlassBackground(surface) || surface.closest('[hidden],.is-closing,[inert]')) return false;
      if (surface.closest('dialog:not([open])')) return false;
      const box = surface.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(surface).visibility !== 'hidden';
    };
    const attach = (surface: HTMLElement) => {
      const { sceneRoot, scrollContainer } = resolveScene(surface);
      const targetCapture = acquireCapture(sceneRoot);
      const beforeIsolation = surface.style.isolation;
      surface.style.isolation = 'isolate';
      const holder = document.createElement('div');
      holder.style.cssText = 'position:absolute;inset:0;z-index:-1;overflow:hidden;border-radius:inherit;pointer-events:none;opacity:0';
      const tint = document.createElement('div');
      const panel = PANEL_KINDS.has(surface.dataset.glass ?? '');
      tint.style.cssText = `position:absolute;inset:0;z-index:-1;border-radius:inherit;pointer-events:none;background:var(--glass-fill,var(--glass-tint));box-shadow:var(--glass-selection-shadow)${panel ? ',var(--shadow-overlay)' : ''};opacity:0`;
      surface.append(holder, tint);
      let presented = false;
      const present = (visible: boolean) => {
        if (presented === visible) return;
        presented = visible;
        holder.style.opacity = tint.style.opacity = visible ? '1' : '0';
        if (visible) surface.dataset.webglPresented = 'true';
        else delete surface.dataset.webglPresented;
      };
      let engine: { update: (options: unknown) => void; destroy: () => void } | undefined;
      let complete = false;
      let released = false;
      let geometry = '';
      let scrollFrame = 0;
      const syncPresentation = () => {
        if (released || disposed) return;
        present(complete && surface.dataset.webglStatus === 'active' && !hasCrossOriginFrameBehind(sceneRoot, surface));
      };
      const onContainerScroll = () => {
        if (released || disposed || scrollFrame) return;
        scrollFrame = requestAnimationFrame(() => {
          scrollFrame = 0;
          syncPresentation();
        });
      };
      scrollContainer?.addEventListener?.('scroll', onContainerScroll, { passive: true });
      const measure = () => {
        const box = surface.getBoundingClientRect();
        const width = Math.max(1, Math.round(box.width));
        const height = Math.max(1, Math.round(box.height));
        const radiusToken = String(getComputedStyle(surface).borderTopLeftRadius ?? '').trim().split(/\s+/)[0] || '';
        const parsedRadius = parseFloat(radiusToken);
        const rawRadius = Number.isFinite(parsedRadius)
          ? (radiusToken.endsWith('%') ? (parsedRadius / 100) * Math.min(width, height) : parsedRadius)
          : 28;
        const radius = Math.round(Math.min(width / 2, height / 2, rawRadius) * 2) / 2;
        const dpr = Math.min(window.devicePixelRatio || 1, 3);
        return { width, height, radius, dpr, key: `${width}:${height}:${radius}:${dpr}` };
      };
      const options = ({ width, height, radius, dpr }: ReturnType<typeof measure>) => {
        const lens = buildSquircleLensMap(width, height, radius);
        const cssBlur = glassBlur(surface.dataset.glass, surface.classList.contains('article-toc-toggle-surface'));
        return {
          map: lens.map,
          scale: lens.scale,
          neutralPoint: lens.neutralPoint,
          dispersion: GLASS_REFRACTION.dispersion * 2,
          additiveDispersion: true,
          specular: 0,
          classic: false,
          radius,
          blur: webglBlur(cssBlur, dpr),
          saturation: 100,
        };
      };
      const backdrop = targetCapture.register(surface, (ready: boolean) => {
        if (released || disposed) return;
        complete = ready;
        if (ready && !engine) {
          const onStatus = (status: string) => {
            surface.dataset.webglStatus = status;
            syncPresentation();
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
        syncPresentation();
      });
      return {
        read() {
          const blocked = hasCrossOriginFrameBehind(sceneRoot, surface);
          const size = engine ? measure() : undefined;
          return { blocked, size };
        },
        apply(snapshot: { blocked: boolean; size?: { width: number; height: number; radius: number; dpr: number; key: string } }) {
          if (released || disposed) return;
          present(complete && surface.dataset.webglStatus === 'active' && !snapshot.blocked);
          if (!engine || !snapshot.size || snapshot.size.key === geometry) return;
          engine.update(options(snapshot.size));
          geometry = snapshot.size.key;
        },
        release() {
          released = true;
          cancelAnimationFrame(scrollFrame);
          scrollContainer?.removeEventListener?.('scroll', onContainerScroll);
          engine?.destroy();
          backdrop.release();
          releaseCapture(sceneRoot);
          present(false);
          holder.remove(); tint.remove();
          surface.style.isolation = beforeIsolation;
          delete surface.dataset.webglStatus;
        },
      };
    };
    let frame = 0;
    const observedSurfaces = new WeakSet<HTMLElement>();
    const schedule = () => { if (!disposed && !frame) frame = requestAnimationFrame(sync); };
    const onMutation = (records: MutationRecord[]) => {
      if (records.some(isRelevantMutation)) schedule();
    };
    const onMotionEnd = (event: Event) => {
      if (isRelevantTransitionTarget(event.target)) schedule();
    };
    const observer = new MutationObserver(onMutation);
    const resize = new ResizeObserver(schedule);
    const observeSurface = (surface: HTMLElement) => {
      if (observedSurfaces.has(surface)) return;
      observedSurfaces.add(surface);
      resize.observe(surface);
    };
    const sync = () => {
      frame = 0;
      if (disposed) return;

      // Fast path: background tab or reduced transparency releases everything without layout reads.
      if (solid.matches || document.hidden) {
        for (const [surface, entry] of active) {
          entry.release();
          active.delete(surface);
        }
        return;
      }

      // Read phase: evaluate eligibility and measure retained active surfaces before any DOM mutations.
      const nextEligible = new Set<HTMLElement>();
      for (const surface of document.querySelectorAll<HTMLElement>('[data-glass]')) {
        observeSurface(surface);
        if (GLASS_KINDS.has(surface.dataset.glass ?? '') && eligible(surface)) {
          nextEligible.add(surface);
        }
      }
      const snapshots: Array<{
        entry: { apply: (snapshot: { blocked: boolean; size?: { width: number; height: number; radius: number; dpr: number; key: string } }) => void };
        snapshot: { blocked: boolean; size?: { width: number; height: number; radius: number; dpr: number; key: string } };
      }> = [];
      for (const surface of nextEligible) {
        const entry = active.get(surface);
        if (entry) snapshots.push({ entry, snapshot: entry.read() });
      }

      // Write phase: release removed entries, apply updates to retained entries, and attach new entries.
      for (const [surface, entry] of active) {
        if (!nextEligible.has(surface)) {
          entry.release();
          active.delete(surface);
        }
      }
      for (const { entry, snapshot } of snapshots) entry.apply(snapshot);
      for (const surface of nextEligible) {
        if (!active.has(surface)) active.set(surface, attach(surface));
      }
    };
    const onVisibilityChange = () => {
      if (disposed) return;
      if (document.hidden) {
        if (frame) {
          cancelAnimationFrame(frame);
          frame = 0;
        }
        sync();
      } else {
        schedule();
      }
    };
    observer.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ['hidden', 'open', 'class', 'inert', 'data-open', 'data-mode', 'data-initialized', 'data-giscus-state'],
    });
    document.querySelectorAll<HTMLElement>('[data-glass]').forEach(observeSurface);
    solid.addEventListener('change', schedule);
    document.addEventListener('visibilitychange', onVisibilityChange);
    scope.onWindow('resize', schedule, { passive: true });
    scope.onWindow('animationend', onMotionEnd, true);
    scope.onWindow('transitionend', onMotionEnd, true);
    scope.onWindow('site:theme-change', () => {
      root.dispatchEvent(new Event('input', { bubbles: true }));
      overlayCaptures.forEach((_entry, sceneRoot) => sceneRoot.dispatchEvent(new Event('input', { bubbles: true })));
      schedule();
    });
    cleanup.push(() => {
      cancelAnimationFrame(frame); observer.disconnect(); resize.disconnect();
      solid.removeEventListener('change', schedule); document.removeEventListener('visibilitychange', onVisibilityChange);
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
