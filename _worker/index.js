import { loungeApi } from './lounge.js';
import { matchApi } from './match.js';
import { templeApi } from './temple.js';
import { shopApi } from './shop.js';
import { authApi, authUid } from './auth.js';
import { payApi } from './payapi.js';
import { membersApi, memberSet } from './members.js';
import { reportsApi } from './reports.js';
import { blogCommentsApi } from './blogcomments.js';
import { resultsApi } from './results.js';
import { indexNowRun, indexNowLast } from './indexnow.js';
import { plusCron } from './plus.js';
import { payExpireCron } from './payapi.js';
import { mcpApi } from './mcp.js';   // 12/31 AI 비서용 MCP 서버(/mcp)
/* MyMyMe 웹 푸시 Worker (Cloudflare).
 * /api/push/* 만 이 코드가 처리하고, 나머지 주소는 정적 파일(사이트)을 그대로 돌려준다.
 * - 구독 정보(엔드포인트·키)는 KV(PUSH)에만 저장한다. 서버 비밀키(VAPID)는 처음 요청 때 Worker가 직접 만들어 KV에 둔다(저장소·채팅 어디에도 안 나감).
 * - 발송은 관리자 비밀번호를 Apps Script에 물어 확인한 뒤에만 한다. 무료 요금제는 요청 1번에 외부 호출 50개 제한이라 40명씩 끊어 보낸다(관리자 화면이 이어서 호출).
 * - 암호화: RFC 8291(aes128gcm) + VAPID(RFC 8292, ES256). WebCrypto만 쓴다. */
const ENDPOINT = 'https://script.google.com/macros/s/AKfycbx2G0QG_yhq32sInKS2ScJDQsfuMxgpo4yIwiy5BEvhhK5LCy239wUOnT-Dz-FZsfGE/exec';
const SUBJECT = 'https://mymyme.app';
const BATCH = 40;
const PUSH_HOSTS = [/(^|\.)fcm\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)android\.googleapis\.com$/];

