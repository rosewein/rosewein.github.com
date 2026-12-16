-- 001_care_schema.sql 시험. tests/sql/run.sh 가 부른다.
\set ON_ERROR_STOP on
\set QUIET on

insert into auth.users values
  ('11111111-1111-1111-1111-111111111111', 'izzy@example.com'),
  ('22222222-2222-2222-2222-222222222222', 'stranger@example.com');
insert into public.care_family (user_id, name) values ('11111111-1111-1111-1111-111111111111', '이지');

create function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin
  if not ok then raise exception 'FAIL: %', label; end if;
  raise notice 'ok - %', label;
end $$;

-- ── 로그인 안 한 사람(anon) ─────────────────────────────
set role anon;
do $$ begin
  perform 1 from public.care_events;
  raise exception 'FAIL: anon read events';
exception when insufficient_privilege then raise notice 'ok - anon cannot read events';
end $$;
do $$ begin
  perform public.care_summary();
  raise exception 'FAIL: anon summary';
exception when insufficient_privilege then raise notice 'ok - anon cannot call summary';
end $$;
do $$ begin
  perform public.care_add_event('{"kind":"feed","amount_ml":100}');
  raise exception 'FAIL: anon add';
exception when insufficient_privilege then raise notice 'ok - anon cannot add';
end $$;
reset role;

-- ── 가족이 아닌 로그인 사용자 ────────────────────────────
set role authenticated;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_add_event('{"kind":"feed","amount_ml":100}');
  raise exception 'FAIL: stranger add';
exception when insufficient_privilege then raise notice 'ok - non-family cannot add';
end $$;
do $$ begin
  perform public.care_set_feed_amounts(array[100]);
  raise exception 'FAIL: stranger set amounts';
exception when insufficient_privilege then raise notice 'ok - non-family cannot change feed amounts';
end $$;
do $$ begin
  perform public.care_summary();
  raise exception 'FAIL: stranger summary';
exception when insufficient_privilege then raise notice 'ok - non-family cannot read summary';
end $$;
do $$ begin
  insert into public.care_events (kind, occurred_at) values ('feed', now());
  raise exception 'FAIL: direct insert';
exception when insufficient_privilege then raise notice 'ok - no direct insert';
end $$;

-- ── 가족 ────────────────────────────────────────────────
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';

do $$ begin
  insert into public.care_events (kind, occurred_at) values ('feed', now());
  raise exception 'FAIL: family direct insert';
exception when insufficient_privilege then raise notice 'ok - family writes only through functions';
end $$;

