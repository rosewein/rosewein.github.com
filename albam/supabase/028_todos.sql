-- 알밤보드 028: 할 일(한 번짜리 + 되풀이)
--
-- 027 다음에 실행한다(여러 번 실행해도 안전, 지우는 문장 없음).
--   - care_todos : 집안의 할 일. 기록(care_events)이 아니라 앞으로 할 것이라 따로 둔다(일정 care_appointments 와 같은 까닭).
--       한 번짜리   repeat 가 null. due_date 는 기한(없어도 됨), 끝내면 done_at
--       되풀이      repeat = daily(매일) | weekly(요일, repeat_days 0=일 … 6=토) | every(끝낸 날부터 repeat_every 일마다)
--                   | monthly(매달 repeat_days[1] 일, 그 달에 없는 날이면 말일).
--                   due_date 는 다음에 할 날. 끝내면 다음 날짜로 넘어가고 done_at 은 마지막으로 끝낸 때
--   - care_todo_log : 끝낸 내역. 끝내기 전의 due_date·done_at 을 같이 적어 두어 되돌릴 수 있다
--   - care_todos() : {"today": "2026-12-12", "todos": [{id, title, note, due_date, repeat, repeat_days, repeat_every, done_at, done_today, days_left}]}
--       끝낸 한 번짜리는 7일 동안만 따라온다. 묶고 줄 세우는 건 화면이 한다(src/todos.js)
--   - care_set_todo(p) : 넣기·고치기(id 가 있으면 고치기). 되풀이인데 날짜가 없으면 오늘부터 처음 돌아오는 날
--   - care_done_todo(id, done) : 끝냄(true) / 되돌리기(false, 마지막으로 끝낸 것 하나)
--   - care_cancel_todo(id) : 지우기(취소 표시만)
--   001 의 care_chores(집안일 규칙, 표만 있음)는 쓰지 않는다. 되풀이 할 일이 그 자리를 맡는다.

create table if not exists public.care_todos (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (length(title) between 1 and 60),
  note         text,
  due_date     date,
  repeat       text check (repeat in ('daily', 'weekly', 'every', 'monthly')),
  repeat_days  smallint[] not null default '{}',
  repeat_every int check (repeat_every between 2 and 365),
  done_at      timestamptz,
  created_at   timestamptz not null default now(),
  created_by   uuid default auth.uid(),
  deleted_at   timestamptz,
  constraint care_todos_repeat_has_date check (repeat is null or due_date is not null)
);
create index if not exists care_todos_due_idx on public.care_todos (due_date) where deleted_at is null;

create table if not exists public.care_todo_log (
  id           uuid primary key default gen_random_uuid(),
  todo_id      uuid not null references public.care_todos (id),
  done_at      timestamptz not null default now(),
  done_by      uuid default auth.uid(),
  prev_due     date,
  prev_done_at timestamptz,
  undone_at    timestamptz
);
create index if not exists care_todo_log_todo_idx on public.care_todo_log (todo_id, done_at desc);

alter table public.care_todos enable row level security;
alter table public.care_todo_log enable row level security;
revoke all on public.care_todos, public.care_todo_log from anon, authenticated;
grant select on public.care_todos, public.care_todo_log to authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'care_todos' and policyname = 'care_todos_read') then
    create policy care_todos_read on public.care_todos for select to authenticated using (public.care_is_family());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'care_todo_log' and policyname = 'care_todo_log_read') then
    create policy care_todo_log_read on public.care_todo_log for select to authenticated using (public.care_is_family());
  end if;
end $$;

-- 되풀이 할 일이 p_after 다음에 처음 돌아오는 날(p_after 는 넣지 않음). src/todos.js 의 nextDue 와 같은 규칙.
--   daily: 다음 날 / weekly: 다음으로 오는 그 요일 / every: p_every 일 뒤 / monthly: 다음으로 오는 그 날짜(없는 날이면 말일)
create or replace function public.care_todo_next(p_repeat text, p_days smallint[], p_every int, p_after date)
returns date
language plpgsql immutable
set search_path = ''
as $$
declare
  v_day   date;
  v_month date;
  v_last  int;
