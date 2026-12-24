import { Component, useEffect, useState, type ReactNode } from 'react';
import { SAVE_EVENT } from '../lib/persist';

/** If a screen crashes, say so instead of leaving a blank page. No copy is offered: it would hold the access token. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main role="alert" className="mx-auto max-w-lg space-y-4 px-4 py-16">
        <h1 className="text-2xl font-bold">Something went wrong</h1>
        <p className="text-muted">Your settings are still saved on this device. Reload to carry on.</p>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => location.reload()} className="h-11 rounded-lg bg-accent px-5 font-semibold text-paper">
            Reload
          </button>
        </div>
        <p className="text-sm text-muted">{this.state.error.message}</p>
      </main>
    );
  }
}

/** Shown while changes can't be saved, so nobody finds out by losing them. */
export function SaveWarning() {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const on = (e: Event) => setFailed(!(e as CustomEvent<boolean>).detail);
    window.addEventListener(SAVE_EVENT, on);
    return () => window.removeEventListener(SAVE_EVENT, on);
  }, []);
  if (!failed) return null;
  return (
    <p role="alert" className="sticky top-0 z-20 bg-late-soft px-4 py-2 text-center text-sm font-medium text-late">
      Changes aren't being saved: this browser's storage is full or blocked.
    </p>
  );
}
