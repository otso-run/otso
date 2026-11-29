<script lang="ts">
  import { CATEGORIES, getSourceInfo } from '$lib/data/sources';
  import { getActionVerb } from '$lib/data/actions';
  import { safeHref } from '$lib/safe-html';
  import { dayOnly, fullWhen, isoDay } from '$lib/format';
  import { photoSrc } from '$lib/photos';

  interface Props {
    /** The record to show, or null for none. */
    documentId: number | null;
    /** The search it was found with; its words are marked in the text. */
    query?: string;
    /** When the row stood for several identical records: how many, and over what dates. */
    repeats?: { count: number; firstTs: number; lastTs: number } | null;
  }

  let { documentId, query = '', repeats = null }: Props = $props();

  let record = $state<Record<string, unknown> | null>(null);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let showAll = $state(false);
  let copied = $state('');
  /** Which picture is showing: the preferred one, the fallback, or none. */
  let photoStage = $state<'first' | 'second' | 'none'>('first');

  // Long records (a whole article, a long chat) open at this much text
  const PREVIEW_CHARS = 6000;

  // Arrowing down a list asks for each record on the way past, so wait a
  // moment, and drop any answer that arrives after the next one was asked for.
  $effect(() => {
    const id = documentId;
    showAll = false;
    copied = '';
    photoStage = 'first';
    if (id === null) {
      record = null;
      error = null;
      loading = false;
      return;
    }

    let cancelled = false;
    loading = true;
    error = null;
    const timer = setTimeout(() => {
      fetch(`/api/document/${id}`)
        .then((res) => {
          if (!res.ok) throw new Error('This record could not be found.');
          return res.json();
        })
        .then((data) => {
          if (!cancelled) record = data;
        })
        .catch((err) => {
          if (!cancelled) {
            record = null;
            error = err.message;
          }
        })
        .finally(() => {
          if (!cancelled) loading = false;
        });
    }, 90);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });

  const text = (v: unknown) => (typeof v === 'string' ? v : '');

  /** The same photo in the other photo library, from the document API. */
  function twinOf(v: unknown): { source: string; external_id: string; url: string | null } | null {
    if (!v || typeof v !== 'object') return null;
    const t = v as Record<string, unknown>;
    return typeof t.source === 'string' && typeof t.external_id === 'string'
      ? { source: t.source, external_id: t.external_id, url: typeof t.url === 'string' ? t.url : null }
      : null;
  }

  /** Where "Open original" goes, for sources where it's worth naming. */
  const OPEN_LABELS: Record<string, string> = { googlephotos: 'Open in Google Photos' };

  let view = $derived.by(() => {
    if (!record) return null;
    const source = text(record.source);
    const info = getSourceInfo(source);
    const ts = typeof record.ts === 'number' ? record.ts : 0;
    const title = text(record.title).trim();
    const content = text(record.content).trim();
    const twin = twinOf(record.photo_twin);
    const twinUrl = safeHref(twin?.url ?? '');
    // Apple Photos often keeps only a small render on this Mac (originals
    // stay in iCloud), so its Google copy, from the full original, is the
    // better picture to show large. The other one is the fallback.
    const order = twin ? (source === 'apple-photos' ? [twin, record] : [record, twin]) : [record];
    const shown = photoStage === 'none' ? null : (order[photoStage === 'second' ? 1 : 0] ?? null);
    return {
      label: info.label,
      color: CATEGORIES[info.cat]?.color ?? '#737373',
      verb: getActionVerb(text(record.entry_type), source),
      when: fullWhen(ts),
      day: ts > 0 ? isoDay(new Date(ts * 1000)) : '',
      title,
      content: content === title ? '' : content,
      url: safeHref(text(record.url)) ?? twinUrl,
      openLabel: OPEN_LABELS[safeHref(text(record.url)) ? source : (twin?.source ?? source)] ?? 'Open original',
      // A photo the server can't read (Apple Photos without Full Disk Access,
      // a Google photo missing from the zips) falls back to its other copy
      photo: shown ? photoSrc(shown, 'large') : null,
      // The list already loaded this one, so it shows while the big one loads
      thumb: photoSrc(record, 'thumb'),
      details: detailsOf(record.metadata)
    };
  });

  /** Source-specific details worth a line each: plain values and short lists. */
  function detailsOf(metadata: unknown): { label: string; value: string }[] {
    if (!metadata || typeof metadata !== 'object') return [];
    const rows: { label: string; value: string }[] = [];
    for (const [key, raw] of Object.entries(metadata as Record<string, unknown>)) {
      let value = '';
      if (typeof raw === 'string' || typeof raw === 'number') value = String(raw);
      else if (Array.isArray(raw)) value = raw.filter((v) => typeof v === 'string' || typeof v === 'number').join(', ');
      if (!value.trim() || value.length > 300) continue;
      const label = key.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
      rows.push({ label, value });
    }
    return rows.slice(0, 8);
  }

  let body = $derived(view ? (showAll ? view.content : view.content.slice(0, PREVIEW_CHARS)) : '');
  let cut = $derived(!!view && !showAll && view.content.length > PREVIEW_CHARS);

  /** The text split into plain and matching pieces, so matches can be marked without building HTML. */
  let pieces = $derived.by(() => {
    const terms = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => [...t].length > 1);
    if (!body || terms.length === 0) return [{ text: body, hit: false }];
    const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.join('|')})[\\p{L}\\p{N}]*`, 'giu');
    const out: { text: string; hit: boolean }[] = [];
    let last = 0;
    for (const m of body.matchAll(pattern)) {
      if (m.index > last) out.push({ text: body.slice(last, m.index), hit: false });
      out.push({ text: m[0], hit: true });
      last = m.index + m[0].length;
      if (out.length > 2000) break;
    }
    if (last < body.length) out.push({ text: body.slice(last), hit: false });
    return out;
  });

  async function copy(what: 'link' | 'text') {
    if (!view) return;
    const value = what === 'link' ? (view.url ?? '') : [view.title, view.content].filter(Boolean).join('\n\n');
    try {
      await navigator.clipboard.writeText(value);
      copied = what;
      setTimeout(() => (copied = ''), 1500);
    } catch {
      // No clipboard access (an insecure origin): nothing to do
    }
  }
</script>

{#if documentId === null}
  <p class="empty">Choose a result to read it here.</p>
{:else if error}
  <p class="empty" role="alert">{error}</p>
{:else if view}
  <article class="record" class:loading aria-busy={loading}>
    <div class="meta">
      <span class="dot" style:background={view.color}></span>
      <span>{view.label}</span>
      {#if view.verb}<span class="sep">·</span><span>{view.verb}</span>{/if}
      {#if view.when}<span class="when">{view.when}</span>{/if}
    </div>

    {#if view.photo && photoStage !== 'none'}
      <a class="photo" href={view.photo} target="_blank" rel="noopener" title="Open the full picture">
        <!-- The thumbnail is usually cached from the list already, so it shows at once under the bigger one -->
        <img
          src={view.photo}
          alt={view.title}
          decoding="async"
          style:background-image={view.thumb ? `url("${view.thumb}")` : undefined}
          onerror={() => (photoStage = photoStage === 'first' && twinOf(record?.photo_twin) ? 'second' : 'none')}
        />
      </a>
    {/if}

    {#if view.title}<h2>{view.title}</h2>{/if}

    {#if repeats && repeats.count > 1}
      <p class="repeats">
        {repeats.count} times{#if repeats.firstTs && repeats.lastTs && repeats.firstTs !== repeats.lastTs}, from {dayOnly(repeats.firstTs)} to {dayOnly(repeats.lastTs)}{/if}
      </p>
    {/if}

    {#if body}
      <p class="content">{#each pieces as piece}{#if piece.hit}<mark>{piece.text}</mark>{:else}{piece.text}{/if}{/each}{#if cut}…{/if}</p>
      {#if cut}
        <button class="more" onclick={() => (showAll = true)}>Show everything</button>
      {/if}
    {/if}

    {#if view.details.length > 0}
      <dl class="details">
        {#each view.details as detail}
          <dt>{detail.label}</dt>
          <dd>{detail.value}</dd>
        {/each}
      </dl>
    {/if}

    <div class="actions">
      {#if view.url}
        <a class="open-link" href={view.url} target="_blank" rel="noopener noreferrer">{view.openLabel} ↗</a>
        <button onclick={() => copy('link')}>{copied === 'link' ? 'Copied' : 'Copy link'}</button>
      {/if}
      {#if view.content || view.title}
        <button onclick={() => copy('text')}>{copied === 'text' ? 'Copied' : 'Copy text'}</button>
      {/if}
      {#if view.day}
        <a class="day-link" href="/day/{view.day}">See that day</a>
      {/if}
    </div>

    <details class="raw">
      <summary>Raw record</summary>
      <pre>{JSON.stringify(record, null, 2)}</pre>
    </details>
  </article>
{:else}
  <p class="empty">Loading…</p>
{/if}

<style>
  .empty {
    margin: 0;
    font-size: 13px;
    color: var(--text-2);
  }

  .record {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
    transition: opacity 0.1s;
  }

  .record.loading {
    opacity: 0.55;
  }

  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
    font-family: var(--mono);
    font-size: 12px;
    color: var(--text-2);
  }

  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }

  .when {
    margin-left: auto;
  }

  .photo {
    display: block;
    border-radius: 10px;
    overflow: hidden;
    background: var(--hover);
  }

  .photo img {
    display: block;
    width: 100%;
    max-height: 70vh;
    object-fit: contain;
    background-size: contain;
    background-position: center;
    background-repeat: no-repeat;
  }

  h2 {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
    line-height: 1.3;
    color: var(--text);
    overflow-wrap: anywhere;
  }

  .repeats {
    margin: -6px 0 0;
    font-size: 13px;
    color: var(--text-2);
  }

  .content {
    margin: 0;
    font-size: 15px;
    line-height: 1.6;
    color: var(--text-1);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  mark {
    background: transparent;
    color: var(--mark);
  }

  .more {
    align-self: flex-start;
    padding: 0;
    border: none;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }

  .details {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 4px 14px;
    margin: 0;
    font-size: 13px;
  }

  .details dt {
    color: var(--text-2);
  }

  .details dd {
    margin: 0;
    color: var(--text-1);
    overflow-wrap: anywhere;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .actions:empty {
    display: none;
  }

  .actions a,
  .actions button {
    display: inline-flex;
    align-items: center;
    height: 36px;
    padding: 0 14px;
    border-radius: 8px;
    border: 1px solid var(--line-2);
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 13px;
    text-decoration: none;
    white-space: nowrap;
    cursor: pointer;
  }

  .actions .open-link {
    border-color: var(--accent);
    background: var(--accent);
    color: #10201f;
    font-weight: 600;
  }

  .raw {
    padding-top: 12px;
    border-top: 1px solid var(--line);
    font-size: 12px;
    color: var(--text-2);
  }

  .raw summary {
    cursor: pointer;
  }

  .raw pre {
    margin: 10px 0 0;
    font-family: var(--mono);
    font-size: 11px;
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: var(--text-2);
  }

  @media (max-width: 720px), (max-width: 950px) and (pointer: coarse) {
    h2 {
      font-size: 17px;
    }

    .content {
      font-size: 14px;
    }

    .actions a,
    .actions button {
      height: 44px;
      flex: 1;
      justify-content: center;
      border-radius: 12px;
    }
  }
</style>