do $$
declare r jsonb; s jsonb;
begin
  -- 빈 상태 요약
  s := public.care_summary();
  perform pg_temp.check(s -> 'last_feed' = 'null'::jsonb, 'empty summary has null last_feed');
  perform pg_temp.check((s #>> '{today,feed_count}')::int = 0, 'empty today count 0');

  r := public.care_add_event(jsonb_build_object('id', 'aaaaaaaa-0000-0000-0000-000000000001', 'kind', 'feed',
         'amount_ml', 160, 'occurred_at', now() - interval '30 minutes'));
  perform pg_temp.check(r ->> 'status' = 'saved', 'feed saved');

  -- 같은 id 재전송 → 한 번만
  r := public.care_add_event(jsonb_build_object('id', 'aaaaaaaa-0000-0000-0000-000000000001', 'kind', 'feed',
         'amount_ml', 160, 'occurred_at', now() - interval '30 minutes'));
  perform pg_temp.check(r ->> 'status' = 'saved' and (r ->> 'repeat')::boolean, 'resend is idempotent');
  perform pg_temp.check((select count(*) from public.care_events) = 1, 'only one row after resend');

  -- 10분 안 같은 종류 → 확인
  r := public.care_add_event(jsonb_build_object('kind', 'feed', 'amount_ml', 120, 'occurred_at', now() - interval '25 minutes'));
  perform pg_temp.check(r ->> 'status' = 'confirm', 'duplicate within window asks to confirm');
  perform pg_temp.check((r #>> '{existing,ml}')::int = 160, 'confirm returns existing record');
  perform pg_temp.check((select count(*) from public.care_events) = 1, 'confirm does not save');

  -- force 로 저장
  r := public.care_add_event(jsonb_build_object('id', 'aaaaaaaa-0000-0000-0000-000000000002', 'kind', 'feed',
         'amount_ml', 120, 'occurred_at', now() - interval '25 minutes', 'force', true));
  perform pg_temp.check(r ->> 'status' = 'saved', 'force saves');

  -- 다른 종류는 확인 안 함
  r := public.care_add_event(jsonb_build_object('kind', 'diaper', 'detail', jsonb_build_object('type', 'poo'),
         'occurred_at', now() - interval '20 minutes', 'source', 'living_room_voice', 'voice_text', '기저귀 대변'));
  perform pg_temp.check(r ->> 'status' = 'saved', 'diaper saved without confirm');

  -- 잘못된 기저귀 종류
  begin
    perform public.care_add_event('{"kind":"diaper","detail":{"type":"x"}}');
    raise exception 'FAIL: bad diaper type accepted';
  exception when invalid_parameter_value then raise notice 'ok - bad diaper type rejected';
  end;

  -- 미래 시각
  begin
    perform public.care_add_event(jsonb_build_object('kind', 'feed', 'occurred_at', now() + interval '1 hour'));
    raise exception 'FAIL: future accepted';
  exception when invalid_parameter_value then raise notice 'ok - future time rejected';
  end;

  -- 나중에 넣은 기록(3시간 전)은 마지막 수유를 바꾸지 않는다
  r := public.care_add_event(jsonb_build_object('id', 'aaaaaaaa-0000-0000-0000-000000000003', 'kind', 'feed',
         'amount_ml', 90, 'occurred_at', now() - interval '3 hours'));
  s := public.care_summary();
  perform pg_temp.check((s #>> '{last_feed,id}') = 'aaaaaaaa-0000-0000-0000-000000000002', 'late entry keeps real-time order');
  perform pg_temp.check(s -> 'feed_amounts' = '[200, 230, 270]'::jsonb, 'default feed amounts: ' || (s -> 'feed_amounts')::text);
  perform pg_temp.check(not (s ? 'recent_feed_amounts'), 'recent_feed_amounts replaced by feed_amounts');

  -- 수유량 빠른 선택 바꾸기: 정렬·중복 제거
  r := public.care_set_feed_amounts(array[220, 190, 190, 210]);
  perform pg_temp.check(r -> 'feed_amounts' = '[190, 210, 220]'::jsonb, 'feed amounts sorted and deduped');
  perform pg_temp.check(public.care_summary() -> 'feed_amounts' = '[190, 210, 220]'::jsonb, 'summary shows new feed amounts');
  begin
    perform public.care_set_feed_amounts(array[5]);
    raise exception 'FAIL: tiny amount accepted';
  exception when invalid_parameter_value then raise notice 'ok - feed amount out of range rejected';
  end;
  begin
    perform public.care_set_feed_amounts(array[]::int[]);
    raise exception 'FAIL: empty amounts accepted';
  exception when invalid_parameter_value then raise notice 'ok - empty feed amounts rejected';
  end;
  perform pg_temp.check(s #>> '{last_diaper,type}' = 'poo', 'last diaper type');
  perform pg_temp.check((s -> 'recent' -> 0 ->> 'kind') = 'diaper', 'recent sorted by occurred_at');

  -- 수면: 끝이 시작보다 앞이면 거절
  begin
    perform public.care_add_event(jsonb_build_object('kind', 'sleep', 'occurred_at', now() - interval '1 hour', 'ended_at', now() - interval '2 hours'));
    raise exception 'FAIL: reversed sleep accepted';
  exception when invalid_parameter_value then raise notice 'ok - reversed sleep rejected';
  end;
  r := public.care_add_event(jsonb_build_object('kind', 'sleep', 'occurred_at', now() - interval '2 hours', 'ended_at', now() - interval '1 hour'));
  perform pg_temp.check(r ->> 'status' = 'saved', 'sleep with range saved');

  -- 취소: 지우지 않고 표시만
  r := public.care_cancel_event('aaaaaaaa-0000-0000-0000-000000000002');
  perform pg_temp.check(r ->> 'status' = 'cancelled', 'cancel works');
  perform pg_temp.check((select deleted_at is not null from public.care_events where id = 'aaaaaaaa-0000-0000-0000-000000000002'), 'cancelled row kept with deleted_at');
  s := public.care_summary();
  perform pg_temp.check((s #>> '{last_feed,id}') = 'aaaaaaaa-0000-0000-0000-000000000001', 'cancelled feed leaves summary');
  r := public.care_cancel_event('aaaaaaaa-0000-0000-0000-000000000002');
  perform pg_temp.check(r ->> 'status' = 'already_cancelled', 'cancel twice reports already_cancelled');
  r := public.care_cancel_event('aaaaaaaa-0000-0000-0000-00000000ffff');
  perform pg_temp.check(r ->> 'status' = 'not_found', 'cancel unknown id');

  -- recorded_by 가 채워진다
  perform pg_temp.check((select recorded_by from public.care_events where id = 'aaaaaaaa-0000-0000-0000-000000000001')
                        = '11111111-1111-1111-1111-111111111111', 'recorded_by is set');
end $$;

reset role;

-- ── 하루 끊는 시각 ──────────────────────────────────────
-- 서울 기준 오늘 00:10, 어제 23:50 수유. 자정 기준이면 오늘 1회, 새벽 5시 기준이면(지금이 5시 이후라고 가정 못 하므로) day_start 만 확인
truncate public.care_event_history, public.care_events;
insert into public.care_events (kind, occurred_at, amount_ml) values
  ('feed', (date_trunc('day', now() at time zone 'Asia/Seoul') + interval '10 minutes') at time zone 'Asia/Seoul', 100),
  ('feed', (date_trunc('day', now() at time zone 'Asia/Seoul') - interval '10 minutes') at time zone 'Asia/Seoul', 80);
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare s jsonb := public.care_summary();
begin
  perform pg_temp.check((s ->> 'day_start')::timestamptz = (date_trunc('day', now() at time zone 'Asia/Seoul')) at time zone 'Asia/Seoul',
                        'day starts at Seoul midnight');
  perform pg_temp.check((s #>> '{today,feed_count}')::int = case when now() >= (s ->> 'day_start')::timestamptz + interval '10 minutes' then 1 else 0 end,
                        'yesterday 23:50 not counted today');
end $$;
reset role;
update public.care_settings set value = '5' where key = 'day_start_hour';
set role authenticated;
do $$
declare s jsonb := public.care_summary(); h int := extract(hour from now() at time zone 'Asia/Seoul');
begin
  perform pg_temp.check(extract(hour from ((s ->> 'day_start')::timestamptz at time zone 'Asia/Seoul')) = 5, 'day_start_hour=5 moves the cut');
  perform pg_temp.check((s ->> 'day_start')::timestamptz <= now() and (s ->> 'day_start')::timestamptz > now() - interval '1 day', 'day_start within last 24h');
  perform pg_temp.check((s #>> '{settings,day_start_hour}')::int = 5, 'settings exposed');
end $$;
reset role;

-- ── 통계 함수(care_stats): 날짜 규칙 ──
reset role;
update public.care_settings set value = '0' where key = 'day_start_hour';
truncate public.care_event_history, public.care_events;
-- 기준: 어제(서울) y, 오늘 t
create temp table d as select (now() at time zone 'Asia/Seoul')::date as t;
grant select on d to authenticated;
insert into public.care_events (kind, occurred_at, ended_at, amount_ml, detail)
select k, s at time zone 'Asia/Seoul', e at time zone 'Asia/Seoul', ml, det::jsonb from d, (values
  -- 어제 낮 수유 2번
  ('feed',   (select t from d) - 1 + time '10:00', null::timestamp, 200, '{}'),
  ('feed',   (select t from d) - 1 + time '14:00', null, 230, '{}'),
  -- 어제 기저귀 둘 다
  ('diaper', (select t from d) - 1 + time '11:00', null, null, '{"type":"both"}'),
  -- 어제 낮잠 60분
  ('sleep',  (select t from d) - 1 + time '13:00', (select t from d) - 1 + time '14:00', null, '{"when":"day"}'),
  -- 어제 저녁 20시 ~ 오늘 5시 밤잠 540분: 오늘(깨는 아침)로
  ('sleep',  (select t from d) - 1 + time '20:00', (select t from d) + time '05:00', null, '{"when":"night"}'),
  -- when 이 없는 잠(거실 화면): 21시 시작이면 밤잠 → 다음 날, 그래서 오늘 이후라 7일 안 오늘엔 안 들어감
  ('sleep',  (select t from d) - 2 + time '21:00', (select t from d) - 2 + time '23:00', null, '{}')
) as v(k, s, e, ml, det);
set role authenticated;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_stats(7);
  raise exception 'FAIL: stranger stats';
exception when insufficient_privilege then raise notice 'ok - non-family cannot read stats';
end $$;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare st jsonb := public.care_stats(7); y jsonb := st -> 5; t jsonb := st -> 6;
begin
  perform pg_temp.check(jsonb_array_length(st) = 7, 'stats returns 7 days');
  perform pg_temp.check((y ->> 'feed_count')::int = 2 and (y ->> 'feed_ml')::int = 430, 'yesterday feeds');
  perform pg_temp.check((y ->> 'diaper_both')::int = 1 and (y ->> 'diaper_total')::int = 1, 'yesterday diaper both');
  perform pg_temp.check((y ->> 'nap_min')::int = 60, 'nap counted on its own day');
  perform pg_temp.check((y ->> 'night_min')::int = 120, 'evening sleep without when = night of the next day (2 days ago 21-23 → yesterday)');
  perform pg_temp.check((t ->> 'night_min')::int = 540, 'night sleep counted on the waking morning');
  perform pg_temp.check(jsonb_array_length(public.care_stats(1000)) = 92, 'stats capped at 92 days');
end $$;
reset role;

-- ── 004: 잠은 끝 없이 시작하고, 깨면 끝을 채운다 ─────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare r jsonb; s jsonb;
begin
  r := public.care_add_event(jsonb_build_object('id', '33333333-3333-3333-3333-333333333333', 'kind', 'sleep',
         'occurred_at', now() - interval '90 minutes', 'force', true));
  perform pg_temp.check(r ->> 'status' = 'saved', 'sleep can start without an end');
  s := public.care_summary();
  perform pg_temp.check(s -> 'last_sleep' ->> 'id' = '33333333-3333-3333-3333-333333333333' and s -> 'last_sleep' -> 'ended_at' = 'null'::jsonb, 'summary shows the open sleep (sleeping)');
  r := public.care_set_sleep_end('33333333-3333-3333-3333-333333333333', now());
  perform pg_temp.check(r ->> 'status' = 'saved', 'wake: end saved');
  perform pg_temp.check((public.care_summary() -> 'last_sleep' ->> 'ended_at') is not null, 'summary shows the end');
  r := public.care_set_sleep_end('33333333-3333-3333-3333-333333333333', null);
  perform pg_temp.check((public.care_summary() -> 'last_sleep' -> 'ended_at') = 'null'::jsonb, 'undo wake: sleeping again');
  perform pg_temp.check(public.care_set_sleep_end(gen_random_uuid(), now()) ->> 'status' = 'not_found', 'unknown id: not_found');
  begin
    perform public.care_set_sleep_end('33333333-3333-3333-3333-333333333333', now() - interval '3 hours');
    raise exception 'FAIL: end before start accepted';
  exception when sqlstate '22023' then raise notice 'ok - end before start rejected';
  end;
  begin
    perform public.care_set_sleep_end('33333333-3333-3333-3333-333333333333', now() + interval '1 hour');
    raise exception 'FAIL: future end accepted';
  exception when sqlstate '22023' then raise notice 'ok - future end rejected';
  end;
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_set_sleep_end('33333333-3333-3333-3333-333333333333', now());
  raise exception 'FAIL: stranger set sleep end';
exception when insufficient_privilege then raise notice 'ok - non-family cannot end sleep';
end $$;
reset role;

-- ── 005: 타임라인 ─────────────────────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare tl jsonb := public.care_timeline(3); ats timestamptz[];
begin
  perform pg_temp.check(jsonb_typeof(tl) = 'array' and jsonb_array_length(tl) > 0, 'timeline returns events');
  select array_agg((x ->> 'at')::timestamptz order by ord) into ats from jsonb_array_elements(tl) with ordinality as a(x, ord);
  perform pg_temp.check(ats = (select array_agg(v order by v) from unnest(ats) v), 'timeline in time order');
  perform pg_temp.check(not exists (select 1 from jsonb_array_elements(tl) x where (x ->> 'at')::timestamptz < now() - interval '4 days'), 'only recent days (plus overnight sleep)');
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(tl) x where x ->> 'kind' = 'diaper' and x ->> 'type' is not null), 'diaper type included');
  perform pg_temp.check(jsonb_array_length(public.care_timeline(1)) <= jsonb_array_length(tl), 'fewer days, fewer events');
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_timeline(3);
  raise exception 'FAIL: stranger timeline';
exception when insufficient_privilege then raise notice 'ok - non-family cannot read timeline';
end $$;
reset role;

-- ── 006: 고치기, 고친 내역, 나이 ─────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare v_id uuid := gen_random_uuid(); r jsonb; h record; n int;
begin
  perform public.care_add_event(jsonb_build_object('id', v_id, 'kind', 'feed', 'amount_ml', 200,
    'occurred_at', now() - interval '2 hours', 'detail', '{"memo":"유산균"}'::jsonb, 'force', true));
  r := public.care_update_event(jsonb_build_object('id', v_id, 'amount_ml', 230, 'occurred_at', now() - interval '3 hours'));
  perform pg_temp.check(r ->> 'status' = 'saved', 'update saved');
  perform pg_temp.check((select amount_ml = 230 and occurred_at < now() - interval '170 minutes' and detail ->> 'memo' = '유산균'
                         and updated_by = '11111111-1111-1111-1111-111111111111' from public.care_events where id = v_id),
                        'update changes amount/time, keeps memo, records who');
  select * into h from public.care_event_history where event_id = v_id order by id desc limit 1;
  perform pg_temp.check(h.action = 'update' and (h.before ->> 'amount_ml')::int = 200, 'history keeps the value before');
  select count(*) into n from public.care_event_history where event_id = v_id;
  perform public.care_update_event(jsonb_build_object('id', v_id, 'amount_ml', 230));
  perform pg_temp.check((select count(*) from public.care_event_history where event_id = v_id) = n, 'no history when nothing changed');
  perform public.care_cancel_event(v_id);
  perform pg_temp.check((select action from public.care_event_history where event_id = v_id order by id desc limit 1) = 'cancel', 'cancel goes to history');
  perform pg_temp.check(public.care_update_event(jsonb_build_object('id', v_id, 'amount_ml', 100)) ->> 'status' = 'not_found', 'cancelled record cannot be edited');
  begin
    perform public.care_update_event(jsonb_build_object('id', '33333333-3333-3333-3333-333333333333', 'ended_at', now() - interval '10 hours'));
    raise exception 'FAIL: end before start accepted';
  exception when sqlstate '22023' then raise notice 'ok - edit: end before start rejected';
  end;
  r := public.care_update_event(jsonb_build_object('id', '33333333-3333-3333-3333-333333333333', 'ended_at', null));
  perform pg_temp.check((select ended_at is null from public.care_events where id = '33333333-3333-3333-3333-333333333333'), 'edit: ended_at null reopens sleep');
end $$;
do $$
declare a jsonb := public.care_age('2026-11-07'); s jsonb := public.care_summary();
begin
  perform pg_temp.check(a = '{"day":143,"months":4,"days":21,"corrected_day":121,"corrected_months":3,"corrected_days":29}'::jsonb,
                        'age on 2026-11-07 matches BabyTime: ' || a::text);
  perform pg_temp.check((public.care_age('2026-06-18') ->> 'day')::int = 1 and (public.care_age('2026-06-18') ->> 'days')::int = 1, 'birthday is D+1, 0개월 1일');
  perform pg_temp.check(public.care_months_days('2026-07-18', '2026-06-18') = array[1, 1], 'exactly one month later: 1개월 1일');
  perform pg_temp.check(public.care_months_days('2026-07-17', '2026-06-18') = array[0, 30], 'day before: 0개월 30일');
  perform pg_temp.check(public.care_months_days('2026-03-01', '2026-01-31') = array[1, 2], 'month end: 1/31 + 1개월 = 2/28, 3/1 is 1개월 2일');
  perform pg_temp.check(public.care_age('2026-07-01') -> 'corrected_day' = 'null'::jsonb, 'no corrected age before due date');
  perform pg_temp.check(s -> 'baby' ->> 'name' = '세훈' and (s -> 'age' ->> 'day')::int > 0, 'summary has baby and age');
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_update_event('{"id":"33333333-3333-3333-3333-333333333333","amount_ml":1}');
  raise exception 'FAIL: stranger update';
exception when insufficient_privilege then raise notice 'ok - non-family cannot edit';
end $$;
do $$ begin
  perform pg_temp.check((select count(*) from public.care_event_history) = 0 and (select count(*) from public.care_baby_profile) = 0, 'non-family sees no history or profile');
end $$;
reset role;

-- ── 007: 수유 걸린 시간 ─────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare v_id uuid := gen_random_uuid(); s jsonb; st jsonb;
begin
  perform public.care_add_event(jsonb_build_object('id', v_id, 'kind', 'feed', 'amount_ml', 200,
    'occurred_at', now() - interval '12 minutes', 'detail', '{"feeding": true}'::jsonb, 'force', true));
  s := public.care_summary();
  perform pg_temp.check(s -> 'last_feed' ->> 'id' = v_id::text and (s -> 'last_feed' ->> 'feeding')::boolean, 'feeding now shows in summary');
  perform public.care_update_event(jsonb_build_object('id', v_id, 'ended_at', now(), 'detail', '{"feeding": false}'::jsonb));
  s := public.care_summary();
  perform pg_temp.check(not (s -> 'last_feed' ->> 'feeding')::boolean and (s -> 'last_feed' ->> 'ended_at') is not null, 'done feeding: end saved, not feeding');
  st := public.care_stats(1);
  perform pg_temp.check((st -> 0 ->> 'feed_min')::int = 12, 'stats: average feed minutes ' || (st -> 0 ->> 'feed_min'));
  perform pg_temp.check(public.care_stats(7) -> 0 -> 'feed_min' = 'null'::jsonb or (public.care_stats(7) -> 0) ? 'feed_min', 'feed_min present (null when unknown)');
end $$;
reset role;

-- ── 008: 기록 종류 표, 숫자 값 ─────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare s jsonb; r jsonb; v_id uuid := gen_random_uuid(); tl jsonb;
begin
  s := public.care_summary();
  perform pg_temp.check(jsonb_array_length(s -> 'record_types') >= 15, 'summary lists record types');
  perform pg_temp.check((select count(*) from jsonb_array_elements(s -> 'record_types') x where (x ->> 'in_more')::boolean) >= 12, 'more menu types');
  perform pg_temp.check(s -> 'record_types' -> 0 ->> 'key' = 'feed', 'record types sorted');
  r := public.care_add_event(jsonb_build_object('id', v_id, 'kind', 'temperature', 'value_num', 37.4, 'force', true));
  perform pg_temp.check(r ->> 'status' = 'saved' and (select value_num = 37.4 from public.care_events where id = v_id), 'temperature saved with value');
  begin
    perform public.care_add_event('{"kind":"temperature","value_num":45,"force":true}');
    raise exception 'FAIL: out of range temperature accepted';
  exception when sqlstate '22023' then raise notice 'ok - temperature out of range rejected';
  end;
  begin
    perform public.care_add_event('{"kind":"weight","force":true}');
    raise exception 'FAIL: weight without value accepted';
  exception when sqlstate '22023' then raise notice 'ok - number record needs a value';
  end;
  perform public.care_update_event(jsonb_build_object('id', v_id, 'value_num', 37.9));
  perform pg_temp.check((select value_num = 37.9 from public.care_events where id = v_id), 'update changes value');
  perform pg_temp.check(public.care_add_event(jsonb_build_object('kind', 'bath', 'occurred_at', now() - interval '20 minutes',
    'ended_at', now() - interval '10 minutes', 'detail', '{"memo":"보습로션"}'::jsonb, 'force', true)) ->> 'status' = 'saved', 'bath range saved');
  tl := public.care_timeline(1);
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(tl) x where x ->> 'kind' = 'temperature' and (x ->> 'value')::numeric = 37.9), 'timeline has value');
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(tl) x where x ->> 'kind' = 'bath' and x ->> 'memo' = '보습로션'), 'timeline has memo');
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(public.care_summary() -> 'recent') x where x ->> 'kind' = 'temperature' and (x ->> 'value')::numeric = 37.9), 'recent has value');
end $$;
reset role;

-- ── 009: 마지막 대변 ─────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare v_poo uuid := gen_random_uuid(); s jsonb;
begin
  perform public.care_add_event(jsonb_build_object('id', v_poo, 'kind', 'diaper', 'occurred_at', now() - interval '5 hours',
    'detail', '{"type":"both"}'::jsonb, 'force', true));
  perform public.care_add_event(jsonb_build_object('kind', 'diaper', 'occurred_at', now() - interval '1 minute',
    'detail', '{"type":"pee"}'::jsonb, 'force', true));
  s := public.care_summary();
  perform pg_temp.check(s -> 'last_diaper' ->> 'type' = 'pee', 'last diaper is the pee');
  perform pg_temp.check((s -> 'last_poo' ->> 'id')::uuid = v_poo and s -> 'last_poo' ->> 'type' = 'both', 'last poo skips pee-only diapers');
end $$;
reset role;

-- ── 010: 수유 간격 통계 ─────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare s jsonb;
begin
  -- 4시간 간격 수유 다섯 번(간격 네 개, 모두 240분)
  for i in 0..4 loop
    perform public.care_add_event(jsonb_build_object('kind', 'feed', 'amount_ml', 200, 'occurred_at', now() - interval '10 days' + make_interval(hours => 4 * i), 'force', true));
  end loop;
  s := public.care_summary();
  perform pg_temp.check((s -> 'feed_gap' ->> 'n')::int >= 4, 'feed gap counted');
  perform pg_temp.check((s -> 'feed_gap' ->> 'p25')::numeric > 0, 'feed gap p25');
  perform pg_temp.check(jsonb_array_length(s -> 'feed_gaps') >= 4 and (s -> 'feed_gaps' -> 0 ->> 1)::numeric = 240, 'feed gaps listed with hour and minutes');
end $$;
reset role;

-- ── 012: 호출어 시험 기록 ─────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare v uuid := gen_random_uuid();
begin
  perform public.care_voice_log(jsonb_build_object('id', v, 'event', 'hit', 'kind', 'feed', 'conf', 0.9, 'heard', '알밤(1.00) 이(1.00) 밥(0.90)'));
  perform public.care_voice_log(jsonb_build_object('id', v, 'event', 'hit', 'kind', 'feed', 'wrong', true));
  perform public.care_voice_log(jsonb_build_object('id', gen_random_uuid(), 'event', 'missed'));
  perform pg_temp.check((select wrong and kind = 'feed' from public.care_voice_log where id = v), 'voice log hit then marked wrong');
  perform pg_temp.check((select count(*) from public.care_voice_log) = 2, 'voice log rows');
end $$;
reset role;

-- ── 014: 측정 기록 모아 읽기 ─────────────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare m jsonb; n int;
begin
  perform public.care_add_event(jsonb_build_object('kind', 'weight', 'value_num', 7.20, 'occurred_at', now() - interval '13 days', 'force', true));
  perform public.care_add_event(jsonb_build_object('kind', 'weight', 'value_num', 7.35, 'force', true));
  perform public.care_add_event(jsonb_build_object('kind', 'height', 'value_num', 65.5, 'force', true));
  m := public.care_measures();
  n := jsonb_array_length(m -> 'measures');
  perform pg_temp.check(n = 3, 'measures lists weight and height');
  perform pg_temp.check((m -> 'measures' -> 0 ->> 'value')::numeric = 7.20 and m -> 'measures' -> 0 ->> 'kind' = 'weight', 'measures in time order');
  perform pg_temp.check(not exists (select 1 from jsonb_array_elements(m -> 'measures') x where x ->> 'kind' = 'temperature'), 'temperature is not a growth measure');
  perform pg_temp.check(m -> 'baby' ->> 'birth_date' = '2026-06-18' and m -> 'baby' ->> 'due_date' = '2026-07-10', 'measures carries birth and due dates');
  perform pg_temp.check(m -> 'baby' -> 'sex' = 'null'::jsonb, 'sex empty until set');
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_measures();
  raise exception 'FAIL: stranger measures';
exception when insufficient_privilege then raise notice 'ok - non-family cannot read measures';
end $$;
reset role;
update public.care_baby_profile set sex = 'boy';
do $$ begin
  update public.care_baby_profile set sex = 'x';
  raise exception 'FAIL: bad sex accepted';
exception when check_violation then raise notice 'ok - sex must be boy or girl';
end $$;

-- ── 015: 다가오는 일정 ─────────────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare r jsonb; u jsonb; v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  r := public.care_set_appointment(jsonb_build_object('on_date', v_today + 38, 'title', '예방접종', 'items', '["헥사심 3차","독감 1차"]'::jsonb));
  perform public.care_set_appointment(jsonb_build_object('on_date', v_today, 'at_time', '10:30', 'title', '영유아검진', 'kind', 'checkup'));
  perform public.care_set_appointment(jsonb_build_object('on_date', v_today - 1, 'title', '지난 일정'));
  u := public.care_upcoming();
  perform pg_temp.check(jsonb_array_length(u) = 2, 'upcoming skips past appointments');
  perform pg_temp.check(u -> 0 ->> 'title' = '영유아검진' and (u -> 0 ->> 'days_left')::int = 0 and u -> 0 ->> 'at_time' = '10:30', 'upcoming nearest first, today is 0');
  perform pg_temp.check((u -> 1 ->> 'days_left')::int = 38 and u -> 1 -> 'items' ->> 1 = '독감 1차' and u -> 1 ->> 'kind' = 'vaccine', 'upcoming carries items and days left');
  perform public.care_set_appointment(jsonb_build_object('id', r ->> 'id', 'on_date', v_today + 40, 'title', '예방접종'));
  perform pg_temp.check((public.care_upcoming() -> 1 ->> 'days_left')::int = 40, 'same id updates the appointment');
  perform pg_temp.check(public.care_cancel_appointment((r ->> 'id')::uuid) ->> 'status' = 'cancelled', 'appointment cancelled');
  perform pg_temp.check(jsonb_array_length(public.care_upcoming()) = 1, 'cancel hides appointment');
  begin
    perform public.care_set_appointment('{"title":"날짜 없음"}');
    raise exception 'FAIL: appointment without date accepted';
  exception when sqlstate '22023' then raise notice 'ok - appointment needs a date';
  end;
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_upcoming();
  raise exception 'FAIL: stranger upcoming';
exception when insufficient_privilege then raise notice 'ok - non-family cannot read upcoming';
end $$;
reset role;

-- ── 016: 자주 쓰는 문구 ─────────────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare r jsonb; l jsonb;
begin
  r := public.care_add_phrase('feed', ' 유산균 ');
  perform public.care_add_phrase('feed', '비타민D');
  perform public.care_add_phrase('bath', '보습로션');
  perform pg_temp.check(r ->> 'status' = 'saved', 'phrase added');
  perform pg_temp.check(public.care_add_phrase('feed', '유산균') ->> 'status' = 'exists', 'same phrase is not added twice');
  l := public.care_phrases();
  perform pg_temp.check(jsonb_array_length(l) = 3 and l -> 0 ->> 'kind' = 'bath' and l -> 1 ->> 'text' = '유산균', 'phrases by kind then order, trimmed');
  perform pg_temp.check(public.care_remove_phrase((r ->> 'id')::uuid) ->> 'status' = 'removed', 'phrase removed');
  perform pg_temp.check(jsonb_array_length(public.care_phrases()) = 2, 'removed phrase hidden');
  perform pg_temp.check(public.care_add_phrase('feed', '유산균') ->> 'id' = r ->> 'id', 'removed phrase comes back with same id');
  perform pg_temp.check(jsonb_array_length(public.care_phrases()) = 3, 'revived phrase listed');
  begin
    perform public.care_add_phrase('feed', '');
    raise exception 'FAIL: empty phrase accepted';
  exception when sqlstate '22023' then raise notice 'ok - empty phrase rejected';
  end;
  begin
    perform public.care_add_phrase('feed', '가 · 나');
    raise exception 'FAIL: phrase with separator accepted';
  exception when sqlstate '22023' then raise notice 'ok - phrase cannot contain the separator';
  end;
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_phrases();
  raise exception 'FAIL: stranger phrases';
exception when insufficient_privilege then raise notice 'ok - non-family cannot read phrases';
end $$;
reset role;

-- ── 017: 하루 기록 ─────────────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare d jsonb; v_day date := ((now() at time zone 'Asia/Seoul') - interval '20 days')::date;
        v_noon timestamptz := (v_day::timestamp + interval '12 hours') at time zone 'Asia/Seoul';
begin
  perform public.care_add_event(jsonb_build_object('kind', 'feed', 'amount_ml', 180, 'occurred_at', v_noon, 'detail', '{"memo":"유산균"}'::jsonb, 'force', true));
  perform public.care_add_event(jsonb_build_object('kind', 'sleep', 'occurred_at', v_noon - interval '14 hours', 'ended_at', v_noon - interval '6 hours', 'force', true));
  perform public.care_add_event(jsonb_build_object('kind', 'diaper', 'occurred_at', v_noon + interval '13 hours', 'detail', '{"type":"pee"}'::jsonb, 'force', true));
  d := public.care_day(v_day);
  perform pg_temp.check(d ->> 'day' = v_day::text and jsonb_array_length(d -> 'events') = 2, 'day lists that day only, plus sleep carried over midnight');
  perform pg_temp.check(d -> 'events' -> 0 ->> 'kind' = 'sleep' and d -> 'events' -> 1 ->> 'memo' = '유산균' and (d -> 'events' -> 1 ->> 'ml')::int = 180, 'day events in time order with memo');
  perform pg_temp.check(jsonb_array_length(public.care_day(v_day + 1) -> 'events') = 1, 'next day has the late diaper only');
  perform pg_temp.check(public.care_day() ->> 'day' = (now() at time zone 'Asia/Seoul')::date::text, 'no date means today');
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_day(current_date);
  raise exception 'FAIL: stranger day';
exception when insufficient_privilege then raise notice 'ok - non-family cannot read a day';
end $$;
reset role;

-- ── 018: 더 넣기 버튼 고르기·순서, 일정 목록 ─────────────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare s jsonb; keys text[]; v_today date := (now() at time zone 'Asia/Seoul')::date; a jsonb;
begin
  perform pg_temp.check(public.care_show_record_type('tummy_time', false) ->> 'status' = 'saved', 'record type hidden');
  s := public.care_summary();
  perform pg_temp.check((select not (x ->> 'in_more')::boolean from jsonb_array_elements(s -> 'record_types') x where x ->> 'key' = 'tummy_time'), 'hidden type is not in more');
  perform public.care_order_record_types(array['vaccine', 'walk', 'bath']);
  s := public.care_summary();
  select array_agg(x ->> 'key' order by ord) into keys from jsonb_array_elements(s -> 'record_types') with ordinality as t(x, ord) where x ->> 'key' in ('vaccine', 'walk', 'bath');
  perform pg_temp.check(keys = array['vaccine', 'walk', 'bath'], 'record types reordered');
  perform pg_temp.check(s -> 'record_types' -> 0 ->> 'key' = 'feed', 'feed stays first');
  begin
    perform public.care_show_record_type('feed', false);
    raise exception 'FAIL: feed hidden';
  exception when sqlstate '22023' then raise notice 'ok - built-in types cannot be hidden';
  end;
  begin
    perform public.care_order_record_types(array['sleep', 'walk']);
    raise exception 'FAIL: built-in reordered';
  exception when sqlstate '22023' then raise notice 'ok - built-in types cannot be reordered';
  end;
  perform public.care_show_record_type('tummy_time', true);
  perform public.care_set_appointment(jsonb_build_object('on_date', v_today - 3, 'title', '예방접종', 'items', '["헥사심 3차"]'::jsonb));
  perform public.care_set_appointment(jsonb_build_object('on_date', v_today - 30, 'title', '오래된 일정'));
  a := public.care_appointments();
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(a) x where (x ->> 'days_left')::int = -3), 'appointments keep recent past ones');
  perform pg_temp.check(not exists (select 1 from jsonb_array_elements(a) x where x ->> 'title' = '오래된 일정'), 'appointments drop old ones');
  perform pg_temp.check(not exists (select 1 from jsonb_array_elements(public.care_upcoming()) x where (x ->> 'days_left')::int < 0), 'upcoming still future only');
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_show_record_type('bath', false);
  raise exception 'FAIL: stranger changed record type';
exception when insufficient_privilege then raise notice 'ok - non-family cannot change record types';
end $$;
reset role;

-- ── 019: 맞은 예방접종 모아 읽기 ─────────────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare v jsonb;
begin
  perform public.care_add_event(jsonb_build_object('kind', 'vaccine', 'occurred_at', now() - interval '60 days', 'detail', '{"vaccine":"헥사심","dose":1,"memo":"헥사심 1차","hospital":"구로병원"}'::jsonb, 'force', true));
  perform public.care_add_event(jsonb_build_object('kind', 'vaccine', 'occurred_at', now() - interval '90 days', 'detail', '{"vaccine":"BCG"}'::jsonb, 'force', true));
  v := public.care_vaccines();
  perform pg_temp.check(jsonb_array_length(v -> 'records') = 2 and v -> 'records' -> 0 ->> 'text' = 'BCG' and v -> 'records' -> 1 ->> 'text' = '헥사심 1차', 'vaccines in time order, memo first then vaccine name');
  perform pg_temp.check(v -> 'records' -> 1 ->> 'hospital' = '구로병원' and v -> 'baby' ->> 'birth_date' = '2026-06-18', 'vaccines carry hospital and birth date');
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_vaccines();
  raise exception 'FAIL: stranger vaccines';
exception when insufficient_privilege then raise notice 'ok - non-family cannot read vaccines';
end $$;
reset role;

-- ── 020: 영유아 건강검진 ─────────────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare v jsonb; s jsonb;
begin
  perform public.care_add_event(jsonb_build_object('kind', 'checkup', 'occurred_at', now() - interval '5 days', 'detail', '{"memo":"2차"}'::jsonb, 'force', true));
  v := public.care_vaccines();
  perform pg_temp.check(jsonb_array_length(v -> 'checkups') = 1 and v -> 'checkups' -> 0 ->> 'text' = '2차', 'checkups listed with round text');
  perform pg_temp.check(jsonb_array_length(v -> 'records') = 2, 'checkups are not counted as vaccines');
  s := public.care_summary();
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(s -> 'record_types') x where x ->> 'key' = 'checkup' and x ->> 'label' = '영유아검진'), 'checkup record type exists');
end $$;
reset role;

