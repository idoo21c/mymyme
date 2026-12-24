/* ---------- 코인 충전 결제 (토스페이먼츠 결제창 v2 · 12/10) ----------
 * 흐름: 앱 → /api/pay/order(서버가 가격을 정하고 주문번호 발급) → 토스 결제창 → /pay/success?paymentKey&orderId&amount
 *       → 앱이 /api/pay/confirm → 서버가 금액·주인을 확인한 뒤 토스 승인 API 호출 → 성공하면 계정 지갑에 유상 코인 + 장부(op='pay')
 * · 가격은 서버의 CATALOG만 믿는다(화면·주소창의 금액은 확인용). 승인은 주문당 한 번만(멱등).
 * · 승인 API가 실패해도 바로 실패로 보지 않고 주문 조회로 실제 상태를 확인한다(토스 권장).
 * · 환불은 '요청'만 받는다(refund_req). 관리자가 확인하고 /api/pay/admin/cancel로 토스 취소 + 지갑에서 회수.
 * · 출시 전에는 payAllowed(심사용 계정·PAY_TEST_EMAILS)만. 키: 변수 TOSS_CLIENT_KEY(공개 키), 비밀 TOSS_SECRET_KEY(샘이 클라우드플레어에 직접).
 *   테스트 키(test_ck_/test_sk_)면 실제 돈이 나가지 않는다. 테스트·실서비스 키를 섞지 않는다. */
import { authUid, authSchema, payAllowed } from './auth.js';
import { plusApi, plusInfo, plusGrant, plusRefund, plusAdminCounts, PASSES } from './plus.js';

export const CATALOG = {
  p10: { coins: 10, won: 1000, usd: 1, name: '마이마이미 코인 10개' },
  p55: { coins: 55, won: 5000, usd: 5, name: '마이마이미 코인 55개 (보너스 5)' },
  p120: { coins: 120, won: 10000, usd: 10, name: '마이마이미 코인 120개 (보너스 20)' }
};
/* 12/24 해외 결제: 한국 밖에서 접속하면 미국 달러(USD)로, 해외 카드(VISA·Mastercard·AMEX·JCB)만. 토스와 달러 승인·달러 정산으로 협의.
   가격은 달러로 딱 떨어지게(센트 없음). 통화는 접속 국가(Cloudflare)로 서버가 정한다. 테스트 키이거나 시험 계정이면 ?cur로 바꿔 볼 수 있다 */
