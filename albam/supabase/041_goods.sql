-- 알밤보드 041: 집안 물건 재고(화장지·세제처럼 기록으로는 줄지 않는 것). 산 것·쓴 것·센 것을 적어 남은 수와 줄어드는 빠르기를 본다.
--
-- 040 다음에 실행한다(여러 번 실행해도 안전, 지우는 문장 없음).
-- 기저귀·분유(031)는 기저귀·수유 기록만큼 저절로 줄지만, 집안 물건은 그런 기록이 없어 따로 둔다.
--   - care_goods       : 물건. unit 세는 말("롤", "장", "kg"), place 묶음("욕실", 없어도 됨), low_at 이만큼 남으면 살 때(없으면 1), url 상품 주소
--       use_per_day  하루에 쓰는 수를 아는 것("드라이 시트는 하루 한 장"). 적어 두면 날마다 그만큼 저절로 줄어든다. 모르면 비운다
--   - care_goods_moves : 들고 남. 날짜(on_date, 서울)는 지난 날로도 넣는다("12월 4일에 샀어")
--       buy   샀어요: 더하기. 값(price, 원)과 산 곳(store)을 같이 적을 수 있다
--       use   썼어요: 빼기("하나 뜯었어요")
--       count 다시 세기: 그날 있는 수. 그 전까지의 셈보다 적으면 그만큼 쓴 것으로 친다
--   - 남은 수 = 날짜 순으로 따라가며 더하고 빼고(0 아래로는 안 내려간다), 센 날에는 센 수로 맞춘다.
--       use_per_day 가 있으면 날이 지난 만큼 더 뺀다(오늘까지)
--   - 하루에 쓰는 수(per_day) = use_per_day 가 있으면 그 수(rate_from = 'set'),
--       없으면 쓴 수(썼어요 + 세어서 줄어든 만큼) ÷ (처음 적은 날 ~ 마지막으로 쓴 것이 드러난 날)(rate_from = 'seen')
--       쓴 것이 한 번도 드러나지 않았거나 하루가 안 지났으면 null("언제 떨어질지 아직 몰라요")
--   - care_goods() : {"today", "items": [{id, name, unit, place, low_at, url, use_per_day, qty, low, per_day, rate_from, days_left, run_out,
--                     last_buy: {on_date, qty, price, store} | null}]}
--       low = 남은 수가 low_at 이하(살 때). days_left·run_out 은 per_day 가 있을 때만
--   - care_goods_log(id) : {"status", "log": [{id, type, on_date, qty, price, store, note, left}]} 최근 것부터 60건. left 는 그 일 뒤에 남은 수
--   - care_set_goods(p) : 넣기·고치기. 새 물건은 first({type, qty, on_date, price, store})를 같이 받는다
--   - care_goods_move(p) : {goods_id, type, qty, on_date?, price?, store?, note?}
--   - care_cancel_goods_move(id, cancel) : 들고 남 한 건 지우기(취소 표시만). false 면 되살리기
--   - care_cancel_goods(id) : 물건 지우기(취소 표시만)

create table if not exists public.care_goods (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(name) between 1 and 40),
  unit       text not null default '개' check (length(unit) between 1 and 6),
  place      text check (place is null or length(place) between 1 and 10),
  low_at     numeric(7, 2) not null default 1 check (low_at between 0 and 5000),
  url        text check (url is null or (length(url) <= 500 and url ~ '^https?://')),
  use_per_day numeric(8, 3) check (use_per_day > 0 and use_per_day <= 5000),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  deleted_at timestamptz
);

create table if not exists public.care_goods_moves (
  id         uuid primary key default gen_random_uuid(),
  goods_id   uuid not null references public.care_goods (id),
  type       text not null check (type in ('buy', 'use', 'count')),
  qty        numeric(7, 2) not null check (qty between 0 and 5000),
  on_date    date not null default ((now() at time zone 'Asia/Seoul')::date),
  price      int check (price between 0 and 100000000),
  store      text check (store is null or length(store) between 1 and 40),
  note       text check (note is null or length(note) between 1 and 100),
  at         timestamptz not null default now(),
  created_by uuid default auth.uid(),
  deleted_at timestamptz
);
create index if not exists care_goods_moves_goods_idx on public.care_goods_moves (goods_id, on_date, at) where deleted_at is null;

