// 休息結束時發通知。只收「幾秒後」和推播位址，通知文字固定，不收也不存任何訓練紀錄。
// 簽章用的金鑰第一次使用時自動產生，只存在 Durable Object 裡，程式碼裡沒有任何密碼。
import {DurableObject} from 'cloudflare:workers';
const SITE = 'https://lin717-creator.github.io', SUB = SITE + '/training/';
const enc = new TextEncoder();
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const un = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const cat = (...a) => { const r = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { r.set(x, i); i += x.length; } return r; };
async function hkdf(salt, ikm, info, len){
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF', hash:'SHA-256', salt, info}, k, len * 8));
}
// RFC 8291（aes128gcm）：只有那支手機解得開
async function seal(sub, text){
  const ua = un(sub.keys.p256dh), auth = un(sub.keys.auth), salt = crypto.getRandomValues(new Uint8Array(16));
  const kp = await crypto.subtle.generateKey({name:'ECDH', namedCurve:'P-256'}, true, ['deriveBits']);
  const as = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const pub = await crypto.subtle.importKey('raw', ua, {name:'ECDH', namedCurve:'P-256'}, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH', public:pub}, kp.privateKey, 256));
  const ikm = await hkdf(auth, ecdh, cat(enc.encode('WebPush: info\0'), ua, as), 32);
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const body = new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM', iv}, key, cat(enc.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0, as.length]), as, body);
}
const EC = {name:'ECDSA', namedCurve:'P-256'};
export class Timer extends DurableObject {
  async key(){ // 只有名稱是 key 的那一個物件會用到
    let k = await this.ctx.storage.get('key');
    if (!k) {
      const kp = await crypto.subtle.generateKey(EC, true, ['sign', 'verify']);
      k = {jwk:await crypto.subtle.exportKey('jwk', kp.privateKey), pub:b64u(await crypto.subtle.exportKey('raw', kp.publicKey))};
      const old = await this.ctx.storage.get('key');
      if (old) return old;
      await this.ctx.storage.put('key', k);
    }
    return k;
  }
  async pub(){ return (await this.key()).pub; }
  async pass(aud){
    const k = await this.key(), j = o => b64u(enc.encode(JSON.stringify(o)));
    const t = j({typ:'JWT', alg:'ES256'}) + '.' + j({aud, exp:Math.floor(Date.now() / 1000) + 3600, sub:SUB});
    const s = await crypto.subtle.sign({name:'ECDSA', hash:'SHA-256'}, await crypto.subtle.importKey('jwk', k.jwk, EC, false, ['sign']), enc.encode(t));
    return `vapid t=${t}.${b64u(s)}, k=${k.pub}`;
  }
  // 連發：總共 n 則，每則隔 gap 秒
  async start(sub, sec, n, skew, gap){ const at = Date.now() + sec * 1000; await this.ctx.storage.delete('last'); await this.ctx.storage.put('job', {sub, at, sec, n, i:1, skew, gap}); await this.ctx.storage.setAlarm(at); return at; }
  async stop(){ await this.ctx.storage.deleteAlarm(); await this.ctx.storage.delete('job'); }
  async last(){ const l = await this.ctx.storage.get('last'); return Array.isArray(l) ? l : []; }
  async alarm(){
    const job = await this.ctx.storage.get('job');
    if (!job) return;
    if (Date.now() - job.at > 60000) return this.ctx.storage.delete('job'); // 太晚就不發了
    const sent = Date.now(), key = this.env.TIMER.get(this.env.TIMER.idFromName('key'));
    const r = await fetch(job.sub.endpoint, {method:'POST', headers:{Authorization:await key.pass(new URL(job.sub.endpoint).origin), 'Content-Encoding':'aes128gcm', 'Content-Type':'application/octet-stream', TTL:'60', Urgency:'high'}, body:await seal(job.sub, JSON.stringify({at:job.at, sent, i:job.i, n:job.n, skew:job.skew}))});
    const note = r.ok ? '' : (await r.text()).slice(0, 200);
    if (r.status >= 500 || r.status === 429) throw new Error('push ' + r.status); // 會自動重試
    const now = await this.ctx.storage.get('job'), more = r.ok && job.i < job.n;
    if (!now || now.at !== job.at) return; // 發送途中取消，或又按了新的倒數
    if (more) { const at = job.at + (job.gap || job.sec) * 1000; await this.ctx.storage.put('job', {...job, at, i:job.i + 1}); await this.ctx.storage.setAlarm(at); }
    else await this.ctx.storage.delete('job');
    await this.ctx.storage.put('last', [...await this.last(), {i:job.i, at:job.at, sent, took:Date.now() - sent, status:r.status, note}].slice(-5));
  }
}
const okSub = (s, env) => { try { const u = new URL(s.endpoint); return s.endpoint.length < 1000 && un(s.keys.p256dh).length === 65 && un(s.keys.auth).length === 16 && (u.protocol === 'https:' && u.hostname.endsWith('.push.apple.com') || !!env.TEST_PUSH && u.origin === env.TEST_PUSH); } catch(e) { return false; } };
export default {
  async fetch(req, env){
    const from = req.headers.get('Origin'), H = {'Access-Control-Allow-Origin':SITE, 'Access-Control-Allow-Headers':'Content-Type', 'Access-Control-Max-Age':'86400', Vary:'Origin', 'Cache-Control':'no-store'};
    const out = (o, status = 200) => Response.json(o, {status, headers:H}), path = new URL(req.url).pathname, obj = n => env.TIMER.get(env.TIMER.idFromName(n));
    if (req.method === 'OPTIONS') return new Response(null, {status:204, headers:H});
    if (path === '/') return new Response('OK');
    if (from !== SITE) return out({error:'origin'}, 403);
    if (path === '/key' && req.method === 'GET') return out({key:await obj('key').pub()});
    if (req.method !== 'POST') return out({error:'not found'}, 404);
    const text = await req.text(); let b;
    try { b = JSON.parse(text.slice(0, 4000)); } catch(e) { return out({error:'bad'}, 400); }
    if (!b || !okSub(b.sub, env)) return out({error:'bad'}, 400);
    const t = obj('sub:' + b64u(await crypto.subtle.digest('SHA-256', enc.encode(b.sub.endpoint))));
    const n = b.n === undefined ? 1 : b.n, skew = b.skew === undefined ? 0 : b.skew, gap = b.gap === undefined ? 0 : b.gap;
    if (![n, skew, gap].every(Number.isFinite) || n < 1 || n > 20 || gap && (gap < 2 || gap > 60)) return out({error:'bad'}, 400);
    if (path === '/start') return Number.isFinite(b.sec) && b.sec >= 1 && b.sec <= 1800 ? out({at:await t.start({endpoint:b.sub.endpoint, keys:{p256dh:b.sub.keys.p256dh, auth:b.sub.keys.auth}}, b.sec, Math.floor(n), skew, gap), now:Date.now()}) : out({error:'sec'}, 400);
    if (path === '/time') return out({now:Date.now()});
    if (path === '/stop') { await t.stop(); return out({ok:true}); }
    if (path === '/last') return out({last:await t.last()});
    return out({error:'not found'}, 404);
  }
};
