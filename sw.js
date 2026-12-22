```javascript
const APP_CACHE = 'petit-planet-app-v1';
const IMAGE_CACHE = 'petit-planet-images-v1';
const APP_SHELL = ['./', './index.html', './manifest.json'];
const BATCH_SIZE = 8;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(APP_CACHE).then((cache) => cache.addAll(APP_SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== APP_CACHE && key !== IMAGE_CACHE)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

function isImageRequest(request, url) {
  if (request.destination === 'image') return true;
  return /\.(png|jpe?g|webp|gif|svg|avif)(\?.*)?$/i.test(url.pathname);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Cache-First obrigatório para todas as imagens (incluindo API/CDN)
  if (isImageRequest(request, url)) {
    event.respondWith(
      caches.open(IMAGE_CACHE).then(async (cache) => {
        const cached = await cache.match(request, { ignoreVary: true });
        if (cached) return cached;
        try {
          const response = await fetch(request);
          if (response && (response.ok || response.type === 'opaque')) {
            cache.put(request, response.clone()).catch(() => {});
          }
          return response;
        } catch (_) {
          return cached || new Response('', { status: 404, statusText: 'Offline' });
        }
      })
    );
    return;
  }

  // Navegação e App Shell: Stale-While-Revalidate com fallback offline para index.html
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(APP_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const networkPromise = fetch(request)
          .then((response) => {
            if (response && response.ok) {
              cache.put(request, response.clone()).catch(() => {});
            }
            return response;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }

        const networkResponse = await networkPromise;
        if (networkResponse) return networkResponse;

        if (request.mode === 'navigate') {
          const fallback = await cache.match('./index.html');
          if (fallback) return fallback;
        }
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      })
    );
  }
});

async function broadcastToClients(payload) {
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
  for (const client of clients) {
    client.postMessage(payload);
  }
}

async function cacheImageBatch(urls) {
  const uniqueUrls = Array.from(
    new Set((Array.isArray(urls) ? urls : []).filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u)))
  );

  const total = uniqueUrls.length;
  if (total === 0) {
    await broadcastToClients({ type: 'CACHE_PROGRESS', done: 0, total: 0, cached: 0, failed: 0, finished: true });
    return;
  }

  const cache = await caches.open(IMAGE_CACHE);
  let done = 0;
  let cachedCount = 0;
  let failedCount = 0;

  await broadcastToClients({ type: 'CACHE_PROGRESS', done: 0, total, cached: 0, failed: 0, finished: false });

  for (let i = 0; i < total; i += BATCH_SIZE) {
    const slice = uniqueUrls.slice(i, i + BATCH_SIZE);
    await Promise.all(
      slice.map(async (imgUrl) => {
        try {
          const existing = await cache.match(imgUrl, { ignoreVary: true });
          if (existing) {
            cachedCount += 1;
          } else {
            let res = null;
            try {
              res = await fetch(imgUrl, { mode: 'cors', credentials: 'omit' });
            } catch (_) {
              res = await fetch(imgUrl, { mode: 'no-cors', credentials: 'omit' });
            }
            if (res && (res.ok || res.type === 'opaque')) {
              await cache.put(imgUrl, res.clone());
              cachedCount += 1;
            } else {
              failedCount += 1;
            }
          }
        } catch (_) {
          failedCount += 1;
        } finally {
          done += 1;
        }
      })
    );

    await broadcastToClients({
      type: 'CACHE_PROGRESS',
      done,
      total,
      cached: cachedCount,
      failed: failedCount,
      finished: done >= total
    });
  }
}

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'CACHE_IMAGE_URLS') {
    event.waitUntil(cacheImageBatch(data.urls));
  } else if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
```
