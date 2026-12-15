/* MyMyMe 간단 로그인 + 서버 지갑 (Cloudflare Worker + D1)
 * 로그인 방법 3가지: 구글(ID 토큰), 카카오(인가 코드, 회원번호만), 이메일 + 비밀번호(12/13~)
 *   이메일 가입: 이메일·비밀번호 입력 → 메일로 6자리 코드(15분) → 코드가 맞으면 가입 완료·로그인. 비밀번호 찾기도 같은 흐름(코드로 주인 확인 후 새 비밀번호).
 *   비밀번호는 PBKDF2-SHA256(10만 회, 무작위 소금)으로 복원할 수 없게 저장. 같은 이메일 5번 틀리면 10분 막힘, 같은 IP 30번/10분.
 *   예전 링크·코드 로그인(/auth/email, /api/auth/email/send·code)은 이미 보낸 메일을 위해 남겨 둔다(화면에서는 더 안 씀).
 * - 받는 정보: 구글 고유번호·이메일 / 카카오 회원번호만 / 이메일 링크는 이메일만. 이름·사진·생일·전화번호는 받지 않는다.
 * - 세션: 무작위 토큰을 HttpOnly 쿠키(mm_s, 90일)로, 서버에는 HMAC 해시만 저장.
 * - 같은 이메일로 다른 방법 가입이 있으면 바로 합치지 않고 이용자에게 묻는다(pending 표).
 * - 테스트 답은 받지 않는다. 지갑은 코인(무료/유상 분리)과 열람권만.
 * 필요한 설정(샘이 클라우드플레어에 직접): D1 바인딩 DB, 변수 GOOGLE_CLIENT_ID(wrangler.jsonc), 비밀 SESSION_SECRET·KAKAO_REST_KEY·MAIL_API_KEY(+ 카카오 클라이언트 시크릿을 켰다면 KAKAO_CLIENT_SECRET).
 * 카카오 리다이렉트 URI는 [앱] > [플랫폼 키] > 쓰는 REST API 키 상세 > '카카오 로그인 리다이렉트 URI'에 https://mymyme.app/auth/kakao/callback (2025-12-03 개편 위치).
 * 하나라도 없으면 그 방법은 꺼진 채로(config에 false) 응답한다.
 * 12/10 결제사 심사용 계정: 비밀 REVIEW_ID·REVIEW_PASS(샘이 클라우드플레어에 직접)가 있을 때만, 그 계정 하나만 아이디·비밀번호로 들어온다(/?review=1).
 *   일반 회원은 여전히 비밀번호가 없다. 5번 틀리면 10분 막힘. 결제 미리 써 보기 허용: 심사용 계정 + 비밀 PAY_TEST_EMAILS(쉼표 목록). PAY_OPEN=1이면 모두. */
import { payKeyState } from './payapi.js';
import { plusInfo } from './plus.js';
const SITE = 'https://mymyme.app';
const DAY = 864e5, SESSION_DAYS = 90, DEVICE_DAYS = 365, EMAIL_MIN = 15, MIGRATE_MAX = 500;
const ITEMS = ['ny2027', 'group', 'brainx', 'moneyx', 'aix', 'genx', 'templex', 'palmx', 'adhdx', 'careerx', 'burnoutx', 'lovex', 'attachx', 'sokx'];
const enc = new TextEncoder();
const J = (o, s, h) => new Response(JSON.stringify(o), { status: s || 200, headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, h || {}) });
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
const rand = (n) => b64u(crypto.getRandomValues(new Uint8Array(n || 32)));
const now = () => Date.now();
const okEmail = (e) => /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[a-z]{2,}$/i.test(e || '');
const mask = (e) => { if (!e) return ''; const [a, d] = e.split('@'); return a.slice(0, 1) + '•••@' + d; };
const LANGS = ['ko', 'en', 'ja', 'zh-CN', 'zh-TW', 'th', 'vi', 'es'];
const NOTIFY = ['hanseal'];   // 출시 알림을 받을 수 있는 주제

async function hmac(env, s) {
  const k = await crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', k, enc.encode(s)));
}
function cookie(req, name) { const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)')); return m ? m[1] : ''; }
const setCookie = (name, val, maxAge, path) => name + '=' + val + '; Path=' + (path || '/') + '; Max-Age=' + maxAge + '; HttpOnly; Secure; SameSite=Lax';