-- ── 026: 이유식 ─────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare r jsonb; s jsonb; t jsonb; failed boolean := false;
begin
  s := public.care_summary();
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(s -> 'record_types') x
                                 where x ->> 'key' = 'solid' and x ->> 'label' = '이유식' and x ->> 'unit' = 'ml'), 'solid record type exists');
  r := public.care_add_event(jsonb_build_object('kind', 'solid', 'occurred_at', now() - interval '20 minutes', 'value_num', 60,
                                                'detail', '{"memo":"쌀미음"}'::jsonb, 'force', true));
  perform pg_temp.check(r ->> 'status' = 'saved', 'solid saved');
  t := public.care_timeline(1);
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(t) x
                                 where x ->> 'kind' = 'solid' and (x ->> 'value')::numeric = 60 and x ->> 'memo' = '쌀미음'), 'solid listed with amount and memo');
  -- 수유 합계에는 섞이지 않는다
  perform pg_temp.check(not exists (select 1 from public.care_events where kind = 'solid' and amount_ml is not null), 'solid amount is not a feed amount');
  begin
    perform public.care_add_event(jsonb_build_object('kind', 'solid', 'occurred_at', now() - interval '5 minutes', 'value_num', 900, 'force', true));
  exception when others then failed := true;
  end;
  perform pg_temp.check(failed, 'solid amount over the limit is refused');
  -- 027: 통계에 이유식 횟수와 양(수유 숫자와 따로)
  perform public.care_add_event(jsonb_build_object('kind', 'solid', 'occurred_at', now() - interval '1 minute', 'value_num', 40, 'force', true));
  t := public.care_stats(1) -> 0;
  perform pg_temp.check((t ->> 'solid_count')::int = 2 and (t ->> 'solid_ml')::int = 100, 'stats: solid count and amount ' || (t ->> 'solid_count') || ' / ' || (t ->> 'solid_ml'));
  perform pg_temp.check((t ->> 'feed_ml')::int = (select coalesce(sum(amount_ml), 0) from public.care_events where kind = 'feed' and deleted_at is null
                          and (occurred_at at time zone 'Asia/Seoul')::date = (now() at time zone 'Asia/Seoul')::date), 'stats: solid not mixed into feed amount');
end $$;
reset role;

-- ── 021: 보드 상태 기록 ─────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare r jsonb; failed boolean := false;
begin
  r := public.care_device_log('{"reason": "boot", "info": {"version": "0.4.2+abc1234", "uptime_s": 12, "ui": {"stalls": 0}}}'::jsonb);
  perform public.care_device_log('{"reason": "stall", "device": "albam_board", "info": {"version": "0.4.2+abc1234", "uptime_s": 900}}'::jsonb);
  perform pg_temp.check(r ->> 'status' = 'saved', 'device log saved');
  perform pg_temp.check((select count(*) from public.care_device_log) = 2, 'device log rows');
  perform pg_temp.check((select version = '0.4.2+abc1234' and device = 'albam_board' and (info ->> 'uptime_s')::int = 900
                         from public.care_device_log where reason = 'stall'), 'device log keeps version and info');
  begin
    perform public.care_device_log('{"reason": "hello", "info": {}}'::jsonb);
  exception when others then failed := true;
  end;
  perform pg_temp.check(failed, 'device log rejects unknown reason');
  failed := false;
  begin
    perform public.care_device_log('{"reason": "boot", "info": "text"}'::jsonb);
  exception when others then failed := true;
  end;
  perform pg_temp.check(failed, 'device log rejects info that is not an object');
end $$;
reset role;
-- 14일 지난 줄은 다음에 넣을 때 지워진다
update public.care_device_log set logged_at = now() - interval '15 days' where reason = 'boot';
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
begin
  perform public.care_device_log('{"reason": "periodic", "info": {"version": "0.4.2"}}'::jsonb);
  perform pg_temp.check((select count(*) from public.care_device_log) = 2 and not exists (select 1 from public.care_device_log where reason = 'boot'),
                        'device log drops rows older than 14 days');
end $$;
reset role;
-- 가족이 아니면 못 넣는다
set role authenticated;
set request.jwt.claim.sub = '99999999-9999-9999-9999-999999999999';
do $$
declare failed boolean := false;
begin
  begin
    perform public.care_device_log('{"reason": "boot", "info": {}}'::jsonb);
  exception when others then failed := true;
  end;
  perform pg_temp.check(failed, 'device log refuses a non-family account');
end $$;
reset role;

-- ── 022: 워치에서 잠 넣기 ─────────────
-- 앞 시험이 남긴 자는 중인 잠을 끝낸다
update public.care_events set ended_at = occurred_at + interval '1 minute' where kind = 'sleep' and ended_at is null and deleted_at is null;
select public.care_watch_key_new('시험 워치') as watch_key \gset
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  perform public.care_watch_key_new('몰래');
  raise exception 'FAIL: family makes watch key';
exception when insufficient_privilege then raise notice 'ok - watch key is made only in the SQL editor';
end $$;
do $$ begin
  perform 1 from public.care_watch_keys;
  raise exception 'FAIL: family reads watch keys';
exception when insufficient_privilege then raise notice 'ok - watch keys cannot be read from the app';
end $$;
reset role;
select set_config('test.watch_key', :'watch_key', false) \g /dev/null
set role anon;
set request.jwt.claim.sub = '';
do $$
declare
  k text := current_setting('test.watch_key');
  r jsonb;
  failed boolean := false;
begin
  r := public.care_watch_sleep('wrong-key', 'sleep');
  perform pg_temp.check(r ->> 'status' = 'denied', 'watch: wrong key is denied');
  r := public.care_watch_sleep(null, 'sleep');
  perform pg_temp.check(r ->> 'status' = 'denied', 'watch: empty key is denied');
  r := public.care_watch_sleep(k, 'wake');
  perform pg_temp.check(r ->> 'status' = 'already' and r ->> 'message' = '자는 중이 아니에요', 'watch: wake while awake does nothing');
  r := public.care_watch_sleep(k);
  perform pg_temp.check(r ->> 'status' = 'saved' and r ->> 'message' like '잠들었어요 __:__', 'watch: sleep saved with a message');
  r := public.care_watch_sleep(k, 'sleep');
  perform pg_temp.check(r ->> 'status' = 'already' and r ->> 'message' like '이미 자는 중%', 'watch: second sleep does not add another');
  r := public.care_watch_sleep(k, 'toggle');
  perform pg_temp.check(r ->> 'status' = 'saved' and r ->> 'message' like '깼어요 __:__ · 잠 0분', 'watch: toggle while asleep wakes');
  r := public.care_watch_sleep(k, 'toggle');
  perform pg_temp.check(r ->> 'status' = 'saved' and r ->> 'message' like '잠들었어요%', 'watch: toggle while awake sleeps');
  begin
    perform public.care_watch_sleep(k, 'feed');
  exception when others then failed := true;
  end;
  perform pg_temp.check(failed, 'watch: only sleep actions');
