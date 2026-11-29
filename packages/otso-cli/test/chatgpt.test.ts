import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanText, codexTaskDate, conversationRows, visibleMessages } from '../src/connectors/chatgpt.js';
import { runIngest } from '../src/core/runner.js';
import { runTomlQueries, sandbox, writeFiles } from './helpers.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'otso-chatgpt-'));

// All data below is made up.
const msg = (id: string, role: string, parts: unknown[], extra: Record<string, unknown> = {}) => ({
  id,
  author: { role },
  create_time: 1700000000,
  content: { content_type: 'text', parts },
  metadata: {},
  recipient: 'all',
  ...extra,
});

/** A conversation where the second answer was regenerated; current_node is on the new branch. */
function branchedConversation() {
  return {
    id: 'conv-1',
    conversation_id: 'conv-1',
    title: 'Soup ideas',
    create_time: 1700000000.5,
    update_time: 1700000600,
    current_node: 'a2',
    default_model_slug: 'gpt-test',
    is_archived: false,
    mapping: {
      root: { id: 'root', parent: null, message: null },
      sys: { id: 'sys', parent: 'root', message: msg('sys', 'system', ['You are helpful']) },
      u1: { id: 'u1', parent: 'sys', message: msg('u1', 'user', ['What soup goes with rye bread?']) },
      think: {
        id: 'think',
        parent: 'u1',
        message: { ...msg('think', 'assistant', []), content: { content_type: 'thoughts', thoughts: [{ content: 'hmm' }] } },
      },
      a1: { id: 'a1', parent: 'think', message: msg('a1', 'assistant', ['Old answer']) },
      a2: {
        id: 'a2',
        parent: 'think',
        message: msg('a2', 'assistant', ['Try entity["dish","Borscht",0] with dillciteturn0search1.']),
      },
    },
  };
}

function voiceConversation() {
  return {
    id: 'conv-2',
    title: 'Voice chat',
    create_time: 1710000000,
    update_time: 1710000100,
    current_node: 'v2',
    mapping: {
      v1: {
        id: 'v1',
        parent: null,
        message: {
          ...msg('v1', 'user', []),
          content: {
            content_type: 'multimodal_text',
            parts: [
              { content_type: 'audio_transcription', text: 'How long do I boil an egg?' },
              { content_type: 'audio_asset_pointer', asset_pointer: 'file-x' },
            ],
          },
          metadata: { attachments: [{ name: 'recipe.pdf' }] },
        },
      },
      v2: { id: 'v2', parent: 'v1', message: msg('v2', 'assistant', ['About nine minutes.']) },
    },
  };
}

