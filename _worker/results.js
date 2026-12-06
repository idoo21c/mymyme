/* 로그인한 이용자의 테스트 결과 보관 (D1 results) — 12/6 샘 결정: '계정에 보관'
 * - 기기(localStorage)에 있는 결과 묶음을 키별로 계정에 저장해, 폰을 바꿔도 마이페이지·결과가 그대로 이어지게 한다.
 * - 정해진 키만 받는다(RES_KEYS). 키당 64KB, 합계 400KB까지. 탈퇴하면 auth.js의 삭제에서 함께 지운다.
 * - 관리자 화면에는 '보관한 회원 수'만(집계). 내용은 보지 않는다.
 * GET  /api/me/results         → { ok, items: { key: text }, at }
 * POST /api/me/results {items} → 바뀐 키만 올린다. 값이 null이면 그 키를 지운다 */
import { authUid } from './auth.js';
export const RES_KEYS = ['mymyme_beta', 'mymyme_face', 'mymyme_palm', 'mymyme_adhd', 'mymyme_money', 'mymyme_aiq', 'mymyme_brain', 'mymyme_gen', 'mymyme_temple', 'mymyme_stay',
  'mymyme_korname', 'mymyme_hangul', 'mymyme_career', 'mymyme_love', 'mymyme_burnout', 'mymyme_dream', 'mymyme_pet', 'mymyme_name', 'mymyme_nyf', 'mymyme_friends', 'mymyme_daily', 'mymyme_chal', 'mymyme_celeb'];
const PER = 65536, ALL = 409600;
const J = (o, s) => new Response(JSON.stringify(o), { status: s || 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
let ready = false;
export async function resultsSchema(db) { if (ready) return; await db.prepare('CREATE TABLE IF NOT EXISTS results (user_id TEXT, k TEXT, v TEXT, updated INTEGER, PRIMARY KEY (user_id, k))').run(); ready = true; }
export async function resultsApi(req, env) {
  if (!env.DB) return J({ ok: false, reason: 'no-db' }, 503);
  const uid = await authUid(req, env); if (!uid) return J({ ok: false, reason: 'login' }, 401);
  await resultsSchema(env.DB);
  if (req.method === 'GET') {
    const rows = (await env.DB.prepare('SELECT k, v, updated FROM results WHERE user_id = ?').bind(uid).all()).results;
    const items = {}; let at = 0; rows.forEach((r) => { items[r.k] = r.v; at = Math.max(at, r.updated || 0); });
    return J({ ok: true, items, at });
  }
  if (req.method !== 'POST') return J({ ok: false, reason: 'method' }, 405);
  if (req.headers.get('origin') !== new URL(req.url).origin) return J({ ok: false, reason: 'origin' }, 403);   // 다른 사이트에서 보내는 요청 막기
  let b; try { b = await req.json(); } catch (e) { return J({ ok: false, reason: 'bad' }, 400); }
  const items = b && typeof b.items === 'object' && b.items ? b.items : {};
  const now = Date.now(), ops = [];
  for (const k of Object.keys(items)) {
    if (!RES_KEYS.includes(k)) continue;
    const v = items[k];
    if (v == null) { ops.push(env.DB.prepare('DELETE FROM results WHERE user_id = ? AND k = ?').bind(uid, k)); continue; }
    if (typeof v !== 'string' || v.length > PER) return J({ ok: false, reason: 'size', k }, 413);
    try { JSON.parse(v); } catch (e) { continue; }
    ops.push(env.DB.prepare('INSERT INTO results (user_id, k, v, updated) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, k) DO UPDATE SET v = excluded.v, updated = excluded.updated').bind(uid, k, v, now));
  }
  if (!ops.length) return J({ ok: true, n: 0 });
  const cur = await env.DB.prepare('SELECT COALESCE(SUM(LENGTH(v)), 0) s FROM results WHERE user_id = ?').bind(uid).first();
  const add = Object.values(items).reduce((a, v) => a + (typeof v === 'string' ? v.length : 0), 0);
  if ((cur ? cur.s : 0) + add > ALL * 2) return J({ ok: false, reason: 'size' }, 413);   // 덮어쓰기 포함 여유
  await env.DB.batch(ops);
  return J({ ok: true, n: ops.length, at: now });
}
export async function resultsCount(env) {
  try { await resultsSchema(env.DB); const r = await env.DB.prepare('SELECT COUNT(DISTINCT user_id) n FROM results').first(); return r ? r.n : 0; } catch (e) { return 0; }
}