function payCurrency(req, env, email, body) {
  const want = String(body && body.cur || new URL(req.url).searchParams.get('cur') || '').toUpperCase();
  const tester = String(env.PAY_TEST_EMAILS || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean).indexOf(String(email || '').toLowerCase()) >= 0;
  if ((want === 'USD' || want === 'KRW') && (tester || String(env.TOSS_CLIENT_KEY || '').trim().startsWith('test_'))) return want;
  const c = req.cf && req.cf.country;
  return c && c !== 'KR' && c !== 'T1' && c !== 'XX' ? 'USD' : 'KRW';
}
const priceOf = (it, cur) => cur === 'USD' ? it.usd : it.won;
const orderName = (it, cur) => cur !== 'USD' ? it.name : it.months ? 'MyMyMe Plus ' + (it.months === 12 ? '1 year' : it.months + (it.months > 1 ? ' months' : ' month')) : 'MyMyMe ' + it.coins + ' coins';   // 해외 카드 결제창·영수증에 보이는 이름(영어)
const ITEMS = Object.assign({}, CATALOG, PASSES);
/* 12/15 첫 충전 보너스 +10%: 코인 결제를 한 번도 하지 않은 계정의 첫 코인 주문에 결제 금액의 10%만큼(1,000원당 1코인) 더 준다. 보너스라 환불 계산에서는 빠진다 */
const FIRST_BONUS_RATE = 0.1;
async function isFirstCharge(env, uid) {
  const r = await env.DB.prepare("SELECT 1 AS x FROM pay_orders WHERE user_id = ? AND item LIKE 'p%' AND item NOT LIKE 'plus_%' AND status IN ('done','refund_req','refunded') LIMIT 1").bind(uid).first();
  return !r;
}
const firstBonus = (it) => Math.floor(it.won / 100 * FIRST_BONUS_RATE);   // 원화·달러 모두 같은 코인 수(1,000원 = $1 = 1코인)
/* 12/16 유상 코인 유효기간: 결제일로부터 1년(토스페이먼츠 심사 요청). 지나면 남은 코인을 소멸 처리한다(크론) */
export const COIN_VALID_MS = 365 * 864e5;
export async function payExpireCron(env) {
  if (!env.DB) return { ok: false };
  await schema(env.DB);
  const t = now(), rows = (await env.DB.prepare("SELECT id, user_id, coins, used FROM pay_orders WHERE status = 'done' AND item LIKE 'p%' AND item NOT LIKE 'plus_%' AND done_at < ? AND coins > COALESCE(used, 0) LIMIT 200").bind(t - COIN_VALID_MS).all()).results;
  for (const o of rows) {
    const left = o.coins - (o.used || 0);
    await env.DB.batch([
      env.DB.prepare('UPDATE pay_orders SET used = coins, expired = ? WHERE id = ?').bind(left, o.id),
      env.DB.prepare('UPDATE wallet SET paid = MAX(0, paid - ?), updated = ? WHERE user_id = ?').bind(left, t, o.user_id),
      env.DB.prepare('INSERT INTO ledger (user_id, at, op, pool, amt, item) VALUES (?, ?, ?, ?, ?, ?)').bind(o.user_id, t, 'expire', 'paid', -left, o.id)
    ]);
  }
  return { ok: true, expired: rows.length };
}   // 주문 받을 수 있는 상품: 코인 + 플러스 이용권(coins 0)
const TOSS = 'https://api.tosspayments.com/v1/payments';
const J = (o, s) => new Response(JSON.stringify(o), { status: s || 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const now = () => Date.now();
const rid = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');

async function schema(db) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS pay_orders (id TEXT PRIMARY KEY, user_id TEXT, item TEXT, coins INTEGER, amount INTEGER, status TEXT, payment_key TEXT, method TEXT, receipt TEXT, created INTEGER, done_at INTEGER, refund_at INTEGER, note TEXT)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_pay_user ON pay_orders (user_id, created)'),
    db.prepare('CREATE TABLE IF NOT EXISTS pay_spends (rid TEXT PRIMARY KEY, user_id TEXT, at INTEGER, item TEXT, amt INTEGER, paid INTEGER)')
  ]);
  for (const c of ['used INTEGER DEFAULT 0', 'refund_amt INTEGER', 'refund_coins INTEGER', 'expired INTEGER', "currency TEXT DEFAULT 'KRW'"]) { try { await db.prepare('ALTER TABLE pay_orders ADD COLUMN ' + c).run(); } catch (e) {} }   // 12/15 유상 코인 사용량·환불액(이미 있으면 넘어감)
}
/* 12/15 환불 금액(환불 정책 1항): 결제 후 7일 안에 하나도 안 썼으면 전액.
   그 밖에는 남은 유상 코인 중 보너스를 뺀 몫(보너스부터 쓴 것으로 봄)을 1코인 100원으로 계산해 10%를 뺀다(10원 단위 내림). 이용권(plus_*)은 관리자가 금액을 정한다 */
