import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { runIngest } from '../src/core/runner.js';
import { parseActivityHtml, parseTakeoutTime } from '../src/connectors/takeout/activity-html.js';
import { fixText, messengerRows } from '../src/connectors/facebook.js';
import { gameCenterRows, signInRows } from '../src/connectors/apple-privacy.js';
import { blogFromConversations, parsePostHtml, parseTumblrTime, wordpressStatuses } from '../src/connectors/tumblr.js';
import { runTomlQueries, sandbox, writeFiles } from './helpers.js';

// Every export below is synthetic: made-up names, messages and values.
const folder = (files: Record<string, string>) => writeFiles(mkdtempSync(join(tmpdir(), 'otso-export-')), files);
const ytEntry = (header: string, line0: string, rest: string[], time: string) =>
  `<div class="outer-cell mdl-cell mdl-cell--12-col mdl-shadow--2dp"><div class="mdl-grid"><div class="header-cell mdl-cell mdl-cell--12-col"><p class="mdl-typography--title">${header}<br></p></div><div class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1">${line0}<br>${rest.join('<br>')}${rest.length ? '<br>' : ''}${time}<br></div><div class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1 mdl-typography--text-right"></div><div class="content-cell mdl-cell mdl-cell--12-col mdl-typography--caption"><b>Products:</b><br>&emsp;${header}<br></div></div></div>`;

describe('takeout HTML', () => {
  test('times in US and day-first formats with zone abbreviations', () => {
    expect(parseTakeoutTime('Jan 5, 2024, 3:04:05 PM EST')).toBe('2024-01-05T20:04:05Z');
    expect(parseTakeoutTime('5 Jan 2024, 15:04:05 CET')).toBe('2024-01-05T14:04:05Z');
    expect(parseTakeoutTime('Sept 9, 2023, 12:00:00 AM PDT')).toBe('2023-09-09T07:00:00Z');
    expect(parseTakeoutTime('Jun 1, 2022, 1:02:03 PM GMT+02:00')).toBe('2022-06-01T11:02:03Z');
    expect(parseTakeoutTime('not a date')).toBeNull();
  });

  test('watch-history.html, search and other My Activity HTML give the same rows as JSON', async () => {
    const { sources } = sandbox();
    const watch = `<html><body><div class="mdl-grid">${ytEntry('YouTube', 'Watched&nbsp;<a href="https://www.youtube.com/watch?v=abc123">Folding paper &amp; more</a>', ['<a href="https://www.youtube.com/channel/UC1">Craft Channel</a>'], 'Jan 5, 2024, 3:04:05 PM EST')}${ytEntry('YouTube', 'Watched a video that has been removed', [], 'Jan 6, 2024, 1:00:00 PM EST')}</div></body></html>`;
    const search = ytEntry('Search', 'Searched for&nbsp;<a href="https://www.google.com/search?q=bookbinding">bookbinding</a>', [], 'Feb 1, 2024, 9:00:00 AM PST');
    const maps = ytEntry('Maps', 'Viewed area around <a href="https://maps.google.com/?q=x">Example Park</a>', [], 'Feb 2, 2024, 9:00:00 AM PST');
    const dir = folder({
      'Takeout/YouTube and YouTube Music/history/watch-history.html': watch,
      'Takeout/My Activity/Search/MyActivity.html': search,
      'Takeout/My Activity/Maps/MyActivity.html': maps,
      // A JSON twin wins over the HTML next to it.
      'Takeout/My Activity/Discover/MyActivity.json': JSON.stringify([{ header: 'Discover', title: 'Viewed a story', time: '2024-02-03T00:00:00Z' }]),
      'Takeout/My Activity/Discover/MyActivity.html': ytEntry('Discover', 'Viewed a story', [], 'Feb 3, 2024, 12:00:00 AM UTC'),
    });
    await runIngest('google-takeout', [dir]);
    const yt = runTomlQueries('youtube', sources);
    expect(yt).toHaveLength(1);
    expect(yt[0]).toMatchObject({ title: 'Folding paper & more', url: 'https://www.youtube.com/watch?v=abc123', occurred_at: '2024-01-05T20:04:05Z' });
    expect(runTomlQueries('google-search', sources).map((r: any) => r.title)).toEqual(['bookbinding']);
    expect(runTomlQueries('google-activity', sources).map((r: any) => r.title).sort()).toEqual(['Viewed a story', 'Viewed area around Example Park']);
  });

  test('parsed entries carry header, link and subtitles', () => {
    const [e] = parseActivityHtml(ytEntry('YouTube', 'Watched <a href="https://youtu.be/x?a=1&amp;b=2">T</a>', ['<a href="https://c">C</a>'], 'Mar 3, 2024, 1:00:00 PM UTC'));
    expect(e).toMatchObject({ header: 'YouTube', title: 'Watched T', titleUrl: 'https://youtu.be/x?a=1&b=2', subtitles: [{ name: 'C', url: 'https://c' }], time: '2024-03-03T13:00:00Z' });
  });
});

