/**
 * A small client for the Home Assistant WebSocket API (https://developers.home-assistant.io/docs/api/websocket):
 * authenticate with a long-lived access token, load states and the area/device/entity registries, follow
 * state_changed events, and call services. Reconnects by itself with a growing delay, and checks the line
 * is really alive: after a tablet sleeps, a dead connection can look open for minutes.
 */

export interface HassEntity {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown> & { friendly_name?: string; unit_of_measurement?: string; device_class?: string; icon?: string };
  last_changed: string;
}

export interface Registry {
  areas: { area_id: string; name: string }[];
  devices: { id: string; area_id: string | null }[];
  entities: { entity_id: string; area_id: string | null; device_id: string | null; hidden_by: string | null; disabled_by: string | null; entity_category: string | null }[];
}

export type Status = 'connecting' | 'connected' | 'auth_failed' | 'offline';

export interface Point {
  at: number;
  value: number;
}

/** What the app needs from a connection; the demo implements it too. */
export interface Connection {
  states: Map<string, HassEntity>;
  registry: Registry;
  status: Status;
  error: string | null;
  call(domain: string, service: string, data: Record<string, unknown>): Promise<void>;
  /** A sensor's numbers over the last `hours`, oldest first. */
  history(entityId: string, hours: number): Promise<Point[]>;
  subscribe(fn: () => void): () => void;
  close(): void;
  /** Base URL for pictures (camera snapshots, media artwork). */
  base: string;
  token: string;
}

type WS = Pick<WebSocket, 'send' | 'close' | 'readyState'> & {
  onopen: ((e: Event) => void) | null;
  onmessage: ((e: MessageEvent) => void) | null;
  onclose: ((e: CloseEvent) => void) | null;
};

/** "homeassistant.local:8123" or "https://ha.example.com/" -> base URL and WebSocket URL. */
export function urls(input: string): { base: string; ws: string } {
  let s = input.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  const u = new URL(s);
  const base = `${u.protocol}//${u.host}`;
  return { base, ws: `${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}/api/websocket` };
}

/** Whether an address stays on the home network (or a Tailscale one), where plain http is normal. */
export function isLocal(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h.includes(':')) return h === '::1' || /^f[cd]|^fe[89ab]/.test(h);
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (!ip) return !h.includes('.') || /\.(local|lan|home|internal|localhost|home\.arpa)$/.test(h);
  const [a, b] = [Number(ip[1]), Number(ip[2])];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}
/** True when the token would cross the internet unencrypted. */
export function exposed(input: string): boolean {
  try {
    const u = new URL(urls(input).base);
    return u.protocol === 'http:' && !isLocal(u.hostname);
  } catch {
    return false;
  }
}

const ANSWER_MS = 15_000;
const PING_MS = 30_000;
const REGISTRIES = ['area_registry_updated', 'device_registry_updated', 'entity_registry_updated'];

