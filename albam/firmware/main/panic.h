#pragma once
#include <stddef.h>

/* 펌웨어가 죽을 때(panic) 남긴 쪽지를 켜질 때 읽어 저장해 둔다. store_init 다음에 한 번 부른다 */
void panic_note_load(void);

/* 죽은 횟수와 마지막으로 죽은 자리(없으면 빈 글). /info 와 서버 기록에 들어간다 */
int panic_count(void);
void panic_last(char *out, size_t len);
