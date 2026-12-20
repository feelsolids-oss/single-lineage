import './ui/style.css';
import { initUI } from './ui/uiController.js';

function registerServiceWorker() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (!('serviceWorker' in navigator)) return;
  if (import.meta.env?.MODE === 'test') return;

  const rawBase = import.meta.env?.BASE_URL || './';
  const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  const swUrl = `${base}sw.js`;

  window.addEventListener('load', () => {
    navigator.serviceWorker.register(swUrl, { scope: base }).catch(() => {});
  });
}

initUI();
registerServiceWorker();
