/**
 * Cloud sync for Home Panel: passkey accounts and one saved copy of the app's data per person.
 *
 *   POST /auth/register/options   start creating an account (returns passkey options + challengeId)
 *   POST /auth/register/verify    finish: stores the passkey, returns a session token
 *   POST /auth/login/options      start signing in (any passkey saved for this site)
 *   POST /auth/login/verify       finish: returns a session token
 *   GET  /auth/me                 who the token belongs to
 *   POST /auth/logout             end this session
 *   DELETE /account               delete the account, its passkeys and its data
 *   GET  /doc                     { data, version } (data null if nothing saved yet)
 *   PUT  /doc                     { data, version } where version is the one you last saw;
 *                                 409 with the server's copy if someone else saved first
 *
 * Sessions are bearer tokens (the app is on github.io and this Worker on another domain, so cookies
 * would be third-party and blocked by browsers). Only a SHA-256 of each token is stored.
 */
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';

export interface Env {
  DB: D1Database;
  RP_ID: string;
  RP_NAME: string;
  ALLOWED_ORIGIN: string;
  /** Sign-in attempts per address (wrangler.toml). Without it nothing is limited. */
  AUTH_LIMIT?: RateLimit;
}

const CHALLENGE_MS = 5 * 60_000;
const SESSION_MS = 30 * 24 * 60 * 60_000;
// Not exported: a Worker module may only export handlers, or the runtime refuses to start it.
const MAX_DOC_BYTES = 1_000_000;
const MAX_AUTH_BYTES = 64_000; // a passkey response is a few KB

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: unknown,
  ) {
    super(message);
  }
}

const cors = (env: Env) => ({
  'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN,
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
  Vary: 'Origin',
});

const json = (env: Env, body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...cors(env) } });

const randomId = (bytes = 16) => isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(bytes)));

async function sha256(text: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return isoBase64URL.fromBuffer(new Uint8Array(d));
}

/** Read the body as text, stopping as soon as it passes `max` bytes. */
async function readText(req: Request, max: number, tooBig: string) {
  if (Number(req.headers.get('Content-Length')) > max) throw new HttpError(413, tooBig);
  if (!req.body) return '';
  const reader = (req.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, tooBig);
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** The body of a sign-in request: { challengeId, response }, where response is what the passkey produced. */
async function authBody<R extends { id: string }>(req: Request): Promise<{ challengeId: string; response: R }> {
  let parsed;
  try {
    parsed = JSON.parse(await readText(req, MAX_AUTH_BYTES, 'That sign-in is too big.'));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, 'Expected a JSON body.');
  }
  if (typeof parsed?.challengeId !== 'string') throw new HttpError(400, 'Missing challengeId.');
  if (typeof parsed.response?.id !== 'string') throw new HttpError(400, 'Missing passkey response.');
  return parsed;
}

/** Sign-in needs no account, so limit how often one address can try. */
async function limitSignIns(env: Env, req: Request) {
  const ip = req.headers.get('CF-Connecting-IP');
  if (!env.AUTH_LIMIT || !ip) return;
  // One home or phone gets a whole IPv6 /64, so count that as one address.
  const key = ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
  if (!(await env.AUTH_LIMIT.limit({ key })).success) throw new HttpError(429, 'Too many tries. Wait a minute and try again.');
}

/** Take a challenge out of the table (single use), if it hasn't expired. */
async function takeChallenge(env: Env, id: string) {
  const row = await env.DB.prepare('DELETE FROM challenges WHERE id = ? RETURNING challenge, user_id, expires_at').bind(id).first<{ challenge: string; user_id: string | null; expires_at: number }>();
  if (!row || row.expires_at < Date.now()) throw new HttpError(400, 'That sign-in attempt expired. Try again.');
  return row;
}

