-- 043: 이어지는 할 일 (042 다음에 실행. 여러 번 실행해도 안전)
--
-- 아기 빨래 → 건조기/널기 → 개기, 젖병 세척 → 젖병 소독 → 젖병 정리처럼, 앞 할 일을 끝내면 다음 할 일이 '오늘 할 일'로 뜬다.
--
--   care_todos.after_id   이 할 일의 앞 할 일. 있으면 '다음 단계' 할 일이다(날짜·되풀이 없이 앞 일을 끝낼 때마다 차례가 온다)
--   care_todos.ready_at   차례가 온 때(앞 할 일을 끝낸 때). 비어 있으면 기다리는 중
--
--   앞 할 일을 끝내면(○, +1, 커넥터 완료, 끝낸 일 남기기 모두) 기다리던 다음 단계의 ready_at 을 채운다.
--     - 이미 차례가 와 있으면 그대로 둔다(세척을 두 번 해도 소독은 한 줄)
--   다음 단계를 끝내면 ready_at 을 비우고, 그 뒤 단계의 차례를 연다. 다음 단계는 하루에 몇 번이든 끝낼 수 있다(횟수가 남는다)
--     - 차례가 오기 전에 끝내도 된다(앞 일을 건너뛴 것): 끝낸 기록만 남고 그 뒤 단계의 차례가 열린다
--   되돌리기(✓, [취소], 커넥터 undo)는 그 완료가 연 차례를 다시 닫는다(그사이 그 단계를 끝냈으면 그대로)
--   앞 할 일을 지우면 다음 단계는 차례가 다시 오지 않는다(보드의 '다음 차례'에 남아 있어 고치거나 지울 수 있다)
--
-- 바뀌는 함수: care__save_todo(after_id 받음), care__done_todo, care__again_todo, care__todos(after_id·ready_at·after_title),
--              care_agent_today·care_agent_find_todos·care_agent_log_done(다음 단계도 찾음), care_agent_add_todo·care_agent_update_todo(after_title)
-- 결과에 'next': 이번 완료로 차례가 온 다음 단계 제목들

alter table public.care_todos add column if not exists after_id uuid references public.care_todos (id);
alter table public.care_todos add column if not exists ready_at timestamptz;
alter table public.care_todo_log add column if not exists prev_ready_at timestamptz;
alter table public.care_todo_log add column if not exists readied uuid[] not null default '{}';

do $$
begin
  alter table public.care_todos add constraint care_todos_step_plain
    check (after_id is null or (after_id <> id and repeat is null and due_date is null));
exception when duplicate_object then null;
end $$;
create index if not exists care_todos_after_idx on public.care_todos (after_id) where after_id is not null and deleted_at is null;

-- 앞 할 일(p_id)을 끝냈을 때: 기다리던 다음 단계의 차례를 연다. 연 것들의 id
create or replace function public.care__ready_next(p_id uuid, p_at timestamptz)
returns uuid[]
language sql
security definer
set search_path = ''
as $$
  with opened as (
    update public.care_todos set ready_at = p_at
    where after_id = p_id and deleted_at is null and ready_at is null
    returning id
  )
  select coalesce(array_agg(id), '{}') from opened;
$$;

-- 차례를 연 다음 단계의 제목들(결과의 'next')
create or replace function public.care__titles(p_ids uuid[])
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(t.title order by t.created_at), '[]'::jsonb) from public.care_todos t where t.id = any(coalesce(p_ids, '{}'));
$$;

-- 앞 할 일 줄을 따라 올라가며 p_id 를 만나면 고리(자기 뒤를 앞으로 삼음)
create or replace function public.care__todo_loops(p_id uuid, p_after uuid)
returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_cur uuid := p_after;
  v_n   int := 0;
begin
  while v_cur is not null and v_n < 50 loop
    if v_cur = p_id then return true; end if;
    select after_id into v_cur from public.care_todos where id = v_cur;
    v_n := v_n + 1;
  end loop;
  return v_n >= 50;
end;
$$;

