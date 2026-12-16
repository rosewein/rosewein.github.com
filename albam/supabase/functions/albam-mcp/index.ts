// 알밤보드 Edge Function albam-mcp: Claude 커넥터(MCP 서버)
//
// Claude 가 이지·준희의 알밤보드 로그인(OAuth)으로 받은 토큰을 들고 부른다.
//   1. 토큰이 없으면 401 + 'resource_metadata' 주소를 돌려준다. Claude 는 그 주소에서 로그인 서버(Supabase Auth)를 찾는다.
//   2. 토큰은 Supabase Auth 로 확인하고, 허용한 앱(디비 care_agent_config 의 client_id 줄들: Claude, Meta …)이 받은 토큰인지
//      디비의 care_agent_whoami() 로 본다. 앱을 더하거나 끊을 때는 그 표만 고치면 되고 이 서버는 다시 올리지 않아도 된다.
//   3. 동작은 디비의 care_agent_* 함수만 부른다. 그 함수가 사람별 단계(읽기/쓰기/지우기)를 다시 확인한다.
// 올릴 때 verify_jwt 는 끈다(토큰 없는 첫 요청에 우리가 직접 401 을 돌려줘야 해서). 토큰 확인은 아래 verify() 가 한다.
// (예전 비밀값 ALBAM_CLIENT_ID 는 더 쓰지 않는다)

import { McpServer } from 'npm:@modelcontextprotocol/sdk@1.32.2/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from 'npm:@modelcontextprotocol/sdk@1.32.2/server/webStandardStreamableHttp.js';
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { z } from 'npm:zod@4';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const API_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const FN = 'albam-mcp';
const PUBLIC_BASE = (Deno.env.get('ALBAM_PUBLIC_URL') ?? SUPABASE_URL).replace(/\/$/, '');
const MCP_URL = `${PUBLIC_BASE}/functions/v1/${FN}`;            // Claude 에 넣는 주소와 글자까지 같아야 한다
const PRM_URL = `${MCP_URL}/.well-known/oauth-protected-resource`;
const ISSUER = `${SUPABASE_URL.replace(/\/$/, '')}/auth/v1`;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, mcp-session-id, mcp-protocol-version, last-event-id',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Expose-Headers': 'mcp-session-id, www-authenticate',
};

function unauthorized(error?: string) {
  const extra = error ? `, error="${error}"` : '';
  return new Response(JSON.stringify({ error: error ?? 'unauthorized' }), {
    status: 401,
    headers: { ...CORS, 'Content-Type': 'application/json', 'WWW-Authenticate': `Bearer resource_metadata="${PRM_URL}"${extra}` },
  });
}

