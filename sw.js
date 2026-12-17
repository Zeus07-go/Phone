const CACHE_NAME = 'oye-prod-122';
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './styles/tokens.css',
  './styles/base.css',
  './styles/layout.css',
  './styles/components.css',
  './assets/logo/oye-favicon.png',
  './assets/logo/oye-logo.png',
  './assets/logo/oye-logo-day.png',
  './assets/logo/oye-icon-192.png',
  './assets/logo/oye-icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .catch(() => {}),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith('oye-prod-') && k !== CACHE_NAME).map((k) => caches.delete(k)),
        ),
      ),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (
    url.origin !== self.location.origin ||
    url.search ||
    !(
      /\/(src|styles|assets)\//.test(url.pathname) ||
      /\/(index.html|manifest.webmanifest)?$/.test(url.pathname)
    )
  )
    return;
  if (url.pathname.endsWith('/admin.html') || url.pathname.includes('/src/admin/')) return;

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok && url.origin === self.location.origin) {
          const copy = res.clone();
          caches
            .open(CACHE_NAME)
            .then((c) => c.put(event.request, copy))
            .catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(event.request)),
  );
});

self.addEventListener('push', (event) => {
  let data = { title: 'OYE', body: 'New message', priority: 'normal', spaceId: '' };
  try {
    data = { ...data, ...(event.data?.json() || {}) };
  } catch {}
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      silent: data.silent === true,
      actions: data.call ? [{ action: 'open', title: 'Open call' }] : [],
      icon: './assets/logo/oye-icon-192.png',
      badge: './assets/logo/oye-favicon.png',
      tag: data.call
        ? 'oye-incoming'
        : data.priority === 'oye'
          ? 'oye-latch'
          : `oye-msg-${data.spaceId || 'general'}`,
      requireInteraction: data.priority === 'oye',
      data,
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      if (clients.length > 0) return clients[0].focus();
      return self.clients.openWindow('./index.html');
    }),
  );
});
