import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { DemoConnection } from './lib/demo';
import { byArea, domainOf, isOn, kindOf, matches, nameOf, stateText, tapAction, unavailable } from './lib/entities';
import { HassConnection, urls, type Connection, type HassEntity } from './lib/ha';

interface Saved {
  url: string;
  token: string;
  demo: boolean;
  favourites: string[];
  hideSensors: boolean;
}
const KEY = 'home-panel.v1';
const loadSaved = (): Saved => ({ url: '', token: '', demo: false, favourites: [], hideSensors: false, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') });
const btn = 'h-11 rounded-lg px-4 font-medium';
const primary = `${btn} bg-accent text-paper font-semibold`;
const ghost = `${btn} border border-line hover:border-accent`;

export function App() {
  const [saved, setSaved] = useState<Saved>(loadSaved);
  useEffect(() => localStorage.setItem(KEY, JSON.stringify(saved)), [saved]);
  const conn = useMemo<Connection | null>(() => (saved.demo ? new DemoConnection() : saved.url && saved.token ? new HassConnection(saved.url, saved.token) : null), [saved.demo, saved.url, saved.token]);
  useEffect(() => () => conn?.close(), [conn]);
  if (!conn) return <Connect onConnect={(url, token) => setSaved((s) => ({ ...s, url, token, demo: false }))} onDemo={() => setSaved((s) => ({ ...s, demo: true }))} />;
  return <Dashboard conn={conn} saved={saved} setSaved={setSaved} onDisconnect={() => setSaved((s) => ({ ...s, token: '', demo: false }))} />;
}

function Connect({ onConnect, onDemo }: { onConnect: (url: string, token: string) => void; onDemo: () => void }) {
  const [url, setUrl] = useState(() => loadSaved().url || 'http://homeassistant.local:8123');
  const [token, setToken] = useState('');
  const [err, setErr] = useState('');
  const mixed = location.protocol === 'https:' && /^http:/i.test(url.trim());
  return (
    <main className="mx-auto grid min-h-dvh max-w-xl content-center px-4 py-10">
      <h1 className="text-3xl font-bold tracking-tight">Home Panel</h1>
      <p className="mt-1 text-muted">A fast, tidy dashboard for your Home Assistant, on phones, tablets and the TV.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          try {
            urls(url);
          } catch {
            return setErr("That address doesn't look right.");
          }
          if (token.trim().length < 20) return setErr('Paste the whole long-lived access token.');
          onConnect(url.trim(), token.trim());
        }}
        className="mt-6 space-y-4 rounded-2xl border border-line bg-card p-6"
      >
        <label className="block text-sm font-medium">
          Home Assistant address
          <input value={url} onChange={(e) => setUrl(e.target.value)} className="mt-1 h-11 w-full rounded-lg border border-line bg-paper px-3" autoComplete="url" />
        </label>
        {mixed && <p className="text-sm text-late">This page is on https, so the browser won't let it connect to an http address. Use your https address (Nabu Casa or your own), or open Home Panel over http on your network.</p>}
        <label className="block text-sm font-medium">
          Long-lived access token
          <input value={token} onChange={(e) => setToken(e.target.value)} type="password" className="mt-1 h-11 w-full rounded-lg border border-line bg-paper px-3 font-mono" autoComplete="off" />
        </label>
        <p className="text-sm text-muted">In Home Assistant: your profile → Security → Long-lived access tokens → Create token. It's kept only in this browser and sent only to your Home Assistant.</p>
        {err && <p className="text-sm text-late">{err}</p>}
        <div className="flex flex-wrap gap-2">
          <button className={primary}>Connect</button>
          <button type="button" onClick={onDemo} className={ghost}>
            Try the demo house
          </button>
        </div>
      </form>
    </main>
  );
}

function useConn(conn: Connection) {
  const [, force] = useState(0);
  useEffect(() => conn.subscribe(() => force((n) => n + 1)), [conn]);
  return conn;
}

function useClock() {
  return useSyncExternalStore(
    (fn) => {
      const id = setInterval(fn, 1000);
      return () => clearInterval(id);
    },
    () => Math.floor(Date.now() / 30_000),
  );
}

function Dashboard({ conn: c, saved, setSaved, onDisconnect }: { conn: Connection; saved: Saved; setSaved: (fn: (s: Saved) => Saved) => void; onDisconnect: () => void }) {
  const conn = useConn(c);
  useClock();
  const [q, setQ] = useState('');
  const [area, setArea] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [tv, setTv] = useState(false);
  const [toast, setToast] = useState('');
  const groups = byArea(conn.states, conn.registry, { hideSensors: saved.hideSensors });
  const favs = saved.favourites.map((id) => conn.states.get(id)).filter((x): x is HassEntity => !!x);
  const weather = [...conn.states.values()].find((s) => domainOf(s.entity_id) === 'weather');
  const people = [...conn.states.values()].filter((s) => domainOf(s.entity_id) === 'person');
  const now = new Date();
  const run = async (domain: string, service: string, data: Record<string, unknown>) => {
    try {
      await conn.call(domain, service, data);
    } catch (e) {
      setToast((e as Error).message);
      setTimeout(() => setToast(''), 4000);
    }
  };
  const tap = (e: HassEntity) => {
    const a = tapAction(e);
    if (!a || unavailable(e)) return setOpen(e.entity_id);
    const risky = kindOf(e.entity_id) === 'lock' || (domainOf(e.entity_id) === 'cover' && ['garage', 'gate', 'door'].includes(String(e.attributes.device_class)));
    if (risky && !confirm(`${a.service.replace('_cover', '').replace('_', ' ')} ${nameOf(e)}?`)) return;
    void run(a.domain, a.service, a.data);
  };
  useEffect(() => {
    if (!tv) return;
    const exit = () => !document.fullscreenElement && setTv(false);
    document.addEventListener('fullscreenchange', exit);
    return () => document.removeEventListener('fullscreenchange', exit);
  }, [tv]);
  const tile = (e: HassEntity) => <Tile key={e.entity_id} e={e} tv={tv} onTap={() => tap(e)} onMore={() => setOpen(e.entity_id)} fav={saved.favourites.includes(e.entity_id)} />;
  const shown = groups.map(([name, list]) => [name, list.filter((e) => matches(e, q))] as const).filter(([name, list]) => list.length && (!area || area === name));

  return (
    <div className={`mx-auto px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-16 sm:px-6 ${tv ? 'max-w-none cursor-none text-lg lg:px-12' : 'max-w-7xl'}`}>
      <header className="flex flex-wrap items-end justify-between gap-4 py-4">
        <div>
          <p className={`font-semibold tracking-tight ${tv ? 'text-6xl' : 'text-4xl'}`}>{now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</p>
          <p className="text-muted">{now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {weather && (
            <div className="text-right">
              <p className="text-2xl font-semibold">
                {String(weather.attributes.temperature)}
                {String(weather.attributes.temperature_unit ?? '°')}
              </p>
              <p className="text-sm text-muted">{weather.state.replace('partlycloudy', 'partly cloudy').replace('-', ' ')}</p>
            </div>
          )}
          {people.length > 0 && (
            <ul className="flex gap-1">
              {people.map((p) => (
                <li key={p.entity_id} className={`rounded-full px-3 py-1 text-sm ${p.state === 'home' ? 'bg-accent-soft text-accent' : 'bg-card text-muted'}`} title={p.state === 'home' ? 'Home' : p.state === 'not_home' ? 'Away' : p.state}>
                  {nameOf(p)}
                </li>
              ))}
            </ul>
          )}
        </div>
      </header>

      {conn.status !== 'connected' && (
        <div className={`mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl p-4 ${conn.status === 'auth_failed' ? 'bg-late-soft' : 'bg-card'}`}>
          <p>{conn.status === 'connecting' ? 'Connecting to Home Assistant…' : conn.status === 'auth_failed' ? `${conn.error} Make a new token and connect again.` : conn.error}</p>
          {conn.status !== 'connecting' && (
            <button onClick={onDisconnect} className={ghost}>
              Change address or token
            </button>
          )}
        </div>
      )}

      {!tv && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a device" className="h-10 w-full rounded-lg border border-line bg-card px-3 sm:w-64" />
          <div className="flex flex-wrap gap-1">
            {[null, ...groups.map(([n]) => n)].map((n) => (
              <button key={n ?? 'all'} onClick={() => setArea(n)} className={`h-10 rounded-full px-3 text-sm ${area === n ? 'bg-accent text-paper' : 'border border-line'}`}>
                {n ?? 'Everywhere'}
              </button>
            ))}
          </div>
          <div className="ml-auto flex gap-2">
            <button onClick={() => setSaved((s) => ({ ...s, hideSensors: !s.hideSensors }))} className="h-10 rounded-lg border border-line px-3 text-sm">
              {saved.hideSensors ? 'Show sensors' : 'Hide sensors'}
            </button>
            <button
              onClick={() => {
                setTv(true);
                void document.documentElement.requestFullscreen?.().catch(() => undefined);
              }}
              className="h-10 rounded-lg border border-line px-3 text-sm"
            >
              Wall mode
            </button>
            <button onClick={onDisconnect} className="h-10 rounded-lg px-3 text-sm text-muted hover:text-ink">
              {saved.demo ? 'Leave demo' : 'Disconnect'}
            </button>
          </div>
        </div>
      )}

      {favs.length > 0 && !q && !area && (
        <section className="mb-6">
          <h2 className="mb-2 text-sm font-semibold tracking-wide text-muted uppercase">Favourites</h2>
          <Grid tv={tv}>{favs.map(tile)}</Grid>
        </section>
      )}
      {shown.map(([name, list]) => (
        <section key={name} className="mb-6">
          <h2 className="mb-2 text-sm font-semibold tracking-wide text-muted uppercase">{name}</h2>
          <Grid tv={tv}>{list.map(tile)}</Grid>
        </section>
      ))}
      {conn.status === 'connected' && shown.length === 0 && <p className="text-muted">{q ? `Nothing called “${q}”.` : 'No devices to show.'}</p>}
      {tv && (
        <button onClick={() => (document.fullscreenElement ? void document.exitFullscreen() : setTv(false))} className="fixed right-4 bottom-4 rounded-full bg-card/80 px-4 py-2 text-sm text-muted">
          Exit wall mode
        </button>
      )}
      {toast && <div className="fixed inset-x-4 bottom-4 mx-auto max-w-md rounded-xl bg-ink p-4 text-paper shadow-lg">{toast}</div>}
      <Details
        e={open ? (conn.states.get(open) ?? null) : null}
        conn={conn}
        run={run}
        fav={!!open && saved.favourites.includes(open)}
        onFav={() => open && setSaved((s) => ({ ...s, favourites: s.favourites.includes(open) ? s.favourites.filter((x) => x !== open) : [...s.favourites, open] }))}
        onClose={() => setOpen(null)}
      />
    </div>
  );
}

function Grid({ tv, children }: { tv: boolean; children: React.ReactNode }) {
  return <ul className={`grid gap-3 ${tv ? 'grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]'}`}>{children}</ul>;
}

function Tile({ e, tv, onTap, onMore, fav }: { e: HassEntity; tv: boolean; onTap: () => void; onMore: () => void; fav: boolean }) {
  const on = isOn(e) && !['sensor', 'binary'].includes(kindOf(e.entity_id)!);
  const alert = kindOf(e.entity_id) === 'binary' && e.state === 'on';
  const press = useRef<ReturnType<typeof setTimeout> | null>(null);
  const long = useRef(false);
  return (
    <li className="relative">
      <button
        onClick={() => (long.current ? (long.current = false) : onTap())}
        onContextMenu={(ev) => {
          ev.preventDefault();
          onMore();
        }}
        onPointerDown={() => {
          long.current = false;
          press.current = setTimeout(() => {
            long.current = true;
            onMore();
          }, 550);
        }}
        onPointerUp={() => press.current && clearTimeout(press.current)}
        onPointerLeave={() => press.current && clearTimeout(press.current)}
        className={`flex h-full w-full flex-col items-start rounded-xl border p-4 text-left transition-colors select-none ${tv ? 'min-h-32' : 'min-h-24'} ${
          unavailable(e) ? 'border-dashed border-line opacity-60' : on ? 'border-accent bg-accent-soft' : alert ? 'border-late bg-late-soft' : 'border-line bg-card hover:border-accent'
        }`}
      >
        <span className={`font-medium ${tv ? 'text-xl' : ''}`}>
          {nameOf(e)}
          {fav && <span className="sr-only"> (favourite)</span>}
        </span>
        <span className={`mt-auto pt-2 text-sm ${on ? 'text-accent' : alert ? 'text-late' : 'text-muted'} ${tv ? 'text-base' : ''}`}>{stateText(e)}</span>
      </button>
      <button onClick={onMore} className="absolute top-2 right-2 rounded-md px-2 text-muted hover:text-ink" aria-label={`More for ${nameOf(e)}`}>
        ⋯
      </button>
    </li>
  );
}

function Details({ e, conn, run, fav, onFav, onClose }: { e: HassEntity | null; conn: Connection; run: (d: string, s: string, data: Record<string, unknown>) => Promise<void>; fav: boolean; onFav: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (e && d && !d.open) d.showModal();
    if (!e && d?.open) d.close();
  }, [e]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!e || kindOf(e.entity_id) !== 'camera') return;
    const id = setInterval(() => setTick((n) => n + 1), 10_000);
    return () => clearInterval(id);
  }, [e]);
  const a = e?.attributes ?? {};
  const id = e?.entity_id ?? '';
  const kind = e ? kindOf(id) : null;
  return (
    <dialog ref={ref} onClose={onClose} className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-line bg-card p-0 text-ink">
      {e && (
        <div className="space-y-5 p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold">{nameOf(e)}</h2>
              <p className="text-muted">{stateText(e)}</p>
            </div>
            <button onClick={onClose} className="px-2 text-muted hover:text-ink" aria-label="Close">
              ✕
            </button>
          </div>
          {kind === 'light' && (
            <div className="space-y-3">
              <button onClick={() => run('light', 'toggle', { entity_id: id })} className={primary}>
                Turn {e.state === 'on' ? 'off' : 'on'}
              </button>
              {Array.isArray(a.supported_color_modes) && !(a.supported_color_modes as string[]).every((m) => m === 'onoff') && (
                <label className="block text-sm font-medium">
                  Brightness
                  <input
                    type="range"
                    min={1}
                    max={100}
                    defaultValue={typeof a.brightness === 'number' ? Math.round((a.brightness / 255) * 100) : 100}
                    onChange={(ev) => run('light', 'turn_on', { entity_id: id, brightness: Math.round((Number(ev.target.value) / 100) * 255) })}
                    className="mt-2 w-full accent-[var(--color-accent)]"
                  />
                </label>
              )}
            </div>
          )}
          {kind === 'climate' && (
            <div className="space-y-3">
              <div className="flex items-center justify-center gap-6">
                <button onClick={() => run('climate', 'set_temperature', { entity_id: id, temperature: Number(a.temperature ?? 20) - Number(a.target_temp_step ?? 0.5) })} className="size-14 rounded-full border border-line text-2xl" aria-label="Cooler">
                  −
                </button>
                <span className="text-4xl font-semibold">{String(a.temperature ?? '—')}°</span>
                <button onClick={() => run('climate', 'set_temperature', { entity_id: id, temperature: Number(a.temperature ?? 20) + Number(a.target_temp_step ?? 0.5) })} className="size-14 rounded-full border border-line text-2xl" aria-label="Warmer">
                  +
                </button>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {((a.hvac_modes as string[] | undefined) ?? ['off', 'heat', 'cool', 'auto']).map((m) => (
                  <button key={m} onClick={() => run('climate', 'set_hvac_mode', { entity_id: id, hvac_mode: m })} className={`h-10 rounded-full px-4 text-sm ${e.state === m ? 'bg-accent text-paper' : 'border border-line'}`}>
                    {m.replace('_', ' ')}
                  </button>
                ))}
              </div>
            </div>
          )}
          {kind === 'cover' && (
            <div className="grid grid-cols-3 gap-2">
              {(['open_cover', 'stop_cover', 'close_cover'] as const).map((s) => (
                <button key={s} onClick={() => run('cover', s, { entity_id: id })} className={ghost}>
                  {s.split('_')[0]}
                </button>
              ))}
            </div>
          )}
          {kind === 'media' && (
            <div className="space-y-3">
              <div className="flex justify-center gap-2">
                <button onClick={() => run('media_player', 'media_previous_track', { entity_id: id })} className={ghost} aria-label="Previous">
                  ⏮
                </button>
                <button onClick={() => run('media_player', 'media_play_pause', { entity_id: id })} className={primary}>
                  {e.state === 'playing' ? 'Pause' : 'Play'}
                </button>
                <button onClick={() => run('media_player', 'media_next_track', { entity_id: id })} className={ghost} aria-label="Next">
                  ⏭
                </button>
              </div>
              {typeof a.volume_level === 'number' && (
                <label className="block text-sm font-medium">
                  Volume
                  <input type="range" min={0} max={100} defaultValue={Math.round(a.volume_level * 100)} onChange={(ev) => run('media_player', 'volume_set', { entity_id: id, volume_level: Number(ev.target.value) / 100 })} className="mt-2 w-full accent-[var(--color-accent)]" />
                </label>
              )}
            </div>
          )}
          {kind === 'lock' && (
            <button onClick={() => run('lock', e.state === 'locked' ? 'unlock' : 'lock', { entity_id: id })} className={primary}>
              {e.state === 'locked' ? 'Unlock' : 'Lock'}
            </button>
          )}
          {(kind === 'toggle' || kind === 'run') && (
            <button onClick={() => tapAction(e) && run(tapAction(e)!.domain, tapAction(e)!.service, tapAction(e)!.data)} className={primary}>
              {kind === 'run' ? 'Run' : `Turn ${e.state === 'on' ? 'off' : 'on'}`}
            </button>
          )}
          {kind === 'camera' && typeof a.entity_picture === 'string' && <img src={`${conn.base}${a.entity_picture}${a.entity_picture.includes('?') ? '&' : '?'}t=${tick}`} alt={nameOf(e)} className="w-full rounded-lg" />}
          <div className="flex items-center justify-between border-t border-line pt-4 text-sm">
            <span className="text-muted">
              {id} · changed {new Date(e.last_changed).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
            </span>
            <button onClick={onFav} className="font-medium text-accent">
              {fav ? 'Remove from favourites' : 'Add to favourites'}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