create or replace function public.care__save_todo(p jsonb, p_source text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
  v_old    public.care_todos;
  v_after  uuid;
begin
  select * into v_old from public.care_todos where id = v_id;
  -- 앞 할 일 칸을 아예 안 보낸 저장(예전 화면, 커넥터 고치기)은 그대로 둔다
  v_after := case when p ? 'after_id' then nullif(p ->> 'after_id', '')::uuid else v_old.after_id end;
  if v_after is not null then
    if v_after = v_id or not exists (select 1 from public.care_todos where id = v_after and deleted_at is null)
       or public.care__todo_loops(v_id, v_after) then
      raise exception 'bad_todo' using errcode = '22023';
    end if;
    -- 다음 단계는 날짜·되풀이 없이 앞 일을 끝낼 때마다 차례가 온다
    v_repeat := null; v_due := null; v_every := null; v_days := '{}';
  end if;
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
  insert into public.care_todos (id, title, note, due_date, repeat, repeat_days, repeat_every, source, category, after_id, ready_at)
  values (v_id, v_title, nullif(trim(p ->> 'note'), ''), v_due, v_repeat, v_days, v_every, p_source, v_cat, v_after, null)
  on conflict (id) do update
    set title = excluded.title, note = excluded.note, due_date = excluded.due_date, repeat = excluded.repeat,
        repeat_days = excluded.repeat_days, repeat_every = excluded.repeat_every, deleted_at = null,
        -- 분류 칸을 아예 안 보낸 저장(예: 예전 화면)은 분류를 그대로 둔다
        category = case when p ? 'category' then excluded.category else public.care_todos.category end,
        after_id = excluded.after_id,
        -- 앞 할 일이 바뀌면 차례는 처음부터(기다리는 중)
        ready_at = case when excluded.after_id is not distinct from public.care_todos.after_id then public.care_todos.ready_at end;
  return jsonb_build_object('status', 'saved', 'id', v_id, 'title', v_title, 'due_date', v_due, 'after_id', v_after);
end;
$$;

create or replace function public.care__done_todo(p_id uuid, p_done boolean, p_source text, p_note text, p_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_at    timestamptz := coalesce(p_at, now());
  v_day   date;
  v_todo  public.care_todos;
  v_log   public.care_todo_log;
  v_logid uuid;
  v_next  date;
  v_open  uuid[];
  v_bad   jsonb := public.care__check_done_at(p_at);
  v_note  text := nullif(left(trim(coalesce(p_note, '')), 200), '');
begin
  select * into v_todo from public.care_todos where id = p_id and deleted_at is null for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'id', p_id);
  end if;

  if not coalesce(p_done, true) then
    select * into v_log from public.care_todo_log where todo_id = p_id and undone_at is null order by logged_at desc, done_at desc limit 1;
    if not found then
      return jsonb_build_object('status', 'not_done', 'id', p_id);
    end if;
    update public.care_todo_log set undone_at = now() where id = v_log.id;
    update public.care_todos set due_date = v_log.prev_due, done_at = v_log.prev_done_at,
                                 ready_at = case when after_id is not null then v_log.prev_ready_at else ready_at end
      where id = p_id;
    -- 이 완료가 연 차례를 닫는다(그사이 그 단계를 끝냈으면 이미 닫혀 있다)
    update public.care_todos set ready_at = null where id = any(v_log.readied) and ready_at is not null;
    return jsonb_build_object('status', 'undone', 'id', p_id, 'due_date', v_log.prev_due);
  end if;

  if v_bad is not null then
    return v_bad || jsonb_build_object('id', p_id);
  end if;
  v_day := (v_at at time zone 'Asia/Seoul')::date;

  if v_todo.after_id is not null then
    -- 다음 단계: 몇 번이든 끝낼 수 있다. 끝내면 차례를 닫고 그 뒤 단계의 차례를 연다
    insert into public.care_todo_log (todo_id, done_at, prev_due, prev_done_at, prev_ready_at, source, note)
      values (p_id, v_at, null, v_todo.done_at, v_todo.ready_at, p_source, v_note) returning id into v_logid;
    update public.care_todos set done_at = greatest(coalesce(done_at, v_at), v_at), ready_at = null where id = p_id;
    v_open := public.care__ready_next(p_id, v_at);
    update public.care_todo_log set readied = v_open where id = v_logid;
    return jsonb_build_object('status', 'done', 'id', p_id, 'title', v_todo.title, 'done_at', v_at, 'next', public.care__titles(v_open));
  end if;

  if v_todo.repeat is null then
    if v_todo.done_at is not null then
      return jsonb_build_object('status', 'already', 'id', p_id, 'done_at', v_todo.done_at);
    end if;
    insert into public.care_todo_log (todo_id, done_at, prev_due, prev_done_at, source, note)
      values (p_id, v_at, v_todo.due_date, null, p_source, v_note) returning id into v_logid;
    update public.care_todos set done_at = v_at where id = p_id;
    v_open := public.care__ready_next(p_id, v_at);
    update public.care_todo_log set readied = v_open where id = v_logid;
    return jsonb_build_object('status', 'done', 'id', p_id, 'title', v_todo.title, 'done_at', v_at, 'next', public.care__titles(v_open));
  end if;

  if v_day >= v_today then
    -- 오늘(이전과 같은 규칙)
    if (v_todo.done_at at time zone 'Asia/Seoul')::date = v_today and v_todo.due_date > v_today then
      return jsonb_build_object('status', 'already', 'id', p_id, 'due_date', v_todo.due_date, 'done_at', v_todo.done_at);
    end if;
    v_next := public.care_todo_next(v_todo.repeat, v_todo.repeat_days, v_todo.repeat_every,
                                    case when v_todo.repeat = 'every' then v_today else greatest(v_today, v_todo.due_date) end);
  else
    -- 지난날: 그날이나 그 뒤에 끝낸 기록이 이미 있으면 겹친다
    if v_todo.done_at is not null and (v_todo.done_at at time zone 'Asia/Seoul')::date >= v_day then
      return jsonb_build_object('status', 'already', 'id', p_id, 'due_date', v_todo.due_date, 'done_at', v_todo.done_at);
    end if;
    if v_todo.repeat = 'every' then
      v_next := greatest(public.care_todo_next(v_todo.repeat, v_todo.repeat_days, v_todo.repeat_every, v_day), v_todo.due_date);
    elsif v_todo.due_date > v_day then
      -- 그날 몫의 기한이 아직 오지 않았다: 기록만 남기고 기한은 그대로
      v_next := v_todo.due_date;
    else
      v_next := public.care_todo_next(v_todo.repeat, v_todo.repeat_days, v_todo.repeat_every, v_day);
    end if;
  end if;
  insert into public.care_todo_log (todo_id, done_at, prev_due, prev_done_at, source, note)
    values (p_id, v_at, v_todo.due_date, v_todo.done_at, p_source, v_note) returning id into v_logid;
  update public.care_todos set done_at = greatest(coalesce(done_at, v_at), v_at), due_date = v_next where id = p_id;
  v_open := public.care__ready_next(p_id, v_at);
  update public.care_todo_log set readied = v_open where id = v_logid;
  return jsonb_build_object('status', 'done', 'id', p_id, 'title', v_todo.title, 'due_date', v_next, 'done_at', v_at, 'next', public.care__titles(v_open));
end;
$$;

-- 037 의 '한 번 더'에 다음 단계 차례 열기를 더한다. 다음 단계 할 일의 '한 번 더'는 보통 끝냄과 같다
create or replace function public.care__again_todo(p_id uuid, p_source text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_todo  public.care_todos;
  v_count int;
  v_logid uuid;
  v_open  uuid[];
  v_res   jsonb;
begin
  select * into v_todo from public.care_todos where id = p_id and deleted_at is null for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'id', p_id);
  end if;
  if v_todo.after_id is not null then
    v_res := public.care__done_todo(p_id, true, p_source, null, null);
  else
    if v_todo.repeat is null then
      return jsonb_build_object('status', 'not_repeat', 'id', p_id);
    end if;
    if v_todo.done_at is null or (v_todo.done_at at time zone 'Asia/Seoul')::date <> v_today or v_todo.due_date <= v_today then
      return jsonb_build_object('status', 'not_done_today', 'id', p_id);
    end if;
    insert into public.care_todo_log (todo_id, done_at, prev_due, prev_done_at, source)
      values (p_id, now(), v_todo.due_date, v_todo.done_at, p_source) returning id into v_logid;
    update public.care_todos set done_at = greatest(done_at, now()) where id = p_id;
    v_open := public.care__ready_next(p_id, now());
    update public.care_todo_log set readied = v_open where id = v_logid;
    v_res := jsonb_build_object('status', 'done', 'id', p_id, 'title', v_todo.title, 'due_date', v_todo.due_date, 'next', public.care__titles(v_open));
  end if;
  select count(*) into v_count from public.care_todo_log
    where todo_id = p_id and undone_at is null and (done_at at time zone 'Asia/Seoul')::date = v_today;
  return v_res || jsonb_build_object('count', v_count);
end;
$$;

create or replace function public.care__todos()
returns jsonb
language plpgsql
stable security definer
set search_path = ''
as $$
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
             'after_id', t.after_id, 'after_title', a.title, 'ready_at', t.ready_at,
             'source', t.source, 'by', f.name)
             order by t.due_date nulls last, t.created_at), '[]'::jsonb)
    from public.care_todos t
    left join public.care_family f on f.user_id = t.created_by
    left join public.care_todos a on a.id = t.after_id and a.deleted_at is null
    where t.deleted_at is null
      and (t.repeat is not null or t.after_id is not null or t.done_at is null or t.done_at > now() - interval '7 days')
  ));
