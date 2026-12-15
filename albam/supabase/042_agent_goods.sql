-- 알밤보드 042: Claude 커넥터로 집안 물건 재고를 말로 넣는다("오늘 화장지 30롤을 코스트코에서 22490원에 샀어").
--
-- 041 다음에 실행한다(여러 번 실행해도 안전, 지우는 문장 없음).
-- OAuth 토큰은 care_is_family() 가 false 라 보드의 함수(care_goods …)를 못 부른다. Claude 전용 함수(care_agent_*)가
-- 사람별 단계(읽기/쓰기)를 확인하고 같은 안쪽 함수(041 의 care__goods, care__goods_move)를 쓴다(032 의 할 일과 같은 얼개).
--   - care_agent_goods() : 읽기. care_goods() 와 같은 모양
--   - care_agent_goods_record(p) : 쓰기. {name, type(buy|use|count), qty, on_date?, price?, store?, note?, unit?, use_per_day?, url?}
--       이름으로 물건을 찾는다(띄어쓰기·대소문자 무시. 똑같은 이름이 먼저, 없으면 한쪽이 다른 쪽을 품는 것)
--       status  saved      넣음. created = 새 물건을 만들었는가, move_id, 그리고 그 물건의 지금 모습(item)
--               ambiguous  여럿이 걸림 → candidates(이름들)에서 사용자에게 고르게 한다
--               not_found  없는 물건인데 '썼어요'라 만들지 않음
--       unit·use_per_day·url 은 새 물건을 만들 때, 그리고 있던 물건에 그 값을 보냈을 때만 바뀐다
--   - care_agent_goods_undo(move_id) : 쓰기. 방금 넣은 들고 남 한 건을 지운다(취소 표시)

create or replace function public.care_agent_goods()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform public.care_agent_require('read');
  return public.care__goods();
end;
$$;

create or replace function public.care_agent_goods_record(p jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_name text := trim(coalesce(p ->> 'name', ''));
  v_key  text := public.care_todo_key(p ->> 'name');
  v_type text := p ->> 'type';
  v_unit text := nullif(trim(coalesce(p ->> 'unit', '')), '');
  v_url  text := nullif(trim(coalesce(p ->> 'url', '')), '');
  v_rate numeric := round(nullif(p ->> 'use_per_day', '')::numeric, 3);
  v_ids  uuid[];
  v_id   uuid;
  v_move uuid;
  v_new  boolean := false;
begin
  perform public.care_agent_require('write');
  if length(v_name) not between 1 and 40 or length(v_key) = 0 or length(v_unit) > 6
     or length(v_url) > 500 or v_url !~ '^https?://' or v_rate <= 0 or v_rate > 5000 then
    raise exception 'bad_goods' using errcode = '22023';
  end if;
  -- 똑같은 이름이 먼저, 없으면 한쪽이 다른 쪽을 품는 것("코스트코 화장지" ↔ "화장지")
  select array_agg(g.id) into v_ids from public.care_goods g where g.deleted_at is null and public.care_todo_key(g.name) = v_key;
  if v_ids is null then
    select array_agg(g.id) into v_ids from public.care_goods g
    where g.deleted_at is null
      and (public.care_todo_key(g.name) like '%' || v_key || '%' or v_key like '%' || public.care_todo_key(g.name) || '%');
  end if;
  if array_length(v_ids, 1) > 1 then
    return jsonb_build_object('status', 'ambiguous', 'candidates',
      (select jsonb_agg(g.name order by g.name) from public.care_goods g where g.id = any (v_ids)));
  end if;
  if v_ids is null then
    if v_type = 'use' then
      return jsonb_build_object('status', 'not_found', 'name', v_name);
    end if;
    v_id := gen_random_uuid();
    v_new := true;
    insert into public.care_goods (id, name, unit, url, use_per_day) values (v_id, v_name, coalesce(v_unit, '개'), v_url, v_rate);
  else
    v_id := v_ids[1];
    update public.care_goods set unit = coalesce(v_unit, unit), url = coalesce(v_url, url), use_per_day = coalesce(v_rate, use_per_day) where id = v_id;
  end if;
  v_move := public.care__goods_move(v_id, p - 'id');
  return jsonb_build_object('status', 'saved', 'created', v_new, 'move_id', v_move,
    'item', (select x from jsonb_array_elements(public.care__goods() -> 'items') x where x ->> 'id' = v_id::text));
end;
$$;

create or replace function public.care_agent_goods_undo(p_move_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform public.care_agent_require('write');
  update public.care_goods_moves set deleted_at = now() where id = p_move_id and deleted_at is null;
  return jsonb_build_object('status', case when found then 'cancelled' else 'not_found' end, 'id', p_move_id);
end;
$$;

revoke all on function public.care_agent_goods() from public, anon;
revoke all on function public.care_agent_goods_record(jsonb) from public, anon;
revoke all on function public.care_agent_goods_undo(uuid) from public, anon;
grant execute on function public.care_agent_goods() to authenticated;
grant execute on function public.care_agent_goods_record(jsonb) to authenticated;
grant execute on function public.care_agent_goods_undo(uuid) to authenticated;
