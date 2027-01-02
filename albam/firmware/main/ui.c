/* 화면 네 개: 대시보드(첫 화면), 설정, 와이파이 고르기, 로그인.
 * 대시보드의 수유·기저귀·잠 칸을 누르면 기록한다(웹앱 src/ui/quick-record.js, recorder.js 와 같은 흐름).
 * LVGL 과 우리 모듈(net·care·ota)만 쓴다. 보드 쪽 일(화면 켜기·글꼴 읽기)은 board.c 가 맡는다.
 * 그래서 PC 미리 보기(sim/)에서도 같은 코드를 그려 볼 수 있다.
 * 여기 함수는 모두 LVGL 작업 안(타이머·터치)에서 돈다. 다른 작업의 상태는 1초마다 읽어 온다. */
#include "ui.h"
#include "care.h"
#include "care_text.h"
#include "net.h"
#include "ota.h"
#include "update.h"

#include <stdio.h>
#include <string.h>
#include <time.h>
#include "lvgl.h"

#define W 1280
#define H 720
#define MAX_APS 20
#define FRAME_MS 600          /* 알밤 두 칸 애니메이션(sprites.json frame_ms) */
#define SPRITE_SCALE 7        /* 32px 그림을 7배로 */

/* 웹앱의 어두운 화면 색(styles/app.css) */
#define C_BG 0x0b0908
#define C_PANEL 0x15100d
#define C_LINE 0x3b2c21
#define C_TEXT 0xe6d8c0
#define C_STRONG 0xf6ead3     /* 수치(값)는 가장 밝게 */
#define C_DIM 0x94866f        /* 이름표는 흐리게 */
#define C_ACCENT 0xe9a253
#define C_WARN 0xff8a65       /* 급한 항목 */
#define C_BTN 0x2a1f17

extern const lv_image_dsc_t *const albam_sprites[4][2];   /* assets/sprites.c: [표정][칸] */

static ui_fonts_t F;
static const char *s_version = "";

/* 지난 시간 한 줄: 앞말(작게) + 숫자(크게) + 단위(작게). 조각 다섯 개를 만들어 두고 글만 바꾼다 */
typedef struct {
    lv_obj_t *group;
    lv_span_t *prefix, *num[2], *unit[2];
    char key[96];
} ago_line_t;

typedef struct {
    lv_obj_t *box, *title, *detail, *hint;
    ago_line_t ago;
} card_t;

static lv_obj_t *s_home, *s_age, *s_total, *s_today, *s_clock, *s_status, *s_sprite, *s_words, *s_label, *s_bar;
static ago_line_t s_bubble_ago;
/* 말풍선 오른쪽 위의 오늘 이유식 메뉴: "이유식 " + 조각들(새 재료는 주황). 식단표 밖의 날에는 비운다 */
static lv_obj_t *s_menu;
static lv_span_t *s_menu_span[1 + CARE_MENU_PARTS];
static int s_menu_day = -1;           /* 지금 띄운 메뉴(tm_yday * 2 + 13시 넘음). 날이나 끼니가 바뀔 때만 다시 그린다 */
static card_t s_feed, s_diaper, s_sleep, s_solid_card;
static care_solid_t s_solid = { .ml = -1 };   /* 마지막 이유식, 오늘 합계 */
static const char *volatile s_where = "home";
static care_mood_t s_mood;
static int s_frame;
static care_summary_t s_summary;      /* 마지막으로 받은 요약 */
static care_view_t s_view;

/* 기록하기 */
#define UNDO_MS 6000                  /* 저장 직후 [취소]가 떠 있는 시간(웹앱 undoSeconds) */
#define NOTICE_MS 3000
#define HAPPY_MS 3000
static lv_obj_t *s_feed_sheet, *s_amount_row, *s_amount_label, *s_machine_label;
static lv_obj_t *s_diaper_sheet, *s_confirm_sheet, *s_confirm_text;
static lv_obj_t *s_notice, *s_notice_text, *s_undo_btn, *s_undo_label;
static lv_obj_t *s_solid_sheet, *s_solid_row, *s_solid_label;
static int s_amount = 200, s_solid_amount = 30;
static bool s_busy;                   /* 서버에 보내는 중 */
static care_action_t s_undo, s_confirming;
static uint32_t s_undo_until, s_notice_until, s_happy_until;

static lv_obj_t *s_settings, *s_info;
static lv_obj_t *s_updating, *s_updating_text, *s_updating_bar;
static lv_obj_t *s_day, *s_day_title, *s_day_total, *s_day_list, *s_day_msg;

/* 오늘 기록에서 줄을 눌러 고치기 */
static care_event_t s_events[CARE_MAX_EVENTS];   /* 목록에 보이는 기록 */
static int s_event_count = -1;                   /* -1: 아직 못 읽음 */
static care_event_t s_edit;                      /* 고치는 중인 기록(창에서 바꾼 값) */
static lv_obj_t *s_edit_sheet, *s_edit_title, *s_edit_start, *s_edit_end_row, *s_edit_end;
static lv_obj_t *s_edit_amount_row, *s_edit_amount, *s_edit_machine, *s_edit_diaper_row, *s_edit_diaper[4], *s_edit_delete;
static uint32_t s_delete_armed_until;            /* [지우기]를 한 번 누른 뒤 이때까지 한 번 더 누르면 지운다 */
#define DAY_IDLE_MS 60000             /* 목록에서 이만큼 안 만지면 대시보드로(웹앱 statsIdleSeconds) */
static lv_obj_t *s_wifi, *s_list, *s_ssid, *s_pass, *s_wifi_msg;
static lv_obj_t *s_login, *s_email, *s_login_pass, *s_login_msg, *s_login_keyboard;
static net_ap_t s_aps[MAX_APS];
static bool s_waiting_scan, s_joining, s_logging_in;

/* ---- 조각 ---- */

static void set_text(lv_obj_t *label, const char *text)
{
    if (strcmp(lv_label_get_text(label), text) != 0) {
        lv_label_set_text(label, text);
    }
}

static lv_obj_t *label(lv_obj_t *parent, const lv_font_t *font, uint32_t color, const char *text)
{
    lv_obj_t *l = lv_label_create(parent);
    lv_obj_set_style_text_font(l, font, 0);
    lv_obj_set_style_text_color(l, lv_color_hex(color), 0);
    lv_label_set_text(l, text);
    return l;
}

static lv_obj_t *button(lv_obj_t *parent, const char *text, lv_event_cb_t cb, int w, int h)
{
    lv_obj_t *b = lv_button_create(parent);
    lv_obj_set_size(b, w, h);
    lv_obj_set_style_bg_color(b, lv_color_hex(C_BTN), 0);
    lv_obj_set_style_border_color(b, lv_color_hex(C_LINE), 0);
    lv_obj_set_style_border_width(b, 2, 0);
    lv_obj_set_style_shadow_width(b, 0, 0);
    if (cb) {
        lv_obj_add_event_cb(b, cb, LV_EVENT_CLICKED, NULL);
    }
    lv_obj_t *l = label(b, F.text, C_TEXT, text);
    lv_obj_center(l);
    return b;
}

static lv_obj_t *screen(void)
{
    lv_obj_t *s = lv_obj_create(NULL);
    lv_obj_set_style_bg_color(s, lv_color_hex(C_BG), 0);
    lv_obj_remove_flag(s, LV_OBJ_FLAG_SCROLLABLE);
    return s;
}

static lv_obj_t *panel(lv_obj_t *parent, int x, int y, int w, int h)
{
    lv_obj_t *p = lv_obj_create(parent);
    lv_obj_set_pos(p, x, y);
    lv_obj_set_size(p, w, h);
    lv_obj_set_style_bg_color(p, lv_color_hex(C_PANEL), 0);
    lv_obj_set_style_border_color(p, lv_color_hex(C_LINE), 0);
    lv_obj_set_style_border_width(p, 3, 0);
    lv_obj_set_style_radius(p, 18, 0);
    lv_obj_set_style_pad_all(p, 0, 0);
    lv_obj_remove_flag(p, LV_OBJ_FLAG_SCROLLABLE);
    return p;
}

static lv_obj_t *textarea(lv_obj_t *parent, const char *placeholder, int x, int y, int w)
{
    lv_obj_t *t = lv_textarea_create(parent);
    lv_textarea_set_one_line(t, true);
    lv_textarea_set_max_length(t, 64);
    lv_textarea_set_placeholder_text(t, placeholder);
    lv_obj_set_style_text_font(t, F.text, 0);
    lv_obj_set_pos(t, x, y);
    lv_obj_set_size(t, w, 62);
    return t;
}

static void ago_line_create(ago_line_t *line, lv_obj_t *parent, const lv_font_t *num, const lv_font_t *unit, const lv_font_t *prefix)
{
    line->group = lv_spangroup_create(parent);
    lv_spangroup_set_mode(line->group, LV_SPAN_MODE_EXPAND);
    lv_obj_remove_flag(line->group, LV_OBJ_FLAG_CLICKABLE);   /* 눌림은 뒤의 칸이 받는다 */
    lv_obj_set_style_text_color(line->group, lv_color_hex(C_TEXT), 0);
    lv_obj_set_style_text_font(line->group, unit, 0);
    line->prefix = lv_spangroup_add_span(line->group);
    lv_style_set_text_font(lv_span_get_style(line->prefix), prefix);
    lv_style_set_text_color(lv_span_get_style(line->prefix), lv_color_hex(C_DIM));
    for (int i = 0; i < 2; i++) {
        line->num[i] = lv_spangroup_add_span(line->group);
        lv_style_set_text_font(lv_span_get_style(line->num[i]), num);
        line->unit[i] = lv_spangroup_add_span(line->group);
        lv_style_set_text_font(lv_span_get_style(line->unit[i]), unit);
    }
    line->key[0] = '\0';
}

