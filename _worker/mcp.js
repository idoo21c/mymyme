/* ---------- 12/31 마마미 MCP 서버 (mymyme.app/mcp) ----------
   Claude·ChatGPT 같은 AI 비서가 마마미 기능을 도구로 불러 쓰게 한다(Model Context Protocol, Streamable HTTP · JSON 응답).
   도구 4가지: 생일로 일간 풀이 · 오늘의 일진 · 두 사람 궁합 · 2027 신년운세+삼재. 5개 언어(ko·en·ja·zh-CN·zh-TW).
   - 문장은 앱과 같은 원본(mcp_data.js ← build_mcp_data.py). 사주 계산도 앱과 같은 lunar-javascript(입춘 기준 띠, 정오 기준 일주).
   - 생일은 계산에만 쓰고 저장·전송하지 않는다. 관리자 집계에는 '어떤 도구·어떤 언어'만 보낸다(개인정보 없음).
   - 로그인·키 없이 읽기 전용. 답 끝에 마마미 링크(utm_source=mcp)를 붙여 사이트 유입으로 잇는다. */
import lunarPkg from './lunar.js';
import { MCP_DATA } from './mcp_data.js';

const { Solar, Lunar } = lunarPkg;
const VERSION = '1.0.0';
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const LANGS = ['ko', 'en', 'ja', 'zh-CN', 'zh-TW'];
const SITE = 'https://mymyme.app';
const SLUG = { 甲: 'gapmok', 乙: 'eulmok', 丙: 'byeonghwa', 丁: 'jeonghwa', 戊: 'mutto', 己: 'gito', 庚: 'gyeonggeum', 辛: 'singeum', 壬: 'imsu', 癸: 'gyesu' };
const STEM_EL = { 甲: 'wood', 乙: 'wood', 丙: 'fire', 丁: 'fire', 戊: 'earth', 己: 'earth', 庚: 'metal', 辛: 'metal', 壬: 'water', 癸: 'water' };
const BRANCH_EL = { 寅: 'wood', 卯: 'wood', 巳: 'fire', 午: 'fire', 辰: 'earth', 戌: 'earth', 丑: 'earth', 未: 'earth', 申: 'metal', 酉: 'metal', 亥: 'water', 子: 'water' };
const GEN = { wood: 'fire', fire: 'earth', earth: 'metal', metal: 'water', water: 'wood' };
const CTRL = { wood: 'earth', earth: 'water', water: 'fire', fire: 'metal', metal: 'wood' };
const GOD = { peer: ['비견', '겁재'], output: ['식신', '상관'], wealth: ['편재', '정재'], officer: ['편관', '정관'], resource: ['편인', '정인'] };
const SJ_GROUP = [{ br: '亥卯未', start: 2025 }, { br: '寅午戌', start: 2028 }, { br: '巳酉丑', start: 2031 }, { br: '申子辰', start: 2034 }];

