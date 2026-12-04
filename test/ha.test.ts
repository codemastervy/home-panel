import { describe, expect, it, vi } from 'vitest';
import { DemoConnection } from '../src/lib/demo';
import { byArea, nameOf, stateText, tapAction } from '../src/lib/entities';
import { HassConnection, urls, type HassEntity } from '../src/lib/ha';

/** Plays Home Assistant's side of the WebSocket protocol. */
function fakeHa(opts: { token?: string } = {}) {
  const sent: Record<string, unknown>[] = [];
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
        const result = m.type === 'get_states' ? states : m.type === 'config/area_registry/list' ? [{ area_id: 'k', name: 'Kitchen' }] : m.type === 'config/entity_registry/list' ? [{ entity_id: 'light.kitchen', area_id: 'k', device_id: null, hidden_by: null, disabled_by: null, entity_category: null }] : m.type === 'config/device_registry/list' ? [] : null;
        queueMicrotask(() => push({ id: m.id, type: 'result', success: m.type !== 'call_service' || m.domain !== 'nope', result, error: { message: 'Service not found' } }));
      },
      close: () => sock.onclose?.({} as CloseEvent),
    };
    void url;
    queueMicrotask(() => push({ type: 'auth_required' }));
    return sock;
  };
  return { make, sent, push };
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
