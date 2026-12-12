-- 알밤보드 031: 재고(기저귀·분유). 남은 수와 하루에 쓰는 수로 언제 주문할지 본다.
--
-- 030 다음에 실행한다(여러 번 실행해도 안전, 지우는 문장 없음).
--   - care_stock_items : 재고 품목. 기저귀는 단계·상품마다 한 줄("3단계 맥스드라이 밴드", "4단계 맥스드라이 팬티").
--       state  using(쓰는 중, 종류마다 하나) | waiting(다음에 쓸 것)
--       used_from  쓰기 시작한 때. 쓰는 중인 품목만 그 뒤의 기저귀 기록만큼 줄어든다
--   - care_stock_moves : 들고 남. type = count(세어 넣기: 그때 있는 수) | in(들어옴: 더하기) | order(주문함: 오는 중, 아직 재고가 아님)
--   - 남은 수 = 마지막으로 센 수 + 그 뒤 들어온 수 − 그 뒤(쓰기 시작한 뒤) 쓴 수
--       기저귀(매): 기저귀 기록 한 건에 1매
--       분유(통):   수유 기록의 양(ml) ÷ 한 스푼 완성량(scoop_ml) × 한 스푼(scoop_g) ÷ 한 통(pack_g). 모유·유축 수유(detail.method)는 빼고 센다
--       기록 없이 간 기저귀만큼 실제와 벌어진다. 다시 세어 넣으면 그때부터 새로 센다.
--   - care_stock() : {"today", "lead_days", "spare_days", "rates": {"diaper": 7.9, "formula": 905}, "items": [{id, kind, name, size, state, qty, coming,
--                     counted_at, counted_qty, used, per, pack_g, scoop_g, orders: [{id, qty, at}]}]}
--       per 는 분유 한 통으로 타는 완성량(ml). 기저귀는 null
--       qty 는 모자라게 나올 수도 있다(쓰는 중인 것이 0 아래: 다음 것으로 바꿀 때를 놓침). 합치고 날짜를 세는 건 화면이 한다(src/stock.js)
--       rates.diaper 는 어제까지 7일의 하루 평균 기저귀 기록 수, rates.formula 는 하루 평균 분유 수유량(ml)
--   - care_set_stock_item(p) : 넣기·고치기. 새 품목은 qty(지금 있는 수)·coming(오는 중)을 같이 받는다. 그 종류의 첫 품목이면 바로 쓰는 중
--   - care_stock_move(p) : {item_id, type, qty} 세어 넣기 / 들어옴 / 주문함
--   - care_stock_arrive(id, arrived) : 주문한 것이 도착(오는 중 → 들어옴). false 면 되돌리기
--   - care_use_stock_item(id) : 이걸로 바꿔 쓰기. 쓰던 것은 그때 남은 수로 세어 넣고 기다리는 것으로
--   - care_cancel_stock_item(id) : 지우기(취소 표시만)
--   - care_set_stock_days(lead, spare) : 주문 기준(배송 며칠 + 여유 며칠). care_settings 에 둔다

create table if not exists public.care_stock_items (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null default 'diaper' check (kind in ('diaper', 'formula')),
  name       text not null check (length(name) between 1 and 40),
  size       text check (size is null or length(size) between 1 and 10),
  state      text not null default 'waiting' check (state in ('using', 'waiting')),
  used_from  timestamptz,
  pack_g     numeric check (pack_g between 1 and 5000),      -- 분유: 한 통(g)
  scoop_g    numeric check (scoop_g between 0.1 and 100),    -- 분유: 한 스푼(g)
  scoop_ml   numeric check (scoop_ml between 1 and 500),     -- 분유: 한 스푼을 다 탄 완성량(ml)
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  deleted_at timestamptz
);

create table if not exists public.care_stock_moves (
  id         uuid primary key default gen_random_uuid(),
  item_id    uuid not null references public.care_stock_items (id),
  type       text not null check (type in ('count', 'in', 'order')),
  qty        numeric(7, 2) not null check (qty between 0 and 5000),
  at         timestamptz not null default now(),
  created_by uuid default auth.uid(),
  deleted_at timestamptz
);
create index if not exists care_stock_moves_item_idx on public.care_stock_moves (item_id, at desc) where deleted_at is null;

