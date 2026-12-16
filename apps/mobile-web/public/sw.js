// Minimal service worker: only shows Web Push notifications. The payload is
// {category, hostLabel}; nothing about sessions ever travels through push.
const zh = !/^en/i.test(self.navigator.language || 'zh');
const TEXT = {
  attention: zh ? '有会话需要你处理' : 'A session needs you',
  completed: zh ? '会话已完成' : 'A session finished',
  failed: zh ? '会话出错了' : 'A session failed',
};

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const body = TEXT[data.category] || TEXT.attention;
  event.waitUntil(self.registration.showNotification(data.hostLabel || 'CCEM', {
    body,
    icon: '/app/icon.png',
    badge: '/app/icon.png',
    tag: `ccem-${data.category || 'attention'}`,
    renotify: true,
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find((client) => new URL(client.url).pathname.startsWith('/app/'));
    if (existing) return existing.focus();
    return self.clients.openWindow('/app/');
  })());
});
