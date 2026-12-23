import { describe, expect, it, vi } from 'vitest';
import { DemoConnection } from '../src/lib/demo';
import { byArea, confirmText, lightsOn, nameOf, nudge, stateText, summary, tapAction, unavailable } from '../src/lib/entities';
import { exposed, HassConnection, urls, type HassEntity } from '../src/lib/ha';
import { move, validate } from '../src/lib/store';

/** Plays Home Assistant's side of the WebSocket protocol. */
function fakeHa(opts: { token?: string; failFirstLoad?: boolean; history?: unknown } = {}) {
  const sent: Record<string, unknown>[] = [];
  let muted = false;
  let sock: { onopen: null; onmessage: ((e: MessageEvent) => void) | null; onclose: ((e: CloseEvent) => void) | null; readyState: number; send: (s: string) => void; close: () => void };
  const push = (m: unknown) => sock.onmessage?.({ data: JSON.stringify(m) } as MessageEvent);
  const states: HassEntity[] = [{ entity_id: 'light.kitchen', state: 'off', attributes: { friendly_name: 'Kitchen' }, last_changed: '' }];
  const make = (url: string) => {
    sock = {
      onopen: null,
      onmessage: null,
      onclose: null,
      readyState: 1,
      send: (s: string) => {
        const m = JSON.parse(s);
        sent.push(m);
        if (m.type === 'auth') return queueMicrotask(() => push(m.access_token === (opts.token ?? 'good-token') ? { type: 'auth_ok' } : { type: 'auth_invalid', message: 'Invalid access token' }));
        if (muted) return;
        if (m.type === 'ping') return queueMicrotask(() => push({ id: m.id, type: 'pong' }));
        if (opts.failFirstLoad && m.type === 'get_states') {
          opts.failFirstLoad = false;
          return queueMicrotask(() => push({ id: m.id, type: 'result', success: false, error: { message: 'Still starting' } }));
        }
        const result = m.type === 'history/history_during_period' ? opts.history : m.type === 'get_states' ? states : m.type === 'config/area_registry/list' ? [{ area_id: 'k', name: 'Kitchen' }] : m.type === 'config/entity_registry/list' ? [{ entity_id: 'light.kitchen', area_id: 'k', device_id: null, hidden_by: null, disabled_by: null, entity_category: null }] : m.type === 'config/device_registry/list' ? [] : null;
        queueMicrotask(() => push({ id: m.id, type: 'result', success: m.type !== 'call_service' || m.domain !== 'nope', result, error: { message: 'Service not found' } }));
      },
      close: () => sock.onclose?.({} as CloseEvent),
    };
    void url;
    queueMicrotask(() => push({ type: 'auth_required' }));
    return sock;
  };
  return { make, sent, push, mute: () => (muted = true), drop: () => sock.onclose?.({} as CloseEvent) };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('Home Assistant connection', () => {
  it('works out addresses', () => {
    expect(urls('homeassistant.local:8123')).toEqual({ base: 'http://homeassistant.local:8123', ws: 'ws://homeassistant.local:8123/api/websocket' });
    expect(urls('https://ha.example.com/lovelace/0')).toEqual({ base: 'https://ha.example.com', ws: 'wss://ha.example.com/api/websocket' });
  });

  it('signs in, loads states and registries, follows changes and calls services', async () => {
    const ha = fakeHa();
    const c = new HassConnection('ha.local:8123', 'good-token', ha.make);
    const changes = vi.fn();
    c.subscribe(changes);
    await settle();
    await settle();
    expect(c.status).toBe('connected');
    expect(ha.sent[0]).toEqual({ type: 'auth', access_token: 'good-token' });
    expect(ha.sent.map((m) => m.type)).toContain('subscribe_events');
    expect(c.states.get('light.kitchen')?.state).toBe('off');
    expect(byArea(c.states, c.registry)[0]![0]).toBe('Kitchen');

    ha.push({ type: 'event', event: { data: { entity_id: 'light.kitchen', new_state: { entity_id: 'light.kitchen', state: 'on', attributes: {}, last_changed: '' } } } });
    expect(c.states.get('light.kitchen')?.state).toBe('on');
    expect(changes).toHaveBeenCalled();

    await c.call('light', 'turn_on', { entity_id: 'light.kitchen', brightness: 128 });
    expect(ha.sent.at(-1)).toMatchObject({ type: 'call_service', domain: 'light', service: 'turn_on', service_data: { brightness: 128 }, target: { entity_id: 'light.kitchen' } });
    await expect(c.call('nope', 'x', {})).rejects.toThrow('Service not found');
    c.close();
  });

  it('says so when the token is wrong, and stops trying', async () => {
    const ha = fakeHa();
    const c = new HassConnection('ha.local', 'bad', ha.make);
    await settle();
    await settle();
    expect(c.status).toBe('auth_failed');
    expect(c.error).toBe('Invalid access token');
    c.close();
  });
});

describe('tiles', () => {
  const s = (entity_id: string, state: string, attributes: Record<string, unknown> = {}): HassEntity => ({ entity_id, state, attributes, last_changed: '' });
  it('describe the state in words', () => {
    expect(stateText(s('light.a', 'on', { brightness: 128 }))).toBe('On · 50%');
    expect(stateText(s('sensor.t', '19.456', { unit_of_measurement: '°C' }))).toBe('19.5 °C');
    expect(stateText(s('binary_sensor.d', 'on', { device_class: 'door' }))).toBe('Open');
    expect(stateText(s('climate.h', 'heat', { current_temperature: 19, temperature: 21 }))).toBe('Heat · 19° · → 21°');
    expect(stateText(s('media_player.tv', 'playing', { media_title: 'News' }))).toBe('News');
    expect(stateText(s('light.x', 'unavailable'))).toBe('Unavailable');
    expect(nameOf(s('switch.coffee_machine', 'off'))).toBe('coffee machine');
  });
  it('do the right thing when tapped', () => {
    expect(tapAction(s('light.a', 'on'))).toEqual({ domain: 'light', service: 'toggle', data: { entity_id: 'light.a' } });
    expect(tapAction(s('cover.g', 'open'))?.service).toBe('close_cover');
    expect(tapAction(s('lock.f', 'locked'))?.service).toBe('unlock');
    expect(tapAction(s('scene.m', 'scening'))).toMatchObject({ domain: 'scene', service: 'turn_on' });
    expect(tapAction(s('button.b', 'unknown'))).toMatchObject({ domain: 'button', service: 'press' });
    expect(tapAction(s('sensor.t', '1'))).toBeNull();
  });
  it('group by area, leaving out hidden and settings entities', () => {
    const demo = new DemoConnection();
    const groups = byArea(demo.states, demo.registry);
    expect(groups.map(([n]) => n)).toEqual(['Scenes & scripts', 'Bedroom', 'Garage', 'Kitchen', 'Living room', 'Outside']);
    expect(groups.find(([n]) => n === 'Living room')![1].map((e) => e.entity_id).slice(0, 2)).toEqual(['light.living_room', 'light.lamp']); // lights first, by name
    const hidden = { ...demo.registry, entities: demo.registry.entities.map((e) => (e.entity_id === 'switch.kettle' ? { ...e, entity_category: 'config' } : e)) };
    expect(byArea(demo.states, hidden).flatMap(([, l]) => l).some((e) => e.entity_id === 'switch.kettle')).toBe(false);
    expect(byArea(demo.states, demo.registry, { hideSensors: true }).flatMap(([, l]) => l).some((e) => e.entity_id.startsWith('sensor.'))).toBe(false);
  });
  it('the demo house responds like Home Assistant', async () => {
    const demo = new DemoConnection();
    await demo.call('light', 'toggle', { entity_id: 'light.kitchen' });
    expect(demo.states.get('light.kitchen')?.state).toBe('on');
    await demo.call('climate', 'set_temperature', { entity_id: 'climate.heat_pump', temperature: 22 });
    expect(demo.states.get('climate.heat_pump')?.attributes.temperature).toBe(22);
  });
});

describe('staying connected', () => {
  const up = async (ha = fakeHa()) => {
    const c = new HassConnection('ha.local', 'good-token', ha.make);
    for (let i = 0; i < 4; i++) await settle();
    expect(c.status).toBe('connected');
    return { ha, c };
  };
  it('follows changes before loading, so none are missed', async () => {
    const { ha, c } = await up();
    const types = ha.sent.map((m) => m.type);
    expect(types.indexOf('subscribe_events')).toBeLessThan(types.indexOf('get_states'));
    c.close();
  });
  it('refuses a command straight away when the connection is down, and never runs it later', async () => {
    const { ha, c } = await up();
    ha.drop();
    expect(c.status).toBe('offline');
    const before = ha.sent.length;
    await expect(c.call('cover', 'open_cover', { entity_id: 'cover.garage' })).rejects.toThrow('Not connected');
    c.check(); // the phone wakes up: reconnect now instead of waiting
    for (let i = 0; i < 4; i++) await settle();
    expect(c.status).toBe('connected');
    expect(ha.sent.slice(before).some((m) => m.type === 'call_service')).toBe(false);
    c.close();
  });
  it('notices a dead connection that still looks open', async () => {
    const { ha, c } = await up();
    vi.useFakeTimers();
    ha.mute();
    const call = c.call('light', 'turn_on', { entity_id: 'light.kitchen' });
    const failed = expect(call).rejects.toThrow('Connection lost');
    c.check();
    await vi.advanceTimersByTimeAsync(8100);
    await failed;
    expect(c.status).toBe('offline');
    c.close();
    vi.useRealTimers();
  });
  it('tries again when loading fails, instead of stopping there', async () => {
    vi.useFakeTimers();
    const ha = fakeHa({ failFirstLoad: true });
    const c = new HassConnection('ha.local', 'good-token', ha.make);
    await vi.advanceTimersByTimeAsync(10);
    expect(c.status).toBe('offline');
    await vi.advanceTimersByTimeAsync(1100);
    expect(c.status).toBe('connected');
    c.close();
    vi.useRealTimers();
  });
  it('picks up a renamed room', async () => {
    const { ha, c } = await up();
    vi.useFakeTimers();
    const n = ha.sent.length;
    ha.push({ type: 'event', event: { event_type: 'area_registry_updated', data: {} } });
    ha.push({ type: 'event', event: { event_type: 'area_registry_updated', data: {} } });
    await vi.advanceTimersByTimeAsync(600);
    expect(ha.sent.slice(n).filter((m) => m.type === 'config/area_registry/list')).toHaveLength(1);
    c.close();
    vi.useRealTimers();
  });
  it('reads a history of numbers, leaving out gaps', async () => {
    const ha = fakeHa({ history: { 'sensor.t': [{ s: '19.5', lu: 1000 }, { s: 'unavailable', lu: 1001 }, { s: '', lu: 1002 }, { s: '20', lu: 1003 }] } });
    const { c } = await up(ha);
    expect(await c.history('sensor.t', 24)).toEqual([{ at: 1_000_000, value: 19.5 }, { at: 1_003_000, value: 20 }]);
    c.close();
  });
  it('knows when a token would cross the internet in the clear', () => {
    for (const ok of ['homeassistant.local:8123', '192.168.1.5:8123', '10.0.0.2', '172.20.0.3', '100.101.2.3', 'homeassistant', 'https://ha.example.com', '[fd00::1]:8123']) expect(exposed(ok), ok).toBe(false);
    for (const bad of ['http://ha.example.com', '172.32.0.1', '8.8.8.8:8123', 'http://192.168.1.5.example.com']) expect(exposed(bad), bad).toBe(true);
  });
});

describe('controls', () => {
  const s = (entity_id: string, state: string, attributes: Record<string, unknown> = {}): HassEntity => ({ entity_id, state, attributes, last_changed: '' });
  it('a button never pressed before can still be pressed', () => {
    expect(unavailable(s('button.bell', 'unknown'))).toBe(false);
    expect(unavailable(s('button.bell', 'unavailable'))).toBe(true);
    expect(stateText(s('scene.movie', 'unknown'))).toBe('Scene');
    expect(stateText(s('sensor.x', 'unknown'))).toBe('Unknown');
  });
  it('asks before anything that lets people in, but never before stopping', () => {
    const garage = s('cover.g', 'closed', { device_class: 'garage', friendly_name: 'Garage' });
    expect(confirmText(garage, 'open_cover')).toBe('Open Garage?');
    expect(confirmText(garage, 'stop_cover')).toBeNull();
    expect(confirmText(s('lock.front', 'locked'), 'unlock')).toBe('Unlock front?');
    expect(confirmText(s('cover.blind', 'open', { device_class: 'blind' }), 'close_cover')).toBeNull();
    expect(tapAction(s('cover.g', 'closing'))?.service).toBe('stop_cover');
    expect(tapAction(s('media_player.tv', 'off'))?.service).toBe('turn_on');
  });
  it('keeps the heat pump inside its limits', () => {
    expect(nudge(s('climate.h', 'heat', { temperature: 20.8, target_temp_step: 0.1 }), 1)).toBe(20.9);
    expect(nudge(s('climate.h', 'heat', { temperature: 30, max_temp: 30 }), 1)).toBe(30);
    expect(nudge(s('climate.h', 'off', { temperature: null, current_temperature: 18 }), 1)).toBe(18.5);
  });
  it('sums up what is open, unlocked, low or alarming', () => {
    const map = new Map(
      [s('binary_sensor.window', 'on', { device_class: 'window' }), s('binary_sensor.smoke', 'on', { device_class: 'smoke' }), s('lock.f', 'unlocked'), s('cover.g', 'open', { device_class: 'garage' }), s('cover.blind', 'open'), s('sensor.b', '9', { device_class: 'battery' }), s('sensor.c', '80', { device_class: 'battery' }), s('sensor.d', 'unknown', { device_class: 'battery' })].map((e) => [e.entity_id, e]),
    );
    const r = summary(map, { areas: [], devices: [], entities: [] }, ['lock.f']);
    expect(Object.fromEntries(Object.entries(r).map(([k, l]) => [k, l.map((e) => e.entity_id)]))).toEqual({ alarms: ['binary_sensor.smoke'], open: ['binary_sensor.window', 'cover.g'], unlocked: [], lowBattery: ['sensor.b'] });
  });
  it('turns off a list of lights at once, and hides what you hide', async () => {
    const demo = new DemoConnection();
    await demo.call('light', 'turn_on', { entity_id: 'light.lamp' });
    const on = lightsOn([...demo.states.values()]);
    expect(on).toEqual(['light.living_room', 'light.lamp']);
    await demo.call('light', 'turn_off', { entity_id: on });
    expect(lightsOn([...demo.states.values()])).toEqual([]);
    expect(byArea(demo.states, demo.registry, { hidden: ['light.lamp'] }).flatMap(([, l]) => l).some((e) => e.entity_id === 'light.lamp')).toBe(false);
  });
});

describe('settings', () => {
  it('repairs anything unreadable', () => {
    expect(validate(null)).toEqual({ url: '', token: '', demo: false, remember: true, favourites: [], hidden: [], hideSensors: false });
    expect(validate({ url: 'x', token: 5, favourites: ['light.a', 'light.a', 3, 'nope'] })).toMatchObject({ url: 'x', token: '', favourites: ['light.a'] });
  });
  it('moves a favourite, stopping at the ends', () => {
    expect(move(['a', 'b', 'c'], 'c', -1)).toEqual(['a', 'c', 'b']);
    expect(move(['a', 'b'], 'a', -1)).toEqual(['a', 'b']);
  });
});
