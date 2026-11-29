import { describe, expect, test } from 'bun:test';
import { createGitHubStore, GitHubStoreError } from '../src/store';

const realDate = (path: string) => { const m = path.match(/^notes\/(\d{4}-\d{2}-\d{2})-[^/]+\.md$/u); return !!m && new Date(`${m[1]}T00:00:00Z`).toISOString().slice(0, 10) === m[1]; };
const config = { owner: 'example-owner', repo: 'content-test', branch: 'feature/posts', token: 'test-secret', allowPath: realDate };
const path = 'notes/2026-11-06-月.md';
const base64 = (text: string) => btoa(Array.from(new TextEncoder().encode(text), b => String.fromCharCode(b)).join(''));

describe('publishing GitHub store', () => {
  test('uses an expected branch head for atomic cross-file publication', async () => {
    const store = createGitHubStore(config, async (url, init) => {
      if (init.method === 'GET') return Response.json({ object: { sha: 'branch-before' } });
      expect(url).toBe('https://api.github.com/graphql');
      const input = JSON.parse(init.body as string).variables.input;
      expect(input.expectedHeadOid).toBe('branch-before');
      expect(input.branch).toEqual({ repositoryNameWithOwner: 'example-owner/content-test', branchName: 'feature/posts' });
      expect(input.fileChanges.additions).toEqual([{ path, contents: base64('Atomic') }]);
      return Response.json({ data: { createCommitOnBranch: { commit: { oid: 'branch-after' } } } });
    });
    const head = await store.head();
    const result = await store.write(path, 'Atomic', { expectedHead: head, message: 'Publish' });
    expect(result.commit).toBe('branch-after');
    expect(result.sha).toMatch(/^[a-f0-9]{40}$/);
  });

  test('reports a moved branch as a conflict without retrying', async () => {
    const store = createGitHubStore(config, async () => Response.json({ errors: [{ type: 'STALE_DATA', message: 'Expected branch to point to another revision' }] }));
    await expect(store.write(path, 'x', { expectedHead: 'old-head', message: 'Publish' })).rejects.toMatchObject({ outcome: 'conflict' });
  });

  test('reads the configured branch and UTF-8 file with a revision and no caching', async () => {
    const store = createGitHubStore(config, async (url, init) => {
      expect(url).toBe('https://api.github.com/repos/example-owner/content-test/contents/notes/2026-11-06-%E6%9C%88.md?ref=feature%2Fposts');
      expect(init.cache).toBe('no-store');
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer test-secret');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      return Response.json({ type: 'file', path, sha: 'original-sha', encoding: 'base64', content: base64('Hello 月 👋') });
    });
    expect(await store.read(path)).toEqual({ path, sha: 'original-sha', content: 'Hello 月 👋' });
  });

  test('returns null for 404 but keeps upstream errors distinct', async () => {
    expect(await createGitHubStore(config, async () => new Response(null, { status: 404 })).read(path)).toBeNull();
    for (const status of [401, 403, 429, 500]) {
      try {
        await createGitHubStore(config, async () => new Response('sensitive upstream body', { status })).read(path);
        throw new Error('Expected failure');
      } catch (error) {
        expect(error).toBeInstanceOf(GitHubStoreError);
        expect((error as GitHubStoreError).status).toBe(status);
        expect(String(error)).not.toContain('sensitive');
      }
    }
  });

  test('uses the caller revision for writes and returns both new revisions', async () => {
    const store = createGitHubStore(config, async (_url, init) => {
      expect(init.method).toBe('PUT');
      expect(JSON.parse(init.body as string)).toEqual({ message: 'Edit note', branch: 'feature/posts', sha: 'original-sha', content: base64('Updated 月') });
      return Response.json({ content: { sha: 'new-blob' }, commit: { sha: 'new-commit' } });
    });
    expect(await store.write(path, 'Updated 月', { sha: 'original-sha', message: 'Edit note' })).toEqual({ sha: 'new-blob', commit: 'new-commit' });
  });

  test('omits SHA for create, without needing a Buffer global', async () => {
    const original = globalThis.Buffer;
    let body: Record<string, unknown> = {};
    const response = new Response(JSON.stringify({ content: { sha: 'new-blob' }, commit: { sha: 'new-commit' } }));
    try {
      Object.defineProperty(globalThis, 'Buffer', { value: undefined, configurable: true, writable: true });
      const store = createGitHubStore(config, async (_url, init) => { body = JSON.parse(init.body as string); return response; });
      await store.write(path, '👋', { message: 'Create note' });
      expect(body).not.toHaveProperty('sha');
      expect(body.content).toBe(base64('👋'));
    } finally { globalThis.Buffer = original; }
  });

  test('does not retry conflicts, rejections, or ambiguous writes', async () => {
    for (const status of [409, 422, 503]) {
      let calls = 0;
      const store = createGitHubStore(config, async () => { calls++; return new Response(null, { status }); });
      await expect(store.write(path, 'hello', { message: 'Create' })).rejects.toBeInstanceOf(GitHubStoreError);
      expect(calls).toBe(1);
    }
    let calls = 0;
    const store = createGitHubStore(config, async () => { calls++; throw new Error('Timeout containing secret'); });
    try { await store.write(path, 'hello', { message: 'Create' }); }
    catch (error) {
      expect((error as GitHubStoreError).outcome).toBe('unknown');
      expect(String(error)).not.toContain('secret');
    }
    expect(calls).toBe(1);
  });

  test('rejects unsafe paths, impossible dates, empty revisions, and oversized content before fetching', async () => {
    let calls = 0;
    const store = createGitHubStore(config, async () => { calls++; return new Response(); });
    for (const invalid of ['../secrets', 'notes/../config.md', 'other/2026-11-06-x.md', 'notes/2026-02-30-x.md', 'notes/2026-11-06-%2e%2e.md', 'notes/2026-11-06-a\\b.md']) {
      await expect(store.read(invalid)).rejects.toThrow();
      await expect(store.write(invalid, 'x', { message: 'Create' })).rejects.toThrow();
    }
    await expect(store.write(path, 'x', { sha: '', message: 'Edit' })).rejects.toThrow();
    await expect(store.write(path, 'x'.repeat(1024 * 1024 + 1), { message: 'Create' })).rejects.toThrow();
    expect(calls).toBe(0);
  });

  test('rejects malformed upstream file and write responses', async () => {
    for (const value of [{ type: 'dir' }, { type: 'file', path, sha: 'sha', encoding: 'none' }, { type: 'file', path: 'wrong', sha: 'sha', encoding: 'base64', content: 'eA==' }]) {
      await expect(createGitHubStore(config, async () => Response.json(value)).read(path)).rejects.toThrow();
    }
    await expect(createGitHubStore(config, async () => Response.json({})).write(path, 'x', { message: 'Create' })).rejects.toThrow();
  });
});

