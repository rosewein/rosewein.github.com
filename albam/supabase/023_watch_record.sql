-- 알밤보드 023: 워치에서 수유·기저귀 넣기
--
-- 022 다음에 실행한다(여러 번 실행해도 안전).
-- 022 의 워치 열쇠로 수유와 기저귀도 넣는다(docs/WATCH.md). 잠은 022 의 care_watch_sleep() 그대로.
--   - care_watch_record(p_key, p_kind, p_type, p_ml) : 워치가 부른다(로그인 없이)
--       p_kind = diaper : p_type 은 pee(소변) / poo(대변) / both(둘 다)
--       p_kind = feed   : p_ml 은 먹은 양(10~500). 비우면 지난번 수유량. [지금 저장]과 같은 기록(끝 시각 없음)
--       돌려줌 {"status": …, "message": "기저귀 소변 21:32"}
--       status: saved(넣음) / already(2분 안에 같은 종류가 있어 안 넣음. 두 번 눌렸을 때) / denied(열쇠가 틀리거나 없앤 열쇠)
--     시각은 서버의 지금, source 는 watch. 열쇠로는 여전히 넣기만 된다(읽기·고치기·지우기는 못 한다).

create or replace function public.care_watch_record(p_key text, p_kind text, p_type text default null, p_ml int default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  tz      constant text := 'Asia/Seoul';
  v_now   timestamptz := now();
  v_key   uuid;
  v_ml    int := p_ml;
  v_type  text := nullif(p_type, '');
  v_dup   public.care_events;
  v_text  text;
begin
  if p_kind is null or p_kind not in ('feed', 'diaper') then
    raise exception 'bad_kind' using errcode = '22023';
  end if;
  if p_kind = 'diaper' and coalesce(v_type, '') not in ('pee', 'poo', 'both') then
    raise exception 'bad_diaper_type' using errcode = '22023';
  end if;
  if p_kind = 'feed' and v_ml is not null and (v_ml < 10 or v_ml > 500) then
    raise exception 'bad_amount' using errcode = '22023';
  end if;

  update public.care_watch_keys k set last_used_at = v_now
  where k.key_hash = encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex') and k.revoked_at is null
  returning k.id into v_key;
  if v_key is null then
    return jsonb_build_object('status', 'denied', 'message', '열쇠가 맞지 않아요');
  end if;

  -- 두 번 눌렸을 때: 2분 안에 같은 종류가 있으면 넣지 않는다
  select e.* into v_dup
  from public.care_events e
  where e.kind = p_kind and e.deleted_at is null
    and e.occurred_at > v_now - interval '2 minutes' and e.occurred_at <= v_now + interval '5 minutes'
  order by e.occurred_at desc limit 1;
  if found then
    return jsonb_build_object('status', 'already', 'id', v_dup.id,
      'message', '방금 넣었어요 ' || to_char(v_dup.occurred_at at time zone tz, 'HH24:MI'));
  end if;

  if p_kind = 'diaper' then
    insert into public.care_events (kind, occurred_at, detail, source, recorded_by)
    values ('diaper', v_now, jsonb_build_object('type', v_type), 'watch', null);
    v_text := '기저귀 ' || case v_type when 'pee' then '소변' when 'poo' then '대변' else '소변+대변' end;
  else
    if v_ml is null then
      select e.amount_ml into v_ml
      from public.care_events e
      where e.kind = 'feed' and e.deleted_at is null and e.amount_ml is not null
      order by e.occurred_at desc limit 1;
    end if;
    insert into public.care_events (kind, occurred_at, amount_ml, detail, source, recorded_by)
    values ('feed', v_now, v_ml, '{}'::jsonb, 'watch', null);
    v_text := '수유' || coalesce(' ' || v_ml || 'ml', '');
  end if;

  return jsonb_build_object('status', 'saved', 'message', v_text || ' ' || to_char(v_now at time zone tz, 'HH24:MI'));
end;
$$;

revoke all on function public.care_watch_record(text, text, text, int) from public;
grant execute on function public.care_watch_record(text, text, text, int) to anon, authenticated;
