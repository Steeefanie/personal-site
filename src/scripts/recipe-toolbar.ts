import { onPageLoad } from './page-lifecycle';

onPageLoad((scope) => {
  const filters = document.querySelector<HTMLElement>('[data-listing-filters]');
  if (!filters) return;

  const groups = [...filters.querySelectorAll<HTMLFieldSetElement>('[data-filter-group]')];
  const mobile = matchMedia('(max-width: 760px)');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const closers: Array<(restoreFocus?: boolean, immediately?: boolean) => void> = [];

  for (const group of groups) {
    const menu = group.querySelector<HTMLElement>('[data-filter-menu]');
    const trigger = menu?.querySelector<HTMLButtonElement>('[data-filter-menu-trigger]');
    const label = menu?.querySelector<HTMLElement>('[data-filter-menu-label]');
    const panel = menu?.querySelector<HTMLElement>('[data-filter-menu-panel]');
    const menuOptions = [...(menu?.querySelectorAll<HTMLButtonElement>('[data-filter-menu-value]') ?? [])];
    const canonicalOptions = [...group.querySelectorAll<HTMLButtonElement>('[data-filter-value]')];
    if (!menu || !trigger || !label || !panel || !menuOptions.length || !canonicalOptions.length) continue;

    let closeTimer = 0;

    const syncFromCanonical = () => {
      const active = canonicalOptions.find((button) => button.getAttribute('aria-pressed') === 'true') ?? canonicalOptions[0];
      const activeValue = active?.dataset.filterValue ?? '';
      label.textContent = active?.textContent?.trim() ?? '';
      trigger.dataset.filtered = String(activeValue !== '');
      for (const option of menuOptions) {
        const next = String((option.dataset.filterMenuValue ?? '') === activeValue);
        if (option.getAttribute('aria-pressed') !== next) {
          option.setAttribute('aria-pressed', next);
        }
      }
    };

    const close = (restoreFocus = false, immediately = false) => {
      clearTimeout(closeTimer);
      trigger.setAttribute('aria-expanded', 'false');
      if (panel.hidden) return;
      const finish = () => {
        panel.hidden = true;
        panel.classList.remove('is-closing');
      };
      if (immediately || reducedMotion.matches) {
        finish();
      } else {
        panel.classList.add('is-closing');
        closeTimer = window.setTimeout(finish, 180);
      }
      if (restoreFocus) trigger.focus({ preventScroll: true });
    };

    const open = () => {
      clearTimeout(closeTimer);
      window.dispatchEvent(new CustomEvent('site:close-panels', { detail: { source: 'filter-menu' } }));
      panel.classList.remove('is-closing');
      panel.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
    };

    closers.push(close);

    trigger.addEventListener('click', () => {
      if (trigger.getAttribute('aria-expanded') === 'true') close();
      else open();
    });

    panel.addEventListener('click', (event) => {
      const option = (event.target as Element).closest<HTMLButtonElement>('[data-filter-menu-value]');
      if (!option) return;
      const value = option.dataset.filterMenuValue ?? '';
      const canonical = canonicalOptions.find((candidate) => (candidate.dataset.filterValue ?? '') === value);
      canonical?.click();
      syncFromCanonical();
      close();
    });

    const observer = new MutationObserver(syncFromCanonical);
    for (const button of canonicalOptions) {
      observer.observe(button, { attributes: true, attributeFilter: ['aria-pressed'] });
    }
    syncFromCanonical();

    scope.onWindow('pointerdown', (event) => {
      if (!panel.hidden && !menu.contains(event.target as Node)) close();
    });
    scope.onWindow('keydown', (event) => {
      if (event.key === 'Escape' && !panel.hidden) {
        event.preventDefault();
        close(true);
      }
    });
    scope.cleanup(() => {
      clearTimeout(closeTimer);
      observer.disconnect();
    });
  }

  const closeAll = (immediately = false) => closers.forEach((close) => close(false, immediately));
  scope.onWindow('site:panel-opening', () => closeAll());
  scope.onWindow('site:panel-opened', () => closeAll());
  scope.onWindow('site:close-panels', (event) => {
    const detail = (event as CustomEvent<{ source?: string; immediately?: boolean }>).detail;
    if (detail?.source !== 'filter-menu') closeAll(detail?.immediately === true);
  });
  scope.onWindow('resize', () => { if (!mobile.matches) closeAll(true); }, { passive: true });
  scope.cleanup(() => closeAll(true));
});
