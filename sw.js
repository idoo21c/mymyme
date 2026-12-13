/* MyMyMe 웹앱 서비스 워커.
 * (12/8까지는 '네트워크 먼저'였고, 12/9부터 아래 방식) 서버(Apps Script)·폰트 등 다른 사이트 요청은 건드리지 않는다 */
/* 12/9 속도 개선:
 *  - 화면(HTML)·작은 파일: '저장본 먼저 + 뒤에서 새로 받기'(stale-while-revalidate). 다시 올 때 바로 열리고, 새 버전은 뒤에서 받아 둔다.
 *    앱은 /version.txt로 새 버전을 알아채면 스스로 새로고침하므로(updCheck) 오래된 화면에 머물지 않는다.
 *  - 이름에 해시가 붙은 파일(js-*, lang-*)·그림(webp·png·jpg, /tarot/): '저장본 먼저'(내용이 바뀌면 이름이 바뀜)
 *  - 서버(API)·로그인·사진 분석 모델·관리자는 건드리지 않는다 */
var CACHE = 'mymyme-v7';
/* 12/13: 앱 첫 화면('./')으로 가로채면 안 되는 주소.
 *  - PASS: 블로그·문서·지역 페이지(화면 이동일 때 서버 페이지를 그대로 보여준다). 예전엔 /blog/로 들어가도 앱 첫 화면이 떠서 블로그가 안 보였다.
 *  - PASS_FILE: RSS·사이트맵·llms 같은 SEO 파일은 저장하지 않고 늘 서버에서 받는다(내용이 자주 바뀐다). */
var PASS = /^\/(blog|about|faq|tests|types|saju|temples|privacy|terms|refund|s|en|ja|th|vi|es|zh-CN|zh-TW)(\/|$)/;
var PASS_FILE = /^\/(rss\.xml|sitemap\.xml|llms\.txt|llms-full\.txt|robots\.txt|legal\.json)$/;
var SHELL = ['./', './daily-reflections.js', './icon-192.png', './icon-512.png', './manifest.webmanifest'];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); }));
});
function put(req, res) { if (res && res.ok && res.type === 'basic') { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); } return res; }
self.addEventListener('fetch', function (e) {
  var req = e.request, url = new URL(req.url), p = url.pathname;
  if (req.method !== 'GET' || url.origin !== self.location.origin || p.indexOf('admin') >= 0) return;
  if (p.indexOf('/api/') === 0 || p.indexOf('/auth/') === 0 || p === '/version.txt' || p === '/sw.js') return;   // 로그인·지갑 응답, 버전 확인은 저장하지 않는다
  if (p.indexOf('/hands/') === 0 || p.indexOf('/face/') === 0) return;   // 사진 분석 모델(수 MB~19MB)은 브라우저 기본 캐시에 맡긴다
  if (PASS_FILE.test(p)) return;   // RSS·사이트맵·llms·robots·legal: 저장하지 않고 늘 서버에서
  if (req.mode === 'navigate' && PASS.test(p)) return;   // 블로그·문서·지역 페이지 화면 이동은 앱 셸('./')로 가로채지 않고 서버 페이지로
  if (/^\/(js|lang)-[^/]+\.js$/.test(p) || /\.(webp|png|jpg|jpeg|svg)$/.test(p) || p.indexOf('/tarot/') === 0) {
    e.respondWith(caches.match(req).then(function (hit) { return hit || fetch(req).then(function (res) { return put(req, res); }); }));
    return;
  }
  var key = req.mode === 'navigate' ? new Request('./') : req;
  if (req.mode === 'navigate' && url.search && /[?&](v|pair|with|go|lang|hl|ref|s|push|demo|utm_source)=/.test(url.search)) key = req;   // 공유·딥링크 주소는 그 주소대로
  e.respondWith(caches.match(key).then(function (hit) {
    var net = fetch(req).then(function (res) { if (res && res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req.mode === 'navigate' ? './' : req, copy); }); } return res; });
    if (hit) { e.waitUntil(net.catch(function () {})); return hit; }
    return net.catch(function () { return caches.match('./'); });
  }));
});

/* 웹 푸시: 관리자가 보낸 공지·새 기능 알림을 띄우고, 누르면 해당 화면을 연다 */
self.addEventListener('push', function (e) {
  var d = {}; try { d = e.data ? e.data.json() : {}; } catch (err) { d = { title: 'MyMyMe', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'MyMyMe', { body: d.body || '', icon: './icon-192.png', badge: './icon-192.png', tag: d.tag || 'notice', data: { url: d.url || '/' } }));
});
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) { if (list[i].url.indexOf(self.location.origin) === 0 && 'focus' in list[i]) { list[i].navigate(url); return list[i].focus(); } }
    return self.clients.openWindow(url);
  }));
});