/** Store a challenge, clearing out expired ones so abandoned sign-ins can't pile up without a cron trigger. */
async function saveChallenge(env: Env, challenge: string, userId: string | null) {
  const id = randomId();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM challenges WHERE expires_at < ?').bind(now),
    env.DB.prepare('INSERT INTO challenges (id, challenge, user_id, expires_at) VALUES (?, ?, ?, ?)').bind(id, challenge, userId, now + CHALLENGE_MS),
  ]);
  return id;
}

async function newSession(env: Env, userId: string) {
  const token = randomId(32);
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256(token), userId, Date.now() + SESSION_MS)
    .run();
  return token;
}

async function signedIn(env: Env, req: Request): Promise<{ userId: string; tokenHash: string }> {
  const token = req.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!token) throw new HttpError(401, 'Not signed in.');
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?').bind(tokenHash).first<{ user_id: string; expires_at: number }>();
  if (!row || row.expires_at < Date.now()) throw new HttpError(401, 'Signed out. Sign in again.');
  return { userId: row.user_id, tokenHash };
}

async function route(req: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(req.url);
  const at = `${req.method} ${pathname}`;
  const expected = { expectedOrigin: env.ALLOWED_ORIGIN, expectedRPID: env.RP_ID };

  if (req.method === 'POST' && /^\/auth\/(register|login)\//.test(pathname)) await limitSignIns(env, req);

  if (at === 'POST /auth/register/options') {
    const userId = randomId();
    const options = await generateRegistrationOptions({
      rpName: env.RP_NAME,
      rpID: env.RP_ID,
      userID: isoBase64URL.toBuffer(userId),
      // No email or name is collected; this is just what the passkey manager shows.
      userName: `${env.RP_NAME} account`,
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    const challengeId = await saveChallenge(env, options.challenge, userId);
    return json(env, { challengeId, options });
  }

  if (at === 'POST /auth/register/verify') {
    const { challengeId, response } = await authBody<RegistrationResponseJSON>(req);
    const ch = await takeChallenge(env, challengeId);
    if (!ch.user_id) throw new HttpError(400, 'That was not a sign-up.');
    let result;
    try {
      result = await verifyRegistrationResponse({ response, expectedChallenge: ch.challenge, ...expected });
    } catch (e) {
      throw new HttpError(400, `Passkey not accepted: ${(e as Error).message}`);
    }
    if (!result.verified) throw new HttpError(400, 'Passkey not accepted.');
    const c = result.registrationInfo.credential;
    if (await env.DB.prepare('SELECT 1 FROM credentials WHERE id = ?').bind(c.id).first()) throw new HttpError(400, 'That passkey already has an account. Sign in instead.');
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO users (id, created_at) VALUES (?, ?)').bind(ch.user_id, now),
      env.DB.prepare('INSERT INTO credentials (id, user_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(c.id, ch.user_id, isoBase64URL.fromBuffer(c.publicKey), c.counter, JSON.stringify(c.transports ?? []), now),
    ]);
    return json(env, { token: await newSession(env, ch.user_id), userId: ch.user_id });
  }

  if (at === 'POST /auth/login/options') {
    // Discoverable passkeys: the device offers whichever passkeys it has for this site.
    const options = await generateAuthenticationOptions({ rpID: env.RP_ID, userVerification: 'required' });
    const challengeId = await saveChallenge(env, options.challenge, null);
    return json(env, { challengeId, options });
  }

  if (at === 'POST /auth/login/verify') {
    const { challengeId, response } = await authBody<AuthenticationResponseJSON>(req);
    const ch = await takeChallenge(env, challengeId);
    const cred = await env.DB.prepare('SELECT id, user_id, public_key, counter, transports FROM credentials WHERE id = ?').bind(response.id).first<{ id: string; user_id: string; public_key: string; counter: number; transports: string | null }>();
    if (!cred) throw new HttpError(400, "That passkey isn't registered here. It may belong to another app on this site, or the account was deleted.");
    let result;
    try {
      result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: ch.challenge,
        ...expected,
        credential: { id: cred.id, publicKey: isoBase64URL.toBuffer(cred.public_key), counter: cred.counter, transports: JSON.parse(cred.transports ?? '[]') },
      });
    } catch (e) {
      throw new HttpError(400, `Passkey not accepted: ${(e as Error).message}`);
    }
    if (!result.verified) throw new HttpError(400, 'Passkey not accepted.');
    await env.DB.prepare('UPDATE credentials SET counter = ? WHERE id = ?').bind(result.authenticationInfo.newCounter, cred.id).run();
    return json(env, { token: await newSession(env, cred.user_id), userId: cred.user_id });
  }

  if (at === 'GET /auth/me') {
    const { userId } = await signedIn(env, req);
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM credentials WHERE user_id = ?').bind(userId).first<{ n: number }>();
    return json(env, { userId, passkeys: n?.n ?? 0 });
  }

  if (at === 'POST /auth/logout') {
    const { tokenHash } = await signedIn(env, req);
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    return json(env, { ok: true });
  }

  if (at === 'DELETE /account') {
    const { userId } = await signedIn(env, req);
    // explicit deletes rather than relying on PRAGMA foreign_keys
    await env.DB.batch(['docs', 'sessions', 'credentials'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(userId)).concat(env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId)));
    return json(env, { ok: true });
  }

  if (at === 'GET /doc') {
    const { userId } = await signedIn(env, req);
    const row = await env.DB.prepare('SELECT data, version, updated_at FROM docs WHERE user_id = ?').bind(userId).first<{ data: string; version: number; updated_at: number }>();
    return json(env, row ? { data: JSON.parse(row.data), version: row.version, updatedAt: row.updated_at } : { data: null, version: 0, updatedAt: null });
  }

  if (at === 'PUT /doc') {
    const { userId } = await signedIn(env, req);
    // Bytes, not characters: text in other scripts or emoji takes up to 4 bytes each.
    const raw = await readText(req, MAX_DOC_BYTES, 'Too much data to save in one go.');
    let parsed: { data?: unknown; version?: number };
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new HttpError(400, 'Expected a JSON body.');
    }
    if (parsed?.data === undefined || !Number.isInteger(parsed.version) || (parsed.version as number) < 0) throw new HttpError(400, 'Send { data, version }.');
    const now = Date.now();
    const version = parsed.version as number;
    const next = version + 1;
    const data = JSON.stringify(parsed.data);
    // Only write if nobody saved since the version this device last saw.
    const write =
      version === 0
        ? await env.DB.prepare('INSERT INTO docs (user_id, data, version, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(user_id) DO NOTHING').bind(userId, data, now).run()
        : await env.DB.prepare('UPDATE docs SET data = ?, version = ?, updated_at = ? WHERE user_id = ? AND version = ?').bind(data, next, now, userId, version).run();
    if (write.meta.changes === 1) return json(env, { version: next, updatedAt: now });
    const current = await env.DB.prepare('SELECT data, version, updated_at FROM docs WHERE user_id = ?').bind(userId).first<{ data: string; version: number; updated_at: number }>();
    throw new HttpError(409, 'Changed on another device.', { data: current ? JSON.parse(current.data) : null, version: current?.version ?? 0, updatedAt: current?.updated_at ?? null });
  }

  throw new HttpError(404, 'Not found.');
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env) });
    const origin = req.headers.get('Origin');
    if (origin && origin !== env.ALLOWED_ORIGIN) return new Response('Origin not allowed.', { status: 403 });
    try {
      return await route(req, env);
    } catch (e) {
      if (e instanceof HttpError) return json(env, { error: e.message, ...(e.body ? { current: e.body } : {}) }, e.status);
      console.error(e);
      return json(env, { error: 'Something went wrong.' }, 500);
    }
  },
  /** Daily tidy-up of expired challenges and sessions (needs a cron trigger, see docs/CLOUD.md). */
  async scheduled(_controller: ScheduledController, env: Env) {
    const now = Date.now();
    await env.DB.batch([env.DB.prepare('DELETE FROM challenges WHERE expires_at < ?').bind(now), env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now)]);
  },
} satisfies ExportedHandler<Env>;
