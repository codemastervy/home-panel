import type { Transform } from './sync';
// What cloud sync saves for Home Panel. See docs/CLOUD.md.
export const APP_TITLE = 'Home Panel';
/** localStorage entries that make up the app's data. */
export const SYNC_KEYS = ['home-panel.v1'];
/** Where this device's sign-in is kept (separate per app: they share one website address). */
export const SESSION_KEY = 'home-panel.cloud';
/** Favourites and settings sync; the Home Assistant address and token stay on this device. */
const LOCAL_ONLY = ['url', 'token', 'demo', 'remember'];
export const TRANSFORM: Transform = {
  out(_key, local) {
    if (!local) return null;
    const v = JSON.parse(local) as Record<string, unknown>;
    for (const k of LOCAL_ONLY) delete v[k];
    return JSON.stringify(v);
  },
  in(_key, cloud, local) {
    const keep = local ? (JSON.parse(local) as Record<string, unknown>) : {};
    const v = cloud ? (JSON.parse(cloud) as Record<string, unknown>) : {};
    for (const k of LOCAL_ONLY) if (k in keep) v[k] = keep[k];
    return JSON.stringify(v);
  },
};