alter table public.care_goods enable row level security;
alter table public.care_goods_moves enable row level security;
revoke all on public.care_goods, public.care_goods_moves from anon, authenticated;
grant select on public.care_goods, public.care_goods_moves to authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'care_goods' and policyname = 'care_goods_read') then
    create policy care_goods_read on public.care_goods for select to authenticated using (public.care_is_family());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'care_goods_moves' and policyname = 'care_goods_moves_read') then
    create policy care_goods_moves_read on public.care_goods_moves for select to authenticated using (public.care_is_family());
  end if;
  -- OAuth 토큰(Claude 커넥터)은 표를 직접 읽고 쓰지 못한다(032 가 그때 있던 표에 붙인 것과 같은 제한)
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'care_goods' and policyname = 'no_oauth_clients') then
    create policy no_oauth_clients on public.care_goods as restrictive for all to authenticated
      using ((auth.jwt() ->> 'client_id') is null) with check ((auth.jwt() ->> 'client_id') is null);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'care_goods_moves' and policyname = 'no_oauth_clients') then
    create policy no_oauth_clients on public.care_goods_moves as restrictive for all to authenticated
      using ((auth.jwt() ->> 'client_id') is null) with check ((auth.jwt() ->> 'client_id') is null);
  end if;
end $$;

-- 물건 하나의 들고 남을 날짜 순으로 따라간다. 안에서만 쓴다(직접 부르지 못한다).
--   qty 남은 수 / used 쓴 수(썼어요 + 세어서 줄어든 만큼) / first_on 처음 적은 날 / seen_on 마지막으로 쓴 것이 드러난 날
--   log 들고 남마다 그 뒤에 남은 수(left)를 붙인 목록(오래된 것부터)
create or replace function public.care_goods_walk(p_goods uuid, out qty numeric, out used numeric, out first_on date, out seen_on date, out log jsonb)
language plpgsql stable
set search_path = ''
as $$
declare
  m public.care_goods_moves;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_rate  numeric := (select g.use_per_day from public.care_goods g where g.id = p_goods);
  v_prev  date;
begin
  qty := 0; used := 0; log := '[]'::jsonb;
  for m in select * from public.care_goods_moves x where x.goods_id = p_goods and x.deleted_at is null order by x.on_date, x.at, x.id loop
    -- 하루에 쓰는 수를 적어 둔 물건: 앞의 일부터 이날까지 지난 만큼 줄인다
    if v_rate is not null and v_prev is not null then
      qty := greatest(qty - v_rate * (m.on_date - v_prev), 0);
    end if;
    v_prev := m.on_date;
    if m.type = 'buy' then
      qty := qty + m.qty;
    elsif m.type = 'use' then
      used := used + least(m.qty, qty);
      qty := greatest(qty - m.qty, 0);
      seen_on := m.on_date;
    else
      -- 처음 적은 것이 '세기'면 견줄 것이 없다. 그 뒤로는 셈보다 적은 만큼 쓴 것
      if first_on is not null and m.qty < qty then
        used := used + (qty - m.qty);
        seen_on := m.on_date;
      end if;
      qty := m.qty;
    end if;
    first_on := coalesce(first_on, m.on_date);
    log := log || jsonb_build_object('id', m.id, 'type', m.type, 'on_date', m.on_date, 'qty', m.qty,
                                     'price', m.price, 'store', m.store, 'note', m.note, 'left', round(qty, 2));
  end loop;
  if v_rate is not null and v_prev is not null and v_today > v_prev then
    qty := greatest(qty - v_rate * (v_today - v_prev), 0);
  end if;
  qty := round(qty, 2);
