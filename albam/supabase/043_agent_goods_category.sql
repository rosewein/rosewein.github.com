-- 알밤보드 043: Claude 커넥터로 집안 물건을 넣을 때 분류(아기용 · 식재료 · 생필품 · 세탁·청소 …)도 받는다.
--
-- 042 다음에 실행한다(여러 번 실행해도 안전, 지우는 문장 없음).
-- 분류는 care_goods.place 칸에 둔다(041 에서 '묶음'이라 부르던 칸. 화면은 이 칸으로 물건을 묶어 보여 준다).
--   - care_agent_goods_record(p) : p 에 category 를 더 받는다. 새 물건을 만들 때, 그리고 있던 물건에 그 값을 보냈을 때만 바뀐다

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
  v_place text := nullif(trim(coalesce(p ->> 'category', '')), '');
  v_rate numeric := round(nullif(p ->> 'use_per_day', '')::numeric, 3);
  v_ids  uuid[];
  v_id   uuid;
  v_move uuid;
  v_new  boolean := false;
begin
  perform public.care_agent_require('write');
  if length(v_name) not between 1 and 40 or length(v_key) = 0 or length(v_unit) > 6 or length(v_place) > 10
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
    insert into public.care_goods (id, name, unit, place, url, use_per_day) values (v_id, v_name, coalesce(v_unit, '개'), v_place, v_url, v_rate);
  else
    v_id := v_ids[1];
    update public.care_goods set unit = coalesce(v_unit, unit), place = coalesce(v_place, place), url = coalesce(v_url, url), use_per_day = coalesce(v_rate, use_per_day) where id = v_id;
  end if;
  v_move := public.care__goods_move(v_id, p - 'id');
  return jsonb_build_object('status', 'saved', 'created', v_new, 'move_id', v_move,
    'item', (select x from jsonb_array_elements(public.care__goods() -> 'items') x where x ->> 'id' = v_id::text));
end;
$$;

revoke all on function public.care_agent_goods_record(jsonb) from public, anon;
grant execute on function public.care_agent_goods_record(jsonb) to authenticated;
