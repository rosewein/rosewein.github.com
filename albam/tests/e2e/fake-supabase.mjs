// 브라우저 시험용 가짜 Supabase. Playwright 가 https://fake.supabase.co 로 가는 요청을 가로채 대답한다.
// 규칙은 supabase/*.sql 의 함수를 간단히 흉내 낸 것이다.

const URL_BASE = 'https://fake.supabase.co';
const PASSWORD = 'pw';
const DUP_WINDOW_MS = 10 * 60000;

/** @param {import('playwright').BrowserContext} context */
export async function createFakeSupabase(context) {
  const events = [];
  const calls = [];
  let offline = false;
  let tokenNo = 0;
  let feedAmounts = [200, 230, 270];
  const push = { subs: new Map(), tests: [] };

  const live = () => events.filter((e) => !e.deleted).sort((a, b) => new Date(b.occurred_at) - new Date(a.occurred_at));

  function summary() {
    const all = live();
    const feeds = all.filter((e) => e.kind === 'feed');
    const feed = feeds[0];
    const diaper = all.find((e) => e.kind === 'diaper');
    const sleep = all.find((e) => e.kind === 'sleep');
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    return {
      server_time: new Date().toISOString(),
      day_start: dayStart.toISOString(),
      last_feed: feed ? { id: feed.id, at: feed.occurred_at, ml: feed.amount_ml, ended_at: feed.ended_at ?? null, feeding: !feed.ended_at && !!feed.detail?.feeding } : null,
      last_diaper: diaper ? { id: diaper.id, at: diaper.occurred_at, type: diaper.detail.type } : null,
      last_poo: (({ id, occurred_at: at, detail } = {}) => (id ? { id, at, type: detail.type } : null))(all.find((e) => e.kind === 'diaper' && ['poo', 'both'].includes(e.detail?.type))),
      last_sleep: sleep ? { id: sleep.id, at: sleep.occurred_at, ended_at: sleep.ended_at ?? null } : null,
      today: { feed_count: feeds.length, feed_ml: feeds.reduce((s, e) => s + (e.amount_ml || 0), 0) },
      feed_amounts: feedAmounts,
      baby: { name: '세훈', birth_date: '2026-06-18', due_date: '2026-07-10' },
      age: { day: 142, months: 4, days: 20, corrected_day: 120, corrected_months: 3, corrected_days: 28 },
      recent: all.slice(0, 8).map((e) => ({ id: e.id, kind: e.kind, at: e.occurred_at, ended_at: e.ended_at ?? null, ml: e.amount_ml, detail: e.detail })),
      due_chores: [],
      settings: { dup_window_minutes: 10, day_start_hour: 0 },
    };
  }

  function addEvent(p) {
    if (events.some((e) => e.id === p.id)) return { status: 'saved', id: p.id, repeat: true };
    if (!p.force) {
      const dup = live().find((e) => e.kind === p.kind && Math.abs(new Date(e.occurred_at) - new Date(p.occurred_at)) <= DUP_WINDOW_MS);
      if (dup) return { status: 'confirm', existing: { id: dup.id, kind: dup.kind, at: dup.occurred_at, ml: dup.amount_ml, detail: dup.detail } };
    }
    events.push({ ...p });
    return { status: 'saved', id: p.id };
  }

  await context.route(`${URL_BASE}/**`, async (route) => {
    if (offline) return route.abort('internetdisconnected');
    const req = route.request();
    const url = new URL(req.url());
    const body = req.postDataJSON() || {};
    calls.push(url.pathname + url.search);
    const reply = (status, json) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(json) });

    if (url.pathname === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'password' && body.password !== PASSWORD) {
        return reply(400, { error_description: 'Invalid login credentials' });
      }
      tokenNo += 1;
      return reply(200, { access_token: `at${tokenNo}`, refresh_token: `rt${tokenNo}`, expires_in: 3600, user: { email: body.email || 'izzy@example.com' } });
    }
    if (!/^Bearer at\d+$/.test(req.headers().authorization || '')) return reply(401, { message: 'JWT expired' });

    switch (url.pathname) {
      case '/rest/v1/rpc/care_summary': return reply(200, summary());
      case '/rest/v1/rpc/care_add_event': return reply(200, addEvent(body.p));
      case '/rest/v1/rpc/care_stats': {
        const days = [];
        for (let i = (body.p_days || 7) - 1; i >= 0; i -= 1) {
          const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
          days.push({ day: d.toISOString().slice(0, 10), feed_count: 4, feed_ml: 800, diaper_total: 6, diaper_pee: 4, diaper_poo: 1, diaper_both: 1, nap_min: 120, night_min: 540, sleep_min: 660 });
        }
        return reply(200, days);
      }
      case '/rest/v1/rpc/care_vaccines':
        return reply(200, { baby: { birth_date: '2026-06-18', sex: null }, records: [], checkups: [] });
      case '/rest/v1/rpc/care_appointments':
        return reply(200, []);
      case '/rest/v1/rpc/care_calendars':
        return reply(200, []);
      case '/rest/v1/rpc/care_todos':
        return reply(200, { today: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10), todos: [] });
      case '/rest/v1/rpc/care_stock':
        return reply(200, { today: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10), lead_days: 2, spare_days: 3, rates: { diaper: null }, items: [] });
      case '/rest/v1/rpc/care_goods':
        return reply(200, { today: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10), items: [] });
      case '/rest/v1/rpc/care_set_todo':
      case '/rest/v1/rpc/care_done_todo':
      case '/rest/v1/rpc/care_set_todo_done_at':
      case '/rest/v1/rpc/care_cancel_todo':
        return reply(200, { status: 'saved' });
      case '/rest/v1/rpc/care_set_appointment':
      case '/rest/v1/rpc/care_cancel_appointment':
      case '/rest/v1/rpc/care_show_record_type':
      case '/rest/v1/rpc/care_order_record_types':
        return reply(200, { status: 'saved' });
      case '/rest/v1/rpc/care_day':
        return reply(200, { day: body.p_day, from: `${body.p_day}T00:00:00+09:00`, to: `${body.p_day}T24:00:00+09:00`, events: [] });
      case '/rest/v1/rpc/care_phrases':
        return reply(200, []);
      case '/rest/v1/rpc/care_upcoming':
        return reply(200, []);
      case '/rest/v1/rpc/care_measures':
        return reply(200, { baby: { birth_date: '2026-06-18', due_date: '2026-07-10', sex: null }, measures: [] });
      case '/rest/v1/rpc/care_set_feed_amounts':
        feedAmounts = [...new Set(body.p_amounts)].sort((a, b) => a - b);
        return reply(200, { status: 'saved', feed_amounts: feedAmounts });
      case '/rest/v1/rpc/care_update_event': {
        const e = events.find((x) => x.id === body.p.id && !x.deleted);
        if (e) Object.assign(e, body.p.occurred_at ? { occurred_at: body.p.occurred_at } : {}, body.p.amount_ml != null ? { amount_ml: body.p.amount_ml } : {});
        return reply(200, { status: e ? 'saved' : 'not_found', id: body.p.id });
      }
      case '/rest/v1/rpc/care_timeline':
        return reply(200, live().reverse().map((e) => ({ id: e.id, kind: e.kind, at: e.occurred_at, ended_at: e.ended_at ?? null, ml: e.amount_ml ?? null, value: e.value_num ?? null, type: e.detail?.type ?? null, memo: e.detail?.memo ?? null, detail: e.detail || {} })));
      case '/rest/v1/rpc/care_set_sleep_end': {
        const e = events.find((x) => x.id === body.p_id && x.kind === 'sleep' && !x.deleted);
        if (e) e.ended_at = body.p_ended_at;
        return reply(200, { status: e ? 'saved' : 'not_found', id: body.p_id });
      }
      case '/rest/v1/rpc/care_cancel_event': {
        const e = events.find((x) => x.id === body.p_id);
        if (e) e.deleted = true;
        return reply(200, { status: e ? 'cancelled' : 'not_found', id: body.p_id });
      }
      // 새 기록 알림(024): 부른 것을 적어 둔다
      case '/rest/v1/rpc/care_push_public_key':
        return reply(200, 'BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P0A');
      case '/rest/v1/rpc/care_push_subscribe':
        push.subs.set(body.p.endpoint, body.p);
        return reply(200, { status: 'saved' });
      case '/rest/v1/rpc/care_push_unsubscribe':
        return reply(200, { status: push.subs.delete(body.p_endpoint) ? 'removed' : 'not_found' });
      case '/rest/v1/rpc/care_push_test':
        push.tests.push(body.p_endpoint);
        return reply(200, { status: push.subs.has(body.p_endpoint) ? 'sent' : 'not_found' });
      default: return reply(404, { message: 'not found' });
    }
  });

  return {
    url: URL_BASE,
    password: PASSWORD,
    events,
    calls,
    push,
    get feedAmounts() { return feedAmounts; },
    async goOffline() { offline = true; await context.setOffline(true); },
    async goOnline() { offline = false; await context.setOffline(false); },
  };
}