export function refundWon(o, t) {
  if (!o || o.status !== 'done' && o.status !== 'refund_req' || !(o.coins > 0)) return 0;
  const used = Math.max(0, o.used || 0), left = Math.max(0, o.coins - used);
  if (used === 0 && (t || Date.now()) - (o.done_at || 0) < 7 * 864e5) return o.amount;
  if (o.currency === 'USD') {   // 12/24 달러: 보너스를 뺀 코인 수로 1코인 값을 정하고 10%를 뺀다(센트 단위 내림)
    const it = CATALOG[o.item], base = it ? Math.floor(it.won / 100) : 0;
    return base ? Math.floor(Math.min(base, left) * (o.amount / base) * 0.9 * 100) / 100 : 0;
  }
  const base = Math.floor(o.amount / 100);
  return Math.floor(Math.min(base, left) * 90 / 10) * 10;
}
/* 키 상태: ok | missing | widget(결제위젯 키 gck/gsk는 결제창에서 안 됨) | mixed(테스트·실서비스 섞임) | bad. 값은 밖으로 내보내지 않는다 */
export function payKeyState(env) {
  const ck = String(env.TOSS_CLIENT_KEY || '').trim(), sk = String(env.TOSS_SECRET_KEY || '').trim();
  if (!ck || !sk) return 'missing';
  if (/^(test|live)_g(ck|sk)_/.test(ck) || /^(test|live)_g(ck|sk)_/.test(sk)) return 'widget';
  if (!/^(test|live)_ck_/.test(ck) || !/^(test|live)_sk_/.test(sk)) return 'bad';
  if (ck.slice(0, 4) !== sk.slice(0, 4)) return 'mixed';
  return 'ok';
}
function keys(env) {
  const ck = String(env.TOSS_CLIENT_KEY || '').trim(), sk = String(env.TOSS_SECRET_KEY || '').trim(), st = payKeyState(env);
  return { ok: st === 'ok', state: st, ck, sk, test: ck.startsWith('test_') };
}
const basic = (sk) => 'Basic ' + btoa(sk + ':');
async function customerKey(env, uid) {   // 회원번호를 그대로 쓰지 않고 해시(22~255자, 영문·숫자·-_=.@)
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode('ck:' + uid)));
  return 'mm_' + Array.from(h.slice(0, 18), (b) => b.toString(16).padStart(2, '0')).join('');
}
async function userInfo(env, uid) {
  const u = await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(uid).first() || {};
  const ids = (await env.DB.prepare('SELECT provider FROM identities WHERE user_id = ?').bind(uid).all()).results.map((r) => r.provider);
  return { email: u.email || '', ids };
}
async function grant(env, o, pay) {   // 승인된 주문 하나를 지갑에 한 번만 넣는다(status 'pending' → 'done' 바뀔 때만)
  const db = env.DB, t = now();
  const r = await db.prepare("UPDATE pay_orders SET status = 'done', payment_key = ?, method = ?, receipt = ?, done_at = ? WHERE id = ? AND status = 'pending'")
    .bind(pay.paymentKey || '', String(pay.easyPay && pay.easyPay.provider || pay.method || ''), String(pay.receipt && pay.receipt.url || ''), t, o.id).run();
  if (!r.meta || !r.meta.changes) return false;
  await db.batch([
    db.prepare('INSERT INTO wallet (user_id, updated) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING').bind(o.user_id, t),
    db.prepare('UPDATE wallet SET paid = paid + ?, updated = ? WHERE user_id = ?').bind(o.coins, t, o.user_id),
    db.prepare('INSERT INTO ledger (user_id, at, op, pool, amt, item) VALUES (?, ?, ?, ?, ?, ?)').bind(o.user_id, t, 'pay', 'paid', o.coins, o.id)
  ]);
  return true;
}
const view = (o) => {
  const isPass = /^plus_/.test(o.item), used = Math.max(0, o.used || 0), est = isPass ? null : refundWon(o);
  return { id: o.id, item: o.item, coins: o.coins, amount: o.amount, currency: o.currency || 'KRW', status: o.status, method: o.method || '', receipt: o.receipt || '', at: o.done_at || o.created,
    used, left: Math.max(0, (o.coins || 0) - used), refundEst: est, expiresAt: isPass ? null : (o.done_at || o.created) + COIN_VALID_MS, expired: o.expired || 0, refundAmt: o.refund_amt == null ? null : o.refund_amt, refundCoins: o.refund_coins == null ? null : o.refund_coins,
    refundable: o.status === 'done' && (isPass ? now() - (o.done_at || 0) < 365 * 864e5 : est > 0) };
};


