/* ---------- 마마미 플러스 이용권 (12/15, 자동결제 대신 기간 이용권) ----------
 * 상품: 1개월권 4,900원 · 3개월권 13,900원 · 1년권 49,000원 (해외 카드는 $4 · $10 · $35, 12/24). 자동으로 다시 결제하지 않는다(정기결제·빌링 계약 불필요).
 * 결제: 코인 충전과 같은 토스 결제창 한 번 결제(payapi.js의 /api/pay/order·confirm, item 'plus_m1'|'plus_m3'|'plus_y1').
 *       승인되면 plusGrant가 이용 기간을 더한다. 이용 중에 또 사면 남은 기간 뒤에 이어 붙인다.
 * 혜택: 심층 리포트 모두 열림 · 비밀상담 하루 5번 코인 없이(앱) · 매달 보너스 20코인(이용 기간 동안 매달, 크론이 넣음)
 * 환불: 관리자가 이용권 결제를 취소하면 그 이용권만큼 기간을 줄인다(남은 기간이 없으면 바로 끝). 받은 보너스 회수는 관리자가 따로. */
export const PASSES = {
  plus_m1: { coins: 0, won: 4900, usd: 4, months: 1, name: '마마미 플러스 1개월권' },
  plus_m3: { coins: 0, won: 13900, usd: 10, months: 3, name: '마마미 플러스 3개월권' },
  plus_y1: { coins: 0, won: 49000, usd: 35, months: 12, name: '마마미 플러스 1년권' }
};
export const PLUS_BONUS = 20;
const now = () => Date.now();
/* 달 더하기(한국 시간 기준 달력): 1월 31일 + 1달 = 2월 마지막 날. n이 음수면 뺀다 */
export function addMonths(t, n) {
  const d = new Date(t + 9 * 3600e3), day = d.getUTCDate();
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
  const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate();
  x.setUTCDate(Math.min(day, last));
  return x.getTime() - 9 * 3600e3;
}
export async function plusSchema(db) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS plus_subs (user_id TEXT PRIMARY KEY, plan TEXT, status TEXT, started INTEGER, period_end INTEGER, bonus_next INTEGER, last_order TEXT, updated INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS plus_claims (user_id TEXT, id TEXT, at INTEGER, PRIMARY KEY (user_id, id))')
  ]);
}
const tag = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
/* 보너스: 무료 코인으로 계정 지갑 + 장부. 같은 날짜 표시로 두 번 주지 않는다 */
async function giveBonus(env, uid, at) {
  const t = now(), item = 'plus_bonus:' + tag(at);
  const dup = await env.DB.prepare("SELECT 1 AS x FROM ledger WHERE user_id = ? AND op = 'plus_bonus' AND item = ?").bind(uid, item).first();
  if (dup) return false;
  await env.DB.batch([
    env.DB.prepare('INSERT INTO wallet (user_id, updated) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING').bind(uid, t),
    env.DB.prepare('UPDATE wallet SET free = free + ?, updated = ? WHERE user_id = ?').bind(PLUS_BONUS, t, uid),
    env.DB.prepare('INSERT INTO ledger (user_id, at, op, pool, amt, item) VALUES (?, ?, ?, ?, ?, ?)').bind(uid, t, 'plus_bonus', 'free', PLUS_BONUS, item)
  ]);
  return true;
}
/* 승인된 이용권 하나를 기간에 더한다(주문당 한 번: payapi의 grant가 pending→done 바뀔 때만 부른다) */
export async function plusGrant(env, uid, item, orderId) {
  const P = PASSES[item]; if (!P) return null;
  await plusSchema(env.DB);
  const t = now(), cur = await env.DB.prepare('SELECT * FROM plus_subs WHERE user_id = ?').bind(uid).first();
  const live = cur && cur.status === 'active' && cur.period_end > t;
  if (live) {   // 남은 기간 뒤에 이어 붙이기
    await env.DB.prepare('UPDATE plus_subs SET plan = ?, period_end = ?, last_order = ?, updated = ? WHERE user_id = ?').bind(item, addMonths(cur.period_end, P.months), orderId, t, uid).run();
  } else {      // 새로 시작: 오늘이 기준일, 첫 보너스는 바로
    await env.DB.prepare('INSERT OR REPLACE INTO plus_subs (user_id, plan, status, started, period_end, bonus_next, last_order, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(uid, item, 'active', t, addMonths(t, P.months), addMonths(t, 1), orderId, t).run();
    await giveBonus(env, uid, t);
  }
  return plusInfo(env, uid);
}
/* 관리자가 이용권 결제를 취소(환불)하면 그 이용권만큼 기간을 줄인다 */
export async function plusRefund(env, uid, item) {
  const P = PASSES[item]; if (!P) return;
  await plusSchema(env.DB);
  const cur = await env.DB.prepare('SELECT * FROM plus_subs WHERE user_id = ?').bind(uid).first(); if (!cur) return;
  const t = now(), end = addMonths(cur.period_end, -P.months);
  if (end <= t) await env.DB.prepare("UPDATE plus_subs SET status = 'ended', period_end = ?, updated = ? WHERE user_id = ?").bind(t, t, uid).run();
  else await env.DB.prepare('UPDATE plus_subs SET period_end = ?, updated = ? WHERE user_id = ?').bind(end, t, uid).run();
}
export async function plusInfo(env, uid) {
  await plusSchema(env.DB);
  const s = await env.DB.prepare('SELECT * FROM plus_subs WHERE user_id = ?').bind(uid).first();
  if (!s) return { active: false };
  const active = s.status === 'active' && s.period_end > now();
  const bonus = (await env.DB.prepare("SELECT item, amt FROM ledger WHERE user_id = ? AND op = 'plus_bonus' ORDER BY at DESC LIMIT 24").bind(uid).all()).results.map((r) => ({ id: r.item, amt: r.amt }));
  return { active, plan: s.plan, until: s.period_end, since: s.started, bonus };
}
/* 라우트: 보너스 받기(한 기기에서 한 번만 — 여러 기기에 겹쳐 들어가지 않게) */
export async function plusApi(p, body, env, uid) {
  const J = (o, st) => new Response(JSON.stringify(o), { status: st || 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  await plusSchema(env.DB);
  if (p === '/api/pay/plus/claim') {
    const rows = (await env.DB.prepare("SELECT l.item AS id, l.amt AS amt FROM ledger l LEFT JOIN plus_claims c ON c.user_id = l.user_id AND c.id = l.item WHERE l.user_id = ? AND l.op = 'plus_bonus' AND c.id IS NULL LIMIT 24").bind(uid).all()).results;
    const got = [];
    for (const r of rows) { const x = await env.DB.prepare('INSERT OR IGNORE INTO plus_claims (user_id, id, at) VALUES (?, ?, ?)').bind(uid, r.id, now()).run(); if (x.meta && x.meta.changes) got.push({ id: r.id, amt: r.amt }); }
    return J({ ok: true, got });
  }
  return J({ ok: false, reason: 'route' }, 404);
}
/* 크론(3시간마다): 이용 기간 동안 매달 보너스, 기간이 끝난 이용권은 종료 표시. 다시 결제하는 일은 없다 */
export async function plusCron(env) {
  if (!env.DB) return { ok: false };
  await plusSchema(env.DB);
  const t = now(), out = { bonus: 0, ended: 0 };
  const bon = (await env.DB.prepare("SELECT user_id, started, bonus_next, period_end FROM plus_subs WHERE status = 'active' AND bonus_next <= ? AND bonus_next < period_end LIMIT 100").bind(t).all()).results;
  for (const s of bon) {
    if (await giveBonus(env, s.user_id, s.bonus_next)) out.bonus++;
    let k = 1; while (k < 1200 && addMonths(s.started, k) <= s.bonus_next) k++;   // 다음 보너스: 시작한 날 기준 다음 달(날이 밀리지 않게)
    await env.DB.prepare('UPDATE plus_subs SET bonus_next = ? WHERE user_id = ?').bind(addMonths(s.started, k), s.user_id).run();
  }
  const r = await env.DB.prepare("UPDATE plus_subs SET status = 'ended', updated = ? WHERE status = 'active' AND period_end <= ?").bind(t, t).run();
  out.ended = (r.meta && r.meta.changes) || 0;
  return Object.assign({ ok: true }, out);
}
export async function plusAdminCounts(env) {
  await plusSchema(env.DB);
  const t = now(), r = (await env.DB.prepare("SELECT plan, COUNT(*) AS n FROM plus_subs WHERE status = 'active' AND period_end > ? GROUP BY plan").bind(t).all()).results;
  const soon = await env.DB.prepare("SELECT COUNT(*) AS n FROM plus_subs WHERE status = 'active' AND period_end > ? AND period_end <= ?").bind(t, t + 7 * 864e5).first();
  const o = { active: 0, plus_m1: 0, plus_m3: 0, plus_y1: 0, endingSoon: (soon && soon.n) || 0 };
  r.forEach((x) => { o.active += x.n; if (x.plan in o) o[x.plan] += x.n; });
  return o;
}