end;
$$;

-- care_goods() 의 안쪽(검사 없음, 직접 부르지 못한다). Claude 커넥터용 함수(042)도 이것을 쓴다
create or replace function public.care__goods()
returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  return jsonb_build_object(
    'today', v_today,
    'items', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', g.id, 'name', g.name, 'unit', g.unit, 'place', g.place, 'low_at', g.low_at, 'url', g.url, 'use_per_day', g.use_per_day,
               'qty', w.qty, 'low', w.qty <= g.low_at,
               'per_day', r.per_day, 'rate_from', case when g.use_per_day is not null then 'set' when r.per_day is not null then 'seen' end,
               'days_left', case when r.per_day > 0 then floor(w.qty / r.per_day) end,
               'run_out', case when r.per_day > 0 then v_today + floor(w.qty / r.per_day)::int end,
               'last_buy', (select jsonb_build_object('on_date', m.on_date, 'qty', m.qty, 'price', m.price, 'store', m.store)
                            from public.care_goods_moves m
                            where m.goods_id = g.id and m.type = 'buy' and m.deleted_at is null
                            order by m.on_date desc, m.at desc limit 1))
               order by g.place nulls last, g.name), '[]'::jsonb)
      from public.care_goods g,
           public.care_goods_walk(g.id) w,
           lateral (select coalesce(g.use_per_day, case when w.used > 0 and w.seen_on > w.first_on then round(w.used / (w.seen_on - w.first_on), 4) end) as per_day) r
      where g.deleted_at is null
    ));
end;
$$;

create or replace function public.care_goods()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  return public.care__goods();
end;
$$;

