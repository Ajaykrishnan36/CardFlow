import { activeTheme, colors } from './index';

// The phone's status bar (top) and gesture bar (bottom) sit over the app's own colours
// (D-203): the top strip takes the screen's background, the bottom strip the tab bar's,
// in the app's light or dark theme — never the phone's own setting — and the native shell
// is told which icons to draw (dark icons on light, light icons on dark).
export function syncSystemBars() {
  const dark = Boolean(activeTheme.darkMode);
  const root = document.documentElement.style;
  root.setProperty('--cf-bar-top', colors.bgMuted);
  root.setProperty('--cf-bar-bottom', colors.bgCard);
  root.setProperty('--cf-bg', colors.bgMuted);
  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    document.head.appendChild(meta);
  }
  meta.setAttribute('content', colors.bgMuted);
  try {
    window.CognizBars?.setDark?.(dark);
  } catch (e) {
    /* not the native shell */
  }
}