end $$;
reset role;
do $$
begin
  perform pg_temp.check((select count(*) from public.care_events where source = 'watch') = 2
                        and (select count(*) from public.care_events where source = 'watch' and ended_at is null) = 1,
                        'watch: two sleeps, one still open');
  perform pg_temp.check((select last_used_at is not null from public.care_watch_keys where name = '시험 워치'), 'watch: key use is stamped');
end $$;
-- (한 트랜잭션 안이라 두 잠의 시각이 같다. 끝난 잠을 앞으로 옮긴다)
update public.care_events set occurred_at = occurred_at - interval '1 hour', ended_at = ended_at - interval '30 minutes' where source = 'watch' and ended_at is not null;
-- 가족 화면의 요약에 자는 중으로 보인다
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare s jsonb := public.care_summary();
begin
  perform pg_temp.check(s -> 'last_sleep' ->> 'ended_at' is null and s -> 'last_sleep' ->> 'id' is not null, 'watch: summary shows sleeping');
end $$;
reset role;
-- 없앤 열쇠는 못 쓴다
update public.care_watch_keys set revoked_at = now() where name = '시험 워치';
set role anon;
set request.jwt.claim.sub = '';
do $$
begin
  perform pg_temp.check(public.care_watch_sleep(current_setting('test.watch_key'), 'wake') ->> 'status' = 'denied', 'watch: revoked key is denied');
end $$;
reset role;

-- ── 023: 워치에서 수유·기저귀 넣기 ─────────────
select public.care_watch_key_new('시험 워치 2') as watch_key2 \gset
select set_config('test.watch_key2', :'watch_key2', false) \g /dev/null
-- 앞 시험의 기록이 2분 안에 걸리지 않게 옮긴다
update public.care_events set occurred_at = occurred_at - interval '1 day', ended_at = ended_at - interval '1 day'
 where kind in ('feed', 'diaper') and occurred_at > now() - interval '10 minutes';
set role anon;
set request.jwt.claim.sub = '';
do $$
declare
  k text := current_setting('test.watch_key2');
  r jsonb;
  failed boolean := false;
begin
  r := public.care_watch_record('wrong', 'diaper', 'pee');
  perform pg_temp.check(r ->> 'status' = 'denied', 'watch record: wrong key is denied');
  r := public.care_watch_record(k, 'diaper', 'both');
  perform pg_temp.check(r ->> 'status' = 'saved' and r ->> 'message' like '기저귀 소변+대변 __:__', 'watch record: diaper saved');
  r := public.care_watch_record(k, 'diaper', 'pee');
  perform pg_temp.check(r ->> 'status' = 'already' and r ->> 'message' like '방금 넣었어요%', 'watch record: double tap is not added');
  r := public.care_watch_record(k, 'feed', null, 180);
  perform pg_temp.check(r ->> 'status' = 'saved' and r ->> 'message' like '수유 180ml __:__', 'watch record: feed saved with amount');
  begin perform public.care_watch_record(k, 'diaper', 'wet'); exception when others then failed := true; end;
  perform pg_temp.check(failed, 'watch record: rejects unknown diaper type');
  failed := false;
  begin perform public.care_watch_record(k, 'feed', null, 900); exception when others then failed := true; end;
  perform pg_temp.check(failed, 'watch record: rejects bad amount');
  failed := false;
  begin perform public.care_watch_record(k, 'bath'); exception when others then failed := true; end;
  perform pg_temp.check(failed, 'watch record: only feed and diaper');
end $$;
reset role;
update public.care_events set occurred_at = occurred_at - interval '3 minutes' where source = 'watch' and kind = 'feed';
set role anon;
do $$
declare r jsonb;
begin
  r := public.care_watch_record(current_setting('test.watch_key2'), 'feed');
  perform pg_temp.check(r ->> 'status' = 'saved' and r ->> 'message' like '수유 180ml __:__', 'watch record: feed without amount uses the last amount');
end $$;
reset role;
do $$
begin
  perform pg_temp.check((select count(*) from public.care_events where source = 'watch' and kind = 'diaper' and detail ->> 'type' = 'both') = 1
                        and (select count(*) from public.care_events where source = 'watch' and kind = 'feed' and amount_ml = 180 and ended_at is null) = 2,
                        'watch record: rows as expected');
end $$;

-- ── 024: 새 기록 알림 ─────────────
-- pg_net 흉내: 부른 것을 표에 적는다
create schema net;
create table net.calls (n bigint generated always as identity, url text, body jsonb, headers jsonb);
create function net.http_post(url text, body jsonb default '{}', headers jsonb default '{}') returns bigint language sql as $$
  insert into net.calls (url, body, headers) values (url, body, headers) returning n
$$;
select value as push_secret from public.care_push_config where key = 'secret' \gset
select set_config('test.push_secret', :'push_secret', false) \g /dev/null
-- 앞 시험의 기록이 겹치지 않게 옮긴다
update public.care_events set occurred_at = occurred_at - interval '2 days', ended_at = ended_at - interval '2 days'
 where occurred_at > now() - interval '1 day';
update public.care_events set ended_at = occurred_at + interval '1 minute' where kind = 'sleep' and ended_at is null and deleted_at is null;

set role anon;
do $$ begin
  perform public.care_push_subscribe('{"endpoint":"https://push.example.com/aaaaaaaaaa"}');
  raise exception 'FAIL: anon subscribes';
exception when insufficient_privilege then raise notice 'ok - anon cannot subscribe to push';
end $$;
do $$ begin
  perform 1 from public.care_push_config;
  raise exception 'FAIL: anon reads push config';
exception when insufficient_privilege then raise notice 'ok - push config cannot be read from the app';
end $$;
do $$
declare k text := current_setting('test.push_secret');
begin
  perform pg_temp.check((public.care_push_job('wrong-secret-wrong-secret-wrong-secret', null, 'check') ->> 'denied')::boolean, 'push: wrong secret is denied');
  perform pg_temp.check((public.care_push_job(k, null, 'check') ->> 'ok')::boolean, 'push: secret check');
  perform pg_temp.check((public.care_push_set_keys('nope', repeat('A', 87), repeat('x', 100)) ->> 'denied')::boolean, 'push: keys need the secret');
  perform public.care_push_set_keys(k, repeat('A', 87), repeat('x', 100));
  perform public.care_push_set_keys(k, repeat('B', 87), repeat('y', 100));
end $$;
reset role;
do $$ begin
  perform pg_temp.check((select value from public.care_push_config where key = 'vapid_public') = repeat('A', 87), 'push: server keys are set once');
end $$;

-- 기기 A(세션 sa), 기기 B(세션 sb): 같은 계정
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"session_id":"sa"}';
do $$
declare failed boolean := false;
begin
  perform pg_temp.check(public.care_push_public_key() = repeat('A', 87), 'push: family reads the public key');
  perform public.care_push_subscribe(jsonb_build_object('endpoint', 'https://push.example.com/device-a', 'p256dh', repeat('P', 87), 'auth', repeat('a', 22), 'label', '아이폰'));
  perform public.care_push_subscribe(jsonb_build_object('endpoint', 'https://push.example.com/device-a', 'p256dh', repeat('Q', 87), 'auth', repeat('a', 22)));
  begin perform public.care_push_subscribe('{"endpoint":"http://push.example.com/x","p256dh":"a","auth":"b"}'); exception when others then failed := true; end;
  perform pg_temp.check(failed, 'push: rejects a bad subscription');
end $$;
set request.jwt.claims = '{"session_id":"sb"}';
select public.care_push_subscribe(jsonb_build_object('endpoint', 'https://push.example.com/device-b', 'p256dh', repeat('P', 87), 'auth', repeat('b', 22))) \g /dev/null
reset role;
do $$ begin
  perform pg_temp.check((select count(*) from public.care_push_subs) = 2
    and (select p256dh = repeat('Q', 87) and session_id = 'sa' and label = '아이폰' from public.care_push_subs where endpoint like '%device-a'),
    'push: one row per device, resubscribe updates it');
end $$;

-- 기기 A 가 수유를 넣는다 → 함수를 부르고, 받는 구독에서 A 는 빠진다
set role authenticated;
set request.jwt.claims = '{"session_id":"sa"}';
select public.care_add_event('{"id":"aaaaaaaa-0000-0000-0000-000000000001","kind":"feed","amount_ml":150,"source":"phone","force":true}') \g /dev/null
select public.care_add_event('{"id":"aaaaaaaa-0000-0000-0000-000000000002","kind":"bath","force":true}') \g /dev/null
select public.care_add_event('{"id":"aaaaaaaa-0000-0000-0000-000000000003","kind":"diaper","detail":{"type":"poo"},"source":"import","force":true}') \g /dev/null
reset role;
do $$
declare
  k text := current_setting('test.push_secret');
  c net.calls;
  j jsonb;
begin
  perform pg_temp.check((select count(*) from net.calls) = 1, 'push: only feed·diaper·sleep call the function, imports do not');
  select * into c from net.calls order by n desc limit 1;
  perform pg_temp.check(c.url like 'https://%/functions/v1/care-push' and c.body ->> 'op' = 'new' and c.body ->> 'skip_session' = 'sa'
    and c.body ->> 'id' = 'aaaaaaaa-0000-0000-0000-000000000001' and c.headers ->> 'x-care-secret' = k, 'push: call carries id, op, session and secret');
  j := public.care_push_job(k, (c.body ->> 'id')::uuid, 'new', c.body ->> 'skip_session');
  perform pg_temp.check(j ->> 'title' = '수유 150ml' and j ->> 'body' like '__:__ · 폰', 'push: feed message');
  perform pg_temp.check(jsonb_array_length(j -> 'subs') = 1 and j -> 'subs' -> 0 ->> 'endpoint' like '%device-b', 'push: the device that recorded is skipped');
  perform pg_temp.check(j -> 'vapid' ->> 'publicKey' = repeat('A', 87) and j -> 'vapid' ->> 'subject' like 'https://%', 'push: job carries server keys');
  perform pg_temp.check(jsonb_array_length(public.care_push_job(k, null, 'test') -> 'subs') = 2, 'push: test goes to all');
end $$;
-- 저장 직후 취소하면 안 보낸다
set role authenticated;
select public.care_cancel_event('aaaaaaaa-0000-0000-0000-000000000001') \g /dev/null
reset role;
do $$ begin
  perform pg_temp.check(public.care_push_job(current_setting('test.push_secret'), 'aaaaaaaa-0000-0000-0000-000000000001', 'new') ->> 'skip' = 'cancelled', 'push: cancelled record is skipped');
end $$;

-- 워치로 잠들고(세션 없음 → 모두에게), 거실에서 깨움
truncate net.calls;
select public.care_watch_key_new('시험 워치 3') as watch_key3 \gset
set role anon;
set request.jwt.claims = '';
set request.jwt.claim.sub = '';
select public.care_watch_sleep(:'watch_key3', 'sleep') ->> 'id' as push_sleep_id \gset
reset role;
select set_config('test.push_sleep_id', :'push_sleep_id', false) \g /dev/null
do $$
declare
  k text := current_setting('test.push_secret');
  c net.calls;
  j jsonb;
begin
  select * into c from net.calls order by n desc limit 1;
  perform pg_temp.check(c.body ->> 'op' = 'new' and c.body ->> 'skip_session' is null, 'push: watch record has no session');
  j := public.care_push_job(k, (c.body ->> 'id')::uuid, 'new', c.body ->> 'skip_session');
  perform pg_temp.check(j ->> 'title' = '잠들었어요' and j ->> 'body' like '__:__ · 워치' and jsonb_array_length(j -> 'subs') = 2, 'push: watch sleep goes to every device');
end $$;
update public.care_events set occurred_at = occurred_at - interval '95 minutes' where id = current_setting('test.push_sleep_id')::uuid;
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"session_id":"sb"}';
select public.care_set_sleep_end(current_setting('test.push_sleep_id')::uuid, now()) \g /dev/null
reset role;
do $$
declare
  k text := current_setting('test.push_secret');
  c net.calls;
  j jsonb;
begin
  select * into c from net.calls order by n desc limit 1;
  perform pg_temp.check(c.body ->> 'op' = 'wake' and c.body ->> 'skip_session' = 'sb', 'push: wake calls the function');
  j := public.care_push_job(k, (c.body ->> 'id')::uuid, 'wake', 'sb');
  perform pg_temp.check(j ->> 'title' = '깼어요' and j ->> 'body' like '__:__ · 잠 1시간 35분' and j ->> 'tag' like '%-wake'
    and jsonb_array_length(j -> 'subs') = 1 and j -> 'subs' -> 0 ->> 'endpoint' like '%device-a', 'push: wake message, waker skipped');
end $$;
-- 깼어요를 취소하면(다시 자는 중) 안 보낸다. 지난 잠의 끝을 고친 것도 부르지 않는다
set role authenticated;
select public.care_set_sleep_end(current_setting('test.push_sleep_id')::uuid, null) \g /dev/null
reset role;
do $$
declare n0 bigint := (select count(*) from net.calls);
begin
  perform pg_temp.check(public.care_push_job(current_setting('test.push_secret'), current_setting('test.push_sleep_id')::uuid, 'wake') ->> 'skip' = 'undone', 'push: undone wake is skipped');
  update public.care_events set ended_at = occurred_at + interval '10 minutes' where id = current_setting('test.push_sleep_id')::uuid;
  perform pg_temp.check((select count(*) from net.calls) = n0, 'push: fixing an old sleep end does not notify');
end $$;

-- 결과 받기: 201 은 적고, 410 은 지운다
do $$
declare r jsonb;
begin
  r := public.care_push_done(current_setting('test.push_secret'),
    '[{"endpoint":"https://push.example.com/device-a","status":201},{"endpoint":"https://push.example.com/device-b","status":410}]');
  perform pg_temp.check((r ->> 'removed')::int = 1 and (select count(*) from public.care_push_subs) = 1
    and (select last_status = 201 and last_sent_at is not null from public.care_push_subs), 'push: results recorded, gone subscription removed');
  perform pg_temp.check((public.care_push_done('nope', '[]') ->> 'denied')::boolean, 'push: results need the secret');
end $$;

-- 알림이 고장 나도 기록은 들어간다
create or replace function net.http_post(url text, body jsonb default '{}', headers jsonb default '{}') returns bigint language plpgsql as $$
begin raise exception 'network down'; end $$;
set role authenticated;
select public.care_add_event('{"id":"aaaaaaaa-0000-0000-0000-000000000009","kind":"diaper","detail":{"type":"pee"},"force":true}') \g /dev/null
reset role;
do $$ begin
  perform pg_temp.check(exists (select 1 from public.care_events where id = 'aaaaaaaa-0000-0000-0000-000000000009'), 'push: a failing notification does not block saving');
end $$;
set role authenticated;
select public.care_push_unsubscribe('https://push.example.com/device-a') \g /dev/null
reset role;
do $$ begin
  perform pg_temp.check((select count(*) from public.care_push_subs) = 0, 'push: unsubscribe removes the row');
