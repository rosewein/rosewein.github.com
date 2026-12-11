-- 알밤보드: 통계에 이유식 (026 다음에 실행)
--
-- care_stats() 의 하루마다 이유식 횟수(solid_count)와 양(solid_ml, value_num 의 합)을 더한다.
-- 수유 숫자(feed_count, feed_ml)는 그대로다: 이유식은 따로 센다.
-- 나머지는 007 의 care_stats 와 같다.

create or replace function public.care_stats(p_days int default 7)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  tz     constant text := 'Asia/Seoul';
  v_hour int := public.care_setting_int('day_start_hour', 0);
  v_days int := least(greatest(coalesce(p_days, 7), 1), 92);
  v_today date := ((now() at time zone tz) - make_interval(hours => v_hour))::date;
  v_from  date := v_today - (v_days - 1);
begin
  if not public.care_is_family() then
    raise exception 'not_family' using errcode = '42501';
  end if;

  return (
    with ev as (
      select e.*,
        case when e.kind = 'sleep' then public.care_sleep_day(e.occurred_at, e.detail, v_hour)
             else ((e.occurred_at at time zone tz) - make_interval(hours => v_hour))::date end as day,
        coalesce(e.detail ->> 'when',
                 case when extract(hour from e.occurred_at at time zone tz) >= 18
                        or extract(hour from e.occurred_at at time zone tz) < 6 then 'night' else 'day' end) as sleep_when
      from public.care_events e
      where e.deleted_at is null
        -- 밤잠은 하루 앞에서 시작할 수 있어서 하루 더 넉넉히 읽는다
        and e.occurred_at >= ((v_from - 1)::timestamp + make_interval(hours => v_hour)) at time zone tz
    ), per_day as (
      select day,
        count(*) filter (where kind = 'feed') as feed_count,
        coalesce(sum(amount_ml) filter (where kind = 'feed'), 0) as feed_ml,
        round(avg(extract(epoch from ended_at - occurred_at) / 60) filter (where kind = 'feed' and ended_at is not null))::int as feed_min,
        count(*) filter (where kind = 'solid') as solid_count,
        coalesce(sum(value_num) filter (where kind = 'solid'), 0)::int as solid_ml,
        count(*) filter (where kind = 'diaper') as diaper_total,
        count(*) filter (where kind = 'diaper' and detail ->> 'type' = 'pee') as diaper_pee,
        count(*) filter (where kind = 'diaper' and detail ->> 'type' = 'poo') as diaper_poo,
        count(*) filter (where kind = 'diaper' and detail ->> 'type' = 'both') as diaper_both,
        coalesce(sum(extract(epoch from ended_at - occurred_at) / 60) filter (where kind = 'sleep' and sleep_when = 'day'), 0)::int as nap_min,
        coalesce(sum(extract(epoch from ended_at - occurred_at) / 60) filter (where kind = 'sleep' and sleep_when = 'night'), 0)::int as night_min
      from ev where ended_at is not null or kind <> 'sleep'
      group by day
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'day', d.day,
      'feed_count', coalesce(p.feed_count, 0), 'feed_ml', coalesce(p.feed_ml, 0),
      'feed_min', p.feed_min,
      'solid_count', coalesce(p.solid_count, 0), 'solid_ml', coalesce(p.solid_ml, 0),
      'diaper_total', coalesce(p.diaper_total, 0), 'diaper_pee', coalesce(p.diaper_pee, 0),
      'diaper_poo', coalesce(p.diaper_poo, 0), 'diaper_both', coalesce(p.diaper_both, 0),
      'nap_min', coalesce(p.nap_min, 0), 'night_min', coalesce(p.night_min, 0),
      'sleep_min', coalesce(p.nap_min, 0) + coalesce(p.night_min, 0)
    ) order by d.day), '[]'::jsonb)
    from generate_series(v_from, v_today, interval '1 day') as g(x)
    cross join lateral (select g.x::date as day) d
    left join per_day p on p.day = d.day
  );
end;
$$;

revoke all on function public.care_stats(int) from public, anon;
grant execute on function public.care_stats(int) to authenticated;
