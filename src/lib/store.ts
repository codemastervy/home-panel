import { usePersisted } from './persist';

export interface Saved {
  url: string;
  token: string;
  demo: boolean;
  /** Keep the token after the browser closes. */
  remember: boolean;
  favourites: string[];
  /** Left off this panel, without changing anything in Home Assistant. */
  hidden: string[];
  hideSensors: boolean;
}
export const KEY = 'home-panel.v1';
const ids = (x: unknown) => (Array.isArray(x) ? [...new Set(x.filter((i): i is string => typeof i === 'string' && i.includes('.')))] : []);
const text = (x: unknown) => (typeof x === 'string' ? x : '');

/** Settings can always be repaired: anything unreadable goes back to its default. */
export function validate(x: unknown): Saved {
  const s = (x && typeof x === 'object' ? x : {}) as Partial<Saved>;
  return { url: text(s.url), token: text(s.token), demo: s.demo === true, remember: s.remember !== false, favourites: ids(s.favourites), hidden: ids(s.hidden), hideSensors: s.hideSensors === true };
}
const empty = () => validate({});
export const useSaved = () => usePersisted(KEY, validate, empty);

/** Move an item one place earlier or later. */
export function move(list: string[], id: string, dir: 1 | -1): string[] {
  const i = list.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

const SESSION = 'home-panel.token';
/** A token that's forgotten when the tab closes, for a shared computer. */
export const sessionToken = {
  get: () => {
    try {
      return sessionStorage.getItem(SESSION) ?? '';
    } catch {
      return '';
    }
  },
  set: (t: string) => {
    try {
      if (t) sessionStorage.setItem(SESSION, t);
      else sessionStorage.removeItem(SESSION);
    } catch {
      /* private window: it just won't survive a refresh */
    }
  },
};
