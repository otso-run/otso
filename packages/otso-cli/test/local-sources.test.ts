import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { runIngest, runSync } from '../src/core/runner.js';
import { webUrl } from '../src/connectors/git.js';
import { runTomlQueries, sandbox, writeFiles } from './helpers.js';

// Synthetic data only: made-up people, sessions, commits and documents.
const realHome = process.env.HOME;
let home = '';
function fakeHome() {
  home = mkdtempSync(join(tmpdir(), 'otso-home-'));
  process.env.HOME = home;
  return home;
}
afterEach(() => {
  process.env.HOME = realHome;
});

describe('contacts', () => {
  test('every account database, merged by Contacts id; a vCard from Contacts lines up with it', async () => {
    const { sources } = sandbox();
    fakeHome();
    const mk = (dir: string, people: [number, string, string, string, string][]) => {
      mkdirSync(dir, { recursive: true });
      const db = new Database(join(dir, 'AddressBook-v22.abcddb'));
      db.exec(`CREATE TABLE ZABCDRECORD (Z_PK INTEGER, ZUNIQUEID TEXT, ZFIRSTNAME TEXT, ZLASTNAME TEXT, ZORGANIZATION TEXT, ZJOBTITLE TEXT, ZMODIFICATIONDATE REAL, ZNAME TEXT);
        CREATE TABLE ZABCDEMAILADDRESS (ZOWNER INTEGER, ZADDRESS TEXT);
        CREATE TABLE ZABCDPHONENUMBER (ZOWNER INTEGER, ZFULLNUMBER TEXT);
        CREATE TABLE ZABCDNOTE (ZCONTACT INTEGER, ZTEXT TEXT);`);
      for (const [pk, uid, first, last, email] of people) {
        db.query('INSERT INTO ZABCDRECORD (Z_PK, ZUNIQUEID, ZFIRSTNAME, ZLASTNAME, ZORGANIZATION, ZMODIFICATIONDATE) VALUES (?, ?, ?, ?, ?, ?)').run(pk, uid, first, last, 'Example Org', 700000000);
        db.query('INSERT INTO ZABCDEMAILADDRESS VALUES (?, ?)').run(pk, email);
      }
      // A group has a name but no person fields.
      db.query("INSERT INTO ZABCDRECORD (Z_PK, ZUNIQUEID, ZNAME) VALUES (99, 'G:ABGroup', 'Friends')").run();
      db.close();
    };
    const root = join(home, 'Library/Application Support/AddressBook');
    mk(join(root, 'Sources/AAA'), [[1, 'P1:ABPerson', 'Alex', 'Example', 'alex@example.com']]);
    mk(join(root, 'Sources/BBB'), [[1, 'P1:ABPerson', 'Alex', 'Example', 'Alex@Work.example'], [2, 'P2:ABPerson', 'Sam', 'Sample', 'sam@example.com']]);
    await runSync('contacts');
    let rows = runTomlQueries('contacts', sources);
    expect(rows.map((r: any) => r.title).sort()).toEqual(['Alex Example', 'Sam Sample']);
    const alex = rows.find((r: any) => r.title === 'Alex Example').content;
    expect(alex).toContain('alex@example.com');
    expect(alex).toContain('alex@work.example');

    const vcf = writeFiles(mkdtempSync(join(tmpdir(), 'otso-vcf-')), {
      'export.vcf': 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Alex Example\r\nEMAIL:alex@example.com\r\nX-ABUID:P1:ABPerson\r\nEND:VCARD\r\nBEGIN:VCARD\r\nVERSION:3.0\r\nFN:Riley Other\r\nTEL:+1 555 0100\r\nEND:VCARD\r\n',
    });
    await runIngest('contacts', [join(vcf, 'export.vcf')]);
    rows = runTomlQueries('contacts', sources);
    expect(rows.map((r: any) => r.title).sort()).toEqual(['Alex Example', 'Riley Other', 'Sam Sample']);

    // A second Mac with a different address book doesn't delete the first one's people.
    const firstHome = home;
    const device = process.env.OTSO_DEVICE;
    try {
      process.env.OTSO_DEVICE = 'other-mac';
      fakeHome();
      mk(join(home, 'Library/Application Support/AddressBook/Sources/CCC'), [[1, 'P9:ABPerson', 'Jo', 'Second', 'jo@example.com']]);
      await runSync('contacts');
      rows = runTomlQueries('contacts', sources);
      expect(rows.map((r: any) => r.title).sort()).toEqual(['Alex Example', 'Jo Second', 'Riley Other', 'Sam Sample']);
    } finally {
      process.env.OTSO_DEVICE = device;
    }

    // Someone deleted on the first Mac goes, as long as no other Mac has them.
    process.env.HOME = firstHome;
    const db = new Database(join(firstHome, 'Library/Application Support/AddressBook/Sources/BBB/AddressBook-v22.abcddb'));
    db.query("DELETE FROM ZABCDRECORD WHERE ZUNIQUEID = 'P2:ABPerson'").run();
    db.close();
    await runSync('contacts');
    rows = runTomlQueries('contacts', sources);
    expect(rows.map((r: any) => r.title).sort()).toEqual(['Alex Example', 'Jo Second', 'Riley Other']);
  });
});

