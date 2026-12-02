

import { onPageLoad } from './page-lifecycle';
onPageLoad((scope) => {
  const addEventListener = scope.onWindow;
const root = document.querySelector<HTMLElement>('[data-article-toc]');

if (root && root.dataset.initialized !== 'true') {
  root.dataset.initialized = 'true';

  const panel = root.querySelector<HTMLElement>('[data-article-toc-panel]');
  const toggle = root.querySelector<HTMLButtonElement>('[data-article-toc-toggle]');
  const resizer = root.querySelector<HTMLElement>('[data-article-toc-resizer]');
  const resetButton = root.querySelector<HTMLButtonElement>('[data-article-toc-reset]');
  const panelHeader = root.querySelector<HTMLElement>('.article-toc-header');
  const panelNav = root.querySelector<HTMLElement>('.article-toc-nav');
  const tocList = root.querySelector<HTMLElement>('[data-article-toc-list]');
  const isDynamic = root.dataset.tocDynamic === 'true';
  const storageKey = 'article-toc-width';
  const minWidth = 200;
  const maxWidth = 440;
  const minAutoWidth = 200;
  const maxAutoWidth = 380;
  const fixedPanelSpace = 72;
  let open = false;
  let initializing = true;
  let layoutMode: string | undefined;
  let dragStartX = 0;
  let dragStartWidth = 0;
  let currentWidth = 300;
  let automaticWidth = 300;
  let manualWidth: number | null = null;
  let dragFrame = 0;
  let pendingDragWidth = 0;
  let resizePointerId: number | null = null;
  let scrollFrame = 0;
  let measurementFrame = 0;
  let closeAnimationTimer = 0;
  scope.cleanup(() => {
    open = false;
    resizePointerId = null;
    clearTimeout(closeAnimationTimer);
    [dragFrame, scrollFrame, measurementFrame].forEach(cancelAnimationFrame);
    for (const name of ['data-article-toc-open', 'data-article-toc-mode', 'data-article-toc-resizing', 'data-article-toc-layout']) {
      document.documentElement.removeAttribute(name);
    }
  });

  let cachedTokens = {
    chromeTop: 12,
    headerHeight: 72,
    tocEdge: 16,
    contentWide: 1120,
    contentReading: 740,
    reportTocContentWidth: 800,
    pageGutter: 30,
  };
  let cachedNavPadding = 32;
  let lastHeaderHeight: number | null = null;
  let lastContentHeight: number | null = null;
  let measureContext: CanvasRenderingContext2D | null = null;
  let brandElement: HTMLElement | null = null;
  let lastToggleLeft: number | null = null;
  let lastToggleTop: number | null = null;
  let linksBySlug = new Map<string, HTMLAnchorElement>();
  let cachedHeadings: HTMLElement[] = [];
  let activeLink: HTMLAnchorElement | null = null;

  const refreshTokens = () => {
    const style = getComputedStyle(document.documentElement);
    const read = (name: string, fallback: number) => {
      const value = Number.parseFloat(style.getPropertyValue(name));
      return Number.isFinite(value) ? value : fallback;
    };
    cachedTokens = {
      chromeTop: read('--chrome-top', 12),
      headerHeight: read('--header-height', 72),
      tocEdge: read('--article-toc-edge', 16),
      contentWide: read('--content-wide', 1120),
      contentReading: read('--content-reading', 740),
      reportTocContentWidth: read('--report-toc-content-width', 800),
      pageGutter: read('--page-gutter', 30),
    };
    if (panelNav) {
      const navStyle = getComputedStyle(panelNav);
      const padding = Number.parseFloat(navStyle.paddingTop) + Number.parseFloat(navStyle.paddingBottom);
      if (Number.isFinite(padding)) cachedNavPadding = padding;
    }
  };
  const getBrandElement = () => {
    if (!brandElement?.isConnected) {
      brandElement = document.querySelector<HTMLElement>('.top-chrome > .site-name');
    }
    return brandElement;
  };
  const clamp = (value: number, minimum: number, maximum: number) => Math.min(Math.max(value, minimum), maximum);
  const layoutViewportWidth = () => document.documentElement.clientWidth;
  let previousLayoutWidth = layoutViewportWidth();
  const panelEdge = () => cachedTokens.tocEdge;
  const viewportMaximum = (vw = layoutViewportWidth()) => Math.max(minWidth, Math.min(maxWidth, vw - panelEdge() * 2));
  const preferredWidth = () => manualWidth ?? automaticWidth;
  const headingTopOffset = () => (
    cachedTokens.headerHeight + cachedTokens.chromeTop
    + (root.dataset.mode === 'overlay' ? panelEdge() + 56 : 24)
  );

  const readStoredWidth = () => {
    try {
      const value = Number(localStorage.getItem(storageKey));
      return Number.isFinite(value) && value > 0 ? value : null;
    } catch {
      return null;
    }
  };

  const saveManualWidth = () => {
    if (manualWidth === null) return;
    try { localStorage.setItem(storageKey, String(Math.round(manualWidth))); } catch { /* Storage may be unavailable. */ }
  };

  const clearStoredWidth = () => {
    try { localStorage.removeItem(storageKey); } catch { /* Storage may be unavailable. */ }
  };

  const syncResetControl = () => {
    if (resetButton) resetButton.hidden = manualWidth === null;
    root.dataset.widthMode = manualWidth === null ? 'automatic' : 'manual';
  };

  const syncPanelHeight = () => {
    const activeList = tocList?.isConnected ? tocList : root.querySelector<HTMLElement>('[data-article-toc-list]');
    if (!activeList || !panelNav) return;

    // Measure the list at its expanded width without resizing the visible shell.
    const toggleMeasuring = !open;
    if (toggleMeasuring) root.dataset.measuring = 'true';
    const headerHeight = Math.max(58, panelHeader?.getBoundingClientRect().height ?? 0);
    const listHeight = Math.max(activeList.scrollHeight, activeList.getBoundingClientRect().height);
    const contentHeight = Math.ceil(headerHeight + listHeight + cachedNavPadding);
    if (toggleMeasuring) delete root.dataset.measuring;
    if (headerHeight !== lastHeaderHeight) {
      lastHeaderHeight = headerHeight;
      root.style.setProperty('--article-toc-header-height', `${headerHeight}px`);
    }
    if (contentHeight !== lastContentHeight) {
      lastContentHeight = contentHeight;
      root.style.setProperty('--article-toc-content-height', `${contentHeight}px`);
    }
  };

  const syncLabels = () => {
    if (toggle) {
      toggle.setAttribute('aria-label', open
        ? toggle.dataset.closeLabel ?? 'Close contents'
        : toggle.dataset.openLabel ?? 'Open contents');
    }
  };

  const syncControlPosition = (brandRect?: DOMRect, viewportWidth?: number) => {
    if (panel?.classList.contains('is-closing')) return;
    const headerTop = cachedTokens.chromeTop + (cachedTokens.headerHeight - 56) / 2;
    const brand = brandRect ?? getBrandElement()?.getBoundingClientRect();
    const vw = viewportWidth ?? layoutViewportWidth();
    const left = brand?.left ?? Math.max(16, (vw - cachedTokens.contentWide) / 2);
    const overlay = root.dataset.mode === 'overlay';
    const top = overlay ? headerTop : Math.max(headerTop, (brand?.bottom ?? headerTop + 24) + 24);
    if (left !== lastToggleLeft) {
      lastToggleLeft = left;
      root.style.setProperty('--toc-toggle-left', `${left}px`);
      root.style.setProperty('--toc-panel-left', `${left}px`);
    }
    if (top !== lastToggleTop) {
      lastToggleTop = top;
      root.style.setProperty('--toc-toggle-top', `${top}px`);
      root.style.setProperty('--article-toc-top', `${top + 64}px`);
    }
  };

  const clearDocumentTocState = () => {
    for (const name of ['data-article-toc-open', 'data-article-toc-mode', 'data-article-toc-resizing', 'data-article-toc-layout']) {
      document.documentElement.removeAttribute(name);
    }
  };

  const updateLayoutMode = (metrics?: { viewportWidth?: number; brand?: DOMRect }) => {
    if (root.hidden) {
      open = false;
      layoutMode = undefined;
      root.dataset.open = 'false';
      toggle?.setAttribute('aria-expanded', 'false');
      panel?.setAttribute('aria-hidden', 'true');
      if (panel) panel.inert = true;
      clearDocumentTocState();
      return;
    }
    const readingWidth = isDynamic
      ? cachedTokens.reportTocContentWidth
      : cachedTokens.contentReading;
    const gutter = cachedTokens.pageGutter;
    const viewportWidth = metrics?.viewportWidth ?? layoutViewportWidth();
    const brand = metrics?.brand ?? getBrandElement()?.getBoundingClientRect();
    const originalContentWidth = Math.min(readingWidth, Math.max(0, viewportWidth - gutter * 2));
    const reservedWidth = currentWidth + panelEdge() * 2;
    const panelLeft = brand?.left ?? Math.max(panelEdge(), (viewportWidth - cachedTokens.contentWide) / 2);
    const dockedContentLeft = reservedWidth + Math.max(0, (viewportWidth - reservedWidth - originalContentWidth) / 2);
    const actualGap = dockedContentLeft - (panelLeft + currentWidth);
    const canDock = viewportWidth - reservedWidth >= originalContentWidth + gutter * 2 && actualGap >= 24;
    const mode = canDock ? 'dock' : 'overlay';
    const changed = layoutMode !== mode;
    layoutMode = mode;
    root.dataset.mode = mode;
    document.documentElement.dataset.articleTocLayout = mode;
    if (changed) {
      setOpen(mode === 'dock', false, false, !initializing, { skipWidthSync: true, brand, viewportWidth });
    }
    syncControlPosition(brand, viewportWidth);

    if (open) {
      document.documentElement.dataset.articleTocMode = mode;
    }
  };

  const applyWidth = (value: number) => {
    const viewportWidth = layoutViewportWidth();
    const brand = getBrandElement()?.getBoundingClientRect();
    currentWidth = clamp(value, minWidth, viewportMaximum(viewportWidth));
    document.documentElement.style.setProperty('--article-toc-width', `${currentWidth}px`);
    resizer?.setAttribute('aria-valuenow', String(Math.round(currentWidth)));
    updateLayoutMode({ viewportWidth, brand });
    syncPanelHeight();
  };

  const measureAutomaticWidth = () => {
    const titles = [...root.querySelectorAll<HTMLElement>('[data-article-toc-title]')];
    if (titles.length === 0) return 300;

    measureContext ??= document.createElement('canvas').getContext('2d');
    const context = measureContext;
    if (!context) return 300;

    const fontByDepth = new Map<number, string>();
    const widths = titles.map((title) => {
      const link = title.closest<HTMLElement>('[data-article-toc-link]');
      const depth = Number(link?.dataset.depth ?? 2);
      let font = fontByDepth.get(depth);
      if (font === undefined) {
        font = getComputedStyle(title).font;
        fontByDepth.set(depth, font);
      }
      context.font = font;
      return context.measureText(title.textContent ?? '').width + (depth === 3 ? 18 : 0);
    }).sort((a, b) => a - b);

    const percentileIndex = Math.ceil(widths.length * .8) - 1;
    const percentile80 = widths[percentileIndex];
    const longest = widths[widths.length - 1];
    const titleWidth = longest > percentile80 * 1.2 ? percentile80 * 1.2 : longest;
    return clamp(titleWidth + fixedPanelSpace, minAutoWidth, maxAutoWidth);
  };

  const refreshAutomaticWidth = () => {
    automaticWidth = measureAutomaticWidth();
    if (manualWidth === null) applyWidth(automaticWidth);
  };

  const refreshLinkCache = () => {
    linksBySlug = new Map();
    activeLink = null;
    for (const link of root.querySelectorAll<HTMLAnchorElement>('[data-article-toc-link]')) {
      const slug = link.dataset.slug;
      if (slug) linksBySlug.set(slug, link);
      if (link.getAttribute('aria-current') === 'location') activeLink = link;
    }
  };

  const refreshHeadingCache = () => {
    cachedHeadings = isDynamic
      ? [...document.querySelectorAll<HTMLElement>('[data-report-toc-heading]')].filter((el) => el.getClientRects().length > 0)
      : [...document.querySelectorAll<HTMLElement>('.prose :is(h2, h3)')];
  };

  const setActiveLink = (next: HTMLAnchorElement | null) => {
    if (next === activeLink) return;
    activeLink?.removeAttribute('aria-current');
    if (next) next.setAttribute('aria-current', 'location');
    activeLink = next;
  };

  const updateActiveHeading = () => {
    if (scrollFrame) {
      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
    }
    if (root.hidden) return;
    // Batch all layout reads (brand position, scroll height, heading rects) before any DOM writes.
    const brand = getBrandElement()?.getBoundingClientRect();
    const viewportWidth = layoutViewportWidth();
    if (cachedHeadings.length === 0 || !cachedHeadings[0].isConnected) {
      refreshHeadingCache();
    }
    const headings = cachedHeadings;
    let nextActive: HTMLAnchorElement | null | undefined;
    if (headings.length > 0) {
      const threshold = headingTopOffset();
      const atPageEnd = window.scrollY > 0
        && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      let active = atPageEnd ? headings[headings.length - 1] : headings[0];
      if (!atPageEnd) {
        let low = 0;
        let high = headings.length - 1;
        let activeIndex = 0;
        const limit = threshold + 1;
        while (low <= high) {
          const mid = (low + high) >>> 1;
          if (headings[mid].getBoundingClientRect().top <= limit) {
            activeIndex = mid;
            low = mid + 1;
          } else {
            high = mid - 1;
          }
        }
        active = headings[activeIndex];
      }
      nextActive = linksBySlug.get(active.id) ?? null;
    }
    syncControlPosition(brand, viewportWidth);
    if (nextActive !== undefined) setActiveLink(nextActive);
  };

  const queueActiveHeadingUpdate = () => {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(updateActiveHeading);
  };

  const setOpen = (
    nextOpen: boolean,
    restoreFocus = false,
    focusCurrentLink = false,
    animate = !initializing,
    options?: { skipWidthSync?: boolean; brand?: DOMRect; viewportWidth?: number },
  ) => {
    if (!panel || !toggle) return;
    root.dataset.tocMotion = animate ? 'interactive' : 'initial';
    const animateClose = animate && open && !nextOpen && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    clearTimeout(closeAnimationTimer);
    panel.classList.remove('is-closing');
    open = nextOpen;
    root.dataset.open = String(open || animateClose);
    if (animateClose) {
      panel.classList.add('is-closing');
      closeAnimationTimer = window.setTimeout(() => {
        panel.classList.remove('is-closing');
        root.dataset.open = 'false';
        syncControlPosition();
      }, 180);
    }
    toggle.setAttribute('aria-expanded', String(open));
    panel.setAttribute('aria-hidden', String(!open));
    panel.inert = !open;
    syncLabels();

    if (open) {
      if (!options?.skipWidthSync) applyWidth(preferredWidth());
      document.documentElement.dataset.articleTocOpen = 'true';
      document.documentElement.dataset.articleTocMode = root.dataset.mode ?? 'overlay';
      requestAnimationFrame(() => {
        if (!open) return;
        updateActiveHeading();
        const current = activeLink;
        if (!current) return;
        if (panelNav) {
          const bounds = panelNav.getBoundingClientRect();
          const target = current.getBoundingClientRect();
          if (target.top < bounds.top || target.bottom > bounds.bottom) {
            panelNav.scrollTo({
              top: Math.max(0, panelNav.scrollTop + target.top - bounds.top - (bounds.height - target.height) / 2),
              behavior: 'instant',
            });
          }
        }
        if (focusCurrentLink) current.focus({ preventScroll: true });
      });
    } else {
      if (!options?.skipWidthSync) syncControlPosition(options?.brand, options?.viewportWidth);
      document.documentElement.removeAttribute('data-article-toc-open');
      document.documentElement.removeAttribute('data-article-toc-mode');
      if (restoreFocus) toggle.focus();
    }
  };

  const closeOverlayOnContentScroll = () => {
    if (open && root.dataset.mode === 'overlay') setOpen(false);
  };

  const resetAutomaticWidth = () => {
    manualWidth = null;
    clearStoredWidth();
    syncResetControl();
    refreshAutomaticWidth();
  };

  const setManualWidth = (value: number, persist: boolean) => {
    manualWidth = clamp(value, minWidth, maxWidth);
    syncResetControl();
    applyWidth(manualWidth);
    if (persist) saveManualWidth();
  };

  toggle?.addEventListener('click', (event) => setOpen(!open, open, event.detail === 0, true));
  addEventListener('pointerdown', (event) => {
    if (open && root.dataset.mode === 'overlay' && !root.contains(event.target as Node)) setOpen(false);
  });
  resetButton?.addEventListener('click', resetAutomaticWidth);

  tocList?.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('[data-article-toc-link]') : null;
    if (!link) return;
    const slug = link.dataset.slug;
    const target = slug
      ? (isDynamic
        ? document.getElementById(slug)
        : document.querySelector<HTMLElement>('.prose')?.querySelector<HTMLElement>(`#${CSS.escape(slug)}`))
      : null;
    if (!target || !slug) return;
    event.preventDefault();
    const overlay = root.dataset.mode === 'overlay';
    if (overlay) setOpen(false);
    if (!isDynamic) {
      const url = new URL(location.href);
      url.hash = slug;
      history.pushState(history.state, '', url);
    }

    const targetTop = window.scrollY + target.getBoundingClientRect().top;
    const topOffset = headingTopOffset();
    const maximumScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const nextScrollY = clamp(targetTop - topOffset, 0, maximumScroll);
    window.scrollTo({ top: nextScrollY, behavior: 'instant' });
    setActiveLink(link);
  });

  resizer?.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    resizePointerId = event.pointerId;
    resizer.setPointerCapture(event.pointerId);
    dragStartX = event.clientX;
    dragStartWidth = currentWidth;
    root.dataset.resizing = 'true';
    document.documentElement.dataset.articleTocResizing = 'true';
  });

  resizer?.addEventListener('pointermove', (event) => {
    if (resizePointerId !== event.pointerId) return;
    pendingDragWidth = dragStartWidth + event.clientX - dragStartX;
    if (dragFrame) return;
    dragFrame = requestAnimationFrame(() => {
      dragFrame = 0;
      setManualWidth(pendingDragWidth, false);
    });
  });

  const finishResize = (event: PointerEvent) => {
    if (resizePointerId !== event.pointerId) return;
    resizePointerId = null;
    if (resizer?.hasPointerCapture(event.pointerId)) {
      resizer.releasePointerCapture(event.pointerId);
    }
    if (dragFrame) {
      cancelAnimationFrame(dragFrame);
      dragFrame = 0;
      setManualWidth(pendingDragWidth, false);
    }
    delete root.dataset.resizing;
    document.documentElement.removeAttribute('data-article-toc-resizing');
    saveManualWidth();
  };
  resizer?.addEventListener('pointerup', finishResize);
  resizer?.addEventListener('pointercancel', finishResize);
  resizer?.addEventListener('lostpointercapture', finishResize);
  resizer?.addEventListener('dblclick', resetAutomaticWidth);
  resizer?.addEventListener('keydown', (event) => {
    if (event.key === 'Home') {
      event.preventDefault();
      resetAutomaticWidth();
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.shiftKey ? 24 : 8;
    setManualWidth(currentWidth + (event.key === 'ArrowRight' ? step : -step), true);
  });

  addEventListener('scroll', () => {
    closeOverlayOnContentScroll();
    queueActiveHeadingUpdate();
  }, { passive: true });
  addEventListener('resize', () => {
    refreshTokens();
    const nextLayoutWidth = layoutViewportWidth();
    if (nextLayoutWidth !== previousLayoutWidth) {
      previousLayoutWidth = nextLayoutWidth;
      applyWidth(preferredWidth());
    }
    queueActiveHeadingUpdate();
  }, { passive: true });
  addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && open) setOpen(false, true);
  });
  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(() => {
      if (root.dataset.resizing === 'true' || measurementFrame) return;
      measurementFrame = requestAnimationFrame(() => {
        measurementFrame = 0;
        if (root.dataset.resizing === 'true') return;
        syncPanelHeight();
        updateLayoutMode();
      });
    });
    // Font and stylesheet loading can resize the contents after initialization.
    // Watching only the clipped panel leaves an early, undersized measurement stuck.
    observer.observe(panel ?? root);
    scope.cleanup(() => observer.disconnect());
    if (panelHeader) observer.observe(panelHeader);
    const list = root.querySelector<HTMLElement>('[data-article-toc-list]');
    if (list) observer.observe(list);
  }
  refreshTokens();
  refreshLinkCache();
  refreshHeadingCache();
  manualWidth = readStoredWidth();
  syncResetControl();
  syncLabels();
  refreshAutomaticWidth();
  if (manualWidth !== null) applyWidth(manualWidth);
  updateActiveHeading();
  if (document.fonts && document.fonts.status !== 'loaded') {
    void document.fonts.ready.then(() => {
      if (!root.isConnected) return;
      refreshTokens();
      if (manualWidth === null) {
        refreshAutomaticWidth();
      } else {
        syncPanelHeight();
        updateLayoutMode();
      }
      queueActiveHeadingUpdate();
      initializing = false;
    });
  } else {
    initializing = false;
  }
  const refreshMeasurements = () => {
    refreshTokens();
    refreshLinkCache();
    refreshHeadingCache();
    if (root.hidden) {
      updateLayoutMode();
      return;
    }
    if (manualWidth === null) refreshAutomaticWidth();
    else applyWidth(manualWidth);
    queueActiveHeadingUpdate();
  };
  if (isDynamic) {
    addEventListener('site:toc-sync', (event) => {
      const detail = (event as CustomEvent<{ visible?: boolean; items?: Array<{ slug: string; text: string; depth?: number }> }>).detail;
      const items = detail?.items ?? [];
      if (!detail?.visible || items.length < 2) {
        root.hidden = true;
        activeLink = null;
        cachedHeadings = [];
        updateLayoutMode();
        return;
      }
      if (tocList) {
        const slider = tocList.querySelector<HTMLElement>(':scope > .selection-slider');
        tocList.replaceChildren();
        items.forEach((item) => {
          const link = document.createElement('a');
          link.className = 'mobile-nav-link';
          link.href = `#${item.slug}`;
          link.dataset.articleTocLink = '';
          link.dataset.slug = item.slug;
          link.dataset.depth = String(item.depth ?? 2);
          const span = document.createElement('span');
          span.dataset.articleTocTitle = '';
          span.textContent = item.text;
          link.append(span);
          tocList.append(link);
        });
        if (slider) tocList.append(slider);
      }
      initializing = true;
      layoutMode = undefined;
      root.hidden = false;
      refreshMeasurements();
      updateActiveHeading();
      window.dispatchEvent(new Event('site:slider-refresh'));
      requestAnimationFrame(() => {
        if (!root.isConnected || root.hidden) return;
        syncPanelHeight();
        updateActiveHeading();
        initializing = false;
      });
    });
  }
  if (document.readyState !== 'complete') {
    addEventListener('load', refreshMeasurements, { once: true });
  }
  addEventListener('pageshow', (event) => {
    if ((event as PageTransitionEvent).persisted) refreshMeasurements();
  });
}
});
