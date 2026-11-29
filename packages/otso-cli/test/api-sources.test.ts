import { afterEach, describe, expect, test } from 'bun:test';
import { authenticate, runSync } from '../src/core/runner.js';
import { loadCredentials, saveCredentials } from '../src/core/credentials.js';
import { mockFetch, runTomlQueries, sandbox } from './helpers.js';

// Every value here is made up; none of it comes from a real account.
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('oura', () => {
  test('signs in with the code flow and PKCE, rotates the single-use refresh token, and stores daily rows', async () => {
    const { oauthBrowser } = await import('../src/core/oauth.js');
    const { sources } = sandbox();
    const realOpen = oauthBrowser.open;
    const tokenBodies: string[] = [];
    let refresh = 0;
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      if (url.hostname === '127.0.0.1') return realFetch(input, init);
      if (url.pathname === '/oauth/token') {
        const body = String(init?.body);
        tokenBodies.push(body);
        refresh++;
        return Response.json({ access_token: `at-${refresh}`, refresh_token: `rt-${refresh}`, expires_in: 86400 });
      }
      if (url.pathname.endsWith('/personal_info')) return Response.json({ email: 'me@example.com' });
      const path = url.pathname.split('/').pop()!;
      if (path === 'daily_sleep' && url.searchParams.get('start_date')!.startsWith('2024')) {
        if (!url.searchParams.get('next_token')) return Response.json({ data: [{ id: 'ds1', day: '2024-03-01', score: 81 }], next_token: 'n2' });
        return Response.json({ data: [{ id: 'ds2', day: '2024-03-02', score: 77 }], next_token: null });
      }
      if (path === 'workout' && url.searchParams.get('start_date')!.startsWith('2024')) {
        return Response.json({ data: [{ id: 'w1', activity: 'cycling', intensity: 'moderate', distance: 12345, calories: 300.4, start_datetime: '2024-03-01T08:00:00+01:00', end_datetime: '2024-03-01T09:00:00+01:00', day: '2024-03-01' }], next_token: null });
      }
      if (path === 'session') return new Response('forbidden', { status: 403 });
      return Response.json({ data: [], next_token: null });
    }) as typeof fetch;
    let challenge = '';
    oauthBrowser.open = async (consent: string) => {
      const u = new URL(consent);
      expect(u.host).toBe('cloud.ouraring.com');
      expect(u.searchParams.get('response_type')).toBe('code');
      expect(u.searchParams.get('code_challenge_method')).toBe('S256');
      challenge = u.searchParams.get('code_challenge')!;
      await realFetch(`${u.searchParams.get('redirect_uri')}?code=c0de&state=${u.searchParams.get('state')}`);
    };
    try {
      expect(await authenticate('oura', { clientId: 'cid', clientSecret: 'secret' })).toBe('me@example.com');
    } finally {
      oauthBrowser.open = realOpen;
    }
    expect(challenge).toHaveLength(43);
    expect(tokenBodies[0]).toContain('grant_type=authorization_code');
    expect(tokenBodies[0]).toContain('code_verifier=');
    expect((await loadCredentials('oura'))?.refreshToken).toBe('rt-1');

    const run = await runSync('oura');
    expect(run.stats.events.inserted).toBe(3);
    // The used refresh token is replaced on disk before anything else.
    expect((await loadCredentials('oura'))?.refreshToken).toBe('rt-2');
    expect(tokenBodies[1]).toContain('refresh_token=rt-1');

    const rows = runTomlQueries('oura', sources);
    expect(rows.map((r: any) => r.title).sort()).toEqual(['Sleep score: Sleep score 77', 'Sleep score: Sleep score 81', 'Workout: cycling, moderate, 12.35 km, 300 kcal']);
    expect(rows.find((r: any) => r.external_id === 'oura-workout-w1').occurred_at).toBe('2024-03-01T07:00:00Z');
  });
});

