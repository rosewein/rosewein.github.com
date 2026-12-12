// 캘린더 파일 읽기(supabase/functions/care-calendar/ics.js): 아이폰 공개 캘린더가 주는 글 → 날짜별 일정.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLines, toSeoul, parseRule, occurrences, expandEvents, seoulDay } from '../../supabase/functions/care-calendar/ics.js';

const cal = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Apple Inc.//iCloud Calendar//EN', 'X-WR-CALNAME:가족',
  // 시간대 덩어리에도 DTSTART·RRULE 이 있다: 일정으로 읽으면 안 된다
  'BEGIN:VTIMEZONE', 'TZID:Asia/Seoul', 'BEGIN:STANDARD', 'DTSTART:19880508T020000', 'RRULE:FREQ=YEARLY;UNTIL=19880507T170000Z;BYMONTH=5;BYDAY=2SU', 'TZOFFSETFROM:+0900', 'TZOFFSETTO:+0900', 'END:STANDARD', 'END:VTIMEZONE',
  ...events.flatMap((lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');
const WINDOW = { from: '2026-12-12', to: '2027-06-10' };
const days = (text, o = WINDOW) => expandEvents(text, o).map((e) => `${e.on_date}${e.end_date ? `~${e.end_date}` : ''}${e.at_time ? ` ${e.at_time}` : ''} ${e.title}`);
const ms = (y, m, d, hh = 0, mm = 0) => Date.UTC(y, m - 1, d, hh, mm);

test('줄: 접힌 줄, 매개, 따옴표 안의 쌍점', () => {
  const lines = parseLines('SUMMARY:가족 \r\n 모임\r\nDTSTART;TZID=Asia/Seoul:20261222T100000\r\nATTENDEE;CN="Kim: Lee":mailto:a@example.com\r\n');
  assert.deepEqual(lines[0], { name: 'SUMMARY', params: {}, value: '가족 모임' });
  assert.deepEqual(lines[1], { name: 'DTSTART', params: { TZID: 'Asia/Seoul' }, value: '20261222T100000' });
  assert.equal(lines[2].value, 'mailto:a@example.com');
});

test('시각: 서울 시각으로', () => {
  assert.deepEqual(toSeoul('20261222'), { ms: ms(2026, 12, 22), allDay: true });
  assert.deepEqual(toSeoul('20261222T100000', { TZID: 'Asia/Seoul' }), { ms: ms(2026, 12, 22, 10), allDay: false });
  assert.deepEqual(toSeoul('20261222T100000'), { ms: ms(2026, 12, 22, 10), allDay: false });        // 시간대 없음 = 서울로
  assert.deepEqual(toSeoul('20261222T180000Z'), { ms: ms(2026, 12, 23, 3), allDay: false });         // UTC 18시 = 서울 다음 날 3시
  assert.deepEqual(toSeoul('20261222T100000', { TZID: 'America/New_York' }), { ms: ms(2026, 12, 23, 0), allDay: false });   // 겨울 -5
  assert.deepEqual(toSeoul('20260701T100000', { TZID: 'America/New_York' }), { ms: ms(2026, 7, 1, 23), allDay: false });    // 여름 -4
  assert.deepEqual(toSeoul('20261222T100000', { TZID: 'No/Such_Zone' }), { ms: ms(2026, 12, 22, 10), allDay: false });
  assert.equal(toSeoul('내일'), null);
  assert.equal(seoulDay(Date.UTC(2026, 11, 12, 16, 0)), '2026-12-13');   // UTC 16시 = 서울 다음 날 1시
  assert.equal(seoulDay(Date.UTC(2026, 11, 12, 3, 0), 180), '2027-06-10');
});

test('한 번짜리: 시각 있는 일정, 하루 종일, 여러 날', () => {
  const text = cal(
    ['UID:a', 'DTSTART;TZID=Asia/Seoul:20261222T100000', 'DTEND;TZID=Asia/Seoul:20261222T110000', 'SUMMARY:예방접종', 'LOCATION:구로 소아과\\, 2층', 'DESCRIPTION:헥사심 3차\\n독감 1차',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:알림', 'TRIGGER:-PT30M', 'UID:alarm', 'END:VALARM'],
    ['UID:b', 'DTSTART;VALUE=DATE:20261225', 'DTEND;VALUE=DATE:20261226', 'SUMMARY:성탄절'],
    ['UID:c', 'DTSTART;VALUE=DATE:20261231', 'DTEND;VALUE=DATE:20270103', 'SUMMARY:할머니 댁'],
    ['UID:d', 'DTSTART;TZID=Asia/Seoul:20270105T220000', 'DTEND;TZID=Asia/Seoul:20270106T000000', 'SUMMARY:자정에 끝남'],
    ['UID:e', 'DTSTART;TZID=Asia/Seoul:20270107T220000', 'DTEND;TZID=Asia/Seoul:20270108T020000', 'SUMMARY:자정을 넘김'],
    ['UID:f', 'DTSTART:20270110T150000Z', 'DURATION:PT1H', 'SUMMARY:UTC 로 적힌 일정'],
    ['UID:g', 'DTSTART;VALUE=DATE:20261201', 'SUMMARY:지난 일'],
    ['UID:h', 'DTSTART;VALUE=DATE:20270701', 'SUMMARY:기간 밖'],
    ['UID:i', 'DTSTART;VALUE=DATE:20261226', 'SUMMARY:취소된 일', 'STATUS:CANCELLED'],
    ['UID:j', 'DTSTART;VALUE=DATE:20261227'],
  );
  const got = expandEvents(text, WINDOW);
  assert.deepEqual(got.map((e) => `${e.on_date}${e.end_date ? `~${e.end_date}` : ''}${e.at_time ? ` ${e.at_time}` : ''} ${e.title}`), [
    '2026-12-22 10:00 예방접종', '2026-12-25 성탄절', '2026-12-27 (제목 없음)', '2026-12-31~2027-01-02 할머니 댁',
    '2027-01-05 22:00 자정에 끝남', '2027-01-07~2027-01-08 22:00 자정을 넘김', '2027-01-11 00:00 UTC 로 적힌 일정',
  ]);
  // 알림(VALARM)의 DESCRIPTION·UID 가 일정 것을 덮지 않는다
  assert.deepEqual(got[0], { uid: 'a', on_date: '2026-12-22', end_date: null, at_time: '10:00', title: '예방접종', place: '구로 소아과, 2층', note: '헥사심 3차\n독감 1차' });
});

test('진행 중인 여러 날 일정은 끝나는 날까지 나온다', () => {
  const text = cal(['UID:a', 'DTSTART;VALUE=DATE:20261210', 'DTEND;VALUE=DATE:20261213', 'SUMMARY:여행'], ['UID:b', 'DTSTART;VALUE=DATE:20261209', 'DTEND;VALUE=DATE:20261212', 'SUMMARY:어제 끝난 여행']);
  assert.deepEqual(days(text), ['2026-12-10~2026-12-12 여행']);
});

test('되풀이: 규칙 읽기', () => {
  const r = parseRule('FREQ=MONTHLY;INTERVAL=2;COUNT=5;BYDAY=2TU,-1FR;BYMONTHDAY=1,-1;BYMONTH=3');
  assert.deepEqual({ ...r, until: null }, { freq: 'MONTHLY', interval: 2, count: 5, until: null, byDay: [{ n: 2, day: 2 }, { n: -1, day: 5 }], byMonthDay: [1, -1], byMonth: [3], plain: true });
  assert.equal(parseRule('FREQ=DAILY;UNTIL=20261231').until, ms(2027, 1, 1) - 1);                 // 그날 끝까지
  assert.equal(parseRule('FREQ=DAILY;UNTIL=20261231T145959Z').until, ms(2026, 12, 31, 23, 59));   // 서울 시각으로
  assert.equal(parseRule('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1').plain, false);
});

test('되풀이: 매일·매주·매달·매년', () => {
  const key = (list) => list.map((t) => new Date(t).toISOString().slice(0, 16).replace('T', ' '));
  const until = ms(2027, 12, 31);
  assert.deepEqual(key(occurrences(ms(2026, 12, 12, 9), parseRule('FREQ=DAILY;COUNT=3'), until)), ['2026-12-12 09:00', '2026-12-13 09:00', '2026-12-14 09:00']);
  assert.deepEqual(key(occurrences(ms(2026, 12, 12), parseRule('FREQ=DAILY;INTERVAL=3;UNTIL=20261220'), until)), ['2026-12-12 00:00', '2026-12-15 00:00', '2026-12-18 00:00']);
  // 2026-12-12 는 토요일. 화·금: 시작한 주의 지난 요일은 세지 않는다
  assert.deepEqual(key(occurrences(ms(2026, 12, 12, 19), parseRule('FREQ=WEEKLY;BYDAY=TU,FR,SA;COUNT=4'), until)), ['2026-12-12 19:00', '2026-12-15 19:00', '2026-12-18 19:00', '2026-12-19 19:00']);
  assert.deepEqual(key(occurrences(ms(2026, 12, 12), parseRule('FREQ=WEEKLY;INTERVAL=2;COUNT=3'), until)), ['2026-12-12 00:00', '2026-12-26 00:00', '2027-01-09 00:00']);
  // 31일은 31일이 있는 달에만, -1 은 말일
  assert.deepEqual(key(occurrences(ms(2026, 12, 31), parseRule('FREQ=MONTHLY;COUNT=3'), until)), ['2026-12-31 00:00', '2027-01-31 00:00', '2027-03-31 00:00']);
  assert.deepEqual(key(occurrences(ms(2026, 12, 31), parseRule('FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3'), until)), ['2026-12-31 00:00', '2027-01-31 00:00', '2027-02-28 00:00']);
  // 둘째 화요일, 마지막 금요일
  assert.deepEqual(key(occurrences(ms(2026, 12, 8), parseRule('FREQ=MONTHLY;BYDAY=2TU;COUNT=3'), until)), ['2026-12-08 00:00', '2027-01-12 00:00', '2027-02-09 00:00']);
  assert.deepEqual(key(occurrences(ms(2026, 12, 25), parseRule('FREQ=MONTHLY;BYDAY=-1FR;COUNT=2'), until)), ['2026-12-25 00:00', '2027-01-29 00:00']);
  // 생일
  assert.deepEqual(key(occurrences(ms(2026, 6, 18), parseRule('FREQ=YEARLY;COUNT=3'), ms(2030, 1, 1))), ['2026-06-18 00:00', '2027-06-18 00:00', '2028-06-18 00:00']);
  assert.deepEqual(key(occurrences(ms(2024, 2, 29), parseRule('FREQ=YEARLY'), ms(2029, 1, 1))), ['2024-02-29 00:00', '2028-02-29 00:00']);
  // 못 읽는 규칙은 첫 날만
  assert.deepEqual(key(occurrences(ms(2026, 12, 31), parseRule('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1'), until)), ['2026-12-31 00:00']);
  // 오래전에 시작한 매일 일정도 기간 안의 날이 나온다(건너뛰기)
  const old = occurrences(ms(2005, 1, 1, 8), parseRule('FREQ=DAILY'), ms(2026, 12, 14, 23), ms(2026, 12, 12));
  assert.deepEqual(key(old).slice(-3), ['2026-12-12 08:00', '2026-12-13 08:00', '2026-12-14 08:00']);
  assert.ok(old.length < 10);
});

test('되풀이 일정 펼치기: 기간 안의 것만, 뺀 날, 한 번만 고친 것', () => {
  const text = cal(
    ['UID:w', 'DTSTART;TZID=Asia/Seoul:20261103T190000', 'DTEND;TZID=Asia/Seoul:20261103T200000', 'RRULE:FREQ=WEEKLY;BYDAY=TU', 'EXDATE;TZID=Asia/Seoul:20261222T190000', 'SUMMARY:수영'],
    // 12월 29일 차례만 수요일 20시로 옮김
    ['UID:w', 'RECURRENCE-ID;TZID=Asia/Seoul:20261229T190000', 'DTSTART;TZID=Asia/Seoul:20261230T200000', 'DTEND;TZID=Asia/Seoul:20261230T210000', 'SUMMARY:수영(옮김)'],
    ['UID:y', 'DTSTART;VALUE=DATE:20260618', 'DTEND;VALUE=DATE:20260619', 'RRULE:FREQ=YEARLY', 'SUMMARY:세훈 생일'],
  );
  assert.deepEqual(days(text, { from: '2026-12-12', to: '2027-01-06' }), ['2026-12-15 19:00 수영', '2026-12-30 20:00 수영(옮김)', '2027-01-05 19:00 수영']);
  assert.deepEqual(days(text, { from: '2027-06-01', to: '2027-06-30' }).filter((d) => /생일/.test(d)), ['2027-06-18 세훈 생일']);
  assert.equal(expandEvents(text, { from: '2026-12-12', to: '2028-12-12', max: 5 }).length, 5);
});

test('캘린더가 아닌 글은 빈 목록', () => {
  assert.deepEqual(expandEvents('<html>로그인</html>', WINDOW), []);
  assert.deepEqual(expandEvents('', WINDOW), []);
});
