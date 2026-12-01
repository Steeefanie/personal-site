export type ScrollLockOwner = 'search' | 'guestbook';

const owners = new Set<ScrollLockOwner>();
let lockedScrollY = 0;
let touchStartX = 0;
let touchStartY = 0;
let listenersAttached = false;

const syncOverlayViewport = (): void => {
  const root = document.documentElement;
  const vv = window.visualViewport;
  const zoomed = !!vv && vv.scale > 1.01;
  const height = vv && !zoomed ? Math.floor(vv.height) : window.innerHeight;
  const top = vv && !zoomed ? Math.max(0, Math.round(vv.offsetTop)) : 0;
  root.style.setProperty('--overlay-viewport-height', `${height}px`);
  root.style.setProperty('--overlay-viewport-top', `${top}px`);
  if (vv && !zoomed && vv.height < window.innerHeight - 100) {
    root.style.setProperty('--overlay-bottom-gap', '12px');
  } else {
    root.style.removeProperty('--overlay-bottom-gap');
  }
};

const onTouchStart = (event: TouchEvent): void => {
  if (event.touches.length !== 1) return;
  touchStartX = event.touches[0].clientX;
  touchStartY = event.touches[0].clientY;
};

const onTouchMove = (event: TouchEvent): void => {
  if (event.touches.length !== 1) return;
  const target = event.target instanceof Element ? event.target : null;
  const scroller = target?.closest<HTMLElement>('[data-scroll-lock-allow]') ?? null;
  if (!scroller) {
    event.preventDefault();
    return;
  }
  const dx = event.touches[0].clientX - touchStartX;
  const dy = event.touches[0].clientY - touchStartY;
  if (Math.abs(dx) > Math.abs(dy) && target?.closest('input, textarea, .has-selection-slider')) return;
  const maxScroll = scroller.scrollHeight - scroller.clientHeight;
  if (maxScroll <= 1) {
    event.preventDefault();
    return;
  }
  if ((dy > 0 && scroller.scrollTop <= 0) || (dy < 0 && scroller.scrollTop >= maxScroll - 1)) {
    event.preventDefault();
  }
};

const onWheel = (event: WheelEvent): void => {
  const target = event.target instanceof Element ? event.target : null;
  const scroller = target?.closest<HTMLElement>('[data-scroll-lock-allow]') ?? null;
  if (!scroller || scroller.scrollHeight - scroller.clientHeight <= 1) {
    event.preventDefault();
  }
};

const attachLockListeners = (): void => {
  if (listenersAttached) return;
  listenersAttached = true;
  document.addEventListener('touchstart', onTouchStart, { passive: true });
  document.addEventListener('touchmove', onTouchMove, { passive: false });
  document.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('resize', syncOverlayViewport, { passive: true });
  window.visualViewport?.addEventListener('resize', syncOverlayViewport);
  window.visualViewport?.addEventListener('scroll', syncOverlayViewport);
};

const detachLockListeners = (): void => {
  if (!listenersAttached) return;
  listenersAttached = false;
  document.removeEventListener('touchstart', onTouchStart);
  document.removeEventListener('touchmove', onTouchMove);
  document.removeEventListener('wheel', onWheel);
  window.removeEventListener('resize', syncOverlayViewport);
  window.visualViewport?.removeEventListener('resize', syncOverlayViewport);
  window.visualViewport?.removeEventListener('scroll', syncOverlayViewport);
};

export const lockPageScroll = (owner: ScrollLockOwner): void => {
  if (owners.has(owner)) return;

  owners.add(owner);
  if (owners.size > 1) return;

  lockedScrollY = window.scrollY;
  const root = document.documentElement;
  root.style.setProperty('--page-scroll-offset', `${-lockedScrollY}px`);
  root.classList.add('page-scroll-locked');
  syncOverlayViewport();
  attachLockListeners();
};

export const unlockPageScroll = (owner: ScrollLockOwner): void => {
  if (!owners.delete(owner) || owners.size > 0) return;

  detachLockListeners();
  const root = document.documentElement;
  const previousBehavior = root.style.scrollBehavior;
  root.style.scrollBehavior = 'auto';
  root.classList.remove('page-scroll-locked');
  root.style.removeProperty('--page-scroll-offset');
  root.style.removeProperty('--overlay-viewport-height');
  root.style.removeProperty('--overlay-viewport-top');
  root.style.removeProperty('--overlay-bottom-gap');

  void document.body.offsetHeight;
  window.scrollTo(0, lockedScrollY);
  window.dispatchEvent(new CustomEvent('site:scroll-unlocked', {
    detail: { scrollY: lockedScrollY },
  }));

  requestAnimationFrame(() => {
    if (previousBehavior) root.style.scrollBehavior = previousBehavior;
    else root.style.removeProperty('scroll-behavior');
  });
};
