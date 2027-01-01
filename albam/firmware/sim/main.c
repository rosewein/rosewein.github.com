/* PC 미리 보기: 보드 없이 화면(ui.c)을 그려 그림 파일로 남긴다. 쓰는 법은 sim/build.sh.
 * 통신(net·care·ota)은 가짜 값으로 바꿔 끼운다. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "lvgl.h"
#include "care.h"
#include "net.h"
#include "ota.h"
#include "ui.h"
#include "update.h"

#define W 1280
#define H 720

static uint32_t s_ms;

/* 날짜에 따라 달라지는 화면(이유식 메뉴)을 보려고 지금 시각을 민다. ui.c·care_text.c 의 time() 도 이것을 부른다 */
static time_t s_time_shift;
time_t time(time_t *out)
{
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    time_t now = ts.tv_sec + s_time_shift;
    if (out) {
        *out = now;
    }
    return now;
}
static uint8_t s_pixels[W * H * 4];

/* ---- 가짜 통신 ---- */
static net_status_t s_net = { NET_CONNECTED, "우리집 5G", "192.168.1.40" };
static care_state_t s_care = CARE_OK;
static care_summary_t s_summary;
static uint32_t s_generation = 1;
static int s_ota = -1;

void net_get_status(net_status_t *out) { *out = s_net; }
void net_connect(const char *ssid, const char *password) { (void)ssid; (void)password; }
void net_scan_start(void) {}
int net_scan_results(net_ap_t *out, int max)
{
    static const net_ap_t APS[] = { { "우리집 5G", -40, false }, { "우리집 2.4G", -48, false }, { "KT_GiGA_2F", -70, false }, { "Cafe Free", -80, true } };
    (void)max;
    memcpy(out, APS, sizeof(APS));
    return 4;
}
bool net_time_synced(void) { return true; }
const char *ota_code(void) { return "123456"; }
int ota_progress(void) { return s_ota; }
care_state_t care_state(void) { return s_care; }
const char *care_email(void) { return s_care == CARE_OK || s_care == CARE_OFFLINE ? "family@example.com" : ""; }
bool care_copy_summary(care_summary_t *out, uint32_t *seen)
{
    if (*seen == s_generation) {
        return false;
    }
    *out = s_summary;
    *seen = s_generation;
    return true;
}
void care_login(const char *email, const char *password) { (void)email; (void)password; }
void care_logout(void) { s_care = CARE_NEED_LOGIN; }
/* 가짜 기록: 다음에 물으면 저장됨(s_confirm_next 면 한 번은 "비슷한 기록이 있어요") */
static care_action_result_t s_action;
static bool s_confirm_next;
void care_do(const care_action_t *action)
{
    s_action = (care_action_result_t){ .status = ACTION_SAVED, .action = *action };
    if (!action->id[0]) {
        snprintf(s_action.action.id, sizeof(s_action.action.id), "11111111-2222-4333-8444-555555555555");
    }
    if (s_confirm_next && !action->force) {
        s_confirm_next = false;
        s_action.status = ACTION_CONFIRM;
        s_action.existing = (care_action_t){ .kind = ACT_DIAPER, .diaper = DIAPER_PEE, .at = action->at - 4 * 60 };
    }
}
void care_action_result(care_action_result_t *out) { *out = s_action; }
void care_want_timeline(bool want) { (void)want; }
static bool s_solid_on;
static care_solid_t s_solid = { .ml = -1 };
bool care_solid_shown(void) { return s_solid_on; }
void care_solid_show(bool show) { s_solid_on = show; }
void care_copy_solid(care_solid_t *out) { *out = s_solid; }
static care_event_t s_events[40];
static int s_event_count;
static uint32_t s_events_generation = 1;
int care_copy_timeline(care_event_t *out, int max, uint32_t *seen)
{
    if (*seen == s_events_generation) {
        return -1;
    }
    *seen = s_events_generation;
    (void)max;
    memcpy(out, s_events, sizeof(s_events[0]) * s_event_count);
    return s_event_count;
}
void care_diag(care_diag_t *out)
{
    *out = (care_diag_t){ .ok = 512, .fails = 3, .seconds_since_ok = 4, .seconds_since_error = 1260 };
    snprintf(out->last_error, sizeof(out->last_error), "connect: ESP_ERR_HTTP_CONNECT (errno 113)");
}
void update_check_now(void) {}
void update_status(char *out, size_t len) { snprintf(out, len, "최신 판이에요"); }
bool update_dev_get(void) { return true; }
void update_dev_set(bool dev) { (void)dev; }
int ui_brightness_get(bool night) { return night ? 20 : 70; }
void ui_brightness_set(bool night, int percent, bool save) { (void)night; (void)percent; (void)save; }
void ui_brightness_refresh(void) {}
void ui_brightness_wake(void) {}
void board_rotate_counts(uint32_t *started, uint32_t *finished) { *started = *finished = 0; }
void board_i2c_counts(uint32_t *errors, uint32_t *resets) { *errors = *resets = 0; }
void ui_sound(ui_sound_t sound) { (void)sound; }
int ui_volume_get(void) { return 50; }
void ui_volume_set(int percent, bool save) { (void)percent; (void)save; }