const enc = new TextEncoder();
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
const cat = (...a) => { const n = a.reduce((t, x) => t + x.length, 0), o = new Uint8Array(n); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

async function vapid(env) {
  let v = await env.PUSH.get('vapid', 'json');
  if (!v) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    v = { priv: await crypto.subtle.exportKey('jwk', kp.privateKey), pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)) };
    await env.PUSH.put('vapid', JSON.stringify(v));
  }
  return v;
}
async function vapidHeader(v, endpoint) {
  const aud = new URL(endpoint).origin, now = Math.floor(Date.now() / 1000);
  const h = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))), p = b64u(enc.encode(JSON.stringify({ aud, exp: now + 12 * 3600, sub: SUBJECT })));
  const key = await crypto.subtle.importKey('jwk', v.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(h + '.' + p));  // WebCrypto는 r||s(64바이트) 형식 = JWT 형식
  return 'vapid t=' + h + '.' + p + '.' + b64u(sig) + ', k=' + v.pub;
}
async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
/* RFC 8291: 받는 사람 공개키(p256dh)·auth로 암호화한 본문 */
async function encrypt(p256dh, auth, plaintext) {
  const ua = unb64u(p256dh), authSecret = unb64u(auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, cat(enc.encode('WebPush: info\0'), ua, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(plaintext, new Uint8Array([2]))));
  const head = new Uint8Array(21); head.set(salt, 0); new DataView(head.buffer).setUint32(16, 4096); head[20] = 65;
  return cat(head, asPub, ct);
}
async function sendOne(v, sub, payload) {
  const body = await encrypt(sub.p, sub.a, enc.encode(JSON.stringify(payload)));
  const r = await fetch(sub.e, { method: 'POST', body, headers: { Authorization: await vapidHeader(v, sub.e), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'normal' } });
  return r.status;
}
async function countsApi() {   // 지도 칸 'N명이 해봤어요': Apps Script 집계를 6시간 동안 가장자리 캐시에 둔다(숫자만 통과)
  const ck = new Request('https://mymyme.app/api/counts?v=1'), hit = await caches.default.match(ck);
  if (hit) return hit;
  const c = {};
  try { const r = await fetch(ENDPOINT + '?action=counts', { redirect: 'follow' }); const j = await r.json(); if (j && j.ok && j.c) for (const k in j.c) if (/^[a-z_]{2,24}$/.test(k) && Number.isFinite(+j.c[k])) c[k] = Math.max(0, Math.floor(+j.c[k])); } catch (e) {}
  const has = Object.keys(c).length, res = new Response(JSON.stringify({ ok: true, c }), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=' + (has ? 21600 : 600) } });
  try { await caches.default.put(ck, res.clone()); } catch (e) {}
  return res;
}
async function subKey(endpoint) { return 'sub:' + b64u(await crypto.subtle.digest('SHA-256', enc.encode(endpoint))).slice(0, 32); }
function okEndpoint(e) { try { const u = new URL(e); return u.protocol === 'https:' && PUSH_HOSTS.some(rx => rx.test(u.hostname)); } catch (err) { return false; } }
/* 관리자 비밀번호 확인 (12/9 보안 점검): 같은 IP에서 10분에 10번 넘게 틀리면 잠시 막는다(무차별 대입 방지). 비밀번호 자체는 저장·기록하지 않음
 * 12/24: 인증 성공 결과를 5분 캐시한다(실패는 캐시하지 않음). 관리자 API마다 Apps Script 왕복(2.5~3.5초)이 생기던 것을 줄인다.
 *   - 캐시 키는 비밀번호 원문이 아니라 SHA-256 해시('adm-ok:<hex>')만 쓴다. 원문은 메모리·KV·로그 어디에도 남기지 않는다.
 *   - 1차 isolate 메모리 Map → 2차 KV(PUSH) 'adm-ok:<hash>'(TTL 300초, 다른 colo끼리도 공유).
 *   - 같은 키로 동시에 들어온 요청은 진행 중인 확인 Promise 하나를 함께 기다린다(Apps Script 호출 1번). */
const ADMIN_TTL = 300;            // 초
const ADMIN_OK = new Map();       // hash -> 만료 시각(ms)
const ADMIN_WAIT = new Map();     // hash -> 진행 중인 확인 Promise
async function adminHash(key) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode('mymyme-admin-ok:' + key));
  return Array.from(new Uint8Array(d)).map((x) => x.toString(16).padStart(2, '0')).join('');
}
function adminOkMem(h) {
  const t = ADMIN_OK.get(h);
  if (t && t > Date.now()) return true;
  if (t) ADMIN_OK.delete(h);
  return false;
}
function adminOkSet(h) {
  if (ADMIN_OK.size >= 200) { const now = Date.now(); for (const [k, t] of ADMIN_OK) if (t <= now) ADMIN_OK.delete(k); if (ADMIN_OK.size >= 200) ADMIN_OK.clear(); }
  ADMIN_OK.set(h, Date.now() + ADMIN_TTL * 1000);
}
async function isAdmin(key, env, req) {
  if (!key || typeof key !== 'string' || key.length > 200) return false;
  const ip = req && req.headers ? (req.headers.get('cf-connecting-ip') || '') : '', slot = Math.floor(Date.now() / 600000), fk = 'adm-fail:' + ip + ':' + slot;
  if (env && env.PUSH && ip) { const n = +(await env.PUSH.get(fk)) || 0; if (n >= 10) return false; }
  const h = await adminHash(key), okKey = 'adm-ok:' + h;
  if (adminOkMem(h)) return true;
  if (env && env.PUSH) { try { if (await env.PUSH.get(okKey)) { adminOkSet(h); return true; } } catch (err) {} }
  const waiting = ADMIN_WAIT.get(h);
  if (waiting) return waiting;
  const check = (async () => {
    let ok = false;
    try {   // 12/9: 비밀번호는 본문(POST)으로. Apps Script가 예전 코드면(admin_get을 모름: reason 없음) 예전 방식으로 한 번 더
      const r = await fetch(ENDPOINT, { method: 'POST', body: JSON.stringify({ kind: 'admin_get', action: 'pushauth', key }) }); const j = await r.json();
      if (j && j.ok) ok = true;
      else if (j && !j.reason) { const r2 = await fetch(ENDPOINT + '?action=pushauth&key=' + encodeURIComponent(key)); const j2 = await r2.json(); ok = !!(j2 && j2.ok); }
    } catch (err) { ok = false; }
    if (ok) {
      adminOkSet(h);
      if (env && env.PUSH) { try { await env.PUSH.put(okKey, '1', { expirationTtl: ADMIN_TTL }); } catch (err) {} }
    } else if (env && env.PUSH && ip) { const n = +(await env.PUSH.get(fk)) || 0; await env.PUSH.put(fk, String(n + 1), { expirationTtl: 1200 }); }
    return ok;
  })();
  ADMIN_WAIT.set(h, check);
  try { return await check; } finally { ADMIN_WAIT.delete(h); }
}

