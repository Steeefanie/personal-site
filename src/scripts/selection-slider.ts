import {
  computeOverhangRects,
  FOLLOW_SPRING,
  interpolateSliderTrack,
  nearestSlotIndex,
  SETTLE_SPRING,
  stepSpring,
  type SliderRect,
} from '../lib/selection-slider-geometry';
import { installTouchSlider } from './selection-touch';

interface SliderEntry {
  group: HTMLElement;
  slider: HTMLElement;
  vertical: boolean;
  overhang: boolean;
  mode: 'settled' | 'hover' | 'drag';
  hoverClientCoord?: number;
  hoverLock?: { x: number; y: number };
  dragClientCoord?: number;
  dragCaughtUp: boolean;
  pendingOption?: HTMLElement;
  pendingTimer?: ReturnType<typeof setTimeout>;
  springPos?: number;
  springVel: number;
  springKind: 'follow' | 'settle';
  initialized: boolean;
  snapping: boolean;
  active: boolean;
  slotsDirty: boolean;
  tracksDirty: boolean;
  cachedOptions: HTMLElement[];
  cachedSlots: SliderRect[];
  width?: string;
  height?: string;
  transform?: string;
}

const GROUP_SELECTOR = '.primary-nav, .listing-filters .filter-options, .search-scopes, .recipe-view-switch, .menu-choice-group, .toc-choice-group, .radio-slider-group';
const OPTION_SELECTOR = ':scope > .nav-link, :scope > .filter-chip, :scope > [data-view-option], :scope > .language-option, :scope > .mobile-nav-link, :scope > .filter-menu-option, :scope > [data-article-toc-link], :scope > label';
const RIM_INSET = 4;
const HOVER_UNLOCK_DISTANCE = 6;
const CATCHUP_SPRING = { stiffness: 900, damping: 55 };

let entries: SliderEntry[] = [];
const entryByGroup = new Map<HTMLElement, SliderEntry>();
let frame = 0;
let lastTimestamp = 0;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const groupOptions = (group: HTMLElement) =>
  [...group.querySelectorAll<HTMLElement>(OPTION_SELECTOR)];

const selectedOption = (group: HTMLElement) =>
  group.querySelector<HTMLElement>('[aria-current="page"], [aria-current="location"], [aria-pressed="true"]')
  ?? group.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.closest('label');

const centerOf = (rect: SliderRect, vertical: boolean) =>
  vertical ? rect.y + rect.height / 2 : rect.x + rect.width / 2;

const minGapClearanceFor = (group: HTMLElement) => {
  const narrow = window.innerWidth <= 760;
  if (group.matches('.primary-nav, .filter-options:not(.search-scopes)')) {
    return narrow ? 6 : 10;
  }
  if (group.matches('.mode-grid')) return 5;
  return narrow ? 8 : 10;
};

const isVerticallyScrollable = (group: HTMLElement) => {
  const scroller = group.scrollHeight > group.clientHeight + 1
    ? group
    : group.closest<HTMLElement>('.article-toc-nav, .header-panel, .filter-menu-panel');
  return !!scroller && scroller.scrollHeight > scroller.clientHeight + 1;
};

/**
 * Keep horizontal overhang grid tracks equal-width even when the capsule
 * overflows max-width into horizontal scrolling (where `minmax(max-content, 1fr)`
 * falls back to each column's individual intrinsic width).
 */
const syncEqualTrackWidth = (entry: SliderEntry, options: HTMLElement[]) => {
  if (!entry.overhang || options.length < 2) return;
  entry.group.style.removeProperty('--slider-track');
  let minW = Infinity;
  let maxW = 0;
  for (const option of options) {
    const w = option.getBoundingClientRect().width;
    if (w < minW) minW = w;
    if (w > maxW) maxW = w;
  }
  if (maxW - minW > 0.5) {
    entry.group.style.setProperty('--slider-track', `${maxW}px`);
  }
};

const measureTextBounds = (option: HTMLElement, range: Range, fallback: DOMRect) => {
  const walker = document.createTreeWalker(option, NodeFilter.SHOW_TEXT);
  let left = Infinity;
  let right = -Infinity;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (!node.textContent || !node.textContent.trim()) continue;
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (!rect.width) continue;
      if (rect.left < left) left = rect.left;
      if (rect.right > right) right = rect.right;
    }
  }
  if (Number.isFinite(left)) return { left, right };
  return { left: fallback.left, right: fallback.right };
};

