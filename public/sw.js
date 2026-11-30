
const CACHE_NAME = 'icancode-portal-v1';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  // Only handle HTTP/HTTPS GET requests, safely passing through
  if (event.request.method !== 'GET' || !event.request.url.startsWith('http')) {
    return;
  }

  event.respondWith(
    fetch(event.request).catch((err) => {
      // Return response gracefully instead of throwing unhandled error in SW
      return new Response('', { status: 408, statusText: 'Network Request Timeout/Failed' });
    })
  );
});
