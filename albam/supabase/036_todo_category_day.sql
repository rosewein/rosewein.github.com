-- 036: 할 일 분류(육아·집안일·업무·개인·식사)와 '오늘 한눈에' 화면용 함수
--   care_todos.category        baby | house | work | me | meal | null(분류 없음)
--   care__save_todo            p.category 를 받는다(빈 값이면 분류 없음)
--   care__todos()              category, today_count(오늘 끝낸 횟수, 되돌린 것 빼고)를 더 돌려준다
--   care_todo_day(p_day)       그날 끝낸 기록(되돌린 것 빼고) 목록: 시각·제목·분류. 보드의 '오늘 한눈에' 막대가 쓴다
-- 보드가 쓰는 함수(care_set_todo·care_todos)와 커넥터 함수는 이름·인자가 그대로라 다른 곳은 바꾸지 않아도 된다.

alter table public.care_todos add column if not exists category text;
alter table public.care_todos drop constraint if exists care_todos_category_check;
alter table public.care_todos add constraint care_todos_category_check
  check (category is null or category in ('baby', 'house', 'work', 'me', 'meal'));

create or replace function public.care__save_todo(p jsonb, p_source text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_today  date := (now() at time zone 'Asia/Seoul')::date;
  v_id     uuid := coalesce(nullif(p ->> 'id', '')::uuid, gen_random_uuid());
  v_title  text := regexp_replace(trim(coalesce(p ->> 'title', '')), '\s+', ' ', 'g');
  v_repeat text := nullif(p ->> 'repeat', '');
  v_due    date := nullif(p ->> 'due_date', '')::date;
  v_every  int := nullif(p ->> 'repeat_every', '')::int;
  v_cat    text := nullif(p ->> 'category', '');
  v_days   smallint[] := coalesce((select array_agg(distinct x::smallint order by x::smallint)
                                   from jsonb_array_elements_text(case when jsonb_typeof(p -> 'repeat_days') = 'array' then p -> 'repeat_days' else '[]'::jsonb end) x), '{}');
begin
  if length(v_title) not between 1 and 60 or (v_repeat is not null and v_repeat not in ('daily', 'weekly', 'every', 'monthly')) then
    raise exception 'bad_todo' using errcode = '22023';
  end if;
  if v_cat is not null and v_cat not in ('baby', 'house', 'work', 'me', 'meal') then
    raise exception 'bad_todo' using errcode = '22023';
  end if;
  if v_repeat = 'weekly' and (cardinality(v_days) = 0 or not v_days <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]) then
    raise exception 'bad_todo' using errcode = '22023';
  end if;
  if v_repeat = 'every' and (v_every is null or v_every not between 2 and 365) then
    raise exception 'bad_todo' using errcode = '22023';
  end if;
  if v_repeat = 'monthly' then
    if cardinality(v_days) = 0 then v_days := array[extract(day from coalesce(v_due, v_today))::smallint]; end if;
    if cardinality(v_days) <> 1 or v_days[1] not between 1 and 31 then
      raise exception 'bad_todo' using errcode = '22023';
    end if;
  end if;
  if v_repeat is distinct from 'weekly' and v_repeat is distinct from 'monthly' then v_days := '{}'; end if;
  if v_repeat is distinct from 'every' then v_every := null; end if;
  if v_repeat is not null and v_due is null then
    v_due := case when v_repeat in ('daily', 'every') then v_today else public.care_todo_next(v_repeat, v_days, v_every, v_today - 1) end;
  end if;
  insert into public.care_todos (id, title, note, due_date, repeat, repeat_days, repeat_every, source, category)
  values (v_id, v_title, nullif(trim(p ->> 'note'), ''), v_due, v_repeat, v_days, v_every, p_source, v_cat)
  on conflict (id) do update
    set title = excluded.title, note = excluded.note, due_date = excluded.due_date, repeat = excluded.repeat,
        repeat_days = excluded.repeat_days, repeat_every = excluded.repeat_every, deleted_at = null,
        -- 분류 칸을 아예 안 보낸 저장(예: 예전 화면)은 분류를 그대로 둔다
        category = case when p ? 'category' then excluded.category else public.care_todos.category end;
  return jsonb_build_object('status', 'saved', 'id', v_id, 'title', v_title, 'due_date', v_due);
end;
$function$;

create or replace function public.care__todos()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  return jsonb_build_object('today', v_today, 'todos', (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', t.id, 'title', t.title, 'note', t.note, 'due_date', t.due_date, 'repeat', t.repeat,
             'repeat_days', to_jsonb(t.repeat_days), 'repeat_every', t.repeat_every, 'done_at', t.done_at,
             'done_today', coalesce((t.done_at at time zone 'Asia/Seoul')::date = v_today, false),
             'today_count', (select count(*) from public.care_todo_log l
                             where l.todo_id = t.id and l.undone_at is null
                               and (l.done_at at time zone 'Asia/Seoul')::date = v_today),
             'days_left', t.due_date - v_today, 'category', t.category,
             'source', t.source, 'by', f.name)
             order by t.due_date nulls last, t.created_at), '[]'::jsonb)
    from public.care_todos t
    left join public.care_family f on f.user_id = t.created_by
    where t.deleted_at is null
      and (t.repeat is not null or t.done_at is null or t.done_at > now() - interval '7 days')
  ));
end;
$function$;

create or replace function public.care_todo_day(p_day date default null)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_day date := coalesce(p_day, (now() at time zone 'Asia/Seoul')::date);
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  return jsonb_build_object('day', v_day, 'done', (
    select coalesce(jsonb_agg(jsonb_build_object('at', l.done_at, 'todo_id', t.id, 'title', t.title,
                                                 'category', t.category, 'repeat', t.repeat, 'note', l.note)
                              order by l.done_at), '[]'::jsonb)
    from public.care_todo_log l
    join public.care_todos t on t.id = l.todo_id
    where l.undone_at is null and t.deleted_at is null
      and (l.done_at at time zone 'Asia/Seoul')::date = v_day
  ));
end;
$function$;

revoke all on function public.care__save_todo(jsonb, text) from public, anon, authenticated;
revoke all on function public.care__todos() from public, anon, authenticated;
revoke all on function public.care_todo_day(date) from public, anon;
grant execute on function public.care_todo_day(date) to authenticated;
