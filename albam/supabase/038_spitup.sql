-- 알밤보드 038: 기록 종류에 게움 더하기
--
-- 037 다음에 실행한다(여러 번 실행해도 안전, 지우는 문장 없음).
--   - spitup 게움(한 시각 + 글). 언제 게웠는지 시각을 남겨 수유와의 간격·하루 횟수를 보려고 둔다(2026-12-14)
--     폰 입력 쪽의 [게웠어요]는 지금 시각으로 바로 넣는다(연달아 게울 수 있어 10분 안 같은 종류 확인 없이).
--     지난 시각이나 메모(양·모양)는 [+] 더 넣기의 [게움]으로 넣는다

insert into public.care_record_types (key, label, shape, unit, step, min_value, max_value, default_value, icon, voice_aliases, show_in_more, sort) values
  ('spitup', '게움', 'instant', null, null, null, null, null, 'spitup', '{게움}', true, 6)
on conflict (key) do nothing;
