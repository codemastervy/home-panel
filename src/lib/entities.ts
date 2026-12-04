import type { HassEntity, Registry } from './ha';

/** How a tile shows and controls an entity. */
export type Kind = 'light' | 'toggle' | 'cover' | 'climate' | 'media' | 'lock' | 'run' | 'sensor' | 'binary' | 'camera' | 'weather' | 'person';

const DOMAIN_KIND: Record<string, Kind> = {
  light: 'light',
  switch: 'toggle',
  fan: 'toggle',
  input_boolean: 'toggle',
  automation: 'toggle',
  humidifier: 'toggle',
  cover: 'cover',
  climate: 'climate',
  media_player: 'media',
  lock: 'lock',
  scene: 'run',
  script: 'run',
  button: 'run',
  input_button: 'run',
  sensor: 'sensor',
  binary_sensor: 'binary',
  camera: 'camera',
  weather: 'weather',
  person: 'person',
};

export const domainOf = (id: string) => id.slice(0, id.indexOf('.'));
export const kindOf = (id: string): Kind | null => DOMAIN_KIND[domainOf(id)] ?? null;
export const nameOf = (e: HassEntity) => (e.attributes.friendly_name as string | undefined) ?? e.entity_id.slice(e.entity_id.indexOf('.') + 1).replace(/_/g, ' ');
export const unavailable = (e: HassEntity) => e.state === 'unavailable' || e.state === 'unknown';
export const isOn = (e: HassEntity) => ['on', 'open', 'opening', 'playing', 'unlocked', 'home', 'heat', 'cool', 'heat_cool', 'auto', 'dry', 'fan_only'].includes(e.state);

export const SCENES = 'Scenes & scripts';

/** Area name -> entities, using the entity's own area or its device's. Hidden, disabled and config entities left out. */
export function byArea(states: Map<string, HassEntity>, reg: Registry, opts: { hideSensors?: boolean } = {}) {
  const areaName = new Map(reg.areas.map((a) => [a.area_id, a.name]));
  const deviceArea = new Map(reg.devices.map((d) => [d.id, d.area_id]));
  const entry = new Map(reg.entities.map((e) => [e.entity_id, e]));
  const groups = new Map<string, HassEntity[]>();
  for (const e of states.values()) {
    const kind = kindOf(e.entity_id);
    if (!kind || kind === 'weather' || kind === 'person') continue;
    const r = entry.get(e.entity_id);
    if (r && (r.hidden_by || r.disabled_by || r.entity_category)) continue;
    if (opts.hideSensors && (kind === 'sensor' || kind === 'binary')) continue;
    if (kind === 'toggle' && domainOf(e.entity_id) === 'automation') continue; // automations live on their own page in HA
    const area = (r?.area_id ?? (r?.device_id ? deviceArea.get(r.device_id) : null)) ?? null;
    const name = (area && areaName.get(area)) || (kind === 'run' ? SCENES : 'Other');
    (groups.get(name) ?? groups.set(name, []).get(name)!).push(e);
  }
  const order: Kind[] = ['light', 'toggle', 'climate', 'cover', 'media', 'lock', 'camera', 'run', 'sensor', 'binary'];
  for (const list of groups.values()) list.sort((a, b) => order.indexOf(kindOf(a.entity_id)!) - order.indexOf(kindOf(b.entity_id)!) || nameOf(a).localeCompare(nameOf(b)));
  // Scenes and scripts without a room come first (they're what people reach for), anything else unplaced last.
  const rank = (n: string) => (n === SCENES ? 0 : n === 'Other' ? 2 : 1);
  return [...groups].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}

/** The service call for tapping a tile. */
export function tapAction(e: HassEntity): { domain: string; service: string; data: Record<string, unknown> } | null {
  const d = domainOf(e.entity_id);
  const entity_id = e.entity_id;
  switch (kindOf(e.entity_id)) {
    case 'light':
    case 'toggle':
      return { domain: d === 'light' || d === 'switch' || d === 'fan' || d === 'input_boolean' || d === 'humidifier' || d === 'automation' ? d : 'homeassistant', service: 'toggle', data: { entity_id } };
    case 'cover':
      return { domain: 'cover', service: e.state === 'open' || e.state === 'opening' ? 'close_cover' : 'open_cover', data: { entity_id } };
    case 'lock':
      return { domain: 'lock', service: e.state === 'locked' ? 'unlock' : 'lock', data: { entity_id } };
    case 'media':
      return { domain: 'media_player', service: 'media_play_pause', data: { entity_id } };
    case 'run':
      return d === 'scene' ? { domain: 'scene', service: 'turn_on', data: { entity_id } } : d === 'script' ? { domain: 'script', service: 'turn_on', data: { entity_id } } : { domain: d, service: 'press', data: { entity_id } };
    default:
      return null;
  }
}

/** The line under a tile's name. */
export function stateText(e: HassEntity): string {
  if (unavailable(e)) return 'Unavailable';
  const a = e.attributes;
  switch (kindOf(e.entity_id)) {
    case 'light':
      return e.state === 'on' && typeof a.brightness === 'number' ? `On · ${Math.round((a.brightness / 255) * 100)}%` : cap(e.state);
    case 'cover':
      return typeof a.current_position === 'number' && e.state === 'open' && a.current_position < 100 ? `Open ${a.current_position}%` : cap(e.state);
    case 'climate': {
      const now = a.current_temperature;
      const target = a.temperature;
      return [cap(e.state.replace('_', ' ')), typeof now === 'number' ? `${now}°` : null, typeof target === 'number' && e.state !== 'off' ? `→ ${target}°` : null].filter(Boolean).join(' · ');
    }
    case 'media':
      return e.state === 'playing' || e.state === 'paused' ? [a.media_title, a.media_artist ?? a.media_series_title].filter(Boolean).join(' · ') || cap(e.state) : cap(e.state);
    case 'sensor': {
      const n = Number(e.state);
      const v = Number.isFinite(n) && e.state.trim() !== '' ? String(Math.round(n * 10) / 10) : e.state;
      return a.unit_of_measurement ? `${v} ${a.unit_of_measurement}` : cap(v);
    }
    case 'binary':
      return binaryText(e);
    case 'run':
      return domainOf(e.entity_id) === 'scene' ? 'Scene' : domainOf(e.entity_id) === 'script' ? (e.state === 'on' ? 'Running' : 'Script') : 'Button';
    default:
      return cap(e.state);
  }
}

const BINARY: Record<string, [string, string]> = {
  door: ['Open', 'Closed'],
  garage_door: ['Open', 'Closed'],
  window: ['Open', 'Closed'],
  opening: ['Open', 'Closed'],
  motion: ['Motion', 'Clear'],
  occupancy: ['Occupied', 'Clear'],
  presence: ['Home', 'Away'],
  moisture: ['Wet', 'Dry'],
  smoke: ['Smoke!', 'Clear'],
  battery: ['Low', 'Normal'],
  connectivity: ['Connected', 'Disconnected'],
  lock: ['Unlocked', 'Locked'],
};
function binaryText(e: HassEntity) {
  const pair = BINARY[String(e.attributes.device_class ?? '')];
  return pair ? (e.state === 'on' ? pair[0] : pair[1]) : cap(e.state);
}

const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** Search across name, id and area. */
export const matches = (e: HassEntity, q: string) => !q || `${nameOf(e)} ${e.entity_id}`.toLowerCase().includes(q.toLowerCase());
