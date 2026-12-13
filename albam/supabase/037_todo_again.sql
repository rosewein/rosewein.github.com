-- 037: 오늘 이미 끝낸 되풀이 할 일을 같은 날 한 번 더 끝내기(보드의 '한 번 더' 버튼)
--
-- care_done_todo 는 오늘 이미 끝낸 되풀이 할 일을 다시 끝내면 'already' 로 돌려보내고 아무것도 남기지 않는다
-- (커넥터의 중복 요청을 막는 데도 쓰이므로 그대로 둔다).
-- 젖병 소독처럼 하루 여러 번 하는 일은 횟수가 남아야 해서, 따로 부르는 함수를 둔다.
--   care_again_todo(id) : 오늘 이미 끝낸 되풀이 할 일에 완료 기록을 한 줄 더 남긴다.
--                         다음 할 날짜(due_date)는 그대로, done_at 은 지금으로. 지난 기록은 건드리지 않는다.
--                         되돌리기는 기존 care_done_todo(id, false) 가 마지막 한 줄을 되돌린다
--                         (prev_due = 지금 due_date, prev_done_at = 바로 앞 완료 때라 그대로 맞는다).
-- 상태: done(count = 오늘 횟수) / not_found / not_repeat(한 번짜리) / not_done_today(오늘 아직 안 끝냄: 보통 끝냄을 쓴다)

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
begin
  select * into v_todo from public.care_todos where id = p_id and deleted_at is null for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'id', p_id);
  end if;
  if v_todo.repeat is null then
    return jsonb_build_object('status', 'not_repeat', 'id', p_id);
  end if;
  if v_todo.done_at is null or (v_todo.done_at at time zone 'Asia/Seoul')::date <> v_today or v_todo.due_date <= v_today then
    return jsonb_build_object('status', 'not_done_today', 'id', p_id);
  end if;
  insert into public.care_todo_log (todo_id, done_at, prev_due, prev_done_at, source)
    values (p_id, now(), v_todo.due_date, v_todo.done_at, p_source);
  update public.care_todos set done_at = greatest(done_at, now()) where id = p_id;
  select count(*) into v_count from public.care_todo_log
    where todo_id = p_id and undone_at is null and (done_at at time zone 'Asia/Seoul')::date = v_today;
  return jsonb_build_object('status', 'done', 'id', p_id, 'title', v_todo.title, 'due_date', v_todo.due_date, 'count', v_count);
end;
$$;

create or replace function public.care_again_todo(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  return public.care__again_todo(p_id, null);
end;
$$;

revoke all on function public.care__again_todo(uuid, text) from public, anon, authenticated;
revoke all on function public.care_again_todo(uuid) from public, anon;
grant execute on function public.care_again_todo(uuid) to authenticated;
