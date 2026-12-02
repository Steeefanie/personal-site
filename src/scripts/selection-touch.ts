interface TouchSliderOptions {
  options: () => HTMLElement[];
  selected: () => HTMLElement | null | undefined;
  preview?: (option: HTMLElement) => void;
  track?: (clientCoord: number, velocity: number) => void;
  release?: (clientCoord: number, velocity: number, committed: HTMLElement | undefined) => void;
  reset: () => void;
  vertical: boolean;
  requireSelected?: () => boolean;
}

const DRAG_THRESHOLD = 6;
const MAX_VELOCITY = 2400;
const AUTO_SCROLL_PX_PER_SEC = 720;

export const installTouchSlider = (group: HTMLElement, config: TouchSliderOptions) => {
  let gesture: {
    id: number;
    x: number;
    y: number;
    dragging: boolean;
    grabOffset: number;
    lastAxis: number;
    lastTime: number;
    velocity: number;
    scroller?: HTMLElement | null;
  } | undefined;
  let suppressClick = false;
  let committing = false;
  let clickTimer: ReturnType<typeof setTimeout> | undefined;

  const nearestByAxis = (coord: number) => {
    const options = config.options();
    let nearest: HTMLElement | undefined;
    let nearestDistance = Infinity;
    for (const option of options) {
      const r = option.getBoundingClientRect();
      const center = config.vertical ? (r.top + r.bottom) / 2 : (r.left + r.right) / 2;
      const distance = Math.abs(coord - center);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = option;
      }
    }
    return nearest;
  };

  const at = (x: number, y: number) => {
    const bounds = group.getBoundingClientRect();
    if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return;
    const options = config.options();
    const coord = config.vertical ? y : x;
    let nearest: HTMLElement | undefined;
    let nearestDistance = Infinity;
    for (const option of options) {
      const r = option.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return option;
      const center = config.vertical ? (r.top + r.bottom) / 2 : (r.left + r.right) / 2;
      const distance = Math.abs(coord - center);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = option;
      }
    }
    return nearest;
  };

  const endGesture = () => {
    const id = gesture?.id;
    gesture = undefined;
    group.classList.remove('is-slider-dragging');
    if (id !== undefined) {
      try {
        if (group.hasPointerCapture(id)) group.releasePointerCapture(id);
      } catch {
        // Ignore release errors when the browser already ended capture.
      }
    }
  };

  const reset = () => {
    endGesture();
    config.reset();
  };

  const suppressNativeClick = () => {
    suppressClick = true;
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => { suppressClick = false; }, 500);
  };

  const clearClickSuppression = () => {
    if (!suppressClick) return;
    suppressClick = false;
    clearTimeout(clickTimer);
  };

  const thumbCenter = (option: HTMLElement) => {
    const slider = group.querySelector?.<HTMLElement>(':scope > .selection-slider');
    const sr = slider?.getBoundingClientRect();
    const rect = sr && sr.width > 0 && sr.height > 0 ? sr : option.getBoundingClientRect();
    return config.vertical ? (rect.top + rect.bottom) / 2 : (rect.left + rect.right) / 2;
  };

  group.addEventListener('pointerdown', (event) => {
    clearClickSuppression();
    if (event.pointerType !== 'touch' || !event.isPrimary) return;
    const option = at(event.clientX, event.clientY);
    const requireSelected = config.requireSelected ? config.requireSelected() : config.vertical;
    if (!option || (requireSelected && option !== config.selected())) return;
    const axis = config.vertical ? event.clientY : event.clientX;
    const grabOffset = option === config.selected() ? axis - thumbCenter(option) : 0;
    const now = event.timeStamp || Date.now();
    gesture = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      dragging: false,
      grabOffset,
      lastAxis: axis,
      lastTime: now,
      velocity: 0,
    };
  });

  // Pointer Events' pointermove.preventDefault() does not suppress native touch
  // panning/swiping in iOS Safari; guard touchmove on the drag axis explicitly.
  group.addEventListener('touchmove', (event) => {
    if (!gesture || event.touches.length !== 1) return;
    if (gesture.dragging) {
      event.preventDefault();
      return;
    }
    const touch = event.touches[0];
    const dx = Math.abs(touch.clientX - gesture.x);
    const dy = Math.abs(touch.clientY - gesture.y);
    const along = config.vertical ? dy : dx;
    const across = config.vertical ? dx : dy;
    if (along >= DRAG_THRESHOLD && along >= across) event.preventDefault();
  }, { passive: false });

  group.addEventListener('pointermove', (event) => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const dx = Math.abs(event.clientX - gesture.x);
    const dy = Math.abs(event.clientY - gesture.y);
    const along = config.vertical ? dy : dx;
    const across = config.vertical ? dx : dy;
    const axis = config.vertical ? event.clientY : event.clientX;
    const now = event.timeStamp || Date.now();

    const startedDrag = !gesture.dragging;
    if (startedDrag) {
      if (Math.max(along, across) < DRAG_THRESHOLD) return;
      if (across > along) { reset(); return; }
      gesture.dragging = true;
      gesture.lastAxis = axis;
      gesture.lastTime = now;
      gesture.velocity = 0;
      gesture.scroller = config.vertical
        ? (group.scrollHeight > group.clientHeight
          ? group
          : group.closest?.<HTMLElement>('.article-toc-nav, .header-panel, .filter-menu-panel') ?? null)
        : (group.scrollWidth > group.clientWidth ? group : null);
      try {
        group.setPointerCapture(event.pointerId);
      } catch {
        // Proceed without explicit capture if the host rejects mid-gesture capture.
      }
    }
    event.preventDefault();

    const dt = (now - gesture.lastTime) / 1000;
    const scrollStep = Math.round(
      AUTO_SCROLL_PX_PER_SEC * Math.max(0.004, Math.min(0.05, dt > 0.001 ? dt : 1 / 60)),
    );
    const scroller = gesture.scroller;
    if (scroller) {
      if (!config.vertical && scroller.scrollWidth > scroller.clientWidth) {
        const r = scroller.getBoundingClientRect();
        if (event.clientX < r.left + 24) scroller.scrollLeft -= scrollStep;
        else if (event.clientX > r.right - 24) scroller.scrollLeft += scrollStep;
      } else if (config.vertical && scroller.scrollHeight > scroller.clientHeight) {
        const r = scroller.getBoundingClientRect();
        if (event.clientY < r.top + 28) scroller.scrollTop -= scrollStep;
        else if (event.clientY > r.bottom - 28) scroller.scrollTop += scrollStep;
      }
    }
    if (startedDrag) group.classList.add('is-slider-dragging');

    if (dt > 0.001 && dt < 0.15) {
      const instant = (axis - gesture.lastAxis) / dt;
      gesture.velocity = Math.max(-MAX_VELOCITY, Math.min(MAX_VELOCITY, gesture.velocity * 0.45 + instant * 0.55));
    }
    gesture.lastAxis = axis;
    gesture.lastTime = now;

    const trackCoord = axis - gesture.grabOffset;
    config.track?.(trackCoord, gesture.velocity);
    if (config.preview) {
      const option = nearestByAxis(trackCoord);
      if (option) config.preview(option);
    }
  }, { passive: false });

  group.addEventListener('pointerup', (event) => {
    if (!gesture || event.pointerId !== gesture.id) return;
    if (!gesture.dragging) { reset(); return; }
    event.preventDefault();
    const axis = config.vertical ? event.clientY : event.clientX;
    const releaseCoord = axis - gesture.grabOffset;
    const releaseVel = gesture.velocity;
    const option = nearestByAxis(releaseCoord);
    suppressNativeClick();
    if (config.release) {
      endGesture();
      config.release(releaseCoord, releaseVel, option);
    } else {
      reset();
    }
    if (option) {
      committing = true;
      try { option.click(); } finally { committing = false; }
    }
  });

  group.addEventListener('pointercancel', reset);

  // Touch inputs implicitly capture the pressed child element; transferring
  // capture to `group` dispatches a bubbling `lostpointercapture` from that
  // child. Only reset when `group` itself loses capture.
  group.addEventListener('lostpointercapture', (event) => {
    if (event.target !== group || !gesture || event.pointerId !== gesture.id) return;
    reset();
  });

  group.addEventListener('click', (event) => {
    if (!suppressClick || committing) return;
    clearClickSuppression();
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
};
