# 알밤보드 기술 문서

거실 갤럭시 S10에 띄워 두는 세훈이 기록 화면(1단계)의 설계와 코드 안내서다.
코드를 고치거나 2·3단계를 붙이는 사람이 처음 읽는 문서로 썼다. 처음 설치하는 방법은 [README](../README.md)에 있다.

- 기준 문서: 육아가정 대시보드 착수 문서 (2026-11-06)
- 대상 범위: 1단계 (수유·기저귀 기록, 상태 표시, 음성, 지난 기록, 오프라인, 번인 대비, 베이비타임 옮기기)
- 방향: 육아 기록에서 시작해 집안 전체를 돌보는 가정 관리 보드로 넓힌다. 그래서 이름을 '알밤케어'에서 **'알밤보드'**로 바꿨다(2026-11-10).
  주소 `/albam/`, 캐시 이름 `albam-…`, Supabase 표·함수 이름 `care_…`은 바꾸지 않는다(이미 쓰는 기기·데이터가 있어서). 이미 실행한 SQL 파일의 첫 줄 주석에는 옛 이름이 남아 있다.

## 목차

1. [설계 원칙](#1-설계-원칙)
2. [전체 구조](#2-전체-구조)
3. [폴더와 파일](#3-폴더와-파일)
4. [데이터 (Supabase)](#4-데이터-supabase)
5. [화면 코드](#5-화면-코드)
6. [주요 흐름](#6-주요-흐름)
7. [음성 규칙](#7-음성-규칙)
8. [도트 화면과 번인 대비](#8-도트-화면과-번인-대비)
9. [베이비타임 옮기기](#9-베이비타임-옮기기)
10. [시험](#10-시험)
11. [배포와 버전](#11-배포와-버전)
12. [고치고 늘리는 법](#12-고치고-늘리는-법)
13. [결정 기록](#13-결정-기록)
14. [알려진 한계](#14-알려진-한계)
15. [문제 해결](#15-문제-해결)

---

## 1. 설계 원칙

착수 문서에서 정한 것을 코드 규칙으로 옮기면 다음과 같다.

| 원칙 | 코드에서 |
| --- | --- |
| 화면은 얇게, 계산은 Supabase에 | 마지막 수유·오늘 합계·최근 양은 `care_summary()`가 계산한다. 화면이 스스로 세는 건 마지막 수유 뒤 지난 시간뿐이다 |
| 통신은 두 함수 뒤에 | 화면은 `src/api/index.js`의 `getSummary()`·`addEvent()`(+`cancelEvent()`, `updateFeedAmounts()`)만 부른다. 다른 기기로 옮길 때 이 폴더만 다시 짜면 된다 |
| 실제 시각과 입력 시각을 따로 | `occurred_at`(실제)과 `recorded_at`(입력)을 따로 둔다. 정렬과 계산은 모두 `occurred_at` 기준이다 |
| 지우지 않고 취소 표시만 | 삭제 권한이 없고, 취소는 `deleted_at`만 찍는다 |
| 요약에 항목을 더하기 쉽게 | 요약은 jsonb 하나다. 키를 하나 더해도 기존 화면은 깨지지 않는다 |
| 도트 그림은 원본 PNG로 따로 | `sprites/*.png`와 칸 위치 `sprites.json`. 웹과 ESP32가 같은 파일을 쓴다 |
| 정하지 않은 값은 설정으로 | 화면 쪽은 `config.js`, 데이터 쪽은 `care_settings` 표에 둔다 |

코드는 다음 규칙을 따른다.

- **빌드 없음, 의존성 없음.** 브라우저가 ES 모듈을 그대로 읽는다. 고친 파일을 올리면 바로 반영된다.
- **한 파일에 한 가지 일.** 파일 맨 위 주석에 그 파일이 하는 일을 적는다.
- **계산은 순수 함수로 떼어 낸다.** 시각 글자, 음성 해석, 못 보낸 기록 얹기, 캐릭터 기분 같은 계산은 DOM을 모르는 함수로 둔다. 그래서 Node로 시험할 수 있다.
- **이름은 영어, 주석과 화면 글은 한국어.**
- **숫자는 이름 붙은 상수로.** 예: `MAX_DAYS_BACK = 7`.

## 2. 전체 구조

```mermaid
flowchart LR
  subgraph S10["거실 S10 (크롬, 홈 화면 앱)"]
    UI["화면 모듈<br/>src/ui/*"] --> API["통신 창구<br/>src/api/index.js"]
    API --> Q[("못 보낸 기록<br/>IndexedDB")]
    API --> C[("마지막 요약<br/>localStorage")]
    SW["서비스 워커<br/>sw.js"] -.오프라인 캐시.-> UI
  end
  subgraph SB["Supabase (알밤위키 프로젝트)"]
    AUTH["Auth<br/>/auth/v1/token"]
    RPC["함수<br/>care_summary · care_add_event · care_cancel_event"]
    T[("care_events<br/>care_settings · care_family · care_chores")]
    RPC --> T
  end
  API -- "HTTPS (REST)" --> AUTH
  API -- "HTTPS (REST)" --> RPC
  PHONE["2단계: 개인 폰 통계"] -.같은 함수.-> RPC
  ESP["3단계: ESP32 (LVGL)"] -.같은 함수.-> RPC
  IMPORT["tools/import_babytime.py"] -- "SQL" --> T
```

- 화면은 20초마다 `care_summary()`를 다시 부른다. 다른 기기에서 넣은 기록은 이 주기로 반영된다.
- 기록은 `care_add_event()`로만 들어간다. 표에 바로 쓰는 권한은 없다.
- 연결이 끊기면 기록을 IndexedDB에 쌓아 둔다. 다시 연결되면 들어간 순서대로 보낸다.

## 3. 폴더와 파일

```
albam/
├─ index.html              화면 뼈대(마크업만)
├─ config.js               바꾸기 쉬운 설정값 (일반 <script>, 빌드 없이 고침)
├─ manifest.webmanifest    홈 화면 앱: 전체 화면, 가로
├─ sw.js                   서비스 워커: 파일 캐시
├─ styles/app.css          모든 스타일
├─ src/
│  ├─ main.js              시작점: 모듈을 만들고 잇고, 주기 작업을 건다
│  ├─ config.js            설정 읽기(기본값 + config.js + 기기에서 넣은 연결 정보)
│  ├─ domain.js            기록·요약의 모양(JSDoc 형식), 종류 상수, 화면 이름
│  ├─ time.js              시각 → 글자 (순수 함수)
│  ├─ sun.js               해 뜨고 지는 시각(밝은/어두운 화면 자동 전환)
│  ├─ formula.js           스푼 수(브레짜면 물 양) ↔ 완성량 (순수 함수)
│  ├─ vaccines.js          표준예방접종일정표: 생일로 시기를 세고 맞은 기록·예약과 맞춰 본다 (순수 함수)
│  ├─ checkups.js          영유아 건강검진 시기: 생일로 검진 기간을 세고 받은 기록·예약과 맞춰 본다 (순수 함수)
│  ├─ solid-plan.js        이유식 식단표(12/21~1/19): 날짜별 메뉴·새 재료, 큐브 만드는 날. 폰 할 일·일정 쪽 이유식 칸과 거실 대시보드 나이 줄에 띄운다 (순수 함수)
│  ├─ todos.js             할 일: 다음 날짜 nextDue()·글 repeatText()·dueText()·묶기 groupTodos()·칸 → 저장 buildTodo()(순수 함수), 받은 목록 createTodoStore()
│  ├─ stock.js             재고(기저귀·분유): 합계·며칠분·주문할 날 summarize()·글 summaryText()·칸 → 저장 buildStockItem()(순수 함수), 받은 재고 createStockStore()
│  ├─ goods.js             집안 물건 재고: 들고 남 따라가기 walkGoods()·글 goodsHint()·logLine()·칸 → 저장 buildGoods()·buildGoodsMove()(순수 함수), 받은 것 createGoodsStore()
│  ├─ growth.js            성장 백분위: 체중·키를 WHO 기준으로, 기본 나이·교정 나이 (순수 함수)
│  ├─ growth-data.js       WHO 성장 기준 0~24개월 월별 L·M·S (tools/make_growth_data.py 가 만듦)
│  ├─ voice-parse.js       음성 문장 → 기록 (순수 함수)
│  ├─ voice-wake.js        호출어 "알밤이 ○○" → 기록 종류·할 일 (순수 함수, Vosk 결과)
│  ├─ voice-model.js       호출어 모델 열기·마이크 → 인식기 (앱·시험 화면 같이 씀)
│  ├─ api/
│  │  ├─ index.js          통신 창구 createApi(): getSummary · addEvent · cancelEvent
│  │  ├─ supabase-rest.js  로그인·토큰 갱신·함수 호출(REST)
│  │  ├─ queue.js          못 보낸 기록 IndexedDB
│  │  ├─ pending.js        못 보낸 기록을 요약에 얹기, 기기 안 중복 확인 (순수 함수)
│  │  ├─ errors.js         AuthError · NetworkError
│  │  └─ demo.js           ?demo 가짜 서버 (index.js 에 끼워 실제와 같은 흐름으로)
│  └─ ui/
│     ├─ dom.js            $, $$, el() 도움 함수
│     ├─ stage.js          정수배 확대, 번인 대비 이동, 화면 켜짐 유지
│     ├─ sheets.js         덮는 창 열기·닫기
│     ├─ sound.js          효과음(WebAudio)
│     ├─ status.js         대시보드: 말풍선·표정(가장 급한 항목), 세 칸, 구석
│     ├─ night.js          밤 화면
│     ├─ recorder.js       저장 공통 흐름: 중복 확인 창, 저장 직후 취소
│     ├─ quick-record.js   [수유] [기저귀] 버튼과 창
│     ├─ amount.js         수유량 표시와 [±40 1스푼] [±10] 버튼(세 창이 같이 씀)
│     ├─ feed-amounts.js   수유량 설정(빠른 선택 세 개)
│     ├─ late-entry.js     지난 기록 넣기, 다른 종류 넣기(숫자 ±·메모), 기록 고치기
│     ├─ more.js           [+] 더보기 창: 기록 종류 표의 종류 버튼, [오늘 기록] [지난 기록 넣기]
│     ├─ wheel.js          굴리는 바퀴(날짜·시·분): 끌기·관성·위아래 누르기·가운데 누르면 직접 입력
│     ├─ voice-input.js    음성 입력(호출어 켜고 끄기·확인 화면)
│     ├─ pages.js          쪽 넘기기(시계 ← 대시보드 → 타임라인 → 통계): 옆으로 밀기, 점, 1분 뒤 돌아오기
│     ├─ clock-page.js     시계 쪽: 지금 시각, 날짜·요일 크게
│     ├─ timeline.js       타임라인 쪽: 최근 3일을 0~24시 줄로(날짜 줄을 누르면 그날 기록 목록)
│     ├─ day-list.js       그날 기록 목록: 큰 줄, 끌어서 넘김, 누르면 고치기
│     ├─ stats.js          통계 쪽: 최근 7일 날짜 카드(수유·기저귀·잠)
│     ├─ measures.js       측정 기록(체중·키): 지난번 값, 백분위 글
│     ├─ upcoming.js       다가오는 일정: 시계 쪽 맨 아랫줄에 가장 가까운 것 하나
│     └─ login.js          로그인 창
├─ m/                      개인 폰 화면(세로). 같은 src/api·순수 함수를 쓰고 화면만 따로 짰다
│  ├─ index.html           뼈대: 카드 셋, 더 넣기, 다가오는 일정, 넣기 창·확인 창·로그인 창(<dialog>)
│  ├─ app.css              위에서 아래로 흐르는 배치(좌표로 놓지 않음), 누르는 것은 44px 이상
│  ├─ main.js              시작점: 요약 받기, 저장 공통 흐름(save·finishFeed·wake), 로그인
│  ├─ home.js              카드(지난 시간·마지막 기록·바로 저장), 더 넣기 버튼, 오늘 할 일, 다가오는 일정
│  ├─ entry.js             넣기·고치기 창(종류의 모양을 따름). checkForm()·buildEvent()·buildPatch() 는 순수 함수
│  ├─ stats.js             통계 쪽: 주간 시간표, 날짜별 막대와 평균, 성장곡선. weekPattern()·summarize()·gapsByPeriod()·growthChart()·ageText() 는 순수 함수
│  ├─ plan.js              할 일·일정 쪽: 할 일(한 번짜리 + 되풀이), 가족 일정 넣기·고치기·끝냄, 아이폰 캘린더 연결. parseItems()·buildAppointment()·vaccineEvents()·todoSub()·buildCalendar()·syncedText() 는 순수 함수
│  ├─ settings.js          설정 쪽: 예방접종 일정표, 영유아 건강검진, 문구 모아 보기, 더 넣기 버튼, 로그아웃
│  ├─ records.js           기록 쪽: 날짜 넘기기, 그날 합계, 줄을 누르면 고치기. describeRow()·daySummary() 는 순수 함수
│  ├─ phrases.js           자주 쓰는 문구: 버튼 줄, 더하기·지우기 창. toggleMemo() 는 순수 함수
│  ├─ push.js              새 기록 알림 켜기·끄기(웹 푸시 구독). pushSupport()·subscriptionRow() 는 순수 함수
│  └─ notice.js            아래 알림 막대: 저장됨 + [취소 n]
├─ supabase/
│  ├─ 001_care_schema.sql   표·권한·함수 (여러 번 실행해도 안전)
│  ├─ 002_feed_amounts.sql  수유량 빠른 선택을 직접 정하기
│  ├─ 003_stats.sql         날짜별 통계 care_stats()(베이비타임 통계와 같은 날짜 규칙)
│  ├─ 004_sleep_end.sql     잠 끝 넣기 care_set_sleep_end()(잠들 때 시작, 깰 때 끝)
│  ├─ 005_timeline.sql      타임라인 care_timeline()(최근 며칠 기록, 시각 순)
│  ├─ 006_edit_and_age.sql  기록 고치기 care_update_event(), 고친 내역 표·트리거, 아기 프로필과 나이
│  ├─ 007_feed_duration.sql 수유 걸린 시간: 요약 last_feed 에 ended_at·feeding, 통계에 feed_min
│  ├─ 008_record_types.sql  기록 종류 표(목욕·체온·투약…), care_events.value_num, 요약 record_types
│  ├─ 009_last_poo.sql      요약에 last_poo(마지막 대변)
│  ├─ 010_feed_gap.sql      요약에 feed_gap(최근 14일 수유 간격 p25·p50·p75)
│  ├─ 011_feed_gaps.sql     요약에 feed_gaps(간격 하나하나 [앞 수유 시, 분]): 시간대별 배고파요 기준
│  ├─ 012_voice_log.sql     호출어 시험 기록 care_voice_log(알아들음·잘못·못 알아들음)
│  ├─ 013_walk_vaccine.sql  기록 종류에 산책(시작~끝)·예방접종(한 시각 + 백신 이름)
│  ├─ 014_measures.sql      측정 기록 모아 읽기 care_measures()(지난번 값·성장 백분위), 아기 성별
│  ├─ 015_appointments.sql  다가오는 일정 care_appointments · care_upcoming()(예방접종 예약 등)
│  ├─ 016_phrases.sql       자주 쓰는 문구 care_phrases(기록에 눌러서 붙이는 메모)
│  ├─ 017_day.sql           하루 기록 care_day(날짜)(개인 폰 화면의 기록 쪽)
│  ├─ 018_record_type_settings.sql  더 넣기 버튼 보임·순서, 일정 목록 care_appointments()(개인 폰 화면의 설정 쪽)
│  ├─ 019_vaccines.sql      맞은 예방접종 모아 읽기 care_vaccines()(예방접종 일정표)
│  ├─ 020_checkups.sql      기록 종류 영유아검진(checkup), care_vaccines() 에 받은 검진
│  ├─ 021_device_log.sql    보드(펌웨어) 상태 기록 care_device_log
│  ├─ 022_watch_sleep.sql   워치에서 잠 넣기 care_watch_sleep()(워치 열쇠, 로그인 없이). 설정은 docs/WATCH.md
│  ├─ 023_watch_record.sql  워치에서 수유·기저귀 넣기 care_watch_record()(022 의 열쇠)
│  ├─ 024_push.sql          새 기록 알림: 구독 표, care_events 트리거, care_push_*(). 설명은 docs/PUSH.md
│  ├─ 025_watch_menu.sql    워치 메뉴를 서버가 내려준다 care_watch_menu() · care_watch_do()
│  ├─ 028_todos.sql         할 일(한 번짜리 + 되풀이) care_todos · care_todo_log · care_todos() · care_set_todo() · care_done_todo() · care_cancel_todo()
│  ├─ 029_calendar.sql      아이폰 캘린더 가져오기: care_calendars · care_calendar_events, care_upcoming()·care_appointments() 에 섞기. 설정은 docs/CALENDAR.md
│  ├─ 030_calendar_merge.sql 알밤보드 일정과 캘린더 일정이 같은 날 같은 일(접종끼리·검진끼리)이면 한 줄로: care_event_topic, care_upcoming()·care_appointments() 다시 정의
│  ├─ 031_stock.sql         재고(기저귀 단계별·분유) care_stock_items · care_stock_moves · care_stock() · care_set_stock_item() · care_stock_move() · care_stock_arrive() · care_use_stock_item() · care_cancel_stock_item() · care_set_stock_days()
│  ├─ 041_goods.sql         집안 물건 재고 care_goods · care_goods_moves · care__goods() · care_goods() · care_goods_log() · care_set_goods() · care_goods_move() · care_cancel_goods_move() · care_cancel_goods()
│  ├─ 042_agent_goods.sql   Claude 커넥터로 집안 물건 care_agent_goods() · care_agent_goods_record() · care_agent_goods_undo()
│  ├─ 043_todo_chain.sql    이어지는 할 일: care_todos.after_id(앞 할 일)·ready_at(차례). 앞 할 일을 끝내면 다음 단계의 차례가 온다
│  ├─ 044_agent_goods_category.sql  Claude 커넥터로 넣을 때 분류(category → care_goods.place)도 받기
│  ├─ functions/care-push/  Edge Function: 알림 보내기(index.ts), 웹 푸시 암호화·서명(webpush.js)
│  ├─ functions/care-watch/ Edge Function: 워치 단축어 하나로 고르고 넣기(목록 → 고른 것 넣기)
│  ├─ functions/care-calendar/ Edge Function: 공개 캘린더 주소 읽어 오기(index.ts), 캘린더 파일 읽기·되풀이 펼치기(ics.js)
│  └─ queries/              SQL Editor 에서 돌려 보는 확인용 질의
├─ sprites/                도트 그림 원본 PNG + sprites.json
├─ fonts/                  프리텐다드 글꼴(한글 2,780자 판, 보통·굵게, SIL OFL 1.1)
├─ tools/
│  ├─ make_sprites.py      도트 그림 만들기
│  ├─ make_growth_data.py  WHO 성장 기준표 → src/growth-data.js
│  ├─ import_babytime.py   베이비타임 내보내기 → SQL
│  └─ check_babytime_stats.py  옮긴 기록 ↔ 베이비타임 통계 날짜별 비교
└─ tests/
   ├─ unit/                Node 시험 (순수 함수, 서비스 워커 목록)
   ├─ tools/               Python 시험 (베이비타임 가져오기)
   ├─ sql/                 임시 Postgres로 SQL 시험
   └─ e2e/                 Playwright 브라우저 시험 (S10 크기)
```

모듈은 위에서 아래로만 가져다 쓴다(`ui → api → domain/time`). `api`는 `ui`를 모른다.

## 4. 데이터 (Supabase)

### 4.1 표

모든 이름은 `care_`로 시작한다. 알밤위키의 기존 표와 겹치지 않게 하려는 것이다.

**care_events**: 기록

| 열 | 형식 | 설명 |
| --- | --- | --- |
| id | uuid | 화면이 만들어 보낸다. 다시 보내도 한 번만 들어가게 하는 열쇠 |
| kind | text | `feed`, `diaper`, `sleep`, `chore_done`. 소문자 영어와 `_`만 쓴다(검사 있음) |
| occurred_at | timestamptz | 실제 시각. 모든 정렬·계산의 기준 |
| ended_at | timestamptz, null | 수면 끝. `occurred_at`보다 앞설 수 없다 |
| recorded_at | timestamptz | 입력 시각, 기본값 `now()` |
| amount_ml | int, null | 수유량. 0~1000 |
| detail | jsonb | 종류별 세부. 기저귀는 `{"type": "pee"\|"poo"\|"both"}` |
| chore_id | uuid, null | `care_chores` 참조 (2단계) |
| source | text | `living_room_touch`, `living_room_voice`, `phone`, `import`, `watch`(022) |
| recorded_by | uuid, null | 넣은 사람(`auth.uid()`). 화면에는 띄우지 않는다 |
| voice_text | text, null | 음성 원문 |
| deleted_at | timestamptz, null | 취소 표시 |

색인은 `(kind, occurred_at desc)`와 `(occurred_at desc)` 두 개다. 둘 다 취소되지 않은 기록만 담는다.

**care_family**: 기록을 읽고 쓸 수 있는 계정. `user_id → auth.users`

**care_settings**: 설정값(key → jsonb)

| key | 기본 | 뜻 |
| --- | --- | --- |
| day_start_hour | 0 | 하루를 끊는 시각(서울). 0이면 자정 |
| dup_window_minutes | 10 | 같은 종류가 이 시간(분) 안에 있으면 확인을 묻는다 |
| feed_amounts | [200, 230, 270] | 수유량 빠른 선택(완성량 ml. 처음 값은 브레짜 때 것이고 지금은 스푼 수에 맞춰 200·240·280을 쓴다). 화면의 '수유량 설정'에서 바꾼다(002) |
| recent_limit | 8 | 요약의 최근 기록 개수 |

**care_chores**: 집안일 규칙. 표만 있고 쓰지 않는다(되풀이 할 일 `care_todos` 가 그 자리를 맡았다, 2026-12-12).

**care_todos**(028): 할 일. 기록이 아니라 앞으로 할 것이라 `care_events` 와 따로 둔다.

| 열 | 형식 | 설명 |
| --- | --- | --- |
| id | uuid | |
| title | text | 1~60자 |
| note | text, null | 메모 |
| due_date | date, null | 한 번짜리: 기한(없어도 됨). 되풀이: 다음에 할 날(꼭 있음) |
| repeat | text, null | null = 한 번짜리, `daily` 매일, `weekly` 요일, `every` 며칠마다, `monthly` 매달 |
| repeat_days | smallint[] | `weekly`: 요일(0 = 일 … 6 = 토), `monthly`: [날짜] |
| repeat_every | int, null | `every`: 2~365일 |
| done_at | timestamptz, null | 한 번짜리: 끝낸 때. 되풀이: 마지막으로 끝낸 때 |
| deleted_at | timestamptz, null | 지우기(취소 표시) |

**care_todo_log**(028): 끝낸 내역(`todo_id`, `done_at`, `done_by`). 끝내기 전의 `prev_due`·`prev_done_at` 을 같이 적어 되돌릴 수 있고, 되돌리면 `undone_at` 을 찍는다.

### 4.2 권한

```mermaid
flowchart TD
  A[요청] --> B{로그인?}
  B -- 아니오(anon) --> X[표·함수 모두 거절]
  B -- 예 --> C{care_family 에 있음?}
  C -- 아니오 --> Y["not_family (403)"]
  C -- 예 --> D[읽기: RLS 통과<br/>쓰기: 함수로만]
```

- `anon`은 표와 함수에 아무 권한이 없다.
- `authenticated`는 표를 `select`만 할 수 있다. RLS 정책이 `care_is_family()`로 가족만 통과시킨다.
- 쓰기는 `security definer` 함수 세 개로만 한다. 각 함수는 맨 처음 가족인지 확인한다. 그래서 중복 확인 같은 규칙을 우회할 수 없다.
- 함수는 모두 `set search_path = ''`로 고정했다(Supabase 권장). 그래서 안의 이름은 모두 `public.` 접두사를 붙여 적는다.

### 4.3 함수 계약

**`care_summary() → jsonb`**: 화면이 읽는 유일한 것

```json
{
  "server_time": "2026-11-06T05:00:00Z",
  "day_start": "2026-11-05T15:00:00Z",
  "last_feed":   { "id": "…", "at": "…", "ml": 160 },
  "today":       { "feed_count": 6, "feed_ml": 820 },
  "last_diaper": { "id": "…", "at": "…", "type": "poo" },
  "last_sleep":  { "id": "…", "at": "…", "ended_at": "…" },
  "feed_amounts": [200, 230, 270],
  "recent": [ { "id": "…", "kind": "feed", "at": "…", "ended_at": null, "ml": 160, "detail": {}, "source": "…" } ],
  "due_chores": [],
  "settings": { "day_start_hour": 0, "dup_window_minutes": 10 }
}
```

- `last_*`는 기록이 없으면 `null`이다.
- `today`는 `day_start`부터 24시간 안의 수유만 센다.
- `feed_amounts`는 `care_settings.feed_amounts`(작은 것부터)다.
- `recent`는 실제 시각 역순이다.
- `due_chores`는 2단계에서 채운다.

**`care_add_event(p jsonb) → jsonb`**

| 입력 키 | 필수 | 설명 |
| --- | --- | --- |
| id | | 없으면 서버가 만든다. 화면은 항상 보낸다 |
| kind | ✓ | |
| occurred_at | | 없으면 지금. 5분 넘는 미래는 거절한다 |
| ended_at, amount_ml, detail, source, voice_text, chore_id | | |
| force | | `true`면 중복 확인을 건너뛴다 |

| 결과 | 뜻 |
| --- | --- |
| `{"status":"saved","id":…}` | 저장됨 |
| `{"status":"saved","id":…,"repeat":true}` | 이미 받은 id. 다시 보낸 것이므로 성공으로 본다 |
| `{"status":"confirm","existing":{id,kind,at,ml,detail}}` | ±`dup_window_minutes` 안에 같은 종류가 있다. 저장하지 않았다 |
| 오류 `22023` | `bad_kind`, `occurred_at_in_future`, `bad_amount`, `bad_diaper_type`, `ended_before_started` |
| 오류 `42501` | `not_family` |

**`care_cancel_event(p_id uuid) → jsonb`**: `cancelled` / `already_cancelled` / `not_found`

**`care_set_feed_amounts(p_amounts int[]) → jsonb`** (002): 수유량 빠른 선택 저장. 1~6개, 각 10~500ml. 같은 양은 하나로 합치고 작은 것부터 둔다.
결과 `{"status":"saved","feed_amounts":[…]}`, 범위를 벗어나면 오류 `22023 bad_feed_amounts`.

**`care_set_sleep_end(p_id uuid, p_ended_at timestamptz) → jsonb`** (004): 자는 중인 잠(끝 없이 넣은 잠)에 끝을 넣는다. `null`이면 끝을 지워 다시 자는 중으로(깼어요를 잘못 눌렀을 때).
결과 `{"status":"saved","id":…,"ended_at":…}` / `not_found`. 끝이 시작보다 앞이거나 5분 넘는 미래면 오류 `22023`. 요약의 `last_sleep.ended_at`이 `null`이면 화면은 "자는 중"으로 그린다.

**`care_watch_sleep(p_key text, p_action text) → jsonb`** (022): 애플워치 단축어가 **로그인 없이** 부른다([WATCH.md](WATCH.md)). `p_key`는 워치 열쇠(`care_watch_keys`에 sha256만 둠, `care_watch_key_new()`로 SQL Editor에서 만듦), `p_action`은 `sleep`/`wake`/`toggle`.
결과 `{"status":"saved"|"already"|"denied","message":"잠들었어요 21:32"}`. 시각은 서버의 지금, `source = watch`. 이미 자는 중이면 또 넣지 않는다(`already`). 열쇠로는 이 함수만 된다.

**`care_watch_record(p_key text, p_kind text, p_type text, p_ml int) → jsonb`** (023): 같은 워치 열쇠로 수유(`feed`, `p_ml` 10~500, 비우면 지난번 양)·기저귀(`diaper`, `p_type` = `pee`/`poo`/`both`)를 지금 시각으로 넣는다.
결과는 022 와 같은 꼴. 2분 안에 같은 종류가 있으면 넣지 않는다(`already`, "방금 넣었어요").

**`care_watch_menu(p_key) → jsonb`**, **`care_watch_do(p_key, p_do) → jsonb`** (025): 워치 단축어 하나가 쓰는 목록(`{"items":[{label, code}]}`)과 고른 것 넣기(`p_do` 는 code 나 label). Edge Function `care-watch` 가 감싸서 목록은 글자 배열로, 결과는 글자 그대로 돌려준다.

**새 기록 알림** (024, [PUSH.md](PUSH.md)): 화면은 `care_push_public_key()`(서버 공개 열쇠), `care_push_subscribe(p)`(`{endpoint, p256dh, auth, label}`, 같은 주소면 고침), `care_push_unsubscribe(p_endpoint)`, `care_push_test(p_endpoint)`(이 기기로 시험 알림)를 부른다. 가족만.
Edge Function 은 `care_push_job(p_secret, p_id, p_op, p_skip_session)`(문구·구독·열쇠), `care_push_set_keys()`, `care_push_done()`을 부른다. 로그인 없이 부르고 `p_secret` 이 맞아야 한다.

**`care_update_event(p jsonb) → jsonb`** (006): 기록 고치기.

| 입력 키 | 설명 |
| --- | --- |
| id | 필수 |
| occurred_at | 바꿀 시각 |
| ended_at | 잠 끝. 키가 있고 `null`이면 다시 자는 중 |
| amount_ml | 수유량 |
| detail | 있는 세부값에 합친다(메모·낮잠/밤잠은 그대로) |

결과 `saved` / `not_found`(없거나 취소된 기록). 미래, 끝이 시작보다 앞, 양·기저귀 종류가 틀리면 오류 `22023`.

**고친 내역** `care_event_history`(006): `care_events`를 고치거나 취소할 때마다 트리거가 이전 줄 전체(`before`)와 `action`(update·cancel), 고친 사람·때를 남긴다. 바뀐 게 없으면 남기지 않는다. 가족만 읽고, 쓰기는 트리거로만 한다. `care_events.updated_at/updated_by`도 채운다.
되돌리고 싶으면 SQL Editor에서 `select * from care_event_history where event_id = '…' order by changed_at desc`로 이전 값을 본다.

**나이** `care_age(날짜)`(006): `care_baby_profile`(한 줄: 세훈, 2026-06-18생, 예정일 2026-07-10)으로 센다. 베이비타임처럼 태어난 날이 D+1이다.
- 개월 = 생일에서 몇 달을 더해도 그날을 넘지 않는 가장 큰 수. 일 = 그날 - (생일 + 개월) + 1
- 교정 나이는 예정일로 같은 방식. 예정일 전에는 `null`이다.
- 2026-11-07은 D+143 · 4개월 21일 · 교정 D+121 · 3개월 29일이다(시험으로 고정).
- Postgres `age()`의 일 수는 달 길이를 다르게 빌려 와 하루 어긋날 수 있어서 쓰지 않는다.
- 요약에 `baby`와 `age`로 들어간다. 생일·예정일을 고칠 때는 SQL Editor에서 `update care_baby_profile …`.

**수유 걸린 시간**(007): `care_summary()`의 `last_feed`에 `ended_at`(다 먹은 시각, 모르면 null)과 `feeding`(먹이는 중: 끝이 없고 `detail.feeding = true`)을 더했다. `care_stats()`의 하루에 `feed_min`(끝이 있는 수유의 평균 걸린 분, 없으면 null)을 더했다. 다 먹음·되돌리기는 새 함수 없이 `care_update_event`로 한다.

**기록 종류 표**(008): `care_record_types(key, label, shape, unit, step, min_value, max_value, default_value, icon, voice_aliases, show_in_more, sort, active)`. `shape`은 `instant`(한 시각) / `range`(시작~끝) / `number`(한 시각 + 숫자) / `text`(한 시각 + 글).
- 들어 있는 종류: 수유·기저귀·잠(큰 버튼, 더보기에는 없음), 목욕(range), 체온(number °C, 0.1, 34~42, 처음 36.8), 투약, 체중(kg, 0.01, 1~30), 키(cm, 0.1, 30~120), 메모(text), 터미타임·놀이·기타(range), 병원. 038에서 게움(instant, `spitup`)을 더했다. 013에서 산책(range, 더보기 맨 앞)과 예방접종(instant, 백신 이름은 `detail.memo`)을 더했다: 세거나 나중에 찾아볼 것은 메모가 아니라 종류로 둔다(2026-11-10).
- 숫자는 `care_events.value_num`. `care_add_event`·`care_update_event`가 `value_num`을 받고, number 종류는 값이 없거나 범위 밖이면 `22023`(`bad_value`)로 거절한다.
- 글은 `detail.memo`(투약은 약 이름, 병원은 병원·이유 등 베이비타임에서 온 항목도 `detail`에 있다: `medicine`, `what`, `hospital`, `reason`, `visit_type`, `doctor`).
- `care_summary()`에 `record_types`(정렬된 목록, `in_more`), `recent`에 `value`. `care_timeline()`에 `value`, `memo`, `feeding`, `detail`.
- 화면은 이 표를 그대로 따른다(`domain.js`의 `setRecordTypes`). 표에 한 줄 더하고 `show_in_more = true`면 [+] 창에 버튼이 생긴다. 연결 전·미리 보기에서는 `DEFAULT_RECORD_TYPES`를 쓴다.

**`care_measures() → jsonb`** (014): 측정 기록(체중·키·머리둘레) 전체를 시각 순으로, 그리고 아기 생일·예정일·성별. `{"baby": {"birth_date", "due_date", "sex"}, "measures": [{id, kind, at, value}]}`.
- 측정 창은 **지난번 값에서 시작**한다(`ui/measures.js`의 `last()`, 없으면 종류 표의 처음 값). 방금 넣은 값은 기기에 바로 얹는다(`note()`).
- **성장 백분위**(`src/growth.js`): WHO 성장 기준(2006) 0~24개월의 월별 L·M·S로 z 점수와 백분위를 센다. 한국 2017 소아청소년 성장도표도 만 3세 미만은 이 기준이다. **기본 나이**(생일부터)와 **교정 나이**(예정일부터) 둘 다 센다. 달 사이는 곧게 잇는다. 체중·키 넣기 창 제목에 "체중 넣기 · 백분위 48 · 교정 66"으로 보인다.
- 성별은 `care_baby_profile.sex`(`boy`/`girl`). 비어 있으면 백분위를 보이지 않는다. SQL Editor에서 한 번 넣는다: `update public.care_baby_profile set sex = 'boy';`
- 표를 다시 만들 때: `pip download pygrowup --no-deps --no-binary :all:`로 받은 꾸러미의 `pygrowup/tables`를 `tools/make_growth_data.py`에 넘긴다.

**다가오는 일정**(015): `care_events`는 이미 일어난 일만 받아서(5분 넘는 미래는 거절), 예약은 `care_appointments(on_date, at_time, kind, title, place, items[], note)`에 따로 둔다. 시각·장소는 모르면 비운다.
- `care_upcoming(p_limit default 5)`: 오늘(서울)부터의 일정을 가까운 순으로, `days_left`(오늘 0)와 함께. `care_set_appointment(p)`는 넣기·고치기(같은 id면 고치기), `care_cancel_appointment(id)`는 취소 표시.
- 화면: 미리부터 띄우지 않고 **이틀 전부터**(`config.js upcomingNoticeDays`) 보인다. 시계 쪽 나이 아랫줄에 "12월 22일 화 예방접종 D-2 · 헥사심 3차 외 3", 대시보드는 나이 줄 자리에 "예방접종 D-2 · 헥사심 3차 외 3"(`ui/upcoming.js`). 그날이면 "오늘", 하루 전 "내일". 지나면 나이 줄로 돌아온다. 넣는 화면은 아직 없어 SQL Editor 에서 넣는다:
  `select public.care_set_appointment('{"on_date":"2026-12-22","title":"예방접종","items":["헥사심 3차","독감 1차"]}');`(로그인한 가족으로) 또는 표에 바로 `insert`.
- 예방접종은 교정 나이가 아니라 태어난 날 기준으로 맞는다. 맞은 접종은 `care_events`의 `vaccine` 기록(백신 하나에 한 줄, `detail.vaccine`·`dose`·`hospital`).

**재고**(031): 기저귀(단계·상품마다 한 줄)와 분유를 `care_stock_items`(`kind` = `diaper` | `formula`)에 두고, 들고 남(`care_stock_moves`: `count` 세어 넣기 / `in` 들어옴 / `order` 주문함·오는 중)을 적는다. 기저귀는 매, 분유는 통(소수도 됨)으로 센다.
- 남은 수 = 마지막으로 센 수 + 그 뒤 들어온 수 − 그 뒤 쓴 수. **종류마다 쓰는 중(`state = using`)인 품목 하나만** 줄어들고, 쓰기 시작한 때(`used_from`) 뒤의 기록만 센다. 기록 없이 쓴 만큼 벌어지므로 다시 세어 넣으면 그때부터 새로 센다.
  - 기저귀: 기저귀 기록 한 건에 1매.
  - 분유: 수유량(ml) ÷ 한 스푼의 완성량(`scoop_ml`, 넣을 때 `config.js` 의 `formula.mlPerScoop`) × 한 스푼(`scoop_g`) ÷ 한 통(`pack_g`). 모유·유축 수유(`detail.method`)는 빼고 센다.
- `care_stock() → {"today", "lead_days", "spare_days", "rates": {"diaper": 7.9, "formula": 905}, "items": [{id, kind, name, size, state, qty, coming, counted_qty, counted_at, used, per, pack_g, scoop_g, orders}]}`. `rates` 는 어제까지 7일의 하루 평균(기저귀 기록 수, 분유 수유량 ml), `per` 는 분유 한 통으로 타는 완성량(ml). 합계·며칠분·주문할 날은 화면이 센다(`src/stock.js summarize`): 주문할 날 = (지금 있는 것 + 오는 중)을 다 쓰는 날 − (배송 `stock_lead_days` + 여유 `stock_spare_days`, `care_settings`).
- `care_use_stock_item(id)`: 같은 종류의 다른 품목으로 바꿔 쓰기. 쓰던 것은 그때 남은 수로 세어 넣어 굳힌다. `care_stock_arrive(id, arrived)`: 오는 중 → 들어옴(false 는 되돌리기).
- 폰 화면은 할 일·일정 쪽 맨 위(`m/stock.js`). 품목을 넣은 종류만 보인다. "주문할 날에 오늘 할 일로 띄우기"는 아직 없다. 종류를 늘릴 때는 `care_stock_items.kind` 의 check, `care_stock_qty()` 의 소모 계산, `src/stock.js` 의 `KINDS`·`UNIT` 에 더한다.

**집안 물건 재고**(041): 화장지·세제·쌀처럼 기록으로는 줄지 않는 것. 기저귀·분유(031)와 셈이 달라 표를 따로 둔다(`care_goods`, `care_goods_moves`).

- 들고 남은 세 가지: `buy` 샀어요(값 `price`·산 곳 `store`를 같이) / `use` 썼어요 / `count` 다시 세기. 날짜(`on_date`)는 지난 날로도 넣는다.
- 남은 수는 날짜 순으로 따라가며 센다(`care_goods_walk`, 0 아래로는 안 내려간다). 센 날에는 센 수로 맞추고, 셈보다 적으면 그만큼 쓴 것으로 친다.
- 하루에 쓰는 수(`per_day`): 물건에 `use_per_day`를 적어 두면 그 수이고 날마다 저절로 줄어든다(`rate_from` = `set`). 없으면 쓴 수 ÷ (처음 적은 날 ~ 마지막으로 쓴 것이 드러난 날)(`seen`). 쓴 것이 드러난 적이 없으면 null.
- `care_goods() → {"today", "items": [{id, name, unit, place, low_at, url, use_per_day, qty, low, per_day, rate_from, days_left, run_out, last_buy}]}`. `low` 는 남은 수가 `low_at` 이하(살 때).
- `care_goods_log(id)` 는 최근 것부터 60건, 줄마다 그 뒤 남은 수(`left`). 잘못 넣은 줄은 `care_cancel_goods_move(id)`(취소 표시), `false` 로 되살린다.
- 폰 화면은 할 일·일정 쪽의 재고 아래(`m/goods.js`). 줄의 [−1] 은 오늘 하나 썼어요. 미리 보기는 `src/goods.js` 의 `walkGoods` 로 같은 셈을 한다. "살 것" 모아 보기는 아직 없다.
- Claude 커넥터(042, `albam-mcp` 의 `albam_goods` · `albam_goods_record` · `albam_goods_undo`): "오늘 화장지 30롤을 코스트코에서 샀어"를 말로 넣는다. `care_agent_goods_record(p)` 가 이름으로 물건을 찾고(띄어쓰기 무시, 일부만 말해도 됨) 없으면 산 것·센 것일 때 새로 만든다. 여럿이 걸리면 `ambiguous` 로 후보를 돌려준다.
- 분류: `care_goods.place` 칸에 둔다(아기용 · 식재료 · 생필품 · 세탁·청소 가운데 고르거나 직접 쓴다, `src/goods.js` 의 `PLACES`). 화면은 이 순서로 묶어 보여 주고, 직접 쓴 분류와 분류 없는 것이 뒤에 온다. Claude 커넥터는 `category` 로 받는다(044).

**할 일**(028): 쓰기는 다른 표처럼 함수로만 한다.
- `care_todos() → {"today": "2026-12-12", "todos": [{id, title, note, due_date, repeat, repeat_days, repeat_every, done_at, done_today, days_left}]}`. 끝낸 한 번짜리는 7일 동안만 따라온다. 묶고 줄 세우는 건 화면이 한다(`src/todos.js groupTodos`).
- 메모(`note`)에 넣은 주소는 화면에 글로 보이지 않고 줄 오른쪽의 버튼([네이버]·[쿠팡]…, 새 창)이 된다(`src/todos.js splitNote`). 표에는 메모 그대로 둔다.
- `care_set_todo(p jsonb)`: 넣기·고치기(같은 id 면 고치기). 되풀이인데 `due_date` 가 없으면 오늘부터 처음 돌아오는 날(매일·며칠마다는 오늘). 매달은 `repeat_days` 가 없으면 날짜의 일. 형식이 틀리면 `bad_todo`(22023).
- `care_done_todo(p_id, p_done default true)`: 끝냄 → `{"status": "done", "due_date": 다음 날짜}`. 한 번짜리를 또 끝내거나 되풀이를 같은 날 또 끝내면 `already`(두 기기에서 같이 눌러도 두 번 넘어가지 않는다). `p_done = false` 는 마지막으로 끝낸 것 하나를 되돌린다(`undone` / `not_done`).
- `care_cancel_todo(p_id)`: 지우기(취소 표시만).
- 다음 날짜(`care_todo_next`, 화면의 `nextDue` 와 같은 규칙): 매일은 이번 차례(밀렸으면 오늘) 다음 날, 요일은 다음으로 오는 그 요일, 매달은 다음으로 오는 그 날짜(31일이 없는 달은 말일), **며칠마다는 끝낸 날부터** 센다. 밀린 되풀이를 끝내도 밀린 횟수만큼 쌓이지 않고 한 번에 다음 차례로 간다.

**아이폰 캘린더 가져오기**(029, [CALENDAR.md](CALENDAR.md)): 일정은 아이폰 캘린더에 넣고 알밤보드는 보기만 한다.
- `care_calendars(name, url, synced_at, error)`: 연결한 공개 캘린더 주소. 주소를 아는 사람은 그 캘린더를 볼 수 있어서 **표를 직접 읽지 못하고** 함수로만 다룬다. `care_calendar_events(calendar_id, uid, on_date, end_date, at_time, title, place, note)`: 가져온 사본(가져올 때마다 통째로 바꾼다).
- `care_calendars() → [{id, name, host, synced_at, error, count}]`(주소는 주지 않는다), `care_set_calendar({id?, name, url?})`(`webcal://` 은 `https://` 로, 고칠 때 url 을 비우면 그대로), `care_remove_calendar(id)`.
- Edge Function `care-calendar`: 폰 화면이 로그인 토큰으로 부르면 `care_calendar_sources(force)`(가져온 지 15분 지난 것)의 주소를 읽어 `ics.js`로 오늘부터 180일 치를 펼치고 `care_calendar_store(id, events, error)`로 넣는다. DB 함수는 받은 토큰 그대로 부르므로 함수가 따로 열쇠를 갖지 않는다.
- `care_upcoming()`·`care_appointments()`가 알밤보드 일정과 섞어 준다. 줄마다 `source`(`board`/`calendar`), `calendar`(캘린더 이름), `end_date`(여러 날)가 붙고, 가져온 것의 `id`는 `cal:…` 글자다(그래서 `id`는 uuid 가 아니라 글자로 다룬다). 진행 중인 여러 날 일정은 끝나는 날까지 따라온다(`days_left` 음수, 화면은 '오늘'로).

**`care_timeline(p_days int default 3) → jsonb`** (005): 오늘 포함 최근 n일(1~7) 기록을 실제 시각 순으로. `[{id, kind, at, ended_at, ml, type}]`(type은 기저귀 종류). 그날 시작 전에 잠들어 그날 깬 잠도 들어간다.

**`care_stats(p_days int default 7) → jsonb`** (003): 오늘을 포함한 최근 n일(1~92) 날짜별 합계, 날짜 오름차순. 기록이 없는 날도 0으로 들어간다.

```json
[{ "day": "2026-11-06", "feed_count": 4, "feed_ml": 800,
   "diaper_total": 7, "diaper_pee": 4, "diaper_poo": 1, "diaper_both": 2,
   "nap_min": 89, "night_min": 595, "sleep_min": 684 }]
```

- 날짜는 베이비타임 통계와 같게 센다: 수유·기저귀·낮잠은 일어난(시작한) 날, 밤잠은 깨는 아침의 날(시작 + 12시간의 날짜).
- 낮잠/밤잠은 `detail.when`(`day`/`night`). 없으면 18시~6시에 시작한 잠을 밤잠으로 본다(`care_sleep_day()`).
- 끝 시각이 없는 잠은 세지 않는다. 취소한 기록도 빼고 센다.

### 4.4 시간대

계산은 모두 `Asia/Seoul` 기준이다. 저장은 `timestamptz`(UTC)로 한다. 하루의 시작은 다음 식으로 구한다.

```
(서울 지금 − day_start_hour 시간)의 날짜 + day_start_hour 시간
```

## 5. 화면 코드

### 5.1 모듈 관계

```mermaid
flowchart TD
  main["main.js<br/>AppContext 만들기"] --> status["status.js"]
  main --> night["night.js"]
  main --> recorder["recorder.js<br/>save()"]
  main --> quick["quick-record.js"]
  main --> late["late-entry.js"]
  main --> voice["voice-input.js"]
  main --> login["login.js"]
  quick -->|ctx.save| recorder
  late -->|ctx.save| recorder
  voice -->|ctx.save| recorder
  recorder -->|ctx.api.addEvent| api["api/index.js"]
  main -->|ctx.api.getSummary| api
```

화면 모듈은 서로를 직접 가져다 쓰지 않는다. 대신 `main.js`가 만든 **AppContext(`ctx`)**를 받아, 그것을 통해서만 서로를 부른다.

| ctx 항목 | 하는 일 |
| --- | --- |
| `cfg` | 설정값 |
| `api` | 통신 창구. 로그인 창에서 Supabase 주소를 바꾸면 새것으로 갈린다. 그래서 늘 `ctx.api`로 부른다 |
| `state` | 화면 상태 (아래 표) |
| `sfx` | 효과음 `save/cancel/error/listen/tap` |
| `now()` | 서버 시각에 맞춘 지금 |
| `isNightTime()`, `isNightAwake()`, `isBusy()` | 밤 시간대인지, 밤에 터치해서 밝혀 둔 동안인지, 창·음성·취소 버튼이 떠 있는지 |
| `render()`, `tick()` | 상태 칸 전체를 다시 그림 / 시계·캐릭터·밤 화면만 다시 그림 |
| `refresh()` | 요약 다시 받기 |
| `notify(text, tone)` | 아래 알림 막대에 저장·취소 결과를 3초 띄우기("취소했어요", "안 넣었어요", "저장 못 했어요", "취소 못 했어요"). 말풍선은 쓰지 않는다 |
| `save(ev, {force})` | 기록 저장(공통 흐름) |
| `showLogin(msg)`, `reconnect()` | 로그인 창 열기 / 통신 새로 만들기 |

**state**

| 항목 | 설명 |
| --- | --- |
| summary | 화면에 보이는 요약(못 보낸 기록까지 얹은 것) |
| stale | 서버에서 못 받고 마지막 요약을 보여 주는 중 |
| pending | 못 보낸 기록 수 → "대기 n건" |
| clockSkewMs | 서버 시각 − 기기 시각. 5초 안쪽이면 0 |
| happyUntil | 저장 직후 캐릭터 기쁨이 끝나는 시각 |
| nightWakeUntil | 밤에 터치해서 밝혀 둔 끝 시각 |
| lastTouchAt, startedAt | 하루 한 번 새로 고칠지 정할 때 쓴다 |

### 5.2 주기 작업 (`main.js`)

| 주기 | 일 |
| --- | --- |
| 0.6초 | 캐릭터 프레임 바꾸기, 지금 시각·지난 시간, 밤 화면 |
| 20초 (`pollSeconds`) | 요약 다시 받기(화면이 보일 때만) |
| 3분 (`shiftMinutes`) | 화면 전체를 1~2 논리 픽셀 옮기기 |
| 1분 | 화면 켜짐 다시 잡기, 하루 한 번 새로 고칠지 보기 |
| `online` 이벤트 | 못 보낸 기록 보내기 → 요약 |
| 화면이 다시 보일 때 | 요약 받기, 화면 켜짐 다시 잡기 |

### 5.3 말풍선과 표정: 가장 급한 항목 하나 (`status.js` `chooseFocus`)

말풍선 내용과 알밤 표정은 **항목 하나**를 따른다. 급한 항목은 `지난 시간 ÷ 기준 시간`이 가장 크고 1 이상인 것이다. 기준 시간은 `config.js`에서 바꾼다.

| 항목 | 기준(설정) | 지난 시간 | 문구 |
| --- | --- | --- | --- |
| 수유 | `hungryMinutes` 'auto': 최근 14일 수유 간격 중 **마지막 수유와 같은 시간대**(`feedPeriods` 낮 6~18 · 저녁 18~24 · 새벽 0~6)에서 시작한 간격의 25% 값, 10분 단위(`hungryLimit`). 그 시간대 6개 미만이면 전체, 전체 10개 미만이면 180. 숫자로 적으면 그 값 | 마지막 수유 시작부터 | 배고파요… |
| 기저귀 | `diaperMinutes` 180 | 마지막 기저귀부터 | 기저귀 봐 주세요… |
| 잠 | `awakeMinutes` 120 | 깬 시각부터(자는 중이면 셈하지 않음) | 졸려요… |

| 우선 | 표정 · 문구 | 말풍선의 지난 시간 / 이름표 |
| --- | --- | --- |
| 1 | 기쁨 · 고마워요!(저장하고 3초 안) | 수유 |
| 2 | 평소 · 냠냠(먹이는 중) | 12분째 / 먹이기 시작 13:48 |
| 3 | 잠 · 쿨쿨(자는 중) | 1시간 20분째 / 잠든 시각 12:40 |
| 4 | 잠 · 쿨쿨(밤, 화면이 어두운 상태) | 수유 |
| 5 | 배고픔(찡그림) · 급한 항목의 문구, **빨강** | 그 항목 / 마지막 수유·마지막 기저귀·깬 시각 |
| 6 | 잠 · 쉿, 밤이에요(밤, 터치해서 밝힌 동안) | 수유 |
| 7 | 평소 · 기분 좋아요 | 2시간 35분 / 마지막 수유 11:25 |

- 말풍선의 큰 숫자 앞에는 무엇의 시간인지 앞말을 작게 붙인다: 먹은 지 / 먹는 중 / 기저귀 간 지 / 깬 지 / 잠든 지("방금"에는 안 붙임). 좁은 화면(P4)에서는 "기저귀 간 지 12시간 35분"도 들어가게 숫자를 24로 줄인다.
- 2026-11-08 실제 기록으로는 낮 3시간 40분(간격 중앙값 4시간 14분), 새벽 4시간 20분(4시간 24분), 저녁 6시간(8시간 9분). 저녁 수유 뒤에는 길게 자서 간격이 훨씬 길다. 요약의 `feed_gaps`(011)로 계산한다.
- 빨강은 말풍선(문구·지난 시간)과 그 항목 버튼(지난 시간·테두리, 어두운 버튼 위라 밝은 빨강 `--btn-warn`)에만 쓴다.
- 기저귀·졸림 전용 표정은 아직 없어 찡그린 얼굴(배고픔 줄)을 같이 쓴다. 그림을 더하면 `MOOD_ROW`에 줄을 더하고 `chooseFocus`의 `mood`만 바꾸면 된다.
- 스프라이트 줄 순서는 `sprites.json`과 `status.js`의 `MOOD_ROW`가 같아야 한다.

### 5.4 말풍선과 알림

| 어디 | 무엇 |
| --- | --- |
| 알밤 옆 말풍선 | **알밤이 하는 말만**(5.3). 저장·취소 결과는 여기 띄우지 않는다 |
| 아래 알림 막대(`#notice`) | 저장·취소 결과(자는 중인 잠을 못 찾았어요 포함): 취소했어요, 안 넣었어요, 저장 못 했어요, 취소 못 했어요(빨강). 3초 뒤 사라지고 누르면 바로 닫힘 |
| 로그인 창 | 가족 명단에 없는 계정, 로그인이 풀림 |
| 따로 알리지 않음 | 수유량 설정 저장(돌아간 수유 창에 새 양이 보임, 못 보냈으면 "대기 n건") |

### 5.5 잠: 잠들 때 시작, 깰 때 끝 (`quick-record.js`, `recorder.js`)

언제 깰지 모르니 잠은 끝 없이 먼저 넣는다. 아래 줄의 **[잠](달)** 버튼 하나로 한다.

| 상태 | 버튼 | 누르면 |
| --- | --- | --- |
| 안 자는 중 | 달 아이콘 | 잠 시작(지금)을 끝 없이 저장 → [취소] |
| 자는 중(`last_sleep.ended_at` 없음) | 주황 테두리 + "깼어요" | 끝(지금)을 `endSleep()`으로 저장 → "잠 1시간 20분 저장됨" + [취소](끝을 지워 다시 자는 중) |

- 자는 동안 알밤이는 자는 얼굴이고 말풍선에 "쿨쿨 1시간 20분", 밤 화면에는 "자는 중 2시간 10분"을 띄운다.
- 잠든 시각을 늦게 넣을 때: 지난 기록 넣기 → [잠] → [아직 자는 중]을 켜면 끝 없이 넣는다. 이미 자는 중인 잠이 있으면 켤 수 없다.
- 연결이 끊겨 있으면 `sleep_end`로 기기 안에 쌓았다가 순서대로 보낸다(잠 시작이 먼저 가고 끝이 뒤에).
- 통계는 끝이 있는 잠만 센다.

### 5.5a 수유 걸린 시간: 먹이기 시작 → 다 먹음 (`quick-record.js`, `recorder.js`)

수유도 잠처럼 시작과 끝을 둔다(`occurred_at` = 먹이기 시작, `ended_at` = 다 먹은 시각). 베이비타임에서 쓰던 방식(먹일 때 누르고, 다 먹이면 끝 시각)과 같다.

| 상태 | [수유] 버튼 | 누르면 |
| --- | --- | --- |
| 평소 | 젖병 + "수유" | 양 고르는 창: [닫기] [지금 저장] [먹이기 시작] |
| 먹이는 중(`last_feed.feeding`) | "다 먹음"(밝은 주황, 아이콘 없음) | 끝(지금)을 `updateEvent({ended_at, detail: {feeding: false}})`로 → "수유 200ml · 12분 저장됨" + [취소](다시 먹이는 중) |

- [지금 저장]은 걸린 시간 없이(끝 없이, `feeding` 없음) 넣는다. 끝이 없는 수유가 모두 "먹이는 중"은 아니어서 `detail.feeding`으로 구분한다.
- 먹이는 동안 말풍선 "냠냠 8분", 밤 화면은 "🍼 8분째 먹는 중".
- 고치기 창(수유)에는 [끝 시각] 켜기/끄기가 있다. 켜면 시작·끝 바퀴, 끄면 끝 없이. 처음 켤 때 끝은 시작 + 10분(최근 중간값).
- 기록 목록 "06:03~06:15 · 수유 200ml · 12분", 타임라인 수유 표시는 걸린 시간만큼 넓게, 통계(수유) 아래에 "한 번 11분"(아는 날만 평균).
- 베이비타임에서 옮긴 수유 700건 중 '소요시간'이 있던 463건은 끝을 채웠다(2026-11-08, 고친 내역에 남음). 가져오기 도구도 이제 끝을 넣고, id는 끝 칸을 비운 줄로 세어 예전 id와 같다(`id_line`).

### 5.5b 쪽 넘기기: 시계 ← 대시보드 → 타임라인 → 통계 (`pages.js`)

처음 쪽은 대시보드다. 대시보드를 **오른쪽으로 밀면 시계**, **왼쪽으로 밀면 타임라인**, 한 번 더 밀면 **통계**다. 아래 가운데 점 네 개(쪽 하나에 점 하나)를 눌러도 간다.
- 아래 큰 버튼 줄은 모든 쪽에 있고, 누르면 대시보드로 돌아와 창을 연다.
- 타임라인·통계에서 `statsIdleSeconds`(60초) 동안 안 만지면 대시보드로 돌아온다. 시계 쪽은 탁상시계처럼 두라고 그대로 둔다.
- 창이 열려 있거나 밤 화면이면 밀어도 넘기지 않는다. 저장 직후 [취소]가 떠 있을 때는 넘길 수 있다(방금 넣은 걸 타임라인에서 보려고).
- 밀고 손을 뗀 곳의 클릭은 0.4초 동안 버린다. 버튼 위에서 밀기 시작해도 버튼이 눌리지 않는다.

**시계 쪽**(`clock-page.js`): 시각은 60px(글꼴 5배), 날짜·요일은 24px(요일은 주황), 그 아래 나이(대시보드와 같은 줄), 맨 아래 가장 가까운 일정 한 줄(015).

**타임라인 쪽**(`timeline.js`): 오늘·어제·그저께를 한 줄씩, 0~24시를 300px에 그린다.

| 표시 | 뜻 |
| --- | --- |
| 주황 세로줄 + 숫자 | 수유와 양. 양 글자끼리 18px보다 가까우면 뒤의 것은 줄만 |
| 파란 막대 | 잠. 자정을 넘으면 두 줄로 나눈다. 자는 중이면 지금까지, 오른쪽 끝이 주황 |
| 줄 아래 작은 모양 | 기저귀: 노란 물방울은 소변, 갈색 똥 모양은 대변 있음(대변·둘 다) |
| 세로 선 / 오른쪽 빈칸 | 지금 / 아직 안 온 시간 |

- 쪽을 열 때, 그리고 보이는 동안 요약을 다시 받을 때마다(20초, 저장 직후) `getTimeline(3)`으로 새로 받는다. 못 보낸 기록은 요약의 `recent`에서 얹는다(`mergePending`).
- **날짜 줄 전체가 버튼**이다. 누르면 그날 기록 목록이 뜬다(표시가 작아서 하나하나 누르게 하지 않았다).

**[+] 더보기**(`more.js`): 아래 줄 맨 오른쪽 [+]. 기록 종류 표에서 `in_more`인 종류가 5칸씩 버튼으로 뜨고, 아래에 [오늘 기록] [지난 기록 넣기].
- 종류를 누르면 지난 기록 넣기 창이 그 종류로 열린다(`openNew`). 시각은 지금, 시작~끝 종류(목욕·터미타임·놀이·기타)는 10분 전~지금이고 [끝 시각]을 끄면 한 시각만 넣는다.
- 숫자 종류(체온·체중·키)는 아랫줄이 [-1.0] [-0.1] 37.9°C [+0.1] [+1.0](한 칸 = step, 큰 칸 = step×10, 범위 안으로). 나머지는 글 칸(메모, 약 이름 등 → `detail.memo`). 메모 종류는 글이 비면 저장이 꺼진다.
- 기록 목록·알림 막대·말풍선 글은 `describeOther`: "체온 37.9°C", "목욕 · 10분 · 보습로션", "투약 · 해열제".

**기록 고치기**(`day-list.js` → `late-entry.js`의 `openEdit`)
1. 타임라인 날짜 줄, 또는 지난 기록 넣기의 [오늘 기록]을 누르면 **그날 기록 목록**이 뜬다. 글이 많아 이 창만 **프리텐다드**(14px)를 쓴다. 줄 높이 24, 시각 순, 위아래로 끌어 넘긴다(마우스 휠도). [◀ 전날] [다음날 ▶]로 최근 3일을 오간다. 오늘은 가장 최근 것이 보이게 아래 끝에서 연다.
2. 줄을 누르면 **기록 고치기** 창이 뜬다. 지난 기록 넣기와 같은 창이다(시각 바퀴, 수유량, 기저귀 종류, 잠 시작·끝·아직 자는 중). 종류는 못 바꾼다.
3. [저장]은 `updateEvent()`, [지우기]는 두 번 눌러야 `cancelEvent()`(취소 표시만). 결과는 아래 알림 막대에 "고쳤어요 · 수유 230ml" / "지웠어요 · …".
4. 연결이 끊겨 있으면 `update`로 쌓았다가 보내고, 그동안 요약의 최근 기록·마지막 ○○·오늘 합계(양 차이)에 얹어 보여 준다.

**통계 쪽**(`stats.js`): 날짜 카드 일곱 장. 왼쪽 위에 카드 읽는 법을 쓴다.

| 탭 | 큰 숫자 | 주황 칸 | 아래 막대 |
| --- | --- | --- | --- |
| 수유 | 횟수 | 🍼 하루 양(ml) | 7일 중 가장 많은 날 대비 |
| 기저귀 | 전체 횟수 | 💩 대변 있는 횟수(대변 + 둘 다) | 전체 중 대변 있는 몫 |
| 잠 | 전체 시간(소수는 작게) | 낮 = 낮잠 시간 | 전체 중 낮잠 몫 |

- 오늘 카드는 주황 테두리이고, 아래 평균에서는 뺀다. 오늘 잠에는 어젯밤 밤잠이 들어간다(깨는 아침의 날).
- 쪽을 열 때마다 `getStats()`로 새로 받고 `localStorage`에 둔다. 연결이 안 되면 마지막 것을 보여 주고 "연결 안 됨 · 지난번 통계"라고 쓴다.

### 5.5c 밝은 화면 / 어두운 화면 (`sun.js`, `main.js`)

`config.js`의 `theme`이 `'auto'`면 해 뜬 동안 밝은 화면(`body.light`), 해 지면 어두운 화면이다. 해 뜨고 지는 시각은 `location`(서울)으로 계산한다(근사식, 몇 분 차이). 1분마다 확인한다.
- 밝은 화면은 흰색이 아닌 따뜻한 종이색 바탕에 진한 글자, 버튼은 진한 갈색 칩이다. 색은 모두 `styles/app.css`의 `body.light` 변수 한곳에 있다.
- AMOLED라 밝은 바탕이 화면을 더 쓴다. 번인 대비 이동은 그대로 한다. 걱정되면 `theme: 'dark'`로 고정한다.
- 밤 화면(21~6시)은 테마와 상관없이 검은 바탕이다.

### 5.5d 밤 화면 (`night.js`)

검은 바탕에 지금 가장 궁금한 것을 크게(숫자 48px 주황) 띄운다. "전" 대신 "수유 후 … 지남"처럼 무엇이 얼마나 지났는지 쓴다.
- 안 자는 중: "🍼 │ 수유 후 2시간 16분 지남", 그 아래 테두리 칸에 "마지막 수유 19:46 │ 지금 22:03"
- 자는 중: "🌙 │ 1시간 53분째 자는 중", 칸에 "수유 후 2시간 16분 지남 │ 지금 22:03", 그 아래 "마지막 수유 19:46 · 200ml"
 어두운 방에서도 읽히되 눈부시지 않게 완전 흰색은 쓰지 않는다(`#night`의 `--n-*` 색). 글 덩어리 크기를 재서 1분마다 화면 안 아무 데로나 옮긴다.

### 5.6 지난 기록 넣기의 시각 바퀴 (`late-entry.js`, `wheel.js`)

시각은 **[날짜] [시] : [분]** 바퀴로 고른다. 잠은 시작·끝 두 묶음이 나란히 있다.

| 하는 것 | 결과 |
| --- | --- |
| 위아래로 끌기 | 22px(한 칸)마다 한 단위. 아래로 끌면 작은(이른) 값이 가운데로 |
| 튕기기 | 관성으로 더 돈다(마찰 0.996/ms). 멈췄다가 떼면 관성 없음 |
| 위 칸 / 아래 칸 누르기 | -1 / +1 |
| 가운데 누르기 | 안드로이드 시간 고르기 창(`<input type=time>`의 `showPicker()`). 키보드로 숫자 입력도 된다 |
| 마우스 휠 | 한 칸씩 |

- 분이 59에서 넘어가면 시도 바뀐다(시각 하나를 단위만 달리 움직이는 것).
- 지금보다 미래, 7일보다 전으로는 못 간다. 끝에 닿으면 바퀴가 멈추고 더 갈 수 없는 칸은 비운다.
- 직접 입력한 시각이 고른 날에서 아직 안 온 시각이면 하루 앞으로 맞춘다(새벽 1시에 23:30 → 어제 23:30, `clockOnDay()`).
- 잠: 시작이 끝을 넘으면 끝도 밀리고, 끝이 시작 앞으로 가면 시작도 당겨진다.
- 수유·기저귀는 오른쪽에 "n시간 m분 전", 잠은 아래에 잠 길이를 보여 준다.

### 5.7 시각 표기 규칙

시각이 여럿 보이므로, 숫자만 두지 않고 **무엇의 시각인지 글로 붙인다**. 대시보드는 위아래 두 층이다(2026-11-08).

```
┌──────────────────────────────────────────────┐
│          · · · ·   2026년 11월 6일 금요일 14:00 │  구석: 날짜·요일·지금 시각(좁은 화면은 해를 뺌) / 나이(D+ · 개월 · 교정 개월)
│  알밤  D+142 · 4개월 20일 · 교정 3개월 28일 │        나이는 시각과 헷갈리지 않게 아랫줄. 못 보낸 기록·연결 끊김은 문제 있을 때만 시각 왼쪽에
│  (3배)  ◀│ 배고파요…           │               │  말풍선: 문구 / 앞말 + 지난 시간(가장 큰 글씨 30) / 이름표
│          │ 먹은 지 12시간 35분 │               │
│          │ 마지막 수유 01:25   │               │
│┌────────┐┌────────┐┌────────┐ (마이크)       │  아래층: 상태를 담은 기록 버튼 셋(114~172)
││ 수유    ││ 기저귀  ││ 잠·깬 지 │                │    이름 / 지난 시간(18) / 시각·세부(10). 누르면 기록
││12시간35분││11시간59분││3시간 20분│  [+]           │    [+]는 좁은 열 아래 끝, 마이크는 그 위
││01:25·160││02:01·소+대││09:00~10:40│                │    다른 쪽에서는 이름만 있는 높이 30 버튼(142~172)
│└────────┘└────────┘└────────┘                │
└──────────────────────────────────────────────┘
```

| 큰 버튼 | 지난 시간 | 시각·세부 |
| --- | --- | --- |
| 수유 | 마지막 수유 시작부터. 먹이는 중이면 버튼 글이 "다 먹음", "12분째" | `11:25 · 200ml`, 먹는 중 `13:48~ · 200ml` |
| 기저귀 | 마지막 기저귀부터 | `12:50 · 소변`/`대변`/`소+대`. 소변 뒤에 따로 대변이 있었으면 `12:50 소변 · 대 09:10`(요약의 `last_poo`, 009). 좁은 화면(P4)에서는 `12:50 · 대 09:10`. 오늘이 아니면 날을 붙인다: `12:50 · 대 어제 09:10`(P4 `12:50 · 대 어제`) |
| 잠 | 깬 시각부터("잠 · 깬 지"). 자는 중이면 버튼 글이 "깼어요", "1시간 20분째" | `09:00~10:40`, 자는 중 `12:40~` |

- 시각이 오늘이 아니면 날을 붙인다(`formatClockOn`): "어제 09:00", "11/8 09:00". 좁은 칸(P4)은 날만("어제"). 24시간 넘은 대변이 아침 시각만 보여 오늘처럼 헷갈렸다(2026-11-10).
- 오늘 합계(`오늘 3회 · 570ml`)와 '미리 보기'는 두 번째 쪽(타임라인) 머리줄 오른쪽에 있다.
- 세로 자리(논리 픽셀 y): 구석 8~32 → 말풍선 35~105 → 상태를 담은 기록 버튼 114~172(2026-11-08, '칸이 너무 많다'는 의견으로 상태 칸과 버튼을 합치고, 버튼이 크다는 의견으로 높이 58). 저장 직후 알림·[취소]도 대시보드에서는 이 자리를 덮는다. 쪽 점은 늘 화면 가운데, 대시보드에서는 맨 위(8~20), 다른 쪽에서는 버튼 줄 위(129~141).
- 가로는 `--W`(S10 380, P4 7인치 약 307)에 따라 칸 폭만 줄어든다. 열은 `1fr 1fr 1fr 30px`. `?w=307`로 P4 비율을 미리 볼 수 있고, 340보다 좁으면 기록 버튼 아이콘을 뺀다(`#stage.narrow`). 지금은 대시보드만 가로에 맞춰 줄어든다(타임라인·통계·입력 창은 380 기준).
- 밤 화면: 2시간 35분 전 / 마지막 수유 20:55 · 지금 23:30 (그대로)

- 지난 시간은 "n시간 m분 전"으로 쓴다. "2:35"처럼 시계 시각과 헷갈리는 꼴은 쓰지 않는다. 1분이 안 되면 "방금", 분이 0이면 "2시간 전"이다.
- 지난 시간은 `time.js`의 `agoParts()`·`formatAgo()` 한 곳에서 만든다.
- 대시보드 글이 칸을 넘거나 서로 겹치지 않는지는 브라우저 시험(`dashboardLayout`)이 S10(380)과 P4(307) 두 폭, 가장 긴 경우(12시간 넘음, 소변+대변)로 확인한다.

### 5.8 개인 폰 화면 (`m/`, 2026-11-14)

거실 S10 은 차츰 빼고 보드(ESP32)로 옮길 계획이라, 폰으로 넣고 확인하는 세로 화면을 따로 둔다. 주소는 `/albam/m/`.

- **같이 쓰는 것**: Supabase 함수, `src/api/`(로그인·토큰·오프라인 큐·미리 보기), 순수 함수(`time.js`·`formula.js`·`domain.js`·`growth.js`), `ui/measures.js`·`ui/upcoming.js`(DOM 을 모름), `status.js`의 `ageParts`·`diaperDetail`·`hungryLimit`.
- **따로 짠 것**: 화면 뼈대와 CSS, 화면 모듈 넷. 캐릭터·말풍선·밤 화면·번인 대비·화면 켜짐·호출어·시각 바퀴는 없다(시각은 폰의 날짜·시간 고르기).
- **입력**: 카드 하나에 상태와 버튼이 같이 있다. [수유 200ml]는 한 번 눌러 먹이기 시작(양은 마지막으로 먹인 양), 먹이는 중이면 [다 먹음]. [양 바꾸기]는 이번 한 번만(±40 1스푼, ±10). 기저귀는 소변·대변·소+대를 바로 저장, 잠은 잠들었어요/깼어요.
- **빨간 테두리**: 지난 시간이 기준(`hungryMinutes`·`diaperMinutes`·`awakeMinutes`)을 넘은 카드. 거실 화면은 가장 급한 하나만 빨갛지만 폰은 넘은 카드 모두.
- **게움**(038, 2026-12-14): 잠 카드 아래 한 줄짜리 칸. [게웠어요]를 누르면 지금 시각으로 `spitup` 기록이 바로 들어간다. 연달아 게울 수 있어 10분 안 같은 종류 확인 창 없이(`force`) 넣고, 잘못 눌렀으면 [취소 n]. 칸의 글 "오늘 2번 · 35분 전(14:20)"은 `care_day()`의 오늘 기록에서 센다(`spitText`). 요약의 최근 기록이 바뀌거나 날이 바뀌면, 그리고 고치기·지우기·취소 뒤에 다시 받는다. 지난 시각·메모는 더 넣기의 [게움]. 기록 쪽 합계에 "게움 n회", 통계의 주간 시간표에 분홍 마름모로 보인다.
- **더 넣기**: 기록 종류 표의 `in_more` 종류. 창은 모양을 따른다(시작~끝은 10분 전~지금, 숫자는 ± 와 직접 입력, 체중·키는 지난번 값 + 백분위).
- **자주 쓰는 문구**(016, `m/phrases.js`): 기록 종류마다 문구를 두고 눌러서 메모에 붙인다. 글을 치기 어려운 화면(거실·보드)에서 고르기만 하게 하려는 것이고, **더하고 지우는 건 폰에서** 한다(문구 줄 끝의 [+]).
  - 수유 카드의 "같이 [유산균] [비타민D] [+]": 먹이기 전에 켜 두면 다음 수유에 붙고, 먹이는 중이면 누르는 대로 그 수유에 붙고 떨어진다(`care_update_event`의 `detail.memo`).
  - 넣기 창(목욕·산책 등)에서는 문구를 누르면 메모 칸에 들어가고 빠진다. 직접 쓴 글과 섞어 쓸 수 있다.
  - 메모는 문구를 " · " 로 이은 글이다(`유산균 · 비타민D`). 그래서 문구에는 " · " 를 넣을 수 없다. 문구를 지워도 이미 붙인 메모는 그대로다.
  - `care_phrases()` · `care_add_phrase(kind, text)` · `care_remove_phrase(id)`. 더하기·지우기는 연결돼 있을 때만 된다(쌓아 두지 않음).
- **다가오는 일정**: 거실 화면은 이틀 전부터만 띄우지만 폰은 미리부터 다 보여 준다(`upcoming.all()`).
- 기록의 `source`는 `phone`. 미리 보기(`?demo`)는 거실 화면 미리 보기와 같은 기기 안 저장소를 쓴다.
- 서비스 워커는 `/albam/sw.js` 하나가 `m/`까지 맡는다(`FILES`에 `m/` 파일을 넣었다).
- **기록 쪽**(017, `m/records.js`): 아래 탭 [기록]. ◀ ▶ 로 날을 넘기고, 날짜를 누르면 달력으로 고른다. `care_day(날짜)`가 그날 기록을 주므로 최근 며칠만이 아니라 베이비타임에서 옮긴 지난 기록도 열린다. 전날 잠들어 그날 깬 잠은 "전날 22:10~06:30"으로 같이 보인다. 최근 것이 위.
  - 그날 합계 한 줄: 수유 횟수·양, 기저귀 횟수(대변), 잠은 그날 안에 잔 시간만. 통계(`care_stats`)의 날짜 규칙(밤잠은 깨는 날)과 달라 숫자가 다를 수 있다.
  - 줄을 누르면 **고치기 창**(넣기 창과 같은 창): 시각, 끝 시각, 수유량, 기저귀 종류, 숫자, 메모·문구. 종류는 못 바꾼다. [지우기]는 두 번 눌러야 한다(취소 표시만, 서버가 내역에 남김).
  - 지난 수유에 문구를 붙이는 것도 여기서 한다. 메모를 비우면 `detail.memo = ''`를 보낸다(서버는 detail 을 합치므로).
  - 끝 시각은 시작과 같은 분이어도 받는다(1분 안에 끝낸 기록을 고칠 때 막히지 않게).
- **통계 쪽**(`m/stats.js`): 아래 탭 [통계]. [수유] [기저귀] [잠]은 `care_stats(n + 1)`로 받은 날짜별 막대(7·30·90일)와 평균이다. 오늘은 아직 안 끝난 날이라 평균에서 빼고 막대만 주황으로 그린다. 막대를 누르면 그날 기록 쪽으로 간다.
  - **[패턴]**(처음 열리는 탭): 한 주 시간표. 하루가 한 줄(위 = 하루의 시작, 아래 = 끝)이고 오늘이 맨 오른쪽이다. 잠은 보라 덩어리, 수유는 주황 줄(끝을 넣었으면 그만큼 두껍게), 기저귀는 오른쪽 짧은 초록 줄, 대변이 있는 기저귀(대변, 소변+대변)는 테 두른 갈색 점, 목욕은 왼쪽 하늘색 줄. 위의 종류 버튼으로 켜고 끄고(`localStorage`의 `albam.m.patternHidden`), ◀ ▶ 로 7일씩 넘긴다. 날짜를 누르면 그날 기록 쪽으로 간다.
    - `care_day(날짜)`를 날마다 한 번씩(7번) 받아 `weekPattern()`(순수 함수)이 % 좌표로 바꾼다. 자정을 넘는 잠은 날마다 그날 몫만 잘라 그리고, 자는 중이면 지금까지 그린다. 새 SQL 은 없다.
    - 미리 보기(`?demo`)는 기록이 없는 최근 6일을 예시 하루로 채운다(저장하지 않음. 그 줄은 고칠 수 없다).
  - 수유: 하루 양·횟수, 한 번 양, 한 번 걸린 시간(끝을 넣은 수유만), 시간대별 수유 간격의 가운데 값(요약의 `feed_gaps`, 최근 14일, 그 시간대 기록이 3개 이상일 때).
  - 기저귀: 하루 횟수, 대변 있는 횟수, 대변 없는 날 수. 잠: 하루 잠, 밤잠·낮잠(밤잠은 깨는 날에 세는 `care_stats`의 규칙 그대로).
  - **[성장]**: `care_measures()`의 체중·키를 WHO 또래 줄(백분위 3·15·50·85·97) 위에 그린다. 주황 점은 기본 나이(생일부터), 파란 빈 점은 교정 나이(예정일부터, 예정일 전에 잰 값은 뺌). 아래에 마지막 측정의 백분위를 기본·교정 나란히 보여 준다. 나이 글은 화면의 나이 줄과 같은 방식(`ageText`).
  - 가로는 0~(마지막 측정 + 2)개월(적어도 6, 많아도 24). 성별이 없으면 또래 줄을 그리지 않는다.
- **할 일·일정 쪽**(028, `m/plan.js`, 2026-12-12): 아래 탭 [할 일·일정]. 육아 기록에서 집안 관리로 넓히는 첫걸음이다. 연결돼 있을 때만 바꿀 수 있다(쌓아 두지 않음). 목록은 마지막으로 받은 것을 기기에 남겨 두어 끊겨도 보인다.
  - **할 일**: 네 묶음으로 보인다. [오늘 · 밀린 것](기한이 오늘이거나 지남, 밀린 것은 "3일 지남"을 빨갛고 굵게) / [언제든](기한 없는 한 번짜리) / [앞으로]("D-3 · 12월 15일 화") / [끝낸 것](한 번짜리는 7일, 되풀이는 오늘 끝낸 것만).
  - ○ 를 누르면 끝냄: "끝냈어요 · 젖병 소독 · 다음 12월 13일 일 [취소 6]". 되풀이는 다음 날짜로 넘어가고 오늘은 끝낸 것에 남는다. 끝낸 것의 ✓ 를 누르면 되돌린다.
  - 글을 누르면 고치기 창: 무슨 일, 되풀이([한 번] [매일] [요일] [며칠마다] [매달]), 날짜, 메모. [지우기]는 두 번. 한 번짜리의 날짜는 기한(없어도 됨), 되풀이의 날짜는 다음에 할 날(비우면 서버가 정함). 매달은 넣은 날짜의 일을 따른다.
  - **입력 쪽의 [오늘 할 일 n]**: 오늘·밀린 것만 보이고 ○ 로 바로 끝낸다. 없으면 칸이 안 보인다. [모두 보기 ›]는 이 쪽으로.
  - 다른 폰에서 바꾼 것은 화면으로 돌아올 때와 2분마다 다시 받는다(`TODO_POLL_MS`). 자정을 넘기면 기기 날짜로 '오늘'을 다시 잡는다.
  - **일정**: 설정 쪽에 있던 '다가오는 일정'을 옮겼다. 접종·검진만이 아니라 가족 일정을 다 넣는다(표·함수는 015·018 그대로). 넣기·고치기·지우기(두 번). `care_appointments(14)`로 받아서 지난 2주 안의 일정도 "3일 지남"으로 남아 있다. 이름에 '접종'이 들어가면 `kind = vaccine`.
  - **[맞았어요 · 기록으로 옮기기]**: 오늘이거나 지난 접종 일정에서 보인다. 항목 하나에 예방접종 기록 한 줄(`detail.vaccine`·`dose`·`memo`·`hospital`)을 넣고 일정을 닫는다. 시각은 일정의 시각, 없으면 오늘이면 지금·지난 날이면 오전 9시.
  - **넓은 창(PC)**: 폭 1100px 이상이면 같은 주소(`/albam/m/`)의 첫 쪽이 대시보드가 된다(`body.wide`·`body.dash`, `m/main.js` 의 `WIDE`·`DASH`). 윗줄에 수유·기저귀·잠 카드와 오늘 요약(어제 이 시각까지와 견줌), 가운데에 오늘 하루 띠(잠·수유·기저귀·한 일), 아랫줄에 할 일 · 일정 · 최근 기록 · 재고/더 넣기. 카드·할 일·일정·재고는 폰 화면의 것을 그대로 쓰고 자리만 `m/app.css` 가 바꾼다. 오늘 요약·하루 띠·최근 기록만 `m/dash.js` 가 그린다(`class="dashOnly"`). 탭은 위로 올라가 대시보드·기록·통계·설정. 아랫줄이 남은 높이를 쓰고 칸마다 따로 스크롤한다. 창을 좁히면 폰 화면으로 돌아간다.
  - **아이폰 캘린더**(029, [CALENDAR.md](CALENDAR.md)): [+ 캘린더 연결]로 공개 캘린더 주소를 넣으면 그 일정이 위 일정에 같이 보인다(줄 아래에 "가족 캘린더", 누르는 줄이 아니다). 알밤보드 일정과 같은 날 같은 일(접종끼리·검진끼리)이면 알밤보드 줄 하나만 보이고 빈 시간·장소는 캘린더 것을 빌린다(030). 캘린더에만 있는 접종 일정은 누르면 날짜·시간과 제목의 "독감 2차"가 채워진 [맞을 백신 넣기] 창이 열린다: 저장하면 알밤보드 일정이 되어 접종표와 [맞았어요]에 쓰인다. 연결한 캘린더 줄에는 "일정 12개 · 10분 전에 가져옴"이나 못 읽은 까닭. [지금 가져오기], 이름 고치기, [연결 끊기](두 번). 앱을 열 때·돌아올 때 서버에 가져오라고 시킨다(화면은 10분에 한 번, 서버는 15분에 한 번).
  - 아직 없는 것: 할 일을 거실 화면·보드에 띄우기, 할 일 알림, 맡은 사람, 알밤보드에서 넣는 여러 날·되풀이 일정(그런 일정은 아이폰 캘린더에 넣는다).
- **설정 쪽**(018, `m/settings.js`): 아래 탭 [설정]. 여기서 바꾼 것은 Supabase 에 들어가 모든 화면에 같이 적용된다. 연결돼 있을 때만 된다.
  - **자주 쓰는 문구**: 종류마다 한 줄, 누르면 더하기·지우기 창.
  - **더 넣기 버튼**: 종류마다 [▲][▼]로 순서, [보임]/[숨김]. `care_order_record_types(keys[])`·`care_show_record_type(key, show)`. 숨겨도 기록은 남고 목록·통계에는 나온다. 수유·기저귀·잠은 못 바꾼다.
  - 터미타임을 놀이에 넣으려면: 놀이 문구에 '터미타임'을 더하고 터미타임 버튼을 숨긴다(예전 터미타임 기록은 그대로 터미타임 종류로 남는다).
  - 계정: 로그인한 이메일, 로그아웃.
  - **예방접종 일정표**(019, `src/vaccines.js`): 질병관리청 「표준예방접종일정표(2024)」의 칸(출생 시 … 12세)을 그대로 옮긴 `SCHEDULE`에, `care_vaccines()`의 맞은 기록과 앞으로의 예약을 맞춰 줄마다 상태를 붙인다: 맞음 6/18 / 예약 12/22 / 지금 맞을 때(1/17까지) / 시기 지남 / 12/18부터. 위에 합계 한 줄.
    - 생일로 센다(교정 나이 아님). "6개월" 칸은 생후 6개월 되는 날부터 한 달, 그 뒤는 '시기 지남'.
    - 기록의 글(백신 이름)에서 낱말로 알아본다. 혼합백신은 여러 줄에 같이 센다: 헥사심(6가) = DTaP·폴리오·Hib·B형간염, 펜탁심(5가) = DTaP·폴리오·Hib, 테트락심(4가) = DTaP·폴리오. 그래서 6가로 맞으면 B형간염 2·3차는 2·4개월 접종으로 채워진다(표의 1개월·6개월 칸과 날짜가 다르다).
    - 로타바이러스(로타텍 3회 / 로타릭스 2회)와 일본뇌염(불활성화 5회 / 생백신 2회)은 기록이 있는 쪽 줄만 보인다. HPV 는 표대로 여아만. 인플루엔자는 횟수가 없어 따로 한 줄(6개월부터 매년, 첫해 2회). 표에 없는 접종(RSV 항체 주사 등)은 맨 아래에 모은다.
    - 처음엔 지난 것과 곧 올 시기 둘까지만 보이고 [전체 일정 보기]로 12세까지. 표가 바뀌면 `SCHEDULE`만 고친다. 접종 여부를 판단하는 도구가 아니라 남은 것을 보는 메모다.
  - **이유식 식단**(`src/solid-plan.js`): 「세훈이 초기 이유식 한 달 식단」 문서의 30일 식단표와 주별 큐브 계획을 옮긴 고정 값이다(서버 표 없음). 폰은 할 일·일정 쪽의 이유식 칸에 오늘 메뉴·새 재료·큐브 만드는 날·다음 사흘을 띄운다. 할 일·일정 쪽 맨 위 구분 버튼([전체][할 일][일정][이유식][재고], `#viewPlan[data-show]`, 기기에 기억)으로 묶음을 골라 보고, 넓은 창 대시보드에서는 버튼 없이 일정 칸 맨 위에 보인다. 거실 화면은 대시보드 나이 줄에 나이(또는 다가온 일정)와 오늘 메뉴를 8초씩 번갈아 띄운다(새 재료가 든 칸은 주황). 보드(ESP32)는 말풍선 오른쪽 위에 오늘 메뉴를 띄운다(펌웨어 0.7.0, 식단은 `firmware/main/care_text.c` 의 `SOLID_MENU` 에 같은 내용으로 들어 있어 식단을 고치면 두 곳을 같이 고친다). 통계 > 이유식 탭은 먹은 횟수·양만 본다. 식단표 밖의 날에는 칸·버튼·메뉴 줄이 모두 없다. 식단이 바뀌거나 둘째 달이 정해지면 `PLAN`·`COOK`만 고친다.
  - **영유아 건강검진**(020, `src/checkups.js`): 건강검진 8차(1차 생후 14~35일, 2차 4~6개월, 3차 9~12개월, 4차 18~24개월, 5차 30~36개월, 6차 42~48개월, 7차 54~60개월, 8차 66~71개월)와 구강검진 4차(18~29, 30~41, 42~53, 54~65개월)의 기간을 생일로 세어 보여 준다. **이 기간은 기억에 기대 넣은 것이라 국민건강보험공단 안내문으로 확인해야 한다.** 다르면 `CHECKUPS`만 고친다.
    - 받은 검진은 기록 종류 `checkup`(영유아검진, 한 시각 + 글). 글에 "2차"처럼 차수가 있으면 그 차수, 없으면 앞 차수부터 채운다. '구강'·'치과'가 있으면 구강검진.
    - 지금 받을 때·시기 지남·예약인 줄에는 [받았어요]: 영유아검진 넣기 창이 차수가 채워진 채로 열린다(날짜는 창에서 고친다).
    - 앞으로의 일정 중 이름에 '검진'이 들어간 것은 예약으로 본다.
- 만들지 않기로 한 것(2026-11-14): 측정 묶기(체중+키 한 화면), 기본 수유량 설정(마지막으로 먹인 양에서 시작하는 것으로 충분).

## 6. 주요 흐름

### 6.1 저장

```mermaid
sequenceDiagram
  participant U as 사람
  participant R as recorder.save()
  participant A as api.addEvent()
  participant S as Supabase
  U->>R: [수유] → 160 → [저장]
  R->>A: {kind: feed, amount_ml: 160, occurred_at: 지금}
  A->>A: id 만들기, 쌓인 기록 먼저 보내 보기
  A->>S: care_add_event(p)
  alt 비슷한 기록 있음
    S-->>A: confirm + existing
    A-->>R: confirm
    R->>U: 확인 창 "n분 차이로 비슷한 기록이…"
    U->>R: [그래도 저장]
    R->>A: 같은 id, force: true
    A->>S: care_add_event(p, force)
  end
  S-->>A: saved
  A-->>R: saved
  R->>U: 효과음 · 캐릭터 기쁨 · "저장됨 [취소 6]"
  R->>A: getSummary() → 상태 칸
  opt 6초 안에 [취소]
    U->>R: 취소
    R->>A: cancelEvent(id) → deleted_at
  end
```

같은 `id`를 다시 쓰므로, 확인 뒤 저장이나 다시 보내기가 두 줄을 만들지 않는다.

### 6.2 연결이 끊겼을 때

```mermaid
flowchart TD
  A[addEvent] --> B{온라인이고<br/>쌓인 것 없음?}
  B -- 예 --> C[care_add_event] --> D{결과}
  D -- 연결 오류 --> E
  D -- saved/confirm --> Z[끝]
  B -- 아니오 --> E{force?}
  E -- 아니오 --> F{기기 안 중복 확인<br/>pending.findLocalDuplicate}
  F -- 있음 --> G[confirm 돌려줌]
  F -- 없음 --> H[IndexedDB 에 쌓기 → queued]
  E -- 예 --> H
  H --> I["화면: '대기 n건', 요약 위에 얹어 보여 줌<br/>(pending.applyPending)"]
  I --> J[online · 20초 주기 · 다음 저장 때 flush]
  J --> K[쌓인 순서대로 force: true 로 보냄]
```

- **순서를 지킨다.** 쌓인 기록이 있으면 새 기록도 그 뒤에 쌓는다. 같은 기록의 "추가"가 "취소"보다 먼저 가야 하기 때문이다.
- **쌓인 기록은 `force: true`로 보낸다.** 기기 안에서 이미 확인을 거쳤거나, 확인할 수 없던 기록이기 때문이다.
- **아직 못 보낸 기록을 취소하면** 큐에서 빼기만 한다. 서버에는 아무것도 가지 않는다.
- **서버가 형식 오류로 거절한 기록은 버린다.** 큐가 계속 막히지 않게 하려는 것이다. 버릴 때 콘솔에 남긴다.
- **오프라인 요약은 근사치다.** 마지막으로 받은 요약 위에 못 보낸 기록을 얹을 뿐이다. 연결되면 서버 값으로 바뀐다.
- **수유량 설정도 같은 큐를 탄다.** 연결이 끊긴 채 바꾸면 `op: 'feed_amounts'`로 쌓이고, 그동안 화면은 새 양을 쓴다(`applyPending`).
- **미리 보기(?demo)도 같은 코드를 탄다.** `createApi()`에 Supabase 대신 `demo.js`의 `DemoServer`를 끼운 것이라, 기기가 오프라인이면 똑같이 쌓이고 "대기 n건"이 뜬다. 기기 안 이름은 따로 쓴다(`STORAGE.demo`: 큐 `albam-demo`, 캐시 `albam.demo.summary`). 미리 보기 기록이 실제 Supabase 로 갈 일은 없다.

### 6.3 로그인과 토큰

- 로그인은 `POST /auth/v1/token?grant_type=password`로 한다. 받은 토큰은 `localStorage['albam.session']`에 둔다.
- 만료 2분 전에 미리 갱신한다(`grant_type=refresh_token`). 401을 받으면 한 번 갱신한 뒤 다시 보낸다.
- 갱신 토큰은 한 번 쓰면 바뀐다. 그래서 동시에 두 번 갱신하지 않도록 진행 중인 요청을 하나만 둔다.
- 갱신이 연결 문제로 실패하면 로그인을 유지한다. 토큰이 무효라서 실패하면 로그아웃하고 로그인 창을 띄운다.

### 6.4 시계 보정

요약의 `server_time`과 받은 시각의 차이가 5초를 넘으면, 경과 시간을 서버 시각 기준으로 센다(`ctx.now()`). 기기 시계가 틀려도 "2시간 35분 전"이 맞게 나온다.

## 7. 음성 규칙

### 7.0 호출어("알밤이 ○○", 2026-11-10)

버튼을 누르기 어려워서 "알밤이 ○○"라고 말하면 기록되게 한다. 처음엔 시험 화면(`voice-test.html`, 알아듣기만 함)으로 다듬었고, 같은 날 거실 앱에 붙였다.

- **거실 앱**: 대시보드 마이크 버튼으로 켜고 끈다. **처음엔 꺼짐**(밤새 아기 소리로 기록되지 않게 필요할 때만 켠다). 켜면 모델을 열고(깜빡임) 듣는 중이면 버튼이 주황. 켠 상태는 기기에 기억해서(`localStorage albam.wake`) 새로 고쳐도 다시 듣는다.
- 알아들으면 확인 화면을 크게 띄우고 `voiceConfirmSeconds`(4초) 뒤 저장한다. 그 전에 누르면 취소하고 `care_voice_log`에 [잘못]으로 남긴다. 창이 열려 있거나 확인 중이면 새로 들린 말은 넘긴다(기록에만 남김).
- 할 일은 `wakeAction()`(순수 함수): 기저귀 소·대·소+대 / 수유(마지막 수유량, 먹이는 중이면 [다 먹음]) / 목욕(10분 전~지금) / 잠 시작(이미 자면 알림만) / 깼다(자는 중이 아니면 알림만). 기록은 `source = living_room_voice`, `voice_text` 에 들은 말. 10분 안 같은 종류는 버튼처럼 확인 창이 뜬다.
- 마이크 소리는 `MediaStreamTrackProcessor`로 받는다(`src/voice-model.js`). AudioContext 는 화면을 누르기 전엔 멈춰 있을 수 있어서, 새벽 자동 새로 고침 뒤에도 계속 듣게 하려고. 없는 브라우저는 AudioContext(첫 터치 때 다시 켬).
- 앱·시험 화면 모두 결과를 `care_voice_log`에 남긴다(device 끝이 `app`이면 거실 앱).
- 마이크 버튼이 버튼 줄(#actions) 넷째 칸에 가려 눌리지 않던 것을 고쳤다(버튼 줄 빈 곳은 누름을 받지 않게, 2026-11-10).
- 지난 마이크 버튼의 '한 번 듣기'(크롬 음성 인식, "수유 200")는 `voice-input.js listen()`에 남아 있지만 지금은 버튼이 없다.

- 인식: 기기 안에서 도는 Vosk 한국어 작은 모델(`voice/README.md`). 크롬 음성 인식을 계속 켜 두면 몇 초마다 끊기고 삑 소리가 나며 소리가 구글로 계속 가서 쓰지 않았다. Picovoice 는 무료 요금제가 끝났다.
- 말: 알밤이 쉬야했어 / 오줌쌌어(소변) · 응아 / 똥쌌어(대변) · **기저귀(소변+대변)** · 밥먹었어(수유) · 목욕했어(목욕, 기록 종류 bath) · 코자 / 잔다(잠 시작) · 깼다 / 깼네(잠 끝, 깼네는 단어장에 없어 '깼 네'). 오줌쌌어가 생겨서 '쌌어'만으로는 대변으로 보지 않는다(2026-11-10). 소+대는 응아·쉬를 섞어 말하면 헷갈려서 "알밤이 기저귀"로 정했다(2026-11-10). 모델 단어장에 '알밤이·쉬야·깼어'가 없어 '알밤 이', '쉬 야', '깼'으로 듣는다.
- 문법: 문장 + 흔한 낱말(`DISTRACTORS`). 모델에 '못 알아들음' 낱말이 없어 평소 말이 흔한 낱말 쪽으로 빠지게 한다.
- 규칙(`detectWake`): "알밤"(0.8 이상) **바로 뒤에 "이"**가 오고, **그 바로 다음 낱말**이 종류 낱말(0.6 이상)이면 그 종류(위치로 고른다). 그 낱말이 흐리면(0.6 미만) 한 칸 더 본다.
- 한 글자 말만으로는 기록하지 않는다: 똥 → "똥 쌌어", 쉬 → "쉬 야 / 쉬 했어", 밥 → "밥 먹었어", 잠은 "코자"만('자'·'잠'·'깨'는 뺐다). "또 울어"가 "똥"으로, 아무 말이 "자"로 들려 [잘못]이 눌렸다(2026-11-10). 낱말 하나로 되는 말 중 응아·쌌어·먹었어·깼은 0.8 이상, 코자·기저귀·목욕은 보통 기준.
- 긴 말(낱말 12개 넘음: 대화·TV·울음이 이어져 모델이 끊지 못함)에서는 알밤 0.9·이 0.8·종류 0.9 이상이고 바로 다음 낱말일 때만 받는다. 모델은 모르는 말도 아는 낱말로 끼워 맞춰서, 시험 밖의 말을 해 봤을 때(2026-11-10) 긴 말 속 우연한 "알밤 이 … 목욕" 조각이 기록으로 잡혔다. 그때까지의 기록 85줄을 새 규칙으로 다시 돌려 맞게 잡던 것은 그대로임을 확인했다. 아기 끙끙 소리를 "알밤 날씨 물"처럼 들은 적이 있어 "이"를 꼭 붙이게 했다(2026-11-10). 끙끙·옹알이 소리(에·애·우·오·하·히·끙·낑·울)도 흔한 낱말에 넣었다. '음·으'는 "응아"를 빼앗아 넣지 않는다. "~ㄴ다"로 끝나는 흔한 말(운다·울어·울고·웃는다·웃어·논다·간다·온다·한다·된다)도 넣었다. 없으면 "알밤이 운다"가 "잔다"로 들렸다.
- 나중에(이유식 시작하면): "알밤이 맘마먹었어" → 이유식. '맘마'·'이유식' 모두 모델 단어장에 있다. 기록 종류 표에 이유식(예: `baby_food`)을 더하고 `RULES`에 넣는다. "밥먹었어"(수유)와 헷갈리지 않게 '맘마'를 수유 낱말로 쓰지 않는다.
- 시험 화면은 말하는 도중 글자를 '알밤'이 들릴 때만 보여 준다(아기 소리로 글자가 계속 바뀌면 산만해서).
- 이어서 말하면 결과 하나에 여러 문장이 붙어 온다. `detectWakeAll`이 "알밤"마다 끊어 문장마다 판정하고, 바로 이어진 같은 종류는 하나로 친다(되풀이). S10 첫 시험(2026-11-10 20:38~20:40, 13줄)에서 찾았다.
- 첫 시작에 87MB 를 받아 Cache 에 두고, 켤 때마다 메모리에 푼다(이 컴퓨터 6초, S10 은 더 걸림). 메모리 약 600MB.
- 결과(알아들음·종류 모름·잘못·못 알아들음)는 거실 앱에 로그인된 기기면 `care_voice_log`(012)에 저장한다. 규칙을 다듬을 때 이 표를 읽는다.
- 합성 음성 시험: 다섯 가지 모두 알아들음, 평소 말 세 문장은 명령으로 안 바뀜. 실제 목소리·거실 소리로는 화면의 기록(잘못/못 알아들음)을 보고 다듬는다.

`src/voice-parse.js`는 다음 순서로 문장을 기록으로 바꾼다.

1. **정규화** `normalize()`
   - "밀리·미리·씨씨·cc" → `ml`
   - 고유어 시각("한 시", "두시간") → 숫자
   - 띄어 말한 한자어 수사 붙이기("백 육십" → "백육십"). 뒤 덩어리에 시·분이 붙으면 다른 숫자로 보고 붙이지 않는다("이백 이십 분 전").
   - 한자어 수사 → 숫자. 십·백·천이 들어 있거나 바로 뒤에 단위가 올 때만 바꾼다. 그래야 "오후"의 "오" 같은 낱말을 건드리지 않는다.
   - "반" → 30분
2. **종류 고르기**: 잠 → 기저귀 → 수유 순서로 시도한다(`WORDS`).
3. **시각**
   - "n분 전", "n시간 m분 전"
   - "(오전/오후/새벽/밤) h시 m분(에)". 오전·오후를 말하지 않으면 지금 이전에서 가장 가까운 쪽을 고른다.
   - 수면은 "h시 m분부터 h시 m분까지"로 말한다. 끝을 먼저 정하고, 시작은 끝 이전에서 고른다. 16시간을 넘으면 잘못 알아들은 것으로 본다.

| 말 | 결과 |
| --- | --- |
| 수유 160 / 160 먹였어 / 분유 백육십 | 수유 160ml, 지금 |
| 수유 160 20분 전 / 수유 백육십 이십 분 전 | 20분 전 |
| 수유 120 1시간 반 전 | 90분 전 |
| 수유 140 2시 10분에 | 가장 가까운 과거의 2:10(14:10 또는 02:10) |
| 수유 여섯 스푼 | 수유 240ml (완성량으로 바꿈, 7.1 참고). 브레짜로 탈 때는 "브레짜 210"도 받는다 |
| 기저귀 대변 / 응가 / 소변 / 쉬 / 둘 다 / 소변 대변 | 기저귀 |
| 잠 1시 10분부터 2시 40분까지 / 밤잠 밤 9시부터 새벽 3시까지 | 수면 |

규칙으로 못 알아들은 문장은 기록하지 않는다. 원문을 보여 주고 다시 말해 달라고 한다.
크롬은 인식 후보를 최대 5개 돌려준다. 그중 규칙에 맞는 첫 번째를 쓴다.

### 7.1 수유량: 스푼과 완성량

분유는 앱솔루트를 스푼으로 손으로 탄다(2026년 12월 말부터. 그 전에는 압타밀을 베이비브레짜로 탔다).

| | |
| --- | --- |
| 앱솔루트 | 통에 적힌 기준이 **[1스푼 + 물 = 40ml]**. 숫자는 완성량이다 |
| 그래서 | 한 칸 = 1스푼 = 완성량 40ml (`machine.byScoop`) |

**기록은 완성량으로 한다**(`amount_ml`). 화면에는 스푼 수를 같이 띄운다.

| 스푼 | 4 | 5 | 6 | 7 | 8 |
| --- | --- | --- | --- | --- | --- |
| 기록(완성량) | 160 | 200 | 240 | 280 | 320 |

- 계산은 `src/formula.js` 한 곳(순수 함수)에 있다: `mlForWater()`, `waterFor()`, `stepMachine()`, `machineLabel()`, `fitLabel()`, `stepLabel()`. 보드 펌웨어는 같은 규칙을 `care_text.c` 의 `care_scoops_for()`·`care_step_scoop()` 에 따로 갖고 있어 분유를 바꾸면 같이 고친다.
- 수유 창·지난 기록의 [±40 1스푼]은 한 스푼씩 움직인다. 스푼 수에 맞지 않는 양(예: 230)에서 누르면 가까운 위/아래 스푼으로 맞춘다. 1~8스푼(40~320ml) 밖으로는 가지 않는다.
- [±10]은 덜 먹었을 때 맞추려고 남겼다. 그 양은 "스푼 수 아님"으로 표시된다.
- 수유량 설정(빠른 선택 세 개)은 [±40 1스푼]으로만 바꾼다.
- 분유나 타는 법을 바꾸면 `config.js`의 `formula`·`machine` 값을 고친다. 이미 저장된 기록(완성량)은 그대로다. 분유 재고는 품목을 저장할 때의 한 스푼 완성량(`scoop_ml`)을 품목에 적어 두므로, 분유를 바꾸면 재고 품목을 새로 넣거나 한 번 다시 저장한다.
- 기계로 탈 때(브레짜: 물 60~300ml, 30ml 단위, 고르는 숫자는 물 양)는 `machine` 에 `byScoop` 없이 물 양 범위를 적는다. 압타밀(물 30ml 에 1스푼, 완성량 약 33.3ml)과 함께면 브레짜 180 = 200ml, 210 = 230ml, 240 = 270ml 이고 화면에 "브레짜 180"으로 보인다.
- 근거: 앱솔루트 통 뚜껑의 사용 가이드("수유량은 [1스푼 + 물 = 40 mL] 기준입니다", 2단계 6~12개월 5~6스푼 200~240mL, 2026-12-28 통 사진으로 확인).

## 8. 도트 화면과 번인 대비

- **논리 해상도 380×180.** S10의 FHD+(2280×1080)에서는 6배, WQHD+(3040×1440)에서는 8배로 딱 나눠떨어진다.
  - `stage.js`가 `floor(min(기기 가로/380, 기기 세로/180))`배를 고르고 CSS `zoom = 배수 / devicePixelRatio`로 키운다.
  - 화면의 왼쪽 위 모서리도 기기 화소에 맞춘다.
- **CSS의 px는 모두 논리 픽셀이다.** 글꼴은 모두 **프리텐다드**다(2026-11-08, 도트 글꼴 갈무리에서 바꿈: 도트 글씨가 읽기 어렵다는 의견). 도트는 알밤·아이콘 그림과 버튼·창 테두리에만 남겼다. 글자 크기는 12·24·36·48을 기본으로, 작은 글은 10px. 그림은 `image-rendering: pixelated`로 그린다.
- **글씨 두께와 색**: 이름표와 버튼 글은 보통(400, 이름표는 흐린 색 `--dim`), 수치(값, 큰 숫자 `.val`·`#elapsed .num`·큰 시계·밤 화면 숫자·바퀴 가운데)는 굵게(600)에 가장 밝은 색(`--strong`). 숫자는 폭이 같은 숫자(`tabular-nums`)로 써서 시계가 흔들리지 않는다. 자간은 -50(`letter-spacing: -0.05em`, 기본 자간이 벙벙하다는 의견).
- **위·아래 8 논리 픽셀은 비운다.** S10은 긴 변이 곡면이라, 가로로 두면 곡면이 **위·아래**에 온다. 이 띠에는 버튼과 글자를 두지 않는다(덮는 창의 테두리·바탕은 괜찮다). 브라우저 시험이 본 화면과 각 창에서 이를 확인한다(`curvedEdgeOffenders`).
- **좌우 16 논리 픽셀도 비운다.** 앞카메라 구멍과 손에 쥐는 쪽이다.
- 대시보드 배치(논리 픽셀 y): 구석 8~32 → 말풍선 35~105 → 상태를 담은 기록 버튼 114~172. 알밤은 왼쪽 위층(보이는 칸 8~95). 자세한 건 5.7.
- 아래 버튼 줄: [마이크] [수유] [기저귀] [지난 기록]. 마이크·지난 기록은 아이콘만 있는 40×40 정사각형(화면 낭독용 이름 `aria-label`), 수유·기저귀는 125×40.
- **번인 대비**
  - 바탕은 거의 검정이고 밝고 넓은 면을 두지 않는다. 버튼은 테두리만 밝다.
  - 3분마다 `#shift`를 1~2 논리 픽셀씩 옮긴다(13자리를 돈다).
  - 밤(21~6시)에는 `#night`가 덮는다. 아주 어두운 글자(마지막 수유 뒤 지난 시간·지금 시각)만 보이고, 그 자리는 1분마다 바뀐다.
  - 밤에 터치하면 30초 동안 원래 화면을 어둡게(`brightness .55`) 보여 준다.
- **화면 켜짐**: Screen Wake Lock. 다른 앱에 다녀오면 풀리므로 다시 보일 때, 터치할 때, 1분마다 다시 잡는다.
- **24시간 운영**: 새벽 4시대에 한 번 새로 고친다. 단, 3시간 넘게 켜져 있었고, 2분 동안 아무도 만지지 않았고, 열린 창이 없을 때만 한다.

### 도트 그림

`tools/make_sprites.py`가 그림을 코드로 그린다.

- 밤톨 몸통: 타원과 꼭지점의 볼록 껍질
- 얼굴: 문자 그림

결과는 다음 파일이다.

| 파일 | 내용 |
| --- | --- |
| `sprites/albam.png` | 32×32 칸. 4줄(평소·배고픔·잠·기쁨) × 2칸(애니메이션) |
| `sprites/icons.png` | 12×12 아이콘 |
| `sprites/sprites.json` | 칸 위치 |
| `icon-*.png` | 홈 화면 아이콘 |

그림을 바꾸려면 이 스크립트를 고치고 `npm run sprites`를 돌린다.

## 9. 베이비타임 옮기기

`tools/import_babytime.py`

```mermaid
flowchart LR
  F["activity_이름_연월<br/>.txt / .zip"] --> B["read_blocks<br/>===== 로 나눔"]
  B --> P["parse_block<br/>머리줄 시각 · 항목 · 종류 분류"]
  P --> R{옮길 것?}
  R -- 예 --> E["기록(dict)<br/>id = uuid5(내용)"]
  R -- 아니오 --> REP["보고서에 이유 세기"]
  E --> SQL["한 건 한 줄 · id = md5(줄)<br/>insert … on conflict (id) do nothing"]
```

- 시각은 `YYYY-MM-DD hh:mm AM/PM`, `오전/오후`, 24시간 표기를 모두 읽고 서울 시각으로 둔다.
- 종류는 `TYPE_MAP`으로 바꾼다. 엄마 유축·투약·이유식 등(`SKIP_TYPES`)은 옮기지 않고 개수만 센다.
- 양 칸 이름과 값의 단위가 다르면(`Amount(ml): 5 (fl_oz)`) 값 쪽 단위를 믿는다. 온스는 ml로 바꾼다.
- 수면에 끝 시각이 없으면 `Duration`으로 끝을 계산한다.
- 기록은 `종류|시작|끝|ml|세부JSON` 한 줄로 쓰고, id는 `md5('babytime|' + 줄)`이다. 같은 파일을 다시 넣어도 한 번만 들어가고, 큰 파일은 줄을 나눠 여러 번 실행해도 된다.
- 날짜별 합계 규칙은 베이비타임 통계와 같다: 수유·기저귀·낮잠은 그날, 밤잠은 깨는 아침의 날(시작 + 12시간). `stat_day()`와 SQL `care_sleep_day()`가 같은 규칙이고, `check_babytime_stats.py`가 베이비타임 통계 내보내기와 날짜별로 맞춰 본다.
- `--until`로 거실 화면을 쓰기 시작한 날 전까지만 옮긴다.
- 한국어로 내보낸 파일의 항목 이름은 아직 짐작이다. 실행이 끝나면 "모르는 종류/항목"을 보고하니, 그것을 보고 `TYPE_MAP`과 `*_KEYS`를 맞춘다.

## 10. 시험

| 명령 | 무엇 | 필요한 것 |
| --- | --- | --- |
| `npm test` | 음성 규칙, 시각 글자, 기록 이름, 캐릭터 기분, 수유량 선택, 못 보낸 기록 얹기, 서비스 워커 목록, 베이비타임 가져오기 | Node 22+, Python 3.9+ |
| `npm run test:sql` | 임시 Postgres를 띄워 `supabase/*.sql`을 번호 순서로 두 번 실행하고 시험한다. 권한, 중복 확인, 다시 보내기, 취소, 순서, 하루 끊는 시각 | PostgreSQL 14+ |
| `npm run test:e2e` | (개인 폰 화면은 390×844 세로로 같이 본다) S10 크기 브라우저로 미리 보기, 통계 쪽(밀기·점·돌아오기), 밤 화면, 가짜 Supabase(로그인·오프라인·다시 보내기·토큰 갱신)를 눌러 본다 | Playwright + 크로미움 |

`SCREENSHOTS=/tmp/shots npm run test:e2e`로 돌리면 화면 사진도 남긴다.

**언제 무엇을 돌리나**

| 고친 곳 | 돌릴 시험 |
| --- | --- |
| `src/` | `npm test` |
| SQL | `npm run test:sql` |
| 화면 흐름이나 CSS | `npm run test:e2e`(사진 확인) |
| 파일 추가 | `sw.js` 목록에 넣는다. 빠뜨리면 `npm test`가 알려 준다 |

시험으로 확인할 수 없는 것은 실기에서 본다: 음성 인식, 마이크 권한 유지, Wake Lock, 24시간 운영, 실제 곡면 가장자리.

## 11. 배포와 버전

- 이 저장소는 GitHub Pages로 나간다. main에 합치면 `https://rosewein.github.io/albam/`에 반영된다.
- 서비스 워커는 네트워크를 먼저 쓴다. 그래서 고친 파일은 다음에 열 때 바로 보인다. 오프라인일 때만 캐시를 쓴다.
- 파일을 더하거나 이름을 바꾸면 `sw.js`의 `FILES`에 반영하고 `VERSION`을 올린다.
- SQL은 Supabase SQL Editor에서 번호 순서대로 직접 실행한다(지금 `001`~`020`). 바꿀 때는 `008_…sql`처럼 번호를 붙여 새 파일로 더하고, 이미 실행한 파일은 고치지 않는다. 함수를 바꿀 때는 새 파일에 `create or replace`로 함수 전체를 다시 쓴다(002의 `care_summary()`처럼).
- `config.js`에는 publishable(anon) key만 둔다. 공개돼도 되는 값이고, 읽고 쓰기는 RLS와 가족 명단이 막는다. service_role 키는 절대 넣지 않는다.

## 12. 고치고 늘리는 법

### 새 기록 종류 추가 (예: 이유식 `solid`)

1. **SQL**: `kind`는 검사만 통과하면 그대로 들어간다. 계산이 필요하면 `care_summary()`에 키를 더한다(예: `last_solid`). 종류별 검사가 필요하면 `care_add_event()`에 더한다.
2. **domain.js**: `KIND`에 `SOLID`를 더하고 `describeEvent`·`describeRecent`에 이름을 넣는다.
3. **화면**
   - 버튼이 필요하면 `index.html`에 버튼과 창을 넣는다.
   - `quick-record.js`처럼 `setupXxx(ctx)` 모듈을 만들어 `main.js`에서 부른다.
   - 지난 기록에서도 넣으려면 `late-entry.js`의 `detailControls()`와 `toEvent()`를 고친다.
4. **음성**: `voice-parse.js`의 `WORDS`에 낱말을 더하고, `parseSolid()`를 만들어 `parseUtterance()`에 넣는다.
5. **오프라인 근사**: 요약에 키를 더했다면 `api/pending.js`의 `applyPending()`에도 반영한다.
6. **시험**: 각 시험 파일에 사례를 더하고, `sw.js` 목록도 갱신한다.

### 요약에 항목 더하기

`care_summary()`의 `jsonb_build_object`에 키를 더한다. 화면은 모르는 키를 무시하므로 순서는 상관없다.
`domain.js`의 `Summary` 형식 주석도 같이 고친다.

### 설정값 더하기

| 어느 쪽 값인가 | 넣는 곳 |
| --- | --- |
| 화면 쪽 | `config.js`와 `src/config.js`의 `DEFAULTS` |
| 데이터 쪽 | `care_settings`에 행을 넣고, 함수에서 `care_setting_int()`로 읽는다. 화면도 알아야 하면 요약의 `settings`에 더한다 |

### 음성 말투 더하기

`tests/unit/voice-parse.test.mjs`의 `cases`에 문장을 먼저 넣고 실패하는 걸 본다. 그다음 `WORDS`나 `normalize()`를 고친다.

### 2단계

- **할 일을 거실 화면·보드에**: 폰에는 들어갔다(028, 5.8 의 할 일·일정 쪽). 거실 화면은 `src/todos.js`(DOM 을 모름)와 `getTodos()`·`doneTodo()` 를 그대로 쓰면 된다.
  - 자리 후보: "지난 기록 넣기" 줄(`#lateBtn`, 오른쪽 가운데)이나 시계 쪽. 오늘·밀린 것(`groupTodos().now`)만 띄우고 눌러서 끝냄.
  - 수유 n회마다 같은 기록에 매인 되풀이는 아직 없다(예전 `care_chores.trigger = feed_count`). 필요해지면 `care_todos.repeat` 에 종류를 더하고 `care_add_event()` 에서 날짜를 당긴다.
- **개인 폰 통계(세로, 읽기 전용)**: 같은 `src/api/`를 쓰는 새 페이지를 만든다. 숫자는 거실 통계 쪽과 같은 `care_stats(p_days)`를 쓴다(92일까지).
- **밤 요약**: Supabase Edge Function과 cron으로 만들고, 같은 요약 함수를 쓴다.
- **자유 문장 음성 해석**: `voice-input.js`의 `understand()`에서 규칙이 실패했을 때만 서버 함수(Claude API)를 부르게 한다. 확인 화면은 그대로 둔다.

### 3단계: ESP32(LVGL)로 옮기기

- 통신
  - HTTPS POST 세 가지를 그대로 따라 한다: 로그인, `rpc/care_summary`, `rpc/care_add_event`.
  - 헤더는 `apikey`와 `Authorization: Bearer`.
- 그림: `sprites/*.png`와 `sprites.json`의 칸 위치를 LVGL 이미지로 바꿔 쓴다. 논리 해상도 380×180은 320×240 같은 화면에 맞게 다시 배치한다.
- 오프라인 큐: `api/index.js`의 규칙을 따른다. 순서대로 `force`로 보내고, 같은 id를 다시 보내도 된다.

## 13. 결정 기록

| 결정 | 이유 | 다르게 할 때 |
| --- | --- | --- |
| supabase-js 대신 fetch로 REST 호출 | 의존성과 오프라인 캐시 파일이 줄어든다. ESP32에서 같은 HTTP를 따라 하기 쉽다 | Realtime 구독이 꼭 필요해지면 라이브러리를 들인다 |
| Realtime 대신 20초 주기 읽기 | 기준이 "1분 안 반영"이라 충분하다. 웹소켓 재연결 처리가 필요 없다 | 주기를 줄이거나 Realtime 사용 |
| 쓰기는 함수로만 | 중복 확인·검사를 모든 기기에 똑같이 적용하고, 우회할 수 없게 하려는 것이다 | |
| id를 화면이 만듦 | 오프라인으로 다시 보내도 한 번만 들어간다. 확인 뒤 저장도 같은 id를 쓴다 | |
| 모든 이름에 `care_` | 알밤위키 기존 표를 아직 보지 못했다. 겹치지 않게 하려는 것이다 | 표를 확인한 뒤 바꿔도 된다(SQL과 api 이름만 바꾸면 됨) |
| 380×180 논리 해상도 | S10의 두 해상도 모두 정수배가 되고 비율 19:9도 맞는다 | 다른 기기면 `LOGICAL`과 CSS 배치를 다시 잡는다 |
| 빌드 없는 ES 모듈 | 빌드 도구가 없어 유지할 것이 적다. GitHub Pages에 그대로 올린다 | 파일이 많아져 첫 로딩이 느려지면 번들러를 들인다 |
| 자정 대신 설정으로 하루 끊기 | 밤중 수유가 날짜를 넘나든다. 임시값은 자정이다 | `day_start_hour` |
| 밤에 화면을 끄지 않고 거의 검게 | 앱이 살아 있어야 터치·음성을 바로 받는다 | |

## 14. 알려진 한계

- **오프라인에서 두 기기가 같은 수유를 넣으면 둘 다 들어간다.** 쌓인 기록은 `force`로 보내기 때문이다. 연결된 상태라면 확인을 묻는다.
- **오프라인 요약은 근사치다.** 마지막 요약 이후 다른 기기가 넣은 기록은 연결돼야 보인다.
- **"인터넷은 되는 척하는데 안 되는" Wi-Fi에서는** 저장이 10초(시간 초과) 늦게 끝난 뒤 쌓인다.
- **호출어는 기기 안에서 알아듣는다**(Vosk, 오프라인 됨). 켜 두는 동안 메모리를 600MB쯤 쓴다. 한 번 듣기(크롬 음성 인식)는 서버로 보내서 오프라인에서는 안 된다.
- **베이비타임 한국어 내보내기 형식은 짐작이다.** 실제 파일로 맞춰야 한다.
- **취소는 저장 직후 몇 초 동안만 할 수 있다.** 그 뒤에 고치려면 SQL에서 `deleted_at`을 찍는다. 화면에서 고치는 기능은 2단계 후보다.

## 15. 문제 해결

| 증상 | 볼 곳 |
| --- | --- |
| 로그인하자마자 로그인 창에 "이 계정은 가족 명단에 없어요" | `care_family`에 그 사용자 id가 있는지 본다 |
| 계속 "연결 안 됨" | Supabase 프로젝트가 일시정지됐는지, `config.js`의 주소를 본다. 개발자 도구 Network에서 `rpc/care_summary` 응답도 본다 |
| "대기 n건"이 줄지 않음 | 로그인이 풀렸는지 본다(풀렸으면 로그인 창이 뜬다). 서버가 거절한 기록은 콘솔에 `dropped`로 남는다 |
| 고친 화면이 안 보임 | 한 번 새로 고친다. 그래도 안 되면 `sw.js`의 `VERSION`을 올렸는지 본다 |
| 글자나 그림이 흐림 | 기기 해상도가 380×180의 정수배가 아닌 경우다. 개발자 도구에서 `#stage`의 zoom을 본다 |
| 마이크가 안 됨 | 크롬 사이트 설정에서 마이크를 허용한다. 홈 화면 앱에서도 권한이 유지되는지 본다 |
| 화면이 꺼짐 | 크롬이 Wake Lock을 지원하는지, 절전 모드가 켜져 있는지 본다 |
| 하루 합계가 이상함 | `care_settings.day_start_hour`와 서버 시간대 계산(4.4)을 본다 |