let READY = false;
async function schema(db) {
  if (READY) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT, lang TEXT, created INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS identities (provider TEXT, sub TEXT, user_id TEXT, email TEXT, created INTEGER, PRIMARY KEY (provider, sub))'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_ident_email ON identities (email)'),
    db.prepare('CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id TEXT, expires INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS email_tokens (id TEXT PRIMARY KEY, email TEXT, lang TEXT, expires INTEGER, used INTEGER DEFAULT 0, created INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS email_codes (email TEXT PRIMARY KEY, code TEXT, lang TEXT, expires INTEGER, tries INTEGER DEFAULT 0)'),
    db.prepare('CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, user_id TEXT, expires INTEGER, created INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS pending (id TEXT PRIMARY KEY, provider TEXT, sub TEXT, email TEXT, user_id TEXT, lang TEXT, expires INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS wallet (user_id TEXT PRIMARY KEY, free INTEGER DEFAULT 0, paid INTEGER DEFAULT 0, own TEXT DEFAULT \'[]\', migrated INTEGER DEFAULT 0, updated INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS results (user_id TEXT, k TEXT, v TEXT, updated INTEGER, PRIMARY KEY (user_id, k))'),   // 로그인 이용자 결과 보관(results.js)
    db.prepare('CREATE TABLE IF NOT EXISTS prefs (user_id TEXT PRIMARY KEY, mkt INTEGER DEFAULT 0, mkt_at INTEGER, notify TEXT DEFAULT \'\', updated INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS passwords (email TEXT PRIMARY KEY, hash TEXT, updated INTEGER)'),   // 이메일 로그인 비밀번호(해시만)
    db.prepare('CREATE TABLE IF NOT EXISTS pw_pending (email TEXT PRIMARY KEY, code TEXT, hash TEXT, lang TEXT, expires INTEGER, tries INTEGER DEFAULT 0, created INTEGER, sends INTEGER DEFAULT 1)'),   // 가입·비밀번호 찾기 코드 대기
    db.prepare('CREATE TABLE IF NOT EXISTS login_fail (k TEXT PRIMARY KEY, n INTEGER, until INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, at INTEGER, op TEXT, pool TEXT, amt INTEGER, item TEXT)')
  ]);
  try { await db.prepare('ALTER TABLE prefs ADD COLUMN kch INTEGER DEFAULT 0').run(); } catch (e) {}   // 카카오톡 채널 친구 여부(카카오 로그인 회원만, 동의했을 때)
  READY = true;
}
function cfg(env) {
  const base = !!(env.DB && env.SESSION_SECRET);
  return { review: base && !!(env.REVIEW_ID && env.REVIEW_PASS), payKeys: payKeyState(env), on: base, google: base && env.GOOGLE_CLIENT_ID ? env.GOOGLE_CLIENT_ID : '', kakao: base && !!env.KAKAO_REST_KEY, email: base && !!env.MAIL_API_KEY, kch: /^_[A-Za-z0-9]{3,20}$/.test(env.KAKAO_CHANNEL || '') ? env.KAKAO_CHANNEL : '' };   // kch: 카카오톡 채널 공개 ID(예: _xYzAb) — '카카오톡으로 소식 받기'(채널 친구 추가) 버튼
}

/* 다른 모듈(푸시 구독·회원 관리)에서 쓰는 도우미 */
export async function authUid(req, env) { if (!env.DB || !env.SESSION_SECRET) return null; await schema(env.DB); return sessionUser(req, env); }
export async function authSchema(env) { await schema(env.DB); }
export async function unsubSig(env, uid) { return (await hmac(env, 'unsub:' + uid)).slice(0, 22); }
async function sessionUser(req, env) {
  const t = cookie(req, 'mm_s'); if (!t) return null;
  const row = await env.DB.prepare('SELECT user_id, expires FROM sessions WHERE id = ?').bind(await hmac(env, t)).first();
  if (!row || row.expires < now()) return null;
  return row.user_id;
}
async function newSession(env, uid) {
  const t = rand(32);
  await env.DB.prepare('INSERT INTO sessions (id, user_id, expires) VALUES (?, ?, ?)').bind(await hmac(env, t), uid, now() + SESSION_DAYS * DAY).run();
  return setCookie('mm_s', t, SESSION_DAYS * 86400);
}
/* 로그인 마무리: 이미 연결된 계정 → 로그인 / 같은 이메일 계정이 따로 있으면 → 합칠지 묻기(pending) / 없으면 → 새 계정 */
async function finish(env, provider, sub, email, lang, age14) {
  const db = env.DB, hit = await db.prepare('SELECT user_id FROM identities WHERE provider = ? AND sub = ?').bind(provider, sub).first();
  if (hit) return { uid: hit.user_id };
  if (email) {
    const same = await db.prepare('SELECT user_id FROM identities WHERE email = ? LIMIT 1').bind(email).first();
    if (same) {
      const pid = rand(24);
      await db.prepare('INSERT INTO pending (id, provider, sub, email, user_id, lang, expires) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(await hmac(env, pid), provider, sub, email, same.user_id, lang, now() + 15 * 6e4).run();
      return { merge: pid };
    }
  }
  if (!age14) return { err: 'age' };
  const uid = rand(16);
  await db.batch([
    db.prepare('INSERT INTO users (id, email, lang, created) VALUES (?, ?, ?, ?)').bind(uid, email || null, lang, now()),
    db.prepare('INSERT INTO identities (provider, sub, user_id, email, created) VALUES (?, ?, ?, ?, ?)').bind(provider, sub, uid, email || null, now()),
    db.prepare('INSERT INTO wallet (user_id, updated) VALUES (?, ?)').bind(uid, now())
  ]);
  return { uid, fresh: true };
}

/* 구글 ID 토큰 확인: 구글 공개키(JWKS)로 RS256 서명·aud·iss·exp를 직접 검증 */
let JWKS = null, JWKS_AT = 0;
async function googleVerify(env, idt) { try { return await googleVerify0(env, idt); } catch (e) { return null; } }
async function googleVerify0(env, idt) {
  const [h, p, s] = String(idt || '').split('.'); if (!s) return null;
  const head = JSON.parse(new TextDecoder().decode(unb64u(h))), body = JSON.parse(new TextDecoder().decode(unb64u(p)));
  if (!JWKS || now() - JWKS_AT > 3600e3) { JWKS = (await (await fetch('https://www.googleapis.com/oauth2/v3/certs')).json()).keys; JWKS_AT = now(); }
  const jwk = JWKS.find((k) => k.kid === head.kid); if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64u(s), enc.encode(h + '.' + p)))) return null;
  if (body.aud !== env.GOOGLE_CLIENT_ID || !['accounts.google.com', 'https://accounts.google.com'].includes(body.iss) || body.exp * 1000 < now()) return null;
  return { sub: String(body.sub), email: body.email_verified ? String(body.email || '').toLowerCase() : '' };
}

