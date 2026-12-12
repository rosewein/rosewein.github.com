-- 033: 커넥터(Claude)로 할 일 고치기 ------------------------------------------
-- id 로 찾은 할 일의 제목·메모·날짜·반복 중 보낸 것만 바꾼다. 보내지 않은 칸은 그대로 둔다.
-- 칸 값을 null 로 보내면 그 칸을 비운다(메모·날짜·반복).
-- 검사는 넣기와 같다: care__save_todo 가 제목·반복 규칙을 확인하고, 지난 날짜는 'past_date',
-- 다른 열린 할 일과 제목이 같으면 'duplicate' 로 돌려준다(p.force = true 면 그래도 바꿈).
-- 보드 화면과 다른 함수는 건드리지 않는다.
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

  v_res := public.care__save_todo(v_new, 'claude');   -- source 는 처음 넣을 때만 정해지고 여기선 바뀌지 않는다
  return v_res || jsonb_build_object('status', 'updated', 'old_title', v_old.title, 'old_due_date', v_old.due_date);
end;
$$;
revoke all on function public.care_agent_update_todo(uuid, jsonb) from public, anon;
grant execute on function public.care_agent_update_todo(uuid, jsonb) to authenticated;
