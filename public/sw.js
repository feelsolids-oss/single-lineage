/* ==========================================================================
   sw.js - 발트라 연대기 네트워크 최신화 패스스루 서비스 워커 (v7 - Phase C47-C52 Equipment, Class Sets & HD Atlas Sync)
   - 모바일 PWA 앱 설치 요건 충족
   - 배포 직후 GitHub Pages 10분 HTML 디스크 캐시로 인한 구버전 JS 해시 404 방지:
     문서(navigate) 요청은 항상 cache: 'no-cache'로 최신 index.html 재검증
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

  if (event.request.mode === 'navigate' || event.request.destination === 'document') {
    event.respondWith(
      fetch(event.request.url, { cache: 'no-cache', credentials: 'same-origin' }).catch(() =>
        fetch(event.request)
      )
    );
    return;
  }

  event.respondWith(fetch(event.request));
});