/* 특정 이용자(익명번호)에게만 알림: 귀인 찾기 연결 요청·성사 */
async function notifySid(env, sid, payload) {
  if (!sid) return; const v = await vapid(env); let cursor;
  do { const l = await env.PUSH.list({ prefix: 'sub:', cursor }); for (const x of l.keys) if (x.metadata && x.metadata.u === sid) { try { const st = await sendOne(v, x.metadata, payload); if (st === 404 || st === 410) await env.PUSH.delete(x.name); } catch (e) {} } cursor = l.list_complete ? null : l.cursor; } while (cursor);
}
async function api(req, env, path) {
  if (path === '/api/push/key' && req.method === 'GET') return json({ ok: true, key: (await vapid(env)).pub });
  if (req.method !== 'POST') return json({ ok: false, reason: 'method' }, 405);
  let b; try { b = await req.json(); } catch (err) { return json({ ok: false, reason: 'bad' }, 400); }
  if (path === '/api/push/sub') {
    const s = b.sub || {}, k = s.keys || {};
    if (!okEndpoint(s.endpoint) || typeof k.p256dh !== 'string' || typeof k.auth !== 'string' || k.p256dh.length > 120 || k.auth.length > 40) return json({ ok: false, reason: 'bad' }, 400);
    let mu = null; try { mu = await authUid(req, env); } catch (err) {}   // 로그인 중이면 회원 번호를 함께 둔다(회원 대상 알림용)
    const meta = { e: s.endpoint, p: k.p256dh, a: k.auth, u: String(b.sid || '').slice(0, 20), t: Date.now() };
    if (mu) meta.m = mu;
    await env.PUSH.put(await subKey(s.endpoint), '1', { metadata: meta });
    return json({ ok: true });
  }
  if (path === '/api/push/unsub') {
    if (!okEndpoint(b.endpoint)) return json({ ok: false, reason: 'bad' }, 400);
    await env.PUSH.delete(await subKey(b.endpoint)); return json({ ok: true });
  }
  if (path === '/api/push/count' || path === '/api/push/send') {
    const tgt = ['members', 'mkt', 'hanseal'].includes(b.target) ? b.target : '';   // 받는 사람: 전체 / 로그인 회원 / 소식 동의 회원 / 한씰 알림 신청 회원
    const mset = tgt && tgt !== 'members' ? await memberSet(env, { mkt: tgt === 'mkt', topic: tgt === 'hanseal' ? 'hanseal' : '' }) : null;
    const pick = (x) => !tgt || (x.metadata && x.metadata.m && (!mset || mset.has(x.metadata.m)));
    if (!(await isAdmin(b.key, env, req))) return json({ ok: false, reason: 'auth' }, 403);
    if (path === '/api/push/count') { let n = 0, cursor; do { const l = await env.PUSH.list({ prefix: 'sub:', cursor }); n += l.keys.filter(pick).length; cursor = l.list_complete ? null : l.cursor; } while (cursor); return json({ ok: true, count: n }); }
    const title = String(b.title || '').slice(0, 60), text = String(b.body || '').slice(0, 180);
    if (!title) return json({ ok: false, reason: 'title' }, 400);
    const url = /^\/(?![\/\\])[^\s]*$/.test(String(b.url || '')) ? String(b.url) : '/';   // //다른사이트 형태 막기
    const only = b.sid ? String(b.sid) : '';
    const v = await vapid(env), payload = { title, body: text, url, tag: String(b.tag || 'notice').slice(0, 30) };
    const l = await env.PUSH.list({ prefix: 'sub:', cursor: b.cursor || undefined, limit: only ? 1000 : BATCH });
    const subs = l.keys.filter(x => x.metadata && (!only || x.metadata.u === only) && pick(x));
    let sent = 0, failed = 0, removed = 0;
    await Promise.all(subs.slice(0, BATCH).map(async x => {
      try { const st = await sendOne(v, x.metadata, payload); if (st >= 200 && st < 300) sent++; else { failed++; if (st === 404 || st === 410) { await env.PUSH.delete(x.name); removed++; } } }
      catch (err) { failed++; }
    }));
    return json({ ok: true, sent, failed, removed, done: l.list_complete || !!only, cursor: l.list_complete ? null : l.cursor });
  }
  return json({ ok: false, reason: 'notfound' }, 404);
}

