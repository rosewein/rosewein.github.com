-- 046: 입고 대기함. 버드 같은 바깥 에이전트가 산 물건을 폼으로 넣으면, 재고에 바로 더하지 않고 여기에만 쌓는다.
--   care_goods_inbox                  대기 항목(품목명·산 날짜·수량·단위·금액·가게·메모, 들어올 때 찾은 재고 이름)
--   care_shop_inbox_add(p_key, p)     보기 열쇠(045)가 맞으면 한 건 넣는다. anon 실행 가능. 대기 항목을 넣는 것 말고는 못 한다
--   care_agent_inbox()                커넥터(Claude 등): 대기 중인 것과 최근 7일에 정한 것 보기
--   care_agent_inbox_accept(id, p)    커넥터: 재고로 옮김(care_agent_goods_record 로 '산 것' 기록). 재고에 없는 이름은 p.new=true 일 때만 새로 만든다
--   care_agent_inbox_reject(id)       커넥터: 버림(재고는 그대로)
-- 045 다음에 적용한다.

create table if not exists public.care_goods_inbox (
  id         uuid primary key default gen_random_uuid(),
  key_id     uuid not null references public.care_view_keys (id),
  name       text not null,
  bought_on  date not null,
  qty        numeric not null,
  unit       text,
  price      int,
  store      text,
  note       text,
  match_name text,               -- 넣을 때 이름으로 찾은 재고 물건(하나일 때만)
  status     text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  move_id    uuid,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists care_goods_inbox_key_idx on public.care_goods_inbox (key_id, created_at);
alter table public.care_goods_inbox enable row level security;
revoke all on table public.care_goods_inbox from public, anon, authenticated;

-- 이름이 재고의 물건 하나와 맞으면 그 이름(먼저 똑같은 이름, 없으면 한쪽이 다른 쪽을 품는 것)
create or replace function public.care__goods_match(p_name text)
 returns text
 language sql
 stable
 set search_path to ''
as $function$
  with k as (select public.care_todo_key(p_name) as v),
  same as (select g.name from public.care_goods g, k where g.deleted_at is null and public.care_todo_key(g.name) = k.v),
  near as (select g.name from public.care_goods g, k
           where g.deleted_at is null and length(k.v) > 0
             and (public.care_todo_key(g.name) like '%' || k.v || '%' or k.v like '%' || public.care_todo_key(g.name) || '%'))
  select case when (select count(*) from same) = 1 then (select name from same)
              when (select count(*) from same) = 0 and (select count(*) from near) = 1 then (select name from near) end;
$function$;
revoke all on function public.care__goods_match(text) from public, anon, authenticated;

create or replace function public.care_shop_inbox_add(p_key text, p jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_key   uuid;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_name  text := regexp_replace(trim(coalesce(p ->> 'name', '')), '\s+', ' ', 'g');
  v_on    date;
  v_qty   numeric;
  v_unit  text := nullif(trim(coalesce(p ->> 'unit', '')), '');
  v_price int;
  v_store text := nullif(trim(coalesce(p ->> 'store', '')), '');
  v_note  text := nullif(trim(coalesce(p ->> 'note', '')), '');
  v_match text;
begin
  select k.id into v_key from public.care_view_keys k
  where k.key_hash = encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex')
    and k.scope = 'shop' and k.revoked_at is null;
  if v_key is null then
    return jsonb_build_object('status', 'denied');
  end if;

  begin
    v_on    := coalesce(nullif(trim(coalesce(p ->> 'bought_on', '')), '')::date, v_today);
    v_qty   := round(nullif(trim(coalesce(p ->> 'qty', '')), '')::numeric, 2);
    v_price := nullif(regexp_replace(coalesce(p ->> 'price', ''), '[^0-9]', '', 'g'), '')::int;
  exception when others then
    return jsonb_build_object('status', 'bad', 'message', '날짜·수량·금액을 숫자로 읽지 못했어요');
  end;

  if length(v_name) not between 1 and 40 then
    return jsonb_build_object('status', 'bad', 'message', '품목명은 1~40자로 적어 주세요');
  end if;
  if v_qty is null or v_qty <= 0 or v_qty > 5000 then
    return jsonb_build_object('status', 'bad', 'message', '수량은 0보다 크고 5000 이하로 적어 주세요');
  end if;
  if v_on > v_today or v_on < v_today - 60 then
    return jsonb_build_object('status', 'bad', 'message', '산 날짜는 오늘부터 60일 전 사이여야 해요');
  end if;
  if length(v_unit) > 6 or length(v_store) > 40 or length(v_note) > 100 or v_price > 10000000 then
    return jsonb_build_object('status', 'bad', 'message', '단위는 6자, 가게는 40자, 메모는 100자, 금액은 1천만 원까지예요');
  end if;

  -- 주소가 새더라도 대기함만 쌓이게, 쌓이는 양을 묶는다
  if (select count(*) from public.care_goods_inbox i where i.status = 'pending') >= 50 then
    return jsonb_build_object('status', 'full', 'message', '대기함이 가득 찼어요(50건). 먼저 정리한 뒤에 넣어 주세요');
  end if;
  if (select count(*) from public.care_goods_inbox i where i.key_id = v_key and i.created_at > now() - interval '1 day') >= 30 then
    return jsonb_build_object('status', 'full', 'message', '하루에 30건까지 넣을 수 있어요');
  end if;
  if exists (select 1 from public.care_goods_inbox i
             where i.status = 'pending' and public.care_todo_key(i.name) = public.care_todo_key(v_name)
               and i.bought_on = v_on and i.qty = v_qty and i.price is not distinct from v_price) then
    return jsonb_build_object('status', 'duplicate', 'message', '같은 것이 이미 대기함에 있어요');
  end if;

  v_match := public.care__goods_match(v_name);
  insert into public.care_goods_inbox (key_id, name, bought_on, qty, unit, price, store, note, match_name)
  values (v_key, v_name, v_on, v_qty, v_unit, v_price, v_store, v_note, v_match);
  return jsonb_build_object('status', 'saved', 'match', v_match,
    'message', case when v_match is not null then format('대기함에 넣었어요. 재고의 ''%s''에 더할 후보예요', v_match)
                    else '대기함에 넣었어요. 재고 목록에 없는 이름이라, 넣을지는 집에서 확인한 뒤 정해요' end);
end;
$function$;
revoke all on function public.care_shop_inbox_add(text, jsonb) from public;
grant execute on function public.care_shop_inbox_add(text, jsonb) to anon, authenticated;

create or replace function public.care_agent_inbox()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
begin
  perform public.care_agent_require('read');
  return jsonb_build_object('items', (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', i.id, 'name', i.name, 'bought_on', i.bought_on, 'qty', i.qty, 'unit', i.unit, 'price', i.price,
             'store', i.store, 'note', i.note, 'match', i.match_name, 'status', i.status, 'created_at', i.created_at)
             order by i.status <> 'pending', i.created_at), '[]'::jsonb)
    from public.care_goods_inbox i
    where i.status = 'pending' or i.decided_at > now() - interval '7 days'));
