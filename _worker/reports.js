/* MyMyMe 불편·오류 신고 (Cloudflare Worker + D1)
 * - POST /api/report          : 신고 받기 {kind, text, screen, lang, dev, ver}. 글 속 이메일·전화번호는 가려서 저장한다.
 *                               같은 곳(IP를 날짜와 섞어 해시한 값, 원래 IP는 저장 안 함)에서 하루 8건, 전체 하루 300건까지.
 *                               GITHUB_TOKEN(Secret)이 있으면 비공개 저장소(REPORT_REPO, 기본 idoo21c/caretmade)에 이슈로도 남긴다 → 매일 수정 작업이 읽는다.
 * - POST /api/report/status   : 내가 보낸 신고의 상태 {items:[{id,tok}]} → 토큰이 맞는 것만 상태를 돌려준다.
 * - GET  /api/report/public   : 공개 '최근 고친 내역' — 운영자가 쓴 요약(pub)과 상태만. 원문·보낸 사람 정보는 내보내지 않는다.
 * - POST /api/report/admin    : 관리자 전용 {key, op}. op=list(목록·집계) / set(상태·공개 요약·메모) / sync(GitHub 이슈 상태 가져오기)
 * 상태: new 접수 → ok 확인 → fixing 수정 중 → done 완료 (drop 보류·중복) */
