-- 알밤보드 029: 아이폰 캘린더 일정 가져오기(공개 캘린더 주소)
--
-- 028 다음에 실행한다(여러 번 실행해도 안전). 설정은 docs/CALENDAR.md.
--   아이폰 캘린더에서 '공개 캘린더'로 켠 캘린더의 주소(webcal://…)를 넣어 두면,
--   Edge Function care-calendar 가 그 주소를 읽어 앞으로 반년 치 일정을 care_calendar_events 에 옮겨 둔다.
--   알밤보드에서는 보기만 한다(고치고 지우는 건 아이폰 캘린더에서).
--
--   - care_calendars : 연결한 캘린더(이름, 주소). 주소를 아는 사람은 그 캘린더를 볼 수 있어서 표는 아무도 직접 못 읽고 함수로만 다룬다
--   - care_calendar_events : 가져온 일정(사본). 가져올 때마다 그 캘린더 것을 통째로 바꾼다. 원본이 아니라서 여기서는 지운다
--   - care_calendars() : [{id, name, host, synced_at, error, count}] (주소는 주지 않고 어디 것인지만)
--   - care_set_calendar(p) : 연결·고치기 {id?, name, url?}. 고칠 때 url 을 비우면 주소는 그대로
--   - care_remove_calendar(id) : 연결 끊기(가져온 일정도 같이 사라진다)
--   - care_calendar_sources(force) · care_calendar_store(id, events, error) : Edge Function 이 로그인한 가족의 토큰으로 부른다
--       sources 는 가져온 지 15분이 지난 캘린더만 준다(force 면 전부)
--   - care_upcoming() · care_appointments() : 가져온 일정을 알밤보드 일정과 섞어 준다. 가져온 것은 id 가 'cal:…', source = 'calendar',
--       calendar = 캘린더 이름, 여러 날이면 end_date. 진행 중인 여러 날 일정도 끝나는 날까지 따라온다(days_left 는 음수)

create table if not exists public.care_calendars (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(name) between 1 and 30),
  url         text not null check (url ~ '^https://[^[:space:]]+$' and length(url) <= 1000),
  synced_at   timestamptz,
  error       text,
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid(),
  deleted_at  timestamptz
);
create table if not exists public.care_calendar_events (
  id          uuid primary key default gen_random_uuid(),
  calendar_id uuid not null references public.care_calendars (id),
  uid         text,
  on_date     date not null,
  end_date    date,
  at_time     time,
  title       text not null,
  place       text,
  note        text
);
create index if not exists care_calendar_events_date_idx on public.care_calendar_events (on_date);
create index if not exists care_calendar_events_calendar_idx on public.care_calendar_events (calendar_id);
alter table public.care_calendars enable row level security;
alter table public.care_calendar_events enable row level security;
revoke all on public.care_calendars, public.care_calendar_events from anon, authenticated;
grant select on public.care_calendar_events to authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'care_calendar_events' and policyname = 'care_calendar_events_read') then
    create policy care_calendar_events_read on public.care_calendar_events for select to authenticated using (public.care_is_family());
  end if;
end $$;

create or replace function public.care_calendars()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', c.id, 'name', c.name, 'host', substring(c.url from '^https://([^/:]+)'), 'synced_at', c.synced_at, 'error', c.error,
             'count', (select count(*) from public.care_calendar_events e where e.calendar_id = c.id))
             order by c.created_at), '[]'::jsonb)
    from public.care_calendars c
    where c.deleted_at is null
  );
end;
$$;

create or replace function public.care_set_calendar(p jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id   uuid := nullif(p ->> 'id', '')::uuid;
  v_name text := trim(coalesce(p ->> 'name', ''));
  -- 아이폰이 주는 주소는 webcal:// 로 시작한다. 같은 주소를 https 로 읽는다
  v_url  text := regexp_replace(trim(coalesce(p ->> 'url', '')), '^webcal://', 'https://', 'i');
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  if length(v_name) not between 1 and 30 or (v_url <> '' and (v_url !~ '^https://[^[:space:]]+$' or length(v_url) > 1000)) then
    raise exception 'bad_calendar' using errcode = '22023';
  end if;
  if v_id is not null and exists (select 1 from public.care_calendars where id = v_id and deleted_at is null) then
    -- 주소가 바뀌면 다음에 바로 다시 가져오게 하고, 앞 주소의 일정은 치운다
    if v_url <> '' and v_url <> (select url from public.care_calendars where id = v_id) then
      delete from public.care_calendar_events where calendar_id = v_id;
      update public.care_calendars set name = v_name, url = v_url, synced_at = null, error = null where id = v_id;
    else
      update public.care_calendars set name = v_name where id = v_id;
    end if;
    return jsonb_build_object('status', 'saved', 'id', v_id);
  end if;
  if v_url = '' then
    raise exception 'bad_calendar' using errcode = '22023';
  end if;
  insert into public.care_calendars (id, name, url) values (coalesce(v_id, gen_random_uuid()), v_name, v_url) returning id into v_id;
  return jsonb_build_object('status', 'saved', 'id', v_id);
end;
$$;

create or replace function public.care_remove_calendar(p_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  update public.care_calendars set deleted_at = now() where id = p_id and deleted_at is null;
  if not found then
    return jsonb_build_object('status', 'not_found', 'id', p_id);
  end if;
  delete from public.care_calendar_events where calendar_id = p_id;
  return jsonb_build_object('status', 'removed', 'id', p_id);
end;
$$;

create or replace function public.care_calendar_sources(p_force boolean default false)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'url', c.url) order by c.created_at), '[]'::jsonb)
    from public.care_calendars c
    where c.deleted_at is null and (coalesce(p_force, false) or c.synced_at is null or c.synced_at < now() - interval '15 minutes')
  );
