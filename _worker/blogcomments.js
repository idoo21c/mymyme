/* MyMyMe Journal 블로그 댓글 API (/api/blog/*) — Cloudflare Worker + D1 (2026-12-20)
 * - GET    /api/blog/comments?slug=...  : 글별 댓글 목록 (is_deleted = 0, 오래된 순)
 * - POST   /api/blog/comments           : 댓글 등록 {slug, author, password, content, hp?}
 *     닉네임 1~20자, 비밀번호 4~100자, 내용 1~1000자. 비밀번호는 Web Crypto SHA-256(댓글마다 솔트)으로만 저장.
 *     허니팟(hp/website)이 채워지면 조용히 성공처럼 응답하고 저장하지 않는다.
 *     IP는 날짜·비밀값과 섞은 SHA-256 해시(ip_hash)로만 두고 원래 IP는 저장하지 않는다.
 *     같은 IP 3초에 1개, 1시간 15개, 전체 하루 1000개까지.
 * - POST   /api/blog/comments/delete    : 댓글 삭제 {id, password} / 관리자 {id, key}
 * - DELETE /api/blog/comments           : 위와 같음 (id·password·key는 JSON 본문 또는 쿼리)
 * 삭제는 soft delete(is_deleted = 1). 서버는 제어문자 제거·길이 제한만 하고,
 * 화면은 반드시 textContent로 그려 XSS를 막는다(HTML로 해석하지 않음). */
const enc = new TextEncoder();
const J = (o, s, h) => new Response(JSON.stringify(o), { status: s || 200, headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }, h || {}) });
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const AUTHOR_MAX = 20, CONTENT_MAX = 1000, PW_MIN = 4, PW_MAX = 100;
const PER_HOUR = 15, PER_DAY = 1000, GAP_MS = 3000;