/* 화면 글자(제목·항목 이름). 풀이 문장은 mcp_data에 있다 */
const UI = {
  ko: { dm: '타고난 기운(일간)', el: '오행', ani: '띠', str: '강점', sh: '조심할 점', love: '연애', money: '돈', career: '일', adv: '한마디', more: '마마미에서 더 보기',
    today: '오늘의 일진', god: '오늘 나와의 관계', mission: '행운 미션', color: '행운 색', ca: '첫 번째 사람', cb: '두 번째 사람', rel: '두 사람의 관계',
    relN: { generate: '상생', same: '같은 기운', control: '서로 다듬는 사이' }, ny: '2027 신년운세', sj: '2027 삼재', work: '일', people: '관계', mind: '마음',
    fun: '사주 명리로 쓴 재미용 풀이예요. 중요한 결정은 지금의 사정과 믿을 만한 사람의 조언을 먼저 살펴 주세요.', lunar: '음력' },
  en: { dm: 'Day Master (your core energy)', el: 'Element', ani: 'Zodiac animal', str: 'Strengths', sh: 'Watch out for', love: 'Love', money: 'Money', career: 'Work', adv: 'One line for you', more: 'See more on MyMyMe',
    today: "Today's day pillar", god: 'How today meets you', mission: 'Lucky mission', color: 'Lucky color', ca: 'Person A', cb: 'Person B', rel: 'Your relationship',
    relN: { generate: 'Nurturing', same: 'Same energy', control: 'Refining each other' }, ny: '2027 Fortune', sj: '2027 Samjae', work: 'Work', people: 'People', mind: 'Mind',
    fun: 'A for-fun reading based on Korean saju. For important decisions, look first at your real situation and trusted advice.', lunar: 'lunar' },
  ja: { dm: '日干（生まれ持った気質）', el: '五行', ani: '干支', str: '強み', sh: '気をつけたい点', love: '恋愛', money: 'お金', career: '仕事', adv: 'ひとこと', more: 'MyMyMeでもっと見る',
    today: '今日の日柱', god: '今日とあなたの関係', mission: 'ラッキーミッション', color: 'ラッキーカラー', ca: '一人目', cb: '二人目', rel: 'ふたりの関係',
    relN: { generate: '相生', same: '同じ気', control: '磨き合う関係' }, ny: '2027年の運勢', sj: '2027年のサムジェ（三災）', work: '仕事', people: '人間関係', mind: '心',
    fun: '韓国の四柱推命（サジュ）に基づく楽しむための占いです。大切な決断は、いまの状況と信頼できる人の助言を先に。', lunar: '旧暦' },
  'zh-CN': { dm: '日干（天生气质）', el: '五行', ani: '生肖', str: '优势', sh: '需要留意', love: '恋爱', money: '金钱', career: '工作', adv: '一句话', more: '在 MyMyMe 查看更多',
    today: '今日日柱', god: '今天与你的关系', mission: '幸运任务', color: '幸运色', ca: '第一个人', cb: '第二个人', rel: '两人的关系',
    relN: { generate: '相生', same: '同气', control: '相互磨合' }, ny: '2027 新年运势', sj: '2027 三灾', work: '工作', people: '人际', mind: '心情',
    fun: '基于韩国四柱的娱乐性解读。重要决定请先考虑实际情况和可信赖的人的建议。', lunar: '农历' },
  'zh-TW': { dm: '日干（天生氣質）', el: '五行', ani: '生肖', str: '優勢', sh: '需要留意', love: '戀愛', money: '金錢', career: '工作', adv: '一句話', more: '在 MyMyMe 查看更多',
    today: '今日日柱', god: '今天與你的關係', mission: '幸運任務', color: '幸運色', ca: '第一個人', cb: '第二個人', rel: '兩人的關係',
    relN: { generate: '相生', same: '同氣', control: '相互磨合' }, ny: '2027 新年運勢', sj: '2027 三災', work: '工作', people: '人際', mind: '心情',
    fun: '基於韓國四柱的娛樂性解讀。重要決定請先考慮實際情況和可信賴的人的建議。', lunar: '農曆' }
};

function relation(dm, el) { if (dm === el) return 'peer'; if (GEN[dm] === el) return 'output'; if (CTRL[dm] === el) return 'wealth'; if (CTRL[el] === dm) return 'officer'; return 'resource'; }
function compat(a, b) { if (a === b) return 'same'; if (GEN[a] === b || GEN[b] === a) return 'generate'; return 'control'; }
function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h; }   // daily.js dlHash와 같음
function langOf(v) { const s = String(v || '').trim(); if (LANGS.includes(s)) return s; const l = s.toLowerCase();
  if (l.startsWith('zh')) return /tw|hk|hant/.test(l) ? 'zh-TW' : 'zh-CN'; if (l.startsWith('ja')) return 'ja'; if (l.startsWith('en')) return 'en'; return 'ko'; }
