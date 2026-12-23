/**
 * Optional cloud sync. Off unless the app is built with VITE_CLOUD_URL (see docs/CLOUD.md).
 *
 * It works on the app's own localStorage entries, so the app itself doesn't change: the listed keys are
 * saved to the account as one document, and a newer copy from the account is written back to
 * localStorage and the page reloaded to show it.
 *
 * Rules:
 *  - First sign-in on a device: an empty account takes this device's data; an account that already has
 *    data replaces this device's (the caller asks first if this device has data of its own).
 *  - After that, changes are pushed a few seconds after they happen, and the account is checked for
 *    newer copies when the app comes back into view.
 *  - If another device saved first (409), the account's copy wins and this device reloads with it.
 */

export type Snapshot = Record<string, string | null>;

export interface Session {
  token: string;
  userId: string;
  /** Version of the account copy this device last matched. */
  version: number;
  /** JSON of the snapshot last saved or loaded, to tell whether there's anything new to push. */
  synced: string | null;
}

export interface SyncDeps {
  url: string;
  keys: string[];
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  fetch: typeof fetch;
  /** Where this device's session is kept. */
  sessionKey: string;
  reload: () => void;
  /**
   * Optional: change what leaves the device and how a cloud copy is merged back, per key. Used to keep
   * secrets (like an access token) on the device. Defaults to syncing values as they are.
   */
  transform?: Transform;
}

export interface Transform {
  out(key: string, local: string | null): string | null;
  in(key: string, cloud: string | null, local: string | null): string | null;
}

export class CloudError extends Error {
  constructor(
    public status: number,
    message: string,
    public current?: { data: Snapshot | null; version: number },
  ) {
    super(message);
  }
}

export class Sync {
  constructor(private d: SyncDeps) {}

  get session(): Session | null {
    try {
      return JSON.parse(this.d.storage.getItem(this.d.sessionKey) ?? 'null');
    } catch {
      return null;
    }
  }
  private set session(s: Session | null) {
    if (s) this.d.storage.setItem(this.d.sessionKey, JSON.stringify(s));
    else this.d.storage.removeItem(this.d.sessionKey);
  }

  snapshot(): Snapshot {
    return Object.fromEntries(this.d.keys.map((k) => {
      const v = this.d.storage.getItem(k);
      return [k, this.d.transform ? this.d.transform.out(k, v) : v];
    }));
  }
  hasLocalData = () => this.d.keys.some((k) => this.d.storage.getItem(k) !== null);

  async api<T>(method: string, path: string, body?: unknown, token = this.session?.token): Promise<T> {
    const res = await this.d.fetch(this.d.url.replace(/\/$/, '') + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as T & { error?: string; current?: { data: Snapshot | null; version: number } };
    if (!res.ok) {
      if (res.status === 401 && path !== '/auth/logout') this.session = null;
      throw new CloudError(res.status, json.error ?? `Cloud error ${res.status}`, json.current);
    }
    return json;
  }

  /** Write a snapshot into localStorage and reload so the app reads it. */
  private apply(data: Snapshot, version: number) {
    for (const k of this.d.keys) {
      const cloud = data[k] ?? null;
      const v = this.d.transform ? this.d.transform.in(k, cloud, this.d.storage.getItem(k)) : cloud;
      if (v === null) this.d.storage.removeItem(k);
      else this.d.storage.setItem(k, v);
    }
    this.session = { ...this.session!, version, synced: JSON.stringify(this.snapshot()) };
    this.d.reload();
  }

  /**
   * After a passkey sign-up or sign-in. `confirmReplace` is asked only when the account has data and this
   * device has different data of its own; saying no signs out again.
   */
  async start(auth: { token: string; userId: string }, confirmReplace: () => boolean | Promise<boolean>) {
    this.session = { token: auth.token, userId: auth.userId, version: 0, synced: null };
    const remote = await this.api<{ data: Snapshot | null; version: number }>('GET', '/doc');
    const local = this.snapshot();
    if (!remote.data || remote.version === 0) {
      await this.push(true);
      return 'uploaded' as const;
    }
    if (JSON.stringify(remote.data) === JSON.stringify(local)) {
      this.session = { ...this.session!, version: remote.version, synced: JSON.stringify(local) };
      return 'same' as const;
    }
    if (this.hasLocalData() && !(await confirmReplace())) {
      await this.signOut();
      return 'cancelled' as const;
    }
    this.apply(remote.data, remote.version);
    return 'downloaded' as const;
  }

  private queue: Promise<unknown> = Promise.resolve();
  /** One sync at a time: on a slow connection a second save would clash with the first and undo newer edits. */
  private inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  /** Save if anything changed since the last sync. Returns what happened. */
  push(force = false) {
    return this.inTurn(() => this.pushNow(force));
  }
  private async pushNow(force = false): Promise<'saved' | 'unchanged' | 'replaced' | 'signed-out'> {
    const s = this.session;
    if (!s) return 'signed-out';
    const snap = this.snapshot();
    const json = JSON.stringify(snap);
    if (!force && json === s.synced) return 'unchanged';
    try {
      const r = await this.api<{ version: number }>('PUT', '/doc', { data: snap, version: s.version });
      // Signed out while it was saving: don't bring the session back.
      if (this.session?.token !== s.token) return 'signed-out';
      this.session = { ...s, version: r.version, synced: json };
      return 'saved';
    } catch (e) {
      if (e instanceof CloudError && e.status === 409 && e.current?.data) {
        this.apply(e.current.data, e.current.version);
        return 'replaced';
      }
      throw e;
    }
  }

  /** Pick up changes made on another device. */
  pull() {
    return this.inTurn(() => this.pullNow());
  }
  private async pullNow(): Promise<'newer' | 'current' | 'signed-out'> {
    const s = this.session;
    if (!s) return 'signed-out';
    // push first, so local changes aren't thrown away by a pull
    if (JSON.stringify(this.snapshot()) !== s.synced) {
      const r = await this.pushNow();
      if (r === 'signed-out') return r;
      if (r === 'replaced') return 'newer';
    }
    const remote = await this.api<{ data: Snapshot | null; version: number }>('GET', '/doc');
    if (!this.session) return 'signed-out';
    if (remote.data && remote.version > this.session.version) {
      this.apply(remote.data, remote.version);
      return 'newer';
    }
    return 'current';
  }

  async signOut() {
    try {
      await this.api('POST', '/auth/logout');
    } catch {
      /* signed out locally either way */
    }
    this.session = null;
  }

  /** Deletes the account and its saved copy. This device keeps its own data. */
  async deleteAccount() {
    await this.api('DELETE', '/account');
    this.session = null;
  }
}
