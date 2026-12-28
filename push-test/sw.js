// 通知小測試。只在 push-test/ 底下有效，不碰正式 app
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => e.waitUntil((async () => {
  let d = {}; const got = Date.now();
  try { d = e.data.json(); } catch(x) {}
  // 手機和伺服器的時鐘可能差一點，用 skew 對齊（手機時間－伺服器時間）
  const k = d.skew || 0, f = x => (x / 1000).toFixed(1), i = d.i || 1;
  await self.registration.showNotification(d.n > 1 ? `第 ${i} 次` : '休息結束', {body:d.at ? `慢 ${f(got - k - d.at)} 秒（伺服器 ${f(d.sent - d.at)}＋送到手機 ${f(got - k - d.sent)}）` : '時間到', tag:'rest' + i});
  try { await (await caches.open('push-test')).put('log' + i, new Response(JSON.stringify({...d, got}))); } catch(x) {}
})()));
self.addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil(self.clients.matchAll({type:'window', includeUncontrolled:true}).then(c => c[0] ? c[0].focus() : self.clients.openWindow('./'))); });
