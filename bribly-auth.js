/* Bribly ID ログイン部品 (bribly-auth.js)  v1
   他のアプリに、この1行を入れて、Bribly.start({appId:'アプリ名'}) を呼ぶだけで、Bribly ID(学籍番号+パスワード)でログインできます。
     <script src="https://ken-web17.github.io/hayaken-viewer/bribly-auth.js"></script>
   使い方・データの保存のしかたは、「Bribly ID 連携ガイド」を見てください。
   ■ 本人確認(学生証・シリアルコードで確認した人かどうか)
     ・ログインした人の user.verified が true なら、本人確認ずみです。
     ・Bribly.start({ appId:'...', requireVerified:true }) とすると、本人確認がまだの人は、このアプリに入れません
       (「Briblyで本人確認をしてください」という画面が出て、onLogin は呼ばれません)。
     ・本人確認を済ませて戻ってきた人のために、Bribly.reload() で、もう一度確認できます。 */
(function () {
  'use strict';
  const SELF = (document.currentScript && document.currentScript.src) || '';
  const BASE = SELF ? SELF.replace(/[^/]*$/, '') : 'https://ken-web17.github.io/hayaken-viewer/'; // Briblyのフォルダ
  const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/firebase-';
  const load = src => new Promise((ok, ng) => {
    const s = document.createElement('script'); s.src = src; s.onload = ok;
    s.onerror = () => ng(new Error('読み込めません: ' + src)); document.head.append(s);
  });
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const B = { version: 3, user: null, appId: null, db: null, auth: null, _opt: {} };
  (typeof window !== 'undefined' ? window : globalThis).Bribly = B;

  /* ---------- Firebase の準備(Briblyと同じ設定を読み込む) ---------- */
  async function ensureFirebase() {
    if (typeof firebase !== 'undefined' && firebase.apps && firebase.apps.length) return;
    if (typeof firebase === 'undefined') await load(SDK + 'app-compat.js');
    if (!firebase.auth) await load(SDK + 'auth-compat.js');
    if (!firebase.firestore) await load(SDK + 'firestore-compat.js');
    await load(BASE + 'firebase-config.js'); // この中で firebase.initializeApp(...) が呼ばれる
    if (!firebase.apps.length) throw new Error('Firebaseの設定を読み込めませんでした');
  }

  /* ---------- ログイン ---------- */
  B.login = async function (sid, pw) {
    const k = String(sid || '').trim().toLowerCase();
    if (!/^[a-z0-9]+$/.test(k) || !pw) throw new Error('IDとパスワードを入力してください');
    let email = k + '@hayaken.app';
    try { const s = await B.db.doc('sids/' + k).get(); if (s.exists) email = s.data().email; } catch (e) { /* 古いアカウントは、この形式 */ }
    try { await B.auth.signInWithEmailAndPassword(email, pw); }
    catch (e) { throw new Error('IDまたはパスワードが違います'); }
  };
  B.signOut = () => B.auth.signOut();
  // 本人確認を済ませたあとに、もう一度、ログイン中の人の情報を読み直す(読み直した人の情報を返す)
  B.reload = async function () {
    if (!B.auth || !B.auth.currentUser) return null;
    await handleAuth(B.auth.currentUser);
    return B.user;
  };

  // ログインした人の情報(パスワードやシリアルコードなどは含めない)
  async function profile(u) {
    let pid = u.uid;
    try { const m = await B.db.doc('authmap/' + u.uid).get(); if (m.exists) pid = m.data().pid; } catch (e) { /* 古いアカウント */ }
    let s;
    try { s = await B.db.doc('users/' + pid).get(); } catch (e) { throw new Error('アカウント情報を読めませんでした'); }
    if (!s.exists) throw new Error('このアカウントは利用できません');
    const d = s.data();
    if (d.banned) throw new Error('このアカウントは利用できません');
    return { pid, uid: u.uid, sid: d.sid, last: d.last, first: d.first, name: ((d.last || '') + ' ' + (d.first || '')).trim(), verified: d.verified !== false };
  }

  let settle = null;
  async function handleAuth(u) {
    const o = B._opt;
    if (!u) {
      B.user = null; showLogin(B._msg); B._msg = '';
      if (o.onLogout) o.onLogout();
    } else {
      try {
        B.user = await profile(u); hideLogin(); idWatch(u, B.user.pid, B.signOut);
        if (o.requireVerified && !B.user.verified) { // 本人確認がまだの人は、入れない
          B.pending = B.user; B.user = null; showNeedVerify(B.pending);
        } else {
          B.pending = null; hideNeedVerify();
          if (o.onLogin) o.onLogin(B.user);
        }
      } catch (err) {
        B._msg = err.message; B.user = null; await B.auth.signOut(); return; // サインアウトのあと、もう一度ここに来る
      }
    }
    if (settle) { const r = settle; settle = null; r(B.user); }
  }

  // 開始。最初のログイン状態が決まったら、ログイン中の人(いなければ null)を返す
  B.start = async function (opt) {
    opt = opt || {};
    if (!/^[a-z0-9-]{2,40}$/.test(opt.appId || '')) throw new Error('appId は、半角の小文字・数字・ハイフン(2〜40文字)で指定してください');
    B.appId = opt.appId; B._opt = opt;
    await ensureFirebase();
    B.auth = firebase.auth(); B.db = firebase.firestore();
    await receive();
    const first = new Promise(r => { settle = r; });
    B.auth.onAuthStateChanged(handleAuth);
    return first;
  };

  /* ---------- データの保存(ルールの変更は不要) ----------
     自分だけ  : apps/<appId>/u/<pid>/d/<名前>   (本人と管理者だけが読める)
     みんなが読める自分の記録: apps/<appId>/board/<pid>   (ランキングなど。書けるのは本人だけ)
     管理者が用意した内容 : apps/<appId>/pub/<名前>      (みんなが読める。書けるのは管理者だけ) */
  const need = () => { if (!B.user) throw new Error('ログインしていません'); };
  const nm = n => { if (!/^[A-Za-z0-9_-]{1,60}$/.test(n || '')) throw new Error('名前は、半角の英数字・_・-(60文字まで)にしてください'); return n; };
  const udoc = n => B.db.doc('apps/' + B.appId + '/u/' + B.user.pid + '/d/' + nm(n));
  B.save = async (n, data) => { need(); await udoc(n).set(data, { merge: true }); };   // 書き込み(いまある項目に、つけ足す)
  B.load = async n => { need(); const s = await udoc(n).get(); return s.exists ? s.data() : null; };
  B.remove = async n => { need(); await udoc(n).delete(); };
  B.board = {
    set: async data => { need(); await B.db.doc('apps/' + B.appId + '/board/' + B.user.pid).set(Object.assign({}, data, { pid: B.user.pid, name: B.user.name, at: Date.now() }), { merge: true }); },
    all: async () => { need(); return (await B.db.collection('apps/' + B.appId + '/board').get()).docs.map(d => Object.assign({ id: d.id }, d.data())); }
  };
  B.pub = async n => { need(); const s = await B.db.doc('apps/' + B.appId + '/pub/' + nm(n)).get(); return s.exists ? s.data() : null; };

  /* ---------- 画面(ログインの窓と、名前・ログアウトの表示) ---------- */
// Bribly ID でログアウトしたら、このサービスもログアウトする
let idStop=null;
async function idWatch(u,pid,out){
  if(idStop)idStop();
  const at=Date.parse((await u.getIdTokenResult()).authTime);
  idStop=B.db.doc('apps/_id/u/'+pid+'/d/session').onSnapshot(s=>{const l=s.exists&&s.data().logoutAt;if(l&&l.toMillis&&l.toMillis()>at){idStop();out()}},()=>{});
}
  /* ---------- 画面(Bribly ID のページへ移動してログインする) ---------- */
  let box = null;
  const idUrl = () => B._opt.idUrl;
  function go() {
    const st = Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessionStorage.setItem('bribly_state', st);
    location.href = idUrl() + '?' + new URLSearchParams({ back: location.href.split('#')[0], state: st });
  }
  function screen(text, label, act) {
    if (B._opt.ui === false) return;
    if (!document.body) { document.addEventListener('DOMContentLoaded', () => screen(text, label, act)); return; }
    if (!box) { box = document.createElement('div'); box.id = 'bribly-login'; document.body.append(box); }
    if (!customElements.get('bribly-button') && !document.getElementById('bribly-btnjs')) { const s = document.createElement('script'); s.id = 'bribly-btnjs'; s.src = idUrl() + 'button.js'; document.head.append(s); }
    // Bribly のログイン画面と同じ形(背景の色・ロゴ・名前・読み方だけ、サービスごとに変えられる)
    const o = B._opt, c = /^#[0-9a-fA-F]{6}$/.test(o.color || '') ? o.color : '#1d4ed8';
    box.innerHTML = '<style>#bribly-login{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;background:' + c + ';font-family:system-ui,"Hiragino Sans","Yu Gothic",sans-serif;color:#0f172a}'
      + '#bribly-login .bx{background:#fff;border-radius:20px;padding:30px 24px;width:100%;max-width:430px;box-shadow:0 24px 60px #0005}#bribly-login .br{display:flex;align-items:center;gap:10px;font-size:30px;font-weight:800}#bribly-login .kn{font-size:12px;color:#64748b;margin:0 0 14px 54px}#bribly-login p.ms{font-size:14px;margin:12px 0}</style>'
      + '<div class="bx"><div class="br"><svg width="44" height="44" viewBox="0 0 40 40" style="flex:none"><rect width="40" height="40" rx="10" fill="' + c + '"/><path d="M8 12c4-2 8-2 12 1v16c-4-3-8-3-12-1zM32 12c-4-2-8-2-12 1v16c4-3 8-3 12-1z" fill="#fff"/></svg><span></span></div><p class="kn"></p><p class="ms"></p><bribly-button></bribly-button></div>';
    box.querySelector('.br span').textContent = o.name || 'Bribly ID';
    box.querySelector('.kn').textContent = o.sub || '';
    box.querySelector('p.ms').textContent = text;
    box.querySelector('bribly-button').textContent = label;
    box.querySelector('bribly-button').onclick = act;
    box.style.display = 'flex';
  }
  const showLogin = msg => screen(msg || (B._opt.name ? B._opt.name + ' を使うには、ログインしてください' : 'ログインしてください'), 'Bribly IDでログイン', go);
  const showNeedVerify = () => screen('本人確認が済んだ人だけが使えます。Bribly IDで確認して、戻ったらページを開き直してください。', 'Bribly IDを管理', () => { location.href = idUrl(); });
  function hideLogin() { if (box) box.style.display = 'none'; }
  const hideNeedVerify = () => {};
  // IDのページから戻ってきたときの受け取り(自分が始めたログインだけ受け付ける)
  async function receive() {
    const h = new URLSearchParams(location.hash.slice(1)), t = h.get('bribly_token');
    if (!t) return;
    history.replaceState(null, '', location.pathname + location.search);
    if (h.get('state') !== sessionStorage.getItem('bribly_state')) { B._msg = 'もう一度ログインしてください'; return; }
    sessionStorage.removeItem('bribly_state');
    try { await B.auth.signInWithCustomToken(t); } catch (e) { B._msg = 'ログインできませんでした'; }
  }

  // 「〇〇さん ログアウト」を、指定した場所に表示する
  B.badge = function (el) {
    if (typeof el === 'string') el = document.querySelector(el);
    if (!el || !B.user) return;
    el.innerHTML = '<span>' + esc(B.user.name) + ' さん</span> <button type="button" style="margin-left:8px;padding:4px 10px">ログアウト</button>';
    el.querySelector('button').onclick = () => B.signOut();
  };
})();
