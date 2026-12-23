/** Turn on offline use. The files loaded before the service worker took over are fetched again so they're kept too. */
export async function enableOffline() {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('./sw.js');
    const first = !navigator.serviceWorker.controller;
    await navigator.serviceWorker.ready;
    if (first) {
      if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
      const files = performance.getEntriesByType('resource').map((r) => r.name).filter((n) => n.startsWith(new URL('./assets/', location.href).href));
      await Promise.all(files.map((f) => fetch(f)));
    }
  } catch {
    /* private window or an old browser: the app still works online */
  }
}
