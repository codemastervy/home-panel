import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { DemoConnection } from './lib/demo';
import { byArea, confirmText, domainOf, isOn, kindOf, lightsOn, matches, nameOf, nudge, stateText, summary, tapAction, unavailable } from './lib/entities';
import { exposed, HassConnection, urls, type Connection, type HassEntity, type Point } from './lib/ha';
import { KEY, move, sessionToken, useSaved, type Saved } from './lib/store';

const btn = 'h-11 rounded-lg px-4 font-medium';
const primary = `${btn} bg-accent text-paper font-semibold`;
const ghost = `${btn} border border-line hover:border-accent`;

export function App() {
  const [saved, setSaved] = useSaved();
  const [session, setSession] = useState(sessionToken.get);
  const token = saved.token || session;
  const conn = useMemo<Connection | null>(() => (saved.demo ? new DemoConnection() : saved.url && token ? new HassConnection(saved.url, token) : null), [saved.demo, saved.url, token]);
  useEffect(() => () => conn?.close(), [conn]);
  const forget = () => {
    sessionToken.set('');
    setSession('');
    localStorage.removeItem(`${KEY}.damaged`); // could hold an old token
    setSaved((s) => ({ ...s, token: '', demo: false }));
  };
  if (!conn)
    return (
      <Connect
        saved={saved}
        onConnect={(url, t, remember) => {
          sessionToken.set(remember ? '' : t);
          setSession(remember ? '' : t);
          setSaved((s) => ({ ...s, url, token: remember ? t : '', remember, demo: false }));
        }}
        onDemo={() => setSaved((s) => ({ ...s, demo: true }))}
      />
    );
  return <Dashboard key={saved.demo ? 'demo' : saved.url} conn={conn} saved={saved} setSaved={setSaved} onDisconnect={forget} />;
}