describe('chatgpt export', () => {
  test('follows the branch on screen and skips system, reasoning and markup', () => {
    const shown = visibleMessages(branchedConversation()).map((m) => m.id);
    expect(shown).toEqual(['u1', 'a2']);
    const [row] = conversationRows([branchedConversation()]);
    expect(row).toMatchObject({
      id: 'conv-1',
      title: 'Soup ideas',
      model: 'gpt-test',
      message_count: 2,
      summary: 'What soup goes with rye bread?',
      created_at: '2023-11-14T22:13:20.500Z',
    });
    expect(row.transcript).toBe('Me: What soup goes with rye bread?\n\nChatGPT: Try Borscht with dill.');
  });

  test('voice transcripts and attachment names', () => {
    const [row] = conversationRows([voiceConversation()]);
    expect(row.transcript).toBe('Me: How long do I boil an egg?\n[attached: recipe.pdf]\n\nChatGPT: About nine minutes.');
  });

  test('markup and dates', () => {
    expect(cleanText('anavlistxyb')).toBe('ab');
    expect(codexTaskDate('task_e_6841a000aaaaaaaaaaaaaaaaaaaaaaaa')).toBe(new Date(0x6841a000 * 1000).toISOString());
    expect(codexTaskDate('nonsense')).toBeNull();
  });

  test('sharded zip: every part lands in a table the sources.toml queries read', async () => {
    const { sources } = sandbox();
    const dir = writeFiles(tmp(), {
      'conversations-000.json': JSON.stringify([branchedConversation()]),
      'conversations-001.json': JSON.stringify([voiceConversation()]),
      'codex.json': JSON.stringify([
        {
          id: 'task_e_6841a000aaaaaaaaaaaaaaaaaaaaaaaa',
          title: 'Fix the flaky test',
          archived: false,
          turns: [
            { id: 't1', role: 'user', input_items: [{ type: 'message', role: 'user', content: [{ content_type: 'text', text: 'Fix the flaky test' }] }] },
            {
              id: 't2',
              role: 'assistant',
              output_items: [
                { type: 'partial_repo_snapshot', files: [] },
                { type: 'message', role: 'assistant', content: [{ content_type: 'text', text: 'Added a retry' }, { content_type: 'repo_file_citation' }] },
              ],
            },
          ],
        },
      ]),
      'group_chats.json': JSON.stringify({
        chats: [
          {
            id: 'g1',
            name: 'Trip',
            created_at: '2025-07-01T10:00:00+00:00',
            last_action_at: '2025-07-01T11:00:00+00:00',
            members: [{ id: 'm1' }, { id: 'm2' }],
            messages: [
              { id: 'x2', role: 'assistant', text: 'Book the train', created_at: '2025-07-01T10:05:00+00:00' },
              { id: 'x1', role: 'user', text: 'Train or bus?', created_at: '2025-07-01T10:00:00+00:00' },
            ],
          },
        ],
      }),
      'pages/page_p1/metadata.json': JSON.stringify({ page_id: 'page_p1', created_at: '2025-08-01T00:00:00Z', updated_at: '2025-08-02T00:00:00Z', deleted_at: null }),
      'pages/page_p1/content/current.json': JSON.stringify({ projection: { title: 'Packing list', materialized_search_text: 'Socks, charger' } }),
      'library_files.json': JSON.stringify([
        { id: 'lf1', file_name: 'notes.md', library_file_category: 'text', mime_type: 'text/markdown', file_size_bytes: 10, file_upload_time: '2025-09-01T00:00:00Z' },
        { id: 'lf2', file_name: 'gone.md', trashed_at: '2025-09-02T00:00:00Z' },
      ]),
      'user_settings.json': JSON.stringify([{ announcements: {} }]),
    });
    const zip = join(tmp(), 'abc123-2025-10-01-12-00-00-def456.zip');
    execFileSync('zip', ['-qr', zip, '.'], { cwd: dir });

    const [first] = await runIngest('chatgpt', [zip]);
    expect(first.stats.conversations.inserted).toBe(2);
    const [second] = await runIngest('chatgpt', [zip]);
    for (const s of Object.values(second.stats)) expect(s.inserted).toBe(0);

    const rows = runTomlQueries('chatgpt', sources);
    for (const r of rows) {
      expect(r.external_id).toBeTruthy();
      expect(r.occurred_at).toBeTruthy();
    }
    const byId = Object.fromEntries(rows.map((r: any) => [r.external_id, r]));
    expect(Object.keys(byId).sort()).toEqual(['codex:task_e_6841a000aaaaaaaaaaaaaaaaaaaaaaaa', 'conv-1', 'conv-2', 'file:lf1', 'group:g1', 'page:page_p1']);
    expect(byId['conv-1'].url).toBe('https://chatgpt.com/c/conv-1');
    expect(byId['codex:task_e_6841a000aaaaaaaaaaaaaaaaaaaaaaaa']).toMatchObject({
      title: 'Codex: Fix the flaky test',
      content: 'Me: Fix the flaky test\n\nCodex: Added a retry',
    });
    expect(byId['group:g1'].content).toBe('Member: Train or bus?\n\nChatGPT: Book the train');
    expect(byId['page:page_p1']).toMatchObject({ title: 'Packing list', content: 'Socks, charger', occurred_at: '2025-08-01T00:00:00.000Z' });
    expect(byId['file:lf1'].title).toBe('notes.md');
  });
});