end;
$$;

-- 커넥터: 오늘 할 일에는 차례가 온 다음 단계만(기다리는 것은 빼고)
create or replace function public.care_agent_today(p_days int default 1)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_last  date := v_today + greatest(least(coalesce(p_days, 1), 7), 1) - 1;
begin
  perform public.care_agent_require('read');
  return jsonb_build_object(
    'today', v_today,
    'until', v_last,
    'todos', (
      select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'due_date', t.due_date,
                                                   'repeat', t.repeat, 'note', t.note,
                                                   'overdue', t.due_date < v_today, 'by', f.name,
                                                   'after_title', a.title, 'ready_at', t.ready_at)
                                order by t.ready_at nulls last, t.due_date nulls last, t.created_at), '[]'::jsonb)
      from public.care_todos t
      left join public.care_family f on f.user_id = t.created_by
      left join public.care_todos a on a.id = t.after_id
      where t.deleted_at is null
        and ((t.after_id is not null and t.ready_at is not null)
             or (t.after_id is null
                 and (t.done_at is null or (t.repeat is not null and t.due_date <= v_last))
                 and (t.due_date is null or t.due_date <= v_last)))
    ),
    'appointments', (
      select coalesce(jsonb_agg(jsonb_build_object('on_date', a.on_date, 'end_date', a.end_date, 'at_time', a.at_time,
                                                   'title', a.title, 'place', a.place, 'kind', a.kind, 'calendar', a.calendar)
                                order by a.on_date, a.at_time nulls first), '[]'::jsonb)
      from public.care_merged_appointments(v_today, v_today) a
      where a.on_date <= v_last and coalesce(a.end_date, a.on_date) >= v_today
    )
  );