describe('location history', () => {
  test('Records.json points thinned to one per two minutes unless you moved, one search entry per day', async () => {
    const { sources } = sandbox();
    const base = Date.parse('2024-04-01T08:00:00Z');
    const locations = [];
    // Standing still for 10 minutes, a point every 10 seconds: 5 kept.
    for (let i = 0; i < 60; i++) locations.push({ latitudeE7: 407000000, longitudeE7: -740000000, accuracy: 10, timestamp: new Date(base + i * 10_000).toISOString() });
    // Then a quick 1 km hop: kept even though it's soon after.
    locations.push({ latitudeE7: 407090000, longitudeE7: -740000000, accuracy: 10, timestampMs: String(base + 600_000 + 5_000) });
    await runIngest('google-takeout', [folder({ 'Takeout/Location History (Timeline)/Records.json': JSON.stringify({ locations }) })]);
    const [day] = runTomlQueries('google-location', sources);
    expect(day.title).toBe('Location history 2024-04-01');
    expect(day.content).toStartWith('6 points between 40.700,-74.000 and 40.709,-74.000');
  });

  test('day bounds compare coordinates as numbers', async () => {
    const { sources } = sandbox();
    const locations = [
      { latitudeE7: 99000000, longitudeE7: 50000000, timestamp: '2024-04-02T08:00:00Z' },
      { latitudeE7: 101000000, longitudeE7: 100000000, timestamp: '2024-04-02T12:00:00Z' },
    ];
    await runIngest('google-takeout', [folder({ 'Takeout/Location History (Timeline)/Records.json': JSON.stringify({ locations }) })]);
    const [day] = runTomlQueries('google-location', sources);
    expect(day.content).toStartWith('2 points between 9.900,5.000 and 10.100,10.000');
  });
});