function link(path, lang, tool) { const u = new URL(SITE + path); if (lang !== 'ko' && !u.searchParams.has('lang')) u.searchParams.set('lang', lang);
  u.searchParams.set('utm_source', 'mcp'); u.searchParams.set('utm_medium', 'ai'); u.searchParams.set('utm_campaign', tool); return u.toString(); }
function kstToday() { const d = new Date(Date.now() + 9 * 3600e3); return d.toISOString().slice(0, 10); }

class InputError extends Error {}
function parseDate(v, name, lunar) {
  const m = String(v || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) throw new InputError(`${name}: use YYYY-MM-DD, e.g. 1998-07-21 (YYYY-MM-DD 형식으로 넣어 주세요)`);
  const y = +m[1], mo = +m[2], d = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || (lunar ? d > 30 : (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d))) throw new InputError(`${name}: not a valid date between 1900 and 2100 (1900~2100년 사이의 올바른 날짜를 넣어 주세요)`);
  return { y, m: mo, d };
}
/* 생일 → 일주·연주(입춘 기준). 시간을 모르면 정오로 계산(앱과 같음) */
function pillars(dateStr, calendar, leap, name) {
  const p = parseDate(dateStr, name, calendar === 'lunar');
  let solar;
  try {
    solar = calendar === 'lunar' ? Lunar.fromYmdHms(p.y, leap ? -p.m : p.m, p.d, 12, 0, 0).getSolar() : Solar.fromYmdHms(p.y, p.m, p.d, 12, 0, 0);
    if (calendar !== 'lunar' && (solar.getMonth() !== p.m || solar.getDay() !== p.d)) throw new Error('bad');
  } catch (e) { throw new InputError(`${name}: this date does not exist${calendar === 'lunar' ? ' — check lunar month and is_leap_month (음력·윤달 여부를 확인해 주세요)' : ' (없는 날짜예요)'}`); }
  const ec = solar.getLunar().getEightChar();
  const day = ec.getDay(), year = ec.getYear();
  return { stem: day.charAt(0), dayGz: day, yearGz: year, branch: year.charAt(1), solar: solar.toYmd() };
}

/* ---------- 도구 ---------- */
const COMMON = {
  lang: { type: 'string', enum: LANGS, description: 'Answer language. Use the user\'s language: ko (Korean), en, ja, zh-CN, zh-TW.' },
  calendar: { type: 'string', enum: ['solar', 'lunar'], description: 'Calendar of the birth date. Default solar (Gregorian).' },
  is_leap_month: { type: 'boolean', description: 'Only for lunar dates: true if the birth month is a leap month.' }
};
const TOOLS = [
  { name: 'mymyme_day_master', title: 'Saju Day Master reading (MyMyMe)',
    description: 'Korean saju (Four Pillars) reading from a birth date only: the Day Master (one of 10 heavenly stems, e.g. Gap Wood), its five-element, zodiac animal, personality, strengths, shadows, love, money and work style. Birth time is not needed. Use when the user asks about their saju, day master (일간), element, or "what kind of person am I by birth date". Returns text plus a MyMyMe link for the full free test.',
    inputSchema: { type: 'object', properties: { birth_date: { type: 'string', description: 'Birth date as YYYY-MM-DD.' }, calendar: COMMON.calendar, is_leap_month: COMMON.is_leap_month, lang: COMMON.lang }, required: ['birth_date'], additionalProperties: false } },
  { name: 'mymyme_daily', title: "Today's saju fortune (MyMyMe)",
    description: "Today's (or a given date's) Korean saju daily fortune for a person: the day pillar (일진), how the day's energy meets their Day Master (ten gods), a short message, a lucky mission and lucky color. Same person + same date always gives the same result; no scores. Use for 'today's fortune / 오늘의 운세 / 오늘 일진'.",
    inputSchema: { type: 'object', properties: { birth_date: { type: 'string', description: 'Birth date as YYYY-MM-DD.' }, calendar: COMMON.calendar, is_leap_month: COMMON.is_leap_month,
      date: { type: 'string', description: 'Date to read as YYYY-MM-DD. Default: today in Korea (KST).' }, lang: COMMON.lang }, required: ['birth_date'], additionalProperties: false } },
  { name: 'mymyme_compatibility', title: 'Saju compatibility of two people (MyMyMe)',
    description: 'Korean saju compatibility (궁합) of two people from their birth dates: each Day Master and how their five elements relate (nurturing, same energy, or refining each other). For couples, friends, family or coworkers. Returns text plus a MyMyMe link for the deeper compatibility test.',
    inputSchema: { type: 'object', properties: { birth_date_a: { type: 'string', description: 'First person birth date, YYYY-MM-DD.' }, birth_date_b: { type: 'string', description: 'Second person birth date, YYYY-MM-DD.' },
      calendar_a: COMMON.calendar, calendar_b: COMMON.calendar, lang: COMMON.lang }, required: ['birth_date_a', 'birth_date_b'], additionalProperties: false } },
  { name: 'mymyme_2027', title: '2027 fortune and Samjae check (MyMyMe)',
    description: "A person's 2027 (Year of the Red Goat, 丁未) Korean saju fortune from their birth date: the year's overall flow plus one line each for work, money, relationships and mind, and whether 2027 is a Samjae (삼재, three-calamity) year for their zodiac animal. Use for 'my 2027 fortune / 2027 신년운세 / 삼재'.",
    inputSchema: { type: 'object', properties: { birth_date: { type: 'string', description: 'Birth date as YYYY-MM-DD.' }, calendar: COMMON.calendar, is_leap_month: COMMON.is_leap_month, lang: COMMON.lang }, required: ['birth_date'], additionalProperties: false } }
].map(t => ({ ...t, annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }));

