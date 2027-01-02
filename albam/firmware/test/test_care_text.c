/* care_text.c 시험. 웹앱 tests/unit/logic.test.mjs 와 같은 경우들이다.
 *   cc -I main test/test_care_text.c main/care_text.c -o /tmp/test_care_text && /tmp/test_care_text */
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "care_text.h"

static time_t at(int day, int hour, int minute)
{
    struct tm t = { .tm_year = 126, .tm_mon = 10, .tm_mday = day, .tm_hour = hour, .tm_min = minute, .tm_isdst = -1 };
    return mktime(&t);
}

static void same(const char *got, const char *want)
{
    if (strcmp(got, want) != 0) {
        printf("실패: \"%s\" 이어야 하는데 \"%s\"\n", want, got);
        exit(1);
    }
}

static void add_gaps(care_summary_t *s, const int *minutes, int count, int first_hour, int wrap)
{
    for (int i = 0; i < count; i++) {
        s->gaps[s->gap_count].hour = first_hour + (wrap ? i % wrap : i);
        s->gaps[s->gap_count].minutes = minutes[i];
        s->gap_count++;
    }
}

int main(void)
{
    setenv("TZ", "KST-9", 1);
    tzset();
    char text[96];
    time_t now = at(6, 14, 0);   /* 2026-11-06 금 14:00 */

    /* 시각 */
    care_clock(at(6, 9, 5), text, sizeof(text));                       same(text, "09:05");
    care_clock_on(at(6, 9, 0), now, false, text, sizeof(text));        same(text, "09:00");
    care_clock_on(at(5, 9, 0), now, false, text, sizeof(text));        same(text, "어제 09:00");
    care_clock_on(at(5, 9, 0), now, true, text, sizeof(text));         same(text, "어제");
    care_clock_on(at(1, 9, 0), now, false, text, sizeof(text));        same(text, "11/1 09:00");
    care_clock_on(at(5, 23, 50), at(6, 0, 10), false, text, sizeof(text)); same(text, "어제 23:50");

    /* 서버가 주는 시각 글 */
    assert(care_parse_time("2026-11-06T05:00:00+00:00") == at(6, 14, 0));
    assert(care_parse_time("2026-11-06T14:00:00.123456+09:00") == at(6, 14, 0));
    assert(care_parse_time("2026-11-06T05:00:00Z") == at(6, 14, 0));
    assert(care_parse_time("2026-11-05 23:30:00-05:30") == at(6, 14, 0));
    assert(care_parse_time("1970-01-01T00:00:00+00:00") == 0 && care_parse_time("2024-02-29T12:00:00Z") == 1709208000);
    assert(care_parse_time(NULL) == 0 && care_parse_time("어제") == 0);

    /* 지난 시간 */
    care_ago_text(care_ago(now - 155 * 60, now), false, text, sizeof(text)); same(text, "2시간 35분");
    care_ago_text(care_ago(now - 35 * 60, now), false, text, sizeof(text));  same(text, "35분");
    care_ago_text(care_ago(now - 30, now), false, text, sizeof(text));       same(text, "방금");
    care_ago_text(care_ago(now - 120 * 60, now), false, text, sizeof(text)); same(text, "2시간");
    care_ago_text(care_ago(now - 12 * 60, now), true, text, sizeof(text));   same(text, "12분째");
    care_ago_text(care_ago(0, now), false, text, sizeof(text));              same(text, "—");

    /* 기저귀 세부 */
    care_summary_t d = { .valid = true };
    care_diaper_detail(&d, now, text, sizeof(text));                   same(text, "기록 없음");
    d.diaper.at = at(6, 12, 50); d.diaper.type = DIAPER_BOTH;
    care_diaper_detail(&d, now, text, sizeof(text));                   same(text, "12:50 · 소+대");
    d.diaper.type = DIAPER_PEE; d.poo.at = at(6, 9, 10);
    care_diaper_detail(&d, now, text, sizeof(text));                   same(text, "12:50 소변 · 대 09:10");
    d.poo.at = at(5, 9, 10);
    care_diaper_detail(&d, now, text, sizeof(text));                   same(text, "12:50 · 대 어제 09:10");
    d.poo.at = at(3, 9, 10);
    care_diaper_detail(&d, now, text, sizeof(text));                   same(text, "12:50 · 대 11/3 09:10");
    d.diaper.at = at(5, 22, 10); d.diaper.type = DIAPER_BOTH; d.poo.at = 0;
    care_diaper_detail(&d, now, text, sizeof(text));                   same(text, "어제 22:10 · 소+대");

    /* 배고파요 기준: 마지막 수유 시간대의 수유 간격 25% 값 */
    static care_summary_t s;
    const int day[] = { 220, 230, 240, 250, 260, 270, 280 }, evening[] = { 450, 480, 500, 520, 560, 600 }, dawn[] = { 250, 260, 270 };
    add_gaps(&s, day, 7, 8, 0);
    add_gaps(&s, evening, 6, 19, 3);
    add_gaps(&s, dawn, 3, 2, 0);
    s.feed.at = at(8, 10, 30); assert(care_hungry_minutes(&s) == 240);   /* 낮 간격 25% = 235 → 240 */
    s.feed.at = at(8, 20, 30); assert(care_hungry_minutes(&s) == 490);   /* 저녁 수유 뒤에는 길게 */
    s.feed.at = at(8, 3, 30);  assert(care_hungry_minutes(&s) == 250);   /* 새벽 간격이 적으면 전체 간격(25% = 250) */
    s.gap_count = 3;           assert(care_hungry_minutes(&s) == 180);   /* 전체가 10개 미만이면 180 */
    s.old_gap.n = 64; s.old_gap.p25 = 246; assert(care_hungry_minutes(&s) == 250);
    assert(care_hungry_minutes(NULL) == 180);

    /* 대시보드 글 */
    care_view_t v;
    care_summary_t c = { .valid = true, .feed = { .at = at(6, 11, 25), .ml = 200 }, .diaper = { .at = at(6, 12, 50), .type = DIAPER_PEE },
                         .sleep = { .at = at(6, 9, 0), .ended_at = at(6, 13, 20) }, .today = { 3, 570 },
                         .age = { true, 142, 4, 20, true, 3, 28 } };
    care_build_view(&c, now, false, &v);
    same(v.clock, "14:00"); same(v.today, "2026년 11월 6일 금요일"); same(v.total, "오늘 3회 · 570ml");
    same(v.age, "D+142 · 4개월 20일 · 교정 3개월 28일");
    same(v.words, "기분 좋아요"); same(v.prefix, "먹은 지"); same(v.label, "마지막 수유 11:25");
    assert(!v.urgent && v.mood == MOOD_NORMAL && v.ago.hours == 2 && v.ago.minutes == 35);
    same(v.feed.title, "수유"); same(v.feed.detail, "11:25 · 200ml");
    same(v.diaper.detail, "12:50 · 소변");
    same(v.sleep.title, "잠 · 깬 지"); same(v.sleep.detail, "09:00~13:20");

    c.feed.at = at(6, 10, 40);                     /* 200분 전: 기준 180분을 넘음 */
    care_build_view(&c, now, false, &v);
    same(v.words, "배고파요…"); assert(v.urgent && v.mood == MOOD_HUNGRY && v.feed.urgent && !v.diaper.urgent);

    c.feed.at = at(6, 13, 0); c.diaper.at = at(6, 10, 0);   /* 기저귀 240분 */
    care_build_view(&c, now, false, &v);
    same(v.words, "기저귀 봐 주세요…"); same(v.prefix, "기저귀 간 지"); same(v.label, "마지막 기저귀 10:00"); assert(v.diaper.urgent);

    c.sleep.at = at(6, 12, 40); c.sleep.ended_at = 0;       /* 자는 중이면 급한 것보다 잠 */
    care_build_view(&c, now, false, &v);
    same(v.words, "쿨쿨"); same(v.sleep.title, "잠 · 자는 중"); same(v.sleep.detail, "12:40~"); same(v.prefix, "잠든 지");
    assert(!v.urgent && v.mood == MOOD_SLEEP && v.sleep.ongoing && v.ago.hours == 1 && v.ago.minutes == 20);

    c.feed.at = at(6, 13, 48); c.feed.feeding = true;       /* 먹이는 중 */
    care_build_view(&c, now, false, &v);
    same(v.words, "냠냠"); same(v.feed.title, "수유 · 먹는 중"); same(v.feed.detail, "13:48~ · 200ml"); same(v.label, "먹이기 시작 13:48");

    care_build_view(NULL, now, false, &v);                         /* 아직 못 받음 */
    same(v.feed.detail, "기록 없음"); same(v.label, "수유 기록 없음"); same(v.prefix, ""); same(v.total, ""); assert(!v.ago.has && !v.urgent);

    c = (care_summary_t){ .valid = true, .feed = { .at = at(6, 21, 0), .ml = 200 } };
    care_build_view(&c, at(6, 22, 0), false, &v);                  /* 밤 */
    same(v.words, "쉿, 밤이에요"); assert(v.mood == MOOD_SLEEP);

    /* 방금 저장: 급한 것보다 기쁨 */
    c = (care_summary_t){ .valid = true, .feed = { .at = at(6, 9, 0), .ml = 200 } };
    care_build_view(&c, now, true, &v);
    same(v.words, "고마워요!"); assert(v.mood == MOOD_HAPPY && !v.urgent);

    /* 분유 양: 1스푼 = 40ml. 4스푼 → 160ml, 5 → 200, 6 → 240, 8 → 320 */
    assert(care_scoops_for(160) == 4 && care_scoops_for(200) == 5 && care_scoops_for(240) == 6 && care_scoops_for(40) == 1 && care_scoops_for(320) == 8);
    assert(care_scoops_for(230) == 0 && care_scoops_for(0) == 0 && care_scoops_for(360) == 0);
    assert(care_step_scoop(200, +1) == 240 && care_step_scoop(240, -1) == 200 && care_step_scoop(320, +1) == 320 && care_step_scoop(40, -1) == 40);
    assert(care_step_scoop(230, +1) == 240 && care_step_scoop(230, -1) == 200 && care_step_scoop(5, -1) == 40 && care_step_scoop(500, +1) == 320);
    assert(care_clamp_amount(0) == 5 && care_clamp_amount(900) == 500 && care_clamp_amount(210) == 210);

    /* 저장 뒤 알림 글 */
    care_action_t a = { .kind = ACT_FEED, .ml = 200, .at = now };
    care_describe_action(&a, text, sizeof(text));                      same(text, "수유 200ml");
    a.kind = ACT_FEED_START; care_describe_action(&a, text, sizeof(text)); same(text, "수유 200ml · 먹이기 시작");
    a.kind = ACT_FEED_FINISH; a.started_at = now - 12 * 60; care_describe_action(&a, text, sizeof(text)); same(text, "수유 200ml · 12분");
    a = (care_action_t){ .kind = ACT_DIAPER, .diaper = DIAPER_BOTH }; care_describe_action(&a, text, sizeof(text)); same(text, "기저귀 소변+대변");
    a = (care_action_t){ .kind = ACT_SLEEP_START, .at = at(6, 13, 10) }; care_describe_action(&a, text, sizeof(text)); same(text, "잠 시작 13:10");
    a = (care_action_t){ .kind = ACT_SLEEP_END, .at = now, .started_at = now - 80 * 60 }; care_describe_action(&a, text, sizeof(text)); same(text, "잠 1시간 20분");
    care_duration(2 * 3600, text, sizeof(text)); same(text, "2시간");

    /* 오늘 기록 목록 한 줄 */
    char when[24];
    time_t n7 = at(7, 14, 0);
    care_event_t ev = { .at = at(7, 6, 0), .ml = 200 };
    snprintf(ev.kind, sizeof(ev.kind), "feed");
    care_describe_row(&ev, n7, when, sizeof(when), text, sizeof(text)); same(when, "06:00"); same(text, "수유 200ml");
    ev.at = n7 - 12 * 60; ev.ended_at = n7;
    care_describe_row(&ev, n7, when, sizeof(when), text, sizeof(text)); same(when, "13:48~14:00"); same(text, "수유 200ml · 12분");
    ev.at = n7 - 8 * 60; ev.ended_at = 0; ev.feeding = true;
    care_describe_row(&ev, n7, when, sizeof(when), text, sizeof(text)); same(when, "13:52~"); same(text, "수유 200ml (먹는 중 8분)");
    ev = (care_event_t){ .at = at(6, 20, 0), .ended_at = at(7, 5, 40), .ml = -1 };
    snprintf(ev.kind, sizeof(ev.kind), "sleep");
    care_describe_row(&ev, n7, when, sizeof(when), text, sizeof(text)); same(when, "20:00~05:40"); same(text, "잠 9시간 40분");
    ev = (care_event_t){ .at = at(7, 13, 0), .ml = -1 };
    snprintf(ev.kind, sizeof(ev.kind), "sleep");
    care_describe_row(&ev, n7, when, sizeof(when), text, sizeof(text)); same(when, "13:00~"); same(text, "잠 (자는 중 1시간)");
    ev = (care_event_t){ .at = at(7, 8, 30), .ml = -1, .diaper = DIAPER_BOTH };
    snprintf(ev.kind, sizeof(ev.kind), "diaper");
    care_describe_row(&ev, n7, when, sizeof(when), text, sizeof(text)); same(when, "08:30"); same(text, "기저귀 소변+대변");
    ev = (care_event_t){ .at = at(7, 8, 53), .ml = -1, .has_value = true, .value = 37.1 };
    snprintf(ev.kind, sizeof(ev.kind), "temperature");
    care_describe_row(&ev, n7, when, sizeof(when), text, sizeof(text)); same(when, "08:53"); same(text, "체온 37.1°C");
    ev = (care_event_t){ .at = at(7, 10, 0), .ended_at = at(7, 10, 10), .ml = -1 };
    snprintf(ev.kind, sizeof(ev.kind), "bath"); snprintf(ev.note, sizeof(ev.note), "보습로션");
    care_describe_row(&ev, n7, when, sizeof(when), text, sizeof(text)); same(when, "10:00~10:10"); same(text, "목욕 · 10분 · 보습로션");
    ev = (care_event_t){ .at = at(7, 11, 0), .ended_at = at(7, 11, 40), .ml = -1 };
    snprintf(ev.kind, sizeof(ev.kind), "walk");
    care_describe_row(&ev, n7, when, sizeof(when), text, sizeof(text)); same(text, "산책 · 40분");
    assert(care_is_today(at(7, 0, 5), n7) && !care_is_today(at(6, 23, 55), n7) && !care_is_today(0, n7));

    /* 이유식: 목록 한 줄, 저장 알림, 대시보드 칸, 오늘 합계, 빠른 선택 */
    ev = (care_event_t){ .at = at(7, 11, 25), .ml = -1, .has_value = true, .value = 60 };
    snprintf(ev.kind, sizeof(ev.kind), "solid"); snprintf(ev.note, sizeof(ev.note), "쌀미음");
    care_describe_row(&ev, n7, when, sizeof(when), text, sizeof(text)); same(when, "11:25"); same(text, "이유식 60ml · 쌀미음");
    a = (care_action_t){ .kind = ACT_SOLID, .ml = 40 }; care_describe_action(&a, text, sizeof(text)); same(text, "이유식 40ml");
    care_solid_t solid = { .ml = -1 };
    care_card_t card;
    care_solid_card(&solid, n7, &card); same(card.title, "이유식 · 오늘"); same(card.detail, "기록 없음");
    care_solid_total(&solid, text, sizeof(text)); same(text, "");
    care_event_t old = { .at = at(6, 18, 0), .ml = -1, .has_value = true, .value = 30 };
    snprintf(old.kind, sizeof(old.kind), "solid");
    care_solid_add(&solid, &old, n7);                       /* 어제 저녁 것만 있을 때 */
    care_solid_card(&solid, n7, &card); same(card.detail, "어제 18:00 · 30ml"); assert(solid.count == 0);
    care_solid_add(&solid, &ev, n7);
    care_event_t feed = { .at = at(7, 13, 0), .ml = 200 };
    snprintf(feed.kind, sizeof(feed.kind), "feed");
    care_solid_add(&solid, &feed, n7);                      /* 수유는 세지 않는다 */
    care_solid_add(&solid, &old, n7);                       /* 앞선 기록이 뒤에 와도 마지막은 그대로 */
    care_solid_card(&solid, n7, &card); same(card.detail, "60ml · 마지막 11:25"); assert(solid.count == 1 && solid.total == 60);
    care_solid_total(&solid, text, sizeof(text)); same(text, "이유식 1회 · 60ml");
    int quick[CARE_SOLID_AMOUNTS];
    care_solid_amounts(0, quick); assert(quick[0] == 10 && quick[4] == 50);
    care_solid_amounts(30, quick); assert(quick[0] == 10 && quick[2] == 30 && quick[4] == 50);
    care_solid_amounts(100, quick); assert(quick[0] == 60 && quick[2] == 100 && quick[4] == 150);
    care_solid_amounts(400, quick); assert(quick[4] == 250);
    assert(care_clamp_solid(0) == 5 && care_clamp_solid(505) == 500 && care_clamp_solid(35) == 35);

    /* 이유식 식단표: 12/21~1/19 서른 날만, 새 재료 조각만 fresh */
    care_menu_t menu;
    struct tm md = { .tm_year = 126, .tm_mon = 11, .tm_mday = 20, .tm_hour = 12, .tm_isdst = -1 };
    assert(!care_solid_menu(mktime(&md), &menu) && menu.count == 0);          /* 시작 전날 */
    md.tm_mday = 21; md.tm_hour = 0;
    assert(care_solid_menu(mktime(&md), &menu) && menu.count == 1 && menu.part[0].fresh);
    same(menu.part[0].text, "쌀죽");
    md.tm_mday = 25; md.tm_hour = 23;
    assert(care_solid_menu(mktime(&md), &menu) && menu.count == 2);
    same(menu.part[0].text, "쌀죽 + 소고기, "); assert(!menu.part[0].fresh);
    same(menu.part[1].text, "애호박"); assert(menu.part[1].fresh);
    md.tm_mday = 31;
    assert(care_solid_menu(mktime(&md), &menu) && menu.count == 2); same(menu.part[1].text, "감자");
    md = (struct tm){ .tm_year = 127, .tm_mon = 0, .tm_mday = 1, .tm_hour = 9, .tm_isdst = -1 };
    assert(care_solid_menu(mktime(&md), &menu) && menu.count == 1); same(menu.part[0].text, "쌀죽 + 오트밀 + 소고기, 청경채, 브로콜리, 감자");
    assert(menu.hour == 0);                                                    /* 한 끼인 날 */
    md.tm_mday = 3;                                                            /* 두 끼: 13시 전에는 11시 메뉴 */
    assert(care_solid_menu(mktime(&md), &menu) && menu.count == 3 && menu.hour == 11);
    same(menu.part[1].text, "단호박"); same(menu.part[2].text, ", 브로콜리"); assert(!menu.part[0].fresh && menu.part[1].fresh);
    md.tm_hour = 12; assert(care_solid_menu(mktime(&md), &menu) && menu.hour == 11);
    md.tm_hour = 13;
    assert(care_solid_menu(mktime(&md), &menu) && menu.count == 1 && menu.hour == 15); same(menu.part[0].text, "애호박죽");
    md.tm_mday = 6;
    assert(care_solid_menu(mktime(&md), &menu) && menu.hour == 15); same(menu.part[0].text, "애호박죽 + 소고기, 단호박");
    md.tm_mday = 19;                                                           /* 마지막 날 */
    assert(care_solid_menu(mktime(&md), &menu) && menu.hour == 15); same(menu.part[0].text, "애호박죽 + 소고기, 사과");
    md.tm_hour = 9;
    assert(care_solid_menu(mktime(&md), &menu) && menu.count == 1); same(menu.part[0].text, "애호박죽 + 오트밀 + 땅콩버터 + 소고기, 양배추, 브로콜리, 달고기");
    md.tm_mday = 20;
    assert(!care_solid_menu(mktime(&md), &menu));                             /* 끝난 다음 날 */
    md = (struct tm){ .tm_year = 127, .tm_mon = 11, .tm_mday = 25, .tm_hour = 9, .tm_isdst = -1 };
    assert(!care_solid_menu(mktime(&md), &menu));                             /* 이듬해 같은 날 */

    printf("care_text: 모두 통과\n");
    return 0;
}