export class HassConnection implements Connection {
  states = new Map<string, HassEntity>();
  registry: Registry = { areas: [], devices: [], entities: [] };
  status: Status = 'connecting';
  error: string | null = null;
  base: string;
  token: string;
  private wsUrl: string;
  private ws: WS | null = null;
  private id = 1;
  private pending = new Map<number, { resolve: (r: unknown) => void; reject: (e: Error) => void }>();
  private listeners = new Set<() => void>();
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private beat: ReturnType<typeof setInterval> | null = null;
  private regTimer: ReturnType<typeof setTimeout> | null = null;
  private wake = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    this.check();
  };

  constructor(
    url: string,
    token: string,
    private makeSocket: (url: string) => WS = (u) => new WebSocket(u) as unknown as WS,
  ) {
    const u = urls(url);
    this.base = u.base;
    this.wsUrl = u.ws;
    this.token = token;
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.wake);
      document.addEventListener('visibilitychange', this.wake);
    }
    this.open();
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  private set(status: Status, error: string | null = null) {
    this.status = status;
    this.error = error;
    this.emit();
  }

  private open() {
    if (this.closed) return;
    this.set('connecting');
    let ws: WS;
    try {
      ws = this.makeSocket(this.wsUrl);
    } catch (e) {
      this.set('offline', (e as Error).message);
      return this.later();
    }
    this.ws = ws;
    ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      void this.message(m);
    };
    ws.onclose = () => this.lost();
  }

  private stopBeat() {
    if (this.beat) clearInterval(this.beat);
    if (this.regTimer) clearTimeout(this.regTimer);
    this.beat = this.regTimer = null;
  }

  /** The connection has gone (or never came up): fail whatever was waiting, and try again soon. */
  private lost(why?: string) {
    const ws = this.ws;
    this.ws = null;
    this.stopBeat();
    if (ws) {
      ws.onmessage = ws.onclose = null; // a dead socket can take minutes to say it's closed
      ws.close();
    }
    for (const p of this.pending.values()) p.reject(new Error('Connection lost.'));
    this.pending.clear();
    if (this.closed || this.status === 'auth_failed') return;
    this.set('offline', why ?? (this.status === 'connecting' ? "Couldn't reach Home Assistant at that address." : 'Connection lost. Reconnecting…'));
    this.later();
  }

  /** Make sure the line is alive now: called every so often, and when the screen wakes or the network returns. */
  check() {
    if (this.closed) return;
    if (this.status === 'offline') {
      if (this.timer) clearTimeout(this.timer);
      this.retry = 0;
      return this.open();
    }
    if (this.status !== 'connected') return;
    const ws = this.ws;
    this.request({ type: 'ping' }, 8000).catch(() => ws && ws === this.ws && this.lost());
  }

  private later() {
    if (this.closed) return;
    const wait = Math.min(30_000, 1000 * 2 ** this.retry++);
    this.timer = setTimeout(() => this.open(), wait);
  }

  private send(msg: Record<string, unknown>) {
    this.ws?.send(JSON.stringify(msg));
  }

  /** Ask and wait for the answer. Fails at once when there's no connection: commands are never queued up to run later. */
  private request<T>(msg: Record<string, unknown>, ms = ANSWER_MS): Promise<T> {
    if (!this.ws || this.ws.readyState !== 1) return Promise.reject(new Error('Not connected to Home Assistant.'));
    const id = this.id++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Home Assistant didn't answer."));
      }, ms);
      this.pending.set(id, {
        resolve: (r) => (clearTimeout(timer), resolve(r as T)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      this.send({ ...msg, id });
    });
  }

  private async loadRegistry() {
    const [areas, devices, entities] = await Promise.all([
      this.request<Registry['areas']>({ type: 'config/area_registry/list' }).catch(() => []),
      this.request<Registry['devices']>({ type: 'config/device_registry/list' }).catch(() => []),
      this.request<Registry['entities']>({ type: 'config/entity_registry/list' }).catch(() => []),
    ]);
    this.registry = { areas, devices, entities };
  }

  private async message(m: { type: string; id?: number; success?: boolean; result?: unknown; error?: { message: string }; event?: { event_type?: string; data: { entity_id: string; new_state: HassEntity | null } }; message?: string }) {
    if (m.type === 'auth_required') return this.send({ type: 'auth', access_token: this.token });
    if (m.type === 'auth_invalid') {
      this.set('auth_failed', m.message ?? 'Home Assistant refused the token.');
      this.ws?.close();
      return;
    }
    if (m.type === 'auth_ok') {
      try {
        // follow changes first, so nothing that happens while loading is missed
        await this.request({ type: 'subscribe_events', event_type: 'state_changed' });
        await Promise.all([
          this.request<HassEntity[]>({ type: 'get_states' }).then((states) => (this.states = new Map(states.map((s) => [s.entity_id, s])))),
          this.loadRegistry(),
          ...REGISTRIES.map((event_type) => this.request({ type: 'subscribe_events', event_type }).catch(() => undefined)),
        ]);
        this.retry = 0;
        this.set('connected');
        this.beat = setInterval(() => this.check(), PING_MS);
      } catch (e) {
        if (this.ws) this.lost(`${(e as Error).message} Trying again…`);
      }
      return;
    }
    if (m.type === 'pong' && m.id !== undefined) {
      this.pending.get(m.id)?.resolve(null);
      this.pending.delete(m.id);
      return;
    }
    if (m.type === 'result' && m.id !== undefined) {
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (!p) return;
      if (m.success) p.resolve(m.result);
      else p.reject(new Error(m.error?.message ?? 'Home Assistant said no.'));
      return;
    }
    if (m.type === 'event' && m.event && REGISTRIES.includes(m.event.event_type ?? '')) {
      // renamed or moved in Home Assistant: these come in bursts
      if (this.regTimer) clearTimeout(this.regTimer);
      this.regTimer = setTimeout(() => void this.loadRegistry().then(() => this.emit()), 500);
      return;
    }
    if (m.type === 'event' && m.event?.data?.entity_id) {
      const { entity_id, new_state } = m.event.data;
      if (new_state) this.states.set(entity_id, new_state);
      else this.states.delete(entity_id);
      this.emit();
    }
  }

  async call(domain: string, service: string, data: Record<string, unknown>) {
    const { entity_id, ...rest } = data;
    await this.request({ type: 'call_service', domain, service, service_data: rest, ...(entity_id ? { target: { entity_id } } : {}) });
  }

  async history(entityId: string, hours: number) {
    const start_time = new Date(Date.now() - hours * 3_600_000).toISOString();
    const r = await this.request<Record<string, { s: string; lu: number }[]>>({ type: 'history/history_during_period', start_time, entity_ids: [entityId], minimal_response: true, no_attributes: true, significant_changes_only: false });
    return (r?.[entityId] ?? []).map((p) => ({ at: p.lu * 1000, value: p.s.trim() ? Number(p.s) : NaN })).filter((p) => Number.isFinite(p.value));
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.wake);
      document.removeEventListener('visibilitychange', this.wake);
    }
    this.lost();
  }
}