function forbidden() {
  return new Response(JSON.stringify({ error: 'wrong_client' }), { status: 403, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

async function verify(token: string): Promise<{ ok: true; db: SupabaseClient } | { ok: false; res: Response }> {
  const auth = createClient(SUPABASE_URL, API_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await auth.auth.getClaims(token);
  if (error || !data?.claims?.sub) return { ok: false, res: unauthorized('invalid_token') };
  if (!data.claims.client_id) return { ok: false, res: forbidden() };   // 보드 평소 로그인 토큰은 받지 않는다
  // 이 사람 토큰으로 디비를 부른다: 디비 함수 안에서 auth.uid() 가 이지·준희가 되고 client_id 도 확인된다
  const db = createClient(SUPABASE_URL, API_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const who = await db.rpc('care_agent_whoami');
  if (who.error || !who.data) return { ok: false, res: forbidden() };   // 허용한 앱·사람이 아님
  return { ok: true, db };
}

const MESSAGES: Record<string, string> = {
  not_agent: '이 계정이나 앱은 알밤보드 연결이 허용되어 있지 않아요.',
  need_write: '이 계정은 알밤보드를 읽기만 할 수 있어요. 할 일을 넣거나 완료하려면 쓰기 단계가 필요해요.',
  need_delete: '이 계정은 할 일을 지울 수 없어요.',
  bad_todo: '할 일 내용이 맞지 않아요. 제목은 1~60자이고, 반복 설정이 올바른지 확인해 주세요.',
  no_id_on_add: '새 할 일을 넣을 때는 id 를 주지 않아요.',
  bad_goods: '집안 물건 내용이 맞지 않아요. 이름은 1~40자, 분류는 10자까지, 수는 0~5000, 날짜는 오늘까지, 상품 주소는 http 로 시작해야 해요.',
};

function text(value: unknown, isError = false) {
  return { content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }], isError };
}

async function call(db: SupabaseClient, fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    const key = Object.keys(MESSAGES).find((k) => error.message?.includes(k));
    console.error(fn, error.code, error.message);
    return text(key ? MESSAGES[key] : `알밤보드 디비 오류: ${error.message}`, true);
  }
  return text(data);
}

type AddArgs = {
  title: string; due_date?: string; note?: string; repeat?: 'daily' | 'weekly' | 'every' | 'monthly';
  repeat_days?: number[]; repeat_every?: number; force?: boolean; after_title?: string;
};
type UpdateArgs = {
  id: string; title?: string; due_date?: string | null; note?: string | null;
  repeat?: 'daily' | 'weekly' | 'every' | 'monthly' | null;
  repeat_days?: number[]; repeat_every?: number; force?: boolean; after_title?: string | null;
};

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
// 끝낸 때: 시간대가 붙은 ISO 시각만 받는다(예: 2026-12-12T15:00:00+09:00)
const doneAt = z.string().datetime({ offset: true }).describe('끝낸 때(ISO, 시간대 포함. 예: 2026-12-12T15:00:00+09:00). 미래나 30일보다 옛날은 안 됨. 비우면 지금');
const DONE_STATUS = '결과 status: done(완료, 반복이면 due_date 가 다음 기한), already(이미 끝낸 기록이 있음), ' +
  'future_time(미래 시각이라 남기지 않음 — 사용자에게 때를 다시 묻는다), too_old(30일보다 옛날이라 남기지 않음), not_found. ' +
  'next 는 이번 완료로 차례가 온 다음 단계들의 제목이다(있으면 사용자에게 "다음 차례: …"라고 알려 준다).';
// 이어지는 할 일(supabase/043): 앞 할 일을 끝내면 이 일의 차례가 온다
const AFTER_STATUS = 'after_not_found(그 제목의 앞 할 일이 없음 — 사용자에게 다시 묻는다), after_ambiguous(그 제목의 할 일이 여럿 — 어느 것인지 묻는다)';
const afterTitle = '앞 할 일의 제목. 그 일을 끝내면 이 일의 차례가 온다(예: 아기 빨래 → 건조기/널기). 주면 날짜·반복은 무시된다';

function buildServer(db: SupabaseClient) {
  const server = new McpServer(
    { name: 'albam-board', version: '0.6.0' },
    {
      instructions:
        '알밤보드는 이지·준희 가족의 할 일 보드이자 집안 물건 재고 장부다. 날짜는 한국 시간(Asia/Seoul) 기준이다. ' +
        '할 일을 넣기 전에 사용자가 말한 그대로의 짧은 제목을 쓴다(예: "분유 사기"). ' +
        '완료·취소·고치기는 먼저 albam_find_todos 로 id 를 찾고, 후보가 둘 이상이면 사용자에게 어느 것인지 묻는다. ' +
        '"이미 샀다", "젖병 설거지 완료"처럼 끝난 일을 말하면 albam_log_done 으로 남긴다(같은 이름의 열린 할 일이 있으면 그것을 완료하고, 없으면 끝낸 일로 새로 남긴다). 수량 등은 메모에 적는다. ' +
        '"아까 3시에 했어"처럼 끝낸 때를 말하면 done_at 에 한국 시간(+09:00)으로 넣는다. 미래 시각은 넣지 않는다. 때를 말하지 않으면 비워 둔다(지금). ' +
        '이름·날짜·메모·반복을 바꿔 달라고 하면 지우고 새로 넣지 말고 albam_update_todo 로 고친다. ' +
        '"빨래 끝나면 건조기"처럼 어떤 일을 끝낸 뒤에 할 일은 after_title 로 앞 할 일에 잇는다. 그런 다음 단계는 앞 할 일을 끝내야 오늘 할 일에 뜨고, ' +
        '완료 결과의 next 에 차례가 온 다음 단계가 나온다. ' +
        '집안 물건(화장지·세제·쌀·달걀처럼 사 두고 쓰는 것): "오늘 화장지 30롤을 코스트코에서 22490원에 샀어", "쌀 다 먹었어", "달걀 8알 먹었어", "물티슈 세어 보니 3팩이야"는 ' +
        '할 일이 아니라 albam_goods_record 로 남긴다. 먼저 albam_goods 로 있는 물건의 이름과 세는 말(unit)을 보고 그 이름·그 단위로 넣는다. ' +
        '묶음 상품은 낱개 수로 바꾼다(30롤 한 묶음 → qty 30, 750ml 4개 → 단위가 L 이면 3). 수량을 모르면 지어내지 말고 묻는다. ' +
        '"다 썼어"는 그 물건의 남은 수(qty)만큼 use 로 넣거나, 새것이 남아 있으면 다 쓴 한 묶음만큼만 넣는다. 헷갈리면 묻는다.',
    },
  );

  server.registerTool('albam_today', {
    title: '오늘 할 일과 일정',
    description: '오늘(또는 며칠 뒤까지)의 알밤보드 할 일과 일정(병원·예방접종·가족 일정 등)을 본다. 날짜가 지난 할 일도 함께 나온다. 앞 할 일에 이어진 다음 단계는 차례가 온 것만 나온다.',
    inputSchema: { days: z.number().int().min(1).max(7).optional().describe('오늘부터 며칠까지 볼지. 기본 1(오늘만)') },
    annotations: { readOnlyHint: true },
  }, async ({ days }: { days?: number }) => call(db, 'care_agent_today', { p_days: days ?? 1 }));

  server.registerTool('albam_list_todos', {
    title: '할 일 전체 목록',
    description: '알밤보드의 할 일 전체 목록을 본다(지운 것 제외, 끝낸 일회성 할 일은 7일까지 보임).',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => call(db, 'care_agent_list_todos', {}));

  server.registerTool('albam_find_todos', {
    title: '할 일 찾기',
    description: '제목 일부로 할 일을 찾는다(띄어쓰기·대소문자 무시, 최근 30일 안에 끝낸 것까지, 10개까지). 완료·취소·고치기 전에 id 를 고를 때 쓴다.',
    inputSchema: { query: z.string().min(1).max(60).describe('찾을 말. 예: 분유') },
    annotations: { readOnlyHint: true },
  }, async ({ query }: { query: string }) => call(db, 'care_agent_find_todos', { p_query: query }));

  server.registerTool('albam_add_todo', {
    title: '할 일 넣기',
    description:
      '알밤보드에 할 일을 하나 넣는다. 결과 status: saved(넣음), duplicate(같은 제목의 열린 할 일이 이미 있음 — 사용자에게 확인한 뒤에만 force:true 로 다시 부른다), ' +
      'past_date(지난 날짜라 넣지 않음 — 사용자에게 날짜를 다시 묻는다), ' + AFTER_STATUS + '.',
    inputSchema: {
      title: z.string().min(1).max(60).describe('짧은 제목. 예: 분유 사기'),
      due_date: dateStr.optional().describe('할 날짜(YYYY-MM-DD, 한국 시간). 없으면 날짜 없는 할 일'),
      note: z.string().max(200).optional().describe('메모. 예: 3통'),
      repeat: z.enum(['daily', 'weekly', 'every', 'monthly']).optional().describe('반복: 매일/매주/며칠마다/매달'),
      repeat_days: z.array(z.number().int().min(0).max(31)).optional().describe('weekly 면 요일(0=일~6=토), monthly 면 날짜 하나'),
      repeat_every: z.number().int().min(2).max(365).optional().describe('every 일 때 며칠마다'),
      force: z.boolean().optional().describe('duplicate 가 나온 뒤 사용자가 그래도 넣으라고 했을 때만 true'),
      after_title: z.string().min(1).max(60).optional().describe(afterTitle),
    },
  }, async (args: AddArgs) => {
    const p: Record<string, unknown> = { title: args.title };
    for (const k of ['due_date', 'note', 'repeat', 'repeat_days', 'repeat_every', 'force', 'after_title'] as const) {
      if (args[k] !== undefined) p[k] = args[k];
    }
    return call(db, 'care_agent_add_todo', { p });
  });

  server.registerTool('albam_update_todo', {
    title: '할 일 고치기',
    description:
      'id 로 할 일의 제목·메모·날짜·반복을 고친다. 보낸 칸만 바뀌고 나머지는 그대로다. note·due_date·repeat 에 null 을 보내면 그 칸을 비운다. ' +
      '먼저 albam_find_todos 로 id 를 찾는다. 결과 status: updated(고침), not_found(그 id 의 할 일이 없음), ' +
      'duplicate(다른 열린 할 일과 제목이 같음 — 사용자에게 확인한 뒤에만 force:true 로 다시 부른다), past_date(지난 날짜라 고치지 않음), ' +
      AFTER_STATUS + ', after_loop(앞 할 일을 따라가면 다시 이 일이 나와 고리가 됨).',
    inputSchema: {
      id: z.string().uuid(),
      title: z.string().min(1).max(60).optional().describe('새 제목. 예: 앱솔루트 명작 2단계 구입'),
      due_date: dateStr.nullable().optional().describe('새 날짜(YYYY-MM-DD). null 이면 날짜를 뺀다'),
      note: z.string().max(200).nullable().optional().describe('새 메모. null 이면 메모를 지운다'),
      repeat: z.enum(['daily', 'weekly', 'every', 'monthly']).nullable().optional().describe('새 반복. null 이면 반복을 끈다'),
      repeat_days: z.array(z.number().int().min(0).max(31)).optional().describe('weekly 면 요일(0=일~6=토), monthly 면 날짜 하나'),
      repeat_every: z.number().int().min(2).max(365).optional().describe('every 일 때 며칠마다'),
      force: z.boolean().optional().describe('duplicate 가 나온 뒤 사용자가 그래도 고치라고 했을 때만 true'),
      after_title: z.string().max(60).nullable().optional().describe(afterTitle + '. null 이면 앞 할 일에서 떼어 따로 하는 일로 만든다'),
    },
    annotations: { idempotentHint: true },
  }, async (args: UpdateArgs) => {
    const p: Record<string, unknown> = {};
    for (const k of ['title', 'due_date', 'note', 'repeat', 'repeat_days', 'repeat_every', 'force', 'after_title'] as const) {
      if (args[k] !== undefined) p[k] = args[k];
    }
    if (Object.keys(p).filter((k) => k !== 'force').length === 0) return text('고칠 칸(제목·날짜·메모·반복·앞 할 일)을 하나 이상 주세요.', true);
    return call(db, 'care_agent_update_todo', { p_id: args.id, p });
  });

  server.registerTool('albam_complete_todo', {
    title: '할 일 완료',
    description: 'id 로 할 일을 완료 처리한다(반복 할 일은 다음 날짜로 넘어감). undo:true 면 마지막 완료를 되돌린다. 메모는 완료 기록에 남는다(예: "3통 삼"). ' +
      'done_at 으로 끝낸 때를 지정할 수 있다(지난날이면 그날 몫으로 기록). ' + DONE_STATUS,
    inputSchema: {
      id: z.string().uuid(),
      note: z.string().max(200).optional(),
      undo: z.boolean().optional(),
      done_at: doneAt.optional(),
    },
  }, async ({ id, note, undo, done_at }: { id: string; note?: string; undo?: boolean; done_at?: string }) =>
    call(db, 'care_agent_done_todo', { p_id: id, p_note: note ?? null, p_undo: undo ?? false, p_done_at: done_at ?? null }));

  server.registerTool('albam_log_done', {
    title: '끝낸 일 남기기',
    description: '"젖병 설거지 완료"처럼 끝낸 일을 이름으로 남긴다. 같은 이름(띄어쓰기 무시)의 열린 할 일이 있으면 그것을 완료하고(matched:true), ' +
      '없으면 보드에 끝낸 일로 새로 남긴다(matched:false, 보드 끝냄 칸에 7일 보임). ' + DONE_STATUS,
    inputSchema: {
      title: z.string().min(1).max(60).describe('끝낸 일. 예: 젖병 설거지'),
      note: z.string().max(200).optional().describe('메모. 예: 3통'),
      done_at: doneAt.optional(),
    },
  }, async ({ title, note, done_at }: { title: string; note?: string; done_at?: string }) => {
    const p: Record<string, unknown> = { title };
    if (note !== undefined) p.note = note;
    if (done_at !== undefined) p.done_at = done_at;
    return call(db, 'care_agent_log_done', { p });
  });

  server.registerTool('albam_cancel_todo', {
    title: '할 일 지우기',
    description: 'id 로 할 일을 지운다(보드에서 사라짐). 사용자가 지우라고 분명히 말했을 때만 쓴다.',
    inputSchema: { id: z.string().uuid() },
    annotations: { destructiveHint: true },
  }, async ({ id }: { id: string }) => call(db, 'care_agent_cancel_todo', { p_id: id }));

  server.registerTool('albam_goods', {
    title: '집안 물건 재고 보기',
    description: '집안 물건(화장지·세제·쌀 등)의 남은 수(qty)·세는 말(unit)·하루에 쓰는 수(per_day)·다 떨어질 날(run_out)·마지막으로 산 것(last_buy)·살 때인지(low)·분류(place)를 본다. ' +
      '넣기 전에 물건 이름과 단위를 확인할 때도 쓴다.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => call(db, 'care_agent_goods', {}));

  server.registerTool('albam_goods_record', {
    title: '집안 물건 샀어요·썼어요·세기',
    description:
      '집안 물건의 들고 남을 한 건 남긴다. type: buy(샀어요, 더하기) / use(썼어요, 빼기) / count(다시 세기: 그날 있는 수). ' +
      '이름으로 물건을 찾는다(띄어쓰기 무시, 일부만 말해도 됨). 결과 status: saved(넣음. created:true 면 새 물건을 만든 것, item 은 그 물건의 지금 모습, move_id 는 되돌릴 때 씀), ' +
      'ambiguous(여럿이 걸림 — candidates 를 보여 주고 사용자에게 고르게 한다), not_found(없는 물건인데 use 라 넣지 않음 — 먼저 산 것을 넣어야 한다).',
    inputSchema: {
      name: z.string().min(1).max(40).describe('물건 이름. 있는 물건이면 albam_goods 에 나온 이름 그대로. 새 물건이면 짧게(예: 화장지)'),
      type: z.enum(['buy', 'use', 'count']),
      qty: z.number().min(0).max(5000).describe('수(그 물건의 단위로). buy·use 는 0보다 커야 한다'),
      on_date: dateStr.optional().describe('그 일이 있던 날(YYYY-MM-DD, 한국 시간). 비우면 오늘. 앞날은 안 됨'),
      price: z.number().int().min(0).max(100000000).optional().describe('buy 일 때 낸 값(원)'),
      store: z.string().max(40).optional().describe('buy 일 때 산 곳. 예: 코스트코 고척점'),
      note: z.string().max(100).optional().describe('메모. 상품 이름·할인 내용 등. 예: 고시히카리 5kg'),
      unit: z.string().max(6).optional().describe('세는 말(롤·장·팩·kg·L·알). 새 물건을 만들 때 준다'),
      use_per_day: z.number().positive().max(5000).optional().describe('사용자가 "하루에 몇 개씩 쓴다"고 말했을 때만. 적으면 날마다 저절로 줄어든다'),
      url: z.string().url().max(500).optional().describe('상품 주소(http 로 시작)'),
      category: z.string().max(10).optional().describe('분류: 아기용 / 식재료 / 생필품 / 세탁·청소 가운데 맞는 것(다른 말도 됨). 새 물건을 만들 때 준다. 있는 물건의 분류를 바꿀 때도 준다'),
    },
  }, async (args: Record<string, unknown>) => {
    const p: Record<string, unknown> = {};
    for (const k of ['name', 'type', 'qty', 'on_date', 'price', 'store', 'note', 'unit', 'use_per_day', 'url', 'category']) {
      if (args[k] !== undefined) p[k] = args[k];
    }
    return call(db, 'care_agent_goods_record', { p });
  });

  server.registerTool('albam_goods_undo', {
    title: '집안 물건 넣은 것 되돌리기',
    description: 'albam_goods_record 로 방금 넣은 한 건(move_id)을 지운다. 잘못 넣었을 때만 쓴다. 결과 status: cancelled / not_found.',
    inputSchema: { move_id: z.string().uuid() },
    annotations: { destructiveHint: true },
  }, async ({ move_id }: { move_id: string }) => call(db, 'care_agent_goods_undo', { p_move_id: move_id }));

  return server;
}

Deno.serve(async (req) => {
  const path = new URL(req.url).pathname;
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  // 보호된 자원 메타데이터(RFC 9728): 토큰 없이 읽힌다
  if (req.method === 'GET' && path.endsWith('/.well-known/oauth-protected-resource')) {
    return Response.json({
      resource: MCP_URL,
      authorization_servers: [ISSUER],
      bearer_methods_supported: ['header'],
      scopes_supported: ['email'],
      resource_name: '알밤보드',
    }, { headers: CORS });
  }

  const auth = req.headers.get('authorization') ?? '';
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  if (!token) return unauthorized();

  let checked;
  try {
    checked = await verify(token);
  } catch (e) {
    console.error('verify failed', String(e));
    return unauthorized('invalid_token');
  }
  if (!checked.ok) return checked.res;

  // 요청마다 새로 만든다(세션을 서버에 두지 않음)
  const server = buildServer(checked.db);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const res = await transport.handleRequest(req);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
});
