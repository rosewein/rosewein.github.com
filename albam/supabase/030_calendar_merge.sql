-- 030: 알밤보드 일정과 아이폰 캘린더 일정이 같은 일이면 한 줄로 (029 다음에 실행. 여러 번 실행해도 안전)
--
-- 알밤보드에 "예방접종"(맞을 백신 목록)을 넣어 두고 아이폰 캘린더에도 "세훈이 6개월 접종 09:00"을 적어 두면 같은 날 두 줄이 나왔다.
-- 둘 다 필요한 것을 갖고 있다: 알밤보드 쪽은 백신 목록(접종표·[맞았어요]), 아이폰 쪽은 시간.
--   - 같은 날이고 같은 종류(접종끼리, 검진끼리)면 같은 일로 본다. 종류는 care_event_topic 이 제목에서 읽는다.
--   - 알밤보드 줄만 남긴다. 시간·장소가 비어 있으면 아이폰 캘린더 것을 빌려 보여 준다(저장하지는 않는다).
--   - 여러 날짜리 캘린더 일정은 합치지 않는다.
-- 어느 쪽 데이터도 건드리지 않는다: care_upcoming() · care_appointments() 가 돌려주는 것만 달라진다.

-- 일정의 종류: '접종' / '검진' / null(그 밖). 알밤보드의 kind 가 vaccine 이면 제목과 상관없이 접종
create or replace function public.care_event_topic(p_title text, p_kind text default null)
returns text
language sql immutable
set search_path = ''
as $$
  select case when p_kind = 'vaccine' or p_title ~ '접종' then '접종' when p_title ~ '검진' then '검진' end;
$$;

-- 앞으로의 일정을 한데: 합쳐진 캘린더 일정은 빠지고, 알밤보드 일정은 빈 시간·장소를 빌린다. p_from 은 알밤보드 일정을 어디부터 볼지
create or replace function public.care_merged_appointments(p_from date, p_today date)
returns table (id text, on_date date, end_date date, at_time time, kind text, title text, place text, items text[], note text, source text, calendar text)
language sql stable security definer
set search_path = ''
as $$
  with cal as (
    select e.id, e.on_date, e.end_date, e.at_time, e.title, e.place, e.note, c.name as calendar, public.care_event_topic(e.title) as topic
    from public.care_calendar_events e join public.care_calendars c on c.id = e.calendar_id
    where c.deleted_at is null and coalesce(e.end_date, e.on_date) >= p_today
  ), board as (
    select b.*, public.care_event_topic(b.title, b.kind) as topic
    from public.care_appointments b
    where b.deleted_at is null and b.on_date >= p_from
  )
  select b.id::text, b.on_date, null::date,
         coalesce(b.at_time, (select min(k.at_time) from cal k where k.on_date = b.on_date and k.end_date is null and k.topic = b.topic)),
         b.kind, b.title,
         coalesce(nullif(b.place, ''), (select min(nullif(k.place, '')) from cal k where k.on_date = b.on_date and k.end_date is null and k.topic = b.topic)),
         b.items, b.note, 'board', null::text
  from board b
  union all
  select 'cal:' || k.id, k.on_date, k.end_date, k.at_time, case when k.topic = '접종' then 'vaccine' else 'appointment' end, k.title, k.place, '{}'::text[], k.note, 'calendar', k.calendar
  from cal k
  where not (k.end_date is null and k.topic is not null
             and exists (select 1 from board b where b.on_date = k.on_date and b.topic = k.topic));
$$;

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
    from (select * from public.care_merged_appointments(v_today, v_today) u
          order by u.on_date, u.at_time nulls last, u.title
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
      select * from public.care_merged_appointments(v_today - least(greatest(coalesce(p_past_days, 14), 0), 365), v_today) u where u.source = 'board'
      union all
      select * from (
        select * from public.care_merged_appointments(v_today - least(greatest(coalesce(p_past_days, 14), 0), 365), v_today) u where u.source = 'calendar'
        order by u.on_date, u.at_time nulls last
        limit 200) k
    ) a
  );
end;
$$;

-- 안쪽 함수는 가족 확인이 없다: 위 두 함수만 부른다
revoke all on function public.care_merged_appointments(date, date) from public, anon, authenticated;
revoke all on function public.care_event_topic(text, text) from public, anon;
grant execute on function public.care_event_topic(text, text) to authenticated;