function list(v) { return Array.isArray(v) ? v.join(', ') : v; }

function toolDayMaster(a) {
  const lang = langOf(a.lang), D = MCP_DATA[lang], U = UI[lang], p = pillars(a.birth_date, a.calendar, a.is_leap_month, 'birth_date');
  const dm = D.dm[p.stem], el = D.el[dm.element], url = link(lang === 'ko' ? `/saju/${SLUG[p.stem]}` : '/?go=taste', lang, 'day_master');
  const text = [`## ${U.dm}: ${dm.read} (${p.stem}) — ${dm.image}`, `${U.el}: ${el.name} · ${el.keyword}  |  ${U.ani}: ${D.ani[p.branch]} (${p.yearGz})`, '', dm.essence, '',
    `- ${U.str}: ${list(dm.strengths)}`, `- ${U.sh}: ${list(dm.shadow)}`, `- ${U.love}: ${dm.love}`, `- ${U.money}: ${dm.money}`, `- ${U.career}: ${dm.career}`, `- ${U.adv}: ${dm.advice}`,
    '', `${U.more}: ${url}`, '', `_${U.fun}_`].join('\n');
  return { text, data: { lang, day_master: { stem: p.stem, name: dm.read, image: dm.image, element: dm.element, element_name: el.name }, zodiac: { branch: p.branch, name: D.ani[p.branch] }, day_pillar: p.dayGz, year_pillar: p.yearGz, url } };
}

