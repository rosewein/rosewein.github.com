-- 045: 버드(네이버 AI 에이전트) 같은 바깥 브라우저용 '재고·살 것' 읽기 전용 보기
--   care_view_keys           보기 열쇠(원문은 저장하지 않고 sha256 해시만). 끊으려면 revoked_at 을 채운다
--   care_shop_view(p_key)    열쇠가 맞으면 집안 물건 재고와 '사야 할 것' 할 일만 돌려준다
--                            (다른 할 일·육아 기록·가족 이름·id 는 돌려주지 않는다)
-- 로그인 없이 부르므로 anon 에 실행 권한을 준다. 열쇠가 틀리면 {"denied": true} 만 돌려준다.
-- '사야 할 것'은 할 일 분류에 쇼핑이 없어서, 아직 안 끝낸 할 일 중 제목에 아래 말이 든 것으로 고른다.

create table if not exists public.care_view_keys (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  scope        text not null default 'shop' check (scope in ('shop')),
  key_hash     text not null unique,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
alter table public.care_view_keys enable row level security;
revoke all on table public.care_view_keys from public, anon, authenticated;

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
                  else coalesce((t.done_at at time zone 'Asia/Seoul')::date < v_today, true) end))
  );
end;
$function$;

revoke all on function public.care_shop_view(text) from public;
grant execute on function public.care_shop_view(text) to anon, authenticated;

-- 열쇠 만들기(원문은 한 번만 보여 주고 버린다):
--   insert into public.care_view_keys (name, key_hash) values ('버드', encode(sha256(convert_to('<열쇠 원문>', 'UTF8')), 'hex'));
-- 끊기:
--   update public.care_view_keys set revoked_at = now() where name = '버드';