describe('loomio', () => {
  test('reads every group, fetches a thread only when it has new activity, and polls', async () => {
    const { sources } = sandbox();
    let activity = '2024-02-01T10:00:00Z';
    const calls = mockFetch([
      { match: /\/groups\?limit=1$/, respond: () => ({ body: { groups: [{ id: 1 }], meta: { total: 1 } } }) },
      { match: /\/groups\?/, respond: () => ({ body: { groups: [{ id: 1, name: 'Co-op', full_name: 'Example Co-op' }], meta: { total: 1 } } }) },
      {
        match: /\/discussions\?group_id=1/,
        respond: () => ({
          body: {
            discussions: [{ id: 10, key: 'abc123', title: 'New bylaws', description: 'Draft attached', created_at: '2024-01-05T09:00:00Z', updated_at: '2024-01-05T09:00:00Z', author_id: 5, topic_id: 99 }],
            // Loomio puts the activity time on the sideloaded topic.
            topics: [{ id: 99, last_activity_at: activity, items_count: 3 }],
            users: [{ id: 5, name: 'Alex Example' }],
            meta: { total: 1 },
          },
        }),
      },
      { match: /\/threads\/99\/markdown/, respond: () => ({ text: '# New bylaws\n\nAlex Example: Looks good to me.' }) },
      { match: /\/polls\?group_id=1/, respond: () => ({ body: { polls: [{ id: 20, key: 'p1', title: 'Adopt the bylaws?', poll_type: 'proposal', created_at: '2024-01-06T00:00:00Z', author_id: 5 }], meta: { total: 1 } } }) },
    ]);
    expect(await authenticate('loomio', { host: 'www.loomio.com', accessToken: 'key' })).toBe('www.loomio.com (1 groups)');
    await runSync('loomio');
    const rows = runTomlQueries('loomio', sources);
    const d = rows.find((r: any) => r.external_id === 'loomio-discussion-10');
    expect(d.title).toBe('New bylaws');
    expect(d.url).toBe('https://www.loomio.com/d/abc123');
    expect(d.content).toContain('Looks good to me.');
    expect(rows.find((r: any) => r.external_id === 'loomio-poll-20').title).toBe('Adopt the bylaws?');
    expect(calls.find((c) => c.includes('/polls?'))).toContain('status=all');

    calls.length = 0;
    await runSync('loomio');
    expect(calls.filter((c) => c.includes('/markdown'))).toHaveLength(0);
    activity = '2024-02-02T10:00:00Z';
    await runSync('loomio');
    expect(calls.filter((c) => c.includes('/markdown'))).toHaveLength(1);
  });
});

describe('lunch money', () => {
  test('transactions with categories; later syncs re-read 60 days and drop deleted ones', async () => {
    const { sources } = sandbox();
    let list = [
      { id: 1, date: '2024-01-03', payee: 'Corner Grocer', amount: '23.50', currency: 'usd', category_id: 7, notes: 'snacks', tags: [{ name: 'food' }], asset_display_name: 'Checking' },
      { id: 2, date: new Date().toISOString().slice(0, 10), payee: 'Bookshop', amount: '12.00', currency: 'usd', category_id: 8 },
    ];
    const calls = mockFetch([
      { match: /\/v1\/me$/, respond: () => ({ body: { user_id: 1, user_name: 'Test', budget_name: 'Household' } }) },
      { match: /\/v1\/categories$/, respond: () => ({ body: { categories: [{ id: 7, name: 'Groceries' }, { id: 8, name: 'Books' }] } }) },
      { match: /\/v1\/transactions\?/, respond: (u) => ({ body: { transactions: list.filter((t) => t.date >= u.searchParams.get('start_date')!), has_more: false } }) },
    ]);
    expect(await authenticate('lunchmoney', { accessToken: 't' })).toBe('Household');
    await runSync('lunchmoney');
    const rows = runTomlQueries('lunchmoney', sources);
    const g = rows.find((r: any) => r.external_id === 'lunchmoney-1');
    expect(g.title).toBe('Corner Grocer 23.50 USD');
    expect(g.content).toContain('Groceries · snacks');
    expect(g.content).toContain('food');
    expect(g.occurred_at).toBe('2024-01-03T12:00:00Z');

    list = [list[0]];
    await runSync('lunchmoney');
    expect(calls.at(-1)).not.toContain('start_date=2000-01-01');
    expect(runTomlQueries('lunchmoney', sources).map((r: any) => r.external_id)).toEqual(['lunchmoney-1']);
  });
});