const measureScale = (group: HTMLElement, bounds: DOMRect) => ({
  x: group.offsetWidth > 0 && Math.abs(bounds.width - group.offsetWidth) > 0.6 ? bounds.width / group.offsetWidth : 1,
  y: group.offsetHeight > 0 && Math.abs(bounds.height - group.offsetHeight) > 0.6 ? bounds.height / group.offsetHeight : 1,
});

const measureSlots = (
  entry: SliderEntry,
  options: HTMLElement[],
  bounds: DOMRect,
  scale: { x: number; y: number },
): SliderRect[] => {
  const optionRects = options.map((option) => option.getBoundingClientRect());
  const localX = (vx: number) => (vx - bounds.left) / scale.x - entry.group.clientLeft + entry.group.scrollLeft;
  const localY = (vy: number) => (vy - bounds.top) / scale.y - entry.group.clientTop + entry.group.scrollTop;
  if (!entry.overhang || !options.length) {
    return optionRects.map((rect) => ({
      x: localX(rect.left),
      y: localY(rect.top),
      width: rect.width / scale.x,
      height: rect.height / scale.y,
    }));
  }

  const style = getComputedStyle(entry.group);
  const padR = parseFloat(style.paddingRight) || RIM_INSET;
  const overhangR = Math.max(0, padR - RIM_INSET);
  const lastRect = optionRects[optionRects.length - 1];
  const rimLeft = RIM_INSET;
  const rimRight = Math.max(bounds.width / scale.x - RIM_INSET, localX(lastRect.right) + overhangR);

  const range = document.createRange();
  const items = options.map((option, index) => {
    const rect = optionRects[index];
    const text = measureTextBounds(option, range, rect);
    return {
      textLeft: localX(text.left),
      textRight: localX(text.right),
      top: localY(rect.top),
      height: rect.height / scale.y,
    };
  });

  return computeOverhangRects({
    rimLeft,
    rimRight,
    minGapClearance: minGapClearanceFor(entry.group),
    items,
  });
};

const setPendingOption = (entry: SliderEntry, option: HTMLElement | undefined) => {
  clearTimeout(entry.pendingTimer);
  entry.pendingOption = option;
  if (option) {
    entry.pendingTimer = setTimeout(() => {
      if (entry.pendingOption === option) {
        entry.pendingOption = undefined;
        wakeEntry(entry);
      }
    }, 650);
  }
};

const clearPendingOption = (entry: SliderEntry) => {
  clearTimeout(entry.pendingTimer);
  entry.pendingOption = undefined;
};

const wakeEntry = (entry: SliderEntry) => {
  entry.active = true;
  wake();
};

const invalidateEntry = (entry: SliderEntry, snap: boolean) => {
  entry.tracksDirty = true;
  entry.slotsDirty = true;
  entry.active = true;
  if (snap && entry.mode === 'settled') entry.snapping = true;
};

const resetHiddenEntry = (entry: SliderEntry) => {
  entry.initialized = false;
  entry.tracksDirty = true;
  entry.slotsDirty = true;
  entry.cachedOptions = [];
  entry.cachedSlots = [];
  entry.mode = 'settled';
  entry.hoverClientCoord = undefined;
  entry.dragClientCoord = undefined;
  entry.dragCaughtUp = false;
};

const ensureSlots = (entry: SliderEntry): { options: HTMLElement[]; slots: SliderRect[]; bounds?: DOMRect } | null => {
  if (!entry.slotsDirty && entry.initialized && entry.cachedSlots.length) {
    return { options: entry.cachedOptions, slots: entry.cachedSlots };
  }
  if (!entry.group.getClientRects().length) {
    resetHiddenEntry(entry);
    return null;
  }
  const options = groupOptions(entry.group).filter((option) => option.offsetWidth > 0);
  if (!options.length) return null;

  if (entry.tracksDirty) {
    syncEqualTrackWidth(entry, options);
    entry.tracksDirty = false;
  }

  const bounds = entry.group.getBoundingClientRect();
  const scale = measureScale(entry.group, bounds);
  const slots = measureSlots(entry, options, bounds, scale);
  if (!slots.length) return null;

  entry.cachedOptions = options;
  entry.cachedSlots = slots;
  entry.slotsDirty = false;
  return { options, slots, bounds };
};

/**
 * Batch DOM reads and writes across all dirty entries so equalizing
 * `--slider-track` and measuring slots cause at most two layouts total
 * instead of two forced reflows per slider group.
 */
