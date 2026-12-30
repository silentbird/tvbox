// Built by Vite with only the app entry, reader dependencies and public cover art.
const files = __READING_FILES__;
const cacheName = 'cinebox-reading-' + __READING_BUILD__;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(files)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('cinebox-reading-') && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && /^\/(?:preview\/)?(?:(?:reading|offline|music)(?:\/.*)?)?$/.test(url.pathname)) {
    event.respondWith(fetch(request).catch(async () => {
      if (!/\/(?:reading|offline|music)(?:\/|$)/.test(url.pathname)) {
        return Response.redirect(new URL('offline', url));
      }
      return (await caches.open(cacheName)).match('/index.html');
    }));
  } else if (url.pathname !== '/index.html' && files.includes(url.pathname)) {
    event.respondWith(caches.open(cacheName).then(async cache => await cache.match(url.pathname) || fetch(request)));
  }
});
