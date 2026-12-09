/* 함께하기 라운지 API (/api/lounge/*) — 마음 사우나·오늘의 고요를 같은 시간에 하는 사람끼리 (12/9)
 * 저장: D1(DB). 표는 첫 요청 때 만든다.
 *   lg_user(pid PK, pub, kh, nk, band, lang, card, at)   pid = 익명번호(sid) 해시, pub = 다른 사람에게 보이는 번호(pid의 해시). sid·생년월일은 저장·전달하지 않음
 *   lg_here(pid PK, room, at)                           지금 방에 있는 사람(90초 안에 소식이 있으면 '있음')
 *   lg_msg(id PK, room, pid, text, at, rep, hid)          짧은 대화(40자). 24시간 뒤 지움. 신고 2번이면 숨김
 *   lg_link(a, b, at)  a가 b에게 인연 요청. 양쪽 다 있으면 '인연'     lg_block(a, b)  a가 b를 차단(서로 안 보임)
 *   lg_done(pid, d, kind)  오늘 사우나·고요를 했는지(팀 화면용)     lg_team(id PK, owner, name, at)  lg_tm(team, pid)
 * 방 = 활동(sauna|still) + 화면 언어 + 나이대(a: 만 19세+, t: 만 14~18세). 다른 나이대끼리는 서로 보이지 않는다(귀인 찾기와 같은 기준) */
