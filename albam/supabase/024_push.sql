-- 알밤보드 024: 새 기록 알림(웹 푸시)
--
-- 023 다음에 실행한다(여러 번 실행해도 안전). 그다음 Edge Function care-push 를 올린다(docs/PUSH.md).
-- 수유·기저귀·잠이 들어오면(잠은 깰 때도) 폰 화면(/albam/m/)에서 [알림 켜기]를 누른 기기로 알림이 간다.
--
--   기록 넣기 ─▶ 트리거 care_push_notify() ─▶ pg_net 으로 Edge Function care-push 를 부름(기록 id 만)
--                                              └▶ 8초 기다림(저장 직후 [취소]) ─▶ care_push_job() 으로 문구·구독·열쇠를 받음
--                                                 ─▶ 구독마다 웹 푸시 ─▶ care_push_done() 으로 결과(없어진 구독은 지움)
--
--   - care_push_subs    : 구독(기기 하나에 한 줄). 화면에서는 못 읽고 아래 함수로만 넣고 뺀다
--   - care_push_config  : 서버만 아는 값. secret(트리거↔함수 암호, 여기서 만들어져 밖으로 안 나간다), function_url,
--                         api_key(화면과 같은 공개 키), vapid_public·vapid_private(함수가 처음 돌 때 만들어 넣는다), vapid_subject
--   - 알림을 안 받는 기기: 그 기록을 넣은 기기. 가족이 같은 계정을 여러 기기에서 쓰므로 계정이 아니라
--     로그인 세션(JWT 의 session_id)으로 가린다. 워치·보드처럼 세션을 모르는 기록은 모든 기기에 간다
--   - 알림을 안 보내는 기록: 수유·기저귀·잠이 아닌 종류, 가져온 기록(source = import), 8초 안에 취소한 기록
--   - 알림 때문에 기록 저장이 막히지 않는다(트리거는 오류를 삼킨다. pg_net 이 없으면 아무것도 안 보낸다)
--
-- 프로젝트를 옮기면 function_url 과 api_key 를 고친다:
--   update public.care_push_config set value = 'https://<ref>.supabase.co/functions/v1/care-push' where key = 'function_url';

do $$
begin
  create extension if not exists pg_net;
exception when others then
  raise notice 'pg_net 을 켜지 못했다. 알림은 보내지 않는다: %', sqlerrm;
end $$;

create table if not exists public.care_push_subs (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null,
  session_id   text,                          -- 이 기기의 로그인 세션. 이 세션이 넣은 기록은 이 기기에 안 보낸다
  endpoint     text not null unique,          -- 브라우저가 준 푸시 주소
  p256dh       text not null,                 -- 받는 쪽 공개 열쇠(base64url)
  auth         text not null,                 -- 받는 쪽 인증 값(base64url)
  label        text,                          -- 아이폰, 안드로이드 …
  created_at   timestamptz not null default now(),
  seen_at      timestamptz not null default now(),   -- 화면이 마지막으로 구독을 다시 알린 때
  last_sent_at timestamptz,
  last_status  int                            -- 마지막으로 보냈을 때 푸시 서버의 HTTP 상태(201 이면 받음)
);

create table if not exists public.care_push_config (
  key   text primary key,
  value text not null
);

alter table public.care_push_subs   enable row level security;
alter table public.care_push_config enable row level security;
revoke all on public.care_push_subs, public.care_push_config from anon, authenticated;

