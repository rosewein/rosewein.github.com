/* 펌웨어가 죽은 자리를 남긴다.
 *
 * 2026-12 에 며칠에 한 번씩, 흔히 몇 분 사이를 두고 두 번 잇달아 죽어서 다시 켜졌는데(/info 의 reset_reason 4),
 * 까닭 번호 말고는 남는 것이 없어 어디서 죽는지 알 수 없었다. 죽은 내용을 플래시에 통째로 남기는 길(core dump)은
 * 칸 나눔(partitions.csv)을 바꿔야 해서 무선으로는 못 넣는다. 그래서:
 *   - 죽는 순간 IDF 의 panic 처리 함수 앞에 끼어들어(-Wl,--wrap=esp_panic_handler) 까닭, 멈춘 주소,
 *     그 작업의 스택에 쌓인 코드 주소를 다시 켜져도 지워지지 않는 메모리(RTC)에 적는다
 *   - 다시 켜지면 그 쪽지를 글로 바꿔 NVS 에 옮긴다. /info 의 panic 과 서버(care_device_log)에 나온다
 * 주소는 화면 멈춤 기록과 같이 릴리스의 map-<커밋>.txt.gz 로 함수 이름을 찾는다.
 * 전원이 끊기면 쪽지는 사라진다(스스로 다시 켜진 때만 남는다). */
#include "panic.h"
#include "store.h"
#include "ui.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_app_desc.h"
#include "esp_attr.h"
#include "esp_heap_caps.h"
#include "esp_memory_utils.h"
#include "esp_timer.h"
#include "esp_private/panic_internal.h"
#include "riscv/rvruntime-frames.h"

#define NOTE_MAGIC 0x616c6250u
#define NOTE_STACK 32            /* 스택에서 건질 코드 주소 수 */
#define NOTE_SCAN_WORDS 1024     /* 스택을 이만큼(4KB)까지만 훑는다 */

typedef struct {
    uint32_t magic;
    uint32_t uptime_s, exception, core;
    uint32_t mcause, mepc, ra, sp, mtval;
    uint32_t heap_internal, heap_internal_min;
    uint32_t stack_count;
    uint32_t stack[NOTE_STACK];
    char version[32];
    char task[16];
    char ui_at[24];
    char reason[48];
    char detail[120];
} panic_note_t;

static RTC_NOINIT_ATTR panic_note_t s_note;

/* 죽는 중에 부른다: 라이브러리 함수에 기대지 않고 한 글자씩 옮긴다 */
static void copy_text(char *out, size_t len, const char *text)
{
    size_t n = 0;
    if (text && (esp_ptr_in_drom(text) || esp_ptr_in_dram(text) || esp_ptr_external_ram(text))) {
        for (; n < len - 1 && text[n]; n++) {
            out[n] = text[n];
        }
    }
    out[n] = '\0';
}

static bool readable(const void *p)
{
    return esp_ptr_in_dram(p) || esp_ptr_external_ram(p);
}

/* 링커가 정해 주는 코드 구간의 처음과 끝 */
extern char _text_start, _text_end, _iram_text_start, _iram_text_end;

static bool is_code(uint32_t v)
{
    return (v >= (uint32_t)&_text_start && v < (uint32_t)&_text_end) ||
           (v >= (uint32_t)&_iram_text_start && v < (uint32_t)&_iram_text_end);
}

void __real_esp_panic_handler(panic_info_t *info);