/* 궁합 코드 공유(/c/XXXXXX): /s/compat 페이지를 가져와 카톡 미리보기 제목·설명에 코드(와 선택한 이름)를 넣어 준다.
   사람이 열면 페이지 안 스크립트가 /?with=MM-XXXXXX 로 넘겨 바로 궁합을 연다 */
async function compatShare(req, env, url) {
  const m = url.pathname.match(/^\/c\/([2-9A-HJKMNP-Za-hjkmnp-z]{6})$/);
  const page = await env.ASSETS.fetch(new Request(new URL('/s/compat', url.origin), req));
  if (!m) return page;
  const code = 'MM-' + m[1].toUpperCase();
  const nick = (url.searchParams.get('n') || '').replace(/[<>"'&]/g, '').trim().slice(0, 20);
  const title = (nick ? nick + '님의 ' : '친구의 ') + '궁합 코드 ' + code;
  const desc = '누르면 바로 나랑 궁합을 볼 수 있어요. 직접 넣을 땐 궁합 보기에 ' + code + ' 를 붙여넣으면 돼요.';
  const set = (v) => ({ element(e) { e.setAttribute('content', v); } });
  return new HTMLRewriter()
    .on('meta[property="og:title"]', set(title)).on('meta[name="twitter:title"]', set(title))
    .on('meta[property="og:description"]', set(desc)).on('meta[name="twitter:description"]', set(desc)).on('meta[name="description"]', set(desc))
    .on('meta[property="og:url"]', set(url.origin + url.pathname))
    .on('title', { element(e) { e.setInnerContent(title + ' | MyMyMe'); } })
    .transform(new Response(page.body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } }));
}
const FX_CUR = ['USD', 'JPY', 'CNY', 'TWD', 'THB', 'VND', 'EUR', 'BRL', 'MXN', 'CHF', 'SAR', 'AED'];   // 외국어 7개 추가 계획 화폐까지 미리
async function fxApi(env) {
  const now = Date.now();
  let c = env.PUSH ? await env.PUSH.get('fx:krw', 'json') : null;
  if (!c || now - c.at > 6 * 3600e3) {
    const r = await fetch('https://open.er-api.com/v6/latest/KRW', { cf: { cacheTtl: 3600 } }).then((x) => x.json()).catch(() => null);
    if (r && r.result === 'success' && r.rates && FX_CUR.every((k) => typeof r.rates[k] === 'number' && r.rates[k] > 0)) {
      c = { at: now, date: r.time_last_update_utc || '', rates: Object.fromEntries(FX_CUR.map((k) => [k, r.rates[k]])) };
      if (env.PUSH) await env.PUSH.put('fx:krw', JSON.stringify(c));
    }
  }
  if (!c) return json({ ok: false, reason: 'fx' }, 503);
  return new Response(JSON.stringify({ ok: true, base: 'KRW', date: c.date, rates: c.rates, src: 'https://www.exchangerate-api.com' }), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=1800' } });
}
/* 오늘의 고요 '지금 함께 고요 중 N명' — 집계 숫자만. 익명번호는 해시로만 2분간 두고 지운다 (D1) */
async function stillPresence(req, env) {
  if (!env.DB) return json({ ok: false, reason: 'no-db' }, 503);
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS still_ping (h TEXT PRIMARY KEY, at INTEGER)').run();
  const now = Date.now();
  if (req.method === 'POST') {
    const b = await req.json().catch(() => ({})), sid = String(b.sid || '').slice(0, 40);
    if (!/^[a-z0-9]{4,40}$/i.test(sid)) return json({ ok: false, reason: 'sid' }, 400);
    const h = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('mm-still:' + sid)))).slice(0, 8).map((x) => x.toString(16).padStart(2, '0')).join('');
    await env.DB.prepare('INSERT INTO still_ping (h, at) VALUES (?1, ?2) ON CONFLICT(h) DO UPDATE SET at = ?2').bind(h, now).run();
    if (Math.random() < 0.1) await env.DB.prepare('DELETE FROM still_ping WHERE at < ?1').bind(now - 120000).run();
  }
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM still_ping WHERE at > ?1').bind(now - 90000).first();
  return json({ ok: true, n: (r && r.n) || 0 });
}
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === '/api/indexnow' && req.method === 'POST') {   // 12/13 관리자: 검색엔진(네이버·빙)에 바뀐 주소 알리기
      let b = {}; try { b = await req.json(); } catch (e) {}
      if (!(await isAdmin(b.key, env, req))) return json({ ok: false, reason: 'auth' }, 403);
      if (b.mode === 'status') return json({ ok: true, last: await indexNowLast(env) });
      try { return json(await indexNowRun(env, b.mode === 'all' ? 'all' : 'recent')); } catch (err) { return json({ ok: false, reason: 'error' }, 500); }
    }
    if (url.pathname.startsWith('/api/match/')) {
      if (!env.PUSH) return json({ ok: false, reason: 'no-kv' }, 503);
      env.NOTIFY = (sid, payload) => notifySid(env, sid, payload);
      try { return await matchApi(req, env, url.pathname, (k) => isAdmin(k, env, req)); } catch (err) { return json({ ok: false, reason: 'error' }, 500); }
    }
    if (url.pathname === '/api/shop' || url.pathname === '/api/shop/admin') {
      if (!env.PUSH) return json({ ok: false, reason: 'no-kv' }, 503);
      try { return await shopApi(req, env, url.pathname, (k) => isAdmin(k, env, req)); } catch (err) { return json({ ok: false, reason: 'error' }, 500); }
    }
    if (url.pathname.startsWith('/api/temple/')) {
      if (!env.PUSH) return json({ ok: false, reason: 'no-kv' }, 503);
      try { return await templeApi(req, env, url.pathname, (k) => isAdmin(k, env, req)); } catch (err) { return json({ ok: false, reason: 'error' }, 500); }
    }
    if (url.pathname.startsWith('/api/lounge/')) {   // 함께하기 라운지(사우나·고요 동접, 짧은 대화, 인연·팀)
      try { return await loungeApi(req, env, url.pathname, (k) => isAdmin(k, env, req)); } catch (err) { return json({ ok: false, reason: 'error' }, 500); }
    }
    if (url.pathname === '/api/still/presence' && (req.method === 'GET' || req.method === 'POST')) {   // 오늘의 고요 함께하는 사람 수(집계만)
      try { return await stillPresence(req, env); } catch (err) { return json({ ok: false, reason: 'error' }, 500); }
    }
    if (url.pathname.startsWith('/api/auth/') || url.pathname.startsWith('/api/wallet/') || url.pathname.startsWith('/auth/')) {   // 간단 로그인·서버 지갑 (D1). 설정 전엔 config만 on:false로 응답
      try { return await authApi(req, env, url); } catch (err) { return json({ ok: false, reason: 'error' }, 500); }
    }
    if (url.pathname.startsWith('/api/pay/')) {   // 코인 충전 결제(토스페이먼츠). 출시 전엔 심사용·테스트 계정만
      try { return await payApi(req, env, url, (k) => isAdmin(k, env, req)); } catch (err) { return json({ ok: false, reason: 'error' }, 500); }
    }
    if (url.pathname.startsWith('/api/members/')) {   // 회원 관리·회원 대상 메일(관리자 전용)
      try { return await membersApi(req, env, url.pathname, (k) => isAdmin(k, env, req)); } catch (err) { return json({ ok: false, reason: 'error' }, 500); }
    }
    if (url.pathname === '/api/me/results') {   // 로그인 이용자 결과 보관(마이페이지)
      try { return await resultsApi(req, env); } catch (err) { return json({ ok: false, reason: 'error' }, 500); }
    }
    if (url.pathname === '/api/report' || url.pathname.startsWith('/api/report/')) {   // 불편·오류 신고(D1). 관리자 기능은 isAdmin 확인 뒤
      try { return await reportsApi(req, env, url.pathname, (k) => isAdmin(k, env, req)); } catch (err) { return json({ ok: false, reason: 'error' }, 500); }
    }
    if (url.pathname === '/api/blog/comments' || url.pathname === '/api/blog/comments/delete') {   // 블로그 댓글(D1). 삭제는 비밀번호 또는 기존 어드민 인증(key)
      try { return await blogCommentsApi(req, env, url.pathname, (k) => isAdmin(k, env, req)); } catch (err) { return json({ ok: false, reason: 'error' }, 500); }
    }
    if (url.pathname === '/api/geo' && req.method === 'GET') {   // 나라별 유입 통계용: 나라 코드(2글자)만 돌려준다
      const cc = (req.cf && req.cf.country) || ''; return json({ ok: true, cc: /^[A-Z]{2}$/.test(cc) ? cc : 'XX' });
    }
    if (url.pathname === '/api/counts' && req.method === 'GET') { try { return await countsApi(); } catch (err) { return json({ ok: true, c: {} }); } }
    if (url.pathname === '/api/fx' && req.method === 'GET') {   // 해외 화면 가격 표시용 환율(원 → USD·JPY·CNY·TWD). 출처: ExchangeRate-API 공개 엔드포인트(하루 1번 갱신), 6시간 캐시
      try { return await fxApi(env); } catch (err) { return json({ ok: false, reason: 'error' }, 502); }
    }
    if (url.pathname.startsWith('/api/push/')) {
      if (!env.PUSH) return json({ ok: false, reason: 'no-kv' }, 503);
      try { return await api(req, env, url.pathname); } catch (err) { return json({ ok: false, reason: 'error' }, 500); }
    }
    if (url.pathname === '/mcp' || url.pathname === '/mcp/') return mcpApi(req, env, ctx, ENDPOINT);
    if (url.pathname.startsWith('/c/')) return compatShare(req, env, url);
    /* 12/29 서치콘솔 404 정리: 검색엔진이 찾아온 옛 주소·짧은 주소를 지금 페이지로 영구 이동(301) */
    const MOVED = { '/mymyme': '/', '/tests/palm': '/tests/palm-reading', '/hands': '/tests/palm-reading', '/hands/': '/tests/palm-reading',
      '/face': '/tests/face-reading', '/face/': '/tests/face-reading', '/friend': '/tests/compatibility', '/palm': '/tests/palm-reading', '/compat': '/tests/compatibility' };
    if (MOVED[url.pathname]) return Response.redirect(url.origin + MOVED[url.pathname], 301);
    return env.ASSETS.fetch(req);
  },
  /* 크론(3시간마다): sitemap.xml에서 바뀐 주소만 IndexNow로 알림. 배포로 lastmod가 바뀌면 다음 크론 때 자동으로 나간다 */
  async scheduled(ev, env, ctx) { ctx.waitUntil(indexNowRun(env, 'recent').catch(() => null)); ctx.waitUntil(plusCron(env).catch(() => null)); ctx.waitUntil(payExpireCron(env).catch(() => null)); }   // 플러스 갱신 결제·보너스·안내도 같은 3시간 크론
};
