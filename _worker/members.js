/* MyMyMe 회원 관리·회원 대상 마케팅 (관리자 전용, Cloudflare Worker + D1)
 * 관리자 비밀번호를 Apps Script에 물어 확인한 뒤에만 응답한다(isAdmin).
 * - /api/members/stats : 집계만(회원 수·신규·로그인 방법·언어·소식 동의·메일 가능·한씰 알림)
 * - /api/members/list  : 회원 목록(이메일은 가린 채 a•••@도메인). 원래 이메일은 화면에 내보내지 않는다
 * - /api/members/mail  : 메일 보내기. kind=ad(광고성) → 소식 받기 동의 회원만, 제목 앞 (광고), 밤 9시~아침 8시(한국 시간) 발송 막음, 수신 거부 링크
 *                        kind=notice(서비스 공지: 약관·운영 안내) → 이메일 있는 회원 전체, 광고 내용 금지
 *                        test=주소 → 그 주소 한 곳에만 시험 발송
 *   Resend 묶음 발송(/emails/batch, 한 번에 50명) + cursor로 이어 보내기(무료 요금제 외부 호출 제한 때문에)
 * 받는 정보는 로그인 때 받은 이메일뿐이고, 이름·전화번호는 없다. 카카오 회원은 이메일이 없어 메일 대상이 아니다. */
