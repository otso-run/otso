<script lang="ts">
  import { onMount } from 'svelte';
  import { replaceState } from '$app/navigation';
  import CategoryFilters from '$lib/components/CategoryFilters.svelte';
  import TimelineHistogram from '$lib/components/TimelineHistogram.svelte';
  import VirtualTable from '$lib/components/VirtualTable.svelte';
  import DocumentModal from '$lib/components/DocumentModal.svelte';
  import { CATEGORIES, getSourceInfo } from '$lib/data/sources';

  interface SearchResult {
    id: number;
    source: string;
    entry_type: string;
    title: string;
    snippet: string;
    ts: number;
    url: string | null;
    rank: number;
  }

  interface Facet {
    source: string;
    count: number;
  }

  interface DateRange {
    start: string;
    end: string;
  }

  type SortOrder = 'relevance' | 'newest' | 'oldest';

  let query = $state('');
  let serverFacets = $state<Facet[]>([]);
  let searchTime = $state(0);
  let stats = $state<{ total: number; sources: { name: string; count: number }[] } | null>(null);
  let selectedSources = $state<Set<string>>(new Set());
  let selectedCategories = $state<Set<string>>(new Set());
  let excludedSources = $state<Set<string>>(new Set());
  let dateRange = $state<DateRange | null>(null);
  // '' follows the default: best match for a search, newest first otherwise
  let sort = $state<SortOrder | ''>('');
  let pendingFetch = $state(false);
  let showTimeline = $state(false);
  let selectedIdx = $state(0);
  let totalCount = $state(0);
  let results = $state<SearchResult[]>([]);
  let loading = $state(false);
  let errorMessage = $state('');
  let selectedDocumentId = $state<number | null>(null);
  let searchInput: HTMLInputElement | null = $state(null);
  let showSources = $state(false);
  // Rows fetched per request. The table only draws what's on screen and asks
  // for the next page as you scroll, and a page costs the server one snippet
  // per row, which is the slow part of a broad search.
  const PAGE_SIZE = 100;

  // The query the results on screen are for. The timeline follows this rather
  // than every keystroke.
  let searchedQuery = $state('');

  // Typing waits for a pause before searching, and each request for a fresh
  // result list takes a number so a slow, older response can't overwrite a
  // newer one.
  const SEARCH_DELAY_MS = 150;
  const MIN_QUERY_LENGTH = 2;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let requestSeq = 0;

  function handleQueryInput() {
    clearTimeout(searchTimer);
    if (!query.trim()) {
      refresh();
      return;
    }
    // One character is almost never the search someone means, and it is the
    // most expensive one to run. It waits for a second character, or Enter.
    if ([...query.trim()].length < MIN_QUERY_LENGTH) return;
    searchTimer = setTimeout(refresh, SEARCH_DELAY_MS);
  }

  /**
   * The sources the filters come to: null when nothing narrows them, an empty
   * list when everything is hidden. Categories are spelled out as their
   * sources, from the full list of sources rather than the current matches,
   * so a filter means the same thing whatever is typed next.
   */
  let filterSources = $derived.by((): string[] | null => {
    const all = stats?.sources.map(s => s.name) ?? [];
    let chosen: string[] | null = null;
    if (selectedSources.size > 0 || selectedCategories.size > 0) {
      const set = new Set(selectedSources);
      for (const name of all) {
        if (selectedCategories.has(getSourceInfo(name).cat)) set.add(name);
      }
      chosen = [...set];
    }
    if (excludedSources.size > 0) {
      chosen = (chosen ?? all).filter(s => !excludedSources.has(s));
    }
    return chosen;
  });

  // What the results are sorted by, once the default is filled in. Best match
  // only means something when there are words to match.
  let effectiveSort = $derived<SortOrder>(
    query.trim() ? (sort || 'relevance') : (sort === 'oldest' ? 'oldest' : 'newest')
  );

  function searchUrl(offset: number): string {
    const params = new URLSearchParams({ q: query.trim(), limit: String(PAGE_SIZE) });
    if (offset > 0) params.set('offset', String(offset));
    if (filterSources) params.set('sources', filterSources.join(','));
    if (dateRange) {
      params.set('startMonth', dateRange.start);
      params.set('endMonth', dateRange.end);
    }
    if (sort) params.set('sort', effectiveSort);
    if (!query.trim()) params.set('recent', '1');
    return `/api/search?${params}`;
  }

  async function fetchPage(offset: number) {
    const res = await fetch(searchUrl(offset));
    if (!res.ok) throw new Error(`The search failed (${res.status}).`);
    return res.json();
  }

  /** Runs the search the query and filters describe, from the first page. */
  async function refresh() {
    clearTimeout(searchTimer);
    const seq = ++requestSeq;
    searchedQuery = query.trim();
    selectedIdx = 0;
    results = [];
    totalCount = 0;
    errorMessage = '';
    writeUrl();

    // Every source is hidden: nothing to ask the server for
    if (filterSources && filterSources.length === 0) {
      pendingFetch = false;
      searchTime = 0;
      return;
    }

    pendingFetch = true;
    try {
      const data = await fetchPage(0);
      if (seq !== requestSeq) return;
      totalCount = data.total ?? data.results.length;
      results = data.results;
      searchTime = data.time;
      // A search counts its matches per source; without one the sidebar shows
      // the whole archive's counts
      serverFacets = searchedQuery ? data.facets : [];
    } catch (err) {
      if (seq !== requestSeq) return;
      errorMessage = err instanceof Error ? err.message : 'The search failed.';
    } finally {
      if (seq === requestSeq) pendingFetch = false;
    }
  }

  // Load more results when scrolling
  async function handleLoadMore() {
    if (loading || pendingFetch || results.length >= totalCount) return;
    loading = true;
    const seq = requestSeq;
    try {
      const data = await fetchPage(results.length);
      if (seq === requestSeq) results = [...results, ...data.results];
    } catch {
      // The next scroll tries again
    } finally {
      loading = false;
    }
  }

  // The search lives in the address bar, so reloading, bookmarking or sharing
  // the page keeps the query and filters.
  function writeUrl() {
    const params = new URLSearchParams();
    if (query.trim()) params.set('q', query.trim());
    if (selectedSources.size > 0) params.set('sources', [...selectedSources].join(','));
    if (excludedSources.size > 0) params.set('hide', [...excludedSources].join(','));
    if (selectedCategories.size > 0) params.set('cat', [...selectedCategories].join(','));
    if (dateRange) {
      // The timeline hands over whole months as 2024-03-01 to 2024-05-31
      params.set('from', dateRange.start.slice(0, 7));
      params.set('to', dateRange.end.slice(0, 7));
    }
    if (sort) params.set('sort', sort);
    const search = params.toString();
    const url = `${window.location.pathname}${search ? `?${search}` : ''}`;
    if (url === window.location.pathname + window.location.search) return;
    try {
      replaceState(url, {});
    } catch {
      // The router isn't ready on the very first call
      history.replaceState(history.state, '', url);
    }
  }

  function readUrl() {
    const params = new URLSearchParams(window.location.search);
    const list = (name: string) => new Set((params.get(name) ?? '').split(',').filter(Boolean));
    const month = (name: string) => {
      const value = params.get(name) ?? '';
      return /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : '';
    };
    query = params.get('q') ?? '';
    selectedSources = list('sources');
    // /?source=<name> is the older spelling the coverage view links with
    const single = params.get('source');
    if (single) selectedSources = new Set([...selectedSources, single]);
    excludedSources = list('hide');
    selectedCategories = new Set([...list('cat')].filter(cat => cat in CATEGORIES));
    const from = month('from');
    const to = month('to');
    dateRange = from && to ? { start: `${from}-01`, end: `${to}-31` } : null;
    const order = params.get('sort');
    sort = order === 'relevance' || order === 'newest' || order === 'oldest' ? order : '';
  }

  // The sidebar: a search's matches per source, or the whole archive's counts
  let displayFacets = $derived.by(() => {
    if (serverFacets.length > 0) {
      return serverFacets;
    }
    if (stats?.sources) {
      return stats.sources.map(s => ({ source: s.name, count: s.count }));
    }
    return [];
  });

  // Compute category counts from display facets
  let categoryCounts = $derived.by(() => {
    const counts: Record<string, number> = {};
    displayFacets.forEach(f => {
      const cat = getSourceInfo(f.source).cat;
      counts[cat] = (counts[cat] || 0) + f.count;
    });
    return Object.entries(counts)
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => b.count - a.count);
  });

  // Check if any filters are active
  let hasActiveFilters = $derived(
    selectedSources.size > 0 ||
    selectedCategories.size > 0 ||
    excludedSources.size > 0 ||
    dateRange !== null
  );

  // Number of source filters in effect, shown on the phone "Sources" button
  let sourceFilterCount = $derived(selectedSources.size + excludedSources.size);

  function clearAllFilters() {
    selectedSources = new Set();
    selectedCategories = new Set();
    excludedSources = new Set();
    dateRange = null;
    refresh();
  }

  function clearSources() {
    selectedSources = new Set();
    excludedSources = new Set();
    refresh();
  }

  function clearQuery() {
    query = '';
    refresh();
    searchInput?.focus();
  }

  function setSort(order: SortOrder) {
    // Choosing the default again goes back to following it
    const fallback: SortOrder = query.trim() ? 'relevance' : 'newest';
    sort = order === fallback ? '' : order;
    refresh();
  }

  function openSelected() {
    const row = results[selectedIdx];
    if (row) selectedDocumentId = row.id;
  }

  // The sources sheet (phones only) should not scroll the page behind it
  $effect(() => {
    document.documentElement.classList.toggle('sheet-open', showSources);
    return () => document.documentElement.classList.remove('sheet-open');
  });

  let searchPlaceholder = $derived(
    stats ? `Search ${stats.total.toLocaleString()} records...` : 'Search...'
  );

  onMount(() => {
    readUrl();
    (async () => {
      const res = await fetch('/api/stats');
      stats = await res.json();
      await refresh();
    })();

    // Keyboard shortcuts
    const handleKeyDown = (e: KeyboardEvent) => {
      // An open record handles its own keys
      if (selectedDocumentId !== null || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        selectedIdx = Math.min(selectedIdx + 1, Math.max(results.length - 1, 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        selectedIdx = Math.max(selectedIdx - 1, 0);
      } else if (e.key === 'Enter' && !typing && target?.tagName !== 'BUTTON' && target?.tagName !== 'A') {
        e.preventDefault();
        openSelected();
      } else if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        searchInput?.focus();
        searchInput?.select();
      } else if (e.key === 't' && e.ctrlKey) {
        e.preventDefault();
        showTimeline = !showTimeline;
      } else if (e.key === 'l' && e.ctrlKey) {
        e.preventDefault();
        searchInput?.focus();
        searchInput?.select();
      } else if (e.key === 'Escape') {
        if (showSources) {
          showSources = false;
        } else if (hasActiveFilters) {
          // First escape: clear filters
          clearAllFilters();
        } else if (query.trim()) {
          // Second escape: clear search and focus
          clearQuery();
        } else {
          // Already clear: just focus search
          searchInput?.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  function toggleSource(source: string, altKey = false) {
    const selected = new Set(selectedSources);
    const excluded = new Set(excludedSources);
    if (altKey) {
      // Option-click: hide this source, or show it again
      if (excluded.has(source)) {
        excluded.delete(source);
      } else {
        excluded.add(source);
        selected.delete(source);
      }
    } else if (selected.has(source)) {
      selected.delete(source);
    } else {
      selected.add(source);
      excluded.delete(source);
    }
    selectedSources = selected;
    excludedSources = excluded;
    refresh();
  }

  function toggleCategory(cat: string) {
    const next = new Set(selectedCategories);
    if (next.has(cat)) {
      next.delete(cat);
    } else {
      next.add(cat);
    }
    selectedCategories = next;
    refresh();
  }

  function clearCategories() {
    selectedCategories = new Set();
    refresh();
  }

  function handleDateRangeChange(range: DateRange | null) {
    dateRange = range;
    refresh();
  }
</script>

<svelte:head>
  <title>Otso Search</title>
</svelte:head>

<div class="container">
  <main>
    <!-- Search header -->
    <div class="search-header">
      <div class="search-row">
        <span class="prompt">❯</span>

        <!-- Active filter pills -->
        {#each Array.from(selectedCategories) as cat}
          {@const catInfo = CATEGORIES[cat]}
          <button
            class="filter-pill desktop-only"
            style:--pill-color={catInfo?.color}
            onclick={() => toggleCategory(cat)}
          >
            {cat} ×
          </button>
        {/each}

        <input
          type="search"
          bind:value={query}
          bind:this={searchInput}
          oninput={handleQueryInput}
          placeholder={searchPlaceholder}
          enterkeyhint="search"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          onkeydown={(e) => {
            if (e.key !== 'Enter') return;
            // Enter searches right away, whatever the length, if typing hasn't
            // already. On results that are already there, it opens the
            // highlighted one.
            if (query.trim() !== searchedQuery) {
              refresh();
            } else if (!window.matchMedia('(pointer: coarse)').matches) {
              openSelected();
            }
            // Dismiss the on-screen keyboard once the search is submitted
            if (window.matchMedia('(pointer: coarse)').matches) {
              searchInput?.blur();
            }
          }}
          autofocus
        />

        {#if query}
          <button class="clear-query mobile-only" aria-label="Clear search" onclick={clearQuery}>×</button>
        {/if}

        {#if totalCount > 0}
          <span class="timing desktop-only">
            {results.length.toLocaleString()}/{totalCount.toLocaleString()}
            in {searchTime}ms
            {#if pendingFetch || loading}<span class="loading">...</span>{/if}
          </span>
        {/if}

        <label class="sort">
          <span class="visually-hidden">Sort by</span>
          <select value={effectiveSort} onchange={(e) => setSort(e.currentTarget.value as SortOrder)}>
            {#if query.trim()}<option value="relevance">best match</option>{/if}
            <option value="newest">newest</option>
            <option value="oldest">oldest</option>
          </select>
        </label>
      </div>

      <!-- Category filters -->
      {#if categoryCounts.length > 0}
        <div class="category-row">
          {#if displayFacets.length > 0}
            <button
              class="sources-button mobile-only"
              class:active={sourceFilterCount > 0}
              aria-haspopup="dialog"
              aria-expanded={showSources}
              onclick={() => showSources = true}
            >
              Sources{#if sourceFilterCount > 0}<span class="badge">{sourceFilterCount}</span>{/if}
            </button>
          {/if}
          <CategoryFilters
            categories={categoryCounts}
            selected={selectedCategories}
            onToggle={toggleCategory}
            onClear={clearCategories}
          />
        </div>
      {/if}

      <!-- Result count and filter reset (phones) -->
      <div class="status-row mobile-only">
        <span>
          {#if totalCount > 0}
            {results.length.toLocaleString()} of {totalCount.toLocaleString()} · {Math.round(searchTime)}ms
            {#if pendingFetch || loading}<span class="loading">...</span>{/if}
          {:else if pendingFetch}
            Searching<span class="loading">...</span>
          {:else if errorMessage}
            {errorMessage}
          {:else if stats}
            No results
          {/if}
        </span>
        {#if hasActiveFilters}
          <button class="clear-filters" onclick={clearAllFilters}>Clear filters</button>
        {:else}
          <a class="coverage-link" href="/coverage">Coverage</a>
        {/if}
      </div>
    </div>

    <!-- Results -->
    {#if errorMessage}
      <p class="notice" role="alert">{errorMessage} <button onclick={refresh}>Try again</button></p>
    {:else if stats && !pendingFetch && totalCount === 0 && (searchedQuery || hasActiveFilters)}
      <p class="notice">
        Nothing matches{#if searchedQuery}&nbsp;“{searchedQuery}”{/if}{#if hasActiveFilters}&nbsp;with these filters.
          <button onclick={clearAllFilters}>Clear filters</button>{:else}.{/if}
      </p>
    {/if}
    <VirtualTable
      {results}
      {selectedIdx}
      onLoadMore={handleLoadMore}
      onRowClick={(id) => selectedDocumentId = id}
    />

    <!-- Timeline histogram (sticky bottom) -->
    <div class="timeline-container">
      <TimelineHistogram
        query={searchedQuery}
        sources={filterSources ?? undefined}
        expanded={showTimeline}
        {dateRange}
        onToggle={() => showTimeline = !showTimeline}
        onDateRangeChange={handleDateRangeChange}
      />
    </div>

    <!-- Footer shortcuts -->
    {#if totalCount > 0}
      <div class="footer">
        <span><kbd>↑↓</kbd> nav</span>
        <span><kbd>↵</kbd> open</span>
        <span><kbd>/</kbd> search</span>
        <span><kbd>^T</kbd> timeline</span>
        <span><kbd>esc</kbd> clear</span>
        <a class="footer-link" href="/coverage">coverage</a>
      </div>
    {/if}
  </main>

  <!-- Source facets sidebar -->
  {#if displayFacets.length > 0}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="sheet-backdrop" class:open={showSources} onclick={() => showSources = false}></div>
    <aside class:open={showSources} aria-label="Sources">
      <div class="sheet-header">
        <span class="sheet-title">Sources</span>
        {#if sourceFilterCount > 0}
          <button class="sheet-action" onclick={clearSources}>Reset</button>
        {/if}
        <button class="sheet-action primary" onclick={() => showSources = false}>Done</button>
      </div>
      <div class="facets">
        {#each displayFacets as facet}
          {@const sourceInfo = getSourceInfo(facet.source)}
          {@const catInfo = CATEGORIES[sourceInfo.cat]}
          {@const isSelected = selectedSources.has(facet.source)}
          {@const isExcluded = excludedSources.has(facet.source)}
          {@const isCatSelected = selectedCategories.has(sourceInfo.cat)}
          <label
            class:selected={isSelected}
            class:excluded={isExcluded}
            class:dimmed={selectedCategories.size > 0 && !isCatSelected}
          >
            <input
              type="checkbox"
              checked={isSelected}
              onclick={(e: MouseEvent) => {
                e.preventDefault();
                toggleSource(facet.source, e.altKey);
              }}
            />
            <span class="facet-icon" style:color={catInfo?.color}>{sourceInfo.icon}</span>
            <span class="facet-name">{sourceInfo.label}</span>
            <span class="facet-count">{facet.count}</span>
            <button
              class="facet-exclude"
              aria-pressed={isExcluded}
              aria-label={isExcluded ? `Show ${sourceInfo.label}` : `Hide ${sourceInfo.label}`}
              onclick={(e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                toggleSource(facet.source, true);
              }}
            >{isExcluded ? 'hidden' : 'hide'}</button>
          </label>
        {/each}
      </div>
    </aside>
  {/if}
</div>

<DocumentModal
  documentId={selectedDocumentId}
  onClose={() => selectedDocumentId = null}
/>

<style>
  :global(body) {
    margin: 0;
    font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace;
    font-size: 14px;
    background: #171717;
    color: #e5e5e5;
  }

  .container {
    display: flex;
    max-width: 1400px;
    margin: 0 auto;
    padding: 0;
    gap: 0;
    min-height: 100vh;
  }

  main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  aside {
    width: 180px;
    flex-shrink: 0;
    position: sticky;
    top: 0;
    align-self: flex-start;
    max-height: 100vh;
    overflow-y: auto;
    border-left: 1px solid #262626;
    padding: 8px 0;
  }

  .search-header {
    position: sticky;
    top: 0;
    background: #171717;
    border-bottom: 1px solid #262626;
    z-index: 10;
    padding: 12px;
  }

  .search-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .prompt {
    color: #525252;
  }

  .filter-pill {
    font-size: 11px;
    padding: 2px 6px;
    border-radius: 4px;
    border: none;
    cursor: pointer;
    background-color: color-mix(in srgb, var(--pill-color) 20%, transparent);
    color: var(--pill-color);
    font-family: inherit;
  }

  input[type="search"] {
    flex: 1;
    padding: 0;
    font-family: inherit;
    font-size: 14px;
    border: none;
    background: transparent;
    color: #e5e5e5;
    outline: none;
  }

  .timing {
    font-size: 11px;
    color: #525252;
    white-space: nowrap;
  }

  .loading {
    animation: pulse 0.8s infinite;
  }

  .sort select {
    font-family: inherit;
    font-size: 11px;
    color: #a3a3a3;
    background: #171717;
    border: 1px solid #333;
    border-radius: 4px;
    padding: 2px 4px;
  }

  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .notice {
    margin: 0;
    padding: 24px 12px;
    color: #a3a3a3;
    font-size: 13px;
  }

  .notice button {
    margin-left: 8px;
    padding: 2px 8px;
    border: 1px solid #333;
    border-radius: 4px;
    background: none;
    color: #e5e5e5;
    font-family: inherit;
    font-size: 12px;
    cursor: pointer;
  }

  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.3; }
  }

  .category-row {
    margin-top: 8px;
    margin-left: 20px;
  }

  .timeline-container {
    position: sticky;
    bottom: 28px; /* Above the footer */
    z-index: 10;
    background: #171717;
  }

  .footer {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 180px;
    border-top: 1px solid #262626;
    background: #171717;
    padding: 8px 12px;
    font-size: 10px;
    color: #525252;
    display: flex;
    gap: 16px;
  }

  .footer-link {
    margin-left: auto;
    color: #737373;
    text-decoration: none;
  }

  .footer-link:hover {
    color: #e5e5e5;
  }

  .footer kbd {
    background: #262626;
    padding: 2px 4px;
    border-radius: 2px;
  }

  .facets {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .facets label {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 4px 12px;
    cursor: pointer;
    user-select: none;
    transition: opacity 0.1s;
  }

  .facets label:hover {
    background: #1a1a1a;
  }

  .facets label.selected {
    background: #1e3a5f;
  }

  .facets label.excluded {
    background: #3f1e1e;
    text-decoration: line-through;
  }

  .facets label.dimmed {
    opacity: 0.3;
  }

  .facets input[type="checkbox"] {
    display: none;
  }

  .facet-icon {
    font-size: 12px;
  }

  .facet-name {
    flex: 1;
    color: #888;
    font-size: 11px;
  }

  .facets label.selected .facet-name {
    color: #fff;
  }

  .facet-count {
    color: #525252;
    font-size: 10px;
  }

  /* Phone-only pieces are hidden on desktop */
  .mobile-only,
  .sheet-header,
  .sheet-backdrop,
  .facet-exclude {
    display: none;
  }

  /* Keyboard hints make no sense without a keyboard */
  @media (max-width: 720px), (hover: none) and (pointer: coarse) {
    .footer {
      display: none;
    }

    .timeline-container {
      bottom: 0;
      padding-bottom: env(safe-area-inset-bottom);
    }
  }

  /* ---------- Phones ---------- */
  @media (max-width: 720px), (max-width: 950px) and (pointer: coarse) {
    :global(html) {
      -webkit-text-size-adjust: 100%;
      background: #171717;
    }

    :global(body) {
      -webkit-tap-highlight-color: transparent;
      overscroll-behavior-y: none;
    }

    :global(html.sheet-open),
    :global(html.sheet-open body) {
      overflow: hidden;
    }

    .desktop-only {
      display: none;
    }

    .mobile-only {
      display: revert;
    }

    .container {
      display: block;
      min-height: 100vh;
      min-height: 100dvh;
    }

    main {
      min-height: 100vh;
      min-height: 100dvh;
    }

    .search-header {
      padding: calc(8px + env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) 0
        max(12px, env(safe-area-inset-left));
    }

    .search-row {
      height: 44px;
      padding: 0 4px 0 12px;
      border-radius: 12px;
      background: #232323;
      border: 1px solid #2e2e2e;
    }

    .search-row:focus-within {
      border-color: #4a4a4a;
    }

    input[type="search"] {
      /* 16px stops iOS Safari zooming the page on focus */
      font-size: 16px;
      min-width: 0;
      height: 100%;
      appearance: none;
      -webkit-appearance: none;
      border-radius: 0;
    }

    input[type="search"]::-webkit-search-cancel-button {
      display: none;
    }

    input[type="search"]::placeholder {
      color: #6b6b6b;
    }

    .clear-query {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 40px;
      height: 40px;
      flex-shrink: 0;
      border: none;
      background: none;
      color: #888;
      font-size: 22px;
      font-family: inherit;
      line-height: 1;
    }

    .category-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 8px 0 0;
      /* Let the chips scroll out to the screen edge */
      margin-right: calc(-1 * max(12px, env(safe-area-inset-right)));
      min-width: 0;
    }

    .sources-button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
      height: 36px;
      padding: 0 12px;
      border-radius: 18px;
      border: 1px solid #3a3a3a;
      background: #232323;
      color: #d4d4d4;
      font-family: inherit;
      font-size: 12px;
    }

    .sources-button.active {
      border-color: #3b82f6;
      color: #fff;
      background: #1e3a5f;
    }

    .badge {
      min-width: 18px;
      height: 18px;
      padding: 0 5px;
      box-sizing: border-box;
      border-radius: 9px;
      background: #3b82f6;
      color: #fff;
      font-size: 11px;
      line-height: 18px;
      text-align: center;
    }

    .status-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 32px;
      font-size: 11px;
      color: #737373;
      white-space: nowrap;
    }

    .coverage-link {
      display: inline-flex;
      align-items: center;
      height: 32px;
      padding-left: 12px;
      color: #a3a3a3;
      font-size: 12px;
      text-decoration: none;
    }

    .clear-filters {
      height: 32px;
      padding: 0 0 0 12px;
      border: none;
      background: none;
      color: #4ECDC4;
      font-family: inherit;
      font-size: 12px;
    }

    /* Sources become a bottom sheet */
    .sheet-backdrop {
      display: block;
      position: fixed;
      inset: 0;
      z-index: 40;
      background: rgba(0, 0, 0, 0.6);
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.2s;
    }

    .sheet-backdrop.open {
      opacity: 1;
      pointer-events: auto;
    }

    aside {
      position: fixed;
      top: auto;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 50;
      width: auto;
      max-height: 80vh;
      max-height: 80dvh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      padding: 0;
      border-left: none;
      border-top: 1px solid #333;
      border-radius: 16px 16px 0 0;
      background: #1c1c1c;
      transform: translateY(100%);
      visibility: hidden;
      transition: transform 0.25s ease, visibility 0s linear 0.25s;
    }

    aside.open {
      transform: none;
      visibility: visible;
      transition: transform 0.25s ease;
    }

    .sheet-header {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
      padding: 6px 8px 6px 16px;
      border-bottom: 1px solid #2a2a2a;
    }

    .sheet-title {
      flex: 1;
      font-size: 14px;
      color: #e5e5e5;
    }

    .sheet-action {
      height: 44px;
      padding: 0 12px;
      border: none;
      background: none;
      color: #a3a3a3;
      font-family: inherit;
      font-size: 14px;
    }

    .sheet-action.primary {
      color: #4ECDC4;
    }

    .facets {
      overflow-y: auto;
      overscroll-behavior: contain;
      -webkit-overflow-scrolling: touch;
      gap: 0;
      padding-bottom: env(safe-area-inset-bottom);
    }

    .facets label {
      min-height: 48px;
      box-sizing: border-box;
      gap: 12px;
      padding: 0 8px 0 max(16px, env(safe-area-inset-left));
      border-bottom: 1px solid #262626;
    }

    .facets label:hover {
      background: none;
    }

    .facets label.selected {
      background: #1e3a5f;
    }

    .facets label.excluded {
      background: #3f1e1e;
      text-decoration: none;
    }

    .facets label.excluded .facet-name {
      text-decoration: line-through;
    }

    .facet-icon {
      width: 20px;
      text-align: center;
      font-size: 15px;
    }

    .facet-name {
      font-size: 14px;
      color: #d4d4d4;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .facet-count {
      font-size: 12px;
      color: #737373;
    }

    .facet-exclude {
      display: block;
      height: 44px;
      min-width: 60px;
      padding: 0 8px;
      border: none;
      background: none;
      color: #737373;
      font-family: inherit;
      font-size: 11px;
      text-align: right;
    }

    .facet-exclude[aria-pressed="true"] {
      color: #f87171;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    aside,
    .sheet-backdrop {
      transition: none;
    }
  }
</style>