begin
  if p_repeat = 'daily' then
    return p_after + 1;
  elsif p_repeat = 'every' then
    return p_after + p_every;
  elsif p_repeat = 'weekly' then
    for i in 1..7 loop
      v_day := p_after + i;
      if extract(dow from v_day)::int = any (p_days) then return v_day; end if;
    end loop;
  elsif p_repeat = 'monthly' then
    v_month := date_trunc('month', p_after)::date;
    for i in 0..1 loop
      v_last := extract(day from (v_month + interval '1 month' - interval '1 day'))::int;
      v_day := v_month + least(p_days[1], v_last) - 1;
      if v_day > p_after then return v_day; end if;
      v_month := (v_month + interval '1 month')::date;
    end loop;
  end if;
  return null;
end;
$$;

create or replace function public.care_todos()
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
  return jsonb_build_object('today', v_today, 'todos', (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', t.id, 'title', t.title, 'note', t.note, 'due_date', t.due_date, 'repeat', t.repeat,
             'repeat_days', to_jsonb(t.repeat_days), 'repeat_every', t.repeat_every, 'done_at', t.done_at,
             'done_today', coalesce((t.done_at at time zone 'Asia/Seoul')::date = v_today, false),
             'days_left', t.due_date - v_today)
             order by t.due_date nulls last, t.created_at), '[]'::jsonb)
    from public.care_todos t
    where t.deleted_at is null
      and (t.repeat is not null or t.done_at is null or t.done_at > now() - interval '7 days')
  ));
end;
$$;

create or replace function public.care_set_todo(p jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_today  date := (now() at time zone 'Asia/Seoul')::date;
  v_id     uuid := coalesce(nullif(p ->> 'id', '')::uuid, gen_random_uuid());
  v_title  text := trim(coalesce(p ->> 'title', ''));
  v_repeat text := nullif(p ->> 'repeat', '');
  v_due    date := nullif(p ->> 'due_date', '')::date;
  v_every  int := nullif(p ->> 'repeat_every', '')::int;
  v_days   smallint[] := coalesce((select array_agg(distinct x::smallint order by x::smallint)
                                   from jsonb_array_elements_text(case when jsonb_typeof(p -> 'repeat_days') = 'array' then p -> 'repeat_days' else '[]'::jsonb end) x), '{}');
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  if length(v_title) not between 1 and 60 or (v_repeat is not null and v_repeat not in ('daily', 'weekly', 'every', 'monthly')) then
    raise exception 'bad_todo' using errcode = '22023';
  end if;
  if v_repeat = 'weekly' and (cardinality(v_days) = 0 or not v_days <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]) then
    raise exception 'bad_todo' using errcode = '22023';
  end if;
  if v_repeat = 'every' and (v_every is null or v_every not between 2 and 365) then
    raise exception 'bad_todo' using errcode = '22023';
  end if;
  if v_repeat = 'monthly' then
    -- 날짜를 안 주면 넣은 날짜(없으면 오늘)의 일
    if cardinality(v_days) = 0 then v_days := array[extract(day from coalesce(v_due, v_today))::smallint]; end if;
    if cardinality(v_days) <> 1 or v_days[1] not between 1 and 31 then
      raise exception 'bad_todo' using errcode = '22023';
    end if;
  end if;
  if v_repeat is distinct from 'weekly' and v_repeat is distinct from 'monthly' then v_days := '{}'; end if;
  if v_repeat is distinct from 'every' then v_every := null; end if;
  -- 되풀이인데 날짜가 없으면: 오늘부터 처음 돌아오는 날(매일·며칠마다는 오늘)
  if v_repeat is not null and v_due is null then
    v_due := case when v_repeat in ('daily', 'every') then v_today else public.care_todo_next(v_repeat, v_days, v_every, v_today - 1) end;
  end if;
  insert into public.care_todos (id, title, note, due_date, repeat, repeat_days, repeat_every)
  values (v_id, v_title, nullif(trim(p ->> 'note'), ''), v_due, v_repeat, v_days, v_every)
  on conflict (id) do update
    set title = excluded.title, note = excluded.note, due_date = excluded.due_date, repeat = excluded.repeat,
        repeat_days = excluded.repeat_days, repeat_every = excluded.repeat_every, deleted_at = null;
  return jsonb_build_object('status', 'saved', 'id', v_id, 'due_date', v_due);