describe('agent sessions', () => {
  test('Claude Code and Codex sessions, prompts and answers only; unchanged files are not re-read', async () => {
    const { sources } = sandbox();
    fakeHome();
    const cc = join(home, '.claude/projects/-work-demo/s1.jsonl');
    writeFiles(home, {
      '.claude/projects/-work-demo/s1.jsonl': [
        { type: 'summary', summary: 'Fix the login button' },
        { type: 'user', sessionId: 's1', cwd: '/work/demo', gitBranch: 'main', timestamp: '2024-05-01T10:00:00Z', message: { role: 'user', content: 'The login button does nothing <system-reminder>secret context</system-reminder>' } },
        { type: 'assistant', timestamp: '2024-05-01T10:00:05Z', message: { role: 'assistant', model: 'test-model', content: [{ type: 'text', text: 'Looking at the handler.' }, { type: 'tool_use', name: 'Read', input: { path: 'a.ts' } }] } },
        { type: 'user', timestamp: '2024-05-01T10:00:06Z', message: { role: 'user', content: [{ type: 'tool_result', content: 'FILE CONTENTS' }] } },
      ].map((l) => JSON.stringify(l)).join('\n'),
      '.codex/sessions/2024/05/02/rollout-2024-05-02T09-00-00-abc.jsonl': [
        { timestamp: '2024-05-02T09:00:00Z', type: 'session_meta', payload: { id: 'abc', cwd: '/work/other', git: { branch: 'dev' } } },
        { timestamp: '2024-05-02T09:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add a test' }] } },
        { timestamp: '2024-05-02T09:00:09Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Added one.' }] } },
      ].map((l) => JSON.stringify(l)).join('\n'),
    });
    const first = await runSync('agent-sessions');
    expect(first.source).toBe('agent-sessions-test-mac');
    const rows = runTomlQueries('agent-sessions', sources, undefined, 'agent-sessions-test-mac/chronicle/chronicle.db');
    const claude = rows.find((r: any) => r.title === 'Fix the login button');
    expect(claude.content).toBe('demo\nYou: The login button does nothing\n\nClaude: Looking at the handler.');
    expect(claude.occurred_at).toBe('2024-05-01T10:00:00Z');
    expect(JSON.parse(claude.metadata)).toMatchObject({ agent: 'Claude Code', branch: 'main', model: 'test-model' });
    expect(rows.find((r: any) => r.title === 'Add a test').content).toBe('other\nYou: Add a test\n\nCodex: Added one.');

    const again = await runSync('agent-sessions');
    expect(again.stats.events).toEqual({ inserted: 0, updated: 0 });
    // Claude Code clears old transcripts; otso keeps them.
    utimesSync(cc, new Date(), new Date(Date.now() + 5000));
    const { rmSync } = await import('node:fs');
    rmSync(cc);
    await runSync('agent-sessions');
    expect(runTomlQueries('agent-sessions', sources, undefined, 'agent-sessions-test-mac/chronicle/chronicle.db')).toHaveLength(2);
  });
});