const prepareDirtyEntries = (dirtyEntries: SliderEntry[]): Map<SliderEntry, DOMRect> => {
  const measuredBounds = new Map<SliderEntry, DOMRect>();
  if (!dirtyEntries.length) return measuredBounds;

  // Read 0: filter visible groups and their laid-out options.
  const visible: Array<{ entry: SliderEntry; options: HTMLElement[] }> = [];
  for (const entry of dirtyEntries) {
    if (!entry.group.getClientRects().length) {
      resetHiddenEntry(entry);
      continue;
    }
    const options = groupOptions(entry.group).filter((option) => option.offsetWidth > 0);
    if (!options.length) {
      entry.slotsDirty = true;
      continue;
    }
    visible.push({ entry, options });
  }
  if (!visible.length) return measuredBounds;

  const trackSync: Array<{ entry: SliderEntry; options: HTMLElement[] }> = [];
  for (const item of visible) {
    if (item.entry.tracksDirty) {
      item.entry.tracksDirty = false;
      if (item.entry.overhang && item.options.length >= 2) {
        trackSync.push(item);
      }
    }
  }

  if (trackSync.length) {
    // Write 1: clear stale track overrides before reading natural option widths.
    for (const { entry } of trackSync) {
      entry.group.style.removeProperty('--slider-track');
    }

    // Read 1: measure natural widths across all overhang groups in one layout.
    const nextTracks: Array<{ entry: SliderEntry; maxW: number }> = [];
    for (const { entry, options } of trackSync) {
      let minW = Infinity;
      let maxW = 0;
      for (const option of options) {
        const w = option.getBoundingClientRect().width;
        if (w < minW) minW = w;
        if (w > maxW) maxW = w;
      }
      if (maxW - minW > 0.5) {
        nextTracks.push({ entry, maxW });
      }
    }

    // Write 2: apply equalized tracks together.
    for (const { entry, maxW } of nextTracks) {
      entry.group.style.setProperty('--slider-track', `${maxW}px`);
    }
  }

  // Read 2: measure all dirty groups and slots in one contiguous read batch.
  for (const { entry, options } of visible) {
    const bounds = entry.group.getBoundingClientRect();
    const scale = measureScale(entry.group, bounds);
    const slots = measureSlots(entry, options, bounds, scale);
    if (!slots.length) {
      entry.slotsDirty = true;
      continue;
    }
    entry.cachedOptions = options;
    entry.cachedSlots = slots;
    entry.slotsDirty = false;
    measuredBounds.set(entry, bounds);
  }

  return measuredBounds;
};

const findActiveIndex = (options: HTMLElement[], pending?: HTMLElement) => {
  if (pending?.isConnected) {
    const pendingIdx = options.indexOf(pending);
    if (pendingIdx >= 0) return pendingIdx;
  }
  for (let i = 0; i < options.length; i++) {
    const option = options[i];
    const current = option.getAttribute('aria-current');
    if (current === 'page' || current === 'location' || option.getAttribute('aria-pressed') === 'true') {
      return i;
    }
    if (option.tagName === 'LABEL' && option.querySelector<HTMLInputElement>('input[type="radio"]')?.checked) {
      return i;
    }
  }
  return -1;
};

const applyRect = (entry: SliderEntry, rect: SliderRect) => {
  const width = `${rect.width}px`;
  const height = `${rect.height}px`;
  const transform = `translate3d(${rect.x}px, ${rect.y}px, 0)`;
  if (entry.width !== width) { entry.slider.style.width = width; entry.width = width; }
  if (entry.height !== height) { entry.slider.style.height = height; entry.height = height; }
  if (entry.transform !== transform) { entry.slider.style.transform = transform; entry.transform = transform; }
  if (!entry.group.classList.contains('has-selection-slider')) entry.group.classList.add('has-selection-slider');
};