describe('rescuetime', () => {
  test('per-activity rows and one summary per day', async () => {
    const { sources } = sandbox();
    mockFetch([
      { match: /daily_summary_feed/, respond: () => ({ body: [] }) },
      {
        match: /anapi\/data\?/,
        respond: (u) =>
          u.searchParams.get('restrict_begin')!.startsWith('2024-01')
            ? {
                body: {
                  row_headers: ['Date', 'Time Spent (seconds)', 'Number of People', 'Activity', 'Category', 'Productivity'],
                  rows: [
                    ['2024-01-10T00:00:00', 7200, 1, 'code editor', 'Software Development', 2],
                    ['2024-01-10T00:00:00', 1800, 1, 'news site', 'News', -2],
                  ],
                },
              }
            : { body: { row_headers: [], rows: [] } },
      },
    ]);
    await authenticate('rescuetime', { accessToken: 'k' });
    const run = await runSync('rescuetime');
    expect(run.stats.rescuetime_activity.inserted).toBe(2);
    const [day] = runTomlQueries('rescuetime', sources);
    expect(day.title).toBe('RescueTime 2024-01-10: 2.5 h tracked, productivity pulse 80');
    expect(day.content.split('\n')[0]).toBe('code editor (Software Development, very productive): 2.0 h');
  });
});

describe('zulip', () => {
  test('sent messages and DMs, each narrow resuming after its newest id', async () => {
    const { sources } = sandbox();
    const msgs = {
      sent: [{ id: 100, type: 'stream', display_recipient: 'general', subject: 'lunch', content: 'Pizza **today**?', timestamp: 1704103200, sender_email: 'me@example.com', sender_full_name: 'Me' }],
      dm: [{ id: 101, type: 'private', display_recipient: [{ email: 'me@example.com', full_name: 'Me' }, { email: 'sam@example.com', full_name: 'Sam Example' }], content: 'yes', timestamp: 1704103300, sender_email: 'sam@example.com', sender_full_name: 'Sam Example' }],
    };
    const calls = mockFetch([
      { match: /\/users\/me$/, respond: () => ({ body: { result: 'success', full_name: 'Me', email: 'me@example.com' } }) },
      {
        match: /\/api\/v1\/messages\?/,
        respond: (u) => {
          const narrow = JSON.parse(u.searchParams.get('narrow')!);
          const list = narrow[0].operator === 'sender' ? msgs.sent : msgs.dm;
          const anchor = u.searchParams.get('anchor')!;
          return { body: { result: 'success', messages: anchor === 'oldest' ? list : list.filter((m) => m.id > Number(anchor)), found_newest: true } };
        },
      },
    ]);
    expect(await authenticate('zulip', { site: 'chat.example.org', email: 'me@example.com', accessToken: 'k' })).toBe('Me on chat.example.org');
    await runSync('zulip');
    const rows = runTomlQueries('zulip', sources);
    expect(rows.map((r: any) => r.title).sort()).toEqual(['#general > lunch', 'DM with Sam Example']);
    expect(rows.find((r: any) => r.title === '#general > lunch').content).toBe('Me: Pizza **today**?');
    calls.length = 0;
    await runSync('zulip');
    expect(calls.map((c) => new URL(c).searchParams.get('anchor'))).toEqual(['100', '101']);
  });
});

describe('micro.blog', () => {
  test('posts from Micropub source and bookmarks; drafts stay out of search', async () => {
    const { sources } = sandbox();
    mockFetch([
      { match: /account\/verify/, respond: () => ({ body: { username: 'tester' } }) },
      {
        match: /micropub\?q=source/,
        respond: () => ({
          body: {
            items: [
              { type: ['h-entry'], properties: { content: ['Hello **world**'], published: ['2024-01-02T03:04:05+00:00'], url: ['https://tester.micro.blog/2024/01/02/hello.html'], category: ['intro'] } },
              { type: ['h-entry'], properties: { content: ['secret plans'], name: ['Draft'], published: ['2024-01-03T00:00:00+00:00'], url: ['https://tester.micro.blog/draft'], 'post-status': ['draft'] } },
            ],
          },
        }),
      },
      { match: /posts\/bookmarks/, respond: (u) => ({ body: { items: u.searchParams.get('before_id') ? [] : [{ id: 55, url: 'https://example.com/a', content_html: '<p>An <b>article</b></p>', date_published: '2024-01-04T00:00:00+00:00' }] } }) },
    ]);
    expect(await authenticate('microblog', { accessToken: 't' })).toBe('tester');
    await runSync('microblog');
    const rows = runTomlQueries('microblog', sources);
    expect(rows.map((r: any) => r.title).sort()).toEqual(['An article', 'Hello **world**']);
    expect(rows.find((r: any) => r.title === 'Hello **world**').content).toBe('Hello **world** intro');
  });
});