describe('git', () => {
  test('your commits in repositories under the roots, linked to the remote', async () => {
    const { sources } = sandbox();
    fakeHome();
    const repo = join(home, 'GitHub', 'demo');
    mkdirSync(repo, { recursive: true });
    const g = (...args: string[]) => execa('git', ['-C', repo, ...args], { env: { GIT_CONFIG_GLOBAL: join(home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' } });
    writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Test User\n\temail = me@example.com\n[init]\n\tdefaultBranch = main\n');
    process.env.GIT_CONFIG_GLOBAL = join(home, '.gitconfig');
    try {
      await g('init', '-q');
      await g('remote', 'add', 'origin', 'git@github.com:example/demo.git');
      writeFileSync(join(repo, 'a.txt'), 'one\n');
      await g('add', '.');
      await g('commit', '-q', '-m', 'Add a.txt', '-m', 'With a body line.');
      writeFileSync(join(repo, 'b.txt'), 'two\n');
      await g('add', '.');
      await g('-c', 'user.email=someone@example.org', 'commit', '-q', '-m', 'Not mine');
      await runSync('git');

      // A repository cloned after that sync still brings in its old history.
      const old = join(home, 'GitHub', 'older');
      mkdirSync(old, { recursive: true });
      const env = { GIT_CONFIG_GLOBAL: join(home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' };
      await execa('git', ['-C', old, 'init', '-q'], { env });
      writeFileSync(join(old, 'c.txt'), 'three\n');
      await execa('git', ['-C', old, 'add', '.'], { env });
      await execa('git', ['-C', old, 'commit', '-q', '-m', 'Old work'], { env });
      await runSync('git');
    } finally {
      delete process.env.GIT_CONFIG_GLOBAL;
    }
    const all = runTomlQueries('git', sources);
    expect(all.map((r: any) => r.title).sort()).toEqual(['example/demo: Add a.txt', 'older: Old work']);
    const rows = all.filter((r: any) => r.title.startsWith('example/'));
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe('example/demo: Add a.txt');
    expect(rows[0].content).toBe('With a body line.\n1 file changed, 1 insertion(+)');
    expect(rows[0].url).toStartWith('https://github.com/example/demo/commit/');
  });

  test('remote urls', () => {
    expect(webUrl('git@github.com:a/b.git')).toBe('https://github.com/a/b');
    expect(webUrl('https://token@github.com/a/b.git')).toBe('https://github.com/a/b');
    expect(webUrl('/srv/git/b.git')).toBeNull();
  });
});

describe('remarkable', () => {
  test('documents with folder path, tags and highlights; trash and deleted skipped', async () => {
    const { sources } = sandbox();
    fakeHome();
    const id = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
    const dir = 'Library/Containers/com.remarkable.desktop/Data/Library/Application Support/remarkable/desktop';
    writeFiles(join(home, dir), {
      [`${id(1)}.metadata`]: JSON.stringify({ type: 'CollectionType', visibleName: 'Reading', parent: '' }),
      [`${id(2)}.metadata`]: JSON.stringify({ type: 'DocumentType', visibleName: 'A Paper', parent: id(1), lastModified: '1714560000000' }),
      [`${id(2)}.content`]: JSON.stringify({ fileType: 'pdf', pageCount: 12, tags: [{ name: 'research' }] }),
      [`${id(2)}.highlights/page-1.json`]: JSON.stringify({ highlights: [[{ text: 'an important sentence', start: 0, length: 21 }]] }),
      [`${id(3)}.metadata`]: JSON.stringify({ type: 'DocumentType', visibleName: 'Thrown away', parent: 'trash', lastModified: '1714560000000' }),
      [`${id(4)}.metadata`]: JSON.stringify({ type: 'DocumentType', visibleName: 'Sketches', parent: '', createdTime: '0', lastModified: '1714560000000' }),
      [`${id(4)}.content`]: JSON.stringify({ fileType: 'notebook', pageCount: 3 }),
    });
    await runSync('remarkable');
    const rows = runTomlQueries('remarkable', sources);
    expect(rows.map((r: any) => r.title).sort()).toEqual(['A Paper', 'Sketches']);
    const paper = rows.find((r: any) => r.title === 'A Paper');
    expect(paper.content).toBe('Reading\n\nresearch\nan important sentence');
    expect(paper.occurred_at).toBe('2024-05-01T10:40:00Z');
    // A created time of 0 is not a date: the last change stands in for it
    expect(rows.find((r: any) => r.title === 'Sketches').occurred_at).toBe('2024-05-01T10:40:00Z');
  });
});
