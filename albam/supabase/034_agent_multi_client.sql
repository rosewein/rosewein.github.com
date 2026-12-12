-- 034: 커넥터에 여러 앱(Claude, Meta 등)이 들어올 수 있게 ---------------------
-- care_agent_config 의 key 가 'client_id' 이면 Claude, 'client_id:<이름>' 이면 그 이름의 앱이다.
--   예: insert into public.care_agent_config values ('client_id:meta', '<Meta 앱 client_id>');
-- 단계(읽기/쓰기/지우기)는 지금처럼 사람별(care_agent_access)이고, 어느 앱으로 들어와도 같다.
-- 할 일·완료 기록의 source 에 들어온 앱 이름('claude', 'meta')이 남는다.
-- 앱 하나만 끊으려면 그 줄만 지운다: delete from public.care_agent_config where key = 'client_id:meta';

-- 지금 토큰이 어느 앱 것인지. 허용한 앱이 아니면 null
create or replace function public.care_agent_source()
returns text language sql stable security definer set search_path = '' as $$
  select case when c.key = 'client_id' then 'claude' else substr(c.key, length('client_id:') + 1) end
  from public.care_agent_config c
  where (c.key = 'client_id' or c.key like 'client\_id:%')
    and c.value = public.care_oauth_client()
  limit 1;
$$;

create or replace function public.care_agent_level()
returns text language sql stable security definer set search_path = '' as $$
  select a.level
  from public.care_agent_access a
  join public.care_family f on f.user_id = a.user_id
  where a.user_id = auth.uid()
    and public.care_agent_source() is not null;
$$;

-- 커넥터 서버가 첫 확인에 쓴다: 허용한 앱·사람이면 {source, level}, 아니면 null
create or replace function public.care_agent_whoami()
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when public.care_agent_level() is null then null
              else jsonb_build_object('source', public.care_agent_source(), 'level', public.care_agent_level()) end;
$$;

-- 넣기·고치기·완료가 'claude' 대신 들어온 앱 이름을 남기게 다시 만든다(나머지는 031·033 과 같음)
create or replace function public.care_agent_add_todo(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_due   date := nullif(p ->> 'due_date', '')::date;
  v_dup   public.care_todos;
begin
  perform public.care_agent_require('write');
  if p ? 'id' then
    raise exception 'no_id_on_add' using errcode = '22023';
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
  return public.care__save_todo(p - 'force', public.care_agent_source());
end;
$$;

create or replace function public.care_agent_done_todo(p_id uuid, p_note text default null, p_undo boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.care_agent_require('write');
  return public.care__done_todo(p_id, not coalesce(p_undo, false), public.care_agent_source(), p_note);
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
begin
  perform public.care_agent_require('write');
  select * into v_old from public.care_todos t where t.id = p_id and t.deleted_at is null;
  if not found then
    return jsonb_build_object('status', 'not_found', 'id', p_id);
  end if;

  v_new := jsonb_build_object(
    'id', v_old.id, 'title', v_old.title, 'note', v_old.note, 'due_date', v_old.due_date,
    'repeat', v_old.repeat, 'repeat_days', to_jsonb(v_old.repeat_days), 'repeat_every', v_old.repeat_every);
  -- 반복 방식을 바꾸면서 요일·간격을 따로 주지 않았으면 예전 값은 버린다
  if p ? 'repeat' and (p ->> 'repeat') is distinct from v_old.repeat then
    if not p ? 'repeat_days' then v_new := v_new - 'repeat_days'; end if;
    if not p ? 'repeat_every' then v_new := v_new - 'repeat_every'; end if;
  end if;
  v_new := v_new || (p - 'id' - 'force' - 'source');

  v_due := nullif(v_new ->> 'due_date', '')::date;
  if p ? 'due_date' and v_due is not null and v_due < v_today then
    return jsonb_build_object('status', 'past_date', 'due_date', v_due, 'today', v_today);
  end if;

  if p ? 'title' and not coalesce((p ->> 'force')::boolean, false) then
    select * into v_dup from public.care_todos t
    where t.deleted_at is null and t.id <> p_id
      and (t.done_at is null or t.repeat is not null)
      and public.care_todo_key(t.title) = public.care_todo_key(p ->> 'title')
    order by t.created_at desc limit 1;
    if found then
      return jsonb_build_object('status', 'duplicate', 'id', v_dup.id, 'title', v_dup.title, 'due_date', v_dup.due_date);
    end if;
  end if;

  v_res := public.care__save_todo(v_new, public.care_agent_source());
  return v_res || jsonb_build_object('status', 'updated', 'old_title', v_old.title, 'old_due_date', v_old.due_date);
end;
$$;
revoke all on function public.care_agent_source(), public.care_agent_whoami() from public, anon;
grant execute on function public.care_agent_source(), public.care_agent_whoami() to authenticated;
