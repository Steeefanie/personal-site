export interface PageScope {
  onWindow: typeof window.addEventListener;
  cleanup: (callback: () => void) => void;
}

/** Rebind page-owned controls after Astro swaps, and release their global listeners. */
export function onPageLoad(initialize: (scope: PageScope) => void) {
  let dispose: (() => void) | undefined;
  const run = () => {
    dispose?.();
    const controller = new AbortController();
    const cleanups: Array<() => void> = [];
    const onWindow = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      const normalized = typeof options === 'boolean' ? { capture: options } : options;
      const invoke = type === 'pagehide' || type === 'beforeunload' || type === 'pageshow'
        ? (event: Event) => (typeof listener === 'function' ? listener.call(window, event) : listener.handleEvent(event))
        : undefined;
      const synthesizePageshow = type === 'pageshow'
        && document.readyState !== 'loading'
        && document.readyState !== 'interactive';
      if (!(synthesizePageshow && normalized?.once)) {
        window.addEventListener(type, listener, { ...normalized, signal: controller.signal });
      }
      if ((type === 'pagehide' || type === 'beforeunload') && invoke) {
        cleanups.push(() => invoke(new Event(type)));
      }
      if (synthesizePageshow && invoke) {
        queueMicrotask(() => {
          if (!controller.signal.aborted) invoke(new PageTransitionEvent('pageshow'));
        });
      }
    }) as typeof window.addEventListener;
    dispose = () => {
      try {
        for (const cleanup of cleanups) {
          try { cleanup(); } catch { /* Isolate teardown failures so remaining cleanups still run. */ }
        }
      } finally {
        controller.abort();
        dispose = undefined;
      }
    };
    initialize({ onWindow, cleanup: (callback) => cleanups.push(callback) });
  };
  document.addEventListener('astro:page-load', run);
  document.addEventListener('astro:before-swap', () => dispose?.());
}
