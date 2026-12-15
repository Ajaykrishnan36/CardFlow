import { create } from 'zustand';

// Client-only UI state (PRD §11: Zustand for sidebar, command menu, drawer, theme).

export type ThemePref = 'light' | 'dark' | 'system';
export type Density = 'comfortable' | 'compact';

const STORAGE_KEY = 'crm_ui_prefs';

interface Persisted {
  theme: ThemePref;
  density: Density;
  sidebarCollapsed: boolean;
}

function load(): Persisted {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<Persisted>;
      return {
        theme: p.theme === 'light' || p.theme === 'dark' || p.theme === 'system' ? p.theme : 'system',
        density: p.density === 'compact' ? 'compact' : 'comfortable',
        sidebarCollapsed: Boolean(p.sidebarCollapsed)
      };
    }
  } catch {
    /* storage unavailable — fall back to defaults */
  }
  return { theme: 'system', density: 'comfortable', sidebarCollapsed: false };
}

function save(p: Persisted) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

interface UIState extends Persisted {
  mobileNavOpen: boolean;
  commandOpen: boolean;
  setTheme: (t: ThemePref) => void;
  setDensity: (d: Density) => void;
  toggleSidebar: () => void;
  setMobileNavOpen: (open: boolean) => void;
  setCommandOpen: (open: boolean) => void;
}

export const useUI = create<UIState>((set, get) => ({
  ...load(),
  mobileNavOpen: false,
  commandOpen: false,
  setTheme: (theme) => {
    const commit = () => {
      set({ theme });
      // Applied here too (not only in ThemeController's effect) so the transition below
      // captures the new colours.
      document.documentElement.classList.toggle('dark', resolveDark(theme));
    };
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // The new theme spreads out in a circle from the top right, where the switch is (D-203).
    if (doc.startViewTransition && !calm && resolveDark(theme) !== document.documentElement.classList.contains('dark')) {
      doc.startViewTransition(commit);
    } else {
      commit();
    }
    const { density, sidebarCollapsed } = get();
    save({ theme, density, sidebarCollapsed });
  },
  setDensity: (density) => {
    set({ density });
    const { theme, sidebarCollapsed } = get();
    save({ theme, density, sidebarCollapsed });
  },
  toggleSidebar: () => {
    const sidebarCollapsed = !get().sidebarCollapsed;
    set({ sidebarCollapsed });
    const { theme, density } = get();
    save({ theme, density, sidebarCollapsed });
  },
  setMobileNavOpen: (mobileNavOpen) => set({ mobileNavOpen }),
  setCommandOpen: (commandOpen) => set({ commandOpen })
}));

export function resolveDark(pref: ThemePref): boolean {
  if (pref === 'dark') return true;
  if (pref === 'light') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}
