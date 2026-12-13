/* IndexNow: 바뀐 주소를 검색엔진(네이버·빙·얀덱스 등)에 바로 알린다.
 * - 키는 공개값(사이트 루트의 /<키>.txt에 같은 글자가 들어 있어야 함). 비밀이 아니다.
 * - 정기(크론 3시간마다): sitemap.xml에서 lastmod가 지난번 알린 값과 달라진 주소만 모아 보낸다(KV PUSH 'ixn:<주소>'에 보낸 lastmod 기록).
 * - 관리자: POST /api/indexnow { key, mode: 'recent' | 'all' } → recent는 위와 같고, all은 사이트맵 전체를 다시 알린다.
 * - 보내는 곳: 네이버(searchadvisor.naver.com/indexnow) + 공용(api.indexnow.org, 빙 등 참여 검색엔진에 공유). 한 번에 최대 1만 개. */
export const IXN_KEY = '4531d399d2637913b44bb6e84eaeccee';
const HOST = 'mymyme.app', SITE = 'https://' + HOST + '/';
const ENGINES = ['https://searchadvisor.naver.com/indexnow', 'https://api.indexnow.org/indexnow'];

async function sitemap(env) {
  const r = await env.ASSETS.fetch(new Request(SITE + 'sitemap.xml'));
  const x = await r.text(), out = [];
  for (const m of x.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = (m[1].match(/<loc>([^<]+)<\/loc>/) || [])[1], mod = (m[1].match(/<lastmod>([^<]+)<\/lastmod>/) || [])[1] || '';
    if (loc && loc.indexOf(SITE) === 0) out.push({ loc: loc.trim(), mod: mod.trim() });
  }
  return out;
}
async function ping(urls) {
  const body = JSON.stringify({ host: HOST, key: IXN_KEY, keyLocation: SITE + IXN_KEY + '.txt', urlList: urls.slice(0, 10000) });
  const res = {};
  for (const e of ENGINES) {
    try { const r = await fetch(e, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body }); res[new URL(e).host] = r.status; }
    catch (err) { res[new URL(e).host] = 'error'; }
  }
  return res;
}
/* mode: 'recent'(바뀐 것만) | 'all'(전부) */
export async function indexNowRun(env, mode) {
  const list = await sitemap(env);
  let pick = list;
  if (mode !== 'all') {
    if (!env.PUSH) return { ok: false, reason: 'no-kv' };
    pick = [];
    for (const u of list) { const was = await env.PUSH.get('ixn:' + u.loc); if (was !== u.mod) pick.push(u); }
  }
  if (!pick.length) return { ok: true, sent: 0, total: list.length };
  const res = await ping(pick.map((u) => u.loc));
  const okAny = Object.values(res).some((s) => s === 200 || s === 202);
  if (okAny && env.PUSH) for (const u of pick) await env.PUSH.put('ixn:' + u.loc, u.mod);
  if (env.PUSH) await env.PUSH.put('ixn:last', JSON.stringify({ at: Date.now(), mode: mode || 'recent', sent: pick.length, res }));
  return { ok: okAny, sent: pick.length, total: list.length, res, urls: pick.slice(0, 20).map((u) => u.loc) };
}
export async function indexNowLast(env) { try { return JSON.parse((env.PUSH && await env.PUSH.get('ixn:last')) || 'null'); } catch (e) { return null; } }
