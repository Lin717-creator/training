// 離線使用：手機留一份加密過的頁面，打開時先用這份，有網路時換成最新版。不碰紀錄和密碼。
const BOX = 'training-page', PAGE = new URL('./', location).href;
const build = html => (html.match(/<meta name="build" content="(\d{4}\/[^"]+)"/) || [])[1] || '';
const page = html => new Response(html, {headers:{'Content-Type':'text/html; charset=utf-8'}});
const saved = async () => { const r = await (await caches.open(BOX)).match(PAGE); return r ? r.text() : ''; };
let job = null; // 同時要好幾次只下載一次
const load = cache => job || (job = (async () => {
  const r = await fetch(PAGE, {cache}), html = await r.text();
  // 完整、而且不比手上舊的才留（Wi-Fi 登入頁、下載一半、伺服器還沒更新完都不算）
  if (r.ok && build(html) && html.trimEnd().endsWith('</html>') && build(html) >= build(await saved())) await (await caches.open(BOX)).put(PAGE, page(html)).catch(() => {});
  return {html, status:r.status};
})().finally(() => { job = null; }));
async function check(){
  const v = (await (await fetch('version.txt?' + Date.now(), {cache:'no-store'})).text()).trim();
  if (/^\d{4}\//.test(v) && v > build(await saved())) await load('reload');
}
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(load('default').then(async () => { if (!await saved()) throw new Error('no page'); })); });
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || ![PAGE, PAGE + 'index.html'].includes(u.origin + u.pathname)) return;
  if (e.request.mode === 'navigate') {
    e.respondWith(saved().catch(() => '').then(html => html ? page(html) : fetch(e.request)));
    e.waitUntil(check().catch(() => {}));
  } else {
    const p = load('reload');
    e.respondWith(p.then(({html, status}) => new Response(html, {status, headers:{'Content-Type':'text/html; charset=utf-8'}})));
    e.waitUntil(p.catch(() => {}));
  }
});
// 休息結束的鎖屏通知。文字固定：真機上通知程式讀不到頁面存的東西，下一組的名稱也不該傳給伺服器
// 會連發幾則：每則都是新的才會每次有聲音，再把舊的收掉，通知中心只留一則
self.addEventListener('push', e => e.waitUntil((async () => {
  const old = await self.registration.getNotifications().catch(() => []);
  await self.registration.showNotification('休息結束', {body:'開始下一組', icon:'icon.png'});
  old.forEach(n => n.close());
})()));
self.addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil(self.clients.matchAll({type:'window', includeUncontrolled:true}).then(l => { const c = l.find(c => c.url.split(/[?#]/)[0] === PAGE); return c ? c.focus() : self.clients.openWindow(PAGE); })); });