/* ---- 그리기 ---- */
static uint32_t tick_now(void) { return s_ms; }

static void flush(lv_display_t *display, const lv_area_t *area, uint8_t *pixels)
{
    (void)area; (void)pixels;
    lv_display_flush_ready(display);
}

static void run(int ms)
{
    for (int i = 0; i < ms; i += 10) {
        s_ms += 10;
        lv_timer_handler();
    }
}

static void save(const char *name)
{
    char path[256];
    snprintf(path, sizeof(path), "%s.ppm", name);
    FILE *f = fopen(path, "wb");
    fprintf(f, "P6 %d %d 255\n", W, H);
    for (int i = 0; i < W * H; i++) {
        fputc(s_pixels[i * 4 + 2], f);
        fputc(s_pixels[i * 4 + 1], f);
        fputc(s_pixels[i * 4 + 0], f);
    }
    fclose(f);
    printf("%s\n", path);
}

static void *read_file(const char *path, size_t *size)
{
    FILE *f = fopen(path, "rb");
    if (!f) {
        fprintf(stderr, "%s 를 못 읽음\n", path);
        exit(1);
    }
    fseek(f, 0, SEEK_END);
    *size = ftell(f);
    rewind(f);
    void *data = malloc(*size);
    if (fread(data, 1, *size, f) != *size) {
        exit(1);
    }
    fclose(f);
    return data;
}

static const lv_font_t *font(const void *data, size_t size, int px, const lv_font_t *symbols)
{
    lv_font_t *f = lv_tiny_ttf_create_data_ex(data, size, px, LV_FONT_KERNING_NONE, 96);
    f->fallback = symbols;
    return f;
}

static time_t at(int day, int hour, int minute)
{
    struct tm t = { .tm_year = 126, .tm_mon = 10, .tm_mday = day, .tm_hour = hour, .tm_min = minute, .tm_isdst = -1 };
    return mktime(&t);
}

/* 누를 곳을 좌표로 정해 버튼을 눌러 본다 */
static lv_point_t s_touch;
static bool s_pressed;
static void read_touch(lv_indev_t *indev, lv_indev_data_t *data)
{
    (void)indev;
    data->point = s_touch;
    data->state = s_pressed ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
}
static void tap(int x, int y)
{
    s_touch = (lv_point_t){ x, y };
    s_pressed = true;
    run(100);
    s_pressed = false;
    run(300);
}

