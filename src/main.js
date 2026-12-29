import './ui/style.css';
import { initUI } from './ui/uiController.js';

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', () => {
    try {
      const key = 'valtra_chunk_reload_at';
      const last = Number(sessionStorage.getItem(key) || 0);
      if (Date.now() - last > 15000) {
        sessionStorage.setItem(key, String(Date.now()));
        const url = new URL(window.location.href);
        url.searchParams.set('v', String(Date.now()));
        window.location.replace(url.toString());
      }
    } catch {
      window.location.reload();
    }
  });
}

function registerServiceWorker() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (!('serviceWorker' in navigator)) return;
  if (import.meta.env?.MODE === 'test') return;

  const rawBase = import.meta.env?.BASE_URL || './';
  const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  const swUrl = `${base}sw.js`;

  let reloadingOnUpdate = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloadingOnUpdate) return;
    const loginOverlay = document.getElementById('loginOverlay');
    const onGateScreen = loginOverlay && !loginOverlay.classList.contains('hidden');
    if (onGateScreen) {
      reloadingOnUpdate = true;
      const url = new URL(window.location.href);
      url.searchParams.set('v', String(Date.now()));
      window.location.replace(url.toString());
    }
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register(swUrl, { scope: base, updateViaCache: 'none' })
      .then((reg) => {
        reg.update().catch(() => {});
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            reg.update().catch(() => {});
          }
        });
      })
      .catch(() => {});
  });
}

initUI();
if (typeof window !== 'undefined') {
  window.__VALTRA_BOOTED__ = true;
}
registerServiceWorker();
