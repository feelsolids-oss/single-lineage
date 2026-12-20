/* ==========================================================================
   sw.js - 발트라 연대기 개발 친화형 네트워크 패스스루 서비스 워커
   - 모바일 PWA 앱 설치 요건 충족
   - 구버전 JS/JSON/HTML 캐시 고착 방지: 번들 캐싱 없이 네트워크 직통 패스스루
   ========================================================================== */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
});