import { authSchema, unsubSig } from './auth.js';
import { resultsCount } from './results.js';
const SITE = 'https://mymyme.app', DAY = 864e5, MAIL_BATCH = 50;
const J = (o, s) => new Response(JSON.stringify(o), { status: s || 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const mask = (e) => { if (!e) return ''; const [a, d] = String(e).split('@'); return a.slice(0, 1) + '•••@' + (d || ''); };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FOOT = {
  ko: ['㈜칼렛바이오 · 서울 영등포구 선유서로25길 28, 디스테이트 10층 · MyMyMe', '이 메일은 MyMyMe 소식 받기에 동의하신 분께 보내요. 더 받고 싶지 않으면', '수신 거부'],
  en: ['Caretbio Inc. · Seoul, Korea · MyMyMe', 'You get this because you agreed to receive MyMyMe news. To stop,', 'unsubscribe']
};
function kstHour(t) { return new Date(t + 9 * 3600e3).getUTCHours(); }
function target(kind, f) {   // 받는 사람 조건(SQL 조각과 값)
  const w = ['u.email IS NOT NULL', "u.email <> ''"], v = [];
  if (kind === 'ad') w.push('p.mkt = 1');
  if (f.lang && f.lang !== 'all') { w.push('u.lang = ?'); v.push(f.lang); }
  if (f.topic === 'hanseal') w.push("(',' || p.notify || ',') LIKE '%,hanseal,%'");
  return { where: w.join(' AND '), vals: v };
}
async function stats(env) {
  const db = env.DB, t = Date.now(), one = async (q, ...v) => (await db.prepare(q).bind(...v).first()) || {};
  const tot = await one('SELECT COUNT(*) n FROM users'), d7 = await one('SELECT COUNT(*) n FROM users WHERE created > ?', t - 7 * DAY), d30 = await one('SELECT COUNT(*) n FROM users WHERE created > ?', t - 30 * DAY);
  const mail = await one("SELECT COUNT(*) n FROM users WHERE email IS NOT NULL AND email <> ''");
  const mkt = await one('SELECT COUNT(*) n FROM prefs WHERE mkt = 1'), mktMail = await one("SELECT COUNT(*) n FROM users u JOIN prefs p ON p.user_id = u.id WHERE p.mkt = 1 AND u.email IS NOT NULL AND u.email <> ''");
  const seal = await one("SELECT COUNT(*) n FROM prefs WHERE (',' || notify || ',') LIKE '%,hanseal,%'");
  const kch = await one('SELECT COUNT(*) n FROM prefs WHERE kch = 1');
  const prov = (await db.prepare('SELECT provider k, COUNT(DISTINCT user_id) n FROM identities GROUP BY provider').all()).results;
  const lang = (await db.prepare('SELECT lang k, COUNT(*) n FROM users GROUP BY lang').all()).results;
  const days = (await db.prepare("SELECT strftime('%Y-%m-%d', (created + 32400000) / 1000, 'unixepoch') d, COUNT(*) n FROM users WHERE created > ? GROUP BY d ORDER BY d").bind(t - 14 * DAY).all()).results;
  const kept = await resultsCount(env);   // 결과를 계정에 보관한 회원 수(집계만)
  return { kept, total: tot.n || 0, d7: d7.n || 0, d30: d30.n || 0, mail: mail.n || 0, mkt: mkt.n || 0, mktMail: mktMail.n || 0, hanseal: seal.n || 0, kch: kch.n || 0, kchOn: /^_[A-Za-z0-9]{3,20}$/.test(env.KAKAO_CHANNEL || ''), prov, lang, days };
}
async function list(env, b) {
  const page = Math.max(0, Math.floor(+b.page || 0)), q = 'SELECT u.id, u.email, u.lang, u.created, p.mkt, p.mkt_at, p.notify, (SELECT GROUP_CONCAT(provider) FROM identities i WHERE i.user_id = u.id) prov FROM users u LEFT JOIN prefs p ON p.user_id = u.id ORDER BY u.created DESC LIMIT 50 OFFSET ?';
  const rows = (await env.DB.prepare(q).bind(page * 50).all()).results;
  return rows.map((r) => ({ no: r.id.slice(0, 6), email: mask(r.email), lang: r.lang || '', at: r.created, prov: r.prov || '', mkt: !!r.mkt, mktAt: r.mkt_at || null, notify: (r.notify || '').split(',').filter(Boolean) }));
}
function mailHtml(o, kind, lang, unsub) {
  const F = FOOT[lang === 'ko' ? 'ko' : 'en'];
  const body = esc(o.body).replace(/\n/g, '<br>'), btn = o.btn && o.path ? '<p style="margin:22px 0"><a href="' + SITE + esc(o.path) + '" style="display:inline-block;background:#4B3FC7;color:#fff;padding:12px 20px;border-radius:12px;text-decoration:none;font-weight:700">' + esc(o.btn) + '</a></p>' : '';
  return '<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#1E2033;line-height:1.7"><p style="color:#8A8DA3;font-size:13px;margin:0 0 8px">MyMyMe</p><h2 style="margin:0 0 14px;line-height:1.4">' + esc(o.title) + '</h2><p style="margin:0">' + body + '</p>' + btn +
    '<hr style="border:0;border-top:1px solid #E6E4EE;margin:24px 0 12px"><p style="color:#8A8DA3;font-size:12px;margin:0">' + F[0] + '</p>' +
    (kind === 'ad' ? '<p style="color:#8A8DA3;font-size:12px;margin:4px 0 0">' + F[1] + ' <a href="' + unsub + '" style="color:#8A8DA3">' + F[2] + '</a></p>' : '') + '</div>';
}
async function sendBatch(env, items) {
  if (env.MAIL_API_KEY === 'dev-log') { items.forEach((m) => console.log('[dev-log] mail to ' + m.to[0] + ': ' + m.subject)); return true; }
  const r = await fetch('https://api.resend.com/emails/batch', { method: 'POST', headers: { Authorization: 'Bearer ' + env.MAIL_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(items) });
  return r.ok;
}
async function mail(env, b) {
  if (!env.MAIL_API_KEY) return J({ ok: false, reason: 'no-mail' }, 503);
  const kind = b.kind === 'notice' ? 'notice' : 'ad', o = { title: String(b.title || '').slice(0, 80), body: String(b.body || '').slice(0, 2000), btn: String(b.btn || '').slice(0, 30), path: /^\/[^\s"<>]*$/.test(String(b.path || '')) ? String(b.path) : '' };
  if (!o.title || !o.body) return J({ ok: false, reason: 'empty' }, 400);
  const t = Date.now(), h = kstHour(t);
  if (kind === 'ad' && (h >= 21 || h < 8)) return J({ ok: false, reason: 'night' }, 400);   // 밤 9시~아침 8시 광고 발송 금지(별도 야간 동의를 받지 않음)
  const subj = (lang) => (kind === 'ad' ? (lang === 'ko' ? '(광고) ' : '[Ad] ') : '') + o.title;
  const from = 'MyMyMe <news@mymyme.app>';
  if (b.test) {   // 시험 발송: 관리자가 적은 주소 한 곳
    const to = String(b.test).trim(); if (!/^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[a-z]{2,}$/i.test(to)) return J({ ok: false, reason: 'test' }, 400);
    const ok = await sendBatch(env, [{ from, to: [to], subject: subj(b.lang === 'all' || !b.lang ? 'ko' : b.lang), html: mailHtml(o, kind, b.lang === 'all' || !b.lang ? 'ko' : b.lang, SITE + '/auth/unsub?u=test&s=test') }]);
    return J({ ok, sent: ok ? 1 : 0, test: true });
  }
  const tg = target(kind, b), after = String(b.cursor || '');
  const rows = (await env.DB.prepare('SELECT u.id, u.email, u.lang FROM users u LEFT JOIN prefs p ON p.user_id = u.id WHERE ' + tg.where + ' AND u.id > ? ORDER BY u.id LIMIT ' + MAIL_BATCH).bind(...tg.vals, after).all()).results;
  if (!rows.length) return J({ ok: true, sent: 0, done: true });
  const items = [];
  for (const r of rows) { const u = SITE + '/auth/unsub?u=' + encodeURIComponent(r.id) + '&s=' + await unsubSig(env, r.id); items.push({ from, to: [r.email], subject: subj(r.lang), html: mailHtml(o, kind, r.lang, u), headers: kind === 'ad' ? { 'List-Unsubscribe': '<' + u + '>' } : undefined }); }
  const ok = await sendBatch(env, items);
  return J({ ok, sent: ok ? rows.length : 0, failed: ok ? 0 : rows.length, done: rows.length < MAIL_BATCH, cursor: rows[rows.length - 1].id });
}
async function count(env, b) {
  const kind = b.kind === 'notice' ? 'notice' : 'ad', tg = target(kind, b);
  const r = await env.DB.prepare('SELECT COUNT(*) n FROM users u LEFT JOIN prefs p ON p.user_id = u.id WHERE ' + tg.where).bind(...tg.vals).first();
  return J({ ok: true, count: (r && r.n) || 0, mail: !!env.MAIL_API_KEY });
}
/* 푸시 대상 회원 번호 묶음(동의 회원·한씰 알림 신청자) */
export async function memberSet(env, f) {
  if (!env.DB) return new Set();
  await authSchema(env);
  const w = ['1 = 1'], v = [];
  if (f.mkt) w.push('mkt = 1');
  if (f.topic === 'hanseal') w.push("(',' || notify || ',') LIKE '%,hanseal,%'");
  const rows = (await env.DB.prepare('SELECT user_id FROM prefs WHERE ' + w.join(' AND ')).bind(...v).all()).results;
  return new Set(rows.map((r) => r.user_id));
}
export async function membersApi(req, env, path, isAdmin) {
  if (req.method !== 'POST') return J({ ok: false, reason: 'method' }, 405);
  let b; try { b = await req.json(); } catch (e) { return J({ ok: false, reason: 'bad' }, 400); }
  if (!(await isAdmin(b.key))) return J({ ok: false, reason: 'auth' }, 403);
  if (!env.DB || !env.SESSION_SECRET) return J({ ok: false, reason: 'off' }, 503);
  await authSchema(env);
  if (path === '/api/members/stats') return J(Object.assign({ ok: true, mailOn: !!env.MAIL_API_KEY }, await stats(env)));
  if (path === '/api/members/list') return J({ ok: true, rows: await list(env, b) });
  if (path === '/api/members/count') return count(env, b);
  if (path === '/api/members/mail') return mail(env, b);
  return J({ ok: false, reason: 'notfound' }, 404);
}