end $$;

-- ── 025: 워치 메뉴 ─────────────
select public.care_watch_key_new('시험 워치 4') as watch_key4 \gset
select set_config('test.watch_key4', :'watch_key4', false) \g /dev/null
update public.care_events set occurred_at = occurred_at - interval '3 days', ended_at = ended_at - interval '3 days'
 where occurred_at > now() - interval '1 day';
update public.care_events set ended_at = occurred_at + interval '1 minute' where kind = 'sleep' and ended_at is null and deleted_at is null;
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
select public.care_set_feed_amounts(array[160, 200]) \g /dev/null
reset role;
set role anon;
set request.jwt.claim.sub = '';
set request.jwt.claims = '';
do $$
declare
  k text := current_setting('test.watch_key4');
  j jsonb;
  r jsonb;
begin
  perform pg_temp.check((public.care_watch_menu('wrong') ->> 'denied')::boolean, 'watch menu: wrong key is denied');
  j := public.care_watch_menu(k) -> 'items';
  perform pg_temp.check((select string_agg(x ->> 'label', ',' order by n) from jsonb_array_elements(j) with ordinality t(x, n)) = '잠들었어요,쉬,응아,쉬+응아,수유 160ml,수유 200ml',
                        'watch menu: items follow the feed amounts setting');
  perform pg_temp.check(j -> 4 ->> 'code' = 'feed:160', 'watch menu: codes');
  r := public.care_watch_do(k, '잠들었어요');
  perform pg_temp.check(r ->> 'status' = 'saved' and r ->> 'message' like '잠들었어요 __:__', 'watch do: label works');
  perform pg_temp.check(public.care_watch_menu(k) -> 'items' -> 0 ->> 'label' = '깼어요', 'watch menu: shows wake while asleep');
  r := public.care_watch_do(k, 'wake');
  perform pg_temp.check(r ->> 'status' = 'saved' and r ->> 'message' like '깼어요%', 'watch do: code works');
  r := public.care_watch_do(k, '쉬+응아');
  perform pg_temp.check(r ->> 'message' like '기저귀 소변+대변 __:__', 'watch do: diaper');
  r := public.care_watch_do(k, '수유 160ml');
  perform pg_temp.check(r ->> 'message' like '수유 160ml __:__', 'watch do: feed by label');
  r := public.care_watch_do(k, 'feed:200');
  perform pg_temp.check(r ->> 'status' = 'already', 'watch do: double tap guard still applies');
  perform pg_temp.check(public.care_watch_do(k, '설거지') ->> 'status' = 'unknown', 'watch do: unknown item');
  perform pg_temp.check(public.care_watch_do('wrong', 'pee') ->> 'status' = 'denied', 'watch do: wrong key is denied');
end $$;
reset role;

-- ── 028: 할 일(한 번짜리 + 되풀이) ─────────────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare
  r jsonb; l jsonb; v_id uuid; v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_dow smallint := extract(dow from (now() at time zone 'Asia/Seoul')::date)::smallint;
begin
  -- 다음에 돌아오는 날
  perform pg_temp.check(public.care_todo_next('daily', '{}', null, date '2026-12-12') = date '2026-12-13', 'todo next: daily');
  perform pg_temp.check(public.care_todo_next('every', '{}', 3, date '2026-12-12') = date '2026-12-15', 'todo next: every 3 days');
  perform pg_temp.check(public.care_todo_next('weekly', '{2,5}', null, date '2026-12-12') = date '2026-12-15', 'todo next: sat -> tue');
  perform pg_temp.check(public.care_todo_next('weekly', '{2,5}', null, date '2026-12-15') = date '2026-12-18', 'todo next: tue -> fri (not the same day)');
  perform pg_temp.check(public.care_todo_next('weekly', '{6}', null, date '2026-12-12') = date '2026-12-19', 'todo next: same weekday is a week later');
  perform pg_temp.check(public.care_todo_next('monthly', '{25}', null, date '2026-12-12') = date '2026-12-25', 'todo next: monthly this month');
  perform pg_temp.check(public.care_todo_next('monthly', '{25}', null, date '2026-12-25') = date '2027-01-25', 'todo next: monthly next month');
  perform pg_temp.check(public.care_todo_next('monthly', '{31}', null, date '2027-01-31') = date '2027-02-28', 'todo next: monthly 31st falls on the last day');

  -- 한 번짜리: 기한 없이, 끝냄, 되돌리기
  r := public.care_set_todo('{"title":" 분유 주문 "}');
  v_id := (r ->> 'id')::uuid;
  l := public.care_todos();
  perform pg_temp.check(l ->> 'today' = v_today::text and l -> 'todos' -> 0 ->> 'title' = '분유 주문' and l -> 'todos' -> 0 ->> 'due_date' is null
                        and not (l -> 'todos' -> 0 ->> 'done_today')::boolean, 'todo: one-off without a date');
  perform pg_temp.check(public.care_done_todo(v_id) ->> 'status' = 'done', 'todo: done');
  perform pg_temp.check(public.care_done_todo(v_id) ->> 'status' = 'already', 'todo: done twice is already');
  perform pg_temp.check((public.care_todos() -> 'todos' -> 0 ->> 'done_today')::boolean, 'todo: done one-off stays in the list for a while');
  perform pg_temp.check(public.care_done_todo(v_id, false) ->> 'status' = 'undone', 'todo: undo');
  perform pg_temp.check(public.care_todos() -> 'todos' -> 0 ->> 'done_at' is null, 'todo: undone is open again');
  perform pg_temp.check(public.care_done_todo(v_id, false) ->> 'status' = 'not_done', 'todo: nothing left to undo');
  -- 같은 id 는 고치기
  perform public.care_set_todo(jsonb_build_object('id', v_id, 'title', '분유 2통 주문', 'due_date', v_today + 2, 'note', '압타밀'));
  l := public.care_todos() -> 'todos' -> 0;
  perform pg_temp.check(l ->> 'title' = '분유 2통 주문' and (l ->> 'days_left')::int = 2 and l ->> 'note' = '압타밀', 'todo: same id updates');
  perform pg_temp.check(public.care_cancel_todo(v_id) ->> 'status' = 'cancelled', 'todo: cancelled');
  perform pg_temp.check(jsonb_array_length(public.care_todos() -> 'todos') = 0, 'todo: cancel hides it');

  -- 매일: 날짜를 안 주면 오늘부터, 끝내면 내일로, 되돌리면 오늘로
  r := public.care_set_todo('{"title":"젖병 소독","repeat":"daily"}');
  v_id := (r ->> 'id')::uuid;
  perform pg_temp.check(r ->> 'due_date' = v_today::text, 'todo: daily starts today');
  r := public.care_done_todo(v_id);
  perform pg_temp.check(r ->> 'status' = 'done' and r ->> 'due_date' = (v_today + 1)::text, 'todo: daily moves to tomorrow');
  perform pg_temp.check(public.care_done_todo(v_id) ->> 'status' = 'already', 'todo: daily is not advanced twice a day');
  l := public.care_todos() -> 'todos' -> 0;
  perform pg_temp.check((l ->> 'done_today')::boolean and (l ->> 'days_left')::int = 1, 'todo: daily done today, due tomorrow');
  r := public.care_done_todo(v_id, false);
  perform pg_temp.check(r ->> 'status' = 'undone' and r ->> 'due_date' = v_today::text, 'todo: daily undo comes back to today');
  -- 밀린 매일: 끝내면 밀린 만큼이 아니라 내일로
  perform public.care_set_todo(jsonb_build_object('id', v_id, 'title', '젖병 소독', 'repeat', 'daily', 'due_date', v_today - 3));
  perform pg_temp.check(public.care_done_todo(v_id) ->> 'due_date' = (v_today + 1)::text, 'todo: overdue daily moves to tomorrow');
  perform public.care_cancel_todo(v_id);

  -- 요일: 오늘이 그 요일이면 오늘부터, 끝내면 다음 주
  r := public.care_set_todo(jsonb_build_object('title', '분리수거', 'repeat', 'weekly', 'repeat_days', jsonb_build_array(v_dow)));
  v_id := (r ->> 'id')::uuid;
  perform pg_temp.check(r ->> 'due_date' = v_today::text, 'todo: weekly on today''s weekday starts today');
  perform pg_temp.check(public.care_done_todo(v_id) ->> 'due_date' = (v_today + 7)::text, 'todo: weekly moves a week');
  perform public.care_cancel_todo(v_id);
  -- 며칠마다: 끝낸 날부터 센다(밀려 있어도)
  r := public.care_set_todo(jsonb_build_object('title', '가습기 청소', 'repeat', 'every', 'repeat_every', 3, 'due_date', v_today - 5));
  v_id := (r ->> 'id')::uuid;
  perform pg_temp.check(public.care_done_todo(v_id) ->> 'due_date' = (v_today + 3)::text, 'todo: every n days counts from the day it was done');
  perform public.care_cancel_todo(v_id);
  -- 매달: 날짜의 일을 따른다
  r := public.care_set_todo('{"title":"관리비","repeat":"monthly","due_date":"2027-01-25"}');
  perform pg_temp.check((select repeat_days = '{25}' from public.care_todos where id = (r ->> 'id')::uuid), 'todo: monthly takes the day from the date');
  perform public.care_cancel_todo((r ->> 'id')::uuid);

  begin
    perform public.care_set_todo('{"title":" "}');
    raise exception 'FAIL: todo without title accepted';
  exception when sqlstate '22023' then raise notice 'ok - todo needs a title';
  end;
  begin
    perform public.care_set_todo('{"title":"x","repeat":"weekly"}');
    raise exception 'FAIL: weekly todo without weekdays accepted';
  exception when sqlstate '22023' then raise notice 'ok - weekly todo needs weekdays';
  end;
  begin
    perform public.care_set_todo('{"title":"x","repeat":"every","repeat_every":1}');
    raise exception 'FAIL: every-1-day todo accepted';
  exception when sqlstate '22023' then raise notice 'ok - every n days needs 2..365';
  end;
end $$;
-- 가족이 아니면 못 읽고 못 쓴다
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_todos();
  raise exception 'FAIL: outsider read todos';
exception when insufficient_privilege then raise notice 'ok - outsider cannot read todos';
end $$;
do $$ begin
  perform public.care_set_todo('{"title":"x"}');
  raise exception 'FAIL: outsider wrote a todo';
exception when insufficient_privilege then raise notice 'ok - outsider cannot write todos';
end $$;
set request.jwt.claim.sub = '';
reset role;

-- ── 029: 아이폰 캘린더 일정 가져오기 ─────────────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare
  r jsonb; l jsonb; u jsonb; v_id uuid; v_before int; v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  v_before := jsonb_array_length(public.care_upcoming(50));
  r := public.care_set_calendar('{"name":" 가족 ","url":"webcal://p12-caldav.icloud.com/published/2/abcDEF"}');
  v_id := (r ->> 'id')::uuid;
  l := public.care_calendars() -> 0;
  perform pg_temp.check(l ->> 'name' = '가족' and l ->> 'host' = 'p12-caldav.icloud.com' and l ->> 'synced_at' is null and not l ? 'url', 'calendar: listed by host, without the address');
  l := public.care_calendar_sources();
  perform pg_temp.check(l -> 0 ->> 'url' = 'https://p12-caldav.icloud.com/published/2/abcDEF', 'calendar: webcal becomes https, never synced is a source');
  r := public.care_calendar_store(v_id, jsonb_build_array(
    jsonb_build_object('uid', 'a', 'on_date', v_today + 3, 'at_time', '10:30', 'title', '예방접종', 'place', '소아과'),
    jsonb_build_object('uid', 'b', 'on_date', v_today - 1, 'end_date', v_today + 1, 'title', '할머니 댁'),
    jsonb_build_object('uid', 'c', 'on_date', v_today - 5, 'title', '지난 일'),
    jsonb_build_object('uid', 'd', 'title', '날짜 없음')));
  perform pg_temp.check((r ->> 'count')::int = 3, 'calendar: stored, skipping events without a date');
  perform pg_temp.check(jsonb_array_length(public.care_calendar_sources()) = 0, 'calendar: fresh calendar is not a source');
  perform pg_temp.check(jsonb_array_length(public.care_calendar_sources(true)) = 1, 'calendar: force lists it anyway');
  u := public.care_upcoming(50);
  perform pg_temp.check(jsonb_array_length(u) = v_before + 2, 'calendar: upcoming gets its events, not the past one');
  perform pg_temp.check(u -> 0 ->> 'title' = '할머니 댁' and (u -> 0 ->> 'days_left')::int = -1 and u -> 0 ->> 'end_date' = (v_today + 1)::text
                        and u -> 0 ->> 'source' = 'calendar' and u -> 0 ->> 'calendar' = '가족' and u -> 0 ->> 'id' like 'cal:%', 'calendar: ongoing multi-day event comes first');
  perform pg_temp.check((select x ->> 'kind' = 'vaccine' and x ->> 'at_time' = '10:30' and x ->> 'place' = '소아과' from jsonb_array_elements(u) x where x ->> 'title' = '예방접종' and x ->> 'source' = 'calendar'),
                        'calendar: a vaccine event counts as a vaccine appointment');
  perform pg_temp.check((select count(*) = 2 from jsonb_array_elements(public.care_appointments()) x where x ->> 'source' = 'calendar'), 'calendar: appointment list has them too');
  perform pg_temp.check((select bool_and(x ->> 'source' = 'board' and x ->> 'calendar' is null) from jsonb_array_elements(u) x where x ->> 'id' not like 'cal:%'), 'calendar: board appointments are marked board');
  -- 못 읽었으면 까닭만 적고 일정은 그대로
  perform public.care_calendar_store(v_id, null, '주소에서 캘린더를 못 읽었어요');
  l := public.care_calendars() -> 0;
  perform pg_temp.check(l ->> 'error' = '주소에서 캘린더를 못 읽었어요' and (l ->> 'count')::int = 3, 'calendar: a failed fetch keeps the events');
  -- 다시 가져오면 통째로 바뀐다
  perform public.care_calendar_store(v_id, jsonb_build_array(jsonb_build_object('uid', 'a', 'on_date', v_today + 4, 'title', '예방접종')));
  l := public.care_calendars() -> 0;
  perform pg_temp.check(l ->> 'error' is null and (l ->> 'count')::int = 1, 'calendar: a new fetch replaces the events');
  -- 이름만 고치면 주소·일정은 그대로, 주소를 바꾸면 일정을 치우고 다시 가져올 것으로
  perform public.care_set_calendar(jsonb_build_object('id', v_id, 'name', '우리 집'));
  l := public.care_calendars() -> 0;
  perform pg_temp.check(l ->> 'name' = '우리 집' and (l ->> 'count')::int = 1 and l ->> 'synced_at' is not null, 'calendar: rename keeps address and events');
  perform public.care_set_calendar(jsonb_build_object('id', v_id, 'name', '우리 집', 'url', 'https://example.com/other.ics'));
  l := public.care_calendars() -> 0;
  perform pg_temp.check(l ->> 'host' = 'example.com' and (l ->> 'count')::int = 0 and l ->> 'synced_at' is null, 'calendar: new address clears events and syncs again');
  perform public.care_calendar_store(v_id, jsonb_build_array(jsonb_build_object('uid', 'a', 'on_date', v_today + 4, 'title', '예방접종')));
  perform pg_temp.check(public.care_remove_calendar(v_id) ->> 'status' = 'removed', 'calendar: removed');
  perform pg_temp.check(jsonb_array_length(public.care_calendars()) = 0 and jsonb_array_length(public.care_upcoming(50)) = v_before, 'calendar: removing takes its events away');
  perform pg_temp.check(public.care_calendar_store(v_id, '[]') ->> 'status' = 'not_found', 'calendar: cannot store into a removed calendar');
  begin
    perform public.care_set_calendar('{"name":"x","url":"http://example.com/a.ics"}');
    raise exception 'FAIL: non-https calendar accepted';
  exception when sqlstate '22023' then raise notice 'ok - calendar address must be https or webcal';
  end;
  begin
    perform public.care_set_calendar('{"name":"x"}');
    raise exception 'FAIL: calendar without address accepted';
  exception when sqlstate '22023' then raise notice 'ok - new calendar needs an address';
  end;
