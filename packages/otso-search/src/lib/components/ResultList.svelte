<script lang="ts" module>
  import { groupLabel } from '$lib/format';

  export interface SearchResult {
    id: number;
    source: string;
    entry_type: string;
    title: string;
    snippet: string;
    ts: number;
    url: string | null;
    /** The source's own id; photos are fetched by it. */
    external_id?: string | null;
    rank: number;
  }

  /** One line of the list: a result, with any identical results that followed it folded in. */
  export interface ListRow {
    result: SearchResult;
    /** How many results this row stands for. */
    count: number;
    /** The earliest and latest of them, in epoch seconds. */
    firstTs: number;
    lastTs: number;
    /** The heading to print above this row, when it starts a new group. */
    heading: string | null;
  }

  // The same record again, not merely the same title: messages in one
  // conversation share a title and have no link, but say different things.
  const sameThing = (a: SearchResult, b: SearchResult) =>
    !!a.title &&
    a.source === b.source &&
    a.entry_type === b.entry_type &&
    a.title === b.title &&
    (a.url ?? '') === (b.url ?? '') &&
    a.snippet === b.snippet;

  /**
   * Folds runs of identical results (the same page visited again, a song on
   * repeat) into one row, and marks where the date headings go.
   */
  export function toRows(results: SearchResult[], grouped: boolean, now = new Date()): ListRow[] {
    const rows: ListRow[] = [];
    let lastHeading: string | null = null;
    for (const result of results) {
      const prev = rows[rows.length - 1];
      if (prev && sameThing(prev.result, result)) {
        prev.count++;
        if (result.ts) {
          prev.firstTs = prev.firstTs ? Math.min(prev.firstTs, result.ts) : result.ts;
          prev.lastTs = Math.max(prev.lastTs, result.ts);
        }
        continue;
      }
      let heading: string | null = null;
      if (grouped) {
        const label = groupLabel(result.ts, now);
        if (label !== lastHeading) heading = lastHeading = label;
      }
      rows.push({ result, count: 1, firstTs: result.ts, lastTs: result.ts, heading });
    }
    return rows;
  }

</script>

