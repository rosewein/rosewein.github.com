-- 035: 완료 시각 지정, 계획에 없던 완료 기록
--
--   - care__done_todo(.., p_at)        끝낸 때를 지정할 수 있다(비우면 지금). 미래(5분 넘게)와 30일보다 옛날은 받지 않는다.
--       한 번짜리: done_at = 그때.
--       되풀이, 오늘: 이전과 같음(끝낸 때만 그 시각으로).
--       되풀이, 지난날: 그날이나 그 뒤에 끝낸 기록이 이미 있으면 'already'.
--         'every'는 그날부터 다음 기한을 잡는다(지금 기한보다 당기지 않음).
--         나머지는 그날이 기한을 지났을 때만 그날부터 다음 기한을 잡고, 기한 전이면 기록만 남긴다.
--   - care_todo_log.logged_at          기록한 때. 되돌리기는 이제 이 순서로 가장 최근 것을 고른다(done_at은 지정한 시각일 수 있어서).
--   - care_agent_done_todo(.., p_done_at)
--   - care_agent_log_done(p)           {title, note?, done_at?}: 같은 이름의 열린 할 일이 있으면 그것을 끝내고,
--                                      없으면 한 번짜리 할 일을 만들어 바로 끝낸 것으로 남긴다(보드 '끝냄'에 7일 보인다).
-- 보드(care_done_todo)는 4인자 그대로 부른다.

alter table public.care_todo_log add column if not exists logged_at timestamptz not null default clock_timestamp();

-- 끝낸 때 확인: 문제가 없으면 null
create or replace function public.care__check_done_at(p_at timestamptz)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select case
    when p_at is null then null
    when p_at > now() + interval '5 minutes' then jsonb_build_object('status', 'future_time', 'done_at', p_at, 'now', now())
    when p_at < now() - interval '30 days' then jsonb_build_object('status', 'too_old', 'done_at', p_at)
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
  v_next  date;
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
    update public.care_todos set due_date = v_log.prev_due, done_at = v_log.prev_done_at where id = p_id;
    return jsonb_build_object('status', 'undone', 'id', p_id, 'due_date', v_log.prev_due);
  end if;

  if v_bad is not null then
    return v_bad || jsonb_build_object('id', p_id);
  end if;
  v_day := (v_at at time zone 'Asia/Seoul')::date;

  if v_todo.repeat is null then
    if v_todo.done_at is not null then
      return jsonb_build_object('status', 'already', 'id', p_id, 'done_at', v_todo.done_at);
    end if;
    insert into public.care_todo_log (todo_id, done_at, prev_due, prev_done_at, source, note) values (p_id, v_at, v_todo.due_date, null, p_source, v_note);
    update public.care_todos set done_at = v_at where id = p_id;
    return jsonb_build_object('status', 'done', 'id', p_id, 'title', v_todo.title, 'done_at', v_at);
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
  insert into public.care_todo_log (todo_id, done_at, prev_due, prev_done_at, source, note) values (p_id, v_at, v_todo.due_date, v_todo.done_at, p_source, v_note);
  update public.care_todos set done_at = greatest(coalesce(done_at, v_at), v_at), due_date = v_next where id = p_id;
  return jsonb_build_object('status', 'done', 'id', p_id, 'title', v_todo.title, 'due_date', v_next, 'done_at', v_at);
end;
$$;

-- 보드가 부르는 4인자는 지금 시각으로
create or replace function public.care__done_todo(p_id uuid, p_done boolean, p_source text, p_note text)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.care__done_todo(p_id, p_done, p_source, p_note, null::timestamptz);
$$;

drop function if exists public.care_agent_done_todo(uuid, text, boolean);
create or replace function public.care_agent_done_todo(p_id uuid, p_note text default null, p_undo boolean default false, p_done_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.care_agent_require('write');
  return public.care__done_todo(p_id, not coalesce(p_undo, false), public.care_agent_source(), p_note, p_done_at);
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
  -- 같은 이름의 열린 할 일(한 번짜리 안 끝낸 것, 되풀이)
  select * into v_todo from public.care_todos t
  where t.deleted_at is null
    and (t.done_at is null or t.repeat is not null)
    and public.care_todo_key(t.title) = public.care_todo_key(p ->> 'title')
  order by t.due_date nulls last, t.created_at limit 1;
  if found then
    v_res := public.care__done_todo(v_todo.id, true, public.care_agent_source(), p ->> 'note', v_at);
    return v_res || jsonb_build_object('matched', true);
  end if;
  v_saved := public.care__save_todo(jsonb_build_object('title', p ->> 'title'), public.care_agent_source());
  v_res := public.care__done_todo((v_saved ->> 'id')::uuid, true, public.care_agent_source(), p ->> 'note', v_at);
  return v_res || jsonb_build_object('matched', false);
end;
$$;

revoke all on function public.care__check_done_at(timestamptz), public.care__done_todo(uuid, boolean, text, text, timestamptz),
                       public.care__done_todo(uuid, boolean, text, text)
  from public, anon, authenticated;
revoke all on function public.care_agent_done_todo(uuid, text, boolean, timestamptz), public.care_agent_log_done(jsonb) from public, anon;
grant execute on function public.care_agent_done_todo(uuid, text, boolean, timestamptz), public.care_agent_log_done(jsonb) to authenticated;