end;
$$;

-- 가져온 결과를 넣는다. p_error 가 있으면 일정은 그대로 두고 까닭만 적는다(잠깐 안 읽힌 것으로 일정이 사라지지 않게)
create or replace function public.care_calendar_store(p_id uuid, p_events jsonb, p_error text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count int := 0;
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  if not exists (select 1 from public.care_calendars where id = p_id and deleted_at is null) then
    return jsonb_build_object('status', 'not_found', 'id', p_id);
  end if;
  if p_error is not null then
    update public.care_calendars set synced_at = now(), error = left(p_error, 200) where id = p_id;
    return jsonb_build_object('status', 'error', 'id', p_id);
  end if;
  if jsonb_typeof(p_events) is distinct from 'array' then
    raise exception 'bad_calendar' using errcode = '22023';
  end if;
  delete from public.care_calendar_events where calendar_id = p_id;
  insert into public.care_calendar_events (calendar_id, uid, on_date, end_date, at_time, title, place, note)
  select p_id, left(x ->> 'uid', 300), (x ->> 'on_date')::date,
         case when nullif(x ->> 'end_date', '')::date > (x ->> 'on_date')::date then (x ->> 'end_date')::date end,
         nullif(x ->> 'at_time', '')::time,
         left(coalesce(nullif(trim(x ->> 'title'), ''), '(제목 없음)'), 120), nullif(left(trim(x ->> 'place'), 120), ''), nullif(left(trim(x ->> 'note'), 300), '')
  from (select x from jsonb_array_elements(p_events) x limit 1000) t
  where nullif(x ->> 'on_date', '') is not null;
  get diagnostics v_count = row_count;
  update public.care_calendars set synced_at = now(), error = null where id = p_id;
  return jsonb_build_object('status', 'saved', 'id', p_id, 'count', v_count);
end;
$$;

-- 015·018 의 두 함수를 다시 만든다: 알밤보드 일정 + 가져온 캘린더 일정
create or replace function public.care_upcoming(p_limit int default 5)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', a.id, 'on_date', a.on_date, 'end_date', a.end_date, 'at_time', to_char(a.at_time, 'HH24:MI'), 'kind', a.kind, 'title', a.title,
             'place', a.place, 'items', to_jsonb(a.items), 'note', a.note, 'days_left', a.on_date - v_today, 'source', a.source, 'calendar', a.calendar)
             order by a.on_date, a.at_time nulls last, a.title), '[]'::jsonb)
    from (select * from (
            select b.id::text as id, b.on_date, null::date as end_date, b.at_time, b.kind, b.title, b.place, b.items, b.note, 'board' as source, null::text as calendar
            from public.care_appointments b
            where b.deleted_at is null and b.on_date >= v_today
            union all
            select 'cal:' || e.id, e.on_date, e.end_date, e.at_time, case when e.title ~ '접종' then 'vaccine' else 'appointment' end, e.title, e.place, '{}'::text[], e.note, 'calendar', c.name
            from public.care_calendar_events e join public.care_calendars c on c.id = e.calendar_id
            where c.deleted_at is null and coalesce(e.end_date, e.on_date) >= v_today
          ) u
          order by on_date, at_time nulls last, title
          limit least(greatest(coalesce(p_limit, 5), 1), 50)) a
  );
end;
$$;

create or replace function public.care_appointments(p_past_days int default 14)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  -- 지난 일정은 알밤보드 것만 남긴다(접종한 날 [맞았어요]를 잊었을 때를 위한 것이라). 가져온 일정은 200개까지
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', a.id, 'on_date', a.on_date, 'end_date', a.end_date, 'at_time', to_char(a.at_time, 'HH24:MI'), 'kind', a.kind, 'title', a.title,
             'place', a.place, 'items', to_jsonb(a.items), 'note', a.note, 'days_left', a.on_date - v_today, 'source', a.source, 'calendar', a.calendar)
             order by a.on_date, a.at_time nulls last, a.title), '[]'::jsonb)
    from (
      select b.id::text as id, b.on_date, null::date as end_date, b.at_time, b.kind, b.title, b.place, b.items, b.note, 'board' as source, null::text as calendar
      from public.care_appointments b
      where b.deleted_at is null and b.on_date >= v_today - least(greatest(coalesce(p_past_days, 14), 0), 365)
      union all
      select * from (
        select 'cal:' || e.id, e.on_date, e.end_date, e.at_time, case when e.title ~ '접종' then 'vaccine' else 'appointment' end, e.title, e.place, '{}'::text[], e.note, 'calendar', c.name
        from public.care_calendar_events e join public.care_calendars c on c.id = e.calendar_id
        where c.deleted_at is null and coalesce(e.end_date, e.on_date) >= v_today
        order by e.on_date, e.at_time nulls last
        limit 200) k
    ) a
  );
end;
$$;

revoke all on function public.care_calendars() from public, anon;
revoke all on function public.care_set_calendar(jsonb) from public, anon;
revoke all on function public.care_remove_calendar(uuid) from public, anon;
revoke all on function public.care_calendar_sources(boolean) from public, anon;
revoke all on function public.care_calendar_store(uuid, jsonb, text) from public, anon;
grant execute on function public.care_calendars() to authenticated;
grant execute on function public.care_set_calendar(jsonb) to authenticated;
grant execute on function public.care_remove_calendar(uuid) to authenticated;
grant execute on function public.care_calendar_sources(boolean) to authenticated;
grant execute on function public.care_calendar_store(uuid, jsonb, text) to authenticated;