end;
$function$;

create or replace function public.care_agent_inbox_accept(p_id uuid, p jsonb default '{}'::jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_row  public.care_goods_inbox;
  v_name text;
  v_res  jsonb;
begin
  perform public.care_agent_require('write');
  select * into v_row from public.care_goods_inbox i where i.id = p_id and i.status = 'pending' for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  -- 넣을 이름: 직접 준 이름 > 들어올 때 찾은 재고 이름 > 산 이름 그대로
  v_name := coalesce(nullif(trim(coalesce(p ->> 'name', '')), ''), v_row.match_name, v_row.name);
  if public.care__goods_match(v_name) is null and coalesce((p ->> 'new')::boolean, false) is not true then
    return jsonb_build_object('status', 'new_item', 'name', v_name,
      'message', '재고에 없는 이름이에요. 새 물건으로 만들려면 new=true, 다른 이름에 더하려면 name 을 주세요');
  end if;
  v_res := public.care_agent_goods_record(jsonb_strip_nulls(jsonb_build_object(
    'name', v_name, 'type', 'buy', 'qty', coalesce(p ->> 'qty', v_row.qty::text),
    'unit', case when p ? 'unit' then p ->> 'unit' when v_row.match_name is null then v_row.unit end,
    'on_date', v_row.bought_on, 'price', v_row.price, 'store', v_row.store,
    'note', left(concat_ws(' · ', '입고 대기함', nullif(v_row.name, v_name), v_row.note), 100))));
  if v_res ->> 'status' = 'saved' then
    update public.care_goods_inbox set status = 'accepted', move_id = (v_res ->> 'move_id')::uuid, decided_at = now() where id = p_id;
  end if;
  return v_res;
end;
$function$;

create or replace function public.care_agent_inbox_reject(p_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  perform public.care_agent_require('write');
  update public.care_goods_inbox set status = 'rejected', decided_at = now() where id = p_id and status = 'pending';
  return jsonb_build_object('status', case when found then 'rejected' else 'not_found' end);
end;
$function$;

revoke all on function public.care_agent_inbox() from public, anon;
revoke all on function public.care_agent_inbox_accept(uuid, jsonb) from public, anon;
revoke all on function public.care_agent_inbox_reject(uuid) from public, anon;
grant execute on function public.care_agent_inbox() to authenticated;
grant execute on function public.care_agent_inbox_accept(uuid, jsonb) to authenticated;
grant execute on function public.care_agent_inbox_reject(uuid) to authenticated;

-- 045 의 읽기 보기에 대기 중인 항목도 보이게 한다(버드가 같은 것을 두 번 넣지 않도록)
create or replace function public.care_shop_view(p_key text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_key   uuid;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_goods jsonb;
begin
  update public.care_view_keys k set last_used_at = now()
  where k.key_hash = encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex')
    and k.scope = 'shop' and k.revoked_at is null
  returning k.id into v_key;
  if v_key is null then
    return jsonb_build_object('denied', true);
  end if;

  v_goods := public.care__goods() -> 'items';

  return jsonb_build_object(
    'today', v_today,
    'at', now(),
    'goods', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'name', g ->> 'name', 'qty', (g ->> 'qty')::numeric, 'unit', g ->> 'unit', 'place', g ->> 'place',
               'low', (g ->> 'low')::boolean, 'per_day', (g ->> 'per_day')::numeric,
               'days_left', (g ->> 'days_left')::int, 'run_out', g ->> 'run_out', 'url', g ->> 'url',
               'last_buy', g -> 'last_buy')), '[]'::jsonb)
      from jsonb_array_elements(coalesce(v_goods, '[]'::jsonb)) g),
    'shopping', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'title', t.title, 'note', t.note, 'due_date', t.due_date, 'days_left', t.due_date - v_today,
               'repeat', t.repeat)
             order by t.due_date nulls last, t.created_at), '[]'::jsonb)
      from public.care_todos t
      where t.deleted_at is null
        and t.title ~ '(사기|구입|구매|주문|장보기|장 보기)'
        and (case when t.repeat is null then t.done_at is null
                  else coalesce((t.done_at at time zone 'Asia/Seoul')::date < v_today, true) end)),
    'inbox', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'name', i.name, 'bought_on', i.bought_on, 'qty', i.qty, 'unit', i.unit, 'price', i.price,
               'store', i.store, 'match', i.match_name)
             order by i.created_at), '[]'::jsonb)
      from public.care_goods_inbox i
      where i.status = 'pending')
  );
end;
$function$;