int main(int argc, char **argv)
{
    const char *assets = argc > 1 ? argv[1] : "main/assets";
    const char *out = argc > 2 ? argv[2] : ".";
    char path[256], name[256];
    setenv("TZ", "KST-9", 1);
    tzset();

    lv_init();
    lv_tick_set_cb(tick_now);
    lv_display_t *display = lv_display_create(W, H);
    lv_display_set_buffers(display, s_pixels, NULL, sizeof(s_pixels), LV_DISPLAY_RENDER_MODE_DIRECT);
    lv_display_set_flush_cb(display, flush);
    lv_indev_t *touch = lv_indev_create();
    lv_indev_set_type(touch, LV_INDEV_TYPE_POINTER);
    lv_indev_set_read_cb(touch, read_touch);

    size_t regular_size, semibold_size;
    snprintf(path, sizeof(path), "%s/pretendard-regular.ttf", assets);
    void *regular = read_file(path, &regular_size);
    snprintf(path, sizeof(path), "%s/pretendard-semibold.ttf", assets);
    void *semibold = read_file(path, &semibold_size);
    const ui_fonts_t fonts = {
        .huge = font(semibold, semibold_size, 150, &lv_font_montserrat_48),
        .big = font(semibold, semibold_size, 80, &lv_font_montserrat_48),
        .mid = font(semibold, semibold_size, 60, &lv_font_montserrat_48),
        .title = font(semibold, semibold_size, 44, &lv_font_montserrat_28),
        .text = font(regular, regular_size, 34, &lv_font_montserrat_28),
        .small = font(regular, regular_size, 28, &lv_font_montserrat_28),
    };

    /* 지금 시각을 고정하려고 요약의 시각을 실제 지금에 맞춰 뒤로 민다 */
    time_t now = time(NULL);
    struct tm t;
    localtime_r(&now, &t);
#define AGO(minutes) (now - (minutes) * 60)

    /* 1. 평온: 수유 2시간 35분 전 */
    s_summary = (care_summary_t){ .valid = true, .feed = { .at = AGO(155), .ml = 200 }, .diaper = { .at = AGO(70), .type = DIAPER_PEE },
                                  .poo = { .at = AGO(290) }, .sleep = { .at = AGO(300), .ended_at = AGO(40) }, .today = { 3, 570 },
                                  .age = { true, 142, 4, 20, true, 3, 28 } };
    ui_build(&fonts, "0.3.0+1a2b3c4");
    run(1200);
    snprintf(name, sizeof(name), "%s/1-calm", out); save(name);

    /* 2. 급함: 가장 긴 글(기저귀 12시간 35분, 소변 뒤 어제 대변) */
    s_summary.feed.at = AGO(100);
    s_summary.diaper.at = AGO(755);
    s_summary.poo.at = AGO(1500);
    s_summary.sleep = (typeof(s_summary.sleep)){ .at = AGO(700), .ended_at = AGO(659) };
    s_generation++;
    run(1200);
    snprintf(name, sizeof(name), "%s/2-urgent-longest", out); save(name);

    /* 2b. 이유식 메뉴가 뜨는 날(식단표 12/21~1/19): 같은 화면을 날짜만 밀어 본다. 가장 긴 메뉴는 1/12·1/19 */
    static const struct { int year, mon, mday; const char *name; } DAYS[] = {
        { 126, 11, 25, "25-menu-1225" }, { 127, 0, 3, "26-menu-0103-new" }, { 127, 0, 12, "27-menu-0112-longest" }, { 127, 0, 19, "28-menu-0119-widest-words" }, { 127, 0, 20, "29-menu-after" },
    };
    for (int i = 0; i < 5; i++) {
        if (i == 3) {
            s_summary.sleep.ended_at += 620 * 60;      /* 방금 깼다: 가장 넓은 문구("기저귀 봐 주세요…")가 뜬다 */
        }
        struct tm day = t;
        day.tm_year = DAYS[i].year; day.tm_mon = DAYS[i].mon; day.tm_mday = DAYS[i].mday; day.tm_isdst = -1;
        time_t shift = mktime(&day) - now;
        time_t by = shift - s_time_shift;
        s_time_shift = shift;
        s_summary.feed.at += by; s_summary.diaper.at += by; s_summary.poo.at += by;
        s_summary.sleep.at += by; s_summary.sleep.ended_at += by;
        s_generation++;
        run(1200);
        snprintf(name, sizeof(name), "%s/%s", out, DAYS[i].name); save(name);
    }
    s_summary.feed.at -= s_time_shift; s_summary.diaper.at -= s_time_shift; s_summary.poo.at -= s_time_shift;
    s_summary.sleep.at -= s_time_shift; s_summary.sleep.ended_at -= s_time_shift;
    s_time_shift = 0;

    /* 3. 자는 중 + 연결 안 됨 */
    s_summary.diaper.at = AGO(20); s_summary.diaper.type = DIAPER_BOTH;
    s_summary.sleep = (typeof(s_summary.sleep)){ .at = AGO(80) };
    s_generation++;
    s_care = CARE_OFFLINE;
    run(1200);
    snprintf(name, sizeof(name), "%s/3-sleeping-offline", out); save(name);

    /* 4. 먹이는 중(방금), 무선 업데이트 받는 중 */
    s_care = CARE_OK;
    s_summary.sleep.ended_at = AGO(30);
    s_summary.feed = (typeof(s_summary.feed)){ .at = AGO(0), .ml = 230, .feeding = true };
    s_generation++;
    s_ota = 42;
    run(1200);
    snprintf(name, sizeof(name), "%s/4-feeding-ota", out); save(name);
    s_ota = -1;

    /* 5. 아직 요약을 못 받음 */
    s_summary = (care_summary_t){ 0 };
    s_generation++;
    s_care = CARE_STARTING;
    run(1200);
    snprintf(name, sizeof(name), "%s/5-empty", out); save(name);

    /* 기록하기: 수유 창 → +40 → 지금 저장 → "저장됨 [취소]" */
    s_care = CARE_OK;
    s_summary = (care_summary_t){ .valid = true, .feed = { .at = AGO(155), .ml = 200 }, .diaper = { .at = AGO(70), .type = DIAPER_PEE },
                                  .sleep = { .at = AGO(300), .ended_at = AGO(40) }, .today = { 3, 570 },
                                  .age = { true, 142, 4, 20, true, 3, 28 }, .amount_count = 3, .amounts = { 200, 240, 280 } };
    snprintf(s_summary.sleep.id, sizeof(s_summary.sleep.id), "sleep-id");
    s_generation++;
    run(1200);
    tap(200, 560);                 /* 수유 칸 */
    tap(916, 358);                 /* +40(1스푼) */
    snprintf(name, sizeof(name), "%s/9-feed-sheet", out); save(name);
    tap(1000, 566);                /* 지금 저장 */
    run(600);
    snprintf(name, sizeof(name), "%s/10-saved-undo", out); save(name);
    run(7000);                     /* 취소 버튼이 사라질 때까지 */

    /* 기저귀 창 → 소변 → 비슷한 기록 확인 */
    tap(640, 560);
    snprintf(name, sizeof(name), "%s/11-diaper-sheet", out); save(name);
    s_confirm_next = true;
    tap(330, 320);                 /* 소변 */
    run(600);
    snprintf(name, sizeof(name), "%s/12-confirm", out); save(name);
    tap(260, 490);                 /* 안 넣기 */
    run(3500);

    /* 자는 중이면 잠 칸이 [깼어요] */
    s_summary.sleep.ended_at = 0;
    s_summary.sleep.at = AGO(80);
    s_generation++;
    run(1200);
    tap(1050, 560);
    run(600);
    snprintf(name, sizeof(name), "%s/13-woke", out); save(name);
    run(7000);

    /* 오늘 기록: [오늘 기록]을 눌러 연다 */
    {
        static const struct { const char *kind; int at, end, ml; care_diaper_t diaper; double value; const char *note; } ROWS[] = {
            { "feed", 14 * 60, 0, 200 }, { "sleep", 13 * 60 + 50, 12 * 60, -1 }, { "diaper", 11 * 60 + 30, 0, -1, DIAPER_BOTH },
            { "feed", 10 * 60, 0, 230 }, { "temperature", 9 * 60, 0, -1, 0, 36.9 }, { "bath", 8 * 60, 7 * 60 + 48, -1, 0, 0, "보습로션" },
            { "diaper", 7 * 60, 0, -1, DIAPER_PEE }, { "feed", 6 * 60, 0, 200 }, { "sleep", 5 * 60, 4 * 60 + 10, -1 },
            { "diaper", 3 * 60, 0, -1, DIAPER_POO }, { "feed", 155, 0, 200 }, { "diaper", 70, 0, -1, DIAPER_PEE }, { "sleep", 80, 0, -1 },
        };
        for (size_t i = 0; i < sizeof(ROWS) / sizeof(ROWS[0]); i++) {
            care_event_t *e = &s_events[s_event_count++];
            *e = (care_event_t){ .at = AGO(ROWS[i].at), .ended_at = ROWS[i].end ? AGO(ROWS[i].end) : 0, .ml = ROWS[i].ml,
                                 .diaper = ROWS[i].diaper, .has_value = ROWS[i].value != 0, .value = ROWS[i].value };
            snprintf(e->kind, sizeof(e->kind), "%s", ROWS[i].kind);
            snprintf(e->id, sizeof(e->id), "id-%d", (int)i);
            snprintf(e->note, sizeof(e->note), "%s", ROWS[i].note ? ROWS[i].note : "");
        }
    }
    tap(590, 48);
    run(1500);
    snprintf(name, sizeof(name), "%s/15-day", out); save(name);
    /* 줄을 눌러 고치기: 수유(맨 아래에서 세 번째 줄), 그리고 잠(끝이 있는 줄) */
    tap(600, 524);
    tap(1000, 416);                /* +10분 은 미래라 안 움직임, 대신 양 +10 */
    snprintf(name, sizeof(name), "%s/16-edit-feed", out); save(name);
    tap(500, 600);                 /* 지우기 한 번: "한 번 더 누르면 지워요" */
    snprintf(name, sizeof(name), "%s/17-edit-delete-armed", out); save(name);
    tap(130, 600);                 /* 닫기 */
    tap(600, 382);                 /* 잠 50분 줄 */
    snprintf(name, sizeof(name), "%s/18-edit-sleep", out); save(name);
    tap(130, 600);
    tap(1150, 48);                 /* 대시보드로 */
    run(1500);

    /* 새 펌웨어 받는 중: 까만 화면에 막대만 */
    s_ota = 42;
    run(1200);
    snprintf(name, sizeof(name), "%s/14-updating", out); save(name);
    s_ota = -1;
    run(1200);

    /* 이유식 칸: 설정에서 켜면 아래 줄이 넷. 가장 긴 글로 좁은 칸을 확인한다 */
    s_care = CARE_OK;
    tap(1200, 48);
    tap(1135, 49);                 /* 이유식 칸 켜기 */
    tap(1150, 658);                /* 닫기 */
    s_summary.feed.at = AGO(100);
    s_summary.diaper.at = AGO(755);
    s_summary.poo.at = AGO(1500);
    s_summary.sleep = (typeof(s_summary.sleep)){ .at = AGO(700), .ended_at = AGO(659) };
    s_generation++;
    run(1200);
    snprintf(name, sizeof(name), "%s/19-solid-empty", out); save(name);
    s_solid = (care_solid_t){ .at = AGO(95), .ml = 60, .count = 2, .total = 100 };
    s_summary.sleep = (typeof(s_summary.sleep)){ .at = AGO(80) };
    s_summary.feed = (typeof(s_summary.feed)){ .at = AGO(12), .ml = 230, .feeding = true };
    s_generation++;
    run(1200);
    snprintf(name, sizeof(name), "%s/20-solid-cards", out); save(name);
    tap(1100, 560);                /* 이유식 칸 */
    tap(836, 358);                 /* +5 */
    snprintf(name, sizeof(name), "%s/21-solid-sheet", out); save(name);
    tap(1000, 566);                /* 지금 저장 */
    run(600);
    snprintf(name, sizeof(name), "%s/22-solid-saved", out); save(name);
    run(7000);
    {
        care_event_t *e = &s_events[s_event_count++];
        *e = (care_event_t){ .at = AGO(30), .ml = -1, .has_value = true, .value = 60 };
        snprintf(e->kind, sizeof(e->kind), "solid");
        snprintf(e->id, sizeof(e->id), "id-solid");
        snprintf(e->note, sizeof(e->note), "쌀미음");
        s_events_generation++;
    }
    tap(590, 48);
    run(1500);
    snprintf(name, sizeof(name), "%s/23-solid-day", out); save(name);
    tap(600, 660);                 /* 맨 아래 줄(이유식) */
    tap(1000, 416);                /* 양 +10 */
    snprintf(name, sizeof(name), "%s/24-solid-edit", out); save(name);
    tap(130, 600);
    tap(1150, 48);
    run(1500);

    /* 6. 설정 */
    s_care = CARE_OK;
    tap(1200, 48);
    run(1200);
    snprintf(name, sizeof(name), "%s/6-settings", out); save(name);

    /* 7. 와이파이 고르기 */
    tap(180, 640);
    run(1200);
    tap(200, 60);
    snprintf(name, sizeof(name), "%s/7-wifi", out); save(name);

    int presses, px, py;
    ui_touch_diag(&presses, &px, &py);
    printf("터치 %d번, 마지막 (%d, %d)\n", presses, px, py);

    /* 8. 로그인(로그인이 필요하면 대시보드 대신 뜬다) */
    tap(1170, 290);
    s_care = CARE_NEED_LOGIN;
    run(2200);
    snprintf(name, sizeof(name), "%s/8-login", out); save(name);
    return 0;
}