describe('facebook', () => {
  test('mojibake is undone', () => {
    expect(fixText('cafÃ© ð\u009f\u0098\u0080')).toBe('café 😀');
    expect(fixText('already café')).toBe('already café');
  });

  test('posts, comments and reactions; Messenger is its own source from the same export', async () => {
    const { sources } = sandbox();
    const moji = (s: string) => Buffer.from(s, 'utf8').toString('latin1');
    const dir = folder({
      'your_facebook_activity/posts/your_posts__check_ins__photos_and_videos_1.json': JSON.stringify([
        { timestamp: 1700000000, data: [{ post: moji('Off to the café') }], attachments: [{ data: [{ external_context: { url: 'https://example.com/menu' } }] }], title: 'Test User updated their status.' },
      ]),
      'your_facebook_activity/comments_and_reactions/comments.json': JSON.stringify({ comments_v2: [{ timestamp: 1700000100, data: [{ comment: { timestamp: 1700000100, comment: 'Nice one', author: 'Test User' } }], title: "Test User commented on Sam Example's post." }] }),
      'your_facebook_activity/comments_and_reactions/likes_and_reactions_1.json': JSON.stringify([{ timestamp: 1700000200, data: [{ reaction: { reaction: 'LIKE', actor: 'Test User' } }], title: "Test User liked Sam Example's photo." }]),
      'your_facebook_activity/messages/inbox/samexample_123/message_1.json': JSON.stringify({
        participants: [{ name: 'Sam Example' }, { name: 'Test User' }],
        title: 'Sam Example',
        thread_path: 'inbox/samexample_123',
        messages: [
          { sender_name: 'Sam Example', timestamp_ms: 1700000300000, content: 'Hi!' },
          { sender_name: 'Test User', timestamp_ms: 1700000400000, content: moji('Hello — how are you?') },
          { sender_name: 'Test User', timestamp_ms: 1700000500000, content: 'oops', is_unsent: true },
        ],
      }),
      'your_facebook_activity/messages/inbox/other_456/message_1.json': JSON.stringify({ participants: [{ name: 'Riley Other' }, { name: 'Test User' }], title: 'Riley Other', messages: [{ sender_name: 'Riley Other', timestamp_ms: 1700000600000, content: 'yo' }] }),
    });
    await runIngest('facebook', [dir]);
    const fb = runTomlQueries('facebook', sources);
    expect(fb.map((r: any) => r.title).sort()).toEqual(["Test User commented on Sam Example's post.", "Test User liked Sam Example's photo.", 'Test User updated their status.']);
    expect(fb.find((r: any) => r.title === 'Test User updated their status.').content).toBe('Off to the café https://example.com/menu');

    await runIngest('facebook-messenger', [dir]);
    const m = runTomlQueries('facebook-messenger', sources);
    expect(m).toHaveLength(3);
    expect(m.find((r: any) => r.content.startsWith('Test User')).content).toBe('Test User: Hello — how are you?');

    // The encrypted-chats download (camelCase) lines up with the same messages.
    const e2ee = folder({
      'messages/Sam Example_1.json': JSON.stringify({ participants: ['Sam Example', 'Test User'], threadName: 'Sam Example', messages: [{ senderName: 'Sam Example', text: 'Hi!', timestamp: 1700000300000, type: 'text' }, { senderName: 'Sam Example', text: 'New one', timestamp: 1700000700000 }] }),
    });
    const [res] = await runIngest('facebook-messenger', [e2ee]);
    expect(res.stats.events).toEqual({ inserted: 1, updated: 1 });
  });

  test('attachment-only messages are told apart, and keys survive a change in who is in the group', () => {
    const msg = { sender: 'Test User', text: '', at: 1700000000000, media: ['photos/a.jpg'], link: null, reactions: [] };
    const thread = (participants: string[], m = msg) => messengerRows({ title: 'Group', path: 'inbox/group_1', participants, messages: [m] }, 'Test User')[0].source_id;
    expect(thread(['Sam Example', 'Test User'])).not.toBe(thread(['Sam Example', 'Test User'], { ...msg, media: ['photos/b.jpg'] }));
    expect(thread(['Sam Example', 'Test User'])).toBe(thread(['Sam Example', 'Riley Other', 'Test User']));
  });
});

describe('apple privacy export', () => {
  test('Game Center, purchases and sign-ins, from nested zips', async () => {
    const { sources } = sandbox();
    const inner = folder({
      'Game Center/Game Center Data.json': JSON.stringify({ games_state: [{ game_name: 'Puzzle Example', last_played_utc: '2023-06-01T10:00:00Z', achievements: [{ achievement_name: 'First win', percentage_complete: 100, last_update_utc: '2023-05-01T10:00:00Z' }, { achievement_name: 'Halfway', percentage_complete: 50 }] }] }),
      'Apple Media Services information/Stores Activity/Apple Media Services Purchase History.csv': 'Item Description,Item Purchased Date,Item Price,Media Type\n"Example App","2022-01-02T03:04:05Z","$2.99","App"\n',
      'Apple ID account and device information/Apple ID SignOn Information.csv': 'Date,Application,City,Country,IP Address\n2024-02-02T10:00:00Z,iCloud,Exampleville,US,192.0.2.1\n',
    });
    const outer = mkdtempSync(join(tmpdir(), 'otso-apple-'));
    await execa('zip', ['-qr', join(outer, 'Part1.zip'), '.'], { cwd: inner });
    await runIngest('apple-privacy', [outer]);
    const rows = runTomlQueries('apple-privacy', sources);
    expect(rows.map((r: any) => r.title).sort()).toEqual(['Example App', 'Puzzle Example', 'Puzzle Example: First win', 'Signed in: iCloud']);
    expect(rows.find((r: any) => r.title === 'Example App').content).toBe('Purchase App $2.99');
    expect(rows.find((r: any) => r.title === 'Signed in: iCloud').content).toBe('Sign-in Exampleville, US');
  });

  test('the late-2026 layout: game_state, US-style UTC dates and Logged In Date', () => {
    const games = gameCenterRows({ game_state: [{ game_name: 'Flight Example', last_played_utc: '09/25/2010 00:16:27', achievements: [{ achievements_title: 'Split it!', percentage_complete: 100, last_update_utc: '06/13/2011 03:39:04' }] }] });
    expect(games.map((g) => [g.name, g.startTime])).toEqual([
      ['Flight Example', '2010-09-25T00:16:27Z'],
      ['Flight Example: Split it!', '2011-06-13T03:39:04Z'],
    ]);
    const [signIn] = signInRows([{ 'Apple Account Number': '1', Application: 'FaceTime', 'IP Address': '192.0.2.1', 'Logged In Date': '2025-06-08T12:05:25.000Z', 'StoreFront Name': '' }], 'x.csv') as any[];
    expect([signIn.name, signIn.startTime]).toEqual(['Signed in: FaceTime', '2025-06-08T12:05:25Z']);
  });
});

