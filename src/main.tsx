import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initStore } from './data/store';
import { initSync } from './data/sync';
import { startAutopost } from './data/autopost';
import './styles.css';

async function start() {
  await initStore();
  await initSync();
  startAutopost();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

start().catch((e) => {
  document.getElementById('root')!.textContent = `Ledger couldn't start: ${(e as Error).message}`;
});

// Offline support: cache the app shell (production builds only; needs HTTPS or localhost).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      await navigator.serviceWorker.register('./sw.js');
      await navigator.serviceWorker.ready;
      // The files this page already loaded came before the worker existed; cache them now so the very
      // first visit is enough to open the app offline. Name must match CACHE in public/sw.js.
      const urls = performance
        .getEntriesByType('resource')
        .map((e) => e.name)
        .filter((u) => new URL(u).origin === location.origin && /\.(js|css|png|webmanifest)$/.test(new URL(u).pathname));
      await (await caches.open('ledger-shell-v1')).addAll(urls);
    } catch {
      /* offline support is best-effort */
    }
  });
}
