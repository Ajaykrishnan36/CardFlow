// Phone notifications for the native Android/iOS shell (Capacitor). No-op on the web.
//
// The phone only shows the CRM's own notifications — the ones in the bell (D-204). The
// old CardFlow reminders ("log in…", "publish your business…", "back up your contacts…")
// are gone; their id ranges are still cleared on every start so a phone that scheduled
// them stops showing them, including any already sitting in the tray.

const PREFS_KEY = 'cf_notification_prefs';
const SEEN_KEY = 'cz_notified_upto';

// Old reminder ids (never scheduled again, only cleared).
const RETIRED_RANGES = [
  { start: 1000, end: 4999 },
  { start: 5000, end: 5999 },
  { start: 6000, end: 6999 }
];
// CRM notifications are shown with ids from here up, so they never meet the old ones.
const CRM_ID_BASE = 100000;

const DEFAULT_PREFS = { crm: true };

export function isNativePlatform() {
  return typeof window !== 'undefined' && !!window.Capacitor?.isNativePlatform?.();
}

export function getNotificationPrefs() {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
  } catch (e) {
    return { ...DEFAULT_PREFS };
  }
}

function savePrefs(prefs) {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch (e) {
    // ignore
  }
}

// IMPORTANT: never `return`/resolve a Promise with the Capacitor plugin proxy
// itself as the value. The proxy answers ANY property access (including
// `then`) with a callable, so promise machinery mistakes it for a nested
// thenable and calls `.then()` on it — which crashes with "X.then() is not
// implemented on android/ios". Cache the plugin in a plain module variable
// instead, and only ever return/await plain data.
let cachedPlugin = null;
async function ensurePlugin() {
  if (!isNativePlatform() || cachedPlugin) return;
  const mod = await import('@capacitor/local-notifications');
  cachedPlugin = mod.LocalNotifications;
}

export async function requestNotificationPermission() {
  await ensurePlugin();
  const plugin = cachedPlugin;
  if (!plugin) return false;
  const status = await plugin.requestPermissions();
  return status.display === 'granted';
}

// Cancels not-yet-fired notifications in this id range AND clears any that
// already fired and are still sitting in the tray — otherwise a stale
// "please log in" reminder can outlive the login that made it irrelevant.
async function cancelRange(plugin, range) {
  const pending = await plugin.getPending();
  const pendingIds = (pending?.notifications || [])
    .map((n) => n.id)
    .filter((id) => id >= range.start && id <= range.end);
  if (pendingIds.length) {
    await plugin.cancel({ notifications: pendingIds.map((id) => ({ id })) });
  }

  const delivered = await plugin.getDeliveredNotifications();
  const deliveredIds = (delivered?.notifications || [])
    .map((n) => n.id)
    .filter((id) => id >= range.start && id <= range.end);
  if (deliveredIds.length) {
    await plugin.removeDeliveredNotificationsById({ ids: deliveredIds });
  }
}

/** Clears every old CardFlow reminder: queued ones and ones still in the tray. */
async function clearRetired(plugin) {
  for (const range of RETIRED_RANGES) {
    try {
      await cancelRange(plugin, range);
    } catch (e) {
      /* keep going */
    }
  }
}

export async function setNotificationPref(key, enabled) {
  const prefs = { ...getNotificationPrefs(), [key]: enabled };
  savePrefs(prefs);
  return prefs;
}

// Kept for the sign-in/sign-out hook (AuthContext): it now only clears the old reminders.
export async function syncAuthNotifications() {
  await ensurePlugin();
  if (!cachedPlugin) return;
  await clearRetired(cachedPlugin);
}

function seenUpTo(code) {
  try {
    const all = JSON.parse(window.localStorage.getItem(SEEN_KEY) || '{}');
    return typeof all[code] === 'number' ? all[code] : null;
  } catch (e) {
    return null;
  }
}

function markSeen(code, id) {
  try {
    const all = JSON.parse(window.localStorage.getItem(SEEN_KEY) || '{}');
    all[code] = id;
    window.localStorage.setItem(SEEN_KEY, JSON.stringify(all));
  } catch (e) {
    /* ignore */
  }
}

/**
 * Shows a phone notification for each new unread CRM notification of this business
 * (D-204). The first look at a business only remembers where the list is, so opening
 * the app never replays old ones. `items` is the bell's unread list (newest first).
 */
export async function notifyCrmNotifications(code, items) {
  if (!isNativePlatform() || !code || !Array.isArray(items)) return;
  const newest = items.reduce((m, n) => (typeof n.id === 'number' && n.id > m ? n.id : m), 0);
  const upto = seenUpTo(code);
  if (upto === null) {
    markSeen(code, newest);
    return;
  }
  const fresh = items.filter((n) => typeof n.id === 'number' && n.id > upto && !n.readAt).sort((a, b) => a.id - b.id);
  if (!fresh.length) return;
  markSeen(code, Math.max(upto, newest));
  if (!getNotificationPrefs().crm) return;
  await ensurePlugin();
  const plugin = cachedPlugin;
  if (!plugin) return;
  try {
    const perm = await plugin.checkPermissions();
    if (perm.display !== 'granted') return;
    await plugin.schedule({
      notifications: fresh.slice(-5).map((n) => ({
        id: CRM_ID_BASE + (n.id % 1000000000),
        title: n.title || 'Cogniz CRM',
        body: n.body || (n.actor ? `From ${n.actor}` : ''),
        extra: { link: n.link || '' }
      }))
    });
  } catch (e) {
    /* the bell still shows it */
  }
}

let tapListener = false;
/** Tapping a phone notification opens what it is about, inside the app. */
async function listenForTaps() {
  if (tapListener || !cachedPlugin) return;
  tapListener = true;
  try {
    await cachedPlugin.addListener('localNotificationActionPerformed', (event) => {
      const link = event?.notification?.extra?.link;
      if (typeof link !== 'string' || !link.startsWith('/')) return;
      window.history.pushState({}, '', link);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  } catch (e) {
    tapListener = false;
  }
}

// Call once at app startup: asks for permission, clears the old reminders, and makes a
// tapped notification open its record.
export async function initPushNotifications() {
  if (!isNativePlatform()) return;
  await requestNotificationPermission();
  await ensurePlugin();
  if (!cachedPlugin) return;
  await clearRetired(cachedPlugin);
  await listenForTaps();
}