function Connect({ saved, onConnect, onDemo }: { saved: Saved; onConnect: (url: string, token: string, remember: boolean) => void; onDemo: () => void }) {
  const [url, setUrl] = useState(saved.url || 'http://homeassistant.local:8123');
  const [token, setToken] = useState('');
  const [remember, setRemember] = useState(saved.remember);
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
          onConnect(url.trim(), token.trim(), remember);
        }}
        className="mt-6 space-y-4 rounded-2xl border border-line bg-card p-6"
      >
        <label className="block text-sm font-medium">
          Home Assistant address
          <input value={url} onChange={(e) => setUrl(e.target.value)} className="mt-1 h-11 w-full rounded-lg border border-line bg-paper px-3" autoComplete="url" />
        </label>
        {mixed && <p className="text-sm text-late">This page is on https, so the browser won't let it connect to an http address. Use your https address (Nabu Casa or your own), or open Home Panel over http on your network.</p>}
        {!mixed && exposed(url) && <p className="text-sm text-late">This address goes over the internet without encryption, so anyone in between could read your token and control your home. Use an https address.</p>}
        <label className="block text-sm font-medium">
          Long-lived access token
          <input value={token} onChange={(e) => setToken(e.target.value)} type="password" className="mt-1 h-11 w-full rounded-lg border border-line bg-paper px-3 font-mono" autoComplete="off" />
        </label>
        <p className="text-sm text-muted">In Home Assistant: your profile → Security → Long-lived access tokens → Create token. It's kept only in this browser and sent only to your Home Assistant.</p>
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="size-5 accent-[var(--color-accent)]" />
          Stay connected on this device (untick on a shared computer)
        </label>
        {err && (
          <p role="alert" className="text-sm text-late">
            {err}
          </p>
        )}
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
  useEffect(() => {
    // a busy home sends dozens of changes a second: redraw at most every 100 ms
    let timer: ReturnType<typeof setTimeout> | null = null;
    const draw = () => {
      timer = null;
      force((n) => n + 1);
    };
    const stop = conn.subscribe(() => (timer ??= setTimeout(draw, 100)));
    draw(); // anything that changed before we were listening
    return () => {
      stop();
      if (timer) clearTimeout(timer);
    };
  }, [conn]);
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

/** Keeps a wall tablet's screen on. The browser drops the lock whenever the page is hidden, so take it again. */
function useAwake(on: boolean) {
  useEffect(() => {
    if (!on || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let over = false;
    const take = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then(
        (l) => (over ? void l.release() : (lock = l)),
        () => undefined, // low battery: the browser says no
      );
    };
    take();
    document.addEventListener('visibilitychange', take);
    return () => {
      over = true;
      document.removeEventListener('visibilitychange', take);
      void lock?.release();
    };
  }, [on]);
}

function Dashboard({ conn: c, saved, setSaved, onDisconnect }: { conn: Connection; saved: Saved; setSaved: (fn: (s: Saved) => Saved) => void; onDisconnect: () => void }) {
  const conn = useConn(c);
  useClock();
  const [q, setQ] = useState('');
  const [area, setArea] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [tv, setTv] = useState(false);
  const [toast, setToast] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  useAwake(tv);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.target instanceof HTMLInputElement || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      search.current?.focus();
    };
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, []);
  const groups = byArea(conn.states, conn.registry, { hideSensors: saved.hideSensors, hidden: showHidden && !tv ? [] : saved.hidden });
  const notice = summary(conn.states, conn.registry, saved.hidden);
  const lit = lightsOn(groups.flatMap(([, l]) => l));
  const favs = saved.favourites.map((id) => conn.states.get(id)).filter((x): x is HassEntity => !!x);
  const weather = [...conn.states.values()].find((s) => domainOf(s.entity_id) === 'weather');
  const people = [...conn.states.values()].filter((s) => domainOf(s.entity_id) === 'person');
  const now = new Date();
  const run = async (domain: string, service: string, data: Record<string, unknown>) => {
    const e = typeof data.entity_id === 'string' ? conn.states.get(data.entity_id) : undefined;
    const ask = e && confirmText(e, service);
    if (ask && !confirm(ask)) return;
    try {
      await conn.call(domain, service, data);
    } catch (e) {
      setToast((e as Error).message);
    }
  };
  const tap = (e: HassEntity) => {
    const a = tapAction(e);
    if (!a || unavailable(e)) return setOpen(e.entity_id);
    void run(a.domain, a.service, a.data);
  };
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 5000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (!tv) return;
    const exit = () => !document.fullscreenElement && setTv(false);
    document.addEventListener('fullscreenchange', exit);
    return () => document.removeEventListener('fullscreenchange', exit);
  }, [tv]);
  const room = groups.some(([n]) => n === area) ? area : null; // a room can be renamed or emptied while it's picked
  const tile = (e: HassEntity) => <Tile key={e.entity_id} e={e} tv={tv} onTap={() => tap(e)} onMore={() => setOpen(e.entity_id)} fav={saved.favourites.includes(e.entity_id)} />;
  const shown = groups.map(([name, list]) => [name, list.filter((e) => matches(e, q))] as const).filter(([name, list]) => list.length && (!room || room === name));

  return (
    <div className={`mx-auto px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-16 sm:px-6 ${tv ? 'max-w-none cursor-none text-lg lg:px-12' : 'max-w-7xl'}`}>
      <header className="flex flex-wrap items-end justify-between gap-4 py-4">
        <div>
          <p className={`font-semibold tracking-tight ${tv ? 'text-6xl' : 'text-4xl'}`}>{now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</p>
          <p className="text-muted">{now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {typeof weather?.attributes.temperature === 'number' && (
            <div className="text-right">
              <p className="text-2xl font-semibold">
                {String(weather.attributes.temperature)}
                {String(weather.attributes.temperature_unit ?? '°')}
              </p>
              <p className="text-sm text-muted">{weather.state.replace('partlycloudy', 'partly cloudy').replace(/-/g, ' ')}</p>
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

      <Notices notice={notice} open={setOpen} lights={lit.length} onLightsOff={() => confirm(`Turn off ${lit.length === 1 ? 'the light' : `all ${lit.length} lights`}?`) && void run('light', 'turn_off', { entity_id: lit })} />

      {!tv && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <input ref={search} type="search" aria-label="Find a device" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a device" className="h-11 w-full rounded-lg border border-line bg-card px-3 sm:w-64" />
          <div className="flex flex-wrap gap-1">
            {[null, ...groups.map(([n]) => n)].map((n) => (
              <button key={n ?? 'all'} onClick={() => setArea(n)} aria-pressed={room === n} className={`h-11 rounded-full px-4 text-sm ${room === n ? 'bg-accent text-paper' : 'border border-line'}`}>
                {n ?? 'Everywhere'}
              </button>
            ))}
          </div>
          <div className="ml-auto flex flex-wrap gap-2">
            {saved.hidden.length > 0 && (
              <button onClick={() => setShowHidden(!showHidden)} aria-pressed={showHidden} className="h-11 rounded-lg border border-line px-3 text-sm">
                {showHidden ? 'Done with hidden' : `Show hidden (${saved.hidden.length})`}
              </button>
            )}
            <button onClick={() => setSaved((s) => ({ ...s, hideSensors: !s.hideSensors }))} className="h-11 rounded-lg border border-line px-3 text-sm">
              {saved.hideSensors ? 'Show sensors' : 'Hide sensors'}
            </button>
            <button
              onClick={() => {
                setTv(true);
                void document.documentElement.requestFullscreen?.().catch(() => undefined);
              }}
              className="h-11 rounded-lg border border-line px-3 text-sm"
            >
              Wall mode
            </button>
            <button onClick={onDisconnect} className="h-11 rounded-lg px-3 text-sm text-muted hover:text-ink">
              {saved.demo ? 'Leave demo' : 'Disconnect'}
            </button>
          </div>
        </div>
      )}

      {favs.length > 0 && !q && !room && (
        <section className="mb-6">
          <h2 className="mb-2 text-sm font-semibold tracking-wide text-muted uppercase">Favourites</h2>
          <Grid tv={tv}>{favs.map(tile)}</Grid>
        </section>
      )}
      {shown.map(([name, list]) => (
        <section key={name} className="mb-6">
          <div className="flex min-h-11 items-center justify-between gap-3">
            <h2 className="text-sm font-semibold tracking-wide text-muted uppercase">{name}</h2>
            {lightsOn(list).length > 0 && !q && (
              <button onClick={() => void run('light', 'turn_off', { entity_id: lightsOn(list) })} className="h-11 rounded-lg px-3 text-sm font-medium text-accent">
                Lights off
              </button>
            )}
          </div>
          <Grid tv={tv}>{list.map(tile)}</Grid>
        </section>
      ))}
      {conn.status === 'connected' && shown.length === 0 && <p className="text-muted">{q ? `Nothing called “${q}”.` : 'No devices to show.'}</p>}
      {tv && (
        <button onClick={() => (document.fullscreenElement ? void document.exitFullscreen() : setTv(false))} className="fixed right-4 bottom-4 rounded-full bg-card/80 px-4 py-2 text-sm text-muted">
          Exit wall mode
        </button>
      )}
      <div role="status" className="pointer-events-none fixed inset-x-4 bottom-4 z-20 mx-auto max-w-md">
        {toast && <div className="rounded-xl bg-ink p-4 text-paper shadow-lg">{toast}</div>}
      </div>
      <Details
        e={open ? (conn.states.get(open) ?? null) : null}
        conn={conn}
        run={run}
        fav={!!open && saved.favourites.includes(open)}
        onFav={() => open && setSaved((s) => ({ ...s, favourites: s.favourites.includes(open) ? s.favourites.filter((x) => x !== open) : [...s.favourites, open] }))}
        onMove={open && saved.favourites.includes(open) && saved.favourites.length > 1 ? (dir) => setSaved((s) => ({ ...s, favourites: move(s.favourites, open, dir) })) : undefined}
        hidden={!!open && saved.hidden.includes(open)}
        onHide={() => {
          if (open) setSaved((s) => ({ ...s, hidden: s.hidden.includes(open) ? s.hidden.filter((x) => x !== open) : [...s.hidden, open] }));
          setOpen(null);
        }}
        onClose={() => setOpen(null)}
      />
    </div>
  );
}

function Notices({ notice, open, lights, onLightsOff }: { notice: ReturnType<typeof summary>; open: (id: string) => void; lights: number; onLightsOff: () => void }) {
  const chip = (e: HassEntity, text: string, bad = false) => (
    <li key={e.entity_id}>
      <button onClick={() => open(e.entity_id)} className={`min-h-11 rounded-full px-4 text-left text-sm font-medium ${bad ? 'bg-late text-paper' : 'bg-late-soft text-late'}`}>
        {text}
      </button>
    </li>
  );
  const list = [
    ...notice.alarms.map((e) => chip(e, `${nameOf(e)}: ${stateText(e)}`, true)),
    ...notice.unlocked.map((e) => chip(e, `${nameOf(e)}: ${stateText(e)}`)),
    ...notice.open.map((e) => chip(e, `${nameOf(e)}: ${stateText(e)}`)),
    ...notice.lowBattery.map((e) => chip(e, `${nameOf(e).replace(/ battery$/i, '')} battery ${kindOf(e.entity_id) === 'sensor' ? stateText(e) : 'low'}`)),
  ];
  if (!list.length && !lights) return null;
  return (
    <ul className="mb-4 flex flex-wrap gap-2" aria-label="Worth knowing">
      {list}
      {lights > 0 && (
        <li>
          <button onClick={onLightsOff} className="min-h-11 rounded-full border border-line px-4 text-sm font-medium">
            {lights} light{lights === 1 ? '' : 's'} on · turn off
          </button>
        </li>
      )}
    </ul>
  );
}

/** A slider that follows Home Assistant, but sends only where it comes to rest instead of every step on the way. */
function Slide({ label, value, min, max, step = 1, show, onSet }: { label: string; value: number; min: number; max: number; step?: number; show: (n: number) => string; onSet: (n: number) => void }) {
  const [mine, setMine] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => setMine(null), [value]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const now = mine ?? value;
  return (
    <label className="block text-sm font-medium">
      <span className="flex justify-between">
        {label} <span className="text-muted">{show(now)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={now}
        aria-valuetext={show(now)}
        onChange={(ev) => {
          const n = Number(ev.target.value);
          setMine(n);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => onSet(n), 250);
        }}
        className="h-11 w-full accent-[var(--color-accent)]"
      />
    </label>
  );
}

function History({ e, conn }: { e: HassEntity; conn: Connection }) {
  const [hours, setHours] = useState(24);
  const [points, setPoints] = useState<Point[] | null>(null);
  const id = e.entity_id;
  useEffect(() => {
    let over = false;
    setPoints(null);
    conn.history(id, hours).then(
      (p) => !over && setPoints(p),
      () => !over && setPoints([]),
    );
    return () => void (over = true);
  }, [conn, id, hours]);
  const values = points?.map((p) => p.value) ?? [];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const unit = e.attributes.unit_of_measurement ? ` ${e.attributes.unit_of_measurement}` : '';
  const round = (n: number) => `${Math.round(n * 10) / 10}${unit}`;
  const from = Date.now() - hours * 3_600_000;
  const xy = points?.map((p) => `${(Math.max(0, (p.at - from) / (hours * 3_600_000)) * 100).toFixed(2)},${(hi === lo ? 20 : 38 - ((p.value - lo) / (hi - lo)) * 36).toFixed(2)}`);
  return (
    <div>
      <div className="flex gap-1">
        {[24, 168].map((h) => (
          <button key={h} onClick={() => setHours(h)} aria-pressed={hours === h} className={`h-11 rounded-lg px-3 text-sm ${hours === h ? 'bg-accent-soft font-medium text-accent' : 'text-muted'}`}>
            {h === 24 ? 'Last day' : 'Last week'}
          </button>
        ))}
      </div>
      {!points ? (
        <p className="h-32 pt-4 text-sm text-muted">Loading…</p>
      ) : xy!.length < 2 ? (
        <p className="pt-2 text-sm text-muted">No history for this one.</p>
      ) : (
        <>
          <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="mt-2 h-24 w-full" role="img" aria-label={`Between ${round(lo)} and ${round(hi)}`}>
            <polyline points={xy!.join(' ')} fill="none" stroke="var(--color-accent)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          </svg>
          <p className="flex justify-between text-sm text-muted">
            <span>Lowest {round(lo)}</span>
            <span>Highest {round(hi)}</span>
          </p>
        </>
      )}
    </div>
  );
}

const hex = (rgb: unknown) => (Array.isArray(rgb) && rgb.length >= 3 ? `#${rgb.slice(0, 3).map((n) => Math.round(Number(n) || 0).toString(16).padStart(2, '0')).join('')}` : '#ffffff');
const num = (x: unknown, or: number) => (typeof x === 'number' && Number.isFinite(x) ? x : or);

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
        className={`flex h-full w-full flex-col items-start rounded-xl border p-4 text-left transition-colors select-none [-webkit-touch-callout:none] ${tv ? 'min-h-32' : 'min-h-24'} ${
          unavailable(e) ? 'border-dashed border-line opacity-60' : on ? 'border-accent bg-accent-soft' : alert ? 'border-late bg-late-soft' : 'border-line bg-card hover:border-accent'
        }`}
      >
        <span className={`max-w-full pr-7 font-medium break-words ${tv ? 'text-xl' : ''}`}>
          {nameOf(e)}
          {fav && <span className="sr-only"> (favourite)</span>}
        </span>
        <span className={`mt-auto pt-2 text-sm ${on ? 'text-accent' : alert ? 'text-late' : 'text-muted'} ${tv ? 'text-base' : ''}`}>{stateText(e)}</span>
      </button>
      <button onClick={onMore} className="absolute top-0 right-0 grid size-11 place-items-center rounded-xl text-muted hover:text-ink" aria-label={`More for ${nameOf(e)}`}>
        ⋯
      </button>
    </li>
  );
}