/* "먹은 지 2시간 35분", "12분째", "방금", "—". 급하면 숫자와 단위가 빨강 */
static void ago_line_set(ago_line_t *line, const char *prefix, care_ago_t ago, bool ongoing, bool urgent)
{
    char key[96], whole[48];
    care_ago_text(ago, ongoing, whole, sizeof(whole));
    snprintf(key, sizeof(key), "%s|%s|%d", prefix, whole, urgent);
    if (strcmp(key, line->key) == 0) {
        return;
    }
    snprintf(line->key, sizeof(line->key), "%s", key);

    char texts[5][48] = { "", "", "", "", "" };   /* 앞말, 숫자1, 단위1, 숫자2, 단위2 */
    const char *tail = ongoing ? "째" : "";
    if (!ago.has || (!ago.hours && !ago.minutes)) {
        snprintf(texts[1], sizeof(texts[1]), "%s", whole);   /* "—", "방금" 은 통째로 크게 */
    } else {
        if (prefix[0]) {
            snprintf(texts[0], sizeof(texts[0]), "%s ", prefix);
        }
        if (ago.hours) {
            snprintf(texts[1], sizeof(texts[1]), "%d", ago.hours);
            snprintf(texts[2], sizeof(texts[2]), "시간%s", ago.minutes ? " " : tail);
        }
        if (ago.minutes) {
            int at = ago.hours ? 3 : 1;
            snprintf(texts[at], sizeof(texts[at]), "%d", ago.minutes);
            snprintf(texts[at + 1], sizeof(texts[at + 1]), "분%s", tail);
        }
    }
    lv_span_set_text(line->prefix, texts[0]);
    for (int i = 0; i < 2; i++) {
        lv_span_set_text(line->num[i], texts[1 + i * 2]);
        lv_span_set_text(line->unit[i], texts[2 + i * 2]);
        lv_style_set_text_color(lv_span_get_style(line->num[i]), lv_color_hex(urgent ? C_WARN : C_STRONG));
        lv_style_set_text_color(lv_span_get_style(line->unit[i]), lv_color_hex(urgent ? C_WARN : C_TEXT));
    }
    lv_spangroup_refresh(line->group);
}

static void feed_clicked(lv_event_t *e);
static void diaper_clicked(lv_event_t *e);
static void sleep_clicked(lv_event_t *e);
static void solid_clicked(lv_event_t *e);
static void show(lv_obj_t *obj, bool on);
static void build_record(void);
static void tick(lv_timer_t *timer);
static void open_day(lv_event_t *e);
static void swiped(lv_event_t *e);
static void row_clicked(lv_event_t *e);
static void sheet_close_clicked(lv_event_t *e);
static lv_obj_t *big_button(lv_obj_t *parent, const char *text, lv_event_cb_t cb, void *data, int x, int y, int w, int h, bool strong);
static lv_obj_t *sheet(lv_obj_t *screen, lv_obj_t **cover, int w, int h, const char *title);

/* ---- 대시보드 ---- */

/* 이유식 칸은 지난 시간 대신 오늘 횟수를 크게: "2회" */
static void count_line_set(ago_line_t *line, int count)
{
    char key[96], number[12];
    snprintf(key, sizeof(key), "count|%d", count);
    if (strcmp(key, line->key) == 0) {
        return;
    }
    snprintf(line->key, sizeof(line->key), "%s", key);
    snprintf(number, sizeof(number), "%d", count);
    lv_span_set_text(line->prefix, "");
    lv_span_set_text(line->num[0], number);
    lv_span_set_text(line->unit[0], "회");
    lv_span_set_text(line->num[1], "");
    lv_span_set_text(line->unit[1], "");
    lv_style_set_text_color(lv_span_get_style(line->num[0]), lv_color_hex(C_STRONG));
    lv_style_set_text_color(lv_span_get_style(line->unit[0]), lv_color_hex(C_TEXT));
    lv_spangroup_refresh(line->group);
}