end;
$$;

create or replace function public.care_done_todo(p_id uuid, p_done boolean default true)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_todo  public.care_todos;
  v_log   public.care_todo_log;
  v_next  date;
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  select * into v_todo from public.care_todos where id = p_id and deleted_at is null for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'id', p_id);
  end if;

  if not coalesce(p_done, true) then
    -- 되돌리기: 마지막으로 끝낸 것 하나를 끝내기 전으로
    select * into v_log from public.care_todo_log where todo_id = p_id and undone_at is null order by done_at desc limit 1;
    if not found then
      return jsonb_build_object('status', 'not_done', 'id', p_id);
    end if;
    update public.care_todo_log set undone_at = now() where id = v_log.id;
    update public.care_todos set due_date = v_log.prev_due, done_at = v_log.prev_done_at where id = p_id;
    return jsonb_build_object('status', 'undone', 'id', p_id, 'due_date', v_log.prev_due);
  end if;

  if v_todo.repeat is null then
    if v_todo.done_at is not null then
      return jsonb_build_object('status', 'already', 'id', p_id);
    end if;
    insert into public.care_todo_log (todo_id, prev_due, prev_done_at) values (p_id, v_todo.due_date, null);
    update public.care_todos set done_at = now() where id = p_id;
    return jsonb_build_object('status', 'done', 'id', p_id);
  end if;

  -- 되풀이: 오늘 이미 끝내서 다음 날짜로 넘어가 있으면 두 번 넘기지 않는다(두 기기에서 같이 누른 경우)
  if (v_todo.done_at at time zone 'Asia/Seoul')::date = v_today and v_todo.due_date > v_today then
    return jsonb_build_object('status', 'already', 'id', p_id, 'due_date', v_todo.due_date);
  end if;
  -- 며칠마다는 끝낸 날부터 센다. 나머지는 이번 차례(밀렸으면 오늘) 다음으로 돌아오는 날
  v_next := public.care_todo_next(v_todo.repeat, v_todo.repeat_days, v_todo.repeat_every,
                                  case when v_todo.repeat = 'every' then v_today else greatest(v_today, v_todo.due_date) end);
  insert into public.care_todo_log (todo_id, prev_due, prev_done_at) values (p_id, v_todo.due_date, v_todo.done_at);
  update public.care_todos set done_at = now(), due_date = v_next where id = p_id;
  return jsonb_build_object('status', 'done', 'id', p_id, 'due_date', v_next);
end;
$$;

create or replace function public.care_cancel_todo(p_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  update public.care_todos set deleted_at = now() where id = p_id and deleted_at is null;
  return jsonb_build_object('status', case when found then 'cancelled' else 'not_found' end, 'id', p_id);
end;
$$;

revoke all on function public.care_todo_next(text, smallint[], int, date) from public, anon;
revoke all on function public.care_todos() from public, anon;
revoke all on function public.care_set_todo(jsonb) from public, anon;
revoke all on function public.care_done_todo(uuid, boolean) from public, anon;
revoke all on function public.care_cancel_todo(uuid) from public, anon;
grant execute on function public.care_todo_next(text, smallint[], int, date) to authenticated;
grant execute on function public.care_todos() to authenticated;
grant execute on function public.care_set_todo(jsonb) to authenticated;
grant execute on function public.care_done_todo(uuid, boolean) to authenticated;
grant execute on function public.care_cancel_todo(uuid) to authenticated;