/* 이미 로그인한 계정에 다른 로그인 방법을 붙인다. 그 방법이 다른 계정에 이미 쓰이고 있으면 붙이지 않는다(taken) */
async function linkTo(env, uid, provider, sub, email) {
  const hit = await env.DB.prepare('SELECT user_id FROM identities WHERE provider = ? AND sub = ?').bind(provider, sub).first();
  if (hit) return hit.user_id === uid ? { ok: true } : { ok: false, reason: 'taken' };
  await env.DB.prepare('INSERT INTO identities (provider, sub, user_id, email, created) VALUES (?, ?, ?, ?, ?)').bind(provider, sub, uid, email || null, now()).run();
  if (email) await env.DB.prepare('UPDATE users SET email = COALESCE(email, ?) WHERE id = ?').bind(email, uid).run();
  return { ok: true };
}
/* 결제를 미리 써 볼 수 있는 계정인지(출시 전): 심사용 계정 또는 PAY_TEST_EMAILS에 적힌 이메일 */
export function payAllowed(env, email, providers) {
  if (String(env.PAY_OPEN || '') === '1') return true;
  if ((providers || []).indexOf('review') >= 0) return true;
  const list = String(env.PAY_TEST_EMAILS || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  return !!(email && list.indexOf(String(email).toLowerCase()) >= 0);
}
/* 비밀번호: PBKDF2-SHA256 10만 회(워커가 허용하는 최대), 16바이트 소금 → 'p1$반복$소금$해시' */
const PW_ITER = 100000;
async function pwHash(pw, salt, iter) {
  salt = salt || rand(16); iter = iter || PW_ITER;
  const k = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: iter }, k, 256);
  return 'p1$' + iter + '$' + salt + '$' + b64u(bits);
}
async function pwCheck(env, pw, stored) {
  const [v, it, salt] = String(stored || '').split('$'); if (v !== 'p1' || !salt) return false;
  return same(env, await pwHash(pw, salt, +it), stored);
}
const okPw = (pw) => typeof pw === 'string' && pw.length >= 8 && pw.length <= 72;
async function failHit(env, k) { const r = await env.DB.prepare('SELECT n, until FROM login_fail WHERE k = ?').bind(k).first(); return r && r.until > now() ? r.n : 0; }
async function failAdd(env, k, ttl) { await env.DB.prepare('INSERT INTO login_fail (k, n, until) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = CASE WHEN until > ? THEN n + 1 ELSE 1 END, until = CASE WHEN until > ? THEN until ELSE excluded.until END').bind(k, now() + ttl, now(), now()).run(); }
async function sessionReply(env, r, extra) {
  if (r.err) return J({ ok: false, reason: 'age' }, 400);
  if (r.merge) return J(Object.assign({ ok: true, merge: r.merge }, extra || {}));
  return J(Object.assign({ ok: true, fresh: !!r.fresh }, extra || {}), 200, { 'Set-Cookie': await newSession(env, r.uid) });
}
async function same(env, a, b) { return (await hmac(env, 'cmp:' + a)) === (await hmac(env, 'cmp:' + b)); }   // 길이·글자에 따라 걸리는 시간이 달라지지 않게 해시끼리 비교
async function me(env, uid) {
  const u = await env.DB.prepare('SELECT id, email, created FROM users WHERE id = ?').bind(uid).first(); if (!u) return null;
  const ids = (await env.DB.prepare('SELECT provider FROM identities WHERE user_id = ?').bind(uid).all()).results.map((r) => r.provider);
  const w = await env.DB.prepare('SELECT free, paid, own, migrated FROM wallet WHERE user_id = ?').bind(uid).first() || { free: 0, paid: 0, own: '[]', migrated: 0 };
  const pf = await env.DB.prepare('SELECT mkt, notify FROM prefs WHERE user_id = ?').bind(uid).first() || { mkt: 0, notify: '' };
  const payOk = payAllowed(env, u.email, ids);
  const plus = await plusInfo(env, uid).catch(() => ({ active: false }));
  return { plus, pay: { allowed: payOk, open: String(env.PAY_OPEN || '') === '1' }, user: { email: ids.indexOf('review') >= 0 ? '' : mask(u.email), review: ids.indexOf('review') >= 0, providers: ids, since: u.created, mkt: !!pf.mkt, notify: (pf.notify || '').split(',').filter(Boolean) }, wallet: { free: w.free, paid: w.paid, own: JSON.parse(w.own || '[]'), migrated: !!w.migrated } };
}
async function sendMail(env, to, link, lang, code) {
  const T = {
    ko: ['마이마이미 로그인', '아래 버튼을 누르면 로그인돼요. 링크는 15분 동안만 쓸 수 있어요.', '로그인하기', '직접 요청하지 않았다면 이 메일은 무시해 주세요.'],
    en: ['Sign in to MyMyMe', 'Tap the button to sign in. The link works for 15 minutes.', 'Sign in', "If you didn't ask for this, you can ignore this email."],
    ja: ['MyMyMe ログイン', 'ボタンを押すとログインできます。リンクの有効期限は15分です。', 'ログイン', '心当たりがない場合は、このメールを無視してください。'],
    'zh-CN': ['登录 MyMyMe', '点击下方按钮即可登录。链接15分钟内有效。', '登录', '如果不是你本人操作，请忽略这封邮件。'],
    'zh-TW': ['登入 MyMyMe', '點擊下方按鈕即可登入。連結15分鐘內有效。', '登入', '如果不是你本人操作，請忽略這封郵件。'],
    th: ['เข้าสู่ระบบ MyMyMe', 'แตะปุ่มด้านล่างเพื่อเข้าสู่ระบบ ลิงก์ใช้ได้ 15 นาที', 'เข้าสู่ระบบ', 'ถ้าคุณไม่ได้ขอ โปรดเพิกเฉยต่ออีเมลนี้'],
    es: ['Inicia sesión en MyMyMe', 'Pulsa el botón de abajo para iniciar sesión. El enlace es válido durante 15 minutos.', 'Iniciar sesión', 'Si no lo solicitaste, ignora este correo.'],
    vi: ['Đăng nhập MyMyMe', 'Nhấn nút bên dưới để đăng nhập. Liên kết có hiệu lực trong 15 phút.', 'Đăng nhập', 'Nếu bạn không yêu cầu, hãy bỏ qua email này.'],
  }[lang] || null;
  let t = T || ['마이마이미 로그인', '아래 버튼을 누르면 로그인돼요. 링크는 15분 동안만 쓸 수 있어요.', '로그인하기', '직접 요청하지 않았다면 이 메일은 무시해 주세요.'];
  if (!link) {   // 12/13 이메일+비밀번호 가입·비밀번호 찾기: 코드만
    const K = { ko: ['마이마이미 이메일 인증', '아래 6자리 코드를 마이마이미 화면에 넣어 주세요. 15분 동안만 쓸 수 있어요.'], en: ['Verify your email for MyMyMe', 'Enter the 6-digit code below on the MyMyMe screen. It works for 15 minutes.'], ja: ['MyMyMe メール認証', '下の6桁のコードをMyMyMeの画面に入力してください。有効期限は15分です。'], 'zh-CN': ['MyMyMe 邮箱验证', '请在 MyMyMe 页面输入下方的6位验证码。15分钟内有效。'], 'zh-TW': ['MyMyMe 信箱驗證', '請在 MyMyMe 頁面輸入下方的6位驗證碼。15分鐘內有效。'], th: ['ยืนยันอีเมลสำหรับ MyMyMe', 'กรอกรหัส 6 หลักด้านล่างในหน้าจอ MyMyMe รหัสใช้ได้ 15 นาที'], vi: ['Xác minh email cho MyMyMe', 'Nhập mã 6 số bên dưới trên màn hình MyMyMe. Mã có hiệu lực trong 15 phút.'], es: ['Verifica tu correo para MyMyMe', 'Introduce el código de 6 dígitos de abajo en la pantalla de MyMyMe. Es válido durante 15 minutos.'] }[lang] || ['마이마이미 이메일 인증', '아래 6자리 코드를 마이마이미 화면에 넣어 주세요. 15분 동안만 쓸 수 있어요.'];
    t = [K[0], K[1], '', t[3]];
  }
  const C = { ko: '앱에서 로그인 중이라면 이 코드를 넣어 주세요', en: 'Signing in from the app? Enter this code', ja: 'アプリでログイン中ならこのコードを入力してください', 'zh-CN': '如果在应用中登录，请输入此验证码', 'zh-TW': '如果在應用程式中登入，請輸入此驗證碼', th: 'ถ้ากำลังเข้าสู่ระบบในแอป ให้กรอกรหัสนี้', vi: 'Nếu bạn đang đăng nhập trong ứng dụng, hãy nhập mã này', es: '¿Estás iniciando sesión desde la app? Introduce este código' }[lang] || '앱에서 로그인 중이라면 이 코드를 넣어 주세요';
  const html = '<div style="font-family:sans-serif;max-width:440px;margin:0 auto;padding:24px;color:#1E2033"><h2 style="margin:0 0 12px">' + t[0] + '</h2><p>' + t[1] + '</p>' + (code ? (link ? '<p style="margin:16px 0 4px;color:#5B5E73;font-size:13px">' + C + '</p>' : '') + '<p style="font-size:30px;font-weight:800;letter-spacing:6px;margin:0 0 16px">' + code + '</p>' : '') + (link ? '<p><a href="' + link + '" style="display:inline-block;background:#4B3FC7;color:#fff;padding:12px 20px;border-radius:12px;text-decoration:none;font-weight:700">' + t[2] + '</a></p>' : '') + '<p style="color:#8A8DA3;font-size:12px">' + t[3] + '</p></div>';
  if (env.MAIL_API_KEY === 'dev-log') { console.log('[dev-log] login link for ' + to + ': ' + link + ' code ' + code); return true; }   // 로컬 시험 전용(실제 발송 안 함)
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + env.MAIL_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: 'MyMyMe <login@mymyme.app>', to: [to], subject: t[0], html }) });
  return r.ok;
}
const back = (q, extra) => new Response(null, { status: 302, headers: Object.assign({ Location: SITE + '/?auth=' + q, 'cache-control': 'no-store' }, extra || {}) });
async function landing(env, res, lang) {   // 리다이렉트 방식(카카오·이메일) 로그인 결과를 홈으로 돌려보낸다
  if (res.err) return back('age');
  if (res.merge) return back('merge&t=' + encodeURIComponent(res.merge));
  return back(res.fresh ? 'new' : 'ok', { 'Set-Cookie': await newSession(env, res.uid) });
}

