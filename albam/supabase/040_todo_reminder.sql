-- 040: 기한이 다가온 할 일 알림(아침 8시에 한 번) (039 다음에 실행. 여러 번 실행해도 안전)
--
-- 새 기록 알림(024)은 기록이 들어올 때만 나간다. 할 일의 기한은 아무도 앱을 안 열어도 알려야 해서, 예약 실행(pg_cron)으로 하루 한 번 부른다.
--
--   매일 08:00(한국) pg_cron ─▶ care_todo_reminder() ─▶ pg_net 으로 Edge Function care-push 를 부름(op = todos)
--                                                        └▶ care_push_todo_job() 으로 문구·구독·열쇠를 받음 ─▶ 구독마다 웹 푸시
--
--   알리는 것: 안 끝낸 할 일 가운데 기한이 내일까지인 것(밀린 것·오늘·내일)
--     - 한 번짜리는 모두, 되풀이는 드문 것만(며칠마다 · 매달). 매일·요일 되풀이는 뺀다: 날마다 같은 알림이 오면 안 보게 된다
--     - 알릴 것이 없는 날은 보내지 않는다
--   문구:  밀린 것 1 · 오늘 2 · 내일 1
--          밀린 것: 분유통 세척 / 오늘: 이유식 제조 테스트, 분유 주문 / 내일: 앱솔루트 2단계 구입
--
-- 시각을 바꾸려면(시각은 UTC 로 쓴다. 한국 8시 = 23시 UTC):
--   select cron.schedule('care-todo-reminder', '0 23 * * *', 'select public.care_todo_reminder()');
-- 끄려면: select cron.unschedule('care-todo-reminder');

-- 알림 한 건: 024 의 care_push_job 과 같은 모양 {"title", "body", "tag", "subs", "vapid"} / {"skip": "nothing"} / {"denied": true}
create or replace function public.care_push_todo_job(p_secret text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_title text;
  v_body  text;
  v_subs  jsonb;
  v_vapid jsonb;
begin
  if not public.care_push_secret_ok(p_secret) then
    return jsonb_build_object('denied', true);
  end if;
  with due as (
    select t.title, t.due_date, t.created_at,
           case when t.due_date < v_today then 1 when t.due_date = v_today then 2 else 3 end as bucket
    from public.care_todos t
    where t.deleted_at is null and t.due_date <= v_today + 1
      and ((t.repeat is null and t.done_at is null) or t.repeat in ('every', 'monthly'))
  ), grouped as (
    select d.bucket, case d.bucket when 1 then '밀린 것' when 2 then '오늘' else '내일' end as label,
           count(*) as n, string_agg(d.title, ', ' order by d.due_date, d.created_at) as titles
    from due d group by d.bucket
  )
  select string_agg(g.label || ' ' || g.n, ' · ' order by g.bucket), string_agg(g.label || ': ' || g.titles, ' / ' order by g.bucket)
    into v_title, v_body
  from grouped g;
  if v_title is null then
    return jsonb_build_object('skip', 'nothing');
  end if;

  if public.care_push_cfg('vapid_private') is not null then
    v_vapid := jsonb_build_object('publicKey', public.care_push_cfg('vapid_public'),
                                  'privateJwk', public.care_push_cfg('vapid_private'),
                                  'subject', public.care_push_cfg('vapid_subject'));
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
    into v_subs from public.care_push_subs s;
  return jsonb_build_object('title', '할 일 · ' || v_title, 'body', left(v_body, 300), 'tag', 'todos-' || v_today,
                            'subs', v_subs, 'vapid', v_vapid);
end;
$$;

-- 예약 실행이 부른다: 알림을 켠 기기가 있으면 Edge Function 을 부른다(문구는 함수가 care_push_todo_job 으로 받아 간다)
create or replace function public.care_todo_reminder()
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_url text := public.care_push_cfg('function_url');
begin
  if not exists (select 1 from public.care_push_subs) then
    return jsonb_build_object('status', 'no_subs');
  end if;
  if v_url is null or to_regnamespace('net') is null then
    return jsonb_build_object('status', 'unavailable');
  end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3)'
    using v_url, jsonb_build_object('op', 'todos', 'apikey', public.care_push_cfg('api_key')),
          jsonb_build_object('Content-Type', 'application/json', 'x-care-secret', public.care_push_cfg('secret'));
  return jsonb_build_object('status', 'sent');
end;
$$;

revoke all on function public.care_push_todo_job(text) from public;
grant execute on function public.care_push_todo_job(text) to anon, authenticated;
revoke all on function public.care_todo_reminder() from public, anon, authenticated;

-- 예약: 매일 23:00 UTC = 08:00 한국. pg_cron 을 못 켜면 알림만 안 간다(같은 이름으로 다시 걸면 고쳐진다)
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('care-todo-reminder', '0 23 * * *', 'select public.care_todo_reminder()');
exception when others then
  raise notice 'pg_cron 을 켜지 못했다. 할 일 알림은 보내지 않는다: %', sqlerrm;
end $$;
