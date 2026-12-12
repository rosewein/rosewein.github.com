-- 알밤보드 032: Claude(OAuth 로그인)로 들어오는 할 일 창구
--
-- 2026-12-12 디비에는 care_031_agent_oauth 라는 이름으로 먼저 적용했다(031_stock 보다 앞). 저장소 번호는 031_stock 다음인 032.
-- 맨 끝 8번(모든 표에 no_oauth_clients)은 031_stock 뒤에 care_032_agent_oauth_policies 로 한 번 더 실행했다.
-- 표를 새로 만들면 8번 블록을 다시 실행해야 그 표도 OAuth 토큰을 막는다.
-- 커넥터 서버: supabase/functions/albam-mcp, 승인 화면: oauth-consent.html, 연결 단계: 이 파일 아래 주석
--
-- 바뀌는 것
--   1. OAuth 토큰(Claude 커넥터가 받은 로그인)은 보드용 함수와 표를 직접 쓰지 못하게 막는다.
--      care_is_family() 가 OAuth 토큰이면 false, 다른 표에는 '제한' 정책(no_oauth_clients)을 붙인다.
--      보드·알밤위키의 평소 로그인에는 client_id 가 없어서 아무것도 달라지지 않는다.
--   2. Claude 전용 함수(care_agent_*)만 OAuth 토큰을 받는다. 허용한 클라이언트 하나와 사람별 단계(읽기/쓰기/지우기)를 확인한다.
--   3. 할 일에 '누가 어디서 넣었는지(source)', 완료 기록에 source·메모 칸을 더한다.
--   4. care_set_todo / care_done_todo / care_todos 의 안쪽을 공용 함수(care__*)로 떼어 보드와 Claude 가 같은 검사를 쓴다.
--      보드가 부르는 함수 이름·인자·돌려주는 값은 그대로다(돌려주는 목록에 source, by 두 칸이 늘어난다).


-- 1. 칸 더하기 ---------------------------------------------------------------
alter table public.care_todos     add column if not exists source text;   -- null = 보드, 'claude' = Claude 커넥터
alter table public.care_todo_log  add column if not exists source text;
alter table public.care_todo_log  add column if not exists note   text;
alter table public.care_todo_log  drop constraint if exists care_todo_log_note_len;
alter table public.care_todo_log  add constraint care_todo_log_note_len check (note is null or length(note) <= 200);

-- 2. 설정과 사람별 단계 -------------------------------------------------------
create table if not exists public.care_agent_config (
  key   text primary key,
  value text not null
);
create table if not exists public.care_agent_access (
  user_id    uuid primary key references public.care_family (user_id) on delete cascade,
  level      text not null check (level in ('read', 'write', 'delete')),
  updated_at timestamptz not null default now()
);
alter table public.care_agent_config enable row level security;
alter table public.care_agent_access enable row level security;
revoke all on public.care_agent_config, public.care_agent_access from anon, authenticated;

-- 이지 = 쓰기, 준희 = 읽기 (설계안 권장값. 이지가 바꾸라고 하면 여기만 고친다)
insert into public.care_agent_access (user_id, level)
select f.user_id, case f.name when '이지' then 'write' else 'read' end
from public.care_family f
on conflict (user_id) do nothing;
-- client_id 는 Supabase 에 Claude 클라이언트를 등록한 뒤 넣는다:
--   insert into public.care_agent_config values ('client_id', '<등록한 client_id>')
--     on conflict (key) do update set value = excluded.value;

-- 3. 토큰 구분 ---------------------------------------------------------------
create or replace function public.care_oauth_client()
returns text language sql stable set search_path = '' as $$
  select nullif(auth.jwt() ->> 'client_id', '');
$$;

-- 보드·알밤위키의 평소 로그인만 '가족'으로 본다. OAuth 토큰은 care_agent_* 로만 들어온다.
create or replace function public.care_is_family()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.care_oauth_client() is null
     and exists (select 1 from public.care_family f where f.user_id = auth.uid());
$$;

-- 지금 토큰의 단계. 허용한 클라이언트가 아니면 null
create or replace function public.care_agent_level()
returns text language sql stable security definer set search_path = '' as $$
  select a.level
  from public.care_agent_access a
  join public.care_family f on f.user_id = a.user_id
  where a.user_id = auth.uid()
    and public.care_oauth_client() = (select c.value from public.care_agent_config c where c.key = 'client_id');
$$;

create or replace function public.care_agent_require(p_need text)
returns void language plpgsql stable security definer set search_path = '' as $$
declare
  v_level text := public.care_agent_level();
  v_rank  int  := case v_level when 'read' then 1 when 'write' then 2 when 'delete' then 3 else 0 end;
  v_need  int  := case p_need  when 'read' then 1 when 'write' then 2 when 'delete' then 3 else 9 end;
begin
  if v_rank = 0 then
    raise exception 'not_agent' using errcode = '42501';
  end if;
  if v_rank < v_need then
    raise exception 'need_%', p_need using errcode = '42501';
  end if;
end;
$$;