alter table public.care_stock_items enable row level security;
alter table public.care_stock_moves enable row level security;
revoke all on public.care_stock_items, public.care_stock_moves from anon, authenticated;
grant select on public.care_stock_items, public.care_stock_moves to authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'care_stock_items' and policyname = 'care_stock_items_read') then
    create policy care_stock_items_read on public.care_stock_items for select to authenticated using (public.care_is_family());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'care_stock_moves' and policyname = 'care_stock_moves_read') then
    create policy care_stock_moves_read on public.care_stock_moves for select to authenticated using (public.care_is_family());
  end if;
end $$;

insert into public.care_settings (key, value, note) values
  ('stock_lead_days',  '2', '재고: 주문하고 받을 때까지 걸리는 날'),
  ('stock_spare_days', '3', '재고: 다 떨어지기 며칠 전에는 와 있게 할지(여유)')
on conflict (key) do nothing;

-- 품목 하나의 남은 수. 안에서만 쓴다(직접 부르지 못한다).
--   counted_qty·counted_at 마지막으로 센 것(없으면 0, null) / used 그 뒤 쓴 수 / qty 남은 수(0 아래로도 나온다)
create or replace function public.care_stock_qty(p_item uuid, out qty numeric, out counted_qty numeric, out counted_at timestamptz, out used numeric)
language plpgsql stable
set search_path = ''
as $$
declare
  v_item public.care_stock_items;
  v_in   numeric;
  v_from timestamptz;
begin
  select * into v_item from public.care_stock_items where id = p_item;
  select m.qty, m.at into counted_qty, counted_at
  from public.care_stock_moves m
  where m.item_id = p_item and m.type = 'count' and m.deleted_at is null
  order by m.at desc, m.id limit 1;
  counted_qty := coalesce(counted_qty, 0);
  select coalesce(sum(m.qty), 0) into v_in
  from public.care_stock_moves m
  where m.item_id = p_item and m.type = 'in' and m.deleted_at is null and (counted_at is null or m.at > counted_at);
  used := 0;
  v_from := greatest(coalesce(counted_at, '-infinity'), coalesce(v_item.used_from, '-infinity'));
  if v_item.state = 'using' and v_item.kind = 'diaper' then
    select count(*) into used
    from public.care_events e
    where e.kind = 'diaper' and e.deleted_at is null and e.occurred_at <= now() and e.occurred_at > v_from;
  elsif v_item.state = 'using' and v_item.kind = 'formula' then
    select round(coalesce(sum(e.amount_ml), 0) / v_item.scoop_ml * v_item.scoop_g / v_item.pack_g, 2) into used
    from public.care_events e
    where e.kind = 'feed' and e.deleted_at is null and e.occurred_at <= now() and e.occurred_at > v_from
      and coalesce(e.detail ->> 'method', '') not in ('breast', 'pumped');
  end if;
  qty := counted_qty + v_in - used;
end;
$$;

create or replace function public.care_stock()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_from  timestamptz := (v_today - 7)::timestamp at time zone 'Asia/Seoul';
  v_to    timestamptz := v_today::timestamp at time zone 'Asia/Seoul';
  v_rate  numeric;
  v_feed  numeric;
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  select round(count(*) / 7.0, 1) into v_rate
  from public.care_events e
  where e.kind = 'diaper' and e.deleted_at is null and e.occurred_at >= v_from and e.occurred_at < v_to;
  select round(coalesce(sum(e.amount_ml), 0) / 7.0) into v_feed
  from public.care_events e
  where e.kind = 'feed' and e.deleted_at is null and e.occurred_at >= v_from and e.occurred_at < v_to
    and coalesce(e.detail ->> 'method', '') not in ('breast', 'pumped');
  return jsonb_build_object(
    'today', v_today,
    'lead_days', coalesce((select (value #>> '{}')::int from public.care_settings where key = 'stock_lead_days'), 2),
    'spare_days', coalesce((select (value #>> '{}')::int from public.care_settings where key = 'stock_spare_days'), 3),
    'rates', jsonb_build_object('diaper', v_rate, 'formula', v_feed),
    'items', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', i.id, 'kind', i.kind, 'name', i.name, 'size', i.size, 'state', i.state,
               'qty', q.qty, 'counted_qty', q.counted_qty, 'counted_at', q.counted_at, 'used', q.used,
               'per', round(i.pack_g / i.scoop_g * i.scoop_ml), 'pack_g', i.pack_g, 'scoop_g', i.scoop_g,
               'coming', (select coalesce(sum(m.qty), 0) from public.care_stock_moves m where m.item_id = i.id and m.type = 'order' and m.deleted_at is null),
               'orders', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'qty', m.qty, 'at', m.at) order by m.at), '[]'::jsonb)
                          from public.care_stock_moves m where m.item_id = i.id and m.type = 'order' and m.deleted_at is null))
               order by i.kind, i.size nulls last, i.created_at), '[]'::jsonb)
      from public.care_stock_items i, public.care_stock_qty(i.id) q
      where i.deleted_at is null
    ));