const tick = (timestamp: number) => {
  frame = 0;
  const dt = lastTimestamp ? Math.max(0.001, Math.min(0.04, (timestamp - lastTimestamp) / 1000)) : 1 / 60;
  lastTimestamp = timestamp;

  const activeEntries: SliderEntry[] = [];
  const dirtyEntries: SliderEntry[] = [];
  for (const entry of entries) {
    if (!entry.active) continue;
    activeEntries.push(entry);
    if (entry.slotsDirty || !entry.initialized || !entry.cachedSlots.length) {
      dirtyEntries.push(entry);
    }
  }
  const measuredBounds = prepareDirtyEntries(dirtyEntries);

  const updates: Array<{ entry: SliderEntry; rect: SliderRect }> = [];
  let keepRunning = false;
  const noMotion = reducedMotion.matches;

  for (const entry of activeEntries) {
    if (entry.slotsDirty || !entry.cachedSlots.length) {
      entry.active = false;
      continue;
    }
    const options = entry.cachedOptions;
    const slots = entry.cachedSlots;

    const firstCenter = centerOf(slots[0], entry.vertical);
    const lastCenter = centerOf(slots[slots.length - 1], entry.vertical);
    const minCenter = Math.min(firstCenter, lastCenter);
    const maxCenter = Math.max(firstCenter, lastCenter);
    const clampCenter = (value: number) => Math.max(minCenter, Math.min(maxCenter, value));

    const pointerCoord = entry.mode === 'drag'
      ? entry.dragClientCoord
      : (entry.mode === 'hover' ? entry.hoverClientCoord : undefined);
    let activeIndex = -1;
    let anchorCenter = firstCenter;
    let targetCenter = firstCenter;
    if (pointerCoord !== undefined) {
      const bounds = measuredBounds.get(entry) ?? entry.group.getBoundingClientRect();
      const scale = measureScale(entry.group, bounds);
      const localCoord = entry.vertical
        ? (pointerCoord - bounds.top) / scale.y - entry.group.clientTop + entry.group.scrollTop
        : (pointerCoord - bounds.left) / scale.x - entry.group.clientLeft + entry.group.scrollLeft;
      targetCenter = clampCenter(localCoord);
      if (entry.springPos === undefined) {
        activeIndex = findActiveIndex(options, entry.pendingOption);
        if (activeIndex >= 0) anchorCenter = centerOf(slots[activeIndex], entry.vertical);
      }
    } else {
      activeIndex = findActiveIndex(options, entry.pendingOption);
      if (activeIndex < 0 && entry.mode === 'settled') {
        entry.active = false;
        continue;
      }
      anchorCenter = activeIndex >= 0 ? centerOf(slots[activeIndex], entry.vertical) : firstCenter;
      targetCenter = anchorCenter;
    }

    let needsMoreFrames = false;
    if (!entry.initialized || entry.snapping || noMotion) {
      entry.springPos = targetCenter;
      entry.springVel = 0;
      entry.initialized = true;
      entry.snapping = false;
    } else if (entry.mode === 'drag') {
      const current = entry.springPos ?? targetCenter;
      if (entry.dragCaughtUp || Math.abs(current - targetCenter) <= 4) {
        entry.dragCaughtUp = true;
        entry.springPos = targetCenter;
      } else {
        const next = stepSpring(
          { position: current, velocity: entry.springVel },
          targetCenter,
          dt,
          { ...CATCHUP_SPRING, min: minCenter, max: maxCenter },
        );
        entry.springPos = next.position;
        entry.springVel = next.velocity;
        if (Math.abs(next.position - targetCenter) <= 4) {
          entry.dragCaughtUp = true;
          entry.springPos = targetCenter;
        } else {
          needsMoreFrames = true;
        }
      }
    } else {
      const current = entry.springPos ?? anchorCenter;
      const baseParams = entry.springKind === 'follow' ? FOLLOW_SPRING : SETTLE_SPRING;
      const next = stepSpring(
        { position: current, velocity: entry.springVel },
        targetCenter,
        dt,
        { ...baseParams, min: minCenter, max: maxCenter },
      );
      entry.springPos = next.position;
      entry.springVel = next.velocity;
      if (!next.settled) needsMoreFrames = true;
    }

    entry.active = needsMoreFrames;
    if (needsMoreFrames) keepRunning = true;

    const pos = entry.springPos ?? targetCenter;
    const rect = entry.mode === 'settled' && activeIndex >= 0 && Math.abs(pos - anchorCenter) < 0.08 && Math.abs(entry.springVel) < 0.8
      ? slots[activeIndex]
      : interpolateSliderTrack(slots, pos, entry.vertical);
    if (rect) updates.push({ entry, rect });
  }

  for (const { entry, rect } of updates) applyRect(entry, rect);

  if (keepRunning) {
    frame = requestAnimationFrame(tick);
  } else {
    lastTimestamp = 0;
  }
};

const wake = () => {
  if (!frame) {
    lastTimestamp = 0;
    frame = requestAnimationFrame(tick);
  }
};

const snapAllSettled = () => {
  for (const entry of entries) invalidateEntry(entry, true);
  wake();
};