-- 제목 비교용: 소문자, 공백 없앰
create or replace function public.care_todo_key(p_title text)
returns text language sql immutable set search_path = '' as $$
  select lower(regexp_replace(coalesce(p_title, ''), '\s+', '', 'g'));
$$;

-- 4. 공용 안쪽 함수(권한 확인은 부르는 쪽이 한다) ------------------------------
create or replace function public.care__save_todo(p jsonb, p_source text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_today  date := (now() at time zone 'Asia/Seoul')::date;
  v_id     uuid := coalesce(nullif(p ->> 'id', '')::uuid, gen_random_uuid());
  v_title  text := regexp_replace(trim(coalesce(p ->> 'title', '')), '\s+', ' ', 'g');
  v_repeat text := nullif(p ->> 'repeat', '');
  v_due    date := nullif(p ->> 'due_date', '')::date;
  v_every  int := nullif(p ->> 'repeat_every', '')::int;
  v_days   smallint[] := coalesce((select array_agg(distinct x::smallint order by x::smallint)
                                   from jsonb_array_elements_text(case when jsonb_typeof(p -> 'repeat_days') = 'array' then p -> 'repeat_days' else '[]'::jsonb end) x), '{}');
begin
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
  insert into public.care_todos (id, title, note, due_date, repeat, repeat_days, repeat_every, source)
  values (v_id, v_title, nullif(trim(p ->> 'note'), ''), v_due, v_repeat, v_days, v_every, p_source)
  on conflict (id) do update
    set title = excluded.title, note = excluded.note, due_date = excluded.due_date, repeat = excluded.repeat,
        repeat_days = excluded.repeat_days, repeat_every = excluded.repeat_every, deleted_at = null;
  return jsonb_build_object('status', 'saved', 'id', v_id, 'title', v_title, 'due_date', v_due);
end;
$$;

create or replace function public.care__done_todo(p_id uuid, p_done boolean, p_source text, p_note text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_todo  public.care_todos;
  v_log   public.care_todo_log;
  v_next  date;
  v_note  text := nullif(left(trim(coalesce(p_note, '')), 200), '');
begin
  select * into v_todo from public.care_todos where id = p_id and deleted_at is null for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'id', p_id);
  end if;

  if not coalesce(p_done, true) then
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
    insert into public.care_todo_log (todo_id, prev_due, prev_done_at, source, note) values (p_id, v_todo.due_date, null, p_source, v_note);
    update public.care_todos set done_at = now() where id = p_id;
    return jsonb_build_object('status', 'done', 'id', p_id, 'title', v_todo.title);
  end if;

  if (v_todo.done_at at time zone 'Asia/Seoul')::date = v_today and v_todo.due_date > v_today then
    return jsonb_build_object('status', 'already', 'id', p_id, 'due_date', v_todo.due_date);
  end if;
  v_next := public.care_todo_next(v_todo.repeat, v_todo.repeat_days, v_todo.repeat_every,
                                  case when v_todo.repeat = 'every' then v_today else greatest(v_today, v_todo.due_date) end);
  insert into public.care_todo_log (todo_id, prev_due, prev_done_at, source, note) values (p_id, v_todo.due_date, v_todo.done_at, p_source, v_note);
  update public.care_todos set done_at = now(), due_date = v_next where id = p_id;
  return jsonb_build_object('status', 'done', 'id', p_id, 'title', v_todo.title, 'due_date', v_next);
end;
$$;

create or replace function public.care__todos()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  return jsonb_build_object('today', v_today, 'todos', (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', t.id, 'title', t.title, 'note', t.note, 'due_date', t.due_date, 'repeat', t.repeat,
             'repeat_days', to_jsonb(t.repeat_days), 'repeat_every', t.repeat_every, 'done_at', t.done_at,
             'done_today', coalesce((t.done_at at time zone 'Asia/Seoul')::date = v_today, false),
             'days_left', t.due_date - v_today,
             'source', t.source, 'by', f.name)
             order by t.due_date nulls last, t.created_at), '[]'::jsonb)
    from public.care_todos t
    left join public.care_family f on f.user_id = t.created_by
    where t.deleted_at is null
      and (t.repeat is not null or t.done_at is null or t.done_at > now() - interval '7 days')
  ));
end;
$$;

-- 5. 보드가 부르는 함수: 이름·인자 그대로, 안쪽만 공용 함수로 ---------------------
create or replace function public.care_set_todo(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  return public.care__save_todo(p, null);
end;
$$;

create or replace function public.care_done_todo(p_id uuid, p_done boolean default true)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  return public.care__done_todo(p_id, p_done, null, null);
end;
$$;

create or replace function public.care_todos()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  return public.care__todos();
end;
$$;

-- 6. Claude 전용 함수 --------------------------------------------------------
create or replace function public.care_agent_list_todos()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.care_agent_require('read');
  return public.care__todos();
end;
$$;

-- 이름으로 찾기(완료 처리 전에 id 를 고르려고). 최근 30일 안에 끝낸 것까지, 10개까지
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
                                'done_at', t.done_at, 'by', f.name) as x
      from public.care_todos t
      left join public.care_family f on f.user_id = t.created_by
      where t.deleted_at is null
        and public.care_todo_key(t.title) like '%' || v_key || '%'
        and (t.repeat is not null or t.done_at is null or t.done_at > now() - interval '30 days')
      limit 10
    ) s
  );