<script lang="ts">
  import { CATEGORIES, getSourceInfo } from '$lib/data/sources';
  import { highlighted, safeHref } from '$lib/safe-html';
  import { shortWhen } from '$lib/format';
  import { photoSrc } from '$lib/photos';

  interface Props {
    rows: ListRow[];
    selectedIdx?: number;
    /** Whether the highlighted row is shown as chosen (a record is open beside the list). */
    showSelection?: boolean;
    onLoadMore?: () => void;
    onRowClick?: (index: number) => void;
  }

  let { rows = [], selectedIdx = 0, showSelection = true, onLoadMore, onRowClick }: Props = $props();

  // The page (not this element) is what scrolls, so watch a sentinel at the
  // end of the list to know when to fetch the next page.
  let sentinel: HTMLDivElement | null = $state(null);

  $effect(() => {
    if (!sentinel || rows.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onLoadMore?.();
      },
      { rootMargin: '800px 0px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  });

  // Moving the highlight with the keyboard keeps it on screen. A click or the
  // first page of a new search doesn't scroll.
  let container: HTMLDivElement | null = $state(null);
  let lastIdx = 0;

  $effect(() => {
    const idx = selectedIdx;
    if (idx === lastIdx) return;
    lastIdx = idx;
    container?.querySelector<HTMLElement>(`.row[data-index="${idx}"]`)?.scrollIntoView({ block: 'nearest' });
  });

  /** A record with no title shows the start of its text instead. */
  function titleOf(result: SearchResult): string {
    return result.title?.trim() ? highlighted(result.title) : '';
  }

  // Thumbnails that failed to load (not found, no access) collapse instead of
  // leaving a broken image in the row
  let missing = $state(new Set<string>());
</script>

<div class="list" bind:this={container}>
  {#each rows as row, index (row.result.id)}
    {@const result = row.result}
    {@const info = getSourceInfo(result.source)}
    {@const title = titleOf(result)}
    {@const thumb = photoSrc(result)}
    {#if row.heading}
      <h2 class="heading">{row.heading}</h2>
    {/if}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="row"
      class:selected={showSelection && index === selectedIdx}
      class:has-thumb={!!thumb && !missing.has(thumb)}
      data-index={index}
      onclick={() => onRowClick?.(index)}
    >
      <span class="col-source">
        <span class="dot" style:background={CATEGORIES[info.cat]?.color ?? '#737373'}></span>
        <span class="source-name">{info.label}</span>
      </span>
      {#if thumb && !missing.has(thumb)}
        <img
          class="thumb"
          src={thumb}
          alt=""
          loading="lazy"
          decoding="async"
          onerror={() => (missing = new Set(missing).add(thumb))}
        />
      {/if}
      <span class="col-title" class:untitled={!title}>
        {#if title}{@html title}{:else}{@html highlighted(result.snippet) || 'Untitled'}{/if}
        {#if row.count > 1}<span class="count">×{row.count}</span>{/if}
      </span>
      <span class="col-snippet">{#if title}{@html highlighted(result.snippet)}{/if}</span>
      <span class="col-date">
        {shortWhen(row.lastTs)}
        {#if safeHref(result.url)}
          <a
            href={safeHref(result.url)}
            target="_blank"
            rel="noopener noreferrer"
            class="external-link"
            title={result.url}
            aria-label="Open the original"
            onclick={(e) => e.stopPropagation()}
          >↗</a>
        {/if}
      </span>
    </div>
  {/each}
  <div class="sentinel" bind:this={sentinel} aria-hidden="true"></div>
</div>

<style>
  .list {
    flex: 1;
    min-width: 0;
  }

  .heading {
    margin: 0;
    padding: 18px 20px 6px;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-2);
  }

  .row {
    /* Clear of the sticky search header and the timeline when scrolled to */
    scroll-margin: 140px 0 80px;
    display: grid;
    grid-template-columns: 112px minmax(0, 1fr) auto;
    grid-template-areas:
      "source title date"
      "source snippet date";
    column-gap: 14px;
    row-gap: 2px;
    align-items: baseline;
    padding: 9px 20px 9px 17px;
    border-left: 3px solid transparent;
    cursor: pointer;
    content-visibility: auto;
    contain-intrinsic-size: auto 58px;
  }

  /* A photo gets a square thumbnail between the source and the title */
  .row.has-thumb {
    grid-template-columns: 112px 44px minmax(0, 1fr) auto;
    grid-template-areas:
      "source thumb title date"
      "source thumb snippet date";
  }

  .thumb {
    grid-area: thumb;
    align-self: center;
    width: 44px;
    height: 44px;
    border-radius: 6px;
    object-fit: cover;
    background: var(--hover);
  }

  .row:hover {
    background: var(--hover);
  }

  .row.selected {
    background: var(--selected);
    border-left-color: var(--accent);
  }

  .col-source {
    grid-area: source;
    display: flex;
    align-items: baseline;
    gap: 7px;
    min-width: 0;
    font-family: var(--mono);
    font-size: 12px;
    color: var(--text-2);
  }

  .dot {
    flex-shrink: 0;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }

  .source-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .col-title {
    grid-area: title;
    min-width: 0;
    font-size: 14px;
    font-weight: 500;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .col-title.untitled {
    font-weight: 400;
    color: var(--text-1);
  }

  .count {
    margin-left: 6px;
    font-family: var(--mono);
    font-size: 11px;
    font-weight: 400;
    color: var(--text-2);
  }

  .col-snippet {
    grid-area: snippet;
    min-width: 0;
    min-height: 1.3em;
    font-size: 13px;
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .col-date {
    grid-area: date;
    align-self: start;
    display: flex;
    align-items: baseline;
    gap: 6px;
    padding-top: 2px;
    font-family: var(--mono);
    font-size: 12px;
    color: var(--text-2);
    white-space: nowrap;
  }

  .external-link {
    order: -1;
    opacity: 0;
    color: var(--text-2);
    text-decoration: none;
  }

  .external-link:hover {
    color: var(--text);
  }

  .row:hover .external-link,
  .external-link:focus-visible {
    opacity: 1;
  }

  :global(.row mark) {
    background: transparent;
    color: var(--mark);
  }

  .sentinel {
    height: 1px;
  }

  /* Phones: title and date on top, source and snippet below */
  @media (max-width: 720px), (max-width: 950px) and (pointer: coarse) {
    .heading {
      padding: 16px max(14px, env(safe-area-inset-right)) 4px max(14px, env(safe-area-inset-left));
    }

    .row {
      min-height: 60px;
      box-sizing: border-box;
      grid-template-columns: auto minmax(0, 1fr) auto;
      grid-template-areas:
        "title title date"
        "source snippet snippet";
      column-gap: 8px;
      row-gap: 4px;
      align-content: center;
      padding: 10px max(14px, env(safe-area-inset-right)) 10px max(14px, env(safe-area-inset-left));
      border-left: none;
      border-bottom: 1px solid var(--line);
      contain-intrinsic-size: auto 60px;
    }

    /* No keyboard cursor on touch, so no persistent highlight */
    .row.selected,
    .row:hover {
      background: transparent;
    }

    .row:active {
      background: var(--hover);
    }

    .row.has-thumb {
      grid-template-columns: 48px auto minmax(0, 1fr) auto;
      grid-template-areas:
        "thumb title title date"
        "thumb source snippet snippet";
    }

    .thumb {
      width: 48px;
      height: 48px;
    }

    .col-title {
      font-size: 15px;
      line-height: 1.3;
    }

    .col-date {
      align-self: baseline;
      padding-top: 0;
      font-size: 11px;
    }

    .col-source {
      max-width: 40vw;
    }

    .col-snippet {
      font-size: 12px;
      line-height: 1.4;
    }

    /* Links open from the detail sheet instead of a hover target */
    .external-link {
      display: none;
    }
  }
</style>