insert into public.care_push_config (key, value) values
  ('secret',        replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')),
  ('function_url',  'https://dkeiwryjvussejrevigh.supabase.co/functions/v1/care-push'),
  ('api_key',       'sb_publishable_87W4Yg7J_a7vb9XnoSp4OA_OrX5krqY'),
  ('vapid_subject', 'https://rosewein.github.io/albam/')
on conflict (key) do nothing;

-- 서버만 아는 값 읽기(안에서만 쓴다)
create or replace function public.care_push_cfg(p_key text)
returns text
language sql stable security definer
set search_path = ''
as $$
  select c.value from public.care_push_config c where c.key = p_key;
$$;

-- 지금 요청의 로그인 세션(없으면 null)
create or replace function public.care_session_id()
returns text
language plpgsql stable
set search_path = ''
as $$
begin
  return nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id';
exception when others then
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 화면이 부르는 함수(가족만)
-- ---------------------------------------------------------------------------

-- 구독할 때 브라우저에 넘길 서버 공개 열쇠(applicationServerKey). 아직 없으면 null
create or replace function public.care_push_public_key()
returns text
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  return public.care_push_cfg('vapid_public');
end;
$$;

-- 구독 넣기(같은 주소면 고침). 화면을 열 때마다 다시 불러 세션을 맞춘다
--   입력 {"endpoint", "p256dh", "auth", "label"?}
create or replace function public.care_push_subscribe(p jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_endpoint text := p ->> 'endpoint';
  v_p256dh   text := p ->> 'p256dh';
  v_auth     text := p ->> 'auth';
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  if v_endpoint is null or v_endpoint !~ '^https://[^[:space:]]+$' or length(v_endpoint) not between 20 and 1000
     or v_p256dh is null or v_p256dh !~ '^[A-Za-z0-9_-]{80,100}$'
     or v_auth is null or v_auth !~ '^[A-Za-z0-9_-]{16,30}$' then
    raise exception 'bad_subscription' using errcode = '22023';
  end if;
  insert into public.care_push_subs (user_id, session_id, endpoint, p256dh, auth, label)
  values (auth.uid(), public.care_session_id(), v_endpoint, v_p256dh, v_auth, left(nullif(p ->> 'label', ''), 40))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, session_id = excluded.session_id, p256dh = excluded.p256dh, auth = excluded.auth,
        label = coalesce(excluded.label, public.care_push_subs.label), seen_at = now();
  return jsonb_build_object('status', 'saved');
end;
$$;

create or replace function public.care_push_unsubscribe(p_endpoint text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  delete from public.care_push_subs s where s.endpoint = p_endpoint;
  return jsonb_build_object('status', case when found then 'removed' else 'not_found' end);
end;
$$;

-- ---------------------------------------------------------------------------
-- 트리거: 기록이 들어오면 Edge Function 을 부른다
-- ---------------------------------------------------------------------------

create or replace function public.care_push_notify()
returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_op  text;
  v_url text;
begin
  if new.kind not in ('feed', 'diaper', 'sleep') or new.deleted_at is not null or new.source = 'import' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    v_op := 'new';
  elsif new.kind = 'sleep' and old.ended_at is null and new.ended_at is not null
        and new.ended_at > now() - interval '10 minutes' then
    v_op := 'wake';                                   -- 깼어요(지난 기록의 끝을 고친 것은 뺀다)
  else
    return new;
  end if;
  if not exists (select 1 from public.care_push_subs) or to_regnamespace('net') is null then
    return new;
  end if;
  v_url := public.care_push_cfg('function_url');
  if v_url is null then
    return new;
  end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3)'
    using v_url,
          jsonb_build_object('id', new.id, 'op', v_op, 'skip_session', public.care_session_id(), 'apikey', public.care_push_cfg('api_key')),
          jsonb_build_object('Content-Type', 'application/json', 'x-care-secret', public.care_push_cfg('secret'));
  return new;
exception when others then
  return new;                                          -- 알림 때문에 기록이 막히면 안 된다
end;
$$;

drop trigger if exists care_events_push_insert on public.care_events;
create trigger care_events_push_insert after insert on public.care_events
  for each row execute function public.care_push_notify();
drop trigger if exists care_events_push_wake on public.care_events;
create trigger care_events_push_wake after update of ended_at on public.care_events
  for each row execute function public.care_push_notify();

-- ---------------------------------------------------------------------------
-- Edge Function 이 부르는 함수. secret 을 아는 쪽만 된다(로그인 없이 부르므로 anon 에도 연다)
-- ---------------------------------------------------------------------------

create or replace function public.care_push_secret_ok(p_secret text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(length(p_secret) >= 32 and p_secret = public.care_push_cfg('secret'), false);
$$;

-- 알림 한 건에 필요한 것 모두: 문구, 받을 구독, 서버 열쇠
--   p_op: new(새 기록) / wake(깼어요) / check(secret 만 확인) / test(시험 알림. p_id 는 받을 구독의 id, 없으면 모두)
--   돌려줌 {"title", "body", "tag", "subs": [{endpoint, p256dh, auth}], "vapid": {publicKey, privateJwk, subject} | null}
--          {"skip": "…"} 보낼 것 없음 / {"denied": true} secret 이 틀림
create or replace function public.care_push_job(p_secret text, p_id uuid, p_op text, p_skip_session text default null)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  tz       constant text := 'Asia/Seoul';
  e        public.care_events;
  v_title  text;
  v_when   text;
  v_where  text;
  v_min    int;
  v_at     timestamptz;
  v_subs   jsonb;
  v_vapid  jsonb;
begin
  if not public.care_push_secret_ok(p_secret) then
    return jsonb_build_object('denied', true);
  end if;
  if p_op = 'check' then
    return jsonb_build_object('ok', true);
  end if;

  if public.care_push_cfg('vapid_private') is not null then
    v_vapid := jsonb_build_object('publicKey', public.care_push_cfg('vapid_public'),
                                  'privateJwk', public.care_push_cfg('vapid_private'),
                                  'subject', public.care_push_cfg('vapid_subject'));
  end if;

  if p_op = 'test' then
    select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
      into v_subs from public.care_push_subs s where p_id is null or s.id = p_id;
    return jsonb_build_object('title', '알림이 켜졌어요', 'body', '새 기록이 들어오면 여기로 알려 드려요', 'tag', 'test',
                              'subs', v_subs, 'vapid', v_vapid);
  end if;

  select * into e from public.care_events x where x.id = p_id;
  if not found or e.deleted_at is not null then
    return jsonb_build_object('skip', 'cancelled');
  end if;
  if p_op = 'wake' and e.ended_at is null then
    return jsonb_build_object('skip', 'undone');          -- 깼어요를 취소해 다시 자는 중
  end if;
  if p_op not in ('new', 'wake') or e.kind not in ('feed', 'diaper', 'sleep') then
    return jsonb_build_object('skip', 'not_notified');
  end if;

  v_at := case when p_op = 'wake' then e.ended_at else e.occurred_at end;
  v_when := case when (v_at at time zone tz)::date = (now() at time zone tz)::date then '' else to_char(v_at at time zone tz, 'FMMM/FMDD ') end
            || to_char(v_at at time zone tz, 'HH24:MI');
  v_min := case when e.ended_at is null then null else greatest(0, round(extract(epoch from e.ended_at - e.occurred_at) / 60))::int end;

  if p_op = 'wake' then
    v_title := '깼어요';
    v_where := '잠 ' || case when v_min >= 60 then (v_min / 60) || '시간 ' else '' end || (v_min % 60) || '분';
  else
    v_title := case e.kind
      when 'feed' then case when coalesce((e.detail ->> 'feeding')::boolean, false) and e.ended_at is null then '수유 시작' else '수유' end
                       || coalesce(' ' || e.amount_ml || 'ml', '')
      when 'diaper' then '기저귀 ' || case e.detail ->> 'type' when 'pee' then '소변' when 'poo' then '대변' when 'both' then '소변+대변' else '' end
      else case when e.ended_at is null then '잠들었어요'
                else '잠 ' || case when v_min >= 60 then (v_min / 60) || '시간 ' else '' end || (v_min % 60) || '분' end
    end;
    v_where := case when e.source like 'living_room%' then '거실 화면' when e.source = 'phone' then '폰' when e.source = 'watch' then '워치' else null end;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
    into v_subs
  from public.care_push_subs s
  where p_skip_session is null or s.session_id is distinct from p_skip_session;

  return jsonb_build_object('title', btrim(v_title), 'body', v_when || coalesce(' · ' || v_where, ''),
                            'tag', e.id::text || case when p_op = 'wake' then '-wake' else '' end,
                            'subs', v_subs, 'vapid', v_vapid);
end;
$$;

-- 서버 열쇠 넣기(한 번만. 이미 있으면 그대로 둔다)
create or replace function public.care_push_set_keys(p_secret text, p_public text, p_private text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not public.care_push_secret_ok(p_secret) then
    return jsonb_build_object('denied', true);
  end if;
  if p_public !~ '^[A-Za-z0-9_-]{80,100}$' or coalesce(length(p_private), 0) not between 50 and 1000 then
    raise exception 'bad_keys' using errcode = '22023';
  end if;
  if public.care_push_cfg('vapid_private') is null then
    insert into public.care_push_config (key, value) values ('vapid_public', p_public), ('vapid_private', p_private)
    on conflict (key) do nothing;
  end if;
  return jsonb_build_object('status', 'saved');
end;
$$;

-- 보낸 결과: [{"endpoint", "status"}]. 404·410 은 없어진 구독이라 지운다
create or replace function public.care_push_done(p_secret text, p_results jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_gone int;
begin
  if not public.care_push_secret_ok(p_secret) then
    return jsonb_build_object('denied', true);
  end if;
  delete from public.care_push_subs s
  using jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) r
  where s.endpoint = r ->> 'endpoint' and (r ->> 'status')::int in (404, 410);
  get diagnostics v_gone = row_count;
  update public.care_push_subs s
  set last_status = (r ->> 'status')::int, last_sent_at = now()
  from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) r
  where s.endpoint = r ->> 'endpoint';
  return jsonb_build_object('status', 'saved', 'removed', v_gone);
end;
$$;

-- 시험 알림: [알림 켜기] 직후 이 기기로 한 번 보낸다(가족만)
create or replace function public.care_push_test(p_endpoint text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id  uuid;
  v_url text := public.care_push_cfg('function_url');
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  select s.id into v_id from public.care_push_subs s where s.endpoint = p_endpoint;
  if v_id is null then
    return jsonb_build_object('status', 'not_found');
  end if;
  if v_url is null or to_regnamespace('net') is null then
    return jsonb_build_object('status', 'unavailable');
  end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3)'
    using v_url, jsonb_build_object('id', v_id, 'op', 'test', 'apikey', public.care_push_cfg('api_key')),
          jsonb_build_object('Content-Type', 'application/json', 'x-care-secret', public.care_push_cfg('secret'));
  return jsonb_build_object('status', 'sent');
end;
$$;

revoke all on function public.care_push_cfg(text)                      from public, anon, authenticated;
revoke all on function public.care_push_secret_ok(text)                from public, anon, authenticated;
revoke all on function public.care_push_notify()                       from public, anon, authenticated;
revoke all on function public.care_push_public_key()                   from public, anon;
revoke all on function public.care_push_subscribe(jsonb)               from public, anon;
revoke all on function public.care_push_unsubscribe(text)              from public, anon;
revoke all on function public.care_push_test(text)                     from public, anon;
revoke all on function public.care_push_job(text, uuid, text, text)    from public;
revoke all on function public.care_push_set_keys(text, text, text)     from public;
revoke all on function public.care_push_done(text, jsonb)              from public;
grant execute on function public.care_session_id()                     to anon, authenticated;
grant execute on function public.care_push_public_key()                to authenticated;
grant execute on function public.care_push_subscribe(jsonb)            to authenticated;
grant execute on function public.care_push_unsubscribe(text)           to authenticated;
grant execute on function public.care_push_test(text)                  to authenticated;
grant execute on function public.care_push_job(text, uuid, text, text) to anon, authenticated;
grant execute on function public.care_push_set_keys(text, text, text)  to anon, authenticated;
grant execute on function public.care_push_done(text, jsonb)           to anon, authenticated;