end;
$$;

-- 넣기: 지난 날짜는 받지 않고, 열린 할 일 중 제목이 같으면 'duplicate' 로 돌려준다(p.force = true 면 그래도 넣음)
create or replace function public.care_agent_add_todo(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_due   date := nullif(p ->> 'due_date', '')::date;
  v_dup   public.care_todos;
begin
  perform public.care_agent_require('write');
  if p ? 'id' then
    raise exception 'no_id_on_add' using errcode = '22023';   -- 고치기는 이 함수로 하지 않는다
  end if;
  if v_due is not null and v_due < v_today then
    return jsonb_build_object('status', 'past_date', 'due_date', v_due, 'today', v_today);
  end if;
  if not coalesce((p ->> 'force')::boolean, false) then
    select * into v_dup from public.care_todos t
    where t.deleted_at is null
      and (t.done_at is null or t.repeat is not null)
      and public.care_todo_key(t.title) = public.care_todo_key(p ->> 'title')
    order by t.created_at desc limit 1;
    if found then
      return jsonb_build_object('status', 'duplicate', 'id', v_dup.id, 'title', v_dup.title, 'due_date', v_dup.due_date);
    end if;
  end if;
  return public.care__save_todo(p - 'force', 'claude');
end;
$$;

-- 완료(또는 되돌리기). id 로만 받는다. 메모는 완료 기록에 남는다(예: '3통 삼')
create or replace function public.care_agent_done_todo(p_id uuid, p_note text default null, p_undo boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.care_agent_require('write');
  return public.care__done_todo(p_id, not coalesce(p_undo, false), 'claude', p_note);
end;
$$;

create or replace function public.care_agent_cancel_todo(p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.care_agent_require('delete');
  update public.care_todos set deleted_at = now() where id = p_id and deleted_at is null;
  return jsonb_build_object('status', case when found then 'cancelled' else 'not_found' end, 'id', p_id);
end;
$$;

-- 오늘(과 며칠 뒤까지) 할 일 + 일정. 읽기 단계면 된다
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
                                                   'overdue', t.due_date < v_today, 'by', f.name)
                                order by t.due_date nulls last, t.created_at), '[]'::jsonb)
      from public.care_todos t
      left join public.care_family f on f.user_id = t.created_by
      where t.deleted_at is null
        and (t.done_at is null or (t.repeat is not null and t.due_date <= v_last))
        and (t.due_date is null or t.due_date <= v_last)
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

-- 7. 권한 ---------------------------------------------------------------------
revoke all on function public.care__save_todo(jsonb, text), public.care__done_todo(uuid, boolean, text, text),
                       public.care__todos(), public.care_agent_level(), public.care_agent_require(text)
  from public, anon, authenticated;
revoke all on function public.care_agent_list_todos(), public.care_agent_find_todos(text), public.care_agent_add_todo(jsonb),
                       public.care_agent_done_todo(uuid, text, boolean), public.care_agent_cancel_todo(uuid), public.care_agent_today(int)
  from public, anon;
grant execute on function public.care_agent_list_todos(), public.care_agent_find_todos(text), public.care_agent_add_todo(jsonb),
                          public.care_agent_done_todo(uuid, text, boolean), public.care_agent_cancel_todo(uuid), public.care_agent_today(int)
  to authenticated;

-- 8. OAuth 토큰은 모든 표를 직접 읽고 쓰지 못한다(보드·알밤위키 평소 로그인은 그대로) ----
do $$
declare t record;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity loop
    execute format('drop policy if exists no_oauth_clients on public.%I', t.relname);
    execute format('create policy no_oauth_clients on public.%I as restrictive for all to authenticated '
                   'using ((auth.jwt() ->> ''client_id'') is null) with check ((auth.jwt() ->> ''client_id'') is null)', t.relname);
  end loop;
end $$;

-- 연결 단계(대시보드)
--   Authentication > OAuth Server: 켜기, 동적 등록 끔, Authorization Path = /oauth-consent.html (Site URL = https://rosewein.github.io/albam)
--   Authentication > OAuth Apps: Claude, Public, Redirect URI = https://claude.ai/api/mcp/auth_callback
--   받은 client_id 를 넣는다:
--     insert into public.care_agent_config values ('client_id', '<client_id>') on conflict (key) do update set value = excluded.value;
--   Edge Function 비밀값 ALBAM_CLIENT_ID 에도 같은 값. albam-mcp 는 verify_jwt 끄고 배포.
--   Claude 설정 > 커넥터 > 사용자 지정: https://dkeiwryjvussejrevigh.supabase.co/functions/v1/albam-mcp , 고급 설정 OAuth Client ID 에 client_id
