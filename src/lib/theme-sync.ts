export type Theme = 'light' | 'dark';

export interface ThemeMediaQuery {
  readonly matches: boolean;
  addEventListener?: (type: 'change', listener: () => void) => void;
  removeEventListener?: (type: 'change', listener: () => void) => void;
  addListener?: (listener: () => void) => void;
  removeListener?: (listener: () => void) => void;
}

export interface ThemeSyncController {
  getSystemTheme: () => Theme;
  syncFromSystem: () => boolean;
  toggle: () => Theme;
  dispose: () => void;
}

/**
 * Coordinates runtime theme changes without persisting overrides to storage:
 * - Manual toggles apply immediately and remain active across SPA navigations.
 * - System/browser `prefers-color-scheme` changes (observed live via `change` or
 *   detected upon returning to the tab / bfcache restore) override the current
 *   theme only when the system value itself actually changed.
 */
export function createThemeSync(options: {
  mediaQuery: ThemeMediaQuery;
  getCurrentTheme: () => Theme;
  applyTheme: (theme: Theme) => void;
}): ThemeSyncController {
  const getSystemTheme = (): Theme => (options.mediaQuery.matches ? 'dark' : 'light');
  let lastSystemTheme: Theme = getSystemTheme();

  const syncFromSystem = () => {
    const nextSystem = getSystemTheme();
    if (nextSystem === lastSystemTheme) return false;
    lastSystemTheme = nextSystem;
    options.applyTheme(nextSystem);
    return true;
  };

  const toggle = () => {
    const next: Theme = options.getCurrentTheme() === 'dark' ? 'light' : 'dark';
    options.applyTheme(next);
    return next;
  };

  if (typeof options.mediaQuery.addEventListener === 'function') {
    options.mediaQuery.addEventListener('change', syncFromSystem);
  } else if (typeof options.mediaQuery.addListener === 'function') {
    options.mediaQuery.addListener(syncFromSystem);
  }

  const dispose = () => {
    if (typeof options.mediaQuery.removeEventListener === 'function') {
      options.mediaQuery.removeEventListener('change', syncFromSystem);
    } else if (typeof options.mediaQuery.removeListener === 'function') {
      options.mediaQuery.removeListener(syncFromSystem);
    }
  };

  return { getSystemTheme, syncFromSystem, toggle, dispose };
}