function Details({ e, conn, run, fav, onFav, onMove, hidden, onHide, onClose }: { e: HassEntity | null; conn: Connection; run: (d: string, s: string, data: Record<string, unknown>) => Promise<void>; fav: boolean; onFav: () => void; onMove?: (dir: 1 | -1) => void; hidden: boolean; onHide: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (e && d && !d.open) d.showModal();
    if (!e && d?.open) d.close();
  }, [e]);
  const [tick, setTick] = useState(0);
  const camera = !!e && kindOf(e.entity_id) === 'camera';
  useEffect(() => {
    if (!camera) return;
    const id = setInterval(() => setTick((n) => n + 1), 10_000);
    return () => clearInterval(id);
  }, [camera]);
  const a = e?.attributes ?? {};
  const id = e?.entity_id ?? '';
  const kind = e ? kindOf(id) : null;
  const modes = Array.isArray(a.supported_color_modes) ? (a.supported_color_modes as string[]) : [];
  const options = Array.isArray(a.options) ? (a.options as unknown[]).map(String) : [];
  let picture = '';
  if (camera && typeof a.entity_picture === 'string') {
    try {
      const u = new URL(a.entity_picture, conn.base || location.href);
      u.searchParams.set('t', String(tick));
      if (/^https?:$/.test(u.protocol)) picture = u.href;
    } catch {
      /* no picture */
    }
  }
  return (
    <dialog ref={ref} onClose={onClose} className="m-auto w-[min(28rem,calc(100vw-2rem))] max-h-[92dvh] rounded-2xl border border-line bg-card p-0 text-ink">
      {e && (
        <div className="space-y-5 p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold">{nameOf(e)}</h2>
              <p className="text-muted">{stateText(e)}</p>
            </div>
            <button onClick={onClose} className="-mt-2 -mr-2 size-11 shrink-0 text-muted hover:text-ink" aria-label="Close">
              ✕
            </button>
          </div>
          {kind === 'light' && (
            <div className="space-y-3">
              <button onClick={() => run('light', 'toggle', { entity_id: id })} className={primary}>
                Turn {e.state === 'on' ? 'off' : 'on'}
              </button>
              {modes.some((m) => m !== 'onoff') && <Slide key={id} label="Brightness" value={Math.round((num(a.brightness, 255) / 255) * 100)} min={1} max={100} show={(n) => `${n}%`} onSet={(n) => run('light', 'turn_on', { entity_id: id, brightness: Math.round((n / 100) * 255) })} />}
              {modes.includes('color_temp') && (
                <Slide key={`${id}k`} label="Warm to cool" value={num(a.color_temp_kelvin, 3000)} min={num(a.min_color_temp_kelvin, 2000)} max={num(a.max_color_temp_kelvin, 6500)} step={50} show={(n) => `${n} K`} onSet={(n) => run('light', 'turn_on', { entity_id: id, color_temp_kelvin: n })} />
              )}
              {modes.some((m) => ['hs', 'xy', 'rgb', 'rgbw', 'rgbww'].includes(m)) && <Colour key={`${id}c`} value={hex(a.rgb_color)} onSet={(rgb_color) => run('light', 'turn_on', { entity_id: id, rgb_color })} />}
            </div>
          )}
          {kind === 'climate' && (
            <div className="space-y-3">
              <div className="flex items-center justify-center gap-6">
                <button onClick={() => run('climate', 'set_temperature', { entity_id: id, temperature: nudge(e, -1) })} className="size-14 rounded-full border border-line text-2xl" aria-label="Cooler">
                  −
                </button>
                <span className="text-4xl font-semibold">{String(a.temperature ?? '—')}°</span>
                <button onClick={() => run('climate', 'set_temperature', { entity_id: id, temperature: nudge(e, 1) })} className="size-14 rounded-full border border-line text-2xl" aria-label="Warmer">
                  +
                </button>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {((a.hvac_modes as string[] | undefined) ?? ['off', 'heat', 'cool', 'auto']).map((m) => (
                  <button key={m} onClick={() => run('climate', 'set_hvac_mode', { entity_id: id, hvac_mode: m })} className={`h-11 rounded-full px-4 text-sm ${e.state === m ? 'bg-accent text-paper' : 'border border-line'}`}>
                    {m.replace('_', ' ')}
                  </button>
                ))}
              </div>
            </div>
          )}
          {kind === 'cover' && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2">
              {(['open_cover', 'stop_cover', 'close_cover'] as const).map((s) => (
                <button key={s} onClick={() => run('cover', s, { entity_id: id })} className={ghost}>
                  {{ open_cover: 'Open', stop_cover: 'Stop', close_cover: 'Close' }[s]}
                </button>
              ))}
              </div>
              {typeof a.current_position === 'number' && !confirmText(e, 'set_cover_position') && <Slide key={id} label="How far open" value={a.current_position} min={0} max={100} step={5} show={(n) => `${n}%`} onSet={(position) => run('cover', 'set_cover_position', { entity_id: id, position })} />}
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
                <Slide key={id} label="Volume" value={Math.round(a.volume_level * 100)} min={0} max={100} show={(n) => `${n}%`} onSet={(n) => run('media_player', 'volume_set', { entity_id: id, volume_level: n / 100 })} />
              )}
            </div>
          )}
          {kind === 'lock' && (
            <button onClick={() => run('lock', e.state === 'locked' ? 'unlock' : 'lock', { entity_id: id })} className={primary}>
              {e.state === 'locked' ? 'Unlock' : 'Lock'}
            </button>
          )}
          {domainOf(id) === 'fan' && typeof a.percentage === 'number' && <Slide key={id} label="Speed" value={a.percentage} min={0} max={100} step={num(a.percentage_step, 1)} show={(n) => (n ? `${Math.round(n)}%` : 'Off')} onSet={(percentage) => run('fan', 'set_percentage', { entity_id: id, percentage: Math.round(percentage) })} />}
          {kind === 'number' && <Slide key={id} label="Set to" value={num(Number(e.state), num(a.min, 0))} min={num(a.min, 0)} max={num(a.max, 100)} step={num(a.step, 1)} show={(n) => `${n}${a.unit_of_measurement ? ` ${a.unit_of_measurement}` : ''}`} onSet={(value) => run(domainOf(id), 'set_value', { entity_id: id, value })} />}
          {kind === 'select' && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Options">
              {options.map((o) => (
                <button key={o} aria-pressed={e.state === o} onClick={() => run(domainOf(id), 'select_option', { entity_id: id, option: o })} className={`min-h-11 rounded-full px-4 text-sm ${e.state === o ? 'bg-accent text-paper' : 'border border-line'}`}>
                  {o}
                </button>
              ))}
            </div>
          )}
          {kind === 'vacuum' && (
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => run('vacuum', 'start', { entity_id: id })} className={primary}>
                Clean
              </button>
              <button onClick={() => run('vacuum', 'return_to_base', { entity_id: id })} className={ghost}>
                Back to dock
              </button>
            </div>
          )}
          {kind === 'sensor' && !!(a.unit_of_measurement || a.state_class) && <History e={e} conn={conn} />}
          {(kind === 'toggle' || kind === 'run') && (
            <button onClick={() => tapAction(e) && run(tapAction(e)!.domain, tapAction(e)!.service, tapAction(e)!.data)} className={primary}>
              {kind === 'run' ? 'Run' : `Turn ${e.state === 'on' ? 'off' : 'on'}`}
            </button>
          )}
          {picture && <img src={picture} alt={nameOf(e)} className="w-full rounded-lg" />}
          <div className="space-y-2 border-t border-line pt-4 text-sm">
            <p className="break-words text-muted">
              {id} · changed {when(e.last_changed)}
            </p>
            <div className="flex flex-wrap gap-x-4 font-medium text-accent">
              <button onClick={onFav} className="h-11">
                {fav ? 'Remove from favourites' : 'Add to favourites'}
              </button>
              {onMove && (
                <>
                  <button onClick={() => onMove(-1)} className="h-11">
                    Move earlier
                  </button>
                  <button onClick={() => onMove(1)} className="h-11">
                    Move later
                  </button>
                </>
              )}
              <button onClick={onHide} className="h-11 text-muted">
                {hidden ? 'Show on this panel again' : 'Hide from this panel'}
              </button>
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
}

/** A time for today, a date and time for anything older. */
function when(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'some time ago';
  const time: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(undefined, time) : d.toLocaleString(undefined, { day: 'numeric', month: 'short', ...time });
}

function Colour({ value, onSet }: { value: string; onSet: (rgb: number[]) => void }) {
  const [mine, setMine] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => setMine(null), [value]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return (
    <label className="flex items-center justify-between text-sm font-medium">
      Colour
      <input
        type="color"
        value={mine ?? value}
        onChange={(ev) => {
          const v = ev.target.value;
          setMine(v);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => onSet([1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16))), 250);
        }}
        className="h-11 w-20 rounded-lg border border-line bg-paper p-1"
      />
    </label>
  );
}