const enc = new TextEncoder();
const J = (o, s) => new Response(JSON.stringify(o), { status: s || 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const LANGS = ['ko', 'en', 'es', 'ja', 'th', 'vi', 'zh-CN', 'zh-TW'];
const KINDS = ['sauna', 'still'];
const BAD = /(https?:|www\.|open\.kakao|kakao|\.com|\.kr|\.net|@|\d[\d\s-]{6,}\d|카톡|톡\s?아이디|텔레그램|telegram|line\s?id|라인\s?아이디|오픈채팅|인스타|insta|dm\s|디엠|시발|씨발|ㅅㅂ|병신|ㅄ|좆|섹스|sex|조건|fuck|shit|bitch|nude|nudes)/i;
const clean = (s, max) => String(s || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
const today = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const NOW = () => Date.now();

async function schema(db) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS lg_user (pid TEXT PRIMARY KEY, pub TEXT UNIQUE, kh TEXT, nk TEXT, band TEXT, lang TEXT, card TEXT, at INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS lg_here (pid TEXT PRIMARY KEY, room TEXT, at INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS lg_msg (id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT, pid TEXT, text TEXT, at INTEGER, rep INTEGER DEFAULT 0, hid INTEGER DEFAULT 0)'),
    db.prepare('CREATE TABLE IF NOT EXISTS lg_link (a TEXT, b TEXT, at INTEGER, PRIMARY KEY (a, b))'),
    db.prepare('CREATE TABLE IF NOT EXISTS lg_block (a TEXT, b TEXT, PRIMARY KEY (a, b))'),
    db.prepare('CREATE TABLE IF NOT EXISTS lg_rep (msg INTEGER, pid TEXT, at INTEGER, PRIMARY KEY (msg, pid))'),
    db.prepare('CREATE TABLE IF NOT EXISTS lg_done (pid TEXT, d TEXT, kind TEXT, PRIMARY KEY (pid, d, kind))'),
    db.prepare('CREATE TABLE IF NOT EXISTS lg_team (id TEXT PRIMARY KEY, owner TEXT, name TEXT, at INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS lg_tm (team TEXT, pid TEXT, PRIMARY KEY (team, pid))'),
    db.prepare('CREATE INDEX IF NOT EXISTS lg_msg_room ON lg_msg (room, id)'),
  ]);
}
async function me(db, b) {
  const sid = clean(b.sid, 40), key = String(b.mkey || '');
  if (!/^[a-z0-9]{4,40}$/i.test(sid) || key.length < 16 || key.length > 80) return null;
  const pid = (await sha('mm-lg:' + sid)).slice(0, 20), kh = (await sha('mm-lgk:' + key)).slice(0, 32);
  const u = await db.prepare('SELECT * FROM lg_user WHERE pid = ?1').bind(pid).first();
  if (u && u.kh !== kh) return { bad: true };
  return { pid, kh, u };
}
const roomOf = (kind, lang, band) => kind + '|' + lang + '|' + band;
async function blockedSet(db, pid) {
  const r = await db.prepare('SELECT a, b FROM lg_block WHERE a = ?1 OR b = ?1').bind(pid).all();
  const s = new Set(); (r.results || []).forEach((x) => s.add(x.a === pid ? x.b : x.a)); return s;
}
async function mutual(db, pid) {
  const r = await db.prepare('SELECT l1.b AS o FROM lg_link l1 JOIN lg_link l2 ON l2.a = l1.b AND l2.b = l1.a WHERE l1.a = ?1').bind(pid).all();
  return (r.results || []).map((x) => x.o);
}

export async function loungeApi(req, env, path, isAdmin) {
  if (!env.DB) return J({ ok: false, reason: 'no-db' }, 503);
  if (req.method !== 'POST') return J({ ok: false, reason: 'method' }, 405);
  let b; try { b = await req.json(); } catch (e) { return J({ ok: false, reason: 'bad' }, 400); }
  const db = env.DB; await schema(db);
  const op = path.replace('/api/lounge/', '');

  if (op === 'admin') {
    if (!(await isAdmin(b.key))) return J({ ok: false, reason: 'auth' }, 403);
    if (b.op && b.id) {
      if (b.op === 'hide') await db.prepare('UPDATE lg_msg SET hid = 1 WHERE id = ?1').bind(+b.id).run();
      if (b.op === 'show') await db.prepare('UPDATE lg_msg SET hid = 0, rep = 0 WHERE id = ?1').bind(+b.id).run();
      if (b.op === 'delete') await db.prepare('DELETE FROM lg_msg WHERE id = ?1').bind(+b.id).run();
      return J({ ok: true });
    }
    const d0 = NOW() - 864e5, q = (s, ...a) => db.prepare(s).bind(...a).first();
    const users = await q('SELECT COUNT(*) n FROM lg_user'), msgs = await q('SELECT COUNT(*) n FROM lg_msg WHERE at > ?1', d0), here = await q('SELECT COUNT(*) n FROM lg_here WHERE at > ?1', NOW() - 90000);
    const links = await q('SELECT COUNT(*) n FROM lg_link l1 JOIN lg_link l2 ON l2.a = l1.b AND l2.b = l1.a'), teams = await q('SELECT COUNT(*) n FROM lg_team'), blocks = await q('SELECT COUNT(*) n FROM lg_block');
    const rooms = await db.prepare('SELECT room, COUNT(*) n FROM lg_msg WHERE at > ?1 GROUP BY room ORDER BY n DESC LIMIT 20').bind(d0).all();
    const reps = await db.prepare('SELECT id, room, text, at, rep, hid FROM lg_msg WHERE rep > 0 ORDER BY at DESC LIMIT 50').all();
    return J({ ok: true, users: users.n, msgs24: msgs.n, here: here.n, mutual: Math.floor(links.n / 2), teams: teams.n, blocks: blocks.n, rooms: rooms.results || [], reported: reps.results || [] });
  }

  const m = await me(db, b);
  if (!m) return J({ ok: false, reason: 'auth' }, 400);
  if (m.bad) return J({ ok: false, reason: 'device' }, 403);
  if (Math.random() < 0.03) { await db.prepare('DELETE FROM lg_msg WHERE at < ?1').bind(NOW() - 864e5).run(); await db.prepare('DELETE FROM lg_here WHERE at < ?1').bind(NOW() - 864e5).run(); }

  if (op === 'join') {   // 함께하기 켜기·방 들어오기: 나이(만 나이 숫자)는 나이대 판정에만 쓰고 저장하지 않음
    const age = +b.age, kind = KINDS.includes(b.kind) ? b.kind : '', lang = LANGS.includes(b.lang) ? b.lang : 'ko';
    if (!(age >= 14 && age < 120)) return J({ ok: false, reason: 'age' }, 400);
    if (!kind) return J({ ok: false, reason: 'kind' }, 400);
    const band = age >= 19 ? 'a' : 't';
    if (!m.u) {
      const pub = (await sha('mm-lgp:' + m.pid)).slice(0, 10), h = parseInt(pub.slice(0, 6), 16);
      const nk = [h % 24, (h >> 5) % 24, 1 + (h >> 10) % 99].join('.');
      await db.prepare('INSERT INTO lg_user (pid, pub, kh, nk, band, lang, card, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)').bind(m.pid, pub, m.kh, nk, band, lang, '', NOW()).run();
      m.u = { pid: m.pid, pub, nk, band, lang, card: '' };
    } else if (m.u.band !== band || m.u.lang !== lang) { await db.prepare('UPDATE lg_user SET band = ?2, lang = ?3, at = ?4 WHERE pid = ?1').bind(m.pid, band, lang, NOW()).run(); m.u.band = band; m.u.lang = lang; }
    await db.prepare('INSERT INTO lg_here (pid, room, at) VALUES (?1, ?2, ?3) ON CONFLICT(pid) DO UPDATE SET room = ?2, at = ?3').bind(m.pid, roomOf(kind, lang, band), NOW()).run();
    return J({ ok: true, pub: m.u.pub, nk: m.u.nk, band });
  }
  if (!m.u) return J({ ok: false, reason: 'join' }, 400);
  const room = KINDS.includes(b.kind) ? roomOf(b.kind, m.u.lang, m.u.band) : '';

  if (op === 'poll') {   // 지금 방 사람 + 새 대화 + 받은 인연 요청 수
    if (!room) return J({ ok: false, reason: 'kind' }, 400);
    await db.prepare('INSERT INTO lg_here (pid, room, at) VALUES (?1, ?2, ?3) ON CONFLICT(pid) DO UPDATE SET room = ?2, at = ?3').bind(m.pid, room, NOW()).run();
    const bl = await blockedSet(db, m.pid), mu = new Set(await mutual(db, m.pid));
    const sent = new Set(((await db.prepare('SELECT b FROM lg_link WHERE a = ?1').bind(m.pid).all()).results || []).map((x) => x.b));
    const ppl = ((await db.prepare('SELECT u.pid, u.pub, u.nk FROM lg_here h JOIN lg_user u ON u.pid = h.pid WHERE h.room = ?1 AND h.at > ?2 ORDER BY h.at DESC LIMIT 40').bind(room, NOW() - 90000).all()).results || [])
      .filter((x) => !bl.has(x.pid)).map((x) => ({ p: x.pub, nk: x.nk, me: x.pid === m.pid ? 1 : 0, link: mu.has(x.pid) ? 2 : sent.has(x.pid) ? 1 : 0 }));
    const since = Math.max(0, +b.since || 0);
    const msgs = ((await db.prepare('SELECT m.id, m.text, m.at, m.pid, u.pub, u.nk FROM lg_msg m JOIN lg_user u ON u.pid = m.pid WHERE m.room = ?1 AND m.id > ?2 AND m.hid = 0 AND m.at > ?3 ORDER BY m.id DESC LIMIT 30').bind(room, since, NOW() - 600000).all()).results || [])
      .filter((x) => !bl.has(x.pid)).reverse().map((x) => ({ id: x.id, t: x.text, at: x.at, p: x.pub, nk: x.nk, me: x.pid === m.pid ? 1 : 0 }));
    const inc = await db.prepare('SELECT COUNT(*) n FROM lg_link l WHERE l.b = ?1 AND NOT EXISTS (SELECT 1 FROM lg_link r WHERE r.a = ?1 AND r.b = l.a) AND NOT EXISTS (SELECT 1 FROM lg_block k WHERE k.a = ?1 AND k.b = l.a)').bind(m.pid).first();
    return J({ ok: true, ppl, msgs, inc: inc.n, mu: mu.size });
  }
  if (op === 'say') {
    const t = clean(b.text, 40);
    if (!room) return J({ ok: false, reason: 'kind' }, 400);
    if (t.length < 1) return J({ ok: false, reason: 'empty' }, 400);
    if (BAD.test(t) || BAD.test(t.replace(/\s/g, ''))) return J({ ok: false, reason: 'text' }, 400);
    const last = await db.prepare('SELECT at FROM lg_msg WHERE pid = ?1 ORDER BY id DESC LIMIT 1').bind(m.pid).first();
    if (last && NOW() - last.at < 3000) return J({ ok: false, reason: 'slow' }, 429);
    const cnt = await db.prepare('SELECT COUNT(*) n FROM lg_msg WHERE pid = ?1 AND at > ?2').bind(m.pid, NOW() - 600000).first();
    if (cnt.n >= 30) return J({ ok: false, reason: 'slow' }, 429);
    const r = await db.prepare('INSERT INTO lg_msg (room, pid, text, at) VALUES (?1, ?2, ?3, ?4)').bind(room, m.pid, t, NOW()).run();
    return J({ ok: true, id: r.meta && r.meta.last_row_id });
  }
  const other = async (pub) => /^[0-9a-f]{10}$/.test(String(pub || '')) ? await db.prepare('SELECT pid, pub, nk, band, card FROM lg_user WHERE pub = ?1').bind(pub).first() : null;
  if (op === 'link' || op === 'unlink' || op === 'block') {
    const o = await other(b.to); if (!o || o.pid === m.pid) return J({ ok: false, reason: 'none' }, 404);
    if (o.band !== m.u.band) return J({ ok: false, reason: 'band' }, 403);   // 다른 나이대끼리는 인연을 맺을 수 없음
    if (op === 'block') { await db.batch([db.prepare('INSERT OR IGNORE INTO lg_block (a, b) VALUES (?1, ?2)').bind(m.pid, o.pid), db.prepare('DELETE FROM lg_link WHERE (a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1)').bind(m.pid, o.pid), db.prepare('DELETE FROM lg_tm WHERE pid = ?2 AND team IN (SELECT id FROM lg_team WHERE owner = ?1)').bind(m.pid, o.pid)]); return J({ ok: true }); }
    if (op === 'unlink') { await db.prepare('DELETE FROM lg_link WHERE (a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1)').bind(m.pid, o.pid).run(); return J({ ok: true }); }
    const bk = await db.prepare('SELECT 1 x FROM lg_block WHERE (a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1)').bind(m.pid, o.pid).first(); if (bk) return J({ ok: false, reason: 'none' }, 404);
    const day = await db.prepare('SELECT COUNT(*) n FROM lg_link WHERE a = ?1 AND at > ?2').bind(m.pid, NOW() - 864e5).first(); if (day.n >= 20) return J({ ok: false, reason: 'limit' }, 429);
    await db.prepare('INSERT OR IGNORE INTO lg_link (a, b, at) VALUES (?1, ?2, ?3)').bind(m.pid, o.pid, NOW()).run();
    const back = await db.prepare('SELECT 1 x FROM lg_link WHERE a = ?2 AND b = ?1').bind(m.pid, o.pid).first();
    return J({ ok: true, mutual: !!back });
  }
  if (op === 'report') {
    const id = +b.msg; if (!id) return J({ ok: false }, 400);
    const mr = await db.prepare('SELECT room FROM lg_msg WHERE id = ?1').bind(id).first();
    if (!mr || !mr.room.endsWith('|' + m.u.lang + '|' + m.u.band)) return J({ ok: false, reason: 'none' }, 404);   // 볼 수 있는 방의 말만 신고
    const r = await db.prepare('INSERT OR IGNORE INTO lg_rep (msg, pid, at) VALUES (?1, ?2, ?3)').bind(id, m.pid, NOW()).run();
    if (r.meta && r.meta.changes) await db.prepare('UPDATE lg_msg SET rep = rep + 1, hid = CASE WHEN rep + 1 >= 2 THEN 1 ELSE hid END WHERE id = ?1').bind(id).run();
    return J({ ok: true });
  }
  if (op === 'card') {   // 인연에게만 보여 줄 내 결과 카드(고른 것만): 유형 이름·4글자·일간·리포트 코드·단톡방 코드
    let c = ''; if (b.on && b.card && typeof b.card === 'object') { const x = b.card; c = JSON.stringify({ tn: clean(x.tn, 30), cd: clean(x.cd, 4), s: clean(x.s, 1), mm: /^[2-9A-HJKMNP-Z]{6}$/.test(x.mm || '') ? x.mm : '', gc: /^GC-\d[EI][SN][TF][JP][GD]$/.test(x.gc || '') ? x.gc : '' }); }
    await db.prepare('UPDATE lg_user SET card = ?2 WHERE pid = ?1').bind(m.pid, c).run(); return J({ ok: true });
  }
  if (op === 'done') { if (KINDS.includes(b.kind)) await db.prepare('INSERT OR IGNORE INTO lg_done (pid, d, kind) VALUES (?1, ?2, ?3)').bind(m.pid, today(), b.kind).run(); return J({ ok: true }); }
  if (op === 'mine') {   // 나의 인연·받은 요청·팀
    const d = today(), bl = await blockedSet(db, m.pid);
    const done = async (pid) => ((await db.prepare('SELECT kind FROM lg_done WHERE pid = ?1 AND d = ?2').bind(pid, d).all()).results || []).map((x) => x.kind);
    const row = async (pid) => { const u = await db.prepare('SELECT pub, nk, card FROM lg_user WHERE pid = ?1').bind(pid).first(); if (!u) return null; let c = null; try { c = u.card ? JSON.parse(u.card) : null; } catch (e) {} return { p: u.pub, nk: u.nk, card: c, done: await done(pid) }; };
    const mu = await mutual(db, m.pid), friends = [];
    for (const pid of mu.slice(0, 60)) { if (bl.has(pid)) continue; const r = await row(pid); if (r) friends.push(r); }
    const incR = ((await db.prepare('SELECT l.a FROM lg_link l WHERE l.b = ?1 AND NOT EXISTS (SELECT 1 FROM lg_link r WHERE r.a = ?1 AND r.b = l.a) ORDER BY l.at DESC LIMIT 30').bind(m.pid).all()).results || []).map((x) => x.a).filter((x) => !bl.has(x));
    const inc = []; for (const pid of incR) { const u = await db.prepare('SELECT pub, nk FROM lg_user WHERE pid = ?1').bind(pid).first(); if (u) inc.push({ p: u.pub, nk: u.nk }); }
    const tids = ((await db.prepare('SELECT team FROM lg_tm WHERE pid = ?1').bind(m.pid).all()).results || []).map((x) => x.team), teams = [];
    for (const id of tids) {
      const t = await db.prepare('SELECT id, owner, name FROM lg_team WHERE id = ?1').bind(id).first(); if (!t) continue;
      const mem = ((await db.prepare('SELECT pid FROM lg_tm WHERE team = ?1').bind(id).all()).results || []).map((x) => x.pid), ms = [];
      for (const pid of mem) { if (bl.has(pid)) continue; const r = await row(pid); if (r) { r.me = pid === m.pid ? 1 : 0; ms.push(r); } }
      teams.push({ id: t.id, name: t.name, own: t.owner === m.pid ? 1 : 0, ms });
    }
    let card = null; try { card = m.u.card ? JSON.parse(m.u.card) : null; } catch (e) {}
    return J({ ok: true, pub: m.u.pub, nk: m.u.nk, card, friends, inc, teams, done: await done(m.pid) });
  }
  if (op === 'team') {   // 팀 만들기(인연 2~5명 + 나) · 나가기
    if (b.leave) { await db.prepare('DELETE FROM lg_tm WHERE team = ?1 AND pid = ?2').bind(String(b.leave), m.pid).run(); const left = await db.prepare('SELECT COUNT(*) n FROM lg_tm WHERE team = ?1').bind(String(b.leave)).first(); if (!left.n) await db.prepare('DELETE FROM lg_team WHERE id = ?1').bind(String(b.leave)).run(); return J({ ok: true }); }
    const name = clean(b.name, 14); if (name.length < 1 || BAD.test(name)) return J({ ok: false, reason: 'text' }, 400);
    const mu = new Set(await mutual(db, m.pid)), pubs = Array.isArray(b.members) ? b.members.slice(0, 5) : [], pids = [];
    for (const p of pubs) { const o = await other(p); if (o && mu.has(o.pid)) pids.push(o.pid); }
    if (pids.length < 1) return J({ ok: false, reason: 'members' }, 400);
    const own = await db.prepare('SELECT COUNT(*) n FROM lg_team WHERE owner = ?1').bind(m.pid).first(); if (own.n >= 5) return J({ ok: false, reason: 'limit' }, 429);
    const id = (await sha('mm-lgt:' + m.pid + NOW() + Math.random())).slice(0, 12);
    await db.batch([db.prepare('INSERT INTO lg_team (id, owner, name, at) VALUES (?1, ?2, ?3, ?4)').bind(id, m.pid, name, NOW())].concat([m.pid].concat(pids).map((p) => db.prepare('INSERT OR IGNORE INTO lg_tm (team, pid) VALUES (?1, ?2)').bind(id, p))));
    return J({ ok: true, id });
  }
  return J({ ok: false, reason: 'op' }, 404);
}