const DAY = 864e5, PER_DAY = 8, ALL_DAY = 300, ST = ['new', 'ok', 'fixing', 'done', 'drop'], KINDS = ['bug', 'ux', 'idea'];
const KIND_KO = { bug: '오류', ux: '불편', idea: '제안' };
const J = (o, s, h) => new Response(JSON.stringify(o), { status: s || 200, headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, h || {}) });
const enc = new TextEncoder();
let ready = false;
async function schema(db) {
  if (ready) return;
  await db.prepare("CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, kind TEXT, screen TEXT, lang TEXT, dev TEXT, ver TEXT, text TEXT, status TEXT DEFAULT 'new', pub TEXT DEFAULT '', note TEXT DEFAULT '', gh INTEGER, iph TEXT, tok TEXT, updated INTEGER)").run();
  await db.prepare('CREATE INDEX IF NOT EXISTS reports_iph ON reports (iph, at)').run();
  ready = true;
}
async function sha(s) { const b = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))); return [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); }
const clip = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, n);
export function maskPersonal(t) {   // 이메일·전화번호처럼 보이는 것은 가린다
  return String(t).replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]').replace(/\+?\d[\d\s-]{7,}\d/g, '[number]');
}
async function ghIssue(env, row) {
  if (!env.GITHUB_TOKEN) return null;
  const repo = /^[\w.-]+\/[\w.-]+$/.test(env.REPORT_REPO || '') ? env.REPORT_REPO : 'idoo21c/caretmade';
  const body = ['**종류** ' + KIND_KO[row.kind] + ' · **화면** `' + row.screen + '` · **언어** ' + row.lang + ' · **기기** ' + row.dev + ' · **버전** ' + row.ver, '', '> ' + row.text.replace(/\n/g, '\n> '), '',
    '_MyMyMe 앱 안 신고 #' + row.id + '. 고친 PR에 `Fixes #이슈번호`를 적고, 공개 요약은 이슈 제목을 `[신고#' + row.id + '] 요약`으로 고친 뒤 `공개` 라벨을 붙이면 관리자 화면 동기화 때 반영돼요._'].join('\n');
  try {
    const r = await fetch('https://api.github.com/repos/' + repo + '/issues', { method: 'POST', headers: { Authorization: 'Bearer ' + env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'mymyme-worker', 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '[신고#' + row.id + '] ' + KIND_KO[row.kind] + ' · ' + row.screen + ' · ' + row.text.replace(/\s+/g, ' ').slice(0, 40), body, labels: ['신고', KIND_KO[row.kind]] }) });
    const j = await r.json(); return j && j.number ? j.number : null;
  } catch (e) { return null; }
}
async function sync(env) {
  if (!env.GITHUB_TOKEN) return { ok: false, reason: 'no-token' };
  const repo = /^[\w.-]+\/[\w.-]+$/.test(env.REPORT_REPO || '') ? env.REPORT_REPO : 'idoo21c/caretmade';
  const rows = (await env.DB.prepare("SELECT id, gh, status, pub FROM reports WHERE gh IS NOT NULL AND status NOT IN ('done','drop') ORDER BY id DESC LIMIT 40").all()).results;
  let changed = 0;
  for (const r of rows) {
    try {
      const j = await (await fetch('https://api.github.com/repos/' + repo + '/issues/' + r.gh, { headers: { Authorization: 'Bearer ' + env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'mymyme-worker' } })).json();
      if (!j || !j.number) continue;
      const labels = (j.labels || []).map((l) => l.name), pub = labels.includes('공개') ? clip(String(j.title || '').replace(/^\[신고#\d+\]\s*/, ''), 120) : '';
      let st = r.status;
      if (j.state === 'closed') st = labels.includes('보류') ? 'drop' : 'done'; else if (labels.includes('수정 중')) st = 'fixing'; else if (labels.includes('확인') && st === 'new') st = 'ok';
      const np = pub || r.pub;
      if (st !== r.status || np !== r.pub) { await env.DB.prepare('UPDATE reports SET status = ?, pub = ?, updated = ? WHERE id = ?').bind(st, np, Date.now(), r.id).run(); changed++; }
    } catch (e) {}
  }
  return { ok: true, checked: rows.length, changed };
}
export async function reportsApi(req, env, path, isAdmin) {
  if (!env.DB) return J({ ok: false, reason: 'no-db' }, 503);
  await schema(env.DB);
  const db = env.DB, now = Date.now();
  if (path === '/api/report/public' && req.method === 'GET') {
    const lg = (new URL(req.url).searchParams.get('lang') || 'ko').replace(/[^\w-]/g, '').slice(0, 8);   // 화면 언어와 같은 언어로 들어온 신고만(요약도 그 언어로 쓴다) → 외국어 화면에 한국어가 섞이지 않게
    const list = (await db.prepare("SELECT id, kind, status, pub, updated FROM reports WHERE pub <> '' AND status IN ('ok','fixing','done') AND lang = ? ORDER BY updated DESC LIMIT 30").bind(lg).all()).results;
    return J({ ok: true, list: list.map((x) => ({ kind: x.kind, status: x.status, pub: x.pub, at: x.updated })) }, 200, { 'cache-control': 'public, max-age=300' });
  }
  if (req.method !== 'POST') return J({ ok: false, reason: 'method' }, 405);
  let b; try { b = await req.json(); } catch (e) { return J({ ok: false, reason: 'bad' }, 400); }
  if (path === '/api/report') {
    const kind = KINDS.includes(b.kind) ? b.kind : 'bug', text = maskPersonal(clip(b.text, 1000));
    if (text.replace(/\s/g, '').length < 5) return J({ ok: false, reason: 'short' }, 400);
    const ip = req.headers.get('cf-connecting-ip') || '', iph = (await sha(ip + '|' + new Date(now).toISOString().slice(0, 10) + '|' + (env.SESSION_SECRET || 'mm'))).slice(0, 20);
    const mine = await db.prepare('SELECT COUNT(*) n FROM reports WHERE iph = ? AND at > ?').bind(iph, now - DAY).first(), all = await db.prepare('SELECT COUNT(*) n FROM reports WHERE at > ?').bind(now - DAY).first();
    if ((mine && mine.n >= PER_DAY) || (all && all.n >= ALL_DAY)) return J({ ok: false, reason: 'limit' }, 429);
    const tok = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const row = { kind, text, screen: clip(b.screen, 40).replace(/[^\w-]/g, '') || 'unknown', lang: clip(b.lang, 8).replace(/[^\w-]/g, ''), dev: clip(b.dev, 40), ver: clip(b.ver, 20).replace(/[^\w.-]/g, '') };
    const r = await db.prepare('INSERT INTO reports (at, kind, screen, lang, dev, ver, text, status, iph, tok, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(now, row.kind, row.screen, row.lang, row.dev, row.ver, row.text, 'new', iph, tok, now).run();
    row.id = r.meta && r.meta.last_row_id;
    const gh = await ghIssue(env, row); if (gh) await db.prepare('UPDATE reports SET gh = ? WHERE id = ?').bind(gh, row.id).run();
    return J({ ok: true, id: row.id, tok });
  }
  if (path === '/api/report/status') {
    const items = (Array.isArray(b.items) ? b.items : []).slice(0, 20).filter((x) => x && Number.isInteger(x.id) && typeof x.tok === 'string');
    const out = [];
    for (const x of items) { const r = await db.prepare('SELECT id, status, tok FROM reports WHERE id = ?').bind(x.id).first(); if (r && r.tok === x.tok) out.push({ id: r.id, status: r.status }); }
    return J({ ok: true, list: out });
  }
  if (path === '/api/report/admin') {
    if (!(await isAdmin(b.key))) return J({ ok: false, reason: 'auth' }, 403);
    if (b.op === 'set') {
      const id = +b.id; if (!Number.isInteger(id)) return J({ ok: false, reason: 'bad' }, 400);
      const cur = await db.prepare('SELECT status, pub, note FROM reports WHERE id = ?').bind(id).first(); if (!cur) return J({ ok: false, reason: 'notfound' }, 404);
      const st = ST.includes(b.status) ? b.status : cur.status, pub = b.pub != null ? clip(maskPersonal(b.pub), 120) : cur.pub, note = b.note != null ? clip(b.note, 300) : cur.note;
      await db.prepare('UPDATE reports SET status = ?, pub = ?, note = ?, updated = ? WHERE id = ?').bind(st, pub, note, now, id).run();
      return J({ ok: true });
    }
    if (b.op === 'sync') return J(await sync(env));
    const f = ST.includes(b.status) ? b.status : '', q = 'SELECT id, at, kind, screen, lang, dev, ver, text, status, pub, note, gh, updated FROM reports' + (f ? ' WHERE status = ?' : '') + ' ORDER BY id DESC LIMIT 100';
    const list = (await (f ? db.prepare(q).bind(f) : db.prepare(q)).all()).results;
    const by = async (col) => (await db.prepare('SELECT ' + col + ' k, COUNT(*) n FROM reports GROUP BY ' + col).all()).results;
    const days = (await db.prepare("SELECT strftime('%Y-%m-%d', (at + 32400000) / 1000, 'unixepoch') d, COUNT(*) n FROM reports WHERE at > ? GROUP BY d ORDER BY d").bind(now - 14 * DAY).all()).results;
    return J({ ok: true, list, status: await by('status'), kind: await by('kind'), lang: await by('lang'), screen: (await db.prepare('SELECT screen k, COUNT(*) n FROM reports GROUP BY screen ORDER BY n DESC LIMIT 12').all()).results, days, gh: !!env.GITHUB_TOKEN });
  }
  return J({ ok: false, reason: 'notfound' }, 404);
}