end;
$$;

create or replace function public.care_set_stock_item(p jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id     uuid := coalesce(nullif(p ->> 'id', '')::uuid, gen_random_uuid());
  v_kind   text := coalesce(nullif(p ->> 'kind', ''), 'diaper');
  v_name   text := trim(coalesce(p ->> 'name', ''));
  v_size   text := nullif(trim(coalesce(p ->> 'size', '')), '');
  v_qty    numeric := round(nullif(p ->> 'qty', '')::numeric, 2);
  v_coming numeric := round(nullif(p ->> 'coming', '')::numeric, 2);
  v_pack   numeric := nullif(p ->> 'pack_g', '')::numeric;
  v_scoop  numeric := nullif(p ->> 'scoop_g', '')::numeric;
  v_ml     numeric := nullif(p ->> 'scoop_ml', '')::numeric;
  v_new    boolean;
  v_first  boolean;
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  if length(v_name) not between 1 and 40 or v_kind not in ('diaper', 'formula') or length(v_size) > 10
     or v_qty not between 0 and 5000 or v_coming not between 0 and 5000 then
    raise exception 'bad_stock' using errcode = '22023';
  end if;
  -- 분유는 통·스푼 무게와 스푼의 완성량이 있어야 수유량을 통으로 바꿀 수 있다
  if v_kind = 'formula' and (v_pack is null or v_scoop is null or v_ml is null
     or v_pack not between 1 and 5000 or v_scoop not between 0.1 and 100 or v_ml not between 1 and 500) then
    raise exception 'bad_stock' using errcode = '22023';
  end if;
  if v_kind <> 'formula' then v_pack := null; v_scoop := null; v_ml := null; end if;
  v_new := not exists (select 1 from public.care_stock_items where id = v_id);
  if v_new then
    -- 그 종류에 쓰는 중인 것이 없으면 이걸 바로 쓰는 중으로
    v_first := not exists (select 1 from public.care_stock_items where kind = v_kind and state = 'using' and deleted_at is null);
    insert into public.care_stock_items (id, kind, name, size, state, used_from, pack_g, scoop_g, scoop_ml)
    values (v_id, v_kind, v_name, v_size, case when v_first then 'using' else 'waiting' end, case when v_first then now() end, v_pack, v_scoop, v_ml);
    if v_qty is not null then
      insert into public.care_stock_moves (item_id, type, qty) values (v_id, 'count', v_qty);
    end if;
    if v_coming > 0 then
      insert into public.care_stock_moves (item_id, type, qty) values (v_id, 'order', v_coming);
    end if;
  else
    -- 종류는 바꾸지 않는다
    update public.care_stock_items set name = v_name, size = v_size, pack_g = v_pack, scoop_g = v_scoop, scoop_ml = v_ml
    where id = v_id and kind = v_kind and deleted_at is null;
    if not found then
      return jsonb_build_object('status', 'not_found', 'id', v_id);
    end if;
  end if;
  return jsonb_build_object('status', 'saved', 'id', v_id);
end;
$$;

create or replace function public.care_stock_move(p jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id   uuid := coalesce(nullif(p ->> 'id', '')::uuid, gen_random_uuid());
  v_item uuid := nullif(p ->> 'item_id', '')::uuid;
  v_type text := p ->> 'type';
  v_qty  numeric := round(nullif(p ->> 'qty', '')::numeric, 2);
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  if v_type is null or v_type not in ('count', 'in', 'order') or v_qty is null or v_qty not between 0 and 5000
     or (v_type <> 'count' and v_qty = 0) then
    raise exception 'bad_stock' using errcode = '22023';
  end if;
  if not exists (select 1 from public.care_stock_items where id = v_item and deleted_at is null) then
    return jsonb_build_object('status', 'not_found', 'id', v_item);
  end if;
  insert into public.care_stock_moves (id, item_id, type, qty) values (v_id, v_item, v_type, v_qty)
  on conflict (id) do nothing;
  return jsonb_build_object('status', 'saved', 'id', v_id);
end;
$$;

create or replace function public.care_stock_arrive(p_id uuid, p_arrived boolean default true)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  if coalesce(p_arrived, true) then
    update public.care_stock_moves set type = 'in', at = now() where id = p_id and type = 'order' and deleted_at is null;
    return jsonb_build_object('status', case when found then 'arrived' else 'not_found' end, 'id', p_id);
  end if;
  update public.care_stock_moves set type = 'order' where id = p_id and type = 'in' and deleted_at is null;
  return jsonb_build_object('status', case when found then 'undone' else 'not_found' end, 'id', p_id);
end;
$$;

create or replace function public.care_use_stock_item(p_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_item public.care_stock_items;
  v_old  public.care_stock_items;
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  select * into v_item from public.care_stock_items where id = p_id and deleted_at is null for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'id', p_id);
  end if;
  if v_item.state = 'using' then
    return jsonb_build_object('status', 'already', 'id', p_id);
  end if;
  -- 쓰던 것: 지금 남은 수로 세어 넣고(0 아래면 0) 기다리는 것으로
  for v_old in select * from public.care_stock_items where kind = v_item.kind and state = 'using' and deleted_at is null for update loop
    insert into public.care_stock_moves (item_id, type, qty)
    select v_old.id, 'count', greatest(q.qty, 0) from public.care_stock_qty(v_old.id) q;
    update public.care_stock_items set state = 'waiting', used_from = null where id = v_old.id;
  end loop;
  update public.care_stock_items set state = 'using', used_from = now() where id = p_id;
  return jsonb_build_object('status', 'using', 'id', p_id);
end;
$$;

create or replace function public.care_cancel_stock_item(p_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  update public.care_stock_items set deleted_at = now(), state = 'waiting', used_from = null where id = p_id and deleted_at is null;
  return jsonb_build_object('status', case when found then 'cancelled' else 'not_found' end, 'id', p_id);
end;
$$;

create or replace function public.care_set_stock_days(p_lead int, p_spare int)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  if p_lead is null or p_spare is null or p_lead not between 0 and 30 or p_spare not between 0 and 30 then
    raise exception 'bad_stock' using errcode = '22023';
  end if;
  update public.care_settings set value = to_jsonb(p_lead) where key = 'stock_lead_days';
  update public.care_settings set value = to_jsonb(p_spare) where key = 'stock_spare_days';
  return jsonb_build_object('status', 'saved', 'lead_days', p_lead, 'spare_days', p_spare);
end;
$$;

revoke all on function public.care_stock_qty(uuid) from public, anon, authenticated;
revoke all on function public.care_stock() from public, anon;
revoke all on function public.care_set_stock_item(jsonb) from public, anon;
revoke all on function public.care_stock_move(jsonb) from public, anon;
revoke all on function public.care_stock_arrive(uuid, boolean) from public, anon;
revoke all on function public.care_use_stock_item(uuid) from public, anon;
revoke all on function public.care_cancel_stock_item(uuid) from public, anon;
revoke all on function public.care_set_stock_days(int, int) from public, anon;
grant execute on function public.care_stock() to authenticated;
grant execute on function public.care_set_stock_item(jsonb) to authenticated;
grant execute on function public.care_stock_move(jsonb) to authenticated;
grant execute on function public.care_stock_arrive(uuid, boolean) to authenticated;
grant execute on function public.care_use_stock_item(uuid) to authenticated;
grant execute on function public.care_cancel_stock_item(uuid) to authenticated;
grant execute on function public.care_set_stock_days(int, int) to authenticated;
