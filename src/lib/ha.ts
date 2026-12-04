/**
 * A small client for the Home Assistant WebSocket API (https://developers.home-assistant.io/docs/api/websocket):
 * authenticate with a long-lived access token, load states and the area/device/entity registries, follow
 * state_changed events, and call services. Reconnects by itself with a growing delay.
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

/** What the app needs from a connection; the demo implements it too. */
export interface Connection {
  states: Map<string, HassEntity>;
  registry: Registry;
  status: Status;
  error: string | null;
  call(domain: string, service: string, data: Record<string, unknown>): Promise<void>;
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

  constructor(
    url: string,
    token: string,
    private makeSocket: (url: string) => WS = (u) => new WebSocket(u) as unknown as WS,
  ) {
    const u = urls(url);
    this.base = u.base;
    this.wsUrl = u.ws;
    this.token = token;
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
    ws.onmessage = (e) => this.message(JSON.parse(String(e.data)));
    ws.onclose = () => {
      this.ws = null;
      for (const p of this.pending.values()) p.reject(new Error('Connection lost'));
      this.pending.clear();
      if (this.status !== 'auth_failed') {
        this.set('offline', this.status === 'connecting' ? "Couldn't reach Home Assistant at that address." : 'Connection lost. Reconnecting…');
        this.later();
      }
    };
  }

  private later() {
    if (this.closed) return;
    const wait = Math.min(30_000, 1000 * 2 ** this.retry++);
    this.timer = setTimeout(() => this.open(), wait);
  }

  private send(msg: Record<string, unknown>) {
    this.ws?.send(JSON.stringify(msg));
  }

  private request<T>(msg: Record<string, unknown>): Promise<T> {
    const id = this.id++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (r: unknown) => void, reject });
      this.send({ ...msg, id });
    });
  }

  private async message(m: { type: string; id?: number; success?: boolean; result?: unknown; error?: { message: string }; event?: { data: { entity_id: string; new_state: HassEntity | null } }; message?: string }) {
    if (m.type === 'auth_required') return this.send({ type: 'auth', access_token: this.token });
    if (m.type === 'auth_invalid') {
      this.set('auth_failed', m.message ?? 'Home Assistant refused the token.');
      this.ws?.close();
      return;
    }
    if (m.type === 'auth_ok') {
      this.retry = 0;
      try {
        const [states, areas, devices, entities] = await Promise.all([
          this.request<HassEntity[]>({ type: 'get_states' }),
          this.request<Registry['areas']>({ type: 'config/area_registry/list' }).catch(() => []),
          this.request<Registry['devices']>({ type: 'config/device_registry/list' }).catch(() => []),
          this.request<Registry['entities']>({ type: 'config/entity_registry/list' }).catch(() => []),
        ]);
        this.states = new Map(states.map((s) => [s.entity_id, s]));
        this.registry = { areas, devices, entities };
        await this.request({ type: 'subscribe_events', event_type: 'state_changed' });
        this.set('connected');
      } catch (e) {
        this.set('offline', (e as Error).message);
      }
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
    if (m.type === 'event' && m.event) {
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

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
  }
}
