'use strict';
/*
 * sw.js — service worker. This is what lets the app open and work with NO
 * internet after the first setup.
 *
 *  - App files (index.html, app.js ...) are saved in SHELL_CACHE.
 *  - The face library and model files are saved in ASSET_CACHE by face.js.
 *    ASSET_CACHE is never deleted when the app is updated, so the ~7 MB
 *    model is not downloaded again.
 *
 * WHEN YOU CHANGE ANY APP FILE: increase the number in SHELL_CACHE
 * (v1 -> v2) so phones pick up the new version.
 */
const SHELL_CACHE = 'score-mfv-shell-v1';
const ASSET_CACHE = 'score-mfv-assets-v1'; // must match face.js
const CORE = ['./', 'index.html', 'styles.css', 'db.js', 'face.js', 'ui.js', 'app.js'];
const OPTIONAL = ['manifest.webmanifest', 'icon-180.png', 'icon-512.png'];
const CDN_ORIGIN = 'https://cdn.jsdelivr.net';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await cache.addAll(CORE.map((u) => new Request(u, { cache: 'reload' })));
    await Promise.all(OPTIONAL.map((u) => cache.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter((n) => n.startsWith('score-mfv-shell-') && n !== SHELL_CACHE)
      .map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

function isCacheable(res) {
  return res && res.status === 200 && (res.type === 'basic' || res.type === 'cors');
}

function cacheFor(url) {
  const u = new URL(url);
  const isAsset = u.origin === CDN_ORIGIN || /\/(models|vendor)\//.test(u.pathname);
  return caches.open(isAsset ? ASSET_CACHE : SHELL_CACHE);
}

// Library/model files never change (pinned version): cache first.
async function cacheFirst(request) {
  const hit = await caches.match(request, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(request);
  if (isCacheable(res)) {
    const cache = await cacheFor(request.url);
    cache.put(request, res.clone());
  }
  return res;
}

// App files: show the saved copy immediately, refresh it in the background.
function staleWhileRevalidate(event, options) {
  const request = event.request;
  return (async () => {
    const cache = await cacheFor(request.url);
    let cached = await cache.match(request, Object.assign({ ignoreVary: true }, options));
    if (!cached && options && options.fallbackKey) cached = await cache.match(options.fallbackKey);
    const update = fetch(request)
      .then((res) => {
        if (isCacheable(res)) cache.put(request, res.clone());
        return res;
      })
      .catch(() => null);
    if (cached) {
      event.waitUntil(update);
      return cached;
    }
    const res = await update;
    return res || new Response('You are offline and this file has not been saved yet.', {
      status: 503, headers: { 'Content-Type': 'text/plain' },
    });
  })();
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;
  if (!sameOrigin && url.origin !== CDN_ORIGIN) return;

  if (request.mode === 'navigate') {
    event.respondWith(staleWhileRevalidate(event, { ignoreSearch: true, fallbackKey: 'index.html' }));
  } else if (!sameOrigin) {
    event.respondWith(cacheFirst(request));
  } else {
    event.respondWith(staleWhileRevalidate(event, {}));
  }
});
