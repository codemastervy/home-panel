import type { Connection, HassEntity, Point, Registry } from './ha';

const e = (entity_id: string, state: string, attributes: HassEntity['attributes'] = {}): HassEntity => ({ entity_id, state, attributes, last_changed: new Date().toISOString() });

/** A pretend house, for trying the app without a Home Assistant. Taps change it like the real thing would. */
export class DemoConnection implements Connection {
  status = 'connected' as const;
  error = null;
  base = '';
  token = '';
  private listeners = new Set<() => void>();
  states = new Map<string, HassEntity>(
    [
      e('light.living_room', 'on', { friendly_name: 'Living room', brightness: 180, supported_color_modes: ['color_temp', 'xy'], color_mode: 'color_temp', color_temp_kelvin: 3000, min_color_temp_kelvin: 2200, max_color_temp_kelvin: 6500, rgb_color: [255, 180, 107] }),
      e('light.lamp', 'off', { friendly_name: 'Reading lamp', supported_color_modes: ['brightness'] }),
      e('media_player.tv', 'playing', { friendly_name: 'TV', media_title: 'The Office', media_series_title: 'Season 3', volume_level: 0.3 }),
      e('climate.heat_pump', 'heat', { friendly_name: 'Heat pump', current_temperature: 19.5, temperature: 21, min_temp: 16, max_temp: 30, target_temp_step: 0.5 }),
      e('sensor.living_temperature', '19.5', { friendly_name: 'Temperature', unit_of_measurement: '°C', device_class: 'temperature' }),
      e('light.kitchen', 'off', { friendly_name: 'Kitchen', supported_color_modes: ['onoff'] }),
      e('switch.kettle', 'off', { friendly_name: 'Kettle' }),
      e('sensor.fridge_temperature', '3.2', { friendly_name: 'Fridge', unit_of_measurement: '°C' }),
      e('binary_sensor.back_door', 'off', { friendly_name: 'Back door', device_class: 'door' }),
      e('light.bedroom', 'off', { friendly_name: 'Bedroom', supported_color_modes: ['brightness'] }),
      e('cover.bedroom_blind', 'open', { friendly_name: 'Blind', current_position: 100 }),
      e('fan.bedroom', 'off', { friendly_name: 'Ceiling fan', percentage: 0, percentage_step: 25 }),
      e('cover.garage_door', 'closed', { friendly_name: 'Garage door', device_class: 'garage' }),
      e('lock.front_door', 'locked', { friendly_name: 'Front door' }),
      e('switch.ev_charger', 'on', { friendly_name: 'Car charger' }),
      e('sensor.power', '2412', { friendly_name: 'House power', unit_of_measurement: 'W', device_class: 'power' }),
      e('vacuum.robot', 'docked', { friendly_name: 'Robot vacuum' }),
      e('input_number.hot_water', '55', { friendly_name: 'Hot water', min: 40, max: 65, step: 1, unit_of_measurement: '°C' }),
      e('input_select.house_mode', 'Home', { friendly_name: 'House mode', options: ['Home', 'Away', 'Asleep'] }),
      e('sensor.back_door_battery', '9', { friendly_name: 'Back door battery', unit_of_measurement: '%', device_class: 'battery' }),
      e('light.deck', 'off', { friendly_name: 'Deck lights' }),
      e('binary_sensor.driveway_motion', 'off', { friendly_name: 'Driveway', device_class: 'motion' }),
      e('scene.movie_night', 'scening', { friendly_name: 'Movie night' }),
      e('script.goodnight', 'off', { friendly_name: 'Goodnight' }),
      e('weather.home', 'partlycloudy', { friendly_name: 'Home', temperature: 17, temperature_unit: '°C', humidity: 72, wind_speed: 14, wind_speed_unit: 'km/h' }),
      e('person.me', 'home', { friendly_name: 'Me' }),
      e('person.sam', 'not_home', { friendly_name: 'Sam' }),
    ].map((x) => [x.entity_id, x]),
  );
  registry: Registry = {
    areas: [
      { area_id: 'living', name: 'Living room' },
      { area_id: 'kitchen', name: 'Kitchen' },
      { area_id: 'bedroom', name: 'Bedroom' },
      { area_id: 'garage', name: 'Garage' },
      { area_id: 'outside', name: 'Outside' },
    ],
    devices: [],
    entities: Object.entries({
      living: ['light.living_room', 'light.lamp', 'vacuum.robot', 'input_select.house_mode', 'media_player.tv', 'climate.heat_pump', 'sensor.living_temperature'],
      kitchen: ['light.kitchen', 'switch.kettle', 'sensor.fridge_temperature', 'binary_sensor.back_door', 'input_number.hot_water', 'sensor.back_door_battery'],
      bedroom: ['light.bedroom', 'cover.bedroom_blind', 'fan.bedroom'],
      garage: ['cover.garage_door', 'switch.ev_charger', 'sensor.power'],
      outside: ['light.deck', 'binary_sensor.driveway_motion', 'lock.front_door'],
    }).flatMap(([area, ids]) => ids.map((entity_id) => ({ entity_id, area_id: area, device_id: null, hidden_by: null, disabled_by: null, entity_category: null }))),
  };