describe('23andme', () => {
  test('survey answers into their own table and orders without contact details, from the profile data download', async () => {
    const { sources } = sandbox();
    const [res] = await runIngest('23andme', [
      folder({
        'phenotype_data_Test_User.csv':
          'about me,concept id,data,source id,source type,status,timestamp,time created\n' +
          'None,,,,,,,2010-09-23 17:06:59\n' +
          ',example_trait,no,health_intake.P_example_trait,Phenotypic survey,Created,2016-05-29 09:23:08,\n' +
          ',other_trait,yes,health_intake.P_other_trait,Phenotypic survey,Created,2019-01-02 03:04:05,\n',
        'order_history_Test_User.csv': 'email,order id,phone,price,product name,personalization,time created\nuser@example.com,123,5550100,$99.00,Personal Genome Service,Test User,2013-03-26 14:14:37\n',
        'lab_values_Test_User.csv': '# No data found\n',
      }),
    ]);
    expect(res.stats.survey_answers.inserted).toBe(2);
    const rows = runTomlQueries('23andme', sources);
    expect(rows.map((r: any) => [r.title, r.content, r.occurred_at]).sort()).toEqual([
      ['23andMe order: Personal Genome Service', '$99.00 for Test User', '2013-03-26T14:14:37Z'],
      ['23andMe survey answers: 2', 'Answered 2016 to 2019. Query the survey_answers table by concept.', '2019-01-02T03:04:05Z'],
    ]);
    expect(JSON.stringify(rows)).not.toContain('user@example.com');
  });

  test('variants into the genome table, one summary entry for search', async () => {
    const { sources } = sandbox();
    const lines = ['# This data file generated by 23andMe at: Mon Jan 01 00:00:00 2024', '# We are using reference human assembly build 37 (also known as Annotation Release 104).', '# rsid\tchromosome\tposition\tgenotype'];
    for (let i = 0; i < 1500; i++) lines.push(`rs${1000 + i}\t${(i % 22) + 1}\t${10000 + i}\t${i % 10 === 0 ? '--' : 'AG'}`);
    const [res] = await runIngest('23andme', [folder({ 'genome_Test_v5_Full_20240101.txt': lines.join('\n') })]);
    expect(res.stats.genome.inserted).toBe(1500);
    const [row] = runTomlQueries('23andme', sources);
    expect(row.title).toBe('23andMe raw data: 1,500 variants');
    expect(row.content).toBe('1,350 genotyped, 22 chromosomes, reference build 37. Query the genome table by rsid.');
  });

  test('ancestry segments and the family tree, with or without raw data', async () => {
    const { sources } = sandbox();
    const csv = ['Ancestry,Copy,Chromosome,Start Point,End Point', 'Example Region,1,chr1,100,5000', 'Example Region,2,chr1,100,900', 'Other Region,1,chr2,10,20'].join('\n');
    const tree = {
      trees: [
        {
          nodes: [
            { id: 'a', parent_ids: [], partner_ids: [], relationship_id: 'self', first_name: null, last_name: null },
            { id: 'b', parent_ids: [], partner_ids: [], relationship_id: 'maternal_grandmother', first_name: 'Ada', last_name: 'Example', url: 'https://example.com/b' },
          ],
        },
      ],
      health_trees: [],
      annotations: [],
      sharing: [],
    };
    const [res] = await runIngest('23andme', [
      folder({ 'Test_ancestry_composition_0.5.csv': csv, 'test_family_tree_download.json': JSON.stringify(tree) }),
    ]);
    expect(res.stats.ancestry_segments.inserted).toBe(3);
    expect(res.stats.family_tree.inserted).toBe(2);
    const rows = runTomlQueries('23andme', sources);
    const byTitle = Object.fromEntries(rows.map((r: any) => [r.title, r]));
    expect(byTitle['23andMe ancestry composition: 3 segments'].content).toBe(
      'Example Region, Other Region (confidence 0.5). Query the ancestry_segments table by chromosome.'
    );
    expect(byTitle['23andMe family tree: 2 people'].content).toBe('1 with a name. Query the family_tree table.');
    expect(byTitle['Ada Example'].content).toBe('Family tree: maternal grandmother');
    expect(byTitle['Ada Example'].url).toBe('https://example.com/b');

    // A newer download replaces the old segments and people.
    const csv2 = ['Ancestry,Copy,Chromosome,Start Point,End Point', 'Example Region,1,chr1,100,9000'].join('\n');
    const tree2 = { trees: [{ nodes: [tree.trees[0].nodes[0]] }] };
    await runIngest('23andme', [
      folder({ 'Test_ancestry_composition_0.5.csv': csv2, 'test_family_tree_download.json': JSON.stringify(tree2) }),
    ]);
    const titles = runTomlQueries('23andme', sources).map((r: any) => r.title).sort();
    expect(titles).toEqual(['23andMe ancestry composition: 1 segments', '23andMe family tree: 1 people']);
  });
});

