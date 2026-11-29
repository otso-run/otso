<script lang="ts">
  import { onMount } from 'svelte';
  import { replaceState } from '$app/navigation';
  import CategoryFilters from '$lib/components/CategoryFilters.svelte';
  import TimelineHistogram from '$lib/components/TimelineHistogram.svelte';
  import TimelineStrip from '$lib/components/TimelineStrip.svelte';
  import ResultList, { toRows, type SearchResult } from '$lib/components/ResultList.svelte';
  import RecordView from '$lib/components/RecordView.svelte';
  import HomeView from '$lib/components/HomeView.svelte';
  import DocumentModal from '$lib/components/DocumentModal.svelte';
  import { CATEGORIES, getSourceInfo } from '$lib/data/sources';
  import { safeHref } from '$lib/safe-html';
  import { monthRangeLabel } from '$lib/format';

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
  let headerHeight = $state(0);
  // Wide windows read the highlighted result in a panel beside the list;
  // narrower ones open it over the page.
  let wide = $state(false);
  // Phones keep the timeline in a drawer at the bottom; everything else shows
  // it as a strip under the search box.
  let phone = $state(false);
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

  // Searches made lately, kept in this browser and offered on the home view.
  // A search counts once its results have been on screen for a moment, so
  // the letters typed on the way to it don't.
  const RECENT_KEY = 'otso.recentSearches';
  let recentSearches = $state<string[]>([]);
  let recentTimer: ReturnType<typeof setTimeout> | undefined;

  function rememberSearch(text: string) {
    clearTimeout(recentTimer);
    if ([...text].length < MIN_QUERY_LENGTH) return;
    recentTimer = setTimeout(() => {
      const lower = text.toLowerCase();
      // "sourd" gives way to "sourdough"
      const rest = recentSearches.filter(r => !lower.startsWith(r.toLowerCase()) && !r.toLowerCase().startsWith(lower));
      recentSearches = [text, ...rest].slice(0, 8);
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(recentSearches));
      } catch {
        // Private windows may refuse; the list just doesn't last
      }
    }, 2000);
  }

  function runSearch(text: string) {
    query = text;
    refresh();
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
      if (totalCount > 0) rememberSearch(searchedQuery);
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
      if (seq === requestSeq) {
        // A page boundary can fall between results that rank the same
        const seen = new Set(results.map(r => r.id));
        results = [...results, ...data.results.filter((r: SearchResult) => !seen.has(r.id))];
      }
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

  // The sources panel: sources under their kind, biggest kind first
  let facetGroups = $derived.by(() => {
    const groups = new Map<string, { cat: string; count: number; facets: Facet[] }>();
    for (const facet of displayFacets) {
      const cat = getSourceInfo(facet.source).cat;
      const group = groups.get(cat) ?? { cat, count: 0, facets: [] };
      group.count += facet.count;
      group.facets.push(facet);
      groups.set(cat, group);
    }
    return [...groups.values()]
      .map(g => ({ ...g, facets: g.facets.sort((a, b) => b.count - a.count) }))
      .sort((a, b) => b.count - a.count);
  });

  let largestFacet = $derived(Math.max(1, ...displayFacets.map(f => f.count)));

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

  // What the list shows: results in date order sit under date headings, and
  // identical results in a row are folded into one line
  let rows = $derived(toRows(results, effectiveSort !== 'relevance'));
  let current = $derived(rows[selectedIdx] ?? null);
  // Before anything is typed or filtered, the page opens on today and this
  // day in earlier years, with the newest records below
  let atHome = $derived(!query.trim() && !searchedQuery && !hasActiveFilters && sort === '');
  let modalRow = $derived(rows.find(r => r.result.id === selectedDocumentId) ?? null);

  function handleRowClick(index: number) {
    selectedIdx = index;
    if (!wide) selectedDocumentId = rows[index]?.result.id ?? null;
  }

  /** Enter: beside the list the record is already open, so go to its original; otherwise open the record. */
  function openSelected() {
    if (!current) return;
    if (!wide) {
      selectedDocumentId = current.result.id;
      return;
    }
    const href = safeHref(current.result.url);
    if (href) window.open(href, '_blank', 'noopener,noreferrer');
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
    const wideQuery = window.matchMedia('(min-width: 1100px)');
    const setWide = () => {
      wide = wideQuery.matches;
      if (wide) selectedDocumentId = null;
    };
    setWide();
    wideQuery.addEventListener('change', setWide);
    const phoneQuery = window.matchMedia('(max-width: 720px), (max-width: 950px) and (pointer: coarse)');
    const setPhone = () => (phone = phoneQuery.matches);
    setPhone();
    phoneQuery.addEventListener('change', setPhone);

    try {
      const saved = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
      if (Array.isArray(saved)) recentSearches = saved.filter(s => typeof s === 'string').slice(0, 8);
    } catch {
      // Nothing saved, or not readable
    }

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
        selectedIdx = Math.min(selectedIdx + 1, Math.max(rows.length - 1, 0));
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
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      wideQuery.removeEventListener('change', setWide);
      phoneQuery.removeEventListener('change', setPhone);
    };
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

<div class="app" style:--header-h="{headerHeight}px">
  <!-- Search header -->
  <header class="search-header" bind:clientHeight={headerHeight}>
    <div class="top">
      <a class="brand desktop-only" href="/">otso</a>

      <div class="search-row">
        <svg class="search-icon" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>

        <input
          type="search"
          aria-label="Search your archive"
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
          <button class="clear-query" aria-label="Clear search" onclick={clearQuery}>×</button>
        {:else}
          <kbd class="desktop-only" title="Press / to search">/</kbd>
        {/if}
      </div>

      <span class="timing desktop-only" aria-live="polite">
        {#if pendingFetch}
          Searching<span class="loading">...</span>
        {:else if totalCount > 0}
          {totalCount.toLocaleString()} {totalCount === 1 ? 'result' : 'results'}
          <span class="ms">{Math.round(searchTime)}ms</span>
        {/if}
      </span>

      <a class="coverage-top desktop-only" href="/coverage">Coverage</a>
    </div>

    <!-- Filters -->
    {#if categoryCounts.length > 0}
      <div class="category-row">
        {#if displayFacets.length > 0}
          <button
            class="sources-button"
            class:active={sourceFilterCount > 0}
            aria-haspopup="dialog"
            aria-expanded={showSources}
            onclick={() => showSources = !showSources}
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
        <div class="sort desktop-only" role="group" aria-label="Sort by">
          {#if query.trim()}
            <button aria-pressed={effectiveSort === 'relevance'} onclick={() => setSort('relevance')}>Best match</button>
          {/if}
          <button aria-pressed={effectiveSort === 'newest'} onclick={() => setSort('newest')}>Newest</button>
          <button aria-pressed={effectiveSort === 'oldest'} onclick={() => setSort('oldest')}>Oldest</button>
        </div>
      </div>
    {/if}

    <!-- Results over time: drag across it to narrow the dates -->
    {#if !phone && stats}
      <div class="time-row">
        <TimelineStrip
          query={searchedQuery}
          sources={filterSources ?? undefined}
          {dateRange}
          onDateRangeChange={handleDateRangeChange}
        />
        <div class="time-side">
          {#if dateRange}
            <button class="date-chip" onclick={() => handleDateRangeChange(null)} aria-label="Remove the date range">
              {monthRangeLabel(dateRange.start, dateRange.end)} <span aria-hidden="true">×</span>
            </button>
          {/if}
          {#if hasActiveFilters}
            <button class="clear-all" onclick={clearAllFilters}>Clear filters</button>
          {/if}
        </div>
      </div>
    {/if}

    <!-- Result count, sorting and filter reset (phones) -->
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
      <span class="status-actions">
        <label class="sort-select">
          <span class="visually-hidden">Sort by</span>
          <select value={effectiveSort} onchange={(e) => setSort(e.currentTarget.value as SortOrder)}>
            {#if query.trim()}<option value="relevance">Best match</option>{/if}
            <option value="newest">Newest</option>
            <option value="oldest">Oldest</option>
          </select>
        </label>
        {#if hasActiveFilters}
          <button class="clear-filters" onclick={clearAllFilters}>Clear filters</button>
        {:else}
          <a class="coverage-link" href="/coverage">Coverage</a>
        {/if}
      </span>
    </div>
  </header>

  <div class="body">
    <main>
      {#if errorMessage}
        <p class="notice" role="alert">{errorMessage} <button onclick={refresh}>Try again</button></p>
      {:else if stats && !pendingFetch && totalCount === 0 && (searchedQuery || hasActiveFilters)}
        <p class="notice">
          Nothing matches{#if searchedQuery}&nbsp;“{searchedQuery}”{/if}{#if hasActiveFilters}&nbsp;with these filters.
            <button onclick={clearAllFilters}>Clear filters</button>{:else}.{/if}
        </p>
      {/if}

      {#if atHome && stats}
        <HomeView recent={recentSearches} onSearch={runSearch} onOpen={(id) => (selectedDocumentId = id)} />
      {/if}

      <ResultList
        {rows}
        {selectedIdx}
        showSelection={wide}
        onLoadMore={handleLoadMore}
        onRowClick={handleRowClick}
      />

      <!-- Timeline drawer (phones) -->
      {#if phone}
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
      {/if}
    </main>

    <!-- The highlighted result, readable, beside the list (wide windows) -->
    {#if wide}
      <section class="preview" aria-label="Selected result">
        <div class="preview-body">
          <RecordView documentId={current?.result.id ?? null} query={searchedQuery} repeats={current} />
        </div>
        <div class="hints">
          <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
          <span><kbd>↵</kbd> open original</span>
          <span><kbd>/</kbd> search</span>
          <span><kbd>esc</kbd> clear</span>
        </div>
      </section>
    {/if}
  </div>

  <!-- Sources: a panel under the button, a bottom sheet on phones -->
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
        {#each facetGroups as group (group.cat)}
          {@const groupInfo = CATEGORIES[group.cat]}
          <div class="facet-group" style:--cat-color={groupInfo?.color ?? '#737373'}>
            <span>{groupInfo?.name ?? group.cat}</span>
            <span class="facet-count">{group.count.toLocaleString()}</span>
          </div>
        {#each group.facets as facet (facet.source)}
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
            <span class="facet-name">{sourceInfo.label}</span>
            <span class="facet-bar" aria-hidden="true"><span style:width="{Math.max(4, (facet.count / largestFacet) * 100)}%" style:background={catInfo?.color}></span></span>
            <span class="facet-count">{facet.count.toLocaleString()}</span>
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
        {/each}
      </div>
    </aside>
  {/if}
</div>

<DocumentModal
  documentId={selectedDocumentId}
  query={searchedQuery}
  repeats={modalRow}
  onClose={() => selectedDocumentId = null}
/>

<style>
  .app {
    min-height: 100vh;
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
  }

  .search-header {
    position: sticky;
    top: 0;
    z-index: 10;
    background: var(--bg);
    border-bottom: 1px solid var(--line);
    padding: 10px 20px;
  }

  .top {
    display: flex;
    align-items: center;
    gap: 14px;
  }

  .brand {
    width: 112px;
    flex-shrink: 0;
    font-family: var(--mono);
    font-size: 15px;
    font-weight: 500;
    color: var(--text);
    text-decoration: none;
  }

  .search-row {
    flex: 1;
    max-width: 720px;
    height: 40px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 6px 0 14px;
    border-radius: 10px;
    background: var(--field);
    border: 1px solid var(--line-2);
  }

  .search-row:focus-within {
    border-color: #5a5a5a;
  }

  .search-icon {
    flex-shrink: 0;
    color: var(--text-2);
  }

  input[type="search"] {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0;
    font-family: inherit;
    font-size: 15px;
    border: none;
    background: transparent;
    color: var(--text);
    outline: none;
    appearance: none;
    -webkit-appearance: none;
  }

  input[type="search"]::-webkit-search-cancel-button {
    display: none;
  }

  input[type="search"]::placeholder {
    color: #8a8a8a;
  }

  kbd {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--text-2);
    border: 1px solid var(--line-2);
    border-radius: 4px;
    padding: 1px 6px;
  }

  .search-row kbd {
    margin-right: 6px;
  }

  .clear-query {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    flex-shrink: 0;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--text-2);
    font-size: 20px;
    font-family: inherit;
    line-height: 1;
    cursor: pointer;
  }

  .clear-query:hover {
    color: var(--text);
  }

  .timing {
    font-size: 12px;
    color: var(--text-2);
    white-space: nowrap;
  }

  .ms {
    margin-left: 6px;
    font-family: var(--mono);
    font-size: 11px;
    color: #8a8a8a;
  }

  .coverage-top {
    margin-left: auto;
    font-size: 13px;
    color: var(--text-2);
    text-decoration: none;
  }

  .coverage-top:hover {
    color: var(--text);
  }

  .loading {
    animation: pulse 0.8s infinite;
  }

  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.3; }
  }

  .category-row {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 10px 0 0 126px;
    min-width: 0;
  }

  .sources-button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    height: 28px;
    padding: 0 10px;
    border-radius: 8px;
    border: 1px solid var(--line-2);
    background: var(--field);
    color: var(--text);
    font-family: inherit;
    font-size: 13px;
    cursor: pointer;
  }

  .sources-button.active {
    border-color: var(--accent);
    background: #17302e;
  }

  .badge {
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    box-sizing: border-box;
    border-radius: 9px;
    background: var(--accent);
    color: #10201f;
    font-size: 11px;
    font-weight: 600;
    line-height: 18px;
    text-align: center;
  }

  .sort {
    display: flex;
    flex-shrink: 0;
    margin-left: auto;
    border: 1px solid var(--line-2);
    border-radius: 8px;
    overflow: hidden;
  }

  .sort button {
    height: 28px;
    padding: 0 10px;
    border: none;
    background: var(--field);
    color: var(--text-2);
    font-family: inherit;
    font-size: 13px;
    cursor: pointer;
  }

  .sort button[aria-pressed="true"] {
    background: #333;
    color: var(--text);
  }

  .time-row {
    display: flex;
    align-items: flex-start;
    gap: 16px;
    margin: 10px 0 0 126px;
    min-width: 0;
  }

  .time-side {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
    height: 34px;
  }

  .time-side:empty {
    display: none;
  }

  .date-chip {
    height: 28px;
    padding: 0 10px;
    border-radius: 14px;
    border: 1px solid var(--accent);
    background: #17302e;
    color: var(--text);
    font-family: inherit;
    font-size: 13px;
    white-space: nowrap;
    cursor: pointer;
  }

  .clear-all {
    height: 28px;
    padding: 0 6px;
    border: none;
    background: none;
    color: var(--text-2);
    font-family: inherit;
    font-size: 13px;
    white-space: nowrap;
    cursor: pointer;
  }

  .clear-all:hover {
    color: var(--text);
  }

  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .body {
    flex: 1;
    display: flex;
    min-width: 0;
  }

  main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .notice {
    margin: 0;
    padding: 28px 20px 28px 146px;
    color: var(--text-2);
    font-size: 14px;
  }

  .notice button {
    margin-left: 8px;
    padding: 3px 10px;
    border: 1px solid var(--line-2);
    border-radius: 6px;
    background: none;
    color: var(--text);
    font-family: inherit;
    font-size: 13px;
    cursor: pointer;
  }

  .timeline-container {
    position: sticky;
    bottom: 0;
    z-index: 5;
    margin-top: auto;
    background: var(--bg);
    font-family: var(--mono);
    padding-bottom: env(safe-area-inset-bottom);
  }

  .preview {
    position: sticky;
    top: var(--header-h);
    align-self: flex-start;
    flex-shrink: 0;
    width: min(38vw, 520px);
    height: calc(100vh - var(--header-h));
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    border-left: 1px solid var(--line);
    background: var(--panel);
  }

  .preview-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 22px 26px;
  }

  .hints {
    flex-shrink: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
    padding: 10px 26px;
    border-top: 1px solid var(--line);
    font-size: 12px;
    color: var(--text-2);
  }

  .hints kbd {
    margin-right: 3px;
    padding: 0 4px;
  }

  /* Sources panel */
  .sheet-backdrop {
    display: none;
    position: fixed;
    inset: 0;
    z-index: 40;
  }

  .sheet-backdrop.open {
    display: block;
  }

  aside {
    display: none;
    position: fixed;
    top: calc(var(--header-h) - 4px);
    left: 146px;
    z-index: 50;
    width: 320px;
    max-height: min(70vh, 640px);
    flex-direction: column;
    overflow: hidden;
    border: 1px solid var(--line-2);
    border-radius: 12px;
    background: #1c1c1c;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
  }

  aside.open {
    display: flex;
  }

  .sheet-header {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    padding: 4px 6px 4px 14px;
    border-bottom: 1px solid var(--line);
  }

  .sheet-title {
    flex: 1;
    font-size: 13px;
    font-weight: 600;
    color: var(--text);
  }

  .sheet-action {
    height: 36px;
    padding: 0 10px;
    border: none;
    background: none;
    color: var(--text-2);
    font-family: inherit;
    font-size: 13px;
    cursor: pointer;
  }

  .sheet-action.primary {
    color: var(--accent);
  }

  .facets {
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 6px 0;
  }

  .facets label {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 32px;
    padding: 0 6px 0 14px;
    cursor: pointer;
    user-select: none;
  }

  .facets label:hover {
    background: #242424;
  }

  .facets label.selected {
    background: var(--selected);
  }

  .facets label.excluded {
    background: #3f1e1e;
  }

  .facets label.excluded .facet-name {
    text-decoration: line-through;
  }

  .facets label.dimmed {
    opacity: 0.4;
  }

  .facets input[type="checkbox"] {
    display: none;
  }

  .facet-group {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    padding: 12px 68px 4px 14px;
    font-size: 12px;
    font-weight: 600;
    color: var(--cat-color);
  }

  .facet-group:first-child {
    padding-top: 6px;
  }

  .facet-bar {
    flex-shrink: 0;
    width: 48px;
    height: 4px;
    border-radius: 2px;
    background: #2a2a2a;
    overflow: hidden;
  }

  .facet-bar span {
    display: block;
    height: 100%;
    border-radius: 2px;
  }

  .facet-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 13px;
    color: var(--text-1);
  }

  .facet-count {
    min-width: 44px;
    text-align: right;
    font-family: var(--mono);
    font-size: 11px;
    font-weight: 400;
    color: var(--text-2);
  }

  .facet-exclude {
    min-width: 52px;
    height: 28px;
    padding: 0 6px;
    border: none;
    background: none;
    color: var(--text-2);
    font-family: inherit;
    font-size: 11px;
    text-align: right;
    cursor: pointer;
    opacity: 0;
  }

  .facets label:hover .facet-exclude,
  .facet-exclude:focus-visible,
  .facet-exclude[aria-pressed="true"] {
    opacity: 1;
  }

  .facet-exclude[aria-pressed="true"] {
    color: #f87171;
  }

  .mobile-only {
    display: none;
  }

  /* ---------- Phones ---------- */
  @media (max-width: 720px), (max-width: 950px) and (pointer: coarse) {
    :global(html) {
      -webkit-text-size-adjust: 100%;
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

    .search-header {
      padding: calc(8px + env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) 0
        max(12px, env(safe-area-inset-left));
    }

    .search-row {
      max-width: none;
      height: 44px;
      padding: 0 4px 0 12px;
      border-radius: 12px;
    }

    input[type="search"] {
      /* 16px stops iOS Safari zooming the page on focus */
      font-size: 16px;
      border-radius: 0;
    }

    .clear-query {
      width: 40px;
      height: 40px;
      font-size: 22px;
    }

    .category-row {
      gap: 8px;
      margin: 8px 0 0;
      /* Let the chips scroll out to the screen edge */
      margin-right: calc(-1 * max(12px, env(safe-area-inset-right)));
    }

    .sources-button {
      height: 36px;
      padding: 0 12px;
      border-radius: 18px;
      font-size: 12px;
    }

    .status-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 32px;
      font-size: 11px;
      color: var(--text-2);
      white-space: nowrap;
    }

    .status-actions {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .sort-select select {
      height: 32px;
      padding: 0 4px;
      border: none;
      background: none;
      color: var(--text-2);
      font-family: inherit;
      font-size: 12px;
    }

    .coverage-link {
      display: inline-flex;
      align-items: center;
      height: 32px;
      padding-left: 8px;
      color: var(--text-2);
      font-size: 12px;
      text-decoration: none;
    }

    .clear-filters {
      height: 32px;
      padding: 0 0 0 8px;
      border: none;
      background: none;
      color: var(--accent);
      font-family: inherit;
      font-size: 12px;
    }

    .notice {
      padding: 24px max(14px, env(safe-area-inset-right)) 24px max(14px, env(safe-area-inset-left));
    }

    /* Sources become a bottom sheet */
    .sheet-backdrop {
      display: block;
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
      display: flex;
      top: auto;
      left: 0;
      right: 0;
      bottom: 0;
      width: auto;
      max-height: 80vh;
      max-height: 80dvh;
      border: none;
      border-top: 1px solid var(--line-2);
      border-radius: 16px 16px 0 0;
      box-shadow: none;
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
      padding: 6px 8px 6px 16px;
    }

    .sheet-title {
      font-size: 14px;
    }

    .sheet-action {
      height: 44px;
      padding: 0 12px;
      font-size: 14px;
    }

    .facets {
      -webkit-overflow-scrolling: touch;
      padding: 0 0 env(safe-area-inset-bottom);
    }

    .facets label {
      min-height: 48px;
      box-sizing: border-box;
      gap: 12px;
      padding: 0 8px 0 max(16px, env(safe-area-inset-left));
      border-bottom: 1px solid var(--line);
    }

    .facets label:hover {
      background: none;
    }

    .facets label.selected {
      background: var(--selected);
    }

    .facets label.excluded {
      background: #3f1e1e;
    }

    .facet-name {
      font-size: 14px;
    }

    .facet-count {
      font-size: 12px;
    }

    .facet-group {
      padding: 16px 80px 6px max(16px, env(safe-area-inset-left));
      font-size: 13px;
    }

    .facet-exclude {
      height: 44px;
      min-width: 60px;
      padding: 0 8px;
      opacity: 1;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    aside,
    .sheet-backdrop {
      transition: none;
    }
  }
</style>