describe('GitHub store plugin', () => {
  test('provides the content store and reaches only api.github.com', async () => {
    const { createKit, memoryPlatform, CONTENT_STORE, DRAFTS_STORE } = await import('@otso/core');
    const { githubStore, githubDraftsStore } = await import('../src/index');
    const calls: string[] = [];
    const kit = await createKit({
      me: 'https://example.com/', platform: memoryPlatform(),
      plugins: [githubStore({ owner: 'example-owner', repo: 'content', token: 'hunter2token' }), githubDraftsStore({ owner: 'example-owner', repo: 'drafts', token: 'hunter2token' })],
      fetch: (async (url: string) => { calls.push(url); return Response.json({ object: { sha: 'head-1' } }); }) as typeof fetch
    });
    expect(await kit.use(CONTENT_STORE)!().head()).toBe('head-1');
    expect(await kit.use(DRAFTS_STORE)!().head()).toBe('head-1');
    expect(calls).toEqual(['https://api.github.com/repos/example-owner/content/git/ref/heads/main', 'https://api.github.com/repos/example-owner/drafts/git/ref/heads/main']);
    expect(JSON.stringify(kit.describe())).not.toContain('hunter2token');
    await expect(createKit({ me: 'https://example.com/', platform: memoryPlatform(), plugins: [githubStore({ owner: '../x', repo: 'content', token: 'hunter2token' })] })).rejects.toThrow('Invalid GitHub repository');
  });
});

import * as runner from 'bun:test';
import { manifestContract } from '@otso/testkit';
import { githubStore, githubDraftsStore } from '../src/index';
manifestContract(runner, githubStore);
manifestContract(runner, githubDraftsStore);