end;
$$;

create or replace function public.care_agent_find_todos(p_query text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_key text := public.care_todo_key(p_query);
begin
  perform public.care_agent_require('read');
  if length(v_key) = 0 then
    return '[]'::jsonb;
  end if;
  return (
    select coalesce(jsonb_agg(x order by x ->> 'done_at' nulls first, x ->> 'due_date' nulls last), '[]'::jsonb)
    from (
      select jsonb_build_object('id', t.id, 'title', t.title, 'due_date', t.due_date, 'repeat', t.repeat,
                                'done_at', t.done_at, 'by', f.name, 'after_title', a.title, 'ready_at', t.ready_at) as x
      from public.care_todos t
      left join public.care_family f on f.user_id = t.created_by
      left join public.care_todos a on a.id = t.after_id
      where t.deleted_at is null
        and public.care_todo_key(t.title) like '%' || v_key || '%'
        and (t.repeat is not null or t.after_id is not null or t.done_at is null or t.done_at > now() - interval '30 days')
      limit 10
    ) s
  );
end;
$$;

create or replace function public.care_agent_log_done(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_at    timestamptz := nullif(p ->> 'done_at', '')::timestamptz;
  v_bad   jsonb := public.care__check_done_at(v_at);
  v_todo  public.care_todos;
  v_saved jsonb;
  v_res   jsonb;
begin
  perform public.care_agent_require('write');
  if v_bad is not null then
    return v_bad;
  end if;
  -- 같은 이름의 열린 할 일(한 번짜리 안 끝낸 것, 되풀이, 다음 단계). 차례가 온 다음 단계가 먼저
  select * into v_todo from public.care_todos t
  where t.deleted_at is null
    and (t.done_at is null or t.repeat is not null or t.after_id is not null)
    and public.care_todo_key(t.title) = public.care_todo_key(p ->> 'title')
  order by t.ready_at nulls last, t.due_date nulls last, t.created_at limit 1;
  if found then
    v_res := public.care__done_todo(v_todo.id, true, public.care_agent_source(), p ->> 'note', v_at);
    return v_res || jsonb_build_object('matched', true);
  end if;
  v_saved := public.care__save_todo(jsonb_build_object('title', p ->> 'title'), public.care_agent_source());
  v_res := public.care__done_todo((v_saved ->> 'id')::uuid, true, public.care_agent_source(), p ->> 'note', v_at);
  return v_res || jsonb_build_object('matched', false);
end;
$$;

-- 커넥터가 '앞 할 일'을 제목으로 줄 때: 지우지 않은 할 일 가운데 제목이 같은 것(띄어쓰기 무시) 하나
--   없으면 {status: after_not_found}, 여럿이면 {status: after_ambiguous, candidates}
create or replace function public.care__agent_after(p jsonb)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_n   int;
  v_ids jsonb;
begin
  if not p ? 'after_title' then
    return null;
  end if;
  if nullif(trim(p ->> 'after_title'), '') is null then
    return jsonb_build_object('after_id', null);
  end if;
  select count(*), jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title)) into v_n, v_ids
  from public.care_todos t
  where t.deleted_at is null and (t.done_at is null or t.repeat is not null or t.after_id is not null)
    and public.care_todo_key(t.title) = public.care_todo_key(p ->> 'after_title');
  if v_n = 0 then
    return jsonb_build_object('status', 'after_not_found', 'after_title', p ->> 'after_title');
  elsif v_n > 1 then
    return jsonb_build_object('status', 'after_ambiguous', 'candidates', v_ids);
  end if;
  return jsonb_build_object('after_id', v_ids -> 0 -> 'id');
