/**
 * The account panel for cloud sync: a small "Sync" button that opens passkey sign-up / sign-in.
 * Only loaded when the app is built with VITE_CLOUD_URL (see main.tsx and docs/CLOUD.md).
 */
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { APP_TITLE, SESSION_KEY, SYNC_KEYS, TRANSFORM } from './config';
import { CloudError, Sync } from './sync';

const sync = new Sync({ url: import.meta.env.VITE_CLOUD_URL as string, keys: SYNC_KEYS, storage: localStorage, fetch: (...a) => fetch(...a), sessionKey: SESSION_KEY, reload: () => location.reload(), transform: TRANSFORM });

function Panel() {
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [signedIn, setSignedIn] = useState(!!sync.session);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) d.showModal();
    if (!open && d?.open) d.close();
  }, [open]);

  // Push changes a few seconds after they happen; check for other devices' changes on return.
  useEffect(() => {
    if (!signedIn) return;
    const tick = async () => {
      try {
        const r = await sync.push();
        if (r === 'saved') setState('saved');
        if (r === 'signed-out') setSignedIn(false);
      } catch (e) {
        setState('error');
        if (e instanceof CloudError && e.status === 401) setSignedIn(false);
      }
    };
    const id = setInterval(tick, 4000);
    const back = () => {
      if (document.visibilityState === 'visible') void sync.pull().catch(() => setState('error'));
      else void tick();
    };
    document.addEventListener('visibilitychange', back);
    void sync.pull().catch(() => setState('error'));
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', back);
    };
  }, [signedIn]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg('');
    try {
      await fn();
    } catch (e) {
      const name = (e as Error).name;
      setMsg(name === 'NotAllowedError' ? 'Cancelled.' : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const finish = async (auth: { token: string; userId: string }) => {
    const r = await sync.start(auth, () => confirm(`Your ${APP_TITLE} account already has data saved. Replace what's on this device with it?`));
    setSignedIn(!!sync.session);
    setMsg(r === 'uploaded' ? "Signed in. This device's data is now saved to your account." : r === 'same' ? 'Signed in. Everything matches.' : r === 'cancelled' ? 'Nothing changed.' : '');
  };
  const signUp = () =>
    run(async () => {
      const { challengeId, options } = await sync.api<{ challengeId: string; options: Parameters<typeof startRegistration>[0]['optionsJSON'] }>('POST', '/auth/register/options', {});
      const response = await startRegistration({ optionsJSON: options });
      await finish(await sync.api('POST', '/auth/register/verify', { challengeId, response }));
    });
  const signIn = () =>
    run(async () => {
      const { challengeId, options } = await sync.api<{ challengeId: string; options: Parameters<typeof startAuthentication>[0]['optionsJSON'] }>('POST', '/auth/login/options', {});
      const response = await startAuthentication({ optionsJSON: options });
      await finish(await sync.api('POST', '/auth/login/verify', { challengeId, response }));
    });

  const btn = 'h-11 rounded-lg px-4 font-medium';
  return (
    <>
      <button onClick={() => setOpen(true)} className="fixed right-3 bottom-20 z-20 h-9 rounded-full border border-line bg-card px-3 text-sm shadow sm:bottom-4" aria-label="Sync and account">
        {signedIn ? (state === 'error' ? 'Sync: offline' : 'Synced') : 'Sync'}
      </button>
      <dialog ref={ref} onClose={() => setOpen(false)} className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-2xl border border-line bg-card p-0 text-ink">
        <div className="space-y-4 p-5">
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-lg font-semibold">{signedIn ? 'Your account' : 'Sync across devices'}</h2>
            <button onClick={() => setOpen(false)} className="px-2 text-muted" aria-label="Close">
              ✕
            </button>
          </div>
          {!browserSupportsWebAuthn() ? (
            <p className="text-muted">This browser doesn't support passkeys. Your data stays on this device.</p>
          ) : signedIn ? (
            <>
              <p className="text-muted">Changes on this device are saved to your account and show up on your other devices.</p>
              <div className="flex flex-wrap gap-2">
                <button disabled={busy} onClick={() => run(async () => (await sync.signOut(), setSignedIn(false)))} className={`${btn} border border-line`}>
                  Sign out on this device
                </button>
                <button
                  disabled={busy}
                  onClick={() => confirm('Delete your account and the copy saved in it? Data on this device stays.') && run(async () => (await sync.deleteAccount(), setSignedIn(false), setMsg('Account deleted.')))}
                  className={`${btn} text-late`}
                >
                  Delete account
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="text-muted">Without an account, {APP_TITLE} keeps everything in this browser. With one, it's also saved to your account so your other devices can use it. Passkeys only: no password or email.</p>
              <div className="flex flex-wrap gap-2">
                <button disabled={busy} onClick={signIn} className={`${btn} bg-accent font-semibold text-paper`}>
                  Sign in with a passkey
                </button>
                <button disabled={busy} onClick={signUp} className={`${btn} border border-line`}>
                  Create an account
                </button>
              </div>
            </>
          )}
          {msg && <p className="text-sm">{msg}</p>}
        </div>
      </dialog>
    </>
  );
}

export function mount() {
  const el = document.createElement('div');
  document.body.append(el);
  createRoot(el).render(<Panel />);
}