const resize = new ResizeObserver((observed) => {
  let any = false;
  for (const item of observed) {
    const entry = entryByGroup.get(item.target as HTMLElement);
    if (!entry) continue;
    invalidateEntry(entry, true);
    any = true;
  }
  if (any) wake();
});

const reconcile = (snap = false) => {
  entries = entries.filter((entry) => {
    if (entry.group.isConnected) return true;
    clearPendingOption(entry);
    resize.unobserve(entry.group);
    entryByGroup.delete(entry.group);
    return false;
  });

  document.querySelectorAll<HTMLElement>(GROUP_SELECTOR).forEach((group) => {
    if (entryByGroup.has(group)) return;
    const slider = group.querySelector<HTMLElement>(':scope > .selection-slider') ?? document.createElement(group.matches('ol') ? 'li' : 'span');
    slider.className = 'selection-slider';
    slider.setAttribute('aria-hidden', 'true');
    slider.setAttribute('data-liquid-glass-ignore', '');
    if (!slider.parentElement) group.append(slider);

    const vertical = group.matches('.menu-choice-group, .toc-choice-group');
    const overhang = !vertical && !group.matches('.recipe-view-switch');
    const entry: SliderEntry = {
      group,
      slider,
      vertical,
      overhang,
      mode: 'settled',
      dragCaughtUp: false,
      springVel: 0,
      springKind: 'settle',
      initialized: false,
      snapping: true,
      active: true,
      slotsDirty: true,
      tracksDirty: true,
      cachedOptions: [],
      cachedSlots: [],
    };
    entries.push(entry);
    entryByGroup.set(group, entry);
    resize.observe(group);

    installTouchSlider(group, {
      options: () => (entry.cachedOptions.length && !entry.slotsDirty ? entry.cachedOptions : groupOptions(group)),
      selected: () => selectedOption(group),
      track: (clientCoord, velocity) => {
        clearPendingOption(entry);
        if (entry.mode !== 'drag') entry.dragCaughtUp = false;
        entry.mode = 'drag';
        entry.dragClientCoord = clientCoord;
        entry.hoverClientCoord = undefined;
        entry.hoverLock = undefined;
        if (entry.dragCaughtUp) entry.springVel = velocity;
        wakeEntry(entry);
      },
      release: (_clientCoord, velocity, committed) => {
        entry.mode = 'settled';
        entry.dragClientCoord = undefined;
        entry.dragCaughtUp = false;
        entry.hoverClientCoord = undefined;
        entry.springKind = 'settle';
        entry.springVel = velocity * 0.35;
        if (committed?.matches('a[href]')) setPendingOption(entry, committed);
        wakeEntry(entry);
      },
      reset: () => {
        entry.mode = 'settled';
        entry.dragClientCoord = undefined;
        entry.dragCaughtUp = false;
        entry.hoverClientCoord = undefined;
        entry.springKind = 'settle';
        wakeEntry(entry);
      },
      vertical,
      requireSelected: () => vertical && isVerticallyScrollable(group),
    });

    // Keep hover slider synced under the cursor when wheel/trackpad scrolling.
    const onScroll = () => { if (entry.mode === 'hover') wakeEntry(entry); };
    group.addEventListener('scroll', onScroll, { passive: true });
    if (vertical) {
      group.closest('.article-toc-nav, .header-panel, .filter-menu-panel')?.addEventListener('scroll', onScroll, { passive: true });
    }

    // Opening menus scale briefly; re-measure and snap once their entry transform settles.
    group.closest('.glass-menu')?.addEventListener('animationend', () => {
      invalidateEntry(entry, true);
      wake();
    });

    group.addEventListener('pointermove', (event) => {
      if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;
      if (entry.hoverLock) {
        const moved = Math.hypot(event.clientX - entry.hoverLock.x, event.clientY - entry.hoverLock.y);
        if (moved < HOVER_UNLOCK_DISTANCE) return;
        entry.hoverLock = undefined;
      }
      entry.mode = 'hover';
      entry.hoverClientCoord = entry.vertical ? event.clientY : event.clientX;
      entry.springKind = 'follow';
      wakeEntry(entry);
    });

    group.addEventListener('pointerleave', () => {
      if (entry.mode === 'drag') return;
      entry.mode = 'settled';
      entry.hoverClientCoord = undefined;
      entry.hoverLock = undefined;
      entry.springKind = 'settle';
      wakeEntry(entry);
    });

    group.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'touch') return;
      entry.hoverClientCoord = undefined;
      entry.hoverLock = undefined;
    });

    group.addEventListener('click', (event) => {
      if (entry.mode === 'drag') return;
      const measured = ensureSlots(entry);
      if (!measured) return;
      const { options, slots } = measured;

      // Clicking inside the outer overhang rim or gap still selects the nearest option.
      if (event.target === group) {
        if (event.clientX !== 0 || event.clientY !== 0) {
          entry.hoverLock = { x: event.clientX, y: event.clientY };
        }
        const bounds = measured.bounds ?? group.getBoundingClientRect();
        const scale = measureScale(group, bounds);
        const clickAxis = entry.vertical
          ? (event.clientY - bounds.top) / scale.y - group.clientTop + group.scrollTop
          : (event.clientX - bounds.left) / scale.x - group.clientLeft + group.scrollLeft;
        const idx = nearestSlotIndex(slots, clickAxis, entry.vertical);
        if (idx >= 0) {
          options[idx].click();
          return;
        }
      }

      const clickedOption = event.target instanceof Element
        ? options.find((option) => option === event.target || option.contains(event.target as Node))
        : undefined;
      if (clickedOption?.matches('a[href]')) setPendingOption(entry, clickedOption);
      else clearPendingOption(entry);

      if (event.clientX !== 0 || event.clientY !== 0) {
        entry.hoverLock = { x: event.clientX, y: event.clientY };
      }
      entry.mode = 'settled';
      entry.hoverClientCoord = undefined;
      entry.springKind = 'settle';
      wakeEntry(entry);
    });

    group.addEventListener('pointercancel', () => {
      entry.mode = 'settled';
      entry.hoverClientCoord = undefined;
      entry.dragClientCoord = undefined;
      entry.dragCaughtUp = false;
      entry.springKind = 'settle';
      wakeEntry(entry);
    });

    group.addEventListener('change', () => {
      clearPendingOption(entry);
      entry.mode = 'settled';
      entry.hoverClientCoord = undefined;
      entry.dragClientCoord = undefined;
      entry.dragCaughtUp = false;
      entry.springKind = 'settle';
      wakeEntry(entry);
    });
  });

  for (const entry of entries) {
    clearPendingOption(entry);
    invalidateEntry(entry, snap);
    if (entry.mode !== 'drag') {
      entry.mode = 'settled';
      entry.hoverClientCoord = undefined;
      entry.dragClientCoord = undefined;
      entry.dragCaughtUp = false;
      entry.springKind = 'settle';
    }
  }
  if (frame) {
    cancelAnimationFrame(frame);
    frame = 0;
  }
  tick(performance.now());
};

