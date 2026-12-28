// 自動備份：Google 登入＋Firestore（只用 fetch，不用套件）。測試頁和正式 app 共用這一份。
// 雲端 users/{uid}/{box}/：每筆紀錄一份 s-{id}，其他（菜單、課表、個人資料…）合成一份 main；{j:內容, t:伺服器時間, del:已刪除}
// 手機另外存 key＝{uid,email,rt,base,cur,at}：base 是上次同步時每一份的指紋，拿來分辨哪一邊改過。
function Sync({cfg, box, key, get, put, ask, own = d => d.sessions.length, busy, show, hosts = {}}){
  const H = {id:'https://identitytoolkit.googleapis.com', tok:'https://securetoken.googleapis.com', fs:'https://firestore.googleapis.com', ...hosts};
  const LOCAL = ['sessions','active','run','push']; // 不放進 main：紀錄另外存，進行中的和這支手機的設定不傳
  const root = `projects/${cfg.projectId}/databases/(default)/documents`, HERE = location.origin + location.pathname.replace(/index\.html$/, ''), FLOW = key + '-login';
  let st = {}, token = '', till = 0, job = null, again = false, timer = 0, state = '';
  try { st = JSON.parse(localStorage[key] || '{}') || {}; } catch(e) {}
  const keep = () => { localStorage[key] = JSON.stringify(st); };
  const set = s => { state = s; show && show(); };
  const err = (code, m) => Object.assign(new Error(m || code), {code});
  const print = s => { let a = 0xdeadbeef, b = 0x41c6ce57; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); } a = Math.imul(a ^ a >>> 16, 2246822507) ^ Math.imul(b ^ b >>> 13, 3266489909); b = Math.imul(b ^ b >>> 16, 2246822507) ^ Math.imul(a ^ a >>> 13, 3266489909); return (b >>> 0).toString(36) + (a >>> 0).toString(36) + s.length.toString(36); };
  const mainOf = d => Object.fromEntries(Object.entries(d).filter(([k]) => !LOCAL.includes(k)));
  const parts = d => { const m = new Map(d.sessions.map(s => ['s-' + s.id, JSON.stringify(s)])); m.set('main', JSON.stringify(mainOf(d))); return m; };
  async function call(url, body, auth, form){
    let r, x;
    try { r = await fetch(url, {method:'POST', headers:{'Content-Type':form ? 'application/x-www-form-urlencoded' : 'application/json', ...(auth && {Authorization:'Bearer ' + auth})}, body:form ? new URLSearchParams(body) : body = JSON.stringify(body), keepalive:document.hidden && body.length < 60000, signal:AbortSignal.timeout(20000)}); x = await r.json(); }
    catch(e) { throw err('offline'); }
    if (r.ok) return x;
    const e = (Array.isArray(x) ? x[0] : x).error || {}, m = String(e.message || r.status);
    throw err(r.status === 429 ? 'full' : /TOKEN_EXPIRED|USER_NOT_FOUND|USER_DISABLED|INVALID_REFRESH_TOKEN|MISSING_REFRESH_TOKEN/.test(m) || r.status === 401 ? 'login' : r.status === 403 ? 'denied' : r.status >= 500 ? 'offline' : 'error', m);
  }
  async function auth(){
    if (token && Date.now() < till) return token;
    const x = await call(`${H.tok}/v1/token?key=${cfg.apiKey}`, {grant_type:'refresh_token', refresh_token:st.rt}, '', true);
    token = x.id_token; till = Date.now() + (x.expires_in - 120) * 1000; st.rt = x.refresh_token; keep(); return token;
  }
  const rand = () => [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');
  function login(){ // 整頁轉到 Google，選好帳號會回到這頁
    const state = rand(), nonce = rand(); localStorage[FLOW] = state + '.' + nonce;
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({client_id:cfg.clientId, redirect_uri:HERE, response_type:'id_token', scope:'openid email', prompt:'select_account', state, nonce});
  }
  async function back(){ // 從 Google 回來：網址帶著登入結果。回傳有沒有剛登入
    const h = new URLSearchParams(location.hash.slice(1)); if (!h.has('id_token') && !(h.has('error') && h.has('state'))) return false;
    history.replaceState(null, '', HERE);
    const [s, nonce] = (localStorage[FLOW] || '').split('.'); localStorage.removeItem(FLOW);
    if (!s || h.get('state') !== s) throw err('login', 'state');
    if (h.has('error')) throw err('cancel', h.get('error'));
    let c = {}; try { c = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(h.get('id_token').split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), x => x.charCodeAt(0)))); } catch(e) {}
    if (c.nonce !== nonce || c.aud !== cfg.clientId) throw err('login', 'nonce'); // 不是這次登入要來的，不收
    const x = await call(`${H.id}/v1/accounts:signInWithIdp?key=${cfg.apiKey}`, {postBody:new URLSearchParams({id_token:h.get('id_token'), providerId:'google.com', nonce}).toString(), requestUri:HERE, returnSecureToken:true});
    if (st.uid !== x.localId) st = {uid:x.localId}; // 換帳號就重新比對，不沿用上一個人的指紋
    st.email = x.email; st.rt = x.refreshToken; token = x.idToken; till = Date.now() + (x.expiresIn - 120) * 1000; keep(); return true;
  }
  function logout(){ st = {}; token = ''; clearTimeout(timer); localStorage.removeItem(key); set(''); } // 雲端的備份留著
  async function pull(){
    const out = []; let from = st.cur;
    for (;;) {
      const r = await call(`${H.fs}/v1/${root}/users/${st.uid}:runQuery`, {structuredQuery:{from:[{collectionId:box}], ...(from && {where:{fieldFilter:{field:{fieldPath:'t'}, op:'GREATER_THAN', value:{timestampValue:from}}}}), orderBy:[{field:{fieldPath:'t'}}, {field:{fieldPath:'__name__'}}], offset:out.length, limit:300}}, await auth());
      const l = r.filter(x => x.document).map(x => { const f = x.document.fields; return {id:x.document.name.split('/').pop(), j:f.j.stringValue, t:f.t.timestampValue, del:!!(f.del && f.del.booleanValue)}; });
      out.push(...l); if (l.length < 300) return out;
    }
  }
  async function push(w){
    for (let i = 0; i < w.length; i += 200) {
      const l = w.slice(i, i + 200);
      await call(`${H.fs}/v1/${root}:commit`, {writes:l.map(x => ({update:{name:`${root}/users/${st.uid}/${box}/${x.id}`, fields:{j:{stringValue:x.j}, ...(x.del && {del:{booleanValue:true}})}}, updateTransforms:[{fieldPath:'t', setToServerValue:'REQUEST_TIME'}]}))}, await auth());
      l.forEach(x => { if (x.del) delete st.base[x.id]; else st.base[x.id] = print(x.j); }); keep(); // 傳完一批記一批，中斷了下次接著傳
    }
  }
  async function run(){
    const uid = st.uid, same = () => { if (st.uid !== uid) throw err('stop'); };
    const far = await pull(); same();
    const first = !st.base, base = {...st.base}, d = get(), here = parts(d);
    let next = null, use = '';
    const fm = far.find(x => x.id === 'main');
    if (first && fm && fm.j !== here.get('main') && own(d)) { if (busy && busy()) throw err('later'); use = await ask(); same(); if (!use) throw err('stop'); if (busy && busy()) throw err('later'); } // 兩邊都有資料：菜單和課表用哪一份，問一次
    const now = get(), cur = first && fm ? parts(now) : here, S = new Map(now.sessions.map(s => ['s-' + s.id, s]));
    const lost = !now.sessions.length && Object.keys(base).filter(k => k !== 'main').length > 1; // 紀錄一次全不見，當成手機資料壞了，拿回來而不是跟著刪
    if (lost) for (const x of await all()) {
      if (x.id === 'main') { base.main = print(x.j); next = {main:JSON.parse(x.j)}; }
      else if (!x.del) { S.set(x.id, JSON.parse(x.j)); base[x.id] = print(x.j); next = next || {}; }
    }
    same();
    for (const x of far) {
      const p = print(x.j), mine = cur.get(x.id), touched = mine !== undefined ? print(mine) !== base[x.id] : x.id in base; // 這支手機改過或刪過
      if (x.id === 'main') {
        if (x.j === mine || p === base.main) { base.main = p; continue; }
        if (first ? use !== 'here' : !touched) { base.main = p; next = {...(next || {}), main:JSON.parse(x.j)}; }
        continue;
      }
      if (x.del) { if (mine !== undefined && !touched) { S.delete(x.id); next = next || {}; } delete base[x.id]; continue; }
      if (x.j === mine || p === base[x.id]) { if (mine !== undefined) base[x.id] = p; continue; }
      if (!touched || mine === undefined && !(x.id in base)) { S.set(x.id, JSON.parse(x.j)); base[x.id] = p; next = next || {}; }
    }
    if (next) {
      if (busy && busy()) throw err('later'); // 正在填東西，等一下再換
      const mine = Object.fromEntries(Object.entries(now).filter(([k]) => LOCAL.includes(k)));
      put({...(next.main ? {...next.main, ...mine} : now), sessions:[...S.values()].sort((a,b) => a.at - b.at)});
    }
    st.base = base; if (far.length) st.cur = far[far.length - 1].t; keep();
    const send = parts(get()), w = [...send].filter(([id, j]) => print(j) !== base[id]).map(([id, j]) => ({id, j}));
    Object.keys(base).forEach(id => { if (!send.has(id)) w.push({id, j:'null', del:true}); });
    if (w.length) await push(w);
    st.at = Date.now(); st.wait = false; keep(); return w.length;
  }
  async function all(){ const c = st.cur; st.cur = undefined; try { return await pull(); } finally { st.cur = c; } }
  function sync(){ // 同時只跑一次；跑到一半又有修改，跑完再跑一次
    clearTimeout(timer); timer = 0;
    if (!st.rt) return Promise.resolve();
    if (job) { again = true; return job; }
    set('busy');
    return job = run().then(() => set('ok'), e => { if (e.code === 'login') { delete st.rt; keep(); } if (e.code === 'later') timer = setTimeout(sync, 30000); set(e.code === 'later' || e.code === 'stop' ? '' : e.code || 'error'); if (!e.code) console.error(e); })
      .finally(() => { job = null; if (again) { again = false; return sync(); } });
  }
  function changed(ms = 30000){ if (!st.uid) return; if (!st.wait) { st.wait = true; keep(); show && show(); } clearTimeout(timer); timer = ms ? setTimeout(sync, ms) : 0; } // ms 是 0：先記著，不排時間
  return {login, back, logout, sync, changed, flush:() => { if (st.wait) return sync(); }, info:() => ({on:!!st.rt, was:!!st.uid, email:st.email || '', at:st.at || 0, wait:!!st.wait, state})};
}
