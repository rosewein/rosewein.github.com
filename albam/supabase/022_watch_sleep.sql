-- 알밤보드 022: 워치에서 잠 기록 넣기
--
-- 021 다음에 실행한다(여러 번 실행해도 안전).
-- 애를 재우러 들어갈 때 폰 없이 애플워치의 단축어로 [잠들었어요]·[깼어요]를 누른다(docs/WATCH.md).
-- 워치는 로그인하지 않고 "워치 열쇠"를 보낸다. 열쇠로는 잠 시작·끝 넣기만 된다(읽기·고치기·지우기·다른 종류는 못 한다).
--   - care_watch_keys            : 열쇠 표. 열쇠 자체는 두지 않고 sha256 만 둔다. 화면(anon·authenticated)에서는 못 읽는다
--   - care_watch_key_new(name)   : 열쇠 만들기. SQL Editor 에서만 부른다. 열쇠는 이때 한 번만 보인다
--       select public.care_watch_key_new('이지 워치');
--   - 열쇠 없애기(워치를 잃어버렸을 때)
--       update public.care_watch_keys set revoked_at = now() where name = '이지 워치';
--   - care_watch_sleep(p_key, p_action) : 워치가 부른다(로그인 없이). p_action 은 sleep(잠들었어요) / wake(깼어요) / toggle(자는 중이면 깼어요, 아니면 잠들었어요)
--       돌려줌 {"status": …, "message": "잠들었어요 21:32"}. 단축어는 message 를 워치에 띄운다
--       status: saved(넣음) / already(이미 자는 중이거나, 깼어요인데 자는 중이 아님. 아무것도 안 넣음) / denied(열쇠가 틀리거나 없앤 열쇠)
--     시각은 서버의 지금이다. 기록의 source 는 watch.

create table if not exists public.care_watch_keys (
  id           uuid primary key default gen_random_uuid(),
  name         text not null unique,          -- 이지 워치
  key_hash     text not null unique,          -- 열쇠의 sha256(16진수)
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz                    -- 값이 있으면 못 쓰는 열쇠
);

alter table public.care_watch_keys enable row level security;
revoke all on public.care_watch_keys from anon, authenticated;

create or replace function public.care_watch_key_new(p_name text)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_key text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if coalesce(btrim(p_name), '') = '' then
    raise exception 'bad_name' using errcode = '22023';
  end if;
  insert into public.care_watch_keys (name, key_hash)
  values (btrim(p_name), encode(sha256(convert_to(v_key, 'UTF8')), 'hex'));
  return v_key;
end;
$$;

create or replace function public.care_watch_sleep(p_key text, p_action text default 'sleep')
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  tz      constant text := 'Asia/Seoul';
  v_now   timestamptz := now();
  v_key   uuid;
  v_last  public.care_events;
  v_open  boolean;
  v_act   text := coalesce(nullif(p_action, ''), 'sleep');
  v_id    uuid;
  v_min   int;
begin
  if v_act not in ('sleep', 'wake', 'toggle') then
    raise exception 'bad_action' using errcode = '22023';
  end if;

  update public.care_watch_keys k set last_used_at = v_now
  where k.key_hash = encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex') and k.revoked_at is null
  returning k.id into v_key;
  if v_key is null then
    return jsonb_build_object('status', 'denied', 'message', '열쇠가 맞지 않아요');
  end if;

  -- 자는 중 = 가장 최근 잠에 끝이 없음(요약의 last_sleep 과 같은 규칙)
  select e.* into v_last
  from public.care_events e
  where e.kind = 'sleep' and e.deleted_at is null
  order by e.occurred_at desc limit 1;
  v_open := found and v_last.ended_at is null;

  if v_act = 'toggle' then
    v_act := case when v_open then 'wake' else 'sleep' end;
  end if;

  if v_act = 'sleep' then
    if v_open then
      return jsonb_build_object('status', 'already', 'id', v_last.id,
        'message', '이미 자는 중 ' || to_char(v_last.occurred_at at time zone tz, 'HH24:MI') || '~');
    end if;
    insert into public.care_events (kind, occurred_at, detail, source, recorded_by)
    values ('sleep', v_now, '{}'::jsonb, 'watch', null)
    returning id into v_id;
    return jsonb_build_object('status', 'saved', 'id', v_id,
      'message', '잠들었어요 ' || to_char(v_now at time zone tz, 'HH24:MI'));
  end if;

  -- wake
  if not v_open then
    return jsonb_build_object('status', 'already', 'message', '자는 중이 아니에요');
  end if;
  update public.care_events set ended_at = v_now where id = v_last.id;
  v_min := greatest(0, round(extract(epoch from v_now - v_last.occurred_at) / 60))::int;
  return jsonb_build_object('status', 'saved', 'id', v_last.id,
    'message', '깼어요 ' || to_char(v_now at time zone tz, 'HH24:MI') || ' · 잠 '
               || case when v_min >= 60 then (v_min / 60) || '시간 ' else '' end || (v_min % 60) || '분');
end;
$$;

-- 열쇠 만들기는 SQL Editor(postgres)만, 잠 넣기는 로그인 없이도
revoke all on function public.care_watch_key_new(text)     from public, anon, authenticated;
revoke all on function public.care_watch_sleep(text, text) from public;
grant execute on function public.care_watch_sleep(text, text) to anon, authenticated;
