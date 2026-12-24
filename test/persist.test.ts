import { describe, expect, it } from 'vitest';
import { readSaved, writeSaved } from '../src/lib/persist';

const store = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const validate = (x: unknown) => {
  if (!Array.isArray(x)) throw new Error('damaged');
  return x as number[];
};

describe('saving on the device', () => {
  it('reads back what it wrote', () => {
    const s = store();
    expect(writeSaved('k', [1, 2], s)).toBe(true);
    expect(readSaved('k', validate, () => [], s)).toEqual([1, 2]);
  });
  it('keeps unreadable data aside instead of losing it', () => {
    for (const bad of ['{"not":"a list"}', '[1, 2']) {
      const s = store({ k: bad });
      expect(readSaved('k', validate, () => [], s)).toEqual([]);
      expect(s.m.get('k.damaged')).toBe(bad);
    }
  });
  it('reports a full or blocked storage rather than crashing', () => {
    const full = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } };
    expect(writeSaved('k', [1], full)).toBe(false);
    expect(readSaved('k', validate, () => [], full)).toEqual([]);
  });
});
