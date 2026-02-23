
const CACHE_NAME = 'icancode-portal-v1';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  // 目前僅作為 PWA 必要條件，不執行複雜緩存
  event.respondWith(fetch(event.request));
});