end;
$$;

create or replace function public.care_agent_add_todo(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_due   date := nullif(p ->> 'due_date', '')::date;
  v_dup   public.care_todos;
  v_after jsonb := public.care__agent_after(p);
begin
  perform public.care_agent_require('write');
  if p ? 'id' then
    raise exception 'no_id_on_add' using errcode = '22023';
  end if;
  if v_after ? 'status' then
    return v_after;
  end if;
  if v_due is not null and v_due < v_today then
    return jsonb_build_object('status', 'past_date', 'due_date', v_due, 'today', v_today);
  end if;
  if not coalesce((p ->> 'force')::boolean, false) then
    select * into v_dup from public.care_todos t
    where t.deleted_at is null
      and (t.done_at is null or t.repeat is not null or t.after_id is not null)
      and public.care_todo_key(t.title) = public.care_todo_key(p ->> 'title')
    order by t.created_at desc limit 1;
    if found then
      return jsonb_build_object('status', 'duplicate', 'id', v_dup.id, 'title', v_dup.title, 'due_date', v_dup.due_date);
    end if;
  end if;
  return public.care__save_todo((p - 'force' - 'after_title' - 'after_id') || coalesce(v_after, '{}'::jsonb), public.care_agent_source());
end;
$$;

create or replace function public.care_agent_update_todo(p_id uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_old   public.care_todos;
  v_new   jsonb;
  v_due   date;
  v_dup   public.care_todos;
  v_res   jsonb;
  v_after jsonb := public.care__agent_after(p);
begin
  perform public.care_agent_require('write');
  select * into v_old from public.care_todos t where t.id = p_id and t.deleted_at is null;
  if not found then
    return jsonb_build_object('status', 'not_found', 'id', p_id);
  end if;
  if v_after ? 'status' then
    return v_after;
  end if;
  v_new := jsonb_build_object(
    'id', v_old.id, 'title', v_old.title, 'note', v_old.note, 'due_date', v_old.due_date,
    'repeat', v_old.repeat, 'repeat_days', to_jsonb(v_old.repeat_days), 'repeat_every', v_old.repeat_every);
  if p ? 'repeat' and (p ->> 'repeat') is distinct from v_old.repeat then
    if not p ? 'repeat_days' then v_new := v_new - 'repeat_days'; end if;
    if not p ? 'repeat_every' then v_new := v_new - 'repeat_every'; end if;
  end if;
  v_new := v_new || (p - 'id' - 'force' - 'source' - 'after_title' - 'after_id') || coalesce(v_after, '{}'::jsonb);
  v_due := nullif(v_new ->> 'due_date', '')::date;
  if p ? 'due_date' and v_due is not null and v_due < v_today then
    return jsonb_build_object('status', 'past_date', 'due_date', v_due, 'today', v_today);
  end if;
  if p ? 'title' and not coalesce((p ->> 'force')::boolean, false) then
    select * into v_dup from public.care_todos t
    where t.deleted_at is null and t.id <> p_id
      and (t.done_at is null or t.repeat is not null or t.after_id is not null)
      and public.care_todo_key(t.title) = public.care_todo_key(p ->> 'title')
    order by t.created_at desc limit 1;
    if found then
      return jsonb_build_object('status', 'duplicate', 'id', v_dup.id, 'title', v_dup.title, 'due_date', v_dup.due_date);
    end if;
  end if;
  begin
    v_res := public.care__save_todo(v_new, public.care_agent_source());
  exception when invalid_parameter_value then
    -- 앞 할 일이 자기 자신이거나 고리가 되는 경우
    if v_after is not null then
      return jsonb_build_object('status', 'after_loop', 'id', p_id);
    end if;
    raise;
  end;
  return v_res || jsonb_build_object('status', 'updated', 'old_title', v_old.title, 'old_due_date', v_old.due_date);
end;
$$;

revoke all on function public.care__ready_next(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.care__titles(uuid[]) from public, anon, authenticated;
revoke all on function public.care__todo_loops(uuid, uuid) from public, anon, authenticated;
revoke all on function public.care__agent_after(jsonb) from public, anon, authenticated;
revoke all on function public.care__save_todo(jsonb, text) from public, anon, authenticated;
revoke all on function public.care__done_todo(uuid, boolean, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.care__again_todo(uuid, text) from public, anon, authenticated;
revoke all on function public.care__todos() from public, anon, authenticated;
revoke all on function public.care_agent_today(int) from public, anon;
revoke all on function public.care_agent_find_todos(text) from public, anon;
revoke all on function public.care_agent_log_done(jsonb) from public, anon;
revoke all on function public.care_agent_add_todo(jsonb) from public, anon;
revoke all on function public.care_agent_update_todo(uuid, jsonb) from public, anon;
grant execute on function public.care_agent_today(int) to authenticated;
grant execute on function public.care_agent_find_todos(text) to authenticated;
grant execute on function public.care_agent_log_done(jsonb) to authenticated;
grant execute on function public.care_agent_add_todo(jsonb) to authenticated;
grant execute on function public.care_agent_update_todo(uuid, jsonb) to authenticated;