export async function authApi(req, env, url) {
  const p = url.pathname, c = cfg(env);
  if (p === '/api/auth/config') return J(Object.assign({ ok: true }, c));
  if (!c.on) return J({ ok: false, reason: 'off' }, 503);
  await schema(env.DB);
  const post = req.method === 'POST';
  if (post && req.headers.get('origin') !== url.origin) return J({ ok: false, reason: 'origin' }, 403);   // 다른 사이트에서 보내는 요청 막기
  const body = post ? await req.json().catch(() => ({})) : {};
  const lang = LANGS.includes(body.lang || url.searchParams.get('lang')) ? (body.lang || url.searchParams.get('lang')) : 'ko';

  if (p === '/api/auth/me') { const uid = await sessionUser(req, env); const m = uid && await me(env, uid); return J(m ? Object.assign({ ok: true }, m) : { ok: false }); }

  if (p === '/api/auth/google' && post && c.google) {
    const g = await googleVerify(env, body.credential); if (!g) return J({ ok: false, reason: 'token' }, 401);
    if (body.link) { const lu = await sessionUser(req, env); if (!lu) return J({ ok: false, reason: 'login' }, 401); return J(await linkTo(env, lu, 'google', g.sub, g.email)); }
    const r = await finish(env, 'google', g.sub, g.email, lang, !!body.age14);
    if (r.err) return J({ ok: false, reason: 'age' }, 400);
    if (r.merge) return J({ ok: true, merge: r.merge });
    return J({ ok: true, fresh: !!r.fresh }, 200, { 'Set-Cookie': await newSession(env, r.uid) });
  }

  if (p === '/auth/kakao/start' && c.kakao) {
    const st = rand(16) + '.' + (url.searchParams.get('age14') === '1' ? 1 : 0) + '.' + lang + (url.searchParams.get('link') === '1' ? '.link' : '');
    const to = 'https://kauth.kakao.com/oauth/authorize?response_type=code&client_id=' + encodeURIComponent(env.KAKAO_REST_KEY) + '&redirect_uri=' + encodeURIComponent(SITE + '/auth/kakao/callback') + '&state=' + encodeURIComponent(st);
    return new Response(null, { status: 302, headers: { Location: to, 'Set-Cookie': setCookie('mm_k', st, 600, '/auth/kakao'), 'cache-control': 'no-store' } });
  }
  if (p === '/auth/kakao/callback' && c.kakao) {
    const st = url.searchParams.get('state') || '', code = url.searchParams.get('code');
    if (!code || !st || st !== decodeURIComponent(cookie(req, 'mm_k'))) return back('err');
    const tk = await (await fetch('https://kauth.kakao.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body: new URLSearchParams(Object.assign({ grant_type: 'authorization_code', client_id: env.KAKAO_REST_KEY, redirect_uri: SITE + '/auth/kakao/callback', code }, env.KAKAO_CLIENT_SECRET ? { client_secret: env.KAKAO_CLIENT_SECRET } : {})) })).json().catch(() => ({}));
    if (!tk.access_token) return back('err');
    const u = await (await fetch('https://kapi.kakao.com/v2/user/me', { headers: { Authorization: 'Bearer ' + tk.access_token } })).json().catch(() => ({}));
    if (!u.id) return back('err');
    const [, a14, lg, lk] = st.split('.');
    if (lk === 'link') {   // 로그인한 계정에 카카오를 '연결'
      const lu = await sessionUser(req, env); if (!lu) return back('err');
      const r = await linkTo(env, lu, 'kakao', String(u.id), ''); return back(r.ok ? 'linked' : r.reason === 'taken' ? 'taken' : 'err');
    }
    const fr = await finish(env, 'kakao', String(u.id), '', LANGS.includes(lg) ? lg : 'ko', a14 === '1');   // 카카오는 회원번호만(이메일 동의 안 받음)
    if (fr.uid && c.kch) {   // 카카오톡 채널 친구인지(이용자가 '채널 추가 상태' 제공에 동의한 경우만 알 수 있음). 실패해도 로그인은 그대로
      try {
        const ch = await (await fetch('https://kapi.kakao.com/v2/api/talk/channels?channel_public_ids=' + encodeURIComponent(JSON.stringify([c.kch])), { headers: { Authorization: 'Bearer ' + tk.access_token } })).json();
        const rel = ch && Array.isArray(ch.channels) && ch.channels[0] ? ch.channels[0].relation : '';
        if (rel) await env.DB.prepare('INSERT INTO prefs (user_id, kch, updated) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET kch = excluded.kch, updated = excluded.updated').bind(fr.uid, rel === 'ADDED' ? 1 : 0, now()).run();
      } catch (e) {}
    }
    return landing(env, fr);
  }

  if (p === '/api/auth/review' && post) {   // 결제사 심사용 계정 하나만 아이디·비밀번호 로그인
    if (!c.review) return J({ ok: false, reason: 'off' }, 404);
    const ip = req.headers.get('cf-connecting-ip') || '', fk = 'rv-fail:' + ip + ':' + Math.floor(now() / 600000);
    const fails = env.PUSH && ip ? (+(await env.PUSH.get(fk)) || 0) : 0;
    if (fails >= 5) return J({ ok: false, reason: 'wait' }, 429);
    const ok = (await same(env, String(body.id || '').trim().toLowerCase(), String(env.REVIEW_ID).trim().toLowerCase())) && (await same(env, String(body.pass || ''), String(env.REVIEW_PASS)));
    if (!ok) { if (env.PUSH && ip) await env.PUSH.put(fk, String(fails + 1), { expirationTtl: 900 }); return J({ ok: false, reason: 'wrong' }, 401); }
    const res = await finish(env, 'review', 'review', '', lang, true);
    return J(Object.assign({ ok: true }, await me(env, res.uid)), 200, { 'Set-Cookie': await newSession(env, res.uid) });
  }
  if (p === '/api/auth/email/start' && post && c.email) {   // 가입(join)·비밀번호 찾기(reset): 비밀번호를 미리 받아 두고 메일로 코드
    const email = String(body.email || '').trim().toLowerCase(), mode = body.mode === 'reset' ? 'reset' : 'join';
    if (!okEmail(email)) return J({ ok: false, reason: 'email' }, 400);
    if (!okPw(body.pass)) return J({ ok: false, reason: 'pw' }, 400);
    if (mode === 'join' && !body.age14) return J({ ok: false, reason: 'age' }, 400);
    const has = await env.DB.prepare('SELECT 1 AS x FROM passwords WHERE email = ?').bind(email).first();
    if (mode === 'join' && has) return J({ ok: false, reason: 'exists' }, 409);   // 이미 비밀번호로 가입한 주소 → 로그인 또는 비밀번호 찾기
    const old = await env.DB.prepare('SELECT created, sends FROM pw_pending WHERE email = ?').bind(email).first();
    const sends = old && old.created > now() - 3600e3 ? old.sends + 1 : 1;
    if (sends > 3) return J({ ok: false, reason: 'limit' }, 429);   // 같은 주소로 한 시간에 3번까지
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
    await env.DB.prepare('INSERT OR REPLACE INTO pw_pending (email, code, hash, lang, expires, tries, created, sends) VALUES (?, ?, ?, ?, ?, 0, ?, ?)')
      .bind(email, await hmac(env, 'pw:' + email + ':' + code), await pwHash(body.pass), lang + (body.age14 ? '|14' : ''), now() + EMAIL_MIN * 6e4, sends > 1 && old ? old.created : now(), sends).run();
    const ok = await sendMail(env, email, '', lang, code).catch(() => false);
    return ok ? J({ ok: true }) : J({ ok: false, reason: 'mail' }, 502);
  }
  if (p === '/api/auth/email/verify' && post && c.email) {   // 코드가 맞으면 비밀번호 저장 + 로그인(가입이면 계정 생성)
    const email = String(body.email || '').trim().toLowerCase(), code = String(body.code || '').replace(/\D/g, '');
    const row = await env.DB.prepare('SELECT code, hash, lang, expires, tries FROM pw_pending WHERE email = ?').bind(email).first();
    if (!row || row.expires < now() || row.tries >= 5) return J({ ok: false, reason: 'expired' }, 400);
    if (row.code !== await hmac(env, 'pw:' + email + ':' + code)) { await env.DB.prepare('UPDATE pw_pending SET tries = tries + 1 WHERE email = ?').bind(email).run(); return J({ ok: false, reason: 'code' }, 400); }
    await env.DB.batch([
      env.DB.prepare('DELETE FROM pw_pending WHERE email = ?').bind(email),
      env.DB.prepare('INSERT INTO passwords (email, hash, updated) VALUES (?, ?, ?) ON CONFLICT(email) DO UPDATE SET hash = excluded.hash, updated = excluded.updated').bind(email, row.hash, now()),
      env.DB.prepare('DELETE FROM login_fail WHERE k = ?').bind('pw:' + email)
    ]);
    const [lg, a14] = String(row.lang || 'ko').split('|');
    const idt = await env.DB.prepare("SELECT 1 AS x FROM identities WHERE provider = 'email' AND sub = ?").bind(email).first();
    return sessionReply(env, await finish(env, 'email', email, email, lg, a14 === '14' || !!idt));
  }
  if (p === '/api/auth/email/login' && post && c.email) {   // 이메일 + 비밀번호 로그인
    const email = String(body.email || '').trim().toLowerCase(), ip = req.headers.get('cf-connecting-ip') || '';
    if (!okEmail(email) || typeof body.pass !== 'string') return J({ ok: false, reason: 'wrong' }, 401);
    if ((await failHit(env, 'pw:' + email)) >= 5 || (ip && (await failHit(env, 'ip:' + ip)) >= 30)) return J({ ok: false, reason: 'wait' }, 429);
    const row = await env.DB.prepare('SELECT hash FROM passwords WHERE email = ?').bind(email).first();
    if (!row) {   // 비밀번호가 없는 주소: 예전 링크 가입자면 '비밀번호 정하기'로 안내, 아니면 틀린 것과 같은 답(가입 여부를 드러내지 않음)
      const old = await env.DB.prepare("SELECT 1 AS x FROM identities WHERE provider = 'email' AND sub = ?").bind(email).first();
      if (!old) { await failAdd(env, 'pw:' + email, 6e5); if (ip) await failAdd(env, 'ip:' + ip, 6e5); }
      return J({ ok: false, reason: old ? 'nopw' : 'wrong' }, 401);
    }
    if (!(await pwCheck(env, body.pass, row.hash))) { await failAdd(env, 'pw:' + email, 6e5); if (ip) await failAdd(env, 'ip:' + ip, 6e5); return J({ ok: false, reason: 'wrong' }, 401); }
    await env.DB.prepare('DELETE FROM login_fail WHERE k = ?').bind('pw:' + email).run();
    return sessionReply(env, await finish(env, 'email', email, email, lang, true));
  }
  if (p === '/api/auth/email/send' && post && c.email) {
    const email = String(body.email || '').trim().toLowerCase();
    if (!okEmail(email)) return J({ ok: false, reason: 'email' }, 400);
    const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM email_tokens WHERE email = ? AND created > ?').bind(email, now() - 3600e3).first();
    if (recent && recent.n >= 3) return J({ ok: false, reason: 'limit' }, 429);   // 같은 주소로 한 시간에 3번까지
    const t = rand(32);
    await env.DB.prepare('INSERT INTO email_tokens (id, email, lang, expires, created) VALUES (?, ?, ?, ?, ?)').bind(await hmac(env, t), email, lang + (body.age14 ? '|14' : ''), now() + EMAIL_MIN * 6e4, now()).run();
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');   // 앱(설치한 웹앱) 안에서 넣는 6자리 코드: 메일 링크가 브라우저로 열려도 앱에서 로그인되게
    await env.DB.prepare('INSERT OR REPLACE INTO email_codes (email, code, lang, expires, tries) VALUES (?, ?, ?, ?, 0)').bind(email, await hmac(env, email + ':' + code), lang + (body.age14 ? '|14' : ''), now() + EMAIL_MIN * 6e4).run();
    const ok = await sendMail(env, email, SITE + '/auth/email?t=' + t, lang, code).catch(() => false);
    return ok ? J({ ok: true }) : J({ ok: false, reason: 'mail' }, 502);
  }
  if (p === '/auth/email' && c.email) {
    const id = await hmac(env, url.searchParams.get('t') || '');
    const row = await env.DB.prepare('SELECT email, lang, expires, used FROM email_tokens WHERE id = ?').bind(id).first();
    if (!row || row.used || row.expires < now()) return back('expired');
    await env.DB.prepare('UPDATE email_tokens SET used = 1 WHERE id = ?').bind(id).run();
    const [lg, a14] = String(row.lang || 'ko').split('|');
    return landing(env, await finish(env, 'email', row.email, row.email, lg, a14 === '14'));
  }

  if (p === '/api/auth/email/code' && post && c.email) {   // 6자리 코드로 로그인 (5번 틀리면 그 코드는 끝)
    const email = String(body.email || '').trim().toLowerCase(), code = String(body.code || '').replace(/\D/g, '');
    const row = await env.DB.prepare('SELECT code, lang, expires, tries FROM email_codes WHERE email = ?').bind(email).first();
    if (!row || row.expires < now() || row.tries >= 5) return J({ ok: false, reason: 'expired' }, 400);
    if (row.code !== await hmac(env, email + ':' + code)) { await env.DB.prepare('UPDATE email_codes SET tries = tries + 1 WHERE email = ?').bind(email).run(); return J({ ok: false, reason: 'code' }, 400); }
    await env.DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(email).run();
    const [lg, a14] = String(row.lang || 'ko').split('|');
    const r = await finish(env, 'email', email, email, lg, a14 === '14');
    if (r.err) return J({ ok: false, reason: 'age' }, 400);
    if (r.merge) return J({ ok: true, merge: r.merge });
    return J({ ok: true, fresh: !!r.fresh }, 200, { 'Set-Cookie': await newSession(env, r.uid) });
  }
  if (p === '/api/auth/resume' && post) {   // 이 기기 열쇠로 다시 로그인: 쿠키가 지워져도(앱 재실행·기기 정리) 로그인 유지. 쓸 때마다 새 열쇠로 바꾼다
    const id = await hmac(env, String(body.device || ''));
    const d = await env.DB.prepare('SELECT user_id, expires FROM devices WHERE id = ?').bind(id).first();
    if (!d || d.expires < now()) return J({ ok: false, reason: 'device' }, 401);
    const nt = rand(32);
    await env.DB.batch([env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(id), env.DB.prepare('INSERT INTO devices (id, user_id, expires, created) VALUES (?, ?, ?, ?)').bind(await hmac(env, nt), d.user_id, now() + DEVICE_DAYS * DAY, now())]);
    return J({ ok: true, device: nt }, 200, { 'Set-Cookie': await newSession(env, d.user_id) });
  }
  if (p === '/api/auth/merge' && post) {   // 같은 이메일 계정과 합칠지: yes → 기존 계정에 이 로그인 방법을 붙임 / no → 따로 새 계정
    const pid = await hmac(env, String(body.t || ''));
    const pe = await env.DB.prepare('SELECT provider, sub, email, user_id, lang, expires FROM pending WHERE id = ?').bind(pid).first();
    if (!pe || pe.expires < now()) return J({ ok: false, reason: 'expired' }, 400);
    await env.DB.prepare('DELETE FROM pending WHERE id = ?').bind(pid).run();
    let uid = pe.user_id;
    if (body.yes) await env.DB.prepare('INSERT OR IGNORE INTO identities (provider, sub, user_id, email, created) VALUES (?, ?, ?, ?, ?)').bind(pe.provider, pe.sub, uid, pe.email, now()).run();
    else {
      if (!body.age14) return J({ ok: false, reason: 'age' }, 400);
      uid = rand(16);
      await env.DB.batch([
        env.DB.prepare('INSERT INTO users (id, email, lang, created) VALUES (?, ?, ?, ?)').bind(uid, pe.email, pe.lang, now()),
        env.DB.prepare('INSERT INTO identities (provider, sub, user_id, email, created) VALUES (?, ?, ?, ?, ?)').bind(pe.provider, pe.sub, uid, null, now()),
        env.DB.prepare('INSERT INTO wallet (user_id, updated) VALUES (?, ?)').bind(uid, now())
      ]);
    }
    return J({ ok: true }, 200, { 'Set-Cookie': await newSession(env, uid) });
  }

  if (p === '/auth/unsub') {   // 메일 속 '수신 거부' 링크: 로그인 없이 서명으로 확인하고 바로 끈다
    const u = url.searchParams.get('u') || '', sg = url.searchParams.get('s') || '';
    const ok = u && sg && sg === await unsubSig(env, u);
    if (ok) await env.DB.prepare('INSERT INTO prefs (user_id, mkt, mkt_at, updated) VALUES (?, 0, ?, ?) ON CONFLICT(user_id) DO UPDATE SET mkt = 0, mkt_at = excluded.mkt_at, updated = excluded.updated').bind(u, now(), now()).run();
    const msg = ok ? ['수신 거부가 완료됐어요', 'You have been unsubscribed.', '앞으로 MyMyMe 소식 메일과 알림을 보내지 않아요. 내 계정에서 언제든 다시 켤 수 있어요.'] : ['링크를 확인할 수 없어요', 'This link is not valid.', '내 계정 화면에서 소식 받기를 끌 수 있어요.'];
    return new Response('<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MyMyMe</title><body style="font:16px/1.6 system-ui,sans-serif;max-width:440px;margin:60px auto;padding:0 20px;color:#1E2033"><h2>' + msg[0] + '</h2><p>' + msg[1] + '</p><p style="color:#5B5E73">' + msg[2] + '</p><p><a href="' + SITE + '/" style="color:#4B3FC7;font-weight:700">MyMyMe</a></p></body>', { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }
  const uid = await sessionUser(req, env);
  if (!uid) return J({ ok: false, reason: 'login' }, 401);

  if (p === '/api/auth/mkt' && post) {   // 소식(광고성 정보) 받기 동의·철회. 동의 시각을 남긴다(정보통신망법: 수신 동의 확인)
    const on = body.on ? 1 : 0;
    await env.DB.prepare('INSERT INTO prefs (user_id, mkt, mkt_at, updated) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET mkt = excluded.mkt, mkt_at = excluded.mkt_at, updated = excluded.updated').bind(uid, on, now(), now()).run();
    return J({ ok: true, mkt: !!on, at: now() });
  }
  if (p === '/api/auth/notify' && post) {   // 출시 알림 신청(예: 한씰 도장). 주제 이름만 남긴다
    const topic = String(body.topic || ''); if (!NOTIFY.includes(topic)) return J({ ok: false, reason: 'topic' }, 400);
    const cur = await env.DB.prepare('SELECT notify FROM prefs WHERE user_id = ?').bind(uid).first();
    const set = new Set(((cur && cur.notify) || '').split(',').filter(Boolean)); if (body.on === 0) set.delete(topic); else set.add(topic);
    await env.DB.prepare('INSERT INTO prefs (user_id, notify, updated) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET notify = excluded.notify, updated = excluded.updated').bind(uid, [...set].join(','), now()).run();
    return J({ ok: true, notify: [...set] });
  }
  if (p === '/api/auth/device' && post) {   // 로그인한 기기에 열쇠 하나 발급(기기에만 저장, 1년)
    const nt = rand(32);
    await env.DB.prepare('INSERT INTO devices (id, user_id, expires, created) VALUES (?, ?, ?, ?)').bind(await hmac(env, nt), uid, now() + DEVICE_DAYS * DAY, now()).run();
    return J({ ok: true, device: nt });
  }
  if (p === '/api/auth/logout' && post) {
    if (body.device) await env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(await hmac(env, String(body.device))).run();
    await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await hmac(env, cookie(req, 'mm_s'))).run();
    return J({ ok: true }, 200, { 'Set-Cookie': setCookie('mm_s', '', 0) });
  }
  if (p === '/api/auth/delete' && post) {   // 탈퇴: 계정·로그인·세션·지갑 즉시 삭제. 결제 기록(op='pay'·'refund-pay')만 법정 보관을 위해 남기고 계정과 끊는다
    const db = env.DB;
    await db.batch([
      db.prepare("DELETE FROM passwords WHERE email IN (SELECT sub FROM identities WHERE user_id = ? AND provider = 'email')").bind(uid), db.prepare("DELETE FROM login_fail WHERE k IN (SELECT 'pw:' || sub FROM identities WHERE user_id = ? AND provider = 'email')").bind(uid),
      db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(uid), db.prepare('DELETE FROM devices WHERE user_id = ?').bind(uid), db.prepare('DELETE FROM identities WHERE user_id = ?').bind(uid),
      db.prepare('DELETE FROM wallet WHERE user_id = ?').bind(uid), db.prepare('DELETE FROM pending WHERE user_id = ?').bind(uid), db.prepare('DELETE FROM prefs WHERE user_id = ?').bind(uid), db.prepare('DELETE FROM results WHERE user_id = ?').bind(uid),
      db.prepare("DELETE FROM ledger WHERE user_id = ? AND op NOT IN ('pay', 'refund-pay')").bind(uid),
      db.prepare("UPDATE ledger SET user_id = 'deleted' WHERE user_id = ?").bind(uid), db.prepare('DELETE FROM users WHERE id = ?').bind(uid)
    ]);
    return J({ ok: true }, 200, { 'Set-Cookie': setCookie('mm_s', '', 0) });
  }
  if (p === '/api/wallet/migrate' && post) {   // 처음 로그인 때 한 번만: 이 기기의 무료 코인·열람권을 계정에 담는다(유상 코인은 서버 결제로만 생김)
    const w = await env.DB.prepare('SELECT migrated, own FROM wallet WHERE user_id = ?').bind(uid).first();
    if (!w || w.migrated) return J({ ok: false, reason: 'done' }, 409);
    // 12/9 보안 점검: 기기에서 올리는 값은 위조할 수 있다. 유료 판매를 켜면(PAID_ON) 열람권은 받지 않고 무료 코인도 적게만 옮긴다
    const paidOn = String(env.PAID_ON || '') === '1';
    const free = Math.max(0, Math.min(paidOn ? 30 : MIGRATE_MAX, Math.floor(+body.free || 0)));
    const own = [...new Set([...JSON.parse(w.own || '[]'), ...(paidOn ? [] : (Array.isArray(body.own) ? body.own : []).filter((k) => ITEMS.includes(k)))])];
    await env.DB.batch([
      env.DB.prepare('UPDATE wallet SET free = free + ?, own = ?, migrated = 1, updated = ? WHERE user_id = ?').bind(free, JSON.stringify(own), now(), uid),
      env.DB.prepare('INSERT INTO ledger (user_id, at, op, pool, amt, item) VALUES (?, ?, ?, ?, ?, ?)').bind(uid, now(), 'migrate', 'free', free, 'device')
    ]);
    return J(Object.assign({ ok: true }, await me(env, uid)));
  }
  if (p === '/api/wallet/skip' && post) { await env.DB.prepare('UPDATE wallet SET migrated = 1 WHERE user_id = ?').bind(uid).run(); return J({ ok: true }); }
  return J({ ok: false, reason: 'notfound' }, 404);
}