new MutationObserver((records) => {
  const hiddenTargets = new Set<Node>();
  const selectionHits = new Set<SliderEntry>();
  for (const record of records) {
    const target = record.target;
    if (!(target instanceof Node)) continue;
    if (record.attributeName === 'hidden') {
      hiddenTargets.add(target);
    } else if (target instanceof Element) {
      const group = target.closest<HTMLElement>(GROUP_SELECTOR);
      const entry = group ? entryByGroup.get(group) : undefined;
      if (entry) selectionHits.add(entry);
    }
  }

  let hasNewlyVisible = false;
  let anyActive = false;

  if (hiddenTargets.size) {
    for (const entry of entries) {
      let affected = false;
      for (const target of hiddenTargets) {
        if (target.contains(entry.group) || entry.group.contains(target)) {
          affected = true;
          break;
        }
      }
      if (!affected) continue;
      invalidateEntry(entry, true);
      anyActive = true;
      if (!entry.initialized && entry.group.getClientRects().length) {
        hasNewlyVisible = true;
      }
    }
  }

  for (const entry of selectionHits) {
    if (entry.pendingOption && selectedOption(entry.group) === entry.pendingOption) {
      clearPendingOption(entry);
    }
    entry.active = true;
    anyActive = true;
  }

  if (hasNewlyVisible) {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    tick(performance.now());
  } else if (anyActive) {
    wake();
  }
}).observe(document.documentElement, {
  subtree: true, attributes: true, attributeFilter: ['aria-current', 'aria-pressed', 'hidden'],
});
document.addEventListener('astro:page-load', () => reconcile());
addEventListener('pageshow', (event) => {
  if (event.persisted) reconcile(true);
});
addEventListener('site:slider-refresh', () => reconcile(true));
addEventListener('site:theme-change', snapAllSettled);
addEventListener('resize', snapAllSettled, { passive: true });
if (document.fonts && document.fonts.status !== 'loaded') {
  void document.fonts.ready.then(snapAllSettled);
}
reconcile();
