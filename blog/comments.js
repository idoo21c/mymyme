/* MyMyMe Journal — 블로그 댓글 (2026-12-20)
   · 글 HTML 하단에 <div id="blog-comments"></div> 와 이 스크립트 한 줄만 넣으면 동작한다.
   · 서버: GET/POST /api/blog/comments, POST /api/blog/comments/delete (Cloudflare Worker + D1)
   · 라벨은 <html lang> 또는 슬러그 언어 접두사에 맞춰 8개 언어(ko·en·ja·es·th·vi·zh-CN·zh-TW)로 자동 전환
   · 사용자가 쓴 닉네임·내용은 textContent로만 그린다(innerHTML에 넣지 않음 → XSS 방어) */
(function () {
  'use strict';

  var root = document.getElementById('blog-comments');
  if (!root) return;

  var DICT = {
    'ko': {
      locale: 'ko-KR',
      title: '댓글', subtitle: '생각을 남겨 주세요. 닉네임과 비밀번호는 댓글을 지울 때만 쓰여요.',
      empty: '아직 댓글이 없어요. 첫 댓글을 남겨 보세요.',
      author: '닉네임', authorPh: '1~20자',
      password: '비밀번호', passwordPh: '4자 이상 (삭제할 때 사용)',
      content: '댓글', contentPh: '서로를 존중하는 댓글을 남겨 주세요. (최대 1000자)',
      submit: '댓글 등록', submitting: '등록 중…', ok: '댓글을 등록했어요.',
      del: '삭제', delTitle: '댓글을 삭제할까요?', delPwPh: '댓글 등록 때 정한 비밀번호',
      delConfirm: '삭제하기', delCancel: '취소', delOk: '댓글을 삭제했어요.',
      errAuthor: '닉네임을 1~20자로 입력해 주세요.', errPassword: '비밀번호는 4자 이상이어야 해요.',
      errContent: '댓글 내용을 입력해 주세요.', errLong: '댓글은 1000자까지 쓸 수 있어요.',
      errBadpw: '비밀번호가 맞지 않아요.', errSlow: '너무 빨라요. 잠시 뒤에 다시 등록해 주세요.',
      errLimit: '잠시 후 다시 시도해 주세요.', errNet: '연결이 잘 안 됐어요. 다시 시도해 주세요.',
      errLoad: '댓글을 불러오지 못했어요.', errNoDb: '댓글 기능을 잠시 사용할 수 없어요.',
      retry: '다시 시도', delLabel: function (a) { return a + '님의 댓글 삭제'; }
    },
    'en': {
      locale: 'en-US',
      title: 'Comments', subtitle: 'Share your thoughts. Your nickname and password are used only to delete your comment.',
      empty: 'No comments yet. Be the first to share your thoughts.',
      author: 'Nickname', authorPh: '1–20 characters',
      password: 'Password', passwordPh: '4+ characters (used to delete)',
      content: 'Comment', contentPh: 'Please be kind. (up to 1,000 characters)',
      submit: 'Post comment', submitting: 'Posting…', ok: 'Your comment was posted.',
      del: 'Delete', delTitle: 'Delete this comment?', delPwPh: 'Password you set when posting',
      delConfirm: 'Delete', delCancel: 'Cancel', delOk: 'Comment deleted.',
      errAuthor: 'Please enter a nickname (1–20 characters).', errPassword: 'Password must be at least 4 characters.',
      errContent: 'Please write a comment.', errLong: 'Comments can be up to 1,000 characters.',
      errBadpw: "That password doesn't match.", errSlow: 'That was quick — please wait a moment and try again.',
      errLimit: 'Please try again in a little while.', errNet: 'Connection failed. Please try again.',
      errLoad: "Couldn't load comments.", errNoDb: 'Comments are temporarily unavailable.',
      retry: 'Try again', delLabel: function (a) { return 'Delete comment by ' + a; }
    },
    'ja': {
      locale: 'ja-JP',
      title: 'コメント', subtitle: '気軽にコメントを残してください。ニックネームとパスワードはコメント削除のときだけ使います。',
      empty: 'まだコメントはありません。最初のコメントをどうぞ。',
      author: 'ニックネーム', authorPh: '1〜20文字',
      password: 'パスワード', passwordPh: '4文字以上（削除時に使用）',
      content: 'コメント', contentPh: '相手を思いやる言葉で。（最大1000文字）',
      submit: 'コメントを投稿', submitting: '投稿中…', ok: 'コメントを投稿しました。',
      del: '削除', delTitle: 'このコメントを削除しますか？', delPwPh: '投稿時に決めたパスワード',
      delConfirm: '削除する', delCancel: 'キャンセル', delOk: 'コメントを削除しました。',
      errAuthor: 'ニックネームを1〜20文字で入力してください。', errPassword: 'パスワードは4文字以上にしてください。',
      errContent: 'コメントを入力してください。', errLong: 'コメントは1000文字までです。',
      errBadpw: 'パスワードが一致しません。', errSlow: '少し間をあけてからもう一度お試しください。',
      errLimit: 'しばらくしてからもう一度お試しください。', errNet: '接続できませんでした。もう一度お試しください。',
      errLoad: 'コメントを読み込めませんでした。', errNoDb: 'コメント機能はしばらく使えません。',
      retry: '再読み込み', delLabel: function (a) { return a + 'さんのコメントを削除'; }
    },
    'es': {
      locale: 'es-ES',
      title: 'Comentarios', subtitle: 'Comparte lo que piensas. Tu apodo y contraseña solo se usan para borrar tu comentario.',
      empty: 'Todavía no hay comentarios. ¡Sé el primero en comentar!',
      author: 'Apodo', authorPh: '1–20 caracteres',
      password: 'Contraseña', passwordPh: '4+ caracteres (se usa para borrar)',
      content: 'Comentario', contentPh: 'Con respeto. (máx. 1000 caracteres)',
      submit: 'Publicar comentario', submitting: 'Publicando…', ok: 'Tu comentario se publicó.',
      del: 'Borrar', delTitle: '¿Borrar este comentario?', delPwPh: 'La contraseña que pusiste al publicar',
      delConfirm: 'Borrar', delCancel: 'Cancelar', delOk: 'Comentario borrado.',
      errAuthor: 'Escribe un apodo de 1 a 20 caracteres.', errPassword: 'La contraseña debe tener al menos 4 caracteres.',
      errContent: 'Escribe un comentario.', errLong: 'El comentario puede tener hasta 1000 caracteres.',
      errBadpw: 'La contraseña no coincide.', errSlow: 'Ve más despacio: espera un momento e inténtalo de nuevo.',
      errLimit: 'Inténtalo de nuevo en unos minutos.', errNet: 'No se pudo conectar. Inténtalo de nuevo.',
      errLoad: 'No se pudieron cargar los comentarios.', errNoDb: 'Los comentarios no están disponibles por ahora.',
      retry: 'Reintentar', delLabel: function (a) { return 'Borrar el comentario de ' + a; }
    },
    'th': {
      locale: 'th-TH',
      title: 'ความคิดเห็น', subtitle: 'แสดงความคิดเห็นได้ที่นี่ ชื่อเล่นและรหัสผ่านใช้สำหรับลบความคิดเห็นของคุณเท่านั้น',
      empty: 'ยังไม่มีความคิดเห็น มาเป็นคนแรกกันเลย',
      author: 'ชื่อเล่น', authorPh: '1–20 ตัวอักษร',
      password: 'รหัสผ่าน', passwordPh: '4 ตัวอักษรขึ้นไป (ใช้ตอนลบ)',
      content: 'ความคิดเห็น', contentPh: 'เขียนด้วยความสุภาพ (ไม่เกิน 1000 ตัวอักษร)',
      submit: 'ส่งความคิดเห็น', submitting: 'กำลังส่ง…', ok: 'ส่งความคิดเห็นแล้ว',
      del: 'ลบ', delTitle: 'ลบความคิดเห็นนี้ใช่ไหม', delPwPh: 'รหัสผ่านที่ตั้งไว้ตอนส่งความคิดเห็น',
      delConfirm: 'ลบเลย', delCancel: 'ยกเลิก', delOk: 'ลบความคิดเห็นแล้ว',
      errAuthor: 'กรอกชื่อเล่น 1–20 ตัวอักษร', errPassword: 'รหัสผ่านต้องมีอย่างน้อย 4 ตัวอักษร',
      errContent: 'กรอกความคิดเห็นก่อนนะ', errLong: 'ความคิดเห็นยาวได้ไม่เกิน 1000 ตัวอักษร',
      errBadpw: 'รหัสผ่านไม่ตรง', errSlow: 'ใจเย็น ๆ รอสักครู่แล้วลองอีกครั้ง',
      errLimit: 'ลองใหม่อีกครั้งในอีกสักครู่', errNet: 'เชื่อมต่อไม่สำเร็จ ลองใหม่อีกครั้ง',
      errLoad: 'โหลดความคิดเห็นไม่สำเร็จ', errNoDb: 'ตอนนี้ยังใช้ความคิดเห็นไม่ได้',
      retry: 'ลองใหม่', delLabel: function (a) { return 'ลบความคิดเห็นของ ' + a; }
    },
    'vi': {
      locale: 'vi-VN',
      title: 'Bình luận', subtitle: 'Để lại suy nghĩ của bạn. Biệt danh và mật khẩu chỉ dùng để xoá bình luận.',
      empty: 'Chưa có bình luận nào. Hãy là người đầu tiên!',
      author: 'Biệt danh', authorPh: '1–20 ký tự',
      password: 'Mật khẩu', passwordPh: 'Từ 4 ký tự (dùng khi xoá)',
      content: 'Bình luận', contentPh: 'Hãy bình luận lịch sự. (tối đa 1000 ký tự)',
      submit: 'Gửi bình luận', submitting: 'Đang gửi…', ok: 'Đã gửi bình luận.',
      del: 'Xoá', delTitle: 'Xoá bình luận này?', delPwPh: 'Mật khẩu bạn đặt khi gửi',
      delConfirm: 'Xoá', delCancel: 'Huỷ', delOk: 'Đã xoá bình luận.',
      errAuthor: 'Nhập biệt danh từ 1–20 ký tự.', errPassword: 'Mật khẩu phải có ít nhất 4 ký tự.',
      errContent: 'Hãy nhập bình luận.', errLong: 'Bình luận tối đa 1000 ký tự.',
      errBadpw: 'Mật khẩu không đúng.', errSlow: 'Hơi nhanh quá — chờ một chút rồi thử lại nhé.',
      errLimit: 'Vui lòng thử lại sau ít phút.', errNet: 'Không kết nối được. Hãy thử lại.',
      errLoad: 'Không tải được bình luận.', errNoDb: 'Tạm thời chưa dùng được bình luận.',
      retry: 'Thử lại', delLabel: function (a) { return 'Xoá bình luận của ' + a; }
    },
    'zh-CN': {
      locale: 'zh-CN',
      title: '评论', subtitle: '欢迎留下你的想法。昵称和密码只用于删除你的评论。',
      empty: '还没有评论，来留下第一条吧。',
      author: '昵称', authorPh: '1–20 个字',
      password: '密码', passwordPh: '4 位以上（删除时使用）',
      content: '评论', contentPh: '请友善发言。（最多 1000 字）',
      submit: '发表评论', submitting: '正在发表…', ok: '评论已发表。',
      del: '删除', delTitle: '要删除这条评论吗？', delPwPh: '发表时设置的密码',
      delConfirm: '确认删除', delCancel: '取消', delOk: '评论已删除。',
      errAuthor: '请填写 1–20 个字的昵称。', errPassword: '密码至少 4 位。',
      errContent: '请填写评论内容。', errLong: '评论最多 1000 个字。',
      errBadpw: '密码不正确。', errSlow: '太快了，请稍等片刻再试。',
      errLimit: '请稍后再试。', errNet: '连接失败，请重试。',
      errLoad: '评论加载失败。', errNoDb: '评论功能暂时不可用。',
      retry: '重试', delLabel: function (a) { return '删除 ' + a + ' 的评论'; }
    },
    'zh-TW': {
      locale: 'zh-TW',
      title: '留言', subtitle: '歡迎留下你的想法。暱稱和密碼只用於刪除你的留言。',
      empty: '還沒有留言，來留下第一則吧。',
      author: '暱稱', authorPh: '1–20 個字',
      password: '密碼', passwordPh: '4 位以上（刪除時使用）',
      content: '留言', contentPh: '請友善發言。（最多 1000 字）',
      submit: '發佈留言', submitting: '正在發佈…', ok: '留言已發佈。',
      del: '刪除', delTitle: '要刪除這則留言嗎？', delPwPh: '發佈時設定的密碼',
      delConfirm: '確認刪除', delCancel: '取消', delOk: '留言已刪除。',
      errAuthor: '請填寫 1–20 個字的暱稱。', errPassword: '密碼至少 4 位。',
      errContent: '請填寫留言內容。', errLong: '留言最多 1000 個字。',
      errBadpw: '密碼不正確。', errSlow: '太快了，請稍等片刻再試。',
      errLimit: '請稍後再試。', errNet: '連線失敗，請重試。',
      errLoad: '留言載入失敗。', errNoDb: '留言功能暫時無法使用。',
      retry: '重試', delLabel: function (a) { return '刪除 ' + a + ' 的留言'; }
    }
  };

  function detectLang(slug) {
    var raw = (document.documentElement.getAttribute('lang') || '').trim().replace(/_/g, '-').toLowerCase();
    if (raw) {
      if (raw.indexOf('zh-cn') === 0 || raw.indexOf('zh-hans') === 0) return 'zh-CN';
      if (raw.indexOf('zh') === 0) return 'zh-TW';
      var base = raw.split('-')[0];
      if (DICT[base]) return base;
    }
    if (/^zh-cn-/.test(slug)) return 'zh-CN';
    if (/^zh-/.test(slug)) return 'zh-TW';
    if (/^ko-/.test(slug)) return 'ko';
    if (/^ja-/.test(slug)) return 'ja';
    if (/^es-/.test(slug)) return 'es';
    if (/^th-/.test(slug)) return 'th';
    if (/^vi-/.test(slug)) return 'vi';
    return 'en';
  }

  function slugOf() {
    var path = location.pathname;
    var canonical = document.querySelector('link[rel="canonical"]');
    if (canonical && canonical.getAttribute('href')) {
      try { path = new URL(canonical.getAttribute('href'), location.href).pathname; } catch (e) {}
    }
    var parts = path.split('/').filter(Boolean);
    var slug = parts.length ? parts[parts.length - 1] : '';
    try { slug = decodeURIComponent(slug); } catch (e) {}
    return slug.replace(/\.html?$/i, '').toLowerCase();
  }

  var slug = slugOf();
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug)) return;
  var T = DICT[detectLang(slug)] || DICT.en;

  /* 스타일시트 주입 */
  (function () {
    if (document.querySelector('link[data-bc-css]')) return;
    var l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = '/blog/comments.css?v=20261220';
    l.setAttribute('data-bc-css', '');
    document.head.appendChild(l);
  })();

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function cpLen(s) { return Array.from ? Array.from(String(s)).length : String(s).length; }
  var timeFmt = null;
  try { timeFmt = new Intl.DateTimeFormat(T.locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (e) {}
  function fmtTime(ms) {
    try {
      if (timeFmt) return timeFmt.format(new Date(ms));
      return new Date(ms).toLocaleString(T.locale);
    } catch (e) { return ''; }
  }
  function errFor(reason) {
    switch (reason) {
      case 'author': return T.errAuthor;
      case 'password': return T.errPassword;
      case 'content': return T.errContent;
      case 'long': return T.errLong;
      case 'badpw': return T.errBadpw;
      case 'slow': return T.errSlow;
      case 'limit': return T.errLimit;
      case 'no-db': return T.errNoDb;
      default: return T.errNet;
    }
  }
  function setNote(node, msg, kind) {
    if (!node) return;
    node.textContent = msg || '';
    node.className = 'bc-note' + (kind ? ' is-' + kind : '');
    if (node._timer) { clearTimeout(node._timer); node._timer = null; }
    if (msg) node._timer = setTimeout(function () { node.textContent = ''; node.className = 'bc-note'; }, 6000);
  }
  function requestJson(url, opts) {
    return fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return { ok: false, reason: 'error' }; }).then(function (j) {
        if (!r.ok && j && j.ok !== true) { j.status = r.status; }
        return j || { ok: false, reason: 'error' };
      });
    });
  }

  /* ---------- 뼈대 ---------- */
  var sec = el('section', 'bc');
  sec.setAttribute('aria-labelledby', 'bc-title');

  var head = el('div', 'bc-head');
  var title = el('h2', 'bc-title', T.title);
  title.id = 'bc-title';
  var countEl = el('span', 'bc-count', '0');
  countEl.setAttribute('aria-hidden', 'true');
  title.appendChild(document.createTextNode(' '));
  title.appendChild(countEl);
  head.appendChild(title);
  head.appendChild(el('p', 'bc-sub', T.subtitle));
  sec.appendChild(head);

  var listNote = el('p', 'bc-note bc-list-note');
  listNote.setAttribute('role', 'status');
  listNote.setAttribute('aria-live', 'polite');
  sec.appendChild(listNote);

  var listEl = el('div', 'bc-list');
  listEl.setAttribute('role', 'list');
  sec.appendChild(listEl);

  var emptyEl = el('p', 'bc-empty', T.empty);
  sec.appendChild(emptyEl);

  var form = el('form', 'bc-form');
  form.setAttribute('novalidate', '');
  form.innerHTML = '';

  var row = el('div', 'bc-row');
  var fAuthor = el('label', 'bc-field');
  fAuthor.appendChild(el('span', 'bc-label', T.author));
  var inAuthor = el('input', 'bc-input');
  inAuthor.type = 'text'; inAuthor.name = 'author'; inAuthor.maxLength = 20; inAuthor.autocomplete = 'nickname';
  inAuthor.setAttribute('placeholder', T.authorPh);
  fAuthor.appendChild(inAuthor);
  var fPw = el('label', 'bc-field');
  fPw.appendChild(el('span', 'bc-label', T.password));
  var inPw = el('input', 'bc-input');
  inPw.type = 'password'; inPw.name = 'password'; inPw.maxLength = 100; inPw.autocomplete = 'new-password';
  inPw.setAttribute('placeholder', T.passwordPh);
  fPw.appendChild(inPw);
  row.appendChild(fAuthor); row.appendChild(fPw);
  form.appendChild(row);

  var fContent = el('label', 'bc-field');
  fContent.appendChild(el('span', 'bc-label', T.content));
  var inContent = el('textarea', 'bc-input bc-textarea');
  inContent.name = 'content'; inContent.rows = 4; inContent.maxLength = 1000;
  inContent.setAttribute('placeholder', T.contentPh);
  fContent.appendChild(inContent);
  form.appendChild(fContent);

  var foot = el('div', 'bc-form-foot');
  var counter = el('span', 'bc-counter', '0 / 1000');
  foot.appendChild(counter);
  var btnSubmit = el('button', 'bc-submit', T.submit);
  btnSubmit.type = 'submit';
  foot.appendChild(btnSubmit);
  form.appendChild(foot);

  var hp = el('input', 'bc-hp');
  hp.type = 'text'; hp.name = 'hp'; hp.tabIndex = -1; hp.autocomplete = 'off';
  hp.setAttribute('aria-hidden', 'true');
  form.appendChild(hp);

  var formNote = el('p', 'bc-note');
  formNote.setAttribute('role', 'status');
  formNote.setAttribute('aria-live', 'polite');
  form.appendChild(formNote);

  sec.appendChild(form);
  root.appendChild(sec);
  root.classList.add('bc-ready');

  function updateCount() { counter.textContent = String(inContent.value.length) + ' / 1000'; }
  inContent.addEventListener('input', updateCount);

  /* ---------- 목록 ---------- */
  var comments = [];
  var busy = false;

  function updateHead() {
    countEl.textContent = String(comments.length);
    emptyEl.hidden = comments.length > 0 || loading;
    listEl.hidden = comments.length === 0;
  }
  function renderList() {
    while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
    comments.forEach(function (c) { listEl.appendChild(renderItem(c)); });
    updateHead();
  }
  function renderItem(c) {
    var item = el('article', 'bc-item');
    item.setAttribute('role', 'listitem');
    item.setAttribute('data-id', String(c.id));

    var iHead = el('div', 'bc-item-head');
    var who = el('strong', 'bc-author', c.author);   /* textContent만 사용 */
    var when = el('time', 'bc-time', fmtTime(c.created_at));
    try { when.setAttribute('datetime', new Date(c.created_at).toISOString()); } catch (e) {}
    var delBtn = el('button', 'bc-del-btn', T.del);
    delBtn.type = 'button';
    delBtn.setAttribute('aria-label', T.delLabel(c.author));
    iHead.appendChild(who); iHead.appendChild(when); iHead.appendChild(delBtn);

    var body = el('p', 'bc-body', c.content);   /* textContent만 사용 → HTML로 해석되지 않음 */

    var box = el('div', 'bc-del-box');
    box.hidden = true;
    var boxTitle = el('p', 'bc-del-title', T.delTitle);
    var boxRow = el('div', 'bc-del-row');
    var delPw = el('input', 'bc-input bc-del-pw');
    delPw.type = 'password'; delPw.maxLength = 100; delPw.autocomplete = 'off';
    delPw.setAttribute('placeholder', T.delPwPh);
    delPw.setAttribute('aria-label', T.delPwPh);
    var delOk = el('button', 'bc-del-confirm', T.delConfirm);
    delOk.type = 'button';
    var delCancel = el('button', 'bc-del-cancel', T.delCancel);
    delCancel.type = 'button';
    boxRow.appendChild(delPw); boxRow.appendChild(delOk); boxRow.appendChild(delCancel);
    var boxNote = el('p', 'bc-note');
    boxNote.setAttribute('role', 'status');
    boxNote.setAttribute('aria-live', 'polite');
    box.appendChild(boxTitle); box.appendChild(boxRow); box.appendChild(boxNote);

    delBtn.addEventListener('click', function () {
      box.hidden = false;
      delBtn.hidden = true;
      setNote(boxNote, '', '');
      delPw.value = '';
      try { delPw.focus(); } catch (e) {}
    });
    delCancel.addEventListener('click', function () {
      box.hidden = true;
      delBtn.hidden = false;
      setNote(boxNote, '', '');
    });
    function doDelete() {
      var pw = delPw.value;
      if (pw.trim().length < 4) { setNote(boxNote, T.errPassword, 'err'); try { delPw.focus(); } catch (e) {} return; }
      if (delOk.disabled) return;
      delOk.disabled = true;
      requestJson('/api/blog/comments/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: c.id, slug: slug, password: pw })
      }).then(function (j) {
        if (j && j.ok) {
          comments = comments.filter(function (x) { return x.id !== c.id; });
          renderList();
          setNote(listNote, T.delOk, 'ok');
        } else if (j && j.reason === 'notfound') {
          comments = comments.filter(function (x) { return x.id !== c.id; });
          renderList();
          setNote(listNote, T.delOk, 'ok');
        } else {
          delOk.disabled = false;
          setNote(boxNote, errFor(j && j.reason), 'err');
        }
      }).catch(function () {
        delOk.disabled = false;
        setNote(boxNote, T.errNet, 'err');
      });
    }
    delOk.addEventListener('click', doDelete);
    delPw.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); doDelete(); }
      if (ev.key === 'Escape') { delCancel.click(); }
    });

    item.appendChild(iHead);
    item.appendChild(body);
    item.appendChild(box);
    return item;
  }

  var loading = true;
  function loadComments() {
    loading = true;
    updateHead();
    requestJson('/api/blog/comments?slug=' + encodeURIComponent(slug), { method: 'GET' }).then(function (j) {
      loading = false;
      if (!j || !j.ok) {
        while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
        comments = [];
        updateHead();
        showLoadError(j && j.reason);
        return;
      }
      comments = Array.isArray(j.list) ? j.list : [];
      listEl.hidden = false;
      renderList();
    }).catch(function () {
      loading = false;
      updateHead();
      showLoadError('net');
    });
  }
  var loadErrEl = null;
  function showLoadError(reason) {
    if (loadErrEl && loadErrEl.parentNode) loadErrEl.parentNode.removeChild(loadErrEl);
    loadErrEl = el('div', 'bc-load-err');
    loadErrEl.appendChild(el('span', '', errFor(reason === 'no-db' ? 'no-db' : 'load')));
    if (reason !== 'no-db') {
      var retry = el('button', 'bc-retry', T.retry);
      retry.type = 'button';
      retry.addEventListener('click', function () {
        if (loadErrEl && loadErrEl.parentNode) loadErrEl.parentNode.removeChild(loadErrEl);
        loadErrEl = null;
        loadComments();
      });
      loadErrEl.appendChild(retry);
    }
    emptyEl.hidden = true;
    sec.insertBefore(loadErrEl, listEl);
  }

  /* ---------- 등록 ---------- */
  function validateForm() {
    var author = inAuthor.value.trim();
    var pw = inPw.value;
    var content = inContent.value.trim();
    if (cpLen(author) < 1 || cpLen(author) > 20) { setNote(formNote, T.errAuthor, 'err'); inAuthor.focus(); return null; }
    if (pw.trim().length < 4 || pw.length > 100) { setNote(formNote, T.errPassword, 'err'); inPw.focus(); return null; }
    if (cpLen(content) < 1) { setNote(formNote, T.errContent, 'err'); inContent.focus(); return null; }
    if (cpLen(content) > 1000) { setNote(formNote, T.errLong, 'err'); inContent.focus(); return null; }
    return { author: author, password: pw, content: content };
  }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (busy) return;
    var v = validateForm();
    if (!v) return;
    busy = true;
    btnSubmit.disabled = true;
    var oldLabel = btnSubmit.textContent;
    btnSubmit.textContent = T.submitting;
    requestJson('/api/blog/comments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: slug, author: v.author, password: v.password, content: v.content, hp: hp.value })
    }).then(function (j) {
      busy = false;
      btnSubmit.disabled = false;
      btnSubmit.textContent = oldLabel;
      if (j && j.ok) {
        if (j.comment && typeof j.comment.id === 'number') {
          comments.push(j.comment);
          renderList();
        } else {
          loadComments();
        }
        inContent.value = '';
        inPw.value = '';
        updateCount();
        setNote(formNote, T.ok, 'ok');
      } else {
        setNote(formNote, errFor(j && j.reason), 'err');
      }
    }).catch(function () {
      busy = false;
      btnSubmit.disabled = false;
      btnSubmit.textContent = oldLabel;
      setNote(formNote, T.errNet, 'err');
    });
  });

  loadComments();
})();
