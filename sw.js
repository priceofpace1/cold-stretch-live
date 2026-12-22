// The Price of Pace: a worker with one job, alerts. It shows a signal alert when one is pushed to this phone, posts the
// alerts the open page hands it, and opens the game when one is tapped. It caches nothing and answers no requests.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '#/board';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if ('focus' in c) { c.postMessage({ go: url }); return c.focus(); }
    return self.clients.openWindow(`./${url}`);
  }));
});
// A push from the recorder: the alert, already written. A phone must always be shown something for a push, so a
// payload that cannot be read still raises a plain notice.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = {}; }
  // An access request is also put where the app can find it, so the owner sees it on opening the app even if the tap
  // on the notice opened the app without saying why.
  const ask = d.ask && typeof d.ask.t === 'string' && typeof d.ask.m === 'string' ? d.ask : null;
  if (ask) e.waitUntil(caches.open('pop-asks').then((c) => c.put(`./__ask/${encodeURIComponent(ask.m)}`, new Response(JSON.stringify({ t: ask.t, at: Date.now() }), { headers: { 'Content-Type': 'application/json' } }))).catch(() => {}));
  e.waitUntil(self.registration.showNotification(d.title || 'The Price of Pace: a signal fired', { body: d.body || 'Open the board for the call.', tag: d.tag || 'signal', renotify: true, silent: d.quiet === true, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { url: typeof d.url === 'string' && d.url.startsWith('#/') ? d.url : '#/board' } }));
});
