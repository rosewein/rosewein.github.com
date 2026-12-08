-- 알밤보드 025: 워치 메뉴를 서버가 내려준다
--
-- 024 다음에 실행한다(여러 번 실행해도 안전). 그다음 Edge Function care-watch 를 올린다(docs/WATCH.md).
-- 단축어를 종류마다 만들지 않고 하나만 둔다: 목록을 받아 → 고르고 → 고른 것을 보낸다.
-- 목록이 서버에 있으므로 항목을 더하거나 수유량을 바꿔도 단축어는 고치지 않는다.
--   - care_watch_menu(p_key) : 지금 고를 수 있는 것. {"items": [{"label": "잠들었어요", "code": "sleep"}, …]} / {"denied": true}
--       자는 중이면 "깼어요", 아니면 "잠들었어요". 수유는 화면의 수유량 빠른 선택(care_settings.feed_amounts)대로
--   - care_watch_do(p_key, p_do) : 고른 것 넣기. p_do 는 code(sleep·wake·pee·poo·both·feed:200)나 목록의 label 그대로
--       돌려줌 {"status", "message"} (022 care_watch_sleep · 023 care_watch_record 를 부른다)

create or replace function public.care_watch_menu(p_key text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_key   uuid;
  v_open  boolean;
  v_items jsonb;
begin
  update public.care_watch_keys k set last_used_at = now()
  where k.key_hash = encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex') and k.revoked_at is null
  returning k.id into v_key;
  if v_key is null then
    return jsonb_build_object('denied', true, 'message', '열쇠가 맞지 않아요');
  end if;

  select e.ended_at is null into v_open
  from public.care_events e
  where e.kind = 'sleep' and e.deleted_at is null
  order by e.occurred_at desc limit 1;

  v_items := jsonb_build_array(
    case when coalesce(v_open, false) then jsonb_build_object('label', '깼어요', 'code', 'wake')
         else jsonb_build_object('label', '잠들었어요', 'code', 'sleep') end,
    jsonb_build_object('label', '쉬', 'code', 'pee'),
    jsonb_build_object('label', '응아', 'code', 'poo'),
    jsonb_build_object('label', '쉬+응아', 'code', 'both'));

  return jsonb_build_object('items', v_items || coalesce((
    select jsonb_agg(jsonb_build_object('label', '수유 ' || a.ml || 'ml', 'code', 'feed:' || a.ml) order by a.ml)
    from (select (x #>> '{}')::int as ml
          from jsonb_array_elements(coalesce((select s.value from public.care_settings s where s.key = 'feed_amounts'), '[200, 230, 270]'::jsonb)) x) a
  ), '[]'::jsonb));
end;
$$;

create or replace function public.care_watch_do(p_key text, p_do text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_do text := btrim(coalesce(p_do, ''));
  m    text[];
begin
  -- 목록의 글자 그대로 와도 받는다
  v_do := case v_do when '잠들었어요' then 'sleep' when '깼어요' then 'wake'
                    when '쉬' then 'pee' when '응아' then 'poo' when '쉬+응아' then 'both' else v_do end;
  m := regexp_match(v_do, '^(?:feed:|수유 )(\d{1,3})(?:ml)?$');
  if m is not null then
    return public.care_watch_record(p_key, 'feed', null, m[1]::int);
  elsif v_do in ('sleep', 'wake') then
    return public.care_watch_sleep(p_key, v_do);
  elsif v_do in ('pee', 'poo', 'both') then
    return public.care_watch_record(p_key, 'diaper', v_do);
  end if;
  return jsonb_build_object('status', 'unknown', 'message', '모르는 항목이에요: ' || left(v_do, 20));
end;
$$;

revoke all on function public.care_watch_menu(text)     from public;
revoke all on function public.care_watch_do(text, text) from public;
grant execute on function public.care_watch_menu(text)     to anon, authenticated;
grant execute on function public.care_watch_do(text, text) to anon, authenticated;