end $$;
-- 주소는 표에서 직접 못 읽는다
do $$ begin
  perform 1 from public.care_calendars;
  raise exception 'FAIL: calendar addresses readable from the table';
exception when insufficient_privilege then raise notice 'ok - calendar table is not readable directly';
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_calendar_sources(true);
  raise exception 'FAIL: outsider read calendar addresses';
exception when insufficient_privilege then raise notice 'ok - outsider cannot read calendar addresses';
end $$;
do $$ begin
  perform public.care_calendar_store('11111111-1111-1111-1111-111111111111', '[]');
  raise exception 'FAIL: outsider stored calendar events';
exception when insufficient_privilege then raise notice 'ok - outsider cannot store calendar events';
end $$;
set request.jwt.claim.sub = '';
reset role;

-- ── 030: 알밤보드 일정과 캘린더 일정이 같은 일이면 한 줄로 ─────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare
  r jsonb; u jsonb; x jsonb; v_cal uuid; v_today date := (now() at time zone 'Asia/Seoul')::date; v_day date; v_before int;
begin
  v_day := v_today + 40;
  v_before := jsonb_array_length(public.care_upcoming(50));
  r := public.care_set_calendar('{"name":"합치기","url":"https://example.com/merge.ics"}');
  v_cal := (r ->> 'id')::uuid;
  perform public.care_set_appointment(jsonb_build_object('on_date', v_day, 'title', '예방접종', 'kind', 'vaccine', 'items', jsonb_build_array('독감 2차')));
  perform public.care_calendar_store(v_cal, jsonb_build_array(
    jsonb_build_object('uid', 'm1', 'on_date', v_day, 'at_time', '09:00', 'title', '세훈이 6개월 접종', 'place', '소아과'),
    jsonb_build_object('uid', 'm2', 'on_date', v_day, 'at_time', '15:00', 'title', '2차 영유아검진'),
    jsonb_build_object('uid', 'm3', 'on_date', v_day + 1, 'at_time', '11:00', 'title', '독감 접종'),
    jsonb_build_object('uid', 'm4', 'on_date', v_day, 'end_date', v_day + 2, 'title', '접종 주간')));
  u := public.care_upcoming(50);
  perform pg_temp.check(jsonb_array_length(u) = v_before + 4, 'merge: the calendar event of the same day and kind is folded away');
  select e into x from jsonb_array_elements(u) e where e ->> 'on_date' = v_day::text and e ->> 'source' = 'board';
  perform pg_temp.check(x ->> 'at_time' = '09:00' and x ->> 'place' = '소아과' and x -> 'items' ->> 0 = '독감 2차', 'merge: the board row borrows time and place');
  perform pg_temp.check(not exists (select 1 from jsonb_array_elements(u) e where e ->> 'title' = '세훈이 6개월 접종'), 'merge: folded event is gone');
  perform pg_temp.check((select count(*) = 3 from jsonb_array_elements(u) e where e ->> 'title' in ('2차 영유아검진', '독감 접종', '접종 주간') and e ->> 'source' = 'calendar'),
                        'merge: another kind, another day and multi-day events stay');
  perform pg_temp.check((select count(*) = 3 from jsonb_array_elements(public.care_appointments()) e where e ->> 'calendar' = '합치기'), 'merge: appointment list folds too');
  -- 알밤보드에 시간이 있으면 그 시간이 이긴다
  perform public.care_set_appointment(jsonb_build_object('id', x ->> 'id', 'on_date', v_day, 'at_time', '10:30', 'title', '예방접종', 'kind', 'vaccine', 'items', jsonb_build_array('독감 2차')));
  select e into x from jsonb_array_elements(public.care_upcoming(50)) e where e ->> 'on_date' = v_day::text and e ->> 'source' = 'board';
  perform pg_temp.check(x ->> 'at_time' = '10:30', 'merge: the board time wins');
  -- 알밤보드 일정을 지우면 캘린더 일정이 다시 나온다
  perform public.care_cancel_appointment((x ->> 'id')::uuid);
  perform pg_temp.check(exists (select 1 from jsonb_array_elements(public.care_upcoming(50)) e where e ->> 'title' = '세훈이 6개월 접종' and e ->> 'kind' = 'vaccine'),
                        'merge: without the board row the calendar event is back');
  perform public.care_remove_calendar(v_cal);
end $$;
set request.jwt.claim.sub = '';
reset role;
do $$ begin
  set local role authenticated;
  perform * from public.care_merged_appointments(current_date, current_date);
  raise exception 'FAIL: inner merge function callable';
exception when insufficient_privilege then raise notice 'ok - inner merge function is not callable directly';
end $$;

-- ── 재고(031): 남은 수 = 센 수 + 들어온 수 − 그 뒤 기저귀 기록 수, 쓰는 중인 것만 줄어든다 ──
set role anon;
do $$ begin
  perform public.care_stock();
  raise exception 'FAIL: anon stock';
exception when insufficient_privilege then raise notice 'ok - anon cannot read stock';
end $$;
reset role;
set role authenticated;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_set_stock_item('{"name":"팬티","qty":10}');
  raise exception 'FAIL: stranger stock';
exception when insufficient_privilege then raise notice 'ok - stranger cannot add stock';
end $$;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare
  r jsonb; l jsonb; a jsonb; b jsonb; c jsonb;
  v_a uuid; v_b uuid; v_c uuid; v_order uuid;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_rate numeric;
  item text := 'select x from jsonb_array_elements($1 -> ''items'') x where x ->> ''id'' = $2::text';
begin
  select round(count(*) / 7.0, 1) into v_rate from public.care_events e
  where e.kind = 'diaper' and e.deleted_at is null
    and e.occurred_at >= (v_today - 7)::timestamp at time zone 'Asia/Seoul' and e.occurred_at < v_today::timestamp at time zone 'Asia/Seoul';
  -- 첫 품목은 바로 쓰는 중, 다음 것은 기다리는 것
  v_a := (public.care_set_stock_item('{"name":" 맥스드라이 밴드 ","size":"3단계","qty":65}') ->> 'id')::uuid;
  v_b := (public.care_set_stock_item('{"name":"맥스드라이 팬티","size":"4단계","qty":104}') ->> 'id')::uuid;
  v_c := (public.care_set_stock_item('{"name":"밤부 팬티","size":"4단계","coming":216}') ->> 'id')::uuid;
  l := public.care_stock();
  execute item into a using l, v_a; execute item into b using l, v_b; execute item into c using l, v_c;
  perform pg_temp.check(l ->> 'today' = v_today::text and (l ->> 'lead_days')::int = 2 and (l ->> 'spare_days')::int = 3
                        and (l -> 'rates' ->> 'diaper')::numeric = v_rate, 'stock: today, order days, daily rate of the last 7 days');
  perform pg_temp.check(a ->> 'name' = '맥스드라이 밴드' and a ->> 'state' = 'using' and (a ->> 'qty')::numeric = 65 and b ->> 'state' = 'waiting' and (b ->> 'qty')::numeric = 104,
                        'stock: first item is in use, the next waits');
  perform pg_temp.check((c ->> 'qty')::numeric = 0 and (c ->> 'coming')::numeric = 216 and jsonb_array_length(c -> 'orders') = 1, 'stock: ordered is coming, not in stock');
  perform pg_temp.check(l -> 'items' -> 0 ->> 'id' = v_a::text, 'stock: sorted by size');

  -- 기저귀 기록 둘: 쓰는 중인 것만 줄어든다. 쓰기 시작하기 전의 기록·지운 기록·다른 종류는 세지 않는다
end $$;
-- (do 하나가 한 트랜잭션이라 now() 가 멈춰 있다. 시간이 흘러야 하는 데서 끊는다)
do $$
declare
  r jsonb; l jsonb; a jsonb; b jsonb; c jsonb;
  v_a uuid := (select id from public.care_stock_items where name = '맥스드라이 밴드' and deleted_at is null);
  v_b uuid := (select id from public.care_stock_items where name like '맥스드라이 팬티%' and deleted_at is null);
  v_c uuid := (select id from public.care_stock_items where name = '밤부 팬티' and deleted_at is null);
  v_order uuid;
  item text := 'select x from jsonb_array_elements($1 -> ''items'') x where x ->> ''id'' = $2::text';
begin
  perform public.care_add_event(jsonb_build_object('kind', 'diaper', 'detail', '{"type":"pee"}'::jsonb, 'force', true));
  r := public.care_add_event(jsonb_build_object('kind', 'diaper', 'detail', '{"type":"poo"}'::jsonb, 'force', true));
  perform public.care_add_event(jsonb_build_object('kind', 'diaper', 'detail', '{"type":"pee"}'::jsonb, 'occurred_at', now() - interval '1 hour', 'force', true));
  perform public.care_add_event(jsonb_build_object('kind', 'feed', 'amount_ml', 100, 'force', true));
  l := public.care_stock();
  execute item into a using l, v_a; execute item into b using l, v_b;
  perform pg_temp.check((a ->> 'qty')::numeric = 63 and (a ->> 'used')::numeric = 2 and (a ->> 'counted_qty')::numeric = 65 and (b ->> 'qty')::numeric = 104,
                        'stock: diaper records reduce only the item in use');
  perform public.care_cancel_event((r ->> 'id')::uuid);
  execute item into a using public.care_stock(), v_a;
  perform pg_temp.check((a ->> 'qty')::numeric = 64, 'stock: a cancelled record comes back');

  -- 들어옴은 더하고, 다시 세면 그때부터 새로
  perform public.care_stock_move(jsonb_build_object('item_id', v_a, 'type', 'in', 'qty', 30));
  execute item into a using public.care_stock(), v_a;
  perform pg_temp.check((a ->> 'qty')::numeric = 94, 'stock: in adds');
  perform public.care_stock_move(jsonb_build_object('item_id', v_a, 'type', 'count', 'qty', 60));
  execute item into a using public.care_stock(), v_a;
  perform pg_temp.check((a ->> 'qty')::numeric = 60 and (a ->> 'used')::numeric = 0, 'stock: counting again starts over');

  -- 도착: 오는 중 → 재고, 되돌리기
  v_order := (public.care_stock() -> 'items' -> 2 -> 'orders' -> 0 ->> 'id')::uuid;
  perform pg_temp.check(public.care_stock_arrive(v_order) ->> 'status' = 'arrived', 'stock: arrive');
  execute item into c using public.care_stock(), v_c;
  perform pg_temp.check((c ->> 'qty')::numeric = 216 and (c ->> 'coming')::numeric = 0, 'stock: arrived order is in stock');
  perform pg_temp.check(public.care_stock_arrive(v_order) ->> 'status' = 'not_found', 'stock: arrive twice does nothing');
  perform pg_temp.check(public.care_stock_arrive(v_order, false) ->> 'status' = 'undone', 'stock: undo arrive');
  execute item into c using public.care_stock(), v_c;
  perform pg_temp.check((c ->> 'qty')::numeric = 0 and (c ->> 'coming')::numeric = 216, 'stock: undone order is coming again');

  -- 바꿔 쓰기: 쓰던 것은 남은 수로 굳고, 새것에서 줄어든다
  perform pg_temp.check(public.care_use_stock_item(v_b) ->> 'status' = 'using' and public.care_use_stock_item(v_b) ->> 'status' = 'already', 'stock: switch');
end $$;
do $$
declare
  r jsonb; l jsonb; a jsonb; b jsonb; c jsonb;
  v_a uuid := (select id from public.care_stock_items where name = '맥스드라이 밴드' and deleted_at is null);
  v_b uuid := (select id from public.care_stock_items where name like '맥스드라이 팬티%' and deleted_at is null);
  v_c uuid := (select id from public.care_stock_items where name = '밤부 팬티' and deleted_at is null);
  v_order uuid;
  item text := 'select x from jsonb_array_elements($1 -> ''items'') x where x ->> ''id'' = $2::text';
begin
  perform public.care_add_event(jsonb_build_object('kind', 'diaper', 'detail', '{"type":"pee"}'::jsonb, 'force', true));
  l := public.care_stock();
  execute item into a using l, v_a; execute item into b using l, v_b;
  perform pg_temp.check(a ->> 'state' = 'waiting' and (a ->> 'qty')::numeric = 60 and b ->> 'state' = 'using' and (b ->> 'qty')::numeric = 103,
                        'stock: after the switch the new item is reduced');
  perform pg_temp.check((select count(*) from public.care_stock_items where state = 'using' and deleted_at is null) = 1, 'stock: one item in use');

  -- 고치기·주문 기준·지우기·잘못된 입력
  perform public.care_set_stock_item(jsonb_build_object('id', v_b, 'name', '맥스드라이 팬티 남아', 'size', '4단계'));
  execute item into b using public.care_stock(), v_b;
  perform pg_temp.check(b ->> 'name' = '맥스드라이 팬티 남아' and b ->> 'state' = 'using' and (b ->> 'qty')::numeric = 103, 'stock: rename keeps state and count');
  perform public.care_set_stock_days(1, 5);
  l := public.care_stock();
  perform pg_temp.check((l ->> 'lead_days')::int = 1 and (l ->> 'spare_days')::int = 5, 'stock: order days saved');
  perform public.care_set_stock_days(2, 3);
  r := public.care_cancel_stock_item(v_c);
  perform pg_temp.check(r ->> 'status' = 'cancelled' and jsonb_array_length(public.care_stock() -> 'items') = 2, 'stock: cancel item');
  perform pg_temp.check(public.care_stock_move(jsonb_build_object('item_id', v_c, 'type', 'in', 'qty', 1)) ->> 'status' = 'not_found', 'stock: no move on a cancelled item');
  begin
    perform public.care_stock_move(jsonb_build_object('item_id', v_a, 'type', 'in', 'qty', 0));
    raise exception 'FAIL: zero in';
  exception when invalid_parameter_value then raise notice 'ok - stock: zero in rejected';
  end;
  begin
    perform public.care_set_stock_item('{"name":"","qty":1}');
    raise exception 'FAIL: nameless stock';
  exception when invalid_parameter_value then raise notice 'ok - stock: nameless item rejected';
  end;
  perform public.care_cancel_stock_item(v_a);
  perform public.care_cancel_stock_item(v_b);
  -- 분유: 통·스푼 무게가 있어야 넣는다. 800g 통, 4.5g 스푼, 스푼의 완성량 33.3ml → 한 통에 5920ml
  begin
    perform public.care_set_stock_item('{"kind":"formula","name":"압타밀","qty":2}');
    raise exception 'FAIL: formula without pack';
  exception when invalid_parameter_value then raise notice 'ok - stock: formula needs pack and scoop';
  end;
  perform public.care_set_stock_item('{"kind":"formula","name":"압타밀","size":"2단계","qty":2,"coming":1.5,"pack_g":800,"scoop_g":4.5,"scoop_ml":33.3}');
  l := public.care_stock();
  a := l -> 'items' -> 0;
  perform pg_temp.check(jsonb_array_length(l -> 'items') = 1 and a ->> 'kind' = 'formula' and a ->> 'state' = 'using' and (a ->> 'qty')::numeric = 2
                        and (a ->> 'coming')::numeric = 1.5 and (a ->> 'per')::numeric = 5920 and (l -> 'rates' ->> 'formula') is not null,
                        'stock: formula item is in use next to diapers, one can makes 5920ml');