create or replace function public.care_goods_log(p_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  if not exists (select 1 from public.care_goods where id = p_id and deleted_at is null) then
    return jsonb_build_object('status', 'not_found', 'id', p_id, 'log', '[]'::jsonb);
  end if;
  return jsonb_build_object('status', 'ok', 'id', p_id, 'log', (
    select coalesce(jsonb_agg(x.e order by x.n desc), '[]'::jsonb)
    from (select e, n from public.care_goods_walk(p_id) w, jsonb_array_elements(w.log) with ordinality as t(e, n)
          order by n desc limit 60) x));
end;
$$;

-- 들고 남 한 건의 검사와 넣기. 안에서만 쓴다(care_set_goods 의 first 와 care_goods_move 가 같이 쓴다)
create or replace function public.care__goods_move(p_goods uuid, p jsonb)
returns uuid
language plpgsql volatile
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_id    uuid := coalesce(nullif(p ->> 'id', '')::uuid, gen_random_uuid());
  v_type  text := p ->> 'type';
  v_qty   numeric := round(nullif(p ->> 'qty', '')::numeric, 2);
  v_on    date := coalesce(nullif(p ->> 'on_date', '')::date, v_today);
  v_price int := nullif(p ->> 'price', '')::int;
  v_store text := nullif(trim(coalesce(p ->> 'store', '')), '');
  v_note  text := nullif(trim(coalesce(p ->> 'note', '')), '');
begin
  if v_type is null or v_type not in ('buy', 'use', 'count') or v_qty is null or v_qty not between 0 and 5000
     or (v_type <> 'count' and v_qty = 0) or v_on > v_today or v_on < v_today - 3650
     or v_price not between 0 and 100000000 or length(v_store) > 40 or length(v_note) > 100 then
    raise exception 'bad_goods' using errcode = '22023';
  end if;
  -- 값과 산 곳은 산 것에만
  if v_type <> 'buy' then v_price := null; v_store := null; end if;
  insert into public.care_goods_moves (id, goods_id, type, qty, on_date, price, store, note)
  values (v_id, p_goods, v_type, v_qty, v_on, v_price, v_store, v_note)
  on conflict (id) do nothing;
  return v_id;
end;
$$;

create or replace function public.care_set_goods(p jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id    uuid := coalesce(nullif(p ->> 'id', '')::uuid, gen_random_uuid());
  v_name  text := trim(coalesce(p ->> 'name', ''));
  v_unit  text := coalesce(nullif(trim(coalesce(p ->> 'unit', '')), ''), '개');
  v_place text := nullif(trim(coalesce(p ->> 'place', '')), '');
  v_low   numeric := coalesce(round(nullif(p ->> 'low_at', '')::numeric, 2), 1);
  v_url   text := nullif(trim(coalesce(p ->> 'url', '')), '');
  v_rate  numeric := round(nullif(p ->> 'use_per_day', '')::numeric, 3);
  v_move  uuid;
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  if length(v_name) not between 1 and 40 or length(v_unit) > 6 or length(v_place) > 10 or v_low not between 0 and 5000
     or length(v_url) > 500 or v_url !~ '^https?://' or v_rate <= 0 or v_rate > 5000 then
    raise exception 'bad_goods' using errcode = '22023';
  end if;
  if not exists (select 1 from public.care_goods where id = v_id) then
    insert into public.care_goods (id, name, unit, place, low_at, url, use_per_day) values (v_id, v_name, v_unit, v_place, v_low, v_url, v_rate);
    if jsonb_typeof(p -> 'first') = 'object' then
      v_move := public.care__goods_move(v_id, p -> 'first');
    end if;
    return jsonb_build_object('status', 'saved', 'id', v_id, 'move_id', v_move);
  end if;
  update public.care_goods set name = v_name, unit = v_unit, place = v_place, low_at = v_low, url = v_url, use_per_day = v_rate
  where id = v_id and deleted_at is null;
  return jsonb_build_object('status', case when found then 'saved' else 'not_found' end, 'id', v_id);
end;
$$;

create or replace function public.care_goods_move(p jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_goods uuid := nullif(p ->> 'goods_id', '')::uuid;
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  if not exists (select 1 from public.care_goods where id = v_goods and deleted_at is null) then
    return jsonb_build_object('status', 'not_found', 'id', v_goods);
  end if;
  return jsonb_build_object('status', 'saved', 'id', public.care__goods_move(v_goods, p));
end;
$$;

create or replace function public.care_cancel_goods_move(p_id uuid, p_cancel boolean default true)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  if coalesce(p_cancel, true) then
    update public.care_goods_moves set deleted_at = now() where id = p_id and deleted_at is null;
    return jsonb_build_object('status', case when found then 'cancelled' else 'not_found' end, 'id', p_id);
  end if;
  update public.care_goods_moves set deleted_at = null where id = p_id and deleted_at is not null;
  return jsonb_build_object('status', case when found then 'restored' else 'not_found' end, 'id', p_id);
end;
$$;

create or replace function public.care_cancel_goods(p_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;
  update public.care_goods set deleted_at = now() where id = p_id and deleted_at is null;
  return jsonb_build_object('status', case when found then 'cancelled' else 'not_found' end, 'id', p_id);
end;
$$;

revoke all on function public.care_goods_walk(uuid) from public, anon, authenticated;
revoke all on function public.care__goods_move(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.care__goods() from public, anon, authenticated;
revoke all on function public.care_goods() from public, anon;
revoke all on function public.care_goods_log(uuid) from public, anon;
revoke all on function public.care_set_goods(jsonb) from public, anon;
revoke all on function public.care_goods_move(jsonb) from public, anon;
revoke all on function public.care_cancel_goods_move(uuid, boolean) from public, anon;
revoke all on function public.care_cancel_goods(uuid) from public, anon;
grant execute on function public.care_goods() to authenticated;
grant execute on function public.care_goods_log(uuid) to authenticated;
grant execute on function public.care_set_goods(jsonb) to authenticated;
grant execute on function public.care_goods_move(jsonb) to authenticated;
grant execute on function public.care_cancel_goods_move(uuid, boolean) to authenticated;
grant execute on function public.care_cancel_goods(uuid) to authenticated;
