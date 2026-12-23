import { env } from 'cloudflare:test';
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import * as worker from '../src/index';
import { SoftPasskey } from './authenticator';

const ORIGIN = 'https://codemastervy.github.io';
type Json = Record<string, any>;

async function call(method: string, path: string, opts: { token?: string; body?: unknown; origin?: string | null; raw?: string } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.origin !== null) headers.Origin = opts.origin ?? ORIGIN;
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await exports.default.fetch(`https://cloud.test${path}`, { method, headers, body: opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)) });
  return { status: res.status, json: (await res.json().catch(() => null)) as Json, headers: res.headers };
}

async function signUp(key = new SoftPasskey()) {
  const start = await call('POST', '/auth/register/options');
  const done = await call('POST', '/auth/register/verify', { body: { challengeId: start.json.challengeId, response: await key.register(start.json.options) } });
  return { key, token: done.json.token as string, userId: done.json.userId as string, status: done.status };
}

async function signIn(key: SoftPasskey, opts: { counter?: number } = {}) {
  const start = await call('POST', '/auth/login/options');
  return call('POST', '/auth/login/verify', { body: { challengeId: start.json.challengeId, response: await key.signIn(start.json.options, opts) } });
}

describe('passkey accounts', () => {
  it('signs up with a passkey and asks for nothing else', async () => {
    const start = await call('POST', '/auth/register/options');
    expect(start.status).toBe(200);
    expect(start.json.options.rp).toEqual({ name: env.RP_NAME, id: 'codemastervy.github.io' });
    expect(start.json.options.authenticatorSelection.residentKey).toBe('required');
    const { status, token, userId } = await signUp();
    expect(status).toBe(200);
    expect(token.length).toBeGreaterThan(30);
    const me = await call('GET', '/auth/me', { token });
    expect(me.json).toEqual({ userId, passkeys: 1 });
  });

  it('signs back in with the same passkey, on a fresh session', async () => {
    const { key, token, userId } = await signUp();
    const again = await signIn(key);
    expect(again.status).toBe(200);
    expect(again.json.userId).toBe(userId);
    expect(again.json.token).not.toBe(token);
  });

  it('refuses a passkey made for another site', async () => {
    const start = await call('POST', '/auth/register/options');
    const res = await call('POST', '/auth/register/verify', { body: { challengeId: start.json.challengeId, response: await new SoftPasskey().register(start.json.options, { origin: 'https://evil.example' }) } });
    expect(res.status).toBe(400);
  });

  it('refuses a passkey it has never seen', async () => {
    const { key } = await signUp();
    const stranger = new SoftPasskey();
    // give the stranger a key pair by registering it locally, without telling the server
    await stranger.register({ challenge: 'x', user: { id: 'nobody' } });
    void key;
    expect((await signIn(stranger)).status).toBe(400);
  });

  it('uses each challenge once', async () => {
    const start = await call('POST', '/auth/register/options');
    const response = await new SoftPasskey().register(start.json.options);
    expect((await call('POST', '/auth/register/verify', { body: { challengeId: start.json.challengeId, response } })).status).toBe(200);
    expect((await call('POST', '/auth/register/verify', { body: { challengeId: start.json.challengeId, response } })).status).toBe(400);
  });

  it('catches a cloned passkey (sign counter going backwards)', async () => {
    const { key } = await signUp();
    expect((await signIn(key, { counter: 5 })).status).toBe(200);
    expect((await signIn(key, { counter: 3 })).status).toBe(400);
  });

  it('signs out and deletes the account', async () => {
    const { key, token } = await signUp();
    expect((await call('POST', '/auth/logout', { token })).status).toBe(200);
    expect((await call('GET', '/auth/me', { token })).status).toBe(401);
    const fresh = (await signIn(key)).json.token;
    await call('PUT', '/doc', { token: fresh, body: { data: { a: 1 }, version: 0 } });
    expect((await call('DELETE', '/account', { token: fresh })).status).toBe(200);
    expect((await call('GET', '/doc', { token: fresh })).status).toBe(401);
    expect((await signIn(key)).status).toBe(400);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM docs').first('n')).toBe(0);
  });

  it('stores only a hash of session tokens', async () => {
    const { token } = await signUp();
    const rows = await env.DB.prepare('SELECT token_hash FROM sessions').all<{ token_hash: string }>();
    expect(rows.results.some((r) => r.token_hash === token)).toBe(false);
  });
});