let ready = false;
async function schema(db) {
  if (ready) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS blog_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, post_slug TEXT NOT NULL, author TEXT NOT NULL, password_hash TEXT NOT NULL, content TEXT NOT NULL, ip_hash TEXT NOT NULL DEFAULT \'\', created_at INTEGER NOT NULL, is_deleted INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE INDEX IF NOT EXISTS blog_comments_slug ON blog_comments (post_slug, is_deleted, created_at)'),
    db.prepare('CREATE INDEX IF NOT EXISTS blog_comments_ip ON blog_comments (ip_hash, created_at)'),
  ]);
  ready = true;
}
const len = (s) => [...s].length;
function cleanLine(s, max) {   // 닉네임: 한 줄, 제어문자·꺾쇠 제거, 공백 정리, 글자(코드포인트) 수 제한
  return String(s == null ? '' : s).replace(/[\u0000-\u001F\u007F<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max * 4);
}
function cleanContent(s) {   // 댓글: 줄바꿈은 살리고 제어문자 제거, 빈 줄 과다 정리
  return String(s == null ? '' : s).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
async function makePw(password) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return 'v1:' + salt + ':' + await sha('mm-bc:' + salt + ':' + password);
}
async function checkPw(stored, password) {
  const p = String(stored || '').split(':');
  if (p.length !== 3 || p[0] !== 'v1') return false;
  const h = await sha('mm-bc:' + p[1] + ':' + password);
  if (h.length !== p[2].length) return false;
  let d = 0;
  for (let i = 0; i < h.length; i++) d |= h.charCodeAt(i) ^ p[2].charCodeAt(i);
  return d === 0;
}
async function ipHashOf(req, env) {
  const ip = (req.headers.get('cf-connecting-ip') || '').trim();
  const day = new Date().toISOString().slice(0, 10);
  return (await sha(ip + '|' + day + '|' + (env.SESSION_SECRET || 'mm-blog'))).slice(0, 32);
}
async function readBody(req) {
  try {
    const ct = (req.headers.get('content-type') || '').toLowerCase();
    if (req.method === 'DELETE' && ct.indexOf('application/json') < 0) {
      const u = new URL(req.url);
      return { id: u.searchParams.get('id'), password: u.searchParams.get('password') || '', key: u.searchParams.get('key') || '' };
    }
    const b = await req.json();
    return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
  } catch (e) { return null; }
}

export async function blogCommentsApi(req, env, path, isAdmin) {
  if (!env.DB) return J({ ok: false, reason: 'no-db' }, 503);
  await schema(env.DB);
  const db = env.DB, url = new URL(req.url), now = Date.now();

  /* 목록 */
  if (path === '/api/blog/comments' && req.method === 'GET') {
    const slug = String(url.searchParams.get('slug') || '').trim().toLowerCase();
    if (!SLUG_RE.test(slug)) return J({ ok: false, reason: 'slug' }, 400);
    const rows = (await db.prepare('SELECT id, author, content, created_at FROM blog_comments WHERE post_slug = ?1 AND is_deleted = 0 ORDER BY created_at ASC, id ASC LIMIT 500').bind(slug).all()).results || [];
    return J({ ok: true, slug, count: rows.length, list: rows.map((x) => ({ id: x.id, author: x.author, content: x.content, created_at: x.created_at })) });
  }

  /* 삭제: 본인(비밀번호 일치) 또는 기존 mymyme 어드민 인증(key) */
  if ((path === '/api/blog/comments/delete' && req.method === 'POST') || (path === '/api/blog/comments' && req.method === 'DELETE')) {
    const b = await readBody(req);
    if (!b) return J({ ok: false, reason: 'bad' }, 400);
    const id = Number(b.id);
    if (!Number.isInteger(id) || id <= 0) return J({ ok: false, reason: 'id' }, 400);
    const row = await db.prepare('SELECT id, post_slug, password_hash, is_deleted FROM blog_comments WHERE id = ?1').bind(id).first();
    if (!row || row.is_deleted) return J({ ok: false, reason: 'notfound' }, 404);
    if (b.slug && String(b.slug).trim().toLowerCase() !== row.post_slug) return J({ ok: false, reason: 'notfound' }, 404);
    let ok = false, admin = false;
    if (typeof b.key === 'string' && b.key.length > 0 && b.key.length <= 200) {
      try { if (await isAdmin(b.key)) { ok = true; admin = true; } } catch (e) {}
    }
    if (!ok) {
      const pw = typeof b.password === 'string' ? b.password : '';
      const ip = req.headers.get('cf-connecting-ip') || '', slot = Math.floor(now / 600000), fk = 'bcdel-fail:' + ip + ':' + slot;
      if (env.PUSH && ip) { const n = +(await env.PUSH.get(fk)) || 0; if (n >= 20) return J({ ok: false, reason: 'limit' }, 429); }
      if (pw && await checkPw(row.password_hash, pw)) ok = true;
      else if (pw && env.PUSH && ip) { const n = +(await env.PUSH.get(fk)) || 0; await env.PUSH.put(fk, String(n + 1), { expirationTtl: 1200 }); }
    }
    if (!ok) return J({ ok: false, reason: 'badpw' }, 403);
    await db.prepare('UPDATE blog_comments SET is_deleted = 1 WHERE id = ?1').bind(id).run();
    return J({ ok: true, id, admin });
  }

  if (path !== '/api/blog/comments' || req.method !== 'POST') return J({ ok: false, reason: 'method' }, 405);

  /* 등록 */
  const b = await readBody(req);
  if (!b) return J({ ok: false, reason: 'bad' }, 400);
  if (['hp', 'website', 'homepage'].some((k) => typeof b[k] === 'string' && b[k].trim().length > 0)) {   // 허니팟: 봇에게는 성공처럼, 저장은 안 함
    return J({ ok: true });
  }
  const slug = String(b.slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return J({ ok: false, reason: 'slug' }, 400);
  const author = cleanLine(b.author, AUTHOR_MAX);
  if (len(author) < 1 || len(author) > AUTHOR_MAX) return J({ ok: false, reason: 'author' }, 400);
  const password = typeof b.password === 'string' ? b.password : '';
  if (password.trim().length < PW_MIN || password.length > PW_MAX) return J({ ok: false, reason: 'password' }, 400);
  const content = cleanContent(b.content);
  if (len(content) < 1) return J({ ok: false, reason: 'content' }, 400);
  if (len(content) > CONTENT_MAX) return J({ ok: false, reason: 'long' }, 400);

  const iph = await ipHashOf(req, env);
  const recent = await db.prepare('SELECT created_at FROM blog_comments WHERE ip_hash = ?1 ORDER BY id DESC LIMIT 1').bind(iph).first();
  if (recent && now - recent.created_at < GAP_MS) return J({ ok: false, reason: 'slow' }, 429);
  const hr = await db.prepare('SELECT COUNT(*) AS n FROM blog_comments WHERE ip_hash = ?1 AND created_at > ?2').bind(iph, now - 3600e3).first();
  if (hr && hr.n >= PER_HOUR) return J({ ok: false, reason: 'limit' }, 429);
  const all = await db.prepare('SELECT COUNT(*) AS n FROM blog_comments WHERE created_at > ?1').bind(now - 864e5).first();
  if (all && all.n >= PER_DAY) return J({ ok: false, reason: 'limit' }, 429);

  const pwh = await makePw(password);
  const r = await db.prepare('INSERT INTO blog_comments (post_slug, author, password_hash, content, ip_hash, created_at, is_deleted) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)').bind(slug, author, pwh, content, iph, now).run();
  const id = r.meta && r.meta.last_row_id;
  return J({ ok: true, comment: { id, author, content, created_at: now } });
}