describe('fastmail', () => {
  const email = (id: string, box = 'mb-inbox') => ({
    id,
    threadId: `t-${id}`,
    mailboxIds: { [box]: true },
    messageId: [`${id}@example.com`],
    from: [{ name: 'Sam Example', email: 'sam@example.com' }],
    to: [{ email: 'me@example.com' }],
    subject: `Subject ${id}`,
    receivedAt: '2024-01-02T03:04:05Z',
    textBody: [{ partId: '1' }],
    bodyValues: { '1': { value: `Body of ${id}` } },
    keywords: {},
  });

  test('full pass, then Email/changes for new, updated and destroyed messages', async () => {
    const { sources } = sandbox();
    const store: Record<string, any> = { e1: email('e1'), e2: email('e2', 'mb-junk') };
    let changes: any = null;
    // Messages the paged query skips (as when mail is deleted mid-scan) but the server still has.
    const hidden = new Set<string>();
    const calls = mockFetch([
      { match: /jmap\/session/, respond: () => ({ body: { apiUrl: 'https://api.fastmail.com/jmap/api/', username: 'me@example.com', primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acc1' } } }) },
      {
        match: /jmap\/api/,
        respond: (_u, init) => {
          const req = JSON.parse(String(init?.body));
          const out: any[] = [];
          for (const [name, args, id] of req.methodCalls) {
            if (name === 'Mailbox/get') out.push([name, { list: [{ id: 'mb-inbox', name: 'Inbox', role: 'inbox' }, { id: 'mb-junk', name: 'Junk Mail', role: 'junk' }] }, id]);
            if (name === 'Email/query') out.push([name, { ids: Object.keys(store).filter((i) => !hidden.has(i)), total: Object.keys(store).length }, id]);
            if (changes === 'expired' && name !== 'Mailbox/get' && name !== 'Email/query' && !(name === 'Email/get' && (args.ids || args['#ids'].name === 'Email/query'))) {
              out.push(['error', { type: 'cannotCalculateChanges' }, id]);
              continue;
            }
            if (name === 'Email/changes') out.push([name, { oldState: args.sinceState, newState: 's2', hasMoreChanges: false, ...changes }, id]);
            if (name === 'Email/get') {
              if (args.ids) {
                out.push([name, { list: args.ids.filter((i: string) => store[i]).map((i: string) => ({ id: i })), notFound: args.ids.filter((i: string) => !store[i]) }, id]);
                continue;
              }
              const ref = args['#ids'];
              const ids = ref.name === 'Email/query' ? Object.keys(store).filter((i) => !hidden.has(i)) : changes[ref.path.slice(1)];
              out.push([name, { state: 's1', list: ids.map((i: string) => store[i]).filter(Boolean) }, id]);
            }
          }
          return { body: { methodResponses: out } };
        },
      },
    ]);
    expect(await authenticate('fastmail', { accessToken: 'fmu1-x' })).toBe('me@example.com');
    const first = await runSync('fastmail');
    expect(first.stats.messages.inserted).toBe(2);
    // Junk is stored but not searchable.
    let rows = runTomlQueries('fastmail', sources);
    expect(rows.map((r: any) => r.title)).toEqual(['Subject e1']);
    expect(rows[0].content.trim()).toBe('From: Sam Example <sam@example.com>\nTo: me@example.com\nBody of e1');

    store.e3 = email('e3');
    store.e1 = { ...email('e1'), subject: 'Edited' };
    changes = { created: ['e3'], updated: ['e1'], destroyed: ['e2'] };
    calls.length = 0;
    await runSync('fastmail');
    const bodies = calls.filter((c) => c.includes('jmap/api'));
    expect(bodies.length).toBe(2); // mailboxes + one changes round
    rows = runTomlQueries('fastmail', sources);
    expect(rows.map((r: any) => r.title).sort()).toEqual(['Edited', 'Subject e3']);

    // The saved state expired and e3 was deleted meanwhile: the full pass drops it.
    delete store.e3;
    changes = 'expired';
    await runSync('fastmail');
    rows = runTomlQueries('fastmail', sources);
    expect(rows.map((r: any) => r.title)).toEqual(['Edited']);

    // A message the scan skipped but the server still has is kept.
    store.e4 = email('e4');
    changes = { created: ['e4'], updated: [], destroyed: [] };
    await runSync('fastmail');
    changes = 'expired';
    hidden.add('e4');
    await runSync('fastmail');
    rows = runTomlQueries('fastmail', sources);
    expect(rows.map((r: any) => r.title).sort()).toEqual(['Edited', 'Subject e4']);
  });
});

test('credentials for new sources stay in the config dir', async () => {
  sandbox();
  const path = await saveCredentials('oura', { refreshToken: 'x' });
  expect(path).toContain(process.env.OTSO_CONFIG_DIR!);
});
