// 通知小測試。只在 push-test/ 底下有效，不碰正式 app
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => e.waitUntil((async () => {
  let d = {}; const got = Date.now();
  try { d = e.data.json(); } catch(x) {}
  const log = async () => (await caches.open('push-test')).put('log', new Response(JSON.stringify({...d, got})));
  await self.registration.showNotification('休息結束', {body:d.at ? `慢 ${((got - d.at) / 1000).toFixed(1)} 秒` : '時間到', tag:'rest'}); // 秒數直接寫在通知上
  await log().catch(() => {});
})()));
self.addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil(self.clients.matchAll({type:'window', includeUncontrolled:true}).then(c => c[0] ? c[0].focus() : self.clients.openWindow('./'))); });
