import { describe, expect, it, vi } from 'vitest';
import { Sync } from '../src/cloud/sync';

/** A pretend account server with the same rules as worker/src/index.ts. */
function server() {
  let doc: { data: unknown; version: number } | null = null;
  const sessions = new Set(['t1', 't2']);
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const token = (init.headers as Record<string, string>).Authorization?.slice(7);
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (!token || !sessions.has(token)) return reply(401, { error: 'Not signed in.' });
    if (init.method === 'GET' && path === '/doc') return reply(200, doc ?? { data: null, version: 0 });
    if (init.method === 'PUT' && path === '/doc') {
      const b = JSON.parse(init.body as string);
      if ((doc?.version ?? 0) !== b.version) return reply(409, { error: 'Changed on another device.', current: doc });
      doc = { data: b.data, version: b.version + 1 };
      return reply(200, { version: doc.version });
    }
    if (path === '/auth/logout') {
      sessions.delete(token);
      return reply(200, { ok: true });
    }
    if (path === '/account') {
      doc = null;
      return reply(200, { ok: true });
    }
    return reply(404, {});
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, get doc() { return doc; } };
}

function device(srv: ReturnType<typeof server>, initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const reload = vi.fn();
  const sync = new Sync({ url: 'https://cloud.test/', keys: ['app.v1'], storage, fetch: srv.fetch, sessionKey: 'app.cloud', reload });
  return { sync, store, reload };
}

describe('cloud sync', () => {
  it('first sign-in uploads this device to an empty account', async () => {
    const srv = server();
    const phone = device(srv, { 'app.v1': '{"n":1}', other: 'not synced' });
    expect(await phone.sync.start({ token: 't1', userId: 'u' }, () => true)).toBe('uploaded');
    expect(srv.doc).toEqual({ data: { 'app.v1': '{"n":1}' }, version: 1 });
  });

  it('a second device gets the account copy, after asking if it has its own data', async () => {
    const srv = server();
    await device(srv, { 'app.v1': '{"n":1}' }).sync.start({ token: 't1', userId: 'u' }, () => true);
    const laptop = device(srv, { 'app.v1': '{"n":99}' });
    const ask = vi.fn(() => true);
    expect(await laptop.sync.start({ token: 't2', userId: 'u' }, ask)).toBe('downloaded');
    expect(ask).toHaveBeenCalled();
    expect(laptop.store.get('app.v1')).toBe('{"n":1}');
    expect(laptop.reload).toHaveBeenCalled();
  });

  it('saying no leaves the device alone and signs out', async () => {
    const srv = server();
    await device(srv, { 'app.v1': '{"n":1}' }).sync.start({ token: 't1', userId: 'u' }, () => true);
    const laptop = device(srv, { 'app.v1': '{"n":99}' });
    expect(await laptop.sync.start({ token: 't2', userId: 'u' }, () => false)).toBe('cancelled');
    expect(laptop.store.get('app.v1')).toBe('{"n":99}');
    expect(laptop.sync.session).toBeNull();
  });

  it('pushes only when something changed', async () => {
    const srv = server();
    const phone = device(srv, { 'app.v1': '{"n":1}' });
    await phone.sync.start({ token: 't1', userId: 'u' }, () => true);
    expect(await phone.sync.push()).toBe('unchanged');
    phone.store.set('app.v1', '{"n":2}');
    expect(await phone.sync.push()).toBe('saved');
    expect(srv.doc?.version).toBe(2);
  });

  it('picks up changes from another device, and loses a race to it', async () => {
    const srv = server();
    const phone = device(srv, { 'app.v1': '{"n":1}' });
    await phone.sync.start({ token: 't1', userId: 'u' }, () => true);
    const laptop = device(srv);
    await laptop.sync.start({ token: 't2', userId: 'u' }, () => true);
    laptop.store.set('app.v1', '{"n":2,"from":"laptop"}');
    await laptop.sync.push();
    // phone made its own change meanwhile: the account copy wins
    phone.store.set('app.v1', '{"n":2,"from":"phone"}');
    expect(await phone.sync.pull()).toBe('newer');
    expect(phone.store.get('app.v1')).toBe('{"n":2,"from":"laptop"}');
    expect(await phone.sync.pull()).toBe('current');
  });

  it('forgets the session when the server does', async () => {
    const srv = server();
    const phone = device(srv, { 'app.v1': '{}' });
    await phone.sync.start({ token: 't1', userId: 'u' }, () => true);
    await phone.sync.signOut();
    expect(phone.sync.session).toBeNull();
    expect(await phone.sync.push()).toBe('signed-out');
    expect(phone.store.get('app.v1')).toBe('{}');
  });

  it('saves one at a time, so a slow save is never treated as a clash with itself', async () => {
    const srv = server();
    const slow = vi.fn(async (...a: Parameters<typeof fetch>) => (await new Promise((r) => setTimeout(r, 5)), srv.fetch(...a)));
    const phone = device({ ...srv, fetch: slow }, { 'app.v1': '{"n":1}' });
    await phone.sync.start({ token: 't1', userId: 'u' }, () => true);
    phone.store.set('app.v1', '{"n":2}');
    slow.mockClear();
    const first = phone.sync.push();
    await vi.waitFor(() => expect(slow).toHaveBeenCalled()); // on its way
    phone.store.set('app.v1', '{"n":3}');
    expect(await Promise.all([first, phone.sync.push()])).toEqual(['saved', 'saved']);
    expect(phone.store.get('app.v1')).toBe('{"n":3}');
    expect(phone.reload).not.toHaveBeenCalled();
    expect(srv.doc?.data).toEqual({ 'app.v1': '{"n":3}' });
  });

  it('stays signed out if a save finishes afterwards', async () => {
    const srv = server();
    const phone = device(srv, { 'app.v1': '{"n":1}' });
    await phone.sync.start({ token: 't1', userId: 'u' }, () => true);
    phone.store.set('app.v1', '{"n":2}');
    const saving = phone.sync.push();
    await Promise.resolve();
    phone.store.delete('app.cloud');
    expect(await saving).toBe('signed-out');
    expect(phone.sync.session).toBeNull();
  });
});