describe('hardening', () => {
  it('asks for a fingerprint, face or PIN, which is what the check afterwards insists on', async () => {
    expect((await call('POST', '/auth/register/options')).json.options.authenticatorSelection.userVerification).toBe('required');
    expect((await call('POST', '/auth/login/options')).json.options.userVerification).toBe('required');
  });
  it('clears abandoned sign-ins when a new one starts', async () => {
    await env.DB.prepare("INSERT INTO challenges (id, challenge, user_id, expires_at) VALUES ('old', 'x', NULL, 1)").run();
    await call('POST', '/auth/login/options');
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM challenges WHERE id = 'old'").first('n')).toBe(0);
  });
  it('tells browsers not to keep copies of private data', async () => {
    const { token } = await signUp();
    expect((await call('GET', '/doc', { token })).headers.get('Cache-Control')).toBe('no-store');
  });
  it('measures size in bytes and refuses odd versions', async () => {
    const { token } = await signUp();
    expect((await call('PUT', '/doc', { token, raw: JSON.stringify({ data: '\u0905'.repeat(400_000), version: 0 }) })).status).toBe(413);
    for (const version of [-1, 1.5, '1']) expect((await call('PUT', '/doc', { token, body: { data: 1, version } })).status).toBe(400);
    expect((await call('PUT', '/doc', { token, raw: 'null' })).status).toBe(400);
  });
});

describe('synced data', () => {
  it('starts empty, saves, and reads back', async () => {
    const { token } = await signUp();
    expect((await call('GET', '/doc', { token })).json).toMatchObject({ data: null, version: 0 });
    const put = await call('PUT', '/doc', { token, body: { data: { bills: [{ name: 'Rent' }] }, version: 0 } });
    expect(put.status).toBe(200);
    expect(put.json.version).toBe(1);
    expect((await call('GET', '/doc', { token })).json).toMatchObject({ data: { bills: [{ name: 'Rent' }] }, version: 1 });
  });

  it("won't let a device overwrite changes it hasn't seen", async () => {
    const { key, token: phone } = await signUp();
    const laptop = (await signIn(key)).json.token;
    await call('PUT', '/doc', { token: phone, body: { data: { from: 'phone' }, version: 0 } });
    const clash = await call('PUT', '/doc', { token: laptop, body: { data: { from: 'laptop' }, version: 0 } });
    expect(clash.status).toBe(409);
    expect(clash.json.current).toMatchObject({ data: { from: 'phone' }, version: 1 });
    // the laptop takes the newer copy, then saves on top of it
    expect((await call('PUT', '/doc', { token: laptop, body: { data: { from: 'laptop' }, version: 1 } })).json.version).toBe(2);
  });

  it("keeps each person's data separate", async () => {
    const a = await signUp();
    const b = await signUp();
    await call('PUT', '/doc', { token: a.token, body: { data: { who: 'a' }, version: 0 } });
    expect((await call('GET', '/doc', { token: b.token })).json.data).toBeNull();
  });

  it('needs a session', async () => {
    expect((await call('GET', '/doc')).status).toBe(401);
    expect((await call('GET', '/doc', { token: 'made-up' })).status).toBe(401);
  });

  it('turns away oversized and malformed saves', async () => {
    const { token } = await signUp();
    expect((await call('PUT', '/doc', { token, raw: JSON.stringify({ data: 'x'.repeat(1_100_000), version: 0 }) })).status).toBe(413);
    expect((await call('PUT', '/doc', { token, raw: '{nope' })).status).toBe(400);
    expect((await call('PUT', '/doc', { token, body: { data: 1 } })).status).toBe(400);
  });
});

describe('browser rules', () => {
  it('exports only the handler (the runtime refuses to start a Worker that exports anything else)', () => {
    expect(Object.keys(worker)).toEqual(['default']);
  });
  it('answers CORS preflight for the app only', async () => {
    const pre = await exports.default.fetch('https://cloud.test/doc', { method: 'OPTIONS', headers: { Origin: ORIGIN } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect((await call('GET', '/doc', { origin: 'https://evil.example' })).status).toBe(403);
  });
  it('404s anything else', async () => {
    expect((await call('GET', '/nope')).status).toBe(404);
  });
});