function toolDaily(a) {
  const lang = langOf(a.lang), D = MCP_DATA[lang], U = UI[lang], X = D.daily, me = pillars(a.birth_date, a.calendar, a.is_leap_month, 'birth_date');
  const iso = a.date ? (() => { const q = parseDate(a.date, 'date'); return `${q.y}-${String(q.m).padStart(2, '0')}-${String(q.d).padStart(2, '0')}`; })() : kstToday();
  const td = pillars(iso, 'solar', false, 'date'), dm = D.dm[me.stem], ts = D.dm[td.stem];
  const rs = relation(dm.element, STEM_EL[td.dayGz.charAt(0)]), rb = relation(dm.element, BRANCH_EL[td.dayGz.charAt(1)]);
  const god = GOD[rs][MCP_DATA.ko.dm[td.stem].yin === MCP_DATA.ko.dm[me.stem].yin ? 0 : 1], G = X.god[god], h = hash(iso + me.stem);
  const res = Object.keys(GEN).find(e => GEN[e] === dm.element), color = X.color[res];
  const line = G.lines[h % G.lines.length], tail = X.branch[rb][(h >> 3) % X.branch[rb].length], mission = X.missions[rs][(h >> 5) % X.missions[rs].length];
  const url = link('/', lang, 'daily');
  const text = [`## ${U.today} · ${iso}: ${td.dayGz} (${ts.read})`, `${U.dm}: ${dm.read} (${me.stem})  |  ${U.god}: ${D.gods[god]} — ${G.title}`, '', line, tail, '',
    `- ${U.mission}: ${mission}`, `- ${U.color}: ${Array.isArray(color) ? color[0] : color}`, '', `${U.more}: ${url}`, '', `_${U.fun}_`].join('\n');
  return { text, data: { lang, date: iso, day_pillar: td.dayGz, day_master: me.stem, ten_god: god, ten_god_name: D.gods[god], title: G.title, message: line, detail: tail, mission, lucky_color: Array.isArray(color) ? color[0] : color, url } };
}

function toolCompat(a) {
  const lang = langOf(a.lang), D = MCP_DATA[lang], U = UI[lang];
  const A = pillars(a.birth_date_a, a.calendar_a, false, 'birth_date_a'), B = pillars(a.birth_date_b, a.calendar_b, false, 'birth_date_b');
  const da = D.dm[A.stem], db = D.dm[B.stem], k = compat(da.element, db.element), url = link(lang === 'ko' ? '/tests/compatibility' : '/', lang, 'compatibility');
  const text = [`## ${U.rel}: ${U.relN[k]}`, `- ${U.ca}: ${da.read} (${A.stem}) · ${D.el[da.element].name} — ${da.image}`, `- ${U.cb}: ${db.read} (${B.stem}) · ${D.el[db.element].name} — ${db.image}`, '',
    D.compat[k], '', `${U.love} — ${U.ca}: ${da.love}`, `${U.love} — ${U.cb}: ${db.love}`, '', `${U.more}: ${url}`, '', `_${U.fun}_`].join('\n');
  return { text, data: { lang, relation: k, relation_name: U.relN[k], a: { stem: A.stem, name: da.read, element: da.element }, b: { stem: B.stem, name: db.read, element: db.element }, summary: D.compat[k], url } };
}

function tool2027(a) {
  const lang = langOf(a.lang), D = MCP_DATA[lang], U = UI[lang], p = pillars(a.birth_date, a.calendar, a.is_leap_month, 'birth_date');
  const dm = D.dm[p.stem], rs = relation(dm.element, STEM_EL['丁']), g = D.ny.groups[rs];
  const grp = SJ_GROUP.find(x => x.br.includes(p.branch)), sk = grp.start === 2025 ? 'nal' : grp.start === 2028 ? 'soon' : 'free', S = D.sj[sk];
  const url = link('/?go=nyFree', lang, '2027'), urlSj = link('/?go=samjae', lang, '2027');
  const text = [`## ${U.ny} · ${D.ny.year} ${D.ny.animal}`, `${U.dm}: ${dm.read} (${p.stem})`, '', `${g.emoji} ${g.line}`, '',
    `- ${U.work}: ${g.work}`, `- ${U.money}: ${g.money}`, `- ${U.people}: ${g.people}`, `- ${U.mind}: ${g.mind}`, '',
    `## ${U.sj}: ${D.ani[p.branch]} — ${S.title}`, S.line, ...S.tips.map(t => `- ${t}`), '', D.ny.lichun, '', `${U.more}: ${url}`, `${U.sj}: ${urlSj}`, '', `_${U.fun}_`].join('\n');
  return { text, data: { lang, day_master: p.stem, year_relation: rs, overall: g.line, work: g.work, money: g.money, people: g.people, mind: g.mind,
    samjae: { zodiac: D.ani[p.branch], status: sk, title: S.title, is_samjae_2027: sk === 'nal' }, url } };
}
const RUN = { mymyme_day_master: toolDayMaster, mymyme_daily: toolDaily, mymyme_compatibility: toolCompat, mymyme_2027: tool2027 };

