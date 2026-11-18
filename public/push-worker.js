/*
 * The service worker that shows push notifications from agents. Ably's push plugin registers it
 * when someone turns notifications on, and Ably sends it what an agent passed to
 * `push.admin.publish`: `{ notification: { title, body }, data: { canvas, agent, tag } }`.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { notification: { body: event.data ? event.data.text() : '' } };
  }
  const notification = payload.notification || {};
  const data = payload.data || {};
  event.waitUntil(
    self.registration.showNotification(notification.title || 'Shared canvas', {
      body: notification.body || '',
      // The same notification delivered twice replaces itself.
      tag: data.tag,
      data,
    }),
  );
});

// Pressing a notification opens the canvas it is about, on the chat of the agent that sent it.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = new URL(self.registration.scope);
  if (data.canvas) url.searchParams.set('canvas', data.canvas);
  if (data.agent) url.searchParams.set('agent', data.agent);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => new URL(client.url).searchParams.get('canvas') === data.canvas);
      return open ? open.focus() : self.clients.openWindow(url.href);
    }),
  );
});
