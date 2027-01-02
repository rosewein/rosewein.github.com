#pragma once
/* 요약(care_summary)을 대시보드에 보일 글로 바꾼다. 웹앱의 src/time.js, src/ui/status.js 와 같은 규칙이다.
 * 화면·통신과 상관없는 순수 계산이라 PC 에서 시험한다(test/test_care_text.c). */
#include <stdbool.h>
#include <stdint.h>
#include <time.h>

#define CARE_MAX_GAPS 400
#define CARE_MAX_AMOUNTS 6
#define CARE_ID_LEN 40           /* 기록 id(uuid 글) */

typedef enum { DIAPER_NONE, DIAPER_PEE, DIAPER_POO, DIAPER_BOTH } care_diaper_t;

/* care_summary() 에서 대시보드가 읽는 부분. 시각은 유닉스 초, 없으면 0 */
typedef struct {
    bool valid;                                  /* 한 번이라도 받았는가 */
    struct { time_t at, ended_at; int ml; bool feeding; char id[CARE_ID_LEN]; } feed;   /* ml: 없으면 -1 */
    struct { time_t at; care_diaper_t type; } diaper;
    struct { time_t at; } poo;                   /* 대변·둘 다 중 가장 최근 */
    struct { time_t at, ended_at; char id[CARE_ID_LEN]; } sleep;   /* at 만 있으면 자는 중 */
    struct { int count, ml; } today;
    int amount_count;                            /* 수유량 빠른 선택(ml, 작은 것부터) */
    int amounts[CARE_MAX_AMOUNTS];
    struct { bool has; int day, months, days; bool corrected; int c_months, c_days; } age;
    int gap_count;                               /* 최근 14일 수유 간격 */
    struct { uint8_t hour; uint16_t minutes; } gaps[CARE_MAX_GAPS];
    struct { int n; double p25; } old_gap;       /* feed_gaps 가 없는 서버용 */
} care_summary_t;

typedef enum { MOOD_NORMAL, MOOD_HUNGRY, MOOD_SLEEP, MOOD_HAPPY } care_mood_t;   /* sprites.c 의 줄 순서 */
typedef enum { FOCUS_FEED, FOCUS_DIAPER, FOCUS_SLEEP } care_focus_t;

/* 지난 시간. has 가 아니면 "—", 둘 다 0 이면 "방금" */
typedef struct { bool has; int hours, minutes; } care_ago_t;

typedef struct {
    char title[32];      /* "수유", "잠 · 깬 지" */
    care_ago_t ago;
    bool ongoing;        /* 먹는 중·자는 중: "12분째" */
    char detail[64];     /* "11:25 · 200ml" */
    bool urgent;
} care_card_t;

/* 대시보드 한 장에 보일 글 전부 */
typedef struct {
    char clock[8];       /* "13:05" */
    char today[48];      /* "2026년 11월 7일 토요일" */
    char age[96];        /* "D+142 · 4개월 20일 · 교정 3개월 28일" */
    char total[48];      /* "오늘 3회 · 570ml" */
    care_mood_t mood;
    bool urgent;
    char words[40];      /* 말풍선 문구 */
    char prefix[32];     /* "먹은 지" */
    care_ago_t ago;
    char label[64];      /* "마지막 수유 11:25" */
    care_card_t feed, diaper, sleep;
    bool feeding, sleeping;   /* 먹이는 중, 자는 중: 칸을 누르면 [다 먹음], [깼어요] */
} care_view_t;

/* happy: 방금 저장했다(3초 동안 "고마워요!") */
void care_build_view(const care_summary_t *summary, time_t now, bool happy, care_view_t *view);

/* ---- 기록하기 ---- */

typedef enum {
    ACT_NONE,
    ACT_FEED,          /* 수유(지금 저장) */
    ACT_FEED_START,    /* 먹이기 시작 */
    ACT_FEED_FINISH,   /* 다 먹음: 먹이는 중인 수유에 끝을 넣는다 */
    ACT_DIAPER,
    ACT_SLEEP_START,   /* 잠들었어요 */
    ACT_SLEEP_END,     /* 깼어요: 자는 중인 잠에 끝을 넣는다 */
    ACT_UNDO,          /* 방금 한 것 되돌리기(undo_of 에 무엇을) */
    ACT_EDIT,          /* 있는 기록 고치기: 시각(at), 끝(ended_at), 수유량(ml), 기저귀 종류(diaper). of 에 무슨 기록인지 */
    ACT_DELETE,        /* 있는 기록 지우기 */
    ACT_SOLID,         /* 이유식(지금 저장). 양은 ml 에 */
} care_action_kind_t;

typedef struct {
    care_action_kind_t kind, undo_of;
    care_action_kind_t of;  /* ACT_EDIT: ACT_FEED·ACT_DIAPER·ACT_SLEEP_START·ACT_SOLID 중 하나, 그 밖의 종류면 ACT_NONE */
    time_t ended_at;        /* ACT_EDIT: 끝 시각(끝이 없는 기록이면 0) */
    char id[CARE_ID_LEN];   /* 새 기록이면 비워 두면 만들어 준다 */
    time_t at;              /* 일어난 시각 */
    time_t started_at;      /* 다 먹음·깼어요: 시작한 시각(걸린 시간을 보여 주려고) */
    int ml;
    care_diaper_t diaper;
    bool force;             /* 비슷한 기록이 있어도 저장 */
} care_action_t;