static void card_create(card_t *card, lv_obj_t *parent, lv_event_cb_t on_click)
{
    card->box = panel(parent, 0, 424, 400, 276);   /* 자리와 너비는 layout_cards 가 잡는다 */
    card->title = label(card->box, F.text, C_DIM, "");
    ago_line_create(&card->ago, card->box, F.big, F.title, F.title);
    card->detail = label(card->box, F.text, C_TEXT, "");
    lv_label_set_long_mode(card->detail, LV_LABEL_LONG_MODE_DOTS);
    lv_obj_set_height(card->detail, LV_SIZE_CONTENT);

    /* 누르면 기록한다. 오른쪽 위에 누르면 할 일을 적어 둔다("기록", "다 먹음", "깼어요") */
    card->hint = label(card->box, F.small, C_ACCENT, "기록");
    lv_obj_add_flag(card->box, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_bg_color(card->box, lv_color_hex(C_BTN), LV_STATE_PRESSED);
    lv_obj_add_event_cb(card->box, on_click, LV_EVENT_CLICKED, NULL);
}

static void card_set(card_t *card, const care_card_t *view)
{
    set_text(card->title, view->title);
    set_text(card->detail, view->detail);
    ago_line_set(&card->ago, "", view->ago, view->ongoing, view->urgent);
    lv_obj_set_style_border_color(card->box, lv_color_hex(view->urgent ? C_WARN : C_LINE), 0);
}

/* 아래 줄의 칸: 보통은 수유·기저귀·잠 셋, 이유식 칸을 켜면(설정) 넷. 넷이면 칸이 좁아 글자를 한 단계 줄인다 */
static void layout_cards(void)
{
    card_t *cards[] = { &s_feed, &s_diaper, &s_sleep, &s_solid_card };
    bool four = care_solid_shown();
    int gap = 12, w = four ? 297 : 400, pad = four ? 16 : 24;
    show(s_solid_card.box, four);
    for (int i = 0; i < 4; i++) {
        card_t *c = cards[i];
        lv_obj_set_pos(c->box, 28 + i * (w + gap), 424);
        lv_obj_set_width(c->box, w);
        lv_obj_set_style_text_font(c->title, four ? F.small : F.text, 0);
        lv_obj_set_style_text_font(c->detail, four ? F.small : F.text, 0);
        lv_obj_set_width(c->detail, four ? w - pad * 2 : LV_SIZE_CONTENT);   /* 좁은 칸에서는 긴 글이 두 줄로 */
        lv_obj_align(c->title, LV_ALIGN_TOP_LEFT, pad, four ? 22 : 18);
        lv_obj_align(c->hint, LV_ALIGN_TOP_RIGHT, -pad, 22);
        lv_obj_align(c->detail, LV_ALIGN_BOTTOM_LEFT, pad, -18);
        lv_obj_align(c->ago.group, LV_ALIGN_LEFT_MID, pad, 4);
        lv_obj_set_style_text_font(c->ago.group, four ? F.text : F.title, 0);
        for (int k = 0; k < 2; k++) {
            lv_style_set_text_font(lv_span_get_style(c->ago.num[k]), four ? F.mid : F.big);
            lv_style_set_text_font(lv_span_get_style(c->ago.unit[k]), four ? F.text : F.title);
        }
        lv_spangroup_refresh(c->ago.group);
    }
}

static void open_settings(lv_event_t *e);

/* ---- 기록하기 ----
 *   칸을 누름 → (수유·기저귀는 고르는 창) → 서버에 보냄 → "… 저장됨 [취소 6]"
 *   비슷한 기록이 이미 있으면 물어보고 [그래도 저장]
 *   먹이는 중이면 수유 칸이 [다 먹음], 자는 중이면 잠 칸이 [깼어요] */

static void show(lv_obj_t *obj, bool on)
{
    if (on) {
        lv_obj_remove_flag(obj, LV_OBJ_FLAG_HIDDEN);
    } else {
        lv_obj_add_flag(obj, LV_OBJ_FLAG_HIDDEN);
    }
}

static void close_sheets(void)
{
    show(s_feed_sheet, false);
    show(s_diaper_sheet, false);
    show(s_solid_sheet, false);
    show(s_confirm_sheet, false);
    show(s_edit_sheet, false);
}

/* 맨 위 알림 줄. undo 면 [취소] 버튼이 붙는다 */
static void notice(const char *text, bool warn, bool undo, uint32_t ms)
{
    set_text(s_notice_text, text);
    lv_obj_set_style_text_color(s_notice_text, lv_color_hex(warn ? C_WARN : C_STRONG), 0);
    set_text(s_day_msg, text);       /* 오늘 기록 화면에서도 보이게 */
    lv_obj_set_style_text_color(s_day_msg, lv_color_hex(warn ? C_WARN : C_ACCENT), 0);
    show(s_undo_btn, undo);
    show(s_notice, true);
    s_notice_until = lv_tick_get() + ms;
    s_undo_until = undo ? s_notice_until : 0;
}

static void record(const care_action_t *action)
{
    if (s_busy) {
        return;
    }
    close_sheets();
    care_do(action);
    s_busy = true;
    notice(action->kind == ACT_UNDO ? "취소하는 중…" : action->kind == ACT_DELETE ? "지우는 중…" : "저장하는 중…", false, false, 60000);
}

static void ask_confirm(const care_action_t *adding, const care_action_t *existing)
{
    char have[64], add[64], clock[8], text[240];
    care_describe_action(existing, have, sizeof(have));
    care_describe_action(adding, add, sizeof(add));
    care_clock(existing->at, clock, sizeof(clock));
    long gap = (long)(adding->at > existing->at ? adding->at - existing->at : existing->at - adding->at);
    snprintf(text, sizeof(text), "%ld분 차이로 비슷한 기록이 이미 있어요.\n있는 것: %s (%s)\n넣을 것: %s",
             (gap + 30) / 60, existing->kind == ACT_SLEEP_START ? "잠" : have, clock, add);
    set_text(s_confirm_text, text);
    s_confirming = *adding;
    show(s_notice, false);
    show(s_confirm_sheet, true);
}

/* 서버에 보낸 기록의 결과를 받아 알린다(0.2초마다 본다) */
static void poll_record(lv_timer_t *timer)
{
    uint32_t now = lv_tick_get();
    if (s_busy) {
        care_action_result_t r;
        care_action_result(&r);
        if (r.status == ACTION_BUSY) {
            return;
        }
        s_busy = false;
        bool undo = r.action.kind == ACT_UNDO;
        bool edit = r.action.kind == ACT_EDIT, delete = r.action.kind == ACT_DELETE;
        char what[80], text[120];
        ui_sound(r.status != ACTION_SAVED ? UI_SOUND_ERROR : undo || delete ? UI_SOUND_CANCEL : UI_SOUND_SAVE);
        if (edit || delete) {
            /* 고치기·지우기: 되돌리기 버튼은 없다(지우기는 누르기 전에 한 번 더 묻는다) */
            if (r.status == ACTION_SAVED) {
                notice(edit ? "고쳤어요" : "지웠어요", false, false, NOTICE_MS);
            } else if (r.status == ACTION_NOT_FOUND) {
                notice("그 기록을 못 찾았어요", true, false, NOTICE_MS);
            } else {
                notice(edit ? "고치지 못했어요. 다시 해 보세요" : "지우지 못했어요. 다시 해 보세요", true, false, NOTICE_MS);
            }
        } else if (r.status == ACTION_SAVED && undo) {
            s_happy_until = 0;
            notice("취소했어요", false, false, NOTICE_MS);
        } else if (r.status == ACTION_SAVED) {
            care_describe_action(&r.action, what, sizeof(what));
            snprintf(text, sizeof(text), "%s 저장됨", what);
            s_undo = r.action;
            s_happy_until = now + HAPPY_MS;
            notice(text, false, true, UNDO_MS);
        } else if (r.status == ACTION_CONFIRM) {
            ask_confirm(&r.action, &r.existing);
        } else if (r.status == ACTION_NOT_FOUND) {
            notice(r.action.kind == ACT_SLEEP_END ? "자는 중인 잠을 못 찾았어요" : "그 기록을 못 찾았어요", true, false, NOTICE_MS);
        } else {
            notice(undo ? "취소 못 했어요" : "저장 못 했어요. 다시 눌러 주세요", true, false, NOTICE_MS);
        }
        tick(NULL);   /* 새 요약을 바로 그린다 */
        return;
    }
    if (s_undo_until) {
        int left = (int)(s_undo_until - now + 999) / 1000;
        char count[24];
        snprintf(count, sizeof(count), "취소 %d", left > 0 ? left : 0);
        set_text(s_undo_label, count);
    }
    if (s_notice_until && (int32_t)(now - s_notice_until) >= 0) {
        s_notice_until = s_undo_until = 0;
        show(s_notice, false);
        set_text(s_day_msg, "");
    }
}

static void undo_clicked(lv_event_t *e)
{
    care_action_t action = { .kind = ACT_UNDO, .undo_of = s_undo.kind, .at = time(NULL) };
    snprintf(action.id, sizeof(action.id), "%s", s_undo.id);
    record(&action);
}

/* 알림 글을 누르면 바로 닫는다 */
static void notice_clicked(lv_event_t *e)
{
    if (!s_busy) {
        s_notice_until = s_undo_until = 0;
        show(s_notice, false);
    }
}

static bool can_record(void)
{
    if (!s_summary.valid || !net_time_synced()) {
        ui_sound(UI_SOUND_ERROR);
        notice("아직 기록할 수 없어요(서버에 연결되지 않음)", true, false, NOTICE_MS);
        return false;
    }
    if (!s_busy) {
        ui_sound(UI_SOUND_TAP);
    }
    return !s_busy;
}

/* 수유량 창: 빠른 선택, 1스푼(±40)과 ±10, [지금 저장] [먹이기 시작] */
static void show_amount(void)
{
    char text[32];
    int scoops = care_scoops_for(s_amount);
    lv_label_set_text_fmt(s_amount_label, "%dml", s_amount);
    if (scoops) {
        snprintf(text, sizeof(text), "%d스푼", scoops);
    } else {
        snprintf(text, sizeof(text), "스푼 수 아님");
    }
    set_text(s_machine_label, text);
    /* 고른 양과 같은 빠른 선택 버튼에 테두리 */
    for (uint32_t i = 0; i < lv_obj_get_child_count(s_amount_row); i++) {
        lv_obj_t *b = lv_obj_get_child(s_amount_row, i);
        bool on = (int)(intptr_t)lv_obj_get_user_data(b) == s_amount;
        lv_obj_set_style_border_color(b, lv_color_hex(on ? C_ACCENT : C_LINE), 0);
    }
}

static void quick_amount_clicked(lv_event_t *e)
{
    s_amount = (int)(intptr_t)lv_obj_get_user_data(lv_event_get_target(e));
    ui_sound(UI_SOUND_TAP);
    show_amount();
}

static void step_clicked(lv_event_t *e)
{
    int step = (int)(intptr_t)lv_event_get_user_data(e);   /* ±10, 또는 ±40(1스푼) */
    s_amount = care_clamp_amount(step == CARE_SCOOP_ML || step == -CARE_SCOOP_ML ? care_step_scoop(s_amount, step) : s_amount + step);
    ui_sound(UI_SOUND_TAP);
    show_amount();
}

static void open_feed(void)
{
    static const int DEFAULTS[] = { 200, 240, 280 };   /* 요약을 못 받았을 때(웹앱 defaultAmounts) */
    const int *amounts = s_summary.amount_count ? s_summary.amounts : DEFAULTS;
    int count = s_summary.amount_count ? s_summary.amount_count : 3;

    lv_obj_clean(s_amount_row);
    for (int i = 0; i < count; i++) {
        char sub[24] = "";
        int scoops = care_scoops_for(amounts[i]);
        if (scoops) {
            snprintf(sub, sizeof(sub), "%d스푼", scoops);
        }
        lv_obj_t *b = button(s_amount_row, "", quick_amount_clicked, 196, 124);
        lv_obj_set_user_data(b, (void *)(intptr_t)amounts[i]);
        lv_obj_t *number = lv_obj_get_child(b, 0);
        lv_obj_set_style_text_font(number, F.title, 0);
        lv_obj_set_style_text_color(number, lv_color_hex(C_STRONG), 0);
        lv_label_set_text_fmt(number, "%d", amounts[i]);
        lv_obj_align(number, LV_ALIGN_CENTER, 0, -18);
        lv_obj_align(label(b, F.small, C_DIM, sub), LV_ALIGN_CENTER, 0, 30);
    }
    /* 처음 값: 지난번 양, 없으면 빠른 선택의 첫 값 */
    s_amount = s_summary.feed.ml > 0 ? s_summary.feed.ml : amounts[0];
    show_amount();
    show(s_feed_sheet, true);
}

static void feed_save(lv_event_t *e)
{
    bool start = (bool)(intptr_t)lv_event_get_user_data(e);
    care_action_t action = { .kind = start ? ACT_FEED_START : ACT_FEED, .ml = s_amount, .at = time(NULL) };
    record(&action);
}

/* 이유식 창: 빠른 선택 다섯 개와 ±5·±10, [지금 저장]. 무엇을 먹었는지는 폰에서 메모로 적는다 */
static void show_solid(void)
{
    lv_label_set_text_fmt(s_solid_label, "%dml", s_solid_amount);
    for (uint32_t i = 0; i < lv_obj_get_child_count(s_solid_row); i++) {
        lv_obj_t *b = lv_obj_get_child(s_solid_row, i);
        bool on = (int)(intptr_t)lv_obj_get_user_data(b) == s_solid_amount;
        lv_obj_set_style_border_color(b, lv_color_hex(on ? C_ACCENT : C_LINE), 0);
    }
}

static void solid_quick_clicked(lv_event_t *e)
{
    s_solid_amount = (int)(intptr_t)lv_obj_get_user_data(lv_event_get_target(e));
    ui_sound(UI_SOUND_TAP);
    show_solid();
}

static void solid_step_clicked(lv_event_t *e)
{
    s_solid_amount = care_clamp_solid(s_solid_amount + (int)(intptr_t)lv_event_get_user_data(e));
    ui_sound(UI_SOUND_TAP);
    show_solid();
}

static void open_solid(void)
{
    int amounts[CARE_SOLID_AMOUNTS];
    care_solid_amounts(s_solid.ml, amounts);
    lv_obj_clean(s_solid_row);
    for (int i = 0; i < CARE_SOLID_AMOUNTS; i++) {
        lv_obj_t *b = button(s_solid_row, "", solid_quick_clicked, 198, 124);
        lv_obj_set_user_data(b, (void *)(intptr_t)amounts[i]);
        lv_obj_t *number = lv_obj_get_child(b, 0);
        lv_obj_set_style_text_font(number, F.title, 0);
        lv_obj_set_style_text_color(number, lv_color_hex(C_STRONG), 0);
        lv_label_set_text_fmt(number, "%d", amounts[i]);
    }
    s_solid_amount = s_solid.ml > 0 ? s_solid.ml : 30;   /* 처음 값: 지난번 양 */
    show_solid();
    show(s_solid_sheet, true);
}

static void solid_save(lv_event_t *e)
{
    care_action_t action = { .kind = ACT_SOLID, .ml = s_solid_amount, .at = time(NULL) };
    record(&action);
}

static void solid_clicked(lv_event_t *e)
{
    if (can_record()) {
        open_solid();
    }
}

static void diaper_save(lv_event_t *e)
{
    care_action_t action = { .kind = ACT_DIAPER, .diaper = (care_diaper_t)(intptr_t)lv_event_get_user_data(e), .at = time(NULL) };
    record(&action);
}

static void feed_clicked(lv_event_t *e)
{
    if (!can_record()) {
        return;
    }
    if (s_view.feeding) {   /* 다 먹음 */
        care_action_t action = { .kind = ACT_FEED_FINISH, .at = time(NULL), .started_at = s_summary.feed.at, .ml = s_summary.feed.ml };
        snprintf(action.id, sizeof(action.id), "%s", s_summary.feed.id);
        record(&action);
    } else {
        open_feed();
    }
}

static void diaper_clicked(lv_event_t *e)
{
    if (can_record()) {
        show(s_diaper_sheet, true);
    }
}

static void sleep_clicked(lv_event_t *e)
{
    if (!can_record()) {
        return;
    }
    care_action_t action = { .kind = ACT_SLEEP_START, .at = time(NULL) };
    if (s_view.sleeping) {   /* 깼어요 */
        action.kind = ACT_SLEEP_END;
        action.started_at = s_summary.sleep.at;
        snprintf(action.id, sizeof(action.id), "%s", s_summary.sleep.id);
    }
    record(&action);
}

static void sheet_close_clicked(lv_event_t *e)
{
    close_sheets();
}

static void confirm_yes(lv_event_t *e)
{
    s_confirming.force = true;
    record(&s_confirming);
}

static void confirm_no(lv_event_t *e)
{
    ui_sound(UI_SOUND_CANCEL);
    close_sheets();
    notice("안 넣었어요", false, false, NOTICE_MS);
}

/* 화면을 덮는 창: 어두운 바탕 + 가운데 판. 바탕이 뒤의 터치를 막는다 */
static lv_obj_t *sheet(lv_obj_t *screen, lv_obj_t **cover, int w, int h, const char *title)
{
    *cover = lv_obj_create(screen);
    lv_obj_set_size(*cover, W, H);
    lv_obj_set_pos(*cover, 0, 0);
    lv_obj_set_style_bg_color(*cover, lv_color_hex(0x000000), 0);
    lv_obj_set_style_bg_opa(*cover, LV_OPA_70, 0);
    lv_obj_set_style_border_width(*cover, 0, 0);
    lv_obj_set_style_radius(*cover, 0, 0);
    lv_obj_set_style_pad_all(*cover, 0, 0);
    lv_obj_remove_flag(*cover, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_add_flag(*cover, LV_OBJ_FLAG_HIDDEN);
    lv_obj_t *p = panel(*cover, (W - w) / 2, (H - h) / 2, w, h);
    lv_obj_set_pos(label(p, F.text, C_DIM, title), 32, 22);
    return p;
}

static lv_obj_t *big_button(lv_obj_t *parent, const char *text, lv_event_cb_t cb, void *data, int x, int y, int w, int h, bool strong)
{
    lv_obj_t *b = button(parent, text, NULL, w, h);
    lv_obj_add_event_cb(b, cb, LV_EVENT_CLICKED, data);
    lv_obj_set_pos(b, x, y);
    lv_obj_t *l = lv_obj_get_child(b, 0);
    lv_obj_set_style_text_font(l, F.title, 0);
    if (strong) {
        lv_obj_set_style_text_color(l, lv_color_hex(C_ACCENT), 0);
        lv_obj_set_style_border_color(b, lv_color_hex(C_ACCENT), 0);
    }
    return b;
}

static void build_record(void)
{
    /* 수유 */
    lv_obj_t *p = sheet(s_home, &s_feed_sheet, 1120, 600, "수유량(완성량) · 지금");
    s_amount_row = lv_obj_create(p);
    lv_obj_remove_style_all(s_amount_row);
    lv_obj_set_pos(s_amount_row, 32, 76);
    lv_obj_set_size(s_amount_row, 1056, 124);
    lv_obj_set_flex_flow(s_amount_row, LV_FLEX_FLOW_ROW);
    lv_obj_set_style_pad_column(s_amount_row, 16, 0);
    lv_obj_remove_flag(s_amount_row, LV_OBJ_FLAG_SCROLLABLE);

    big_button(p, "-10", step_clicked, (void *)(intptr_t)-10, 32, 236, 150, 124, false);
    lv_obj_t *down = big_button(p, "-40", step_clicked, (void *)(intptr_t)-CARE_SCOOP_ML, 198, 236, 170, 124, false);
    lv_obj_t *up = big_button(p, "+40", step_clicked, (void *)(intptr_t)CARE_SCOOP_ML, 752, 236, 170, 124, false);
    big_button(p, "+10", step_clicked, (void *)(intptr_t)10, 938, 236, 150, 124, false);
    lv_obj_align(lv_obj_get_child(down, 0), LV_ALIGN_CENTER, 0, -18);
    lv_obj_align(label(down, F.small, C_DIM, "1스푼"), LV_ALIGN_CENTER, 0, 30);
    lv_obj_align(lv_obj_get_child(up, 0), LV_ALIGN_CENTER, 0, -18);
    lv_obj_align(label(up, F.small, C_DIM, "1스푼"), LV_ALIGN_CENTER, 0, 30);
    s_amount_label = label(p, F.big, C_STRONG, "");
    lv_obj_align(s_amount_label, LV_ALIGN_TOP_MID, 0, 226);
    s_machine_label = label(p, F.small, C_DIM, "");
    lv_obj_align(s_machine_label, LV_ALIGN_TOP_MID, 0, 322);

    big_button(p, "닫기", sheet_close_clicked, NULL, 32, 444, 200, 124, false);
    big_button(p, "먹이기 시작", feed_save, (void *)(intptr_t)1, 420, 444, 320, 124, false);
    big_button(p, "지금 저장", feed_save, (void *)(intptr_t)0, 768, 444, 320, 124, true);

    /* 기저귀 */
    p = sheet(s_home, &s_diaper_sheet, 960, 420, "기저귀 · 지금");
    big_button(p, "소변", diaper_save, (void *)(intptr_t)DIAPER_PEE, 32, 84, 286, 170, true);
    big_button(p, "대변", diaper_save, (void *)(intptr_t)DIAPER_POO, 337, 84, 286, 170, true);
    big_button(p, "둘 다", diaper_save, (void *)(intptr_t)DIAPER_BOTH, 642, 84, 286, 170, true);
    big_button(p, "닫기", sheet_close_clicked, NULL, 32, 284, 200, 104, false);

    /* 이유식 */
    p = sheet(s_home, &s_solid_sheet, 1120, 600, "이유식 양 · 지금");
    s_solid_row = lv_obj_create(p);
    lv_obj_remove_style_all(s_solid_row);
    lv_obj_set_pos(s_solid_row, 32, 76);
    lv_obj_set_size(s_solid_row, 1056, 124);
    lv_obj_set_flex_flow(s_solid_row, LV_FLEX_FLOW_ROW);
    lv_obj_set_style_pad_column(s_solid_row, 16, 0);
    lv_obj_remove_flag(s_solid_row, LV_OBJ_FLAG_SCROLLABLE);
    big_button(p, "-10", solid_step_clicked, (void *)(intptr_t)-10, 32, 236, 150, 124, false);
    big_button(p, "-5", solid_step_clicked, (void *)(intptr_t)-5, 198, 236, 170, 124, false);
    big_button(p, "+5", solid_step_clicked, (void *)(intptr_t)5, 752, 236, 170, 124, false);
    big_button(p, "+10", solid_step_clicked, (void *)(intptr_t)10, 938, 236, 150, 124, false);
    s_solid_label = label(p, F.big, C_STRONG, "");
    lv_obj_align(s_solid_label, LV_ALIGN_TOP_MID, 0, 226);
    lv_obj_align(label(p, F.small, C_DIM, "무엇을 먹었는지는 폰에서 메모로"), LV_ALIGN_TOP_MID, 0, 322);
    big_button(p, "닫기", sheet_close_clicked, NULL, 32, 444, 200, 124, false);
    big_button(p, "지금 저장", solid_save, NULL, 768, 444, 320, 124, true);

    /* 비슷한 기록 확인 */
    p = sheet(s_home, &s_confirm_sheet, 960, 440, "확인");
    s_confirm_text = label(p, F.text, C_TEXT, "");
    lv_obj_set_pos(s_confirm_text, 32, 84);
    lv_obj_set_width(s_confirm_text, 896);
    lv_obj_set_style_text_line_space(s_confirm_text, 14, 0);
    big_button(p, "안 넣기", confirm_no, NULL, 32, 304, 280, 104, false);
    big_button(p, "그래도 저장", confirm_yes, NULL, 608, 304, 320, 104, true);

    /* 맨 위 알림 줄: "수유 200ml 저장됨 [취소 6]". 설정 버튼은 가리지 않는다 */
    s_notice = panel(s_home, 16, 8, 1114, 84);
    lv_obj_set_style_border_color(s_notice, lv_color_hex(C_ACCENT), 0);
    lv_obj_add_flag(s_notice, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(s_notice, notice_clicked, LV_EVENT_CLICKED, NULL);
    s_notice_text = label(s_notice, F.title, C_STRONG, "");
    lv_obj_align(s_notice_text, LV_ALIGN_LEFT_MID, 24, 0);
    s_undo_btn = button(s_notice, "", undo_clicked, 220, 64);
    lv_obj_align(s_undo_btn, LV_ALIGN_RIGHT_MID, -10, 0);
    s_undo_label = lv_obj_get_child(s_undo_btn, 0);
    lv_obj_set_style_text_color(s_undo_label, lv_color_hex(C_ACCENT), 0);
    lv_obj_add_flag(s_notice, LV_OBJ_FLAG_HIDDEN);
}

static void build_home(void)
{
    s_home = screen();

    /* 맨 위 줄: 나이 · 오늘 합계 / 오늘 날짜, 지금 시각, 설정 */
    s_age = label(s_home, F.small, C_DIM, "");
    lv_obj_set_pos(s_age, 28, 20);
    s_total = label(s_home, F.small, C_TEXT, "");
    lv_obj_set_pos(s_total, 28, 58);
    lv_obj_t *gear = button(s_home, "설정", open_settings, 110, 64);
    lv_obj_align(gear, LV_ALIGN_TOP_RIGHT, -24, 16);
    s_clock = label(s_home, F.title, C_STRONG, "--:--");
    lv_obj_align(s_clock, LV_ALIGN_TOP_RIGHT, -156, 22);
    s_today = label(s_home, F.small, C_DIM, "");
    lv_obj_align(s_today, LV_ALIGN_TOP_RIGHT, -290, 34);
    lv_obj_add_event_cb(s_home, swiped, LV_EVENT_GESTURE, NULL);
    lv_obj_t *day = button(s_home, "오늘 기록", open_day, 180, 64);
    lv_obj_set_pos(day, 500, 16);
    s_status = label(s_home, F.small, C_WARN, "");
    lv_obj_align(s_status, LV_ALIGN_TOP_RIGHT, -156, 70);

    /* 가운데: 알밤 + 말풍선(문구 / 지난 시간 / 무엇의 시간인지) */
    s_sprite = lv_image_create(s_home);
    lv_image_set_src(s_sprite, albam_sprites[MOOD_NORMAL][0]);
    lv_image_set_antialias(s_sprite, false);       /* 도트 그림은 또렷하게 */
    lv_image_set_scale(s_sprite, 256 * SPRITE_SCALE);
    lv_obj_set_pos(s_sprite, 28 + (32 * SPRITE_SCALE - 32) / 2, 130 + (32 * SPRITE_SCALE - 32) / 2);

    lv_obj_t *bubble = panel(s_home, 290, 104, 962, 300);
    s_words = label(bubble, F.title, C_ACCENT, "");
    lv_obj_align(s_words, LV_ALIGN_TOP_LEFT, 32, 20);
    ago_line_create(&s_bubble_ago, bubble, F.huge, F.big, F.title);
    lv_obj_align(s_bubble_ago.group, LV_ALIGN_LEFT_MID, 32, 6);
    s_label = label(bubble, F.text, C_DIM, "");
    lv_obj_align(s_label, LV_ALIGN_BOTTOM_LEFT, 32, -20);

    /* 오늘 이유식 메뉴: 문구 옆 빈자리에 오른쪽으로 붙여, 길면 두 줄까지 */
    s_menu = lv_spangroup_create(bubble);
    lv_spangroup_set_mode(s_menu, LV_SPAN_MODE_BREAK);
    lv_spangroup_set_max_lines(s_menu, 2);
    lv_spangroup_set_align(s_menu, LV_TEXT_ALIGN_RIGHT);
    lv_obj_remove_flag(s_menu, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_text_font(s_menu, F.small, 0);
    lv_obj_set_style_text_color(s_menu, lv_color_hex(C_TEXT), 0);
    lv_obj_set_width(s_menu, 540);
    lv_obj_align(s_menu, LV_ALIGN_TOP_RIGHT, -32, 20);
    for (int i = 0; i <= CARE_MENU_PARTS; i++) {
        s_menu_span[i] = lv_spangroup_add_span(s_menu);
        lv_span_set_text(s_menu_span[i], "");
    }
    lv_style_set_text_color(lv_span_get_style(s_menu_span[0]), lv_color_hex(C_DIM));

    /* 아래: 수유 · 기저귀 · 잠 */
    card_create(&s_feed, s_home, feed_clicked);
    card_create(&s_diaper, s_home, diaper_clicked);
    card_create(&s_sleep, s_home, sleep_clicked);
    card_create(&s_solid_card, s_home, solid_clicked);
    layout_cards();
    build_record();

    /* 새 펌웨어를 받는 동안만 보이는 막대 */
    s_bar = lv_bar_create(s_home);
    lv_obj_set_size(s_bar, W, 10);
    lv_obj_set_pos(s_bar, 0, 0);
    lv_bar_set_range(s_bar, 0, 100);
    lv_obj_add_flag(s_bar, LV_OBJ_FLAG_HIDDEN);
}

/* 오늘 이유식 메뉴를 말풍선에 띄운다. 날이나 끼니(13시)가 바뀔 때만 조각을 다시 채운다 */
static void update_menu(time_t now)
{
    struct tm t;
    localtime_r(&now, &t);
    int key = t.tm_yday * 2 + (t.tm_hour >= 13);
    if (!net_time_synced() || key == s_menu_day) {
        return;
    }
    s_menu_day = key;
    care_menu_t menu;
    bool has = care_solid_menu(now, &menu);
    lv_span_set_text(s_menu_span[0], !has ? "" : menu.hour == 11 ? "이유식 11시  " : menu.hour == 15 ? "이유식 15시  " : "이유식  ");
    for (int i = 0; i < CARE_MENU_PARTS; i++) {
        lv_span_t *span = s_menu_span[1 + i];
        bool on = has && i < menu.count;
        lv_span_set_text(span, on ? menu.part[i].text : "");
        lv_style_set_text_color(lv_span_get_style(span), lv_color_hex(on && menu.part[i].fresh ? C_ACCENT : C_TEXT));
    }
    lv_spangroup_refresh(s_menu);
}

static void update_home(const net_status_t *net, care_state_t care)
{
    static uint32_t seen;
    care_copy_summary(&s_summary, &seen);

    care_build_view(&s_summary, time(NULL), lv_tick_get() < s_happy_until, &s_view);
    const care_view_t v = s_view;
    set_text(s_feed.hint, v.feeding ? "다 먹음" : "기록");
    set_text(s_sleep.hint, v.sleeping ? "깼어요" : "잠들었어요");

    if (net_time_synced()) {
        set_text(s_clock, v.clock);
        set_text(s_today, v.today);
    }
    update_menu(time(NULL));
    set_text(s_age, v.age);
    set_text(s_total, v.total);
    set_text(s_words, v.words);
    set_text(s_label, v.label);
    ago_line_set(&s_bubble_ago, v.prefix, v.ago, false, v.urgent);
    lv_obj_set_style_text_color(s_words, lv_color_hex(v.urgent ? C_WARN : C_ACCENT), 0);
    card_set(&s_feed, &v.feed);
    card_set(&s_diaper, &v.diaper);
    card_set(&s_sleep, &v.sleep);
    if (care_solid_shown()) {
        care_card_t solid;
        care_copy_solid(&s_solid);
        care_solid_card(&s_solid, time(NULL), &solid);
        set_text(s_solid_card.title, solid.title);
        set_text(s_solid_card.detail, solid.detail);
        count_line_set(&s_solid_card.ago, s_solid.count);
    }
    s_mood = v.mood;

    char status[64] = "";
    int progress = ota_progress();
    if (progress >= 0) {
        snprintf(status, sizeof(status), "새 펌웨어 받는 중 %d%%", progress);
        lv_obj_remove_flag(s_bar, LV_OBJ_FLAG_HIDDEN);
        lv_bar_set_value(s_bar, progress, LV_ANIM_OFF);
    } else {
        lv_obj_add_flag(s_bar, LV_OBJ_FLAG_HIDDEN);
        if (net->state != NET_CONNECTED) {
            snprintf(status, sizeof(status), net->state == NET_CONNECTING ? "와이파이 연결 중" : "와이파이 없음");
        } else if (care == CARE_OFFLINE) {
            snprintf(status, sizeof(status), "연결 안 됨");
        } else if (care != CARE_OK && care != CARE_STARTING) {
            snprintf(status, sizeof(status), "로그인 필요");
        }
    }
    set_text(s_status, status);
}

static void animate(lv_timer_t *timer)
{
    s_frame ^= 1;
    lv_image_set_src(s_sprite, albam_sprites[s_mood][s_frame]);
}

/* ---- 와이파이 고르기 ---- */

static void scan(void)
{
    lv_obj_clean(s_list);
    set_text(s_wifi_msg, "찾는 중…");
    s_waiting_scan = true;
    net_scan_start();
}

static void ap_clicked(lv_event_t *e)
{
    net_ap_t *ap = lv_event_get_user_data(e);
    lv_label_set_text(s_ssid, ap->ssid);
    lv_textarea_set_text(s_pass, "");
    set_text(s_wifi_msg, ap->open ? "비밀번호 없는 와이파이예요. [연결]을 누르세요" : "비밀번호를 넣으세요");
}

static void fill_list(int count)
{
    lv_obj_clean(s_list);
    for (int i = 0; i < count; i++) {
        lv_obj_t *b = lv_list_add_button(s_list, LV_SYMBOL_WIFI, s_aps[i].ssid);
        lv_obj_set_style_text_font(b, F.small, 0);
        lv_obj_add_event_cb(b, ap_clicked, LV_EVENT_CLICKED, &s_aps[i]);
    }
    set_text(s_wifi_msg, count ? "와이파이를 고르세요" : "찾은 와이파이가 없어요");
}

static void join(lv_event_t *e)
{
    const char *ssid = lv_label_get_text(s_ssid);
    if (ssid[0] == '\0') {
        set_text(s_wifi_msg, "먼저 와이파이를 고르세요");
        return;
    }
    net_connect(ssid, lv_textarea_get_text(s_pass));
    s_joining = true;
    set_text(s_wifi_msg, "연결 중…");
}

static void rescan_clicked(lv_event_t *e)
{
    scan();
}

static void back_home(lv_event_t *e)
{
    s_where = "home";
    lv_screen_load(s_home);
}

static void open_wifi(lv_event_t *e)
{
    s_where = "wifi";
    s_joining = false;
    lv_label_set_text(s_ssid, "");
    lv_textarea_set_text(s_pass, "");
    lv_screen_load(s_wifi);
    scan();
}

static void build_wifi(void)
{
    s_wifi = screen();

    /* 왼쪽: 찾은 와이파이 */
    s_list = lv_list_create(s_wifi);
    lv_obj_set_size(s_list, 480, 316);
    lv_obj_set_pos(s_list, 12, 12);

    /* 오른쪽: 고른 이름, 비밀번호, 버튼 */
    s_ssid = label(s_wifi, F.title, C_STRONG, "");
    lv_obj_set_pos(s_ssid, 512, 12);
    lv_obj_set_width(s_ssid, 750);
    lv_label_set_long_mode(s_ssid, LV_LABEL_LONG_MODE_DOTS);
    s_pass = textarea(s_wifi, "비밀번호", 512, 76, 750);
    s_wifi_msg = label(s_wifi, F.text, C_ACCENT, "");
    lv_obj_set_pos(s_wifi_msg, 512, 156);
    lv_obj_set_width(s_wifi_msg, 750);

    lv_obj_set_pos(button(s_wifi, "다시 찾기", rescan_clicked, 200, 68), 512, 256);
    lv_obj_set_pos(button(s_wifi, "연결", join, 200, 68), 732, 256);
    lv_obj_set_pos(button(s_wifi, "닫기", back_home, 180, 68), 1082, 256);

    /* 아래: 글자판. 체크 키는 [연결]과 같다 */
    lv_obj_t *keyboard = lv_keyboard_create(s_wifi);
    lv_obj_set_size(keyboard, W, 380);
    lv_obj_align(keyboard, LV_ALIGN_BOTTOM_MID, 0, 0);
    lv_keyboard_set_textarea(keyboard, s_pass);
    lv_obj_add_event_cb(keyboard, join, LV_EVENT_READY, NULL);
}

/* ---- 로그인 ---- */

static void login(lv_event_t *e)
{
    const char *email = lv_textarea_get_text(s_email);
    const char *password = lv_textarea_get_text(s_login_pass);
    if (!email[0] || !password[0]) {
        set_text(s_login_msg, "이메일과 비밀번호를 넣으세요");
        return;
    }
    care_login(email, password);
    s_logging_in = true;
    set_text(s_login_msg, "로그인 중…");
}

/* 누른 칸에 글자판을 붙인다 */
static void field_focused(lv_event_t *e)
{
    lv_keyboard_set_textarea(s_login_keyboard, lv_event_get_target(e));
}

/* 체크 키: 이메일 칸에서는 비밀번호 칸으로, 비밀번호 칸에서는 로그인 */
static void login_keyboard_ready(lv_event_t *e)
{
    if (lv_keyboard_get_textarea(s_login_keyboard) == s_email) {
        lv_keyboard_set_textarea(s_login_keyboard, s_login_pass);
        lv_obj_add_state(s_login_pass, LV_STATE_FOCUSED);
        lv_obj_remove_state(s_email, LV_STATE_FOCUSED);
    } else {
        login(e);
    }
}

static void open_login(void)
{
    s_where = "login";
    lv_textarea_set_text(s_login_pass, "");
    lv_screen_load(s_login);
}

static void build_login(void)
{
    s_login = screen();
    lv_obj_set_pos(label(s_login, F.title, C_STRONG, "가족 계정으로 로그인"), 28, 20);
    lv_obj_set_pos(label(s_login, F.small, C_DIM, "알밤보드 앱에 로그인하는 이메일과 비밀번호예요. 비밀번호는 보드에 남기지 않아요."), 28, 84);

    s_email = textarea(s_login, "이메일", 28, 136, 600);
    s_login_pass = textarea(s_login, "비밀번호", 648, 136, 380);
    lv_textarea_set_password_mode(s_login_pass, true);
    lv_obj_add_event_cb(s_email, field_focused, LV_EVENT_FOCUSED, NULL);
    lv_obj_add_event_cb(s_login_pass, field_focused, LV_EVENT_FOCUSED, NULL);
    lv_obj_set_pos(button(s_login, "로그인", login, 200, 68), 1052, 132);

    s_login_msg = label(s_login, F.text, C_ACCENT, "");
    lv_obj_set_pos(s_login_msg, 28, 224);
    lv_obj_set_pos(button(s_login, "와이파이", open_wifi, 200, 68), 1052, 240);

    s_login_keyboard = lv_keyboard_create(s_login);
    lv_obj_set_size(s_login_keyboard, W, 380);
    lv_obj_align(s_login_keyboard, LV_ALIGN_BOTTOM_MID, 0, 0);
    lv_keyboard_set_textarea(s_login_keyboard, s_email);
    lv_obj_add_event_cb(s_login_keyboard, login_keyboard_ready, LV_EVENT_READY, NULL);
}

/* ---- 설정 ---- */

static void logout_clicked(lv_event_t *e)
{
    care_logout();
    open_login();
}

static void update_info(const net_status_t *net)
{
    char text[700], server[280];
    const char *email = care_email();
    care_diag_t diag;
    care_diag(&diag);
    if (diag.seconds_since_error < 0) {
        snprintf(server, sizeof(server), "읽음 %d번, 못 읽은 적 없음", diag.ok);
    } else {
        snprintf(server, sizeof(server), "읽음 %d번, 못 읽음 %d번 · 마지막 %d분 전: %.120s",
                 diag.ok, diag.fails, diag.seconds_since_error / 60, diag.last_error);
    }
    char update[96];
    update_status(update, sizeof(update));
    snprintf(text, sizeof(text), "계정  %s\n와이파이  %s\n주소  %s%s%s\n서버  %s\n펌웨어  v%s · %s\n무선 업데이트 번호  %s",
             email[0] ? email : "로그인 안 됨",
             net->state == NET_CONNECTED ? net->ssid : "연결 안 됨",
             net->ip[0] ? "http://" : "—", net->ip, net->ip[0] ? "/  ·  http://albam-board.local/" : "",
             server, s_version, update, ota_code());
    set_text(s_info, text);
}

static void open_settings(lv_event_t *e)
{
    s_where = "settings";
    net_status_t net;
    net_get_status(&net);
    update_info(&net);
    lv_screen_load(s_settings);
}

/* 막대를 움직이는 동안은 밝기만 바꿔 보여 주고, 손을 떼면 저장한다. user_data: 밤 밝기인가 */
static void brightness_changed(lv_event_t *e)
{
    bool night = (bool)(intptr_t)lv_event_get_user_data(e);
    ui_brightness_set(night, lv_slider_get_value(lv_event_get_target(e)), lv_event_get_code(e) == LV_EVENT_RELEASED);
}

static void volume_changed(lv_event_t *e)
{
    ui_volume_set(lv_slider_get_value(lv_event_get_target(e)), lv_event_get_code(e) == LV_EVENT_RELEASED);
}

static void brightness_slider(const char *name, bool night, int y)
{
    lv_obj_set_pos(label(s_settings, F.text, C_TEXT, name), 28, y);
    lv_obj_t *slider = lv_slider_create(s_settings);
    lv_obj_set_pos(slider, 450, y + 10);
    lv_obj_set_size(slider, 390, 24);
    lv_slider_set_range(slider, 5, 100);
    lv_slider_set_value(slider, ui_brightness_get(night), LV_ANIM_OFF);
    lv_obj_add_event_cb(slider, brightness_changed, LV_EVENT_VALUE_CHANGED, (void *)(intptr_t)night);
    lv_obj_add_event_cb(slider, brightness_changed, LV_EVENT_RELEASED, (void *)(intptr_t)night);
}

static void dev_changed(lv_event_t *e)
{
    update_dev_set(lv_obj_has_state(lv_event_get_target(e), LV_STATE_CHECKED));
}

/* 이유식 칸: 켜면 대시보드 아래 줄이 넷이 된다 */
static void solid_changed(lv_event_t *e)
{
    care_solid_show(lv_obj_has_state(lv_event_get_target(e), LV_STATE_CHECKED));
    layout_cards();
}

static void check_update_clicked(lv_event_t *e)
{
    update_check_now();
}

static void build_settings(void)
{
    s_settings = screen();
    lv_obj_set_pos(label(s_settings, F.title, C_STRONG, "설정"), 28, 20);
    s_info = label(s_settings, F.text, C_TEXT, "");
    lv_obj_set_pos(s_info, 28, 96);
    lv_obj_set_width(s_info, W - 56);
    lv_label_set_long_mode(s_info, LV_LABEL_LONG_MODE_DOTS);
    lv_obj_set_style_text_line_space(s_info, 8, 0);

    /* 밝기: 낮과 밤을 따로. 밤에는 거실 불이 꺼져 있어 어둡게 */
    brightness_slider("낮 밝기", false, 476);
    brightness_slider("밤 밝기 (오후 8시~오전 6시)", true, 538);

    /* 소리 크기: 맨 왼쪽이면 끔. 손을 떼면 그 크기로 한 번 들려준다 */
    lv_obj_set_pos(label(s_settings, F.text, C_TEXT, "소리"), 900, 538);
    lv_obj_t *volume = lv_slider_create(s_settings);
    lv_obj_set_pos(volume, 990, 548);
    lv_obj_set_size(volume, 240, 24);
    lv_slider_set_range(volume, 0, 100);
    lv_slider_set_value(volume, ui_volume_get(), LV_ANIM_OFF);
    lv_obj_add_event_cb(volume, volume_changed, LV_EVENT_VALUE_CHANGED, NULL);
    lv_obj_add_event_cb(volume, volume_changed, LV_EVENT_RELEASED, NULL);

    /* 시험판: master 에 합치기 전 브랜치에서 빌드한 펌웨어도 받는다 */
    lv_obj_set_pos(label(s_settings, F.text, C_TEXT, "시험판 받기"), 900, 476);
    lv_obj_t *dev = lv_switch_create(s_settings);
    lv_obj_set_pos(dev, 1090, 474);
    lv_obj_set_size(dev, 90, 46);
    if (update_dev_get()) {
        lv_obj_add_state(dev, LV_STATE_CHECKED);
    }
    lv_obj_add_event_cb(dev, dev_changed, LV_EVENT_VALUE_CHANGED, NULL);

    lv_obj_set_pos(label(s_settings, F.text, C_TEXT, "이유식 칸"), 900, 28);
    lv_obj_t *solid = lv_switch_create(s_settings);
    lv_obj_set_pos(solid, 1090, 26);
    lv_obj_set_size(solid, 90, 46);
    if (care_solid_shown()) {
        lv_obj_add_state(solid, LV_STATE_CHECKED);
    }
    lv_obj_add_event_cb(solid, solid_changed, LV_EVENT_VALUE_CHANGED, NULL);

    lv_obj_set_pos(button(s_settings, "와이파이 바꾸기", open_wifi, 320, 84), 28, 616);
    lv_obj_set_pos(button(s_settings, "로그아웃", logout_clicked, 200, 84), 368, 616);
    lv_obj_set_pos(button(s_settings, "업데이트 확인", check_update_clicked, 280, 84), 588, 616);
    lv_obj_set_pos(button(s_settings, "닫기", back_home, 200, 84), 1052, 616);
}

/* ---- 오늘 기록: 대시보드에서 왼쪽으로 밀거나 [오늘 기록]을 누르면 나온다 ----
 *   오늘 기록 (11/14)                오늘 3회 · 570ml   [대시보드]
 *   06:03          수유 200ml
 *   06:05~07:50    잠 1시간 45분
 * 보기만 한다. 고치기·지우기는 폰에서. */

/* 화면은 미끄러지는 효과 없이 바로 바꾼다. 0.4.0~0.4.3 은 옆으로 미끄러지게 했는데(lv_screen_load_anim),
 * 0.4.3 에서 [대시보드]를 눌러 돌아오는 순간 화면이 멈췄다(서버에 남은 마지막 터치 자리로 확인).
 * 0.4.0 이 밤새 멈춘 것도 목록에서 1분 뒤 스스로 돌아오는 같은 길이었을 것으로 본다 */
static void open_day(lv_event_t *e)
{
    s_where = "day";
    care_want_timeline(true);
    lv_screen_load(s_day);
}

static void close_day(lv_event_t *e)
{
    s_where = "home(from day)";
    care_want_timeline(false);
    lv_screen_load(s_home);
}

/* 옆으로 밀기: 대시보드에서 왼쪽으로 → 오늘 기록, 오늘 기록에서 오른쪽으로 → 대시보드 */
static void swiped(lv_event_t *e)
{
    lv_indev_t *indev = lv_indev_active();
    lv_dir_t dir = lv_indev_get_gesture_dir(indev);
    lv_obj_t *on = lv_event_get_current_target(e);
    bool sheet_open = !lv_obj_has_flag(s_feed_sheet, LV_OBJ_FLAG_HIDDEN) || !lv_obj_has_flag(s_diaper_sheet, LV_OBJ_FLAG_HIDDEN) ||
                      !lv_obj_has_flag(s_confirm_sheet, LV_OBJ_FLAG_HIDDEN) || !lv_obj_has_flag(s_solid_sheet, LV_OBJ_FLAG_HIDDEN);
    if (on == s_home && dir == LV_DIR_LEFT && !sheet_open) {
        lv_indev_wait_release(indev);   /* 민 손가락이 칸을 누른 것으로 치지 않게 */
        open_day(NULL);
    } else if (on == s_day && dir == LV_DIR_RIGHT && lv_obj_has_flag(s_edit_sheet, LV_OBJ_FLAG_HIDDEN)) {
        lv_indev_wait_release(indev);
        close_day(NULL);
    }
}

/* ---- 기록 고치기: 오늘 기록의 줄을 누르면 열린다 ----
 *   수유 200ml
 *   시각  [-10분] [-1분]  14:32  [+1분] [+10분]
 *   끝    [-10분] [-1분]  15:10  [+1분] [+10분]      (끝이 있는 기록만)
 *   양    [-10] [-40] 200ml [+40] [+10]  (수유·이유식)   /  [소변] [대변] [둘 다] (기저귀만)
 *   [닫기]            [지우기]            [저장]
 * 웹앱의 고치는 창(late-entry.js 의 openEdit)과 같은 서버 함수(care_update_event, care_cancel_event)를 쓴다. */

static void show_edit(void)
{
    char text[160], when[24];
    time_t now = time(NULL);
    care_describe_row(&s_edit, now, when, sizeof(when), text, sizeof(text));
    set_text(s_edit_title, text);
    care_clock_on(s_edit.at, now, false, when, sizeof(when));
    set_text(s_edit_start, when);
    show(s_edit_end_row, s_edit.ended_at != 0);
    if (s_edit.ended_at) {
        care_clock_on(s_edit.ended_at, now, false, when, sizeof(when));
        set_text(s_edit_end, when);
    }
    bool feed = !strcmp(s_edit.kind, "feed"), diaper = !strcmp(s_edit.kind, "diaper"), solid = !strcmp(s_edit.kind, "solid");
    show(s_edit_amount_row, feed || solid);
    show(s_edit_diaper_row, diaper);
    /* 끝 시각 줄이 없으면 그 자리로 올린다 */
    lv_obj_set_y(s_edit_amount_row, s_edit.ended_at ? 316 : 200);
    lv_obj_set_y(s_edit_diaper_row, s_edit.ended_at ? 316 : 200);
    if (feed) {
        int scoops = care_scoops_for(s_edit.ml);
        lv_label_set_text_fmt(s_edit_amount, "%dml", s_edit.ml);
        if (scoops) {
            snprintf(text, sizeof(text), "%d스푼", scoops);
        } else {
            snprintf(text, sizeof(text), "스푼 수 아님");
        }
        set_text(s_edit_machine, text);
    } else if (solid) {
        lv_label_set_text_fmt(s_edit_amount, "%dml", s_edit.ml);
        set_text(s_edit_machine, "");
    }
    for (int type = DIAPER_PEE; type <= DIAPER_BOTH; type++) {
        lv_obj_set_style_border_color(s_edit_diaper[type], lv_color_hex(type == (int)s_edit.diaper ? C_ACCENT : C_LINE), 0);
    }
    set_text(lv_obj_get_child(s_edit_delete, 0), lv_tick_get() < s_delete_armed_until ? "한 번 더 누르면 지워요" : "지우기");
}

static void row_clicked(lv_event_t *e)
{
    int index = (int)(intptr_t)lv_event_get_user_data(e);
    if (s_busy || index < 0 || index >= s_event_count || !s_events[index].id[0]) {
        return;
    }
    ui_sound(UI_SOUND_TAP);
    s_edit = s_events[index];
    if (!strcmp(s_edit.kind, "solid")) {       /* 이유식 양은 숫자 기록 칸에 온다. 창에서는 ml 로 다룬다 */
        s_edit.ml = s_edit.has_value ? (int)(s_edit.value + 0.5) : 30;
    }
    s_delete_armed_until = 0;
    show_edit();
    show(s_edit_sheet, true);
}

/* 시각 옮기기. data: 분(±1, ±10)에 끝 시각이면 1000 을 더한 값. 미래로는 못 가고, 끝은 시작보다 앞설 수 없다 */
static void edit_time_clicked(lv_event_t *e)
{
    int data = (int)(intptr_t)lv_event_get_user_data(e);
    bool end = data > 500 || data < -500 ? true : false;
    int minutes = end ? (data > 0 ? data - 1000 : data + 1000) : data;
    time_t now = time(NULL);
    time_t *target = end ? &s_edit.ended_at : &s_edit.at;
    time_t moved = *target + minutes * 60;
    if (moved > now) {
        moved = now;
    }
    if (end && moved < s_edit.at) {
        moved = s_edit.at;
    }
    if (!end && s_edit.ended_at && moved > s_edit.ended_at) {
        moved = s_edit.ended_at;
    }
    *target = moved;
    ui_sound(UI_SOUND_TAP);
    show_edit();
}

static void edit_amount_clicked(lv_event_t *e)
{
    int step = (int)(intptr_t)lv_event_get_user_data(e);
    if (!strcmp(s_edit.kind, "solid")) {       /* 이유식은 스푼 수와 상관없이 그대로 더하고 뺀다 */
        s_edit.ml = care_clamp_solid(s_edit.ml + step);
        s_edit.value = s_edit.ml;
        s_edit.has_value = true;
    } else {
        s_edit.ml = care_clamp_amount(step == CARE_SCOOP_ML || step == -CARE_SCOOP_ML ? care_step_scoop(s_edit.ml, step) : s_edit.ml + step);
    }
    ui_sound(UI_SOUND_TAP);
    show_edit();
}

static void edit_diaper_clicked(lv_event_t *e)
{
    s_edit.diaper = (care_diaper_t)(intptr_t)lv_event_get_user_data(e);
    ui_sound(UI_SOUND_TAP);
    show_edit();
}

static void edit_save(lv_event_t *e)
{
    care_action_t action = { .kind = ACT_EDIT, .at = s_edit.at, .ended_at = s_edit.ended_at, .ml = s_edit.ml, .diaper = s_edit.diaper,
                             .of = !strcmp(s_edit.kind, "feed") ? ACT_FEED : !strcmp(s_edit.kind, "diaper") ? ACT_DIAPER
                                   : !strcmp(s_edit.kind, "sleep") ? ACT_SLEEP_START : !strcmp(s_edit.kind, "solid") ? ACT_SOLID : ACT_NONE };
    snprintf(action.id, sizeof(action.id), "%s", s_edit.id);
    record(&action);
}

/* 지우기는 되돌릴 수 없어서 두 번 눌러야 한다(3초 안에) */
static void edit_delete(lv_event_t *e)
{
    if (lv_tick_get() >= s_delete_armed_until) {
        s_delete_armed_until = lv_tick_get() + 3000;
        ui_sound(UI_SOUND_TAP);
        show_edit();
        return;
    }
    care_action_t action = { .kind = ACT_DELETE };
    snprintf(action.id, sizeof(action.id), "%s", s_edit.id);
    record(&action);
}

/* 한 줄: 이름표 + [-10분][-1분] 값 [+1분][+10분]. base 는 끝 시각 줄이면 1000 */
static lv_obj_t *time_row(lv_obj_t *parent, const char *name, int y, int base, lv_obj_t **value)
{
    lv_obj_t *row = lv_obj_create(parent);
    lv_obj_remove_style_all(row);
    lv_obj_set_pos(row, 0, y);
    lv_obj_set_size(row, 1120, 104);
    lv_obj_remove_flag(row, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_align(label(row, F.text, C_DIM, name), LV_ALIGN_LEFT_MID, 32, 0);
    big_button(row, "-10분", edit_time_clicked, (void *)(intptr_t)(base ? -10 - base : -10), 150, 0, 170, 104, false);
    big_button(row, "-1분", edit_time_clicked, (void *)(intptr_t)(base ? -1 - base : -1), 336, 0, 150, 104, false);
    big_button(row, "+1분", edit_time_clicked, (void *)(intptr_t)(base + 1), 752, 0, 150, 104, false);
    big_button(row, "+10분", edit_time_clicked, (void *)(intptr_t)(base + 10), 918, 0, 170, 104, false);
    *value = label(row, F.title, C_STRONG, "");
    lv_obj_align(*value, LV_ALIGN_CENTER, 59, 0);
    return row;
}

static void build_edit(void)
{
    lv_obj_t *p = sheet(s_day, &s_edit_sheet, 1120, 660, "기록 고치기");
    s_edit_title = label(p, F.title, C_STRONG, "");
    lv_obj_set_pos(s_edit_title, 200, 14);
    lv_obj_set_width(s_edit_title, 880);
    lv_label_set_long_mode(s_edit_title, LV_LABEL_LONG_MODE_DOTS);

    time_row(p, "시각", 84, 0, &s_edit_start);
    s_edit_end_row = time_row(p, "끝", 200, 1000, &s_edit_end);

    /* 수유량 */
    s_edit_amount_row = lv_obj_create(p);
    lv_obj_remove_style_all(s_edit_amount_row);
    lv_obj_set_pos(s_edit_amount_row, 0, 316);
    lv_obj_set_size(s_edit_amount_row, 1120, 104);
    lv_obj_remove_flag(s_edit_amount_row, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_align(label(s_edit_amount_row, F.text, C_DIM, "양"), LV_ALIGN_LEFT_MID, 32, 0);
    big_button(s_edit_amount_row, "-10", edit_amount_clicked, (void *)(intptr_t)-10, 150, 0, 150, 104, false);
    big_button(s_edit_amount_row, "-40", edit_amount_clicked, (void *)(intptr_t)-CARE_SCOOP_ML, 316, 0, 170, 104, false);
    big_button(s_edit_amount_row, "+40", edit_amount_clicked, (void *)(intptr_t)CARE_SCOOP_ML, 752, 0, 170, 104, false);
    big_button(s_edit_amount_row, "+10", edit_amount_clicked, (void *)(intptr_t)10, 938, 0, 150, 104, false);
    s_edit_amount = label(s_edit_amount_row, F.title, C_STRONG, "");
    lv_obj_align(s_edit_amount, LV_ALIGN_CENTER, 59, -18);
    s_edit_machine = label(s_edit_amount_row, F.small, C_DIM, "");
    lv_obj_align(s_edit_machine, LV_ALIGN_CENTER, 59, 26);

    /* 기저귀 종류 */
    s_edit_diaper_row = lv_obj_create(p);
    lv_obj_remove_style_all(s_edit_diaper_row);
    lv_obj_set_pos(s_edit_diaper_row, 0, 316);
    lv_obj_set_size(s_edit_diaper_row, 1120, 104);
    lv_obj_remove_flag(s_edit_diaper_row, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_align(label(s_edit_diaper_row, F.text, C_DIM, "종류"), LV_ALIGN_LEFT_MID, 32, 0);
    s_edit_diaper[DIAPER_PEE] = big_button(s_edit_diaper_row, "소변", edit_diaper_clicked, (void *)(intptr_t)DIAPER_PEE, 150, 0, 300, 104, false);
    s_edit_diaper[DIAPER_POO] = big_button(s_edit_diaper_row, "대변", edit_diaper_clicked, (void *)(intptr_t)DIAPER_POO, 469, 0, 300, 104, false);
    s_edit_diaper[DIAPER_BOTH] = big_button(s_edit_diaper_row, "둘 다", edit_diaper_clicked, (void *)(intptr_t)DIAPER_BOTH, 788, 0, 300, 104, false);

    big_button(p, "닫기", sheet_close_clicked, NULL, 32, 520, 200, 108, false);
    s_edit_delete = big_button(p, "지우기", edit_delete, NULL, 300, 520, 420, 108, false);
    lv_obj_set_style_text_color(lv_obj_get_child(s_edit_delete, 0), lv_color_hex(C_WARN), 0);
    big_button(p, "저장", edit_save, NULL, 788, 520, 300, 108, true);
}

static void update_day(void)
{
    static uint32_t seen;
    static int shown_minute = -1;

    time_t now = time(NULL);
    int got = care_copy_timeline(s_events, CARE_MAX_EVENTS, &seen);
    if (got >= 0) {
        s_event_count = got;
    }
    const int count = s_event_count;
    /* 받은 것이 바뀌었거나 분이 바뀌면 다시 그린다("자는 중 1시간 20분"이 늘어난다) */
    int minute = (int)(now / 60);
    if (got < 0 && minute == shown_minute) {
        return;
    }
    shown_minute = minute;

    struct tm t;
    char title[48];
    localtime_r(&now, &t);
    snprintf(title, sizeof(title), "오늘 기록 (%d/%d)", t.tm_mon + 1, t.tm_mday);
    set_text(s_day_title, title);
    char total[112], solid[48];
    care_solid_total(&s_solid, solid, sizeof(solid));
    snprintf(total, sizeof(total), "%s%s%s", s_view.total, solid[0] ? " · " : "", solid);
    set_text(s_day_total, total);

    int32_t scroll = lv_obj_get_scroll_y(s_day_list);
    bool at_end = lv_obj_get_scroll_bottom(s_day_list) <= 4;
    lv_obj_clean(s_day_list);
    if (count <= 0) {
        lv_obj_t *empty = label(s_day_list, F.text, C_DIM, count < 0 ? "읽는 중…" : "기록이 없어요");
        lv_obj_set_style_pad_all(empty, 24, 0);
        return;
    }
    for (int i = 0; i < count; i++) {
        char when[24], what[160];
        care_describe_row(&s_events[i], now, when, sizeof(when), what, sizeof(what));
        lv_obj_t *row = lv_obj_create(s_day_list);
        lv_obj_remove_style_all(row);
        lv_obj_set_size(row, lv_pct(100), 60);
        /* 줄을 누르면 그 기록을 고치는 창이 열린다 */
        lv_obj_set_style_bg_color(row, lv_color_hex(C_BTN), LV_STATE_PRESSED);
        lv_obj_set_style_bg_opa(row, LV_OPA_COVER, LV_STATE_PRESSED);
        lv_obj_add_event_cb(row, row_clicked, LV_EVENT_CLICKED, (void *)(intptr_t)i);
        lv_obj_set_style_border_color(row, lv_color_hex(C_LINE), 0);
        lv_obj_set_style_border_width(row, 1, 0);
        lv_obj_set_style_border_side(row, LV_BORDER_SIDE_BOTTOM, 0);
        lv_obj_align(label(row, F.text, C_DIM, when), LV_ALIGN_LEFT_MID, 24, 0);
        lv_obj_t *text = label(row, F.text, C_STRONG, what);
        lv_obj_align(text, LV_ALIGN_LEFT_MID, 300, 0);
        lv_obj_set_width(text, 900);
        lv_label_set_long_mode(text, LV_LABEL_LONG_MODE_DOTS);
    }
    /* 맨 아래(가장 최근)를 보고 있었으면 계속 맨 아래를 보여 준다 */
    lv_obj_update_layout(s_day_list);
    if (at_end) {
        lv_obj_scroll_to_y(s_day_list, LV_COORD_MAX, LV_ANIM_OFF);
    } else {
        lv_obj_scroll_to_y(s_day_list, scroll, LV_ANIM_OFF);
    }
}

static void build_day(void)
{
    s_day = screen();
    lv_obj_add_event_cb(s_day, swiped, LV_EVENT_GESTURE, NULL);
    s_day_title = label(s_day, F.title, C_STRONG, "오늘 기록");
    lv_obj_set_pos(s_day_title, 28, 20);
    s_day_total = label(s_day, F.text, C_TEXT, "");
    lv_obj_align(s_day_total, LV_ALIGN_TOP_RIGHT, -260, 30);
    s_day_msg = label(s_day, F.text, C_ACCENT, "");          /* "고쳤어요", "지웠어요" */
    lv_obj_set_pos(s_day_msg, 420, 30);
    lv_obj_t *back = button(s_day, "대시보드", close_day, 210, 64);
    lv_obj_align(back, LV_ALIGN_TOP_RIGHT, -24, 16);

    s_day_list = panel(s_day, 28, 100, W - 56, H - 120);
    lv_obj_add_flag(s_day_list, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_scroll_dir(s_day_list, LV_DIR_VER);
    lv_obj_set_flex_flow(s_day_list, LV_FLEX_FLOW_COLUMN);
    lv_obj_remove_flag(s_day_list, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_flag(s_day_list, LV_OBJ_FLAG_GESTURE_BUBBLE);
    build_edit();
}

/* ---- 새 펌웨어 받는 중 ---- */

static void build_updating(void)
{
    s_updating = lv_obj_create(NULL);
    lv_obj_set_style_bg_color(s_updating, lv_color_hex(0x000000), 0);
    lv_obj_remove_flag(s_updating, LV_OBJ_FLAG_SCROLLABLE);
    s_updating_text = label(s_updating, F.text, C_DIM, "");
    lv_obj_align(s_updating_text, LV_ALIGN_CENTER, 0, -30);
    s_updating_bar = lv_bar_create(s_updating);
    lv_obj_set_size(s_updating_bar, 600, 12);
    lv_obj_align(s_updating_bar, LV_ALIGN_CENTER, 0, 20);
    lv_bar_set_range(s_updating_bar, 0, 100);
}

/* ---- 터치가 들어오는지 보기(/info 에 나온다) ---- */

static int s_presses;
static lv_point_t s_last_press;

static void pressed(lv_event_t *e)
{
    ui_brightness_wake();
    s_presses++;
    lv_indev_get_point(lv_event_get_target(e), &s_last_press);
}

void ui_touch_diag(int *presses, int *x, int *y)
{
    *presses = s_presses;
    *x = s_last_press.x;
    *y = s_last_press.y;
}

/* ---- 1초마다: 화면 고치기, 화면 옮기기 ---- */

static volatile uint32_t s_ticks;

/* 화면이 멈췄을 때 무엇을 하다 멈췄는지 남기려고, 마지막으로 연 화면을 적어 둔다 */
const char *ui_where(void)
{
    return s_where;
}

/* 화면이 살아 있으면 1초마다 는다. main.c 가 이 값이 멈췄는지 지켜본다 */
uint32_t ui_ticks(void)
{
    return s_ticks;
}

static void tick(lv_timer_t *timer)
{
    s_ticks++;
    net_status_t net;
    net_get_status(&net);
    care_state_t care = care_state();
    lv_obj_t *now = lv_screen_active();
    ui_brightness_refresh();

    update_home(&net, care);
    if (now == s_settings) {
        update_info(&net);
    }
    if (now == s_day) {
        update_day();
        if (!lv_obj_has_flag(s_edit_sheet, LV_OBJ_FLAG_HIDDEN)) {
            show_edit();     /* [지우기] 글이 3초 뒤 원래대로 돌아온다 */
        }
        if (lv_display_get_inactive_time(NULL) > DAY_IDLE_MS) {
            close_sheets();
            close_day(NULL);
        }
    }

    /* 새 펌웨어를 받는 동안에는 까만 화면에 진행 막대만 보여 준다.
     * 받는 동안 화면 신호가 끊겨 번쩍이는데, 그릴 것이 거의 없으면 덜 보이기를 기대한 것이다 */
    int progress = ota_progress();
    if (progress >= 0) {
        char text[48];
        snprintf(text, sizeof(text), "새 펌웨어 받는 중 %d%%", progress);
        set_text(s_updating_text, text);
        if (lv_bar_get_value(s_updating_bar) != progress) {
            lv_bar_set_value(s_updating_bar, progress, LV_ANIM_OFF);
        }
        if (now != s_updating) {
            lv_screen_load(s_updating);
        }
        return;
    }
    if (now == s_updating) {   /* 받다가 끊겼다 */
        lv_screen_load(s_home);
        return;
    }

    if (s_waiting_scan) {
        int count = net_scan_results(s_aps, MAX_APS);
        if (count >= 0) {
            s_waiting_scan = false;
            fill_list(count);
        }
    }
    if (s_joining && net.state == NET_CONNECTED) {
        s_joining = false;
        lv_screen_load(s_home);
    } else if (s_joining && net.state == NET_FAILED) {
        s_joining = false;
        set_text(s_wifi_msg, "연결하지 못했어요. 비밀번호를 확인하세요");
    }

    /* 로그인이 필요하면 대시보드 대신 로그인 화면 */
    bool need_login = care == CARE_NEED_LOGIN || care == CARE_LOGIN_FAILED || care == CARE_NOT_FAMILY || care == CARE_LOGIN_OFFLINE;
    if (s_logging_in && care != CARE_LOGGING_IN) {
        s_logging_in = false;
        if (care == CARE_LOGIN_FAILED) {
            set_text(s_login_msg, "이메일이나 비밀번호가 달라요");
        } else if (care == CARE_NOT_FAMILY) {
            set_text(s_login_msg, "이 계정은 가족 명단에 없어요");
        } else if (care == CARE_LOGIN_OFFLINE) {
            set_text(s_login_msg, "서버에 연결하지 못했어요. 잠시 뒤 다시 해 보세요");
        } else if (!need_login) {
            set_text(s_login_msg, "");
            lv_screen_load(s_home);
        }
    }
    if (need_login && lv_screen_active() == s_home && net.state == NET_CONNECTED) {
        if (care == CARE_NOT_FAMILY) {
            set_text(s_login_msg, "이 계정은 가족 명단에 없어요");
        }
        open_login();
    }
}

void ui_build(const ui_fonts_t *fonts, const char *version)
{
    F = *fonts;
    s_version = version;

    /* 어두운 바탕. 글자판의 글자·그림 글자는 LVGL 기본 글꼴(28)로 */
    lv_display_t *display = lv_display_get_default();
    lv_display_set_theme(display, lv_theme_default_init(display, lv_color_hex(C_ACCENT), lv_color_hex(C_DIM), true, &lv_font_montserrat_28));

    build_home();
    build_settings();
    build_wifi();
    build_login();
    build_updating();
    build_day();
    lv_screen_load(s_home);

    net_status_t net;
    net_get_status(&net);
    if (net.state == NET_NO_WIFI) {
        open_wifi(NULL);
    }
    for (lv_indev_t *indev = lv_indev_get_next(NULL); indev; indev = lv_indev_get_next(indev)) {
        lv_indev_add_event_cb(indev, pressed, LV_EVENT_PRESSED, NULL);
    }
    lv_timer_create(tick, 1000, NULL);
    lv_timer_create(animate, FRAME_MS, NULL);
    lv_timer_create(poll_record, 200, NULL);
    tick(NULL);
}
