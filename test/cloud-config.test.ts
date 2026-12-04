import { describe, expect, it } from 'vitest';
import { TRANSFORM } from '../src/cloud/config';

describe('Home Panel cloud sync', () => {
  const local = JSON.stringify({ url: 'http://ha.local:8123', token: 'secret-long-lived-token', demo: false, favourites: ['light.kitchen'], hideSensors: true });
  it('never sends the Home Assistant address or token', () => {
    const out = TRANSFORM.out('home-panel.v1', local)!;
    expect(out).not.toContain('secret');
    expect(out).not.toContain('ha.local');
    expect(JSON.parse(out)).toEqual({ favourites: ['light.kitchen'], hideSensors: true });
  });
  it("keeps this device's address and token when taking favourites from the account", () => {
    const merged = JSON.parse(TRANSFORM.in('home-panel.v1', JSON.stringify({ favourites: ['switch.kettle'], hideSensors: false }), local)!);
    expect(merged).toEqual({ url: 'http://ha.local:8123', token: 'secret-long-lived-token', demo: false, favourites: ['switch.kettle'], hideSensors: false });
  });
});