/* 죽을 때 IDF 가 부르는 함수 앞에 끼어든다. 여기서 또 죽으면 안 되므로 읽기만 하고, 잠금을 잡는 것은 부르지 않는다 */
void __wrap_esp_panic_handler(panic_info_t *info)
{
    static bool noted;
    if (!noted && info) {
        noted = true;
        panic_note_t *n = &s_note;
        n->magic = 0;
        n->uptime_s = (uint32_t)(esp_timer_get_time() / 1000000);
        n->exception = g_panic_abort ? PANIC_EXCEPTION_ABORT : info->exception;
        n->core = info->core;
        n->heap_internal = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
        n->heap_internal_min = heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL);
        copy_text(n->version, sizeof(n->version), esp_app_get_description()->version);
        copy_text(n->reason, sizeof(n->reason), g_panic_abort ? "abort" : info->reason);
        copy_text(n->detail, sizeof(n->detail), g_panic_abort ? g_panic_abort_details : info->description);
        copy_text(n->ui_at, sizeof(n->ui_at), ui_where());
        TaskHandle_t task = xTaskGetCurrentTaskHandleForCore(info->core);
        copy_text(n->task, sizeof(n->task), task ? pcTaskGetName(task) : "?");

        n->mcause = n->mepc = n->ra = n->sp = n->mtval = 0;
        n->stack_count = 0;
        const RvExcFrame *frame = info->frame;
        if (frame && readable(frame)) {
            n->mcause = frame->mcause;
            n->mepc = frame->mepc;
            n->ra = frame->ra;
            n->sp = frame->sp;
            n->mtval = frame->mtval;
            /* 스택에서 코드 주소만 고른다: 링커가 알려 주는 코드 구간(플래시의 코드, 램의 코드) 안의 값.
             * 0.7.1 은 플래시 전체(0x40000000~)를 봐서 글자·표 같은 값의 주소가 많이 섞였다 */
            const uint32_t *word = (const uint32_t *)(frame->sp & ~3u);
            uint32_t last = 0;
            for (int seen = 0; seen < NOTE_SCAN_WORDS && n->stack_count < NOTE_STACK && readable(word); word++, seen++) {
                uint32_t v = *word;
                if (is_code(v) && v != last) {
                    n->stack[n->stack_count++] = v;
                    last = v;
                }
            }
        }
        n->magic = NOTE_MAGIC;
    }
    __real_esp_panic_handler(info);
}

/* JSON 과 표에 그대로 들어가도 되게 글자를 고른다 */
static void clean(char *text, size_t len)
{
    text[len - 1] = '\0';
    for (char *p = text; *p; p++) {
        if (*p == '"' || *p == '\\' || (unsigned char)*p < 0x20 || (unsigned char)*p > 0x7e) {
            *p = ' ';
        }
    }
}

void panic_note_load(void)
{
    panic_note_t *n = &s_note;
    if (n->magic != NOTE_MAGIC) {
        return;
    }
    n->magic = 0;
    clean(n->version, sizeof(n->version));
    clean(n->task, sizeof(n->task));
    clean(n->ui_at, sizeof(n->ui_at));
    clean(n->reason, sizeof(n->reason));
    clean(n->detail, sizeof(n->detail));
    static char text[760];
    int len = snprintf(text, sizeof(text),
                       "v%s uptime %us core %u task %s at %s: %s. %s | exc %u mcause %08x mepc %08x ra %08x sp %08x mtval %08x"
                       " heap %u min %u | stack",
                       n->version, (unsigned)n->uptime_s, (unsigned)n->core, n->task, n->ui_at, n->reason, n->detail,
                       (unsigned)n->exception, (unsigned)n->mcause, (unsigned)n->mepc, (unsigned)n->ra, (unsigned)n->sp,
                       (unsigned)n->mtval, (unsigned)n->heap_internal, (unsigned)n->heap_internal_min);
    uint32_t count = n->stack_count < NOTE_STACK ? n->stack_count : NOTE_STACK;
    for (uint32_t i = 0; i < count && len > 0 && len < (int)sizeof(text) - 10; i++) {
        len += snprintf(text + len, sizeof(text) - len, " %08x", (unsigned)n->stack[i]);
    }
    char number[16];
    snprintf(number, sizeof(number), "%d", panic_count() + 1);
    store_set("panics", number);
    store_set("panic_info", text);
}

int panic_count(void)
{
    char text[16];
    return store_get("panics", text, sizeof(text)) ? atoi(text) : 0;
}

void panic_last(char *out, size_t len)
{
    store_get("panic_info", out, len);
}