describe('tumblr', () => {
  const page = (body: string, time: string, tags: string[] = []) =>
    `<!DOCTYPE HTML><html><head></head><body>${body}<div id="footer"><span id="timestamp"> ${time} </span>${tags.map((t) => `<span class="tag">${t}</span>`).join('')}</div></body></html>`;

  test('dates in local time, ordinal days and am/pm', () => {
    expect(parseTumblrTime('April 26th, 2009 1:28pm')).toBe(new Date(2009, 3, 26, 13, 28).toISOString());
    expect(parseTumblrTime('March 1st, 2012 12:05am')).toBe(new Date(2012, 2, 1, 0, 5).toISOString());
    expect(parseTumblrTime('yesterday')).toBeNull();
  });

  test('posts from nested folders, with blog name, type, tags and reblog source', async () => {
    const { sources } = sandbox();
    const dir = folder({
      'posts/html/101.html': page('<img src="../../media/101.jpg"/><div class="caption"><p><a href="https://other.example.com/post/9" class="tumblr_blog">other</a></p><p>A paper boat &amp; a pond</p></div>', 'April 26th, 2009 1:28pm', ['paper', 'boats']),
      'posts/html/102.html': page('<h1>On reading</h1><p>Notes about reading.</p>', 'February 17th, 2015 4:26pm'),
      'posts/html/103.html': page('&amp;hellip;a quoted line', 'May 2nd, 2009 9:00am'),
      'posts/html/submissions/104.html': page('<strong>&lt;a href=&quot;https://friend.example.com/&quot;&gt;friend&lt;/a&gt;:</strong> hello there', 'July 9th, 2012 11:48pm'),
      'conversations/convo_1_myblog_friend.html': '<html></html>',
      'conversations/convo_2_another-friend_myblog.html': '<html></html>',
    });
    await runIngest('tumblr', [dir]);
    const rows = runTomlQueries('tumblr', sources).sort((a: any, b: any) => a.external_id.localeCompare(b.external_id));
    expect(rows.map((r: any) => r.title)).toEqual(['A paper boat & a pond', 'On reading', '…a quoted line', 'friend : hello there']);
    expect(rows[0]).toMatchObject({ url: 'https://myblog.tumblr.com/post/101', occurred_at: new Date(2009, 3, 26, 13, 28).toISOString() });
    expect(rows[0].content).toContain('A paper boat & a pond');
    expect(rows[0].content).toContain('#paper #boats https://other.example.com/post/9');
    expect(rows[3].content).toContain('hello there');
  });

  test('post types and blog detection', () => {
    expect(parsePostHtml('1', page('<iframe src="https://player.example.com/1"></iframe><div class="caption">x</div>', 'May 2nd, 2009 9:00am')).type).toBe('video');
    expect(parsePostHtml('2', page('<p>words</p>', 'May 2nd, 2009 9:00am')).type).toBe('text');
    expect(parsePostHtml('3', page('<img src="../../media/3_0.jpg"/>', 'May 2nd, 2009 9:00am')).media).toEqual(['3_0.jpg']);
    expect(parsePostHtml('4', page('&lt;p&gt;An escaped quote&lt;/p&gt;', 'May 2nd, 2009 9:00am'))).toMatchObject({ type: 'quote', title: 'An escaped quote' });
    expect(blogFromConversations(['conversations/convo_1_solo_x.html'])).toBeNull();
  });

  const wxr = (items: string) =>
    `<?xml version="1.0"?><rss xmlns:wp="http://wordpress.org/export/1.2/"><channel>${items}</channel></rss>`;
  const item = (id: string, status: string, extra = '', key = 'tumblr_myblog_id') =>
    `<item><content:encoded><![CDATA[</item><wp:status>publish</wp:status>]]></content:encoded>${extra}<wp:status><![CDATA[${status}]]></wp:status><wp:postmeta><wp:meta_key>_other</wp:meta_key><wp:meta_value>5</wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key><![CDATA[${key}]]></wp:meta_key><wp:meta_value><![CDATA[${id}]]></wp:meta_value></wp:postmeta></item>`;

  test('statuses from a WordPress export', () => {
    const password = '<wp:post_password>x</wp:post_password>';
    const attachment = '<wp:post_type>attachment</wp:post_type>';
    const statuses = wordpressStatuses(
      wxr(
        item('1', 'publish') + item('2', 'private') + item('3', 'draft') + item('4', 'publish', password) +
          item('5', 'inherit', attachment) + item('6', 'publish', '', 'something_else') +
          item('7', 'private') + item('7', 'publish')
      )
    );
    expect(Object.fromEntries(statuses)).toEqual({ '1': 'publish', '2': 'private', '3': 'draft', '4': 'password', '7': 'private' });
  });

  test('a post is public only when its status says so, and a new export keeps the status', async () => {
    const { sources } = sandbox();
    const time = 'May 2nd, 2009 9:00am';
    const dir = folder(Object.fromEntries(['101', '102', '103', '104'].map((id) => [`posts/html/${id}.html`, page(`<p>post ${id}</p>`, time)])));
    const labels = () => Object.fromEntries(runTomlQueries('tumblr', sources).map((r: any) => [r.external_id, r.visibility]));
    await runIngest('tumblr', [dir]);
    expect(labels()).toEqual({ '101': 'private', '102': 'private', '103': 'private', '104': 'private' });

    const wp = folder({ 'site.xml': wxr(item('101', 'publish') + item('102', 'private') + item('103', 'draft') + item('999', 'publish')) });
    const [r] = await runIngest('tumblr', [join(wp, 'site.xml')]);
    expect(r.stats.posts).toEqual({ inserted: 0, updated: 3 });
    const expected = { '101': 'public', '102': 'private', '103': 'private', '104': 'private' };
    expect(labels()).toEqual(expected);
    await runIngest('tumblr', [dir]);
    expect(labels()).toEqual(expected);
  });

  test('a database from before statuses were kept still indexes, as private', async () => {
    const { sources } = sandbox();
    await runIngest('tumblr', [folder({ 'posts/html/101.html': page('<p>old</p>', 'May 2nd, 2009 9:00am') })]);
    const db = new Database(join(sources, 'tumblr/chronicle/chronicle.db'));
    db.exec('ALTER TABLE posts DROP COLUMN status');
    db.close();
    expect(runTomlQueries('tumblr', sources)).toMatchObject([{ external_id: '101', visibility: 'private' }]);
  });
});