/* 저장 뒤 알림 글: "수유 200ml", "기저귀 소변", "잠 시작 13:10", "수유 200ml · 12분", "잠 1시간 20분" */
void care_describe_action(const care_action_t *action, char *out, size_t len);
/* "1시간 30분", "15분", "2시간" */
void care_duration(long seconds, char *out, size_t len);

/* ---- 오늘 기록 목록 ---- */

#define CARE_MAX_EVENTS 96

/* care_timeline() 의 기록 하나 */
typedef struct {
    char id[CARE_ID_LEN];
    time_t at, ended_at;
    char kind[20];          /* feed, diaper, sleep, bath, temperature … */
    int ml;                 /* 없으면 -1 */
    bool has_value;
    double value;           /* 체온·체중·키 */
    care_diaper_t diaper;
    bool feeding;           /* 먹이는 중 */
    char note[72];          /* 약 이름·메모 등 */
} care_event_t;

/* 목록 한 줄(웹앱 src/ui/day-list.js 의 describeRow): "06:03" + "수유 200ml", "20:00~05:40" + "잠 9시간 40분" */
void care_describe_row(const care_event_t *event, time_t now, char *when, size_t when_len, char *what, size_t what_len);
/* 오늘(자정부터) 일어난 일인가. 자정을 넘겨 이어진 잠은 시작한 날에 둔다 */
bool care_is_today(time_t at, time_t now);

/* ---- 이유식 ----
 * 수유와 따로 센다(수유량 합계·"배고파요" 간격에 섞지 않는다). 요약(care_summary)에는 없어서
 * care_timeline 의 기록에서 마지막 이유식과 오늘 합계를 뽑는다 */
#define CARE_SOLID_AMOUNTS 5
typedef struct {
    time_t at;           /* 마지막 이유식(어제 것일 수도 있다). 없으면 0 */
    int ml;              /* 그때 양. 없으면 -1 */
    int count, total;    /* 오늘 몇 번, 모두 몇 ml */
} care_solid_t;

/* 기록 하나를 본다. 이유식이면 out 에 더한다(시각 순서와 상관없이 가장 늦은 것이 마지막) */
void care_solid_add(care_solid_t *out, const care_event_t *event, time_t now);
/* 대시보드의 이유식 칸: "이유식 · 오늘" / (화면이 "2회"를 크게) / "100ml · 마지막 11:25". 오늘 없으면 "어제 18:00 · 30ml" */
void care_solid_card(const care_solid_t *solid, time_t now, care_card_t *card);
/* "이유식 2회 · 120ml". 오늘 없으면 빈 글 */
void care_solid_total(const care_solid_t *solid, char *out, size_t len);
/* 빠른 선택 다섯 개: 지난번 양(last, 없으면 0 이하) 둘레의 양들. 작은 것부터 */
void care_solid_amounts(int last, int out[CARE_SOLID_AMOUNTS]);
int care_clamp_solid(int ml);                  /* 5~500 */

/* 이유식 식단표(웹앱 src/solid-plan.js 의 PLAN 과 같다: 2026-12-21 부터 30일). 식단이 바뀌면 두 곳을 같이 고친다.
 * 그날 메뉴를 조각으로 나눠 준다. 새 재료가 든 조각은 fresh(화면이 주황으로).
 *   12/25 → "쌀죽 + 소고기, " / "애호박"(fresh) */
#define CARE_MENU_PARTS 8
typedef struct {
    int count;
    int hour;       /* 두 끼인 날은 11 또는 15(13시부터), 한 끼인 날은 0 */
    struct { char text[128]; bool fresh; } part[CARE_MENU_PARTS];
} care_menu_t;
/* 식단표 밖의 날이면 false(count 0) */
bool care_solid_menu(time_t now, care_menu_t *out);

/* 분유 양(웹앱 src/formula.js). 앱솔루트를 스푼으로 탄다: 통에 적힌 기준이 [1스푼 + 물 = 40ml](완성량).
 * 그래서 4스푼 → 160ml, 5스푼 → 200ml, 6스푼 → 240ml. 1~8스푼(40~320ml)
 * 2026-12 까지는 압타밀 + 브레짜(물 30ml 한 칸 = 완성량 33.3ml)였다 */
#define CARE_SCOOP_ML 40
#define CARE_SCOOP_MAX 8
int care_scoops_for(int ml);                   /* 완성량이 스푼 수와 딱 맞으면 그 스푼 수, 아니면 0 */
int care_step_scoop(int ml, int direction);    /* 한 스푼 위/아래 양 */
int care_clamp_amount(int ml);                 /* 5~500 */

/* 아래는 시험하려고 내놓은 조각들 */
void care_clock(time_t at, char *out, size_t len);                               /* "13:05" */
void care_clock_on(time_t at, time_t now, bool day_only, char *out, size_t len); /* "어제 09:00", "11/8 09:00" */
care_ago_t care_ago(time_t from, time_t now);
int care_hungry_minutes(const care_summary_t *summary);                          /* "배고파요…" 기준(분) */
void care_diaper_detail(const care_summary_t *summary, time_t now, char *out, size_t len);
/* "2시간 35분", "방금", "—". ongoing 이면 "12분째" */
void care_ago_text(care_ago_t ago, bool ongoing, char *out, size_t len);
/* 서버가 주는 시각 글("2026-11-14T05:39:41.123+00:00")을 유닉스 초로. 못 읽으면 0 */
time_t care_parse_time(const char *text);
