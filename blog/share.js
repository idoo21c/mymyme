/* MyMyMe Journal — 글 공유 바 (2026-12-17)
   · "친구에게 이 글 보내기" — navigator.share(OS 공유 시트)가 있으면 호출, 없으면 링크 복사
   · "링크 복사" — 원문 URL 뒤에 utm_source=blog&utm_campaign={slug}&utm_medium=share 를 붙여 클립보드로
   서버 호출·외부 스크립트 없음. 실패해도 글이 읽히는 데 영향이 없다. */
(function () {
  'use strict';

  var bars = document.querySelectorAll('.share-bar');
  if (!bars.length) {
    return;
  }

  var DONE_LABEL = '복사됐어요!';
  var DONE_NOTE = '링크를 복사했어요. 붙여넣기만 하면 돼요.';
  var FAIL_NOTE = '복사가 안 됐어요. 주소창의 주소를 길게 눌러 복사해 주세요.';

  function shareUrl(bar) {
    var canonical = document.querySelector('link[rel="canonical"]');
    var base = (canonical && canonical.getAttribute('href')) || (location.origin + location.pathname);
    base = base.split('#')[0].split('?')[0];
    var slug = bar.getAttribute('data-slug') || location.pathname.split('/').filter(Boolean).pop() || '';
    return base + '?utm_source=blog&utm_campaign=' + encodeURIComponent(slug) + '&utm_medium=share';
  }

  function shareTitle() {
    var og = document.querySelector('meta[property="og:title"]');
    if (og && og.getAttribute('content')) {
      return og.getAttribute('content');
    }
    return (document.title || '').split('|')[0].replace(/\s+$/, '');
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      try {
        var field = document.createElement('textarea');
        field.value = text;
        field.setAttribute('readonly', '');
        field.style.cssText = 'position:fixed;top:-1000px;left:0;opacity:0';
        document.body.appendChild(field);
        field.select();
        field.setSelectionRange(0, text.length);
        var ok = document.execCommand('copy');
        document.body.removeChild(field);
        if (ok) {
          resolve();
        } else {
          reject(new Error('copy-failed'));
        }
      } catch (err) {
        reject(err);
      }
    });
  }

  function say(note, message) {
    if (!note) {
      return;
    }
    note.textContent = message;
    if (note._timer) {
      clearTimeout(note._timer);
    }
    note._timer = setTimeout(function () {
      note.textContent = '';
    }, 2600);
  }

  function flashDone(btn, note) {
    if (!btn.getAttribute('data-label')) {
      btn.setAttribute('data-label', btn.textContent.trim());
    }
    if (btn._timer) {
      clearTimeout(btn._timer);
    }
    btn.textContent = DONE_LABEL;
    btn.classList.add('is-done');
    say(note, DONE_NOTE);
    btn._timer = setTimeout(function () {
      btn.textContent = btn.getAttribute('data-label');
      btn.classList.remove('is-done');
    }, 2000);
  }

  function copyLink(btn, note, url) {
    copyText(url).then(function () {
      flashDone(btn, note);
    }).then(null, function () {
      if (note) {
        note.textContent = FAIL_NOTE;
      }
    });
  }

  Array.prototype.forEach.call(bars, function (bar) {
    var note = bar.querySelector('.share-bar-note');
    var url = shareUrl(bar);
    var title = shareTitle();

    bar.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('.share-btn') : null;
      if (!btn || !bar.contains(btn)) {
        return;
      }

      if (btn.getAttribute('data-share') === 'native' && typeof navigator.share === 'function') {
        navigator.share({ title: title, text: title, url: url }).then(null, function (err) {
          if (err && err.name === 'AbortError') {
            return; /* 사용자가 공유 시트를 닫은 경우 */
          }
          copyLink(btn, note, url);
        });
        return;
      }

      copyLink(btn, note, url);
    });
  });
})();