  private put(id: string, state: string, attrs: Record<string, unknown> = {}) {
    const old = this.states.get(id);
    if (!old) return;
    this.states.set(id, { ...old, state, attributes: { ...old.attributes, ...attrs }, last_changed: new Date().toISOString() });
  }

  async call(domain: string, service: string, data: Record<string, unknown>) {
    if (Array.isArray(data.entity_id)) {
      for (const entity_id of data.entity_id as string[]) await this.call(domain, service, { ...data, entity_id });
      return;
    }
    const id = data.entity_id as string;
    const s = this.states.get(id);
    if (!s) return;
    if (service === 'toggle') this.put(id, s.state === 'on' ? 'off' : 'on', s.state === 'on' ? { brightness: undefined } : domain === 'light' ? { brightness: 255 } : {});
    else if (service === 'turn_on' && domain === 'light') {
      const { entity_id: _, ...set } = data;
      const mode = 'rgb_color' in set ? { color_mode: 'xy' } : 'color_temp_kelvin' in set ? { color_mode: 'color_temp' } : {};
      this.put(id, 'on', { brightness: s.attributes.brightness ?? 255, ...set, ...mode });
    } else if (service === 'turn_on' && domain === 'media_player') this.put(id, 'playing');
    else if (service === 'set_percentage') this.put(id, data.percentage ? 'on' : 'off', { percentage: data.percentage });
    else if (service === 'set_cover_position') this.put(id, data.position ? 'open' : 'closed', { current_position: data.position });
    else if (service === 'set_value') this.put(id, String(data.value));
    else if (service === 'select_option') this.put(id, String(data.option));
    else if (service === 'start') this.put(id, 'cleaning');
    else if (service === 'return_to_base') this.put(id, 'docked');
    else if (service === 'turn_off') this.put(id, 'off');
    else if (service === 'open_cover') this.put(id, 'open', { current_position: 100 });
    else if (service === 'close_cover') this.put(id, 'closed', { current_position: 0 });
    else if (service === 'stop_cover') this.put(id, s.state);
    else if (service === 'lock') this.put(id, 'locked');
    else if (service === 'unlock') this.put(id, 'unlocked');
    else if (service === 'media_play_pause') this.put(id, s.state === 'playing' ? 'paused' : 'playing');
    else if (service === 'volume_set') this.put(id, s.state, { volume_level: data.volume_level });
    else if (service === 'set_temperature') this.put(id, s.state, { temperature: data.temperature });
    else if (service === 'set_hvac_mode') this.put(id, data.hvac_mode as string);
    else if (domain === 'script') {
      this.put(id, 'on');
      setTimeout(() => {
        this.put(id, 'off');
        this.emit();
      }, 1500);
    }
    this.emit();
  }

  async history(entityId: string, hours: number): Promise<Point[]> {
    const now = Number(this.states.get(entityId)?.state);
    if (!Number.isFinite(now)) return [];
    // a gentle daily wave that ends on the current value
    return Array.from({ length: hours * 4 + 1 }, (_, i) => {
      const back = hours - i / 4;
      return { at: Date.now() - back * 3_600_000, value: now * (1 + 0.12 * Math.sin((back / 24) * 2 * Math.PI) + 0.02 * Math.sin(back * 5) * Math.min(1, back)) };
    });
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }
  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }
  close() {}
}
