# 블로그 댓글 기능 가이드 (2026-12-20)

MyMyMe Journal 글 하단에 댓글을 달 수 있는 공통 기능입니다. 글마다 따로 코드를 넣지 않고, 아래 두 줄만 추가하면 됩니다.

## 새 글 HTML에 넣을 것

1. `</article>` 바로 다음, `</main>` 바로 앞에 (본문 하단):

```html
  <div id="blog-comments"></div>
```

2. `</body>` 바로 앞에 (기존 `share.js` 가 있으면 그 다음 줄):

```html
<script src="/blog/comments.js" defer></script>
```

두 줄이 없으면 댓글 영역이 아예 나타나지 않고, 있어도 안전합니다(글 읽기에는 영향 없음).

## 언어·슬러그

- 글 URL 슬러그는 `<link rel="canonical">` 의 마지막 경로(예: `/blog/ko-saju-study-basics` → `ko-saju-study-basics`)을 씁니다. `zh-cn-*`, `zh-*`, `ko-*`, `ja-*`, `es-*`, `th-*`, `vi-*` 접두사를 지원하고 나머지는 영어로 봅니다.
- 라벨 언어는 `<html lang="...">` 을 먼저 읽고, 없거나 모르는 값이면 슬러그 접두사로 정합니다. 지원: `ko`, `en`, `ja`, `es`, `th`, `vi`, `zh-CN`, `zh-TW`.
- 새 언어를 추가하려면 `blog/comments.js` 의 `DICT` 에 같은 키로 라벨을 넣으면 됩니다.

## 동작·저장

- 공통 스크립트: `blog/comments.js` / 스타일: `blog/comments.css` (스크립트가 `<link>` 를 자동 주입. `_headers` 에서 no-cache)
- API (Cloudflare Worker `_worker/blogcomments.js` + D1 `blog_comments` 표, 첫 요청 때 자동 생성):
  - `GET  /api/blog/comments?slug=...` — 댓글 목록
  - `POST /api/blog/comments` — 댓글 등록 `{slug, author, password, content, hp}`
  - `POST /api/blog/comments/delete` (또는 `DELETE /api/blog/comments`) — 삭제 `{id, password}` 또는 관리자 `{id, key}`
- 검증: 닉네임 1~20자, 비밀번호 4~100자(삭제용, 랜덤 솔트 + SHA-256 해시로만 저장), 내용 1~1000자.
- 도배 방지: 허니팟(`hp`), 같은 IP 해시 기준 3초에 1개·1시간 15개·하루 전체 1000개.
- XSS: 화면은 사용자 글을 `textContent` 로만 그립니다(HTML로 해석하지 않음). 서버는 제어문자 제거·길이 제한만 합니다.
- 삭제는 soft delete(`is_deleted = 1`). 관리자 삭제는 기존 어드민 비밀번호(`key`)로 `isAdmin` 인증을 거칩니다.