export async function payApi(req, env, url, isAdmin) {
  const p = url.pathname, post = req.method === 'POST', K = keys(env);
  if (!env.DB || !env.SESSION_SECRET) return J({ ok: false, reason: 'off' }, 503);
  if (post && req.headers.get('origin') !== url.origin) return J({ ok: false, reason: 'origin' }, 403);
  await authSchema(env); await schema(env.DB);
  const body = post ? await req.json().catch(() => ({})) : {};

  if (p === '/api/pay/admin/list' || p === '/api/pay/admin/cancel') {   // 관리자: 주문·환불 요청 보기, 취소
    if (!(await isAdmin(String(body.key || '')))) return J({ ok: false, reason: 'auth' }, 401);
    if (p === '/api/pay/admin/list') {
      const rows = (await env.DB.prepare("SELECT * FROM pay_orders WHERE status IN ('done','refund_req','refunded') ORDER BY created DESC LIMIT 200").all()).results;
      return J({ ok: true, test: K.test, keys: K.state, plus: await plusAdminCounts(env), orders: rows.map((o) => Object.assign(view(o), { note: o.note || '' })) });   // 회원 정보는 보내지 않는다
    }
    const o = await env.DB.prepare('SELECT * FROM pay_orders WHERE id = ?').bind(String(body.id || '')).first();
    if (!o || !/^(done|refund_req)$/.test(o.status) || !o.payment_key) return J({ ok: false, reason: 'state' }, 400);
    // 환불 금액: 관리자가 적은 금액(이용권·특수 사례) 또는 규정 계산값. 결제 금액을 넘을 수 없다
    const want = body.amount != null && body.amount !== '' ? (o.currency === 'USD' ? Math.floor(+body.amount * 100) / 100 : Math.floor(+body.amount)) : (PASSES[o.item] ? o.amount : refundWon(o));   // 달러는 센트까지
    if (!(want > 0) || want > o.amount) return J({ ok: false, reason: 'amount', est: refundWon(o) }, 400);
    const cbody = { cancelReason: String(body.reason || '고객 요청 환불').slice(0, 200) };
    if (want < o.amount) cbody.cancelAmount = want;   // 부분 취소
    const r = await fetch(TOSS + '/' + encodeURIComponent(o.payment_key) + '/cancel', { method: 'POST', headers: { Authorization: basic(K.sk), 'Content-Type': 'application/json', 'Idempotency-Key': 'cancel_' + o.id },
      body: JSON.stringify(cbody) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !/^(CANCELED|PARTIAL_CANCELED)$/.test(j.status)) return J({ ok: false, reason: 'toss', code: j.code || '', message: j.message || '' }, 502);
    const t = now(), back = Math.max(0, o.coins - (o.used || 0));   // 아직 안 쓴 유상 코인만 회수
    await env.DB.batch([
      env.DB.prepare("UPDATE pay_orders SET status = 'refunded', refund_at = ?, refund_amt = ?, refund_coins = ?, used = coins WHERE id = ?").bind(t, want, back, o.id),
      env.DB.prepare('UPDATE wallet SET paid = MAX(0, paid - ?), updated = ? WHERE user_id = ?').bind(back, t, o.user_id),
      env.DB.prepare('INSERT INTO ledger (user_id, at, op, pool, amt, item) VALUES (?, ?, ?, ?, ?, ?)').bind(o.user_id, t, 'refund-pay', 'paid', -back, o.id)
    ]);
    if (PASSES[o.item]) await plusRefund(env, o.user_id, o.item);   // 이용권을 환불하면 그만큼 기간을 줄인다
    return J({ ok: true });
  }

  const uid = await authUid(req, env);
  if (!uid) return J({ ok: false, reason: 'login' }, 401);
  const ui = await userInfo(env, uid), allowed = payAllowed(env, ui.email, ui.ids);

  if (p === '/api/pay/config') return J({ ok: true, allowed, ready: K.ok, test: K.test, clientKey: allowed && K.ok ? K.ck : '', items: ITEMS, currency: payCurrency(req, env, ui.email, null), plus: await plusInfo(env, uid), first: await isFirstCharge(env, uid), firstRate: FIRST_BONUS_RATE });
  if (p === '/api/pay/history') {
    const rows = (await env.DB.prepare("SELECT * FROM pay_orders WHERE user_id = ? AND status IN ('done','refund_req','refunded') ORDER BY created DESC LIMIT 30").bind(uid).all()).results;
    return J({ ok: true, orders: rows.map(view) });
  }
  if (!post) return J({ ok: false, reason: 'method' }, 405);
  if (p === '/api/pay/plus/claim') return plusApi(p, body, env, uid);
  if (p === '/api/pay/spend') {   // 12/15 코인 사용 기록: 기기가 무료 코인부터 쓰고 모자란 몫(paid)만큼 유상 코인을 썼다고 알린다. 오래된 결제부터 차감(한 번만)
    const rid = String(body.rid || '').slice(0, 40), amt = Math.max(0, Math.floor(+body.amt || 0)), item = String(body.item || '').slice(0, 40);
    let paid = Math.max(0, Math.min(amt, Math.floor(+body.paid || 0)));
    if (!/^[a-z0-9]{8,40}$/.test(rid) || !amt) return J({ ok: false, reason: 'bad' }, 400);
    const dup = await env.DB.prepare('SELECT 1 AS x FROM pay_spends WHERE rid = ?').bind(rid).first();
    if (dup) return J({ ok: true, already: true });
    const rows = (await env.DB.prepare("SELECT id, coins, used FROM pay_orders WHERE user_id = ? AND status = 'done' AND coins > COALESCE(used, 0) ORDER BY done_at").bind(uid).all()).results;
    const t = now(), q = [];
    let need = paid;
    for (const r of rows) { if (!need) break; const take = Math.min(need, r.coins - (r.used || 0)); need -= take; q.push(env.DB.prepare('UPDATE pay_orders SET used = COALESCE(used, 0) + ? WHERE id = ?').bind(take, r.id)); }
    paid -= need;   // 서버에 남은 유상 코인보다 많이 썼다고 하면 남은 만큼만
    q.push(env.DB.prepare('INSERT INTO pay_spends (rid, user_id, at, item, amt, paid) VALUES (?, ?, ?, ?, ?, ?)').bind(rid, uid, t, item, amt, paid));
    if (paid) q.push(env.DB.prepare('UPDATE wallet SET paid = MAX(0, paid - ?), updated = ? WHERE user_id = ?').bind(paid, t, uid));
    if (paid) q.push(env.DB.prepare('INSERT INTO ledger (user_id, at, op, pool, amt, item) VALUES (?, ?, ?, ?, ?, ?)').bind(uid, t, 'spend', 'paid', -paid, item));
    if (amt - paid) q.push(env.DB.prepare('INSERT INTO ledger (user_id, at, op, pool, amt, item) VALUES (?, ?, ?, ?, ?, ?)').bind(uid, t, 'spend', 'free', -(amt - paid), item));
    await env.DB.batch(q);
    return J({ ok: true, paid });
  }   // 보너스 받기는 결제가 닫혀 있어도
  if (!allowed) return J({ ok: false, reason: 'closed' }, 403);
  if (!K.ok) return J({ ok: false, reason: 'keys' }, 503);

  if (p === '/api/pay/order') {
    const it = ITEMS[body.item]; if (!it) return J({ ok: false, reason: 'item' }, 400);
    const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM pay_orders WHERE user_id = ? AND created > ?').bind(uid, now() - 3600e3).first();
    if (recent && recent.n >= 30) return J({ ok: false, reason: 'busy' }, 429);
    const id = 'mm' + new Date(now() + 9 * 3600e3).toISOString().slice(2, 10).replace(/-/g, '') + '_' + rid(16);   // 6~64자, 영문·숫자·_
    const bonus = CATALOG[body.item] && await isFirstCharge(env, uid) ? firstBonus(it) : 0;   // 첫 충전 보너스(승인 때 함께 지급)
    const cur = payCurrency(req, env, ui.email, body), amount = priceOf(it, cur);
    if (!(amount > 0)) return J({ ok: false, reason: 'item' }, 400);
    await env.DB.prepare("INSERT INTO pay_orders (id, user_id, item, coins, amount, status, created, currency) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)").bind(id, uid, body.item, it.coins + bonus, amount, now(), cur).run();
    return J({ ok: true, orderId: id, amount, currency: cur, coins: it.coins + bonus, firstBonus: bonus, orderName: orderName(it, cur), customerKey: await customerKey(env, uid), clientKey: K.ck, test: K.test });
  }
  if (p === '/api/pay/confirm') {
    const id = String(body.orderId || ''), pk = String(body.paymentKey || ''), amt = Number(body.amount);
    const o = await env.DB.prepare('SELECT * FROM pay_orders WHERE id = ? AND user_id = ?').bind(id, uid).first();
    if (!o) return J({ ok: false, reason: 'order' }, 404);
    if (o.status === 'done') return J({ ok: true, already: true, coins: o.coins, order: view(o), plus: PASSES[o.item] ? await plusInfo(env, uid) : null });
    if (o.status !== 'pending' || !pk) return J({ ok: false, reason: 'state' }, 400);
    if (amt !== o.amount) return J({ ok: false, reason: 'amount' }, 400);   // 주소창 금액이 주문과 다르면 승인하지 않는다
    if (CATALOG[o.item] && o.coins > CATALOG[o.item].coins && !(await isFirstCharge(env, uid))) {   // 첫 충전 보너스는 한 번만(주문창을 두 개 열어 둔 경우)
      o.coins = CATALOG[o.item].coins; await env.DB.prepare('UPDATE pay_orders SET coins = ? WHERE id = ?').bind(o.coins, o.id).run();
    }
    let r = await fetch(TOSS + '/confirm', { method: 'POST', headers: { Authorization: basic(K.sk), 'Content-Type': 'application/json', 'Idempotency-Key': 'confirm_' + o.id },
      body: JSON.stringify({ paymentKey: pk, orderId: o.id, amount: o.amount }) });
    let j = await r.json().catch(() => ({}));
    if (!(r.ok && j.status === 'DONE')) {   // 실패처럼 보여도 실제로 승인됐을 수 있어 한 번 조회
      const q = await fetch(TOSS + '/orders/' + encodeURIComponent(o.id), { headers: { Authorization: basic(K.sk) } });
      const qj = await q.json().catch(() => ({}));
      if (q.ok && qj.status === 'DONE' && qj.totalAmount === o.amount) j = qj;
      else { await env.DB.prepare("UPDATE pay_orders SET status = 'failed', note = ? WHERE id = ? AND status = 'pending'").bind(String(j.code || 'fail').slice(0, 60), o.id).run();
        return J({ ok: false, reason: 'toss', code: j.code || '', message: j.message || '' }, 402); }
    }
    if (j.totalAmount !== o.amount) return J({ ok: false, reason: 'amount' }, 400);
    const first = await grant(env, o, j);
    const plus = PASSES[o.item] ? (first ? await plusGrant(env, uid, o.item, o.id) : await plusInfo(env, uid)) : null;   // 이용권: 승인 한 번에 기간 한 번
    const w = await env.DB.prepare('SELECT free, paid FROM wallet WHERE user_id = ?').bind(uid).first();
    const done = await env.DB.prepare('SELECT * FROM pay_orders WHERE id = ?').bind(o.id).first();
    return J({ ok: true, coins: o.coins, order: view(done), wallet: w, plus });
  }
  if (p === '/api/pay/fail') {   // 결제창에서 취소·실패: 주문만 닫는다(승인 API는 부르지 않음)
    await env.DB.prepare("UPDATE pay_orders SET status = 'canceled', note = ? WHERE id = ? AND user_id = ? AND status = 'pending'").bind(String(body.code || '').slice(0, 60), String(body.orderId || ''), uid).run();
    return J({ ok: true });
  }
  if (p === '/api/pay/refund') {   // 환불 요청(7일 이내). 처리는 관리자가 확인 후
    const o = await env.DB.prepare('SELECT * FROM pay_orders WHERE id = ? AND user_id = ?').bind(String(body.orderId || ''), uid).first();
    if (!o || o.status !== 'done' || !view(o).refundable) return J({ ok: false, reason: 'state' }, 400);
    await env.DB.prepare("UPDATE pay_orders SET status = 'refund_req', note = ? WHERE id = ?").bind(String(body.reason || '').slice(0, 200), o.id).run();
    return J({ ok: true });
  }
  return J({ ok: false, reason: 'route' }, 404);
}