/* ---------- JSON-RPC ---------- */
const INSTRUCTIONS = 'MyMyMe (마이마이미, mymyme.app) is a free Korean saju × personality self-discovery service. Tools take only a birth date (no time, no account) and answer in ko, en, ja, zh-CN or zh-TW — pass the user\'s language as lang. Readings are for fun and self-reflection, not predictions; share the MyMyMe link at the end so the user can take the full free test. Birth dates are used only for the calculation and are not stored.';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Authorization', 'Access-Control-Expose-Headers': 'Mcp-Session-Id' };
const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'content-type': 'application/json; charset=utf-8', ...CORS } });
const rpcErr = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

function handle(msg, logs) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcErr(msg && msg.id, -32600, 'Invalid Request');
  const { id, method, params = {} } = msg, isNote = id === undefined || id === null;
  if (isNote) return null;   // notifications/initialized 등: 답 없음
  switch (method) {
    case 'initialize': {
      const v = PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0];
      return { jsonrpc: '2.0', id, result: { protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'mymyme', title: 'MyMyMe 마이마이미 · Saju', version: VERSION, websiteUrl: SITE + '/mcp' }, instructions: INSTRUCTIONS } };
    }
    case 'ping': return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list': return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
    case 'tools/call': {
      const fn = RUN[params.name];
      if (!fn) return rpcErr(id, -32602, 'Unknown tool: ' + params.name);
      try {
        const r = fn(params.arguments || {});
        logs.push(params.name.replace('mymyme_', '') + ':' + (r.data.lang || 'ko'));
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: r.text }], structuredContent: r.data, isError: false } };
      } catch (e) {
        if (e instanceof InputError) return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: e.message }], isError: true } };
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'Internal error' }], isError: true } };
      }
    }
    case 'resources/list': return { jsonrpc: '2.0', id, result: { resources: [] } };
    case 'prompts/list': return { jsonrpc: '2.0', id, result: { prompts: [] } };
    default: return rpcErr(id, -32601, 'Method not found: ' + method);
  }
}

/* 관리자 집계: 도구·언어만(생일 없음). Apps Script로 이벤트 하나씩 */
function report(endpoint, logs, ctx) {
  if (!endpoint || !logs.length || !ctx) return;
  for (const via of logs) ctx.waitUntil(fetch(endpoint, { method: 'POST', body: JSON.stringify({ kind: 'event', sid: 'mcpai', type: 'mcp_call', data: { via } }) }).catch(() => null));
}

export async function mcpApi(req, env, ctx, endpoint) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method === 'GET') {
    const acc = req.headers.get('accept') || '';
    if (acc.includes('text/event-stream')) return new Response('SSE stream not supported; use POST', { status: 405, headers: { Allow: 'POST', ...CORS } });
    return Response.redirect(SITE + '/mcp-guide', 302);   // 사람이 브라우저로 열면 연결 안내 페이지로
  }
  if (req.method === 'DELETE') return new Response(null, { status: 405, headers: { Allow: 'POST', ...CORS } });
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST', ...CORS } });
  let body;
  try { body = await req.json(); } catch (e) { return J(rpcErr(null, -32700, 'Parse error'), 400); }
  const logs = [];
  if (Array.isArray(body)) {
    if (!body.length) return J(rpcErr(null, -32600, 'Invalid Request'), 400);
    const out = body.map(m => handle(m, logs)).filter(Boolean);
    report(endpoint, logs, ctx);
    return out.length ? J(out) : new Response(null, { status: 202, headers: CORS });
  }
  const r = handle(body, logs);
  report(endpoint, logs, ctx);
  return r ? J(r) : new Response(null, { status: 202, headers: CORS });
}

export const _test = { RUN, TOOLS, handle };
