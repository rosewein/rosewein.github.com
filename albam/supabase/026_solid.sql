-- 알밤보드 022: 기록 종류에 이유식 더하기
--
-- 021 다음에 실행한다(여러 번 실행해도 안전, 지우는 문장 없음).
--   - solid 이유식(한 시각 + 양 ml + 글). 양은 value_num 에 둔다. 무엇을 먹었는지와 반응은 detail.memo
--     수유(feed)와 따로 둔다: 수유량 합계와 수유 간격("배고파요" 기준)에 이유식이 섞이지 않게
--     거의 매일 넣을 것이라 [+] 더 넣기 맨 앞에 둔다. 처음 값은 30ml, 10ml 씩

insert into public.care_record_types (key, label, shape, unit, step, min_value, max_value, default_value, icon, voice_aliases, show_in_more, sort) values
  ('solid', '이유식', 'number', 'ml', 10, 0, 500, 30, 'solid', '{이유식,맘마}', true, 4)
on conflict (key) do nothing;
