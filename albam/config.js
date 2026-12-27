// 알밤보드 거실 화면 설정.
// supabaseUrl·supabaseAnonKey 는 Supabase 대시보드 > Project Settings > API 에 있다(프로젝트 baby_archive_AlbamWiki).
// anon key 는 공개돼도 되는 값이다(가족만 읽고 쓰게 하는 건 RLS가 맡는다). service_role 키는 절대 넣지 않는다.
window.ALBAM_CONFIG = {
  supabaseUrl: 'https://dkeiwryjvussejrevigh.supabase.co',
  supabaseAnonKey: 'sb_publishable_87W4Yg7J_a7vb9XnoSp4OA_OrX5krqY', // publishable(공개) 키

  // ── 화면 동작 (아직 정할 것의 임시값) ──
  nightStartHour: 21,        // 밤 화면 시작
  nightEndHour: 6,           // 밤 화면 끝
  nightWakeSeconds: 30,      // 밤에 터치하면 밝아져 있는 시간
  undoSeconds: 6,            // 저장 직후 [취소] 버튼이 떠 있는 시간
  voiceConfirmSeconds: 4,    // 음성 확인 화면에서 자동 저장까지
  pollSeconds: 20,           // 다른 기기 기록을 다시 읽는 주기
  shiftMinutes: 3,           // 번인 대비로 화면을 옮기는 주기
  // 대시보드 말풍선·표정: 지난 시간 ÷ 기준 시간이 가장 크고 1 이상인 항목 하나가 '급한 항목'(빨강)
  hungryMinutes: 'auto',     // 마지막 수유 후 이만큼(분) 지나면 "배고파요…". 숫자로 적으면 그 값.
                             //   'auto' = 최근 14일 수유 간격 중 마지막 수유와 같은 시간대(아래 feedPeriods)에서 시작한 간격의
                             //   25% 값(4번 중 3번은 이보다 늦게 먹음), 10분 단위. 그 시간대 기록이 6개 미만이면 전체, 전체 10개 미만이면 180
  feedPeriods: [             // 마지막 수유 시각(시)으로 나누는 시간대. 저녁 수유 뒤에는 길게 자서 간격이 훨씬 길다
    { from: 6, to: 18, label: '낮' },
    { from: 18, to: 24, label: '저녁' },
    { from: 0, to: 6, label: '새벽' },
  ],
  diaperMinutes: 180,        // 마지막 기저귀 후 이만큼 지나면 "기저귀 봐 주세요…"
  awakeMinutes: 120,         // 깬 뒤 이만큼 지나면 "졸려요…"
  defaultAmounts: [200, 240, 280], // 수유량 빠른 선택을 아직 못 받았을 때(평소엔 화면의 '수유량 설정' 값). 5·6·7스푼

  // 분유·타는 법: 수유량은 '완성량'으로 기록하고, 화면에 스푼 수를 같이 보여 준다.
  // 앱솔루트(2026-12~): 통에 적힌 기준이 [1스푼 + 물 = 40ml]. 스푼으로 손으로 탄다(byScoop: 한 칸 = 1스푼 = 완성량 40ml)
  // → 4스푼 = 160ml, 5스푼 = 200ml, 6스푼 = 240ml, 7스푼 = 280ml
  // 전에는 압타밀 + 브레짜: formula { name: '압타밀', waterMlPerScoop: 30, mlPerScoop: 100 / 3, roundMl: 10 },
  //                         machine { name: '브레짜', minWaterMl: 60, maxWaterMl: 300, stepWaterMl: 30 }
  // 완성량은 10ml 단위로 반올림해 기록한다(roundMl)
  formula: { name: '앱솔루트', waterMlPerScoop: 40, mlPerScoop: 40, roundMl: 10 },
  machine: { name: '스푼', minWaterMl: 40, maxWaterMl: 320, stepWaterMl: 40, byScoop: true },
  dailyReloadHour: 4,        // 24시간 켜 둘 때 하루 한 번 새로 고침하는 시각
  statsDays: 7,              // 통계 쪽에 보여 줄 날 수(오늘 포함)
  upcomingNoticeDays: 2,     // 다가오는 일정(예방접종 예약)을 며칠 전부터 띄울지. 2 = 이틀 전부터(D-2 · 내일 · 오늘)
  statsIdleSeconds: 60,      // 타임라인·통계 쪽에서 이만큼 안 만지면 대시보드로 돌아옴(시계 쪽은 그대로)
  theme: 'auto',             // 'auto' 해 뜬 동안 밝은 화면, 해 지면 어두운 화면 / 'light' / 'dark'
  location: { lat: 37.5665, lon: 126.978 },  // 해 뜨고 지는 시각을 셀 곳(서울)
};
