# 그레이 콘텐츠 피드 (`/blog/feed.json`)

피클(그레이 팀장)이 글을 낼 때 함께 올리는 파일이에요. 관리자 **회원 관리 → 그레이 콘텐츠 보내기**가 이 파일을 읽어
푸시 초안·메일 초안·카카오톡 채널 문구를 한 번에 채워요. 실제 발송은 샘(운영자)이 확인하고 누릅니다(자동 발송 없음).

- 위치: `blog/feed.json` — `blog/`는 피클 담당 경로라 Claude의 사이트 반영(publish_site.sh)이 건드리지 않아요.
- 없으면 관리자는 `/blog/` 목록에서 제목·주소만 읽어요(요약·문구는 빈칸).

## 형식

```json
{
  "version": 1,
  "items": [
    {
      "id": "what-is-k-saju",
      "lang": "en",
      "audience": ["ko", "en"],
      "published": "2026-12-05",
      "title": "What is K-Saju?",
      "summary": "A 3-minute guide to Korean Four Pillars.",
      "url": "/blog/what-is-k-saju",
      "image": "/blog/img/what-is-k-saju.png",
      "test": "/?go=hangulName",
      "ko": { "title": "K-사주가 뭐야? 외국인이 반한 한국식 사주", "summary": "외국 친구들이 요즘 빠진 한국식 사주, 3분이면 이해돼요." },
      "push": { "title": "외국인이 반한 K-사주", "body": "3분이면 이해되는 한국식 사주 이야기" },
      "email": { "subject": "외국인이 반한 K-사주, 알고 있었어?", "body": "본문 몇 줄…", "button": "전체 글 읽기" },
      "kakao": "(마마미 그레이) 외국 친구들이 요즘 K-사주에 빠졌대요 🔮 3분이면 이해되는 한국식 사주 이야기!"
    }
  ]
}
```

| 칸 | 필수 | 길이·규칙 |
|---|---|---|
| id | ✓ | 글 주소 끝(슬러그)과 같게, 영문 소문자·숫자·하이픈 |
| lang | ✓ | 글 언어: ko, en, ja, zh-CN, zh-TW, th … |
| audience | | 보낼 회원 언어 목록. 없으면 lang과 같음 |
| published | ✓ | YYYY-MM-DD (한국 날짜) |
| title, summary | ✓ | 글 언어로. summary 120자 이내 |
| url | ✓ | 사이트 안 경로(/blog/…). 관리자가 utm(utm_source=kakao·push·email, utm_campaign=grey-<id>)을 붙임 |
| image | | 1200×630 PNG/JPG |
| test | | 글과 이어 줄 마마미 테스트 경로(예: /?go=palmIntro) |
| ko | | 한국어 회원에게 보낼 제목·요약(영문 글을 한국 회원에게 보낼 때) |
| push | | title 40자·body 100자 이내 |
| email | | subject 60자, body 1,000자, button 15자 이내 |
| kakao | | 300자 이내, 이모지 1~2개, 링크는 넣지 않음(관리자가 붙임) |

## 지켜 주세요

- `(광고)` 표시·수신 거부·회사 정보는 발송하는 쪽(관리자·카카오)이 붙여요. 문구에 직접 넣지 않아요.
- 개인정보(실명·연락처·이용자 결과)를 넣지 않아요. 통계는 집계값만.
- 의학·투자 단정 금지, 사주·성향은 '재미와 자기이해' 톤.
- 카카오톡 광고 메시지는 한국 시간 08:00~20:50에만 보낼 수 있어요(카카오 정책).