end $$;
do $$
declare a jsonb;
begin
  -- 수유 592ml = 0.1통. 모유·유축 수유와 기저귀는 세지 않는다
  perform public.care_add_event(jsonb_build_object('kind', 'feed', 'amount_ml', 592, 'force', true));
  perform public.care_add_event(jsonb_build_object('kind', 'feed', 'amount_ml', 100, 'detail', '{"method":"pumped"}'::jsonb, 'force', true));
  perform public.care_add_event(jsonb_build_object('kind', 'diaper', 'detail', '{"type":"pee"}'::jsonb, 'force', true));
  a := public.care_stock() -> 'items' -> 0;
  perform pg_temp.check((a ->> 'qty')::numeric = 1.9 and (a ->> 'used')::numeric = 0.1, 'stock: formula feeds reduce cans, pumped milk does not');
  perform public.care_cancel_stock_item((a ->> 'id')::uuid);
end $$;
set request.jwt.claim.sub = '';
reset role;
do $$ begin
  set local role authenticated;
  perform * from public.care_stock_qty(gen_random_uuid());
  raise exception 'FAIL: stock qty callable';
exception when insufficient_privilege then raise notice 'ok - stock qty is not callable directly';
end $$;

-- ── 039: 끝낸 할 일의 끝낸 때 고치기 ─────────────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare
  r jsonb; v_one uuid; v_rep uuid; v_at timestamptz := now() - interval '2 hours'; v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  v_one := (public.care_set_todo('{"title":"끝낸 때 고치기"}') ->> 'id')::uuid;
  perform pg_temp.check(public.care_set_todo_done_at(v_one, v_at) ->> 'status' = 'not_done', 'done time: nothing to change before it is done');
  perform public.care_done_todo(v_one);
  r := public.care_set_todo_done_at(v_one, now() - interval '3 days');
  perform pg_temp.check(r ->> 'status' = 'saved', 'done time: a one-off can move to another day');
  perform pg_temp.check((select done_at = now() - interval '3 days' from public.care_todos where id = v_one)
                        and (select done_at = now() - interval '3 days' from public.care_todo_log where todo_id = v_one and undone_at is null), 'done time: todo and log both moved');
  perform pg_temp.check(public.care_set_todo_done_at(v_one, now() + interval '1 hour') ->> 'status' = 'future_time', 'done time: not in the future');
  perform pg_temp.check(public.care_set_todo_done_at(v_one, now() - interval '40 days') ->> 'status' = 'too_old', 'done time: not older than 30 days');
  perform pg_temp.check(public.care_set_todo_done_at(gen_random_uuid(), v_at) ->> 'status' = 'not_found', 'done time: unknown todo');
  perform public.care_done_todo(v_one, false);
  perform pg_temp.check((select done_at is null from public.care_todos where id = v_one), 'done time: undo still works after the change');
  perform public.care_cancel_todo(v_one);

  v_rep := (public.care_set_todo(jsonb_build_object('title', '끝낸 때 되풀이', 'repeat', 'daily', 'due_date', v_today)) ->> 'id')::uuid;
  perform public.care_done_todo(v_rep);
  perform pg_temp.check(public.care_set_todo_done_at(v_rep, now() - interval '2 days') ->> 'status' = 'other_day', 'done time: a repeating todo stays within the day');
  -- 그날 0시(한국)로: 같은 날이라 된다
  r := public.care_set_todo_done_at(v_rep, (v_today::timestamp at time zone 'Asia/Seoul'));
  perform pg_temp.check(r ->> 'status' = 'saved' and (select due_date = v_today + 1 and done_at = (v_today::timestamp at time zone 'Asia/Seoul') from public.care_todos where id = v_rep),
                        'done time: repeating todo moved within the day, next date untouched');
  perform pg_temp.check((public.care_todo_day() -> 'done' @> jsonb_build_array(jsonb_build_object('todo_id', v_rep))), 'done time: still listed for the day');
  perform public.care_cancel_todo(v_rep);
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_set_todo_done_at(gen_random_uuid(), now());
  raise exception 'FAIL: outsider changed a done time';
exception when insufficient_privilege then raise notice 'ok - outsider cannot change done times';
end $$;
set request.jwt.claim.sub = '';
reset role;

-- ── 040: 기한이 다가온 할 일 알림 ─────────────────────
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare
  j jsonb; k text := current_setting('test.push_secret'); v_today date := (now() at time zone 'Asia/Seoul')::date; a uuid; b uuid; c uuid; d uuid; e uuid; f uuid;
begin
  perform pg_temp.check((public.care_push_todo_job('wrong-secret-wrong-secret-wrong-secret') ->> 'denied')::boolean, 'todo reminder: wrong secret is denied');
  a := (public.care_set_todo(jsonb_build_object('title', '알림 오늘', 'due_date', v_today)) ->> 'id')::uuid;
  b := (public.care_set_todo(jsonb_build_object('title', '알림 내일', 'due_date', v_today + 1)) ->> 'id')::uuid;
  c := (public.care_set_todo(jsonb_build_object('title', '알림 모레', 'due_date', v_today + 2)) ->> 'id')::uuid;
  d := (public.care_set_todo(jsonb_build_object('title', '알림 매일', 'repeat', 'daily', 'due_date', v_today)) ->> 'id')::uuid;
  e := (public.care_set_todo(jsonb_build_object('title', '알림 며칠마다', 'repeat', 'every', 'repeat_every', 3, 'due_date', v_today)) ->> 'id')::uuid;
  f := (public.care_set_todo(jsonb_build_object('title', '알림 기한 없음')) ->> 'id')::uuid;
  j := public.care_push_todo_job(k);
  perform pg_temp.check(j ->> 'title' ~ '^할 일 · (밀린 것 \d+ · )?오늘 \d+ · 내일 \d+$' and j ->> 'tag' = 'todos-' || v_today and j ? 'subs', 'todo reminder: title counts by day (' || (j ->> 'title') || ')');
  perform pg_temp.check(j ->> 'body' ~ '오늘: .*알림 오늘' and j ->> 'body' ~ '오늘: .*알림 며칠마다' and j ->> 'body' ~ '내일: .*알림 내일', 'todo reminder: body lists today and tomorrow');
  perform pg_temp.check(j ->> 'body' !~ '알림 모레|알림 매일|알림 기한 없음', 'todo reminder: later, daily and undated todos are left out');
  perform public.care_done_todo(a);
  perform public.care_done_todo(e);
  j := public.care_push_todo_job(k);
  perform pg_temp.check(j ->> 'body' !~ '알림 오늘|알림 며칠마다', 'todo reminder: done todos are left out');
  perform public.care_cancel_todo(a); perform public.care_cancel_todo(b); perform public.care_cancel_todo(c);
  perform public.care_cancel_todo(d); perform public.care_cancel_todo(e); perform public.care_cancel_todo(f);
end $$;
do $$ begin
  perform public.care_todo_reminder();
  raise exception 'FAIL: family called the reminder directly';
exception when insufficient_privilege then raise notice 'ok - reminder is for the scheduler only';
end $$;
set request.jwt.claim.sub = '';
reset role;

\echo 'ALL SQL TESTS PASSED'

-- ── 집안 물건(041): 산 것·쓴 것·센 것으로 남은 수와 하루에 쓰는 수 ──
set role anon;
do $$ begin
  perform public.care_goods();
  raise exception 'FAIL: anon goods';
exception when insufficient_privilege then raise notice 'ok - anon cannot read goods';
end $$;
reset role;
set role authenticated;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform public.care_set_goods('{"name":"화장지"}');
  raise exception 'FAIL: stranger goods';
exception when insufficient_privilege then raise notice 'ok - stranger cannot add goods';
end $$;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare
  r jsonb; x jsonb; l jsonb;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_tissue uuid; v_sheet uuid; v_rice uuid; v_move uuid;
  item text := 'select x from jsonb_array_elements($1 -> ''items'') x where x ->> ''id'' = $2::text';
begin
  -- 화장지: 11일 전에 30롤을 샀다. 쓴 것이 드러난 적이 없어 언제 떨어질지 모른다
  r := public.care_set_goods(jsonb_build_object('name', ' 화장지 ', 'unit', '롤', 'place', '욕실', 'low_at', 6, 'url', 'https://example.com/tissue',
         'first', jsonb_build_object('type', 'buy', 'qty', 30, 'on_date', v_today - 11, 'price', 22490, 'store', '코스트코 고척점')));
  v_tissue := (r ->> 'id')::uuid;
  execute item into x using public.care_goods(), v_tissue;
  if x ->> 'name' <> '화장지' or (x ->> 'qty')::numeric <> 30 or x ->> 'per_day' is not null or x ->> 'run_out' is not null or (x ->> 'low')::boolean
     or (x #>> '{last_buy,price}')::int <> 22490 or x #>> '{last_buy,store}' <> '코스트코 고척점' then
    raise exception 'FAIL: new goods %', x;
  end if;
  raise notice 'ok - bought goods: qty, last buy, no rate yet';
  -- 5일 전에 세어 보니 24롤: 6일에 6롤 → 하루 1롤, 24일분
  perform public.care_goods_move(jsonb_build_object('goods_id', v_tissue, 'type', 'count', 'qty', 24, 'on_date', v_today - 5));
  execute item into x using public.care_goods(), v_tissue;
  if (x ->> 'qty')::numeric <> 24 or (x ->> 'per_day')::numeric <> 1 or x ->> 'rate_from' <> 'seen' or (x ->> 'days_left')::int <> 24
     or (x ->> 'run_out')::date <> v_today + 24 then
    raise exception 'FAIL: counted goods %', x;
  end if;
  raise notice 'ok - recount shows use: per day, days left, run out';
  -- 썼어요 20 → 4롤(살 때), 내역은 최근 것부터 남은 수와 함께. 지우면 되돌아오고 되살리면 다시 줄어든다
  v_move := (public.care_goods_move(jsonb_build_object('goods_id', v_tissue, 'type', 'use', 'qty', 20)) ->> 'id')::uuid;
  execute item into x using public.care_goods(), v_tissue;
  l := public.care_goods_log(v_tissue) -> 'log';
  if (x ->> 'qty')::numeric <> 4 or not (x ->> 'low')::boolean or jsonb_array_length(l) <> 3
     or l #>> '{0,type}' <> 'use' or (l #>> '{0,left}')::numeric <> 4 or (l #>> '{2,left}')::numeric <> 30 or (l #>> '{2,price}')::int <> 22490 then
    raise exception 'FAIL: used goods % / %', x, l;
  end if;
  if public.care_cancel_goods_move(v_move) ->> 'status' <> 'cancelled' then raise exception 'FAIL: cancel goods move'; end if;
  execute item into x using public.care_goods(), v_tissue;
  if (x ->> 'qty')::numeric <> 24 then raise exception 'FAIL: cancelled move still counted %', x; end if;
  if public.care_cancel_goods_move(v_move, false) ->> 'status' <> 'restored' then raise exception 'FAIL: restore goods move'; end if;
  execute item into x using public.care_goods(), v_tissue;
  if (x ->> 'qty')::numeric <> 4 then raise exception 'FAIL: restored move %', x; end if;
  raise notice 'ok - use, low, log with left, cancel and restore a move';

  -- 드라이 시트: 하루에 1장씩 쓴다고 적어 두면 날마다 저절로 줄어든다
  v_sheet := (public.care_set_goods(jsonb_build_object('name', '드라이 시트', 'unit', '장', 'use_per_day', 1,
         'first', jsonb_build_object('type', 'buy', 'qty', 200, 'on_date', v_today - 127))) ->> 'id')::uuid;
  execute item into x using public.care_goods(), v_sheet;
  if (x ->> 'qty')::numeric <> 73 or (x ->> 'per_day')::numeric <> 1 or x ->> 'rate_from' <> 'set' or (x ->> 'run_out')::date <> v_today + 73 then
    raise exception 'FAIL: daily goods %', x;
  end if;
  raise notice 'ok - set daily use: drops by itself';

  -- 쌀: 43일 전 5kg, 어제 5kg 를 다 먹음, 오늘 4kg → 42일에 5kg, 4kg 남음
  v_rice := (public.care_set_goods(jsonb_build_object('name', '쌀', 'unit', 'kg',
         'first', jsonb_build_object('type', 'buy', 'qty', 5, 'on_date', v_today - 43, 'note', '고시히카리 5kg'))) ->> 'id')::uuid;
  perform public.care_goods_move(jsonb_build_object('goods_id', v_rice, 'type', 'use', 'qty', 5, 'on_date', v_today - 1, 'price', 100, 'store', '안 들어감'));
  perform public.care_goods_move(jsonb_build_object('goods_id', v_rice, 'type', 'buy', 'qty', 4));
  execute item into x using public.care_goods(), v_rice;
  l := public.care_goods_log(v_rice) -> 'log';
  if (x ->> 'qty')::numeric <> 4 or (x ->> 'per_day')::numeric <> round(5 / 42.0, 4) or (x ->> 'days_left')::int <> 33
     or l #>> '{1,store}' is not null or l #>> '{1,price}' is not null or l #>> '{2,note}' <> '고시히카리 5kg' then
    raise exception 'FAIL: rice % / %', x, l;
  end if;
  raise notice 'ok - finished a pack: rate from use, price and store only on buys';

  -- 고치기, 못 넣는 것, 지우기
  perform public.care_set_goods(jsonb_build_object('id', v_rice, 'name', '쌀(백미)', 'unit', 'kg', 'low_at', 2));
  execute item into x using public.care_goods(), v_rice;
  if x ->> 'name' <> '쌀(백미)' or (x ->> 'low_at')::numeric <> 2 then raise exception 'FAIL: edit goods %', x; end if;
  begin perform public.care_goods_move(jsonb_build_object('goods_id', v_rice, 'type', 'buy', 'qty', 1, 'on_date', v_today + 1)); raise exception 'FAIL: future goods move';
  exception when invalid_parameter_value then null; end;
  begin perform public.care_goods_move(jsonb_build_object('goods_id', v_rice, 'type', 'use', 'qty', 0)); raise exception 'FAIL: zero use';
  exception when invalid_parameter_value then null; end;
  begin perform public.care_set_goods('{"name":"링크","url":"javascript:alert(1)"}'); raise exception 'FAIL: bad url';
  exception when invalid_parameter_value then null; end;
  if public.care_goods_move(jsonb_build_object('goods_id', gen_random_uuid(), 'type', 'buy', 'qty', 1)) ->> 'status' <> 'not_found' then raise exception 'FAIL: move on missing goods'; end if;
  if public.care_cancel_goods(v_rice) ->> 'status' <> 'cancelled' then raise exception 'FAIL: cancel goods'; end if;
  execute item into x using public.care_goods(), v_rice;
  if x is not null or public.care_goods_log(v_rice) ->> 'status' <> 'not_found' then raise exception 'FAIL: cancelled goods still listed'; end if;
  raise notice 'ok - edit, bad input rejected, cancel goods';
end $$;
do $$ begin
  perform public.care_goods_walk(gen_random_uuid());
  raise exception 'FAIL: goods walk callable';
exception when insufficient_privilege then raise notice 'ok - goods inner function is not callable directly';
end $$;
reset role;

-- ── Claude 커넥터로 집안 물건(042): OAuth 토큰은 care_agent_* 로만, 이름으로 찾아 넣는다 ──
insert into public.care_agent_config values ('client_id', 'test-client') on conflict (key) do update set value = excluded.value;
insert into public.care_agent_access (user_id, level) values ('11111111-1111-1111-1111-111111111111', 'read')
  on conflict (user_id) do update set level = excluded.level;
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"client_id":"test-client"}';
do $$ begin
  perform public.care_goods();
  raise exception 'FAIL: oauth token read board goods';
