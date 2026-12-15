-- 039: 끝낸 할 일의 끝낸 때 고치기 (037 다음에 실행. 여러 번 실행해도 안전)
--
-- ○ 를 누른 때가 끝낸 때로 남는데, 나중에 몰아서 누르면 실제로 한 때와 다르다('오늘 한눈에'의 막대도 엉뚱한 자리에 찍힌다).
--   care_set_todo_done_at(id, at) : 그 할 일의 가장 최근 끝냄 기록(되돌린 것 빼고)의 끝낸 때를 바꾼다.
--     - 미래(5분 넘게)와 30일보다 옛날은 받지 않는다(035 care__check_done_at).
--     - 되풀이 할 일은 같은 날(한국 시간) 안에서만: 날이 바뀌면 다음 할 날짜까지 다시 잡아야 해서, 그때는 되돌리고 다시 끝낸다.
--     - 한 번짜리는 날짜도 바꿀 수 있다.
-- 상태: saved(done_at) / not_found / not_done(끝낸 기록 없음) / other_day / future_time / too_old

create or replace function public.care_set_todo_done_at(p_id uuid, p_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_todo public.care_todos;
  v_log  public.care_todo_log;
  v_bad  jsonb := public.care__check_done_at(p_at);
  v_last timestamptz;
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  if p_at is null then
    raise exception 'bad_time' using errcode = '22023';
  end if;
  select * into v_todo from public.care_todos where id = p_id and deleted_at is null for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'id', p_id);
  end if;
  select * into v_log from public.care_todo_log where todo_id = p_id and undone_at is null order by logged_at desc, done_at desc limit 1;
  if not found then
    return jsonb_build_object('status', 'not_done', 'id', p_id);
  end if;
  if v_bad is not null then
    return v_bad || jsonb_build_object('id', p_id);
  end if;
  if v_todo.repeat is not null and (p_at at time zone 'Asia/Seoul')::date <> (v_log.done_at at time zone 'Asia/Seoul')::date then
    return jsonb_build_object('status', 'other_day', 'id', p_id, 'done_at', v_log.done_at);
  end if;
  update public.care_todo_log set done_at = p_at where id = v_log.id;
  -- 할 일의 끝낸 때는 남아 있는 기록 가운데 가장 늦은 것
  select max(done_at) into v_last from public.care_todo_log where todo_id = p_id and undone_at is null;
  update public.care_todos set done_at = v_last where id = p_id;
  return jsonb_build_object('status', 'saved', 'id', p_id, 'done_at', p_at);
end;
$$;

revoke all on function public.care_set_todo_done_at(uuid, timestamptz) from public, anon;
grant execute on function public.care_set_todo_done_at(uuid, timestamptz) to authenticated;
