# 새 기록 알림 (웹 푸시)

수유·기저귀·잠이 들어오면(잠은 깰 때도) 폰으로 알림이 온다(2026-12-08). 알밤보드를 열어 두지 않아도 오고, 폰이 잠겨 있으면 워치로 넘어간다.

- 받는 기기: 폰 화면(`/albam/m/`)의 **설정 → 알림 → [알림 켜기]**를 누른 기기
- 안 받는 기록: 그 기기에서 직접 넣은 기록, 수유·기저귀·잠이 아닌 종류, 저장하고 바로 [취소]한 기록
- 알림은 기록하고 8초쯤 뒤에 온다(저장 직후 취소를 기다린다)
- 아이폰은 가끔 알림을 늦게 전한다(2026-12-08 에 6분 늦게 온 적이 있다). 그래서 급한 알림으로 보내고(Urgency high), 10분 안에 못 전한 알림은 버린다(TTL 600)
- 뜨는 말: `수유 200ml` / `21:32 · 거실 화면`, `기저귀 소변` / `21:40 · 워치`, `잠들었어요` / `21:55 · 폰`, `깼어요` / `23:05 · 잠 1시간 10분`

2026-12-08 이지 아이폰에서 시험 알림과 실제 기록 알림이 오는 것을 확인했다. 안드로이드는 아직 확인하지 않았다.
아이폰을 쓰는 중에는 알림이 폰에만 뜨고, 폰이 잠겨 있을 때 워치로 넘어간다(애플의 규칙). 워치로 넘어오는 것도 같은 날 확인했다.

## 켜기

| 기기 | 하는 법 |
| --- | --- |
| 아이폰 (iOS 16.4 이상) | 사파리 탭에서는 안 된다. **홈 화면에 추가한 알밤보드 아이콘**으로 열어 설정 → [알림 켜기] → 허용 |
| 안드로이드 크롬 | 설정 → [알림 켜기] → 허용 |

켜면 곧 "알림이 켜졌어요" 시험 알림이 온다. [시험 알림]으로 다시 보낼 수 있다. 끄려면 [끄기]. 로그아웃하면 같이 꺼진다.
밤에 조용히 하려면 폰의 집중 모드를 쓴다(알밤보드에는 시간대 설정이 없다).

## 구조

```
기록 넣기(화면·보드·워치)
  └▶ care_events 트리거 care_push_notify()                          supabase/024_push.sql
       └▶ pg_net 으로 Edge Function care-push 를 부름(기록 id 만)    supabase/functions/care-push/index.ts
            ├ 8초 기다림(저장 직후 [취소])
            ├ care_push_job(): 문구, 받을 구독, 서버 열쇠
            ├ 구독마다 웹 푸시(암호화 RFC 8291, VAPID RFC 8292)       supabase/functions/care-push/webpush.js
            └ care_push_done(): 결과 적기, 없어진 구독(404·410) 지우기
폰: 서비스 워커(sw.js 의 push)가 알림을 띄운다. 누르면 폰 화면이 열린다       m/push.js(켜기·끄기)
```

- **이 기기가 넣은 기록 가리기**: 가족이 같은 계정을 여러 기기에서 쓰기 때문에 계정이 아니라 로그인 세션(JWT 의 `session_id`)으로 가린다. 구독에 세션을 적어 두고, 기록을 넣은 요청의 세션과 같으면 뺀다. 워치는 로그인이 없어 모든 기기에 간다. 화면을 열 때마다 구독을 다시 알려 세션을 맞춘다(`push.sync()`).
- **암호와 열쇠**: 트리거와 함수 사이의 암호(`secret`)는 DB 가 만들어 `care_push_config` 에만 있다. 푸시 서버 열쇠(VAPID)는 함수가 처음 돌 때 만들어 같은 표에 넣는다. 둘 다 화면에서는 못 읽고 저장소에도 없다.
- **알림 때문에 기록이 막히지 않는다**: 트리거는 오류를 삼키고, 구독이 하나도 없으면 함수를 부르지 않는다.

## 설치 (한 번, 2026-12-08 에 했다)

1. SQL Editor 에 [`supabase/024_push.sql`](../supabase/024_push.sql) 실행(확장 `pg_net` 을 켠다).
2. Edge Function 올리기: `supabase/functions/care-push` 의 `index.ts`·`webpush.js`, **JWT 확인(verify_jwt) 끔**.
   ```sh
   supabase functions deploy care-push --no-verify-jwt
   ```
3. 프로젝트를 옮기면 `care_push_config` 의 `function_url`, `api_key` 를 고친다(024 맨 위 설명).

## 안 올 때

```sql
-- 구독: 기기마다 한 줄. last_status 201 이면 푸시 서버가 받았다
select label, split_part(endpoint, '/', 3) as push_server, session_id is not null as has_session, seen_at, last_sent_at, last_status from public.care_push_subs;
-- 함수를 부른 결과(최근 6시간): 202 면 받음, 403 이면 암호가 안 맞음
select id, status_code, left(content, 100), error_msg, created from net._http_response order by id desc limit 10;
```

| 증상 | 볼 것 |
| --- | --- |
| [알림 켜기]가 안 보임 | 아이폰이면 홈 화면 아이콘으로 열었는지. 폰 설정에서 알밤보드 알림이 막혀 있지 않은지 |
| 켰는데 시험 알림이 안 옴 | 위 첫 질의에 줄이 있는지, `last_status` 가 201 인지. 폰의 집중 모드 |
| 내가 넣은 기록도 옴 | 그 기기의 `has_session` 이 false 면 화면을 한 번 열었다 닫는다 |
| 한동안 오다가 안 옴 | 구독이 지워졌을 수 있다(푸시 서버가 404·410 을 주면 지운다). [알림 켜기]를 다시 누른다 |

## 할 일 알림 (아침 8시)

기한이 다가온 할 일을 하루 한 번 알린다([`supabase/040_todo_reminder.sql`](../supabase/040_todo_reminder.sql)). 위의 [알림 켜기]를 한 기기로 간다.

- 매일 08:00(한국)에 예약 실행(pg_cron)이 `care_todo_reminder()` 를 부르고, 그것이 Edge Function `care-push` 를 `op=todos` 로 부른다. 문구는 함수가 `care_push_todo_job` 으로 받아 간다.
- 알리는 것: 안 끝낸 할 일 가운데 기한이 내일까지인 것(밀린 것·오늘·내일). 한 번짜리는 모두, 되풀이는 드문 것(며칠마다·매달)만. 매일·요일 되풀이와 기한 없는 할 일은 뺀다.
- 알릴 것이 없는 날은 보내지 않는다. 폰이 꺼져 있었으면 6시간 안에 켜질 때 온다.
- 문구: `할 일 · 밀린 것 1 · 오늘 2 · 내일 1` / `밀린 것: 분유통 세척 / 오늘: … / 내일: …`

시각 바꾸기(UTC 로 쓴다. 한국 8시 = 23시 UTC): `select cron.schedule('care-todo-reminder', '0 23 * * *', 'select public.care_todo_reminder()');`
끄기: `select cron.unschedule('care-todo-reminder');`
지금 한 번 보내 보기(SQL Editor): `select public.care_todo_reminder();`