exception when insufficient_privilege then raise notice 'ok - oauth token cannot call the board goods function';
end $$;
do $$
declare r jsonb;
begin
  r := public.care_agent_goods();
  if jsonb_array_length(r -> 'items') < 2 then raise exception 'FAIL: agent goods list %', r; end if;
  begin perform public.care_agent_goods_record('{"name":"달걀","type":"buy","qty":30}'); raise exception 'FAIL: read level wrote goods';
  exception when insufficient_privilege then null; end;
  raise notice 'ok - agent reads goods, read level cannot write';
end $$;
reset role;
update public.care_agent_access set level = 'write' where user_id = '11111111-1111-1111-1111-111111111111';
set role authenticated;
do $$
declare
  r jsonb; v_move uuid;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  -- 없는 물건을 '썼어요'로는 만들지 않는다. '샀어요'면 새로 만든다
  if public.care_agent_goods_record('{"name":"달걀","type":"use","qty":8}') ->> 'status' <> 'not_found' then raise exception 'FAIL: use on missing goods'; end if;
  r := public.care_agent_goods_record(jsonb_build_object('name', '달걀', 'type', 'buy', 'qty', 30, 'unit', '알', 'on_date', v_today - 4, 'price', 9990, 'store', '코스트코 고척점', 'note', '동물복지란 30구'));
  if r ->> 'status' <> 'saved' or not (r ->> 'created')::boolean or r #>> '{item,unit}' <> '알' or (r #>> '{item,qty}')::numeric <> 30
     or (r #>> '{item,last_buy,price}')::int <> 9990 then
    raise exception 'FAIL: agent buy new goods %', r;
  end if;
  -- 띄어쓰기가 달라도, 이름의 일부만 말해도 같은 물건. 하루에 쓰는 수도 같이 적을 수 있다
  r := public.care_agent_goods_record('{"name":"달 걀","type":"use","qty":8}');
  v_move := (r ->> 'move_id')::uuid;
  if r ->> 'status' <> 'saved' or (r ->> 'created')::boolean or (r #>> '{item,qty}')::numeric <> 22 or (r #>> '{item,per_day}')::numeric <> 2 then
    raise exception 'FAIL: agent use %', r;
  end if;
  if public.care_agent_goods_undo(v_move) ->> 'status' <> 'cancelled' then raise exception 'FAIL: agent undo'; end if;
  r := public.care_agent_goods_record('{"name":"시트","type":"count","qty":70,"use_per_day":2}');
  if r ->> 'status' <> 'saved' or r #>> '{item,name}' <> '드라이 시트' or (r #>> '{item,qty}')::numeric <> 70 or (r #>> '{item,use_per_day}')::numeric <> 2 then
    raise exception 'FAIL: agent partial name %', r;
  end if;
  raise notice 'ok - agent records by name: create on buy, match loosely, undo, set daily use';
  -- 여럿이 걸리면 고르게 한다
  perform public.care_agent_goods_record('{"name":"주방 세제","type":"buy","qty":1}');
  perform public.care_agent_goods_record('{"name":"세탁 세제","type":"buy","qty":1}');
  r := public.care_agent_goods_record('{"name":"세제","type":"use","qty":1}');
  if r ->> 'status' <> 'ambiguous' or jsonb_array_length(r -> 'candidates') <> 2 then raise exception 'FAIL: agent ambiguous %', r; end if;
  begin perform public.care_agent_goods_record('{"name":"세제","type":"buy","qty":1,"url":"ftp://x"}'); raise exception 'FAIL: agent bad url';
  exception when invalid_parameter_value then null; end;
  raise notice 'ok - agent asks when several goods match, rejects bad input';
  -- 044: 분류. 새 물건에 붙고, 있는 물건은 보냈을 때만 바뀐다
  r := public.care_agent_goods_record('{"name":"기저귀 크림","type":"buy","qty":2,"category":"아기용"}');
  if r #>> '{item,place}' <> '아기용' then raise exception 'FAIL: agent category on create %', r; end if;
  r := public.care_agent_goods_record('{"name":"기저귀 크림","type":"use","qty":1}');
  if r #>> '{item,place}' <> '아기용' then raise exception 'FAIL: agent category kept %', r; end if;
  r := public.care_agent_goods_record('{"name":"기저귀 크림","type":"use","qty":1,"category":"생필품"}');
  if r #>> '{item,place}' <> '생필품' then raise exception 'FAIL: agent category changed %', r; end if;
  begin perform public.care_agent_goods_record('{"name":"기저귀 크림","type":"buy","qty":1,"category":"열한글자가넘는분류이름"}'); raise exception 'FAIL: agent long category';
  exception when invalid_parameter_value then null; end;
  raise notice 'ok - agent sets the category';
end $$;
set request.jwt.claims = '';
reset role;

-- ── 이어지는 할 일(043): 앞 할 일을 끝내면 다음 단계의 차례가 온다 ──
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '';
do $$
declare
  r jsonb; l jsonb; v_wash uuid; v_dry uuid; v_fold uuid; v_one uuid;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  v_wash := (public.care_set_todo('{"title":"아기 빨래 세탁기","repeat":"daily","category":"house"}') ->> 'id')::uuid;
  -- 다음 단계는 날짜·되풀이를 보내도 버린다
  r := public.care_set_todo(jsonb_build_object('title', '건조기/널기', 'after_id', v_wash, 'repeat', 'daily', 'due_date', v_today));
  v_dry := (r ->> 'id')::uuid;
  v_fold := (public.care_set_todo(jsonb_build_object('title', '개기', 'after_id', v_dry)) ->> 'id')::uuid;
  select x into l from jsonb_array_elements(public.care_todos() -> 'todos') x where x ->> 'id' = v_dry::text;
  if l ->> 'repeat' is not null or l ->> 'due_date' is not null or l ->> 'ready_at' is not null or l ->> 'after_title' <> '아기 빨래 세탁기' then
    raise exception 'FAIL: step saved plain and waiting %', l;
  end if;
  raise notice 'ok - chain: steps have no date or repeat and wait';

  -- 세탁기 끝냄 → 건조기 차례, 개기는 아직
  r := public.care_done_todo(v_wash);
  if r -> 'next' <> '["건조기/널기"]'::jsonb then raise exception 'FAIL: wash opens dry %', r; end if;
  if (select ready_at from public.care_todos where id = v_dry) is null or (select ready_at from public.care_todos where id = v_fold) is not null then
    raise exception 'FAIL: only the next step is ready';
  end if;
  -- 한 번 더 빨아도 건조기는 한 줄(이미 차례)
  r := public.care_again_todo(v_wash);
  if r ->> 'status' <> 'done' or (r ->> 'count')::int <> 2 or r -> 'next' <> '[]'::jsonb then raise exception 'FAIL: again keeps one ready step %', r; end if;
  raise notice 'ok - chain: finishing opens the next step once';

  -- 건조기 끝냄 → 차례 닫힘, 개기 차례
  r := public.care_done_todo(v_dry);
  if r ->> 'status' <> 'done' or r -> 'next' <> '["개기"]'::jsonb or (select ready_at from public.care_todos where id = v_dry) is not null then
    raise exception 'FAIL: dry done opens fold %', r;
  end if;
  -- 다음 단계는 같은 날 또 끝낼 수 있다(횟수)
  r := public.care_done_todo(v_dry);
  if r ->> 'status' <> 'done' then raise exception 'FAIL: step can be done again %', r; end if;
  r := public.care_again_todo(v_dry);
  if r ->> 'status' <> 'done' or (r ->> 'count')::int <> 3 then raise exception 'FAIL: step again counts %', r; end if;
  -- 되돌리면 마지막 완료만: 건조기 차례는 그대로 닫힘
  perform public.care_done_todo(v_dry, false);
  perform public.care_done_todo(v_dry, false);
  if (select ready_at from public.care_todos where id = v_dry) is not null then raise exception 'FAIL: undo later step keeps it closed'; end if;
  -- 처음 완료까지 되돌리면 건조기 차례가 다시 열리고, 개기 차례는 닫힌다
  r := public.care_done_todo(v_dry, false);
  if r ->> 'status' <> 'undone' or (select ready_at from public.care_todos where id = v_dry) is null
     or (select ready_at from public.care_todos where id = v_fold) is not null then
    raise exception 'FAIL: undo step reopens it and closes the next';
  end if;
  raise notice 'ok - chain: step done many times, undo restores turns';

  -- 세탁기 완료를 모두 되돌리면 건조기 차례도 닫힌다
  perform public.care_done_todo(v_wash, false);
  perform public.care_done_todo(v_wash, false);
  if (select ready_at from public.care_todos where id = v_dry) is not null then raise exception 'FAIL: undo wash closes dry'; end if;
  if (select due_date from public.care_todos where id = v_wash) <> v_today then raise exception 'FAIL: undo wash due back to today'; end if;
  raise notice 'ok - chain: undoing the first step closes the turn';

  -- 고리는 안 된다(세탁기의 앞을 개기로)
  begin
    perform public.care_set_todo(jsonb_build_object('id', v_wash, 'title', '아기 빨래 세탁기', 'after_id', v_fold));
    raise exception 'FAIL: loop allowed';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.care_set_todo(jsonb_build_object('id', v_dry, 'title', '건조기/널기', 'after_id', v_dry));
    raise exception 'FAIL: self after allowed';
  exception when invalid_parameter_value then null;
  end;
  -- 앞 할 일 칸을 안 보낸 저장은 그대로, 빈 값이면 다음 단계에서 빠진다
  perform public.care_set_todo(jsonb_build_object('id', v_dry, 'title', '건조기 돌리기'));
  if (select after_id from public.care_todos where id = v_dry) <> v_wash then raise exception 'FAIL: missing after_id keeps it'; end if;
  -- 한 번짜리 앞 할 일도 된다
  v_one := (public.care_set_todo('{"title":"이유식 만들기"}') ->> 'id')::uuid;
  perform public.care_set_todo(jsonb_build_object('id', v_fold, 'title', '개기', 'after_id', v_one));
  if public.care_done_todo(v_one) -> 'next' <> '["개기"]'::jsonb then raise exception 'FAIL: one-off opens next'; end if;
  perform public.care_set_todo(jsonb_build_object('id', v_fold, 'title', '개기', 'after_id', ''));
  if (select after_id from public.care_todos where id = v_fold) is not null or (select ready_at from public.care_todos where id = v_fold) is not null then
    raise exception 'FAIL: clearing after';
  end if;
  raise notice 'ok - chain: no loops, keep or clear the link, one-off head';

end $$;
reset role;
-- 끝낸 다음 단계는 오래돼도 목록에 남는다(보드의 '다음 차례'에서 고칠 수 있게)
update public.care_todos set done_at = now() - interval '10 days' where title = '건조기 돌리기' and deleted_at is null;
set role authenticated;
do $$
begin
  if not exists (select 1 from jsonb_array_elements(public.care_todos() -> 'todos') x where x ->> 'title' = '건조기 돌리기') then
    raise exception 'FAIL: old step still listed';
  end if;
  perform public.care_cancel_todo((x ->> 'id')::uuid) from jsonb_array_elements(public.care_todos() -> 'todos') x
    where x ->> 'title' in ('아기 빨래 세탁기', '건조기 돌리기', '개기', '이유식 만들기');
  raise notice 'ok - chain: steps stay in the list';
end $$;
reset role;

-- 커넥터: 제목으로 앞 할 일을 잇고, 오늘 할 일에는 차례가 온 것만, 끝낸 일 남기기는 다음 단계도 찾는다
update public.care_agent_access set level = 'write' where user_id = '11111111-1111-1111-1111-111111111111';
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"client_id":"test-client"}';
do $$
declare
  r jsonb; v_wash uuid; v_ster uuid;
begin
  v_wash := (public.care_agent_add_todo('{"title":"젖병 세척","repeat":"daily"}') ->> 'id')::uuid;
  r := public.care_agent_add_todo('{"title":"젖병 소독","after_title":"젖병 세 척"}');
  v_ster := (r ->> 'id')::uuid;
  if r ->> 'status' <> 'saved' or (r ->> 'after_id')::uuid <> v_wash then raise exception 'FAIL: agent add with after %', r; end if;
  if public.care_agent_add_todo('{"title":"젖병 정리","after_title":"없는 일"}') ->> 'status' <> 'after_not_found' then raise exception 'FAIL: after not found'; end if;
  r := public.care_agent_add_todo('{"title":"젖병 정리","after_title":"젖병 소독"}');
  if public.care_agent_update_todo(v_wash, '{"after_title":"젖병 정리"}') ->> 'status' <> 'after_loop' then raise exception 'FAIL: agent loop'; end if;
  if exists (select 1 from jsonb_array_elements(public.care_agent_today(1) -> 'todos') x where x ->> 'title' = '젖병 소독') then
    raise exception 'FAIL: waiting step in today';
  end if;
  r := public.care_agent_log_done('{"title":"젖병 세척"}');
  if r -> 'next' <> '["젖병 소독"]'::jsonb then raise exception 'FAIL: agent log opens next %', r; end if;
  if not exists (select 1 from jsonb_array_elements(public.care_agent_today(1) -> 'todos') x where x ->> 'title' = '젖병 소독') then
    raise exception 'FAIL: ready step not in today';
  end if;
  r := public.care_agent_log_done('{"title":"젖병 소독"}');
  if not (r ->> 'matched')::boolean or r ->> 'id' <> v_ster::text or r -> 'next' <> '["젖병 정리"]'::jsonb then raise exception 'FAIL: agent log matches step %', r; end if;
  r := public.care_agent_log_done('{"title":"젖병 소독"}');
  if not (r ->> 'matched')::boolean or r ->> 'status' <> 'done' then raise exception 'FAIL: agent logs step twice %', r; end if;
  if public.care_agent_update_todo(v_ster, '{"after_title":""}') ->> 'status' <> 'updated' or (select after_id from public.care_todos where id = v_ster) is not null then
    raise exception 'FAIL: agent clears after';
  end if;
  raise notice 'ok - agent: link by title, today shows ready steps, log done matches steps';
end $$;
set request.jwt.claims = '';
reset role;
