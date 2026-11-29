<script lang="ts">
  import { goto } from '$app/navigation';
  import DocumentModal from '$lib/components/DocumentModal.svelte';
  import { CATEGORIES, getSourceInfo } from '$lib/data/sources';
  import { clockTime, dayEdges, isoDay, longDay, monthEdges, parseDay, shiftDay, tzOffsetOn } from '$lib/format';

  interface Entry {
    id: number;
    source: string;
    type: string;
    title: string;
    snippet: string;
    date: string | null;
    url: string | null;
  }

  interface Day {
    date: string;
    total: number;
    sources: { source: string; count: number }[];
    entries: Entry[];
    years?: { year: number; count: number; entries: Entry[] }[];
  }

  let { data } = $props();
  let date = $derived(data.date);

  let day = $state<Day | null>(null);
  let failed = $state(false);
  let monthCounts = $state<number[]>([]);
  let chosen = $state<Set<string>>(new Set());
  let opened = $state<Set<number>>(new Set());
  let documentId = $state<number | null>(null);

  const today = isoDay(new Date());
  const LIMIT = 1000;

  // Tags in a snippet are escaped by the server; show them as text
  const plain = (s: string) => s.replace(/<\/?mark>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

  $effect(() => {
    const d = date;
    let cancelled = false;
    day = null;
    failed = false;
    chosen = new Set();
    opened = new Set();
    const { start, end } = dayEdges(d);
    fetch(`/api/day?date=${d}&start=${start}&end=${end}&tzOffset=${tzOffsetOn(d)}&limit=${LIMIT}&years=3`)
      .then((res) => {
        if (!res.ok) throw new Error();
        return res.json();
      })
      .then((body) => {
        if (!cancelled) day = body;
      })
      .catch(() => {
        if (!cancelled) failed = true;
      });
    return () => {
      cancelled = true;
    };
  });

  let month = $derived(date.slice(0, 7));

  $effect(() => {
    const m = month;
    let cancelled = false;
    fetch(`/api/day/month?month=${m}&edges=${monthEdges(m).join(',')}`)
      .then((res) => (res.ok ? res.json() : { days: [] }))
      .then((body) => {
        if (!cancelled) monthCounts = body.days ?? [];
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  });

  // The kinds of record that day, biggest first
  let kinds = $derived.by(() => {
    const counts = new Map<string, number>();
    for (const s of day?.sources ?? []) {
      const cat = getSourceInfo(s.source).cat;
      counts.set(cat, (counts.get(cat) ?? 0) + s.count);
    }
    return [...counts].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count);
  });

  let shown = $derived(
    (day?.entries ?? []).filter((e) => chosen.size === 0 || chosen.has(getSourceInfo(e.source).cat))
  );

  /**
   * The day as a list of moments. A run of records from one source (an
   * afternoon of browsing, an album) is one line until it is opened.
   */
  interface Moment {
    key: number;
    source: string;
    entries: Entry[];
  }

  const RUN = 4;

  let moments = $derived.by(() => {
    const runs: Moment[] = [];
    for (const entry of shown) {
      const last = runs[runs.length - 1];
      if (last && last.source === entry.source) last.entries.push(entry);
      else runs.push({ key: entry.id, source: entry.source, entries: [entry] });
    }
    // Short runs read better as their own lines
    return runs.flatMap((run) =>
      run.entries.length >= RUN || run.entries.length === 1
        ? [run]
        : run.entries.map((e) => ({ key: e.id, source: e.source, entries: [e] }))
    );
  });

  function runTitle(run: Moment): string {
    const info = getSourceInfo(run.source);
    const names = [...new Set(run.entries.map((e) => plain(e.title).trim()).filter(Boolean))];
    return `${run.entries.length} from ${info.label}${names.length ? `, starting with ${names[0]}` : ''}`;
  }

  function runSummary(run: Moment): string {
    const names = [...new Set(run.entries.map((e) => plain(e.title).trim()).filter(Boolean))];
    const rest = names.slice(1, 4);
    const more = names.length - 1 - rest.length;
    return rest.join(', ') + (more > 0 ? ` and ${more} more` : '');
  }

  function toggleKind(key: string) {
    const next = new Set(chosen);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    chosen = next;
  }

  function toggleRun(key: number) {
    const next = new Set(opened);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    opened = next;
  }

  // The calendar: the month's days, after blanks for the weekdays before the 1st
  let calendar = $derived.by(() => {
    const first = parseDay(`${month}-01`);
    const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const peak = Math.max(1, ...monthCounts);
    const cells: ({ date: string; n: number; count: number; share: number } | null)[] = [];
    for (let i = 0; i < first.getDay(); i++) cells.push(null);
    for (let n = 1; n <= days; n++) {
      const count = monthCounts[n - 1] ?? 0;
      cells.push({ date: `${month}-${String(n).padStart(2, '0')}`, n, count, share: Math.sqrt(count / peak) });
    }
    return cells;
  });

  let monthName = $derived(parseDay(`${month}-01`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }));
  let dayName = $derived(parseDay(date).toLocaleDateString('en-US', { month: 'long', day: 'numeric' }));

  function shiftMonth(by: number): string {
    const d = parseDay(`${month}-01`);
    d.setMonth(d.getMonth() + by);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(parseDay(date).getDate(), last));
    return `/day/${isoDay(d)}`;
  }

  function onKey(e: KeyboardEvent) {
    if (documentId !== null || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    if (e.key === 'ArrowLeft') goto(`/day/${shiftDay(date, -1)}`);
    else if (e.key === 'ArrowRight' && date < today) goto(`/day/${shiftDay(date, 1)}`);
    else if (e.key === '/') {
      e.preventDefault();
      goto('/');
    }
  }
</script>

<svelte:head>
  <title>{longDay(date)} · Otso</title>
</svelte:head>

<svelte:window onkeydown={onKey} />

<div class="page">
  <header>
    <a class="brand" href="/">otso</a>
    <a class="back" href="/">Search</a>
    <a class="back" href="/?from={month}&to={month}">All of {monthName}</a>
    <span class="grow"></span>
    <a class="back" href="/coverage">Coverage</a>
  </header>

  <div class="body">
    <main>
      <div class="title">
        <a class="step" href="/day/{shiftDay(date, -1)}" aria-label="Previous day">‹</a>
        <h1>{longDay(date)}</h1>
        {#if date < today}
          <a class="step" href="/day/{shiftDay(date, 1)}" aria-label="Next day">›</a>
        {/if}
        {#if date !== today}
          <a class="today" href="/day/{today}">Today</a>
        {/if}
        <span class="grow"></span>
        {#if day}
          <span class="count">
            {day.total.toLocaleString()} {day.total === 1 ? 'record' : 'records'}{#if day.sources.length > 1}&nbsp;from {day.sources.length} sources{/if}
          </span>
        {/if}
      </div>

      {#if kinds.length > 1}
        <div class="kinds" role="group" aria-label="Kinds of record">
          {#each kinds as kind (kind.key)}
            {@const cat = CATEGORIES[kind.key]}
            <button aria-pressed={chosen.has(kind.key)} style:--cat-color={cat?.color ?? '#737373'} onclick={() => toggleKind(kind.key)}>
              <span class="dot"></span>{cat?.name ?? kind.key} <span class="n">{kind.count.toLocaleString()}</span>
            </button>
          {/each}
        </div>
      {/if}

      {#if failed}
        <p class="notice" role="alert">This day could not be loaded.</p>
      {:else if !day}
        <p class="notice">Loading…</p>
      {:else if day.total === 0}
        <p class="notice">Nothing was recorded on this day.</p>
      {:else}
        <ol class="moments">
          {#each moments as run (run.key)}
            {@const info = getSourceInfo(run.source)}
            {@const color = CATEGORIES[info.cat]?.color ?? '#737373'}
            {@const first = run.entries[0]}
            {#if run.entries.length === 1}
              <li>
                <span class="time">{clockTime(first.date)}</span>
                <span class="rail"><span class="dot" style:background={color}></span></span>
                <button class="moment" onclick={() => (documentId = first.id)}>
                  <span class="line">
                    <span class="name">{plain(first.title).trim() || plain(first.snippet).trim() || 'Untitled'}</span>
                    <span class="source">{info.label}</span>
                  </span>
                  {#if first.title.trim() && first.snippet.trim()}
                    <span class="sub">{plain(first.snippet)}</span>
                  {/if}
                </button>
              </li>
            {:else}
              {@const open = opened.has(run.key)}
              <li>
                <span class="time">{clockTime(first.date)}</span>
                <span class="rail"><span class="dot" style:background={color}></span></span>
                <button class="moment" aria-expanded={open} onclick={() => toggleRun(run.key)}>
                  <span class="line">
                    <span class="name">{runTitle(run)}</span>
                    <span class="grow"></span>
                    <span class="all">{open ? 'Show fewer' : `Show all ${run.entries.length}`}</span>
                  </span>
                  {#if !open && runSummary(run)}<span class="sub">{runSummary(run)}</span>{/if}
                </button>
              </li>
              {#if open}
                {#each run.entries as entry (entry.id)}
                  <li class="inner">
                    <span class="time">{clockTime(entry.date)}</span>
                    <span class="rail"><span class="dot small" style:background={color}></span></span>
                    <button class="moment" onclick={() => (documentId = entry.id)}>
                      <span class="line">
                        <span class="name">{plain(entry.title).trim() || plain(entry.snippet).trim() || 'Untitled'}</span>
                      </span>
                      {#if entry.title.trim() && entry.snippet.trim()}
                        <span class="sub">{plain(entry.snippet)}</span>
                      {/if}
                    </button>
                  </li>
                {/each}
              {/if}
            {/if}
          {/each}
        </ol>
        {#if day.total > day.entries.length}
          <p class="notice">
            Showing the first {day.entries.length.toLocaleString()} of {day.total.toLocaleString()}.
            <a href="/?from={month}&to={month}&sort=oldest">Browse the month in search</a>
          </p>
        {/if}
      {/if}
    </main>

    <aside>
      <section>
        <div class="cal-head">
          <span>{monthName}</span>
          <span class="cal-steps">
            <a href={shiftMonth(-1)} aria-label="Previous month">‹</a>
            <a href={shiftMonth(1)} aria-label="Next month">›</a>
          </span>
        </div>
        <div class="cal" role="group" aria-label={monthName}>
          {#each ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as letter}
            <span class="weekday" aria-hidden="true">{letter}</span>
          {/each}
          {#each calendar as cell}
            {#if cell}
              <a
                href="/day/{cell.date}"
                class:selected={cell.date === date}
                class:future={cell.date > today}
                aria-current={cell.date === date ? 'date' : undefined}
                title="{cell.count.toLocaleString()} {cell.count === 1 ? 'record' : 'records'}"
              >
                <span>{cell.n}</span>
                <span class="bar" style:width="{cell.count ? 4 + cell.share * 20 : 0}px"></span>
              </a>
            {:else}
              <span></span>
            {/if}
          {/each}
        </div>
        <p class="hint">The bar under each day shows how much was recorded.</p>
      </section>

      {#if day?.years?.length}
        <section>
          <h2>{dayName} in other years</h2>
          {#each [...day.years].reverse() as year (year.year)}
            {@const lead = year.entries.find((e) => e.title.trim()) ?? year.entries[0]}
            <a class="other" href="/day/{year.year}{date.slice(4)}">
              <span class="year">{year.year}</span>
              <span class="text">
                {year.count.toLocaleString()} {year.count === 1 ? 'record' : 'records'}{#if lead}&nbsp;· {plain(lead.title).trim() || plain(lead.snippet).trim()}{/if}
              </span>
            </a>
          {/each}
        </section>
      {/if}
    </aside>
  </div>
</div>

<DocumentModal {documentId} onClose={() => (documentId = null)} />

<style>
  .page {
    min-height: 100vh;
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
  }

  header {
    position: sticky;
    top: 0;
    z-index: 10;
    display: flex;
    align-items: center;
    gap: 18px;
    height: 56px;
    padding: 0 20px;
    background: var(--bg);
    border-bottom: 1px solid var(--line);
  }

  .brand {
    width: 94px;
    font-family: var(--mono);
    font-size: 15px;
    font-weight: 500;
    color: var(--text);
    text-decoration: none;
  }

  .back {
    font-size: 13px;
    color: var(--text-2);
    text-decoration: none;
  }

  .back:hover {
    color: var(--text);
  }

  .grow {
    flex: 1;
  }

  .body {
    flex: 1;
    display: flex;
    min-width: 0;
  }

  main {
    flex: 1;
    min-width: 0;
    padding: 26px 32px 60px 132px;
  }

  .title {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }

  h1 {
    margin: 0;
    font-size: 24px;
    font-weight: 600;
  }

  .step {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    border: 1px solid var(--line-2);
    border-radius: 8px;
    color: var(--text);
    font-size: 20px;
    text-decoration: none;
  }

  .step:hover,
  .today:hover {
    background: var(--field);
  }

  .today {
    padding: 0 12px;
    height: 40px;
    display: flex;
    align-items: center;
    border: 1px solid var(--line-2);
    border-radius: 8px;
    color: var(--text);
    font-size: 13px;
    text-decoration: none;
  }

  .count {
    font-size: 13px;
    color: var(--text-2);
  }

  .kinds {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 18px;
  }

  .kinds button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 12px;
    border-radius: 15px;
    border: 1px solid var(--line-2);
    background: transparent;
    color: var(--text);
    font-family: inherit;
    font-size: 13px;
    cursor: pointer;
  }

  .kinds button[aria-pressed='true'] {
    border-color: var(--cat-color);
    background: color-mix(in srgb, var(--cat-color) 18%, transparent);
  }

  .kinds .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--cat-color);
  }

  .n {
    font-size: 12px;
    color: var(--text-2);
  }

  .notice {
    margin: 28px 0 0;
    font-size: 14px;
    color: var(--text-2);
  }

  .notice a,
  .all {
    color: var(--accent);
  }

  .moments {
    list-style: none;
    margin: 18px 0 0;
    padding: 0;
  }

  .moments li {
    display: flex;
    gap: 16px;
    align-items: stretch;
  }

  .time {
    width: 70px;
    flex-shrink: 0;
    padding-top: 12px;
    font-family: var(--mono);
    font-size: 12px;
    color: var(--text-2);
    text-align: right;
    white-space: nowrap;
  }

  .rail {
    position: relative;
    width: 9px;
    flex-shrink: 0;
    display: flex;
    justify-content: center;
  }

  .rail::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    width: 1px;
    background: #2f2f2f;
  }

  .rail .dot {
    position: relative;
    margin-top: 15px;
    width: 9px;
    height: 9px;
    border-radius: 50%;
  }

  .rail .dot.small {
    margin-top: 16px;
    width: 5px;
    height: 5px;
  }

  .moment {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 9px 8px 11px;
    border: none;
    border-bottom: 1px solid #222;
    background: none;
    color: var(--text);
    font-family: inherit;
    font-size: 14px;
    text-align: left;
    cursor: pointer;
  }

  .moment:hover {
    background: var(--hover);
  }

  .line {
    display: flex;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
  }

  .name {
    min-width: 0;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .inner .name {
    font-weight: 400;
    color: var(--text-1);
  }

  .source {
    flex-shrink: 0;
    font-family: var(--mono);
    font-size: 12px;
    color: var(--text-2);
  }

  .all {
    flex-shrink: 0;
    font-size: 12px;
  }

  .sub {
    font-size: 13px;
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  aside {
    position: sticky;
    top: 56px;
    align-self: flex-start;
    flex-shrink: 0;
    width: min(34vw, 400px);
    max-height: calc(100vh - 56px);
    overflow-y: auto;
    box-sizing: border-box;
    padding: 26px;
    border-left: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    gap: 26px;
  }

  aside section {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }

  aside h2 {
    margin: 0;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-2);
  }

  .cal-head {
    display: flex;
    justify-content: space-between;
    font-size: 13px;
    font-weight: 600;
  }

  .cal-steps a {
    display: inline-block;
    width: 24px;
    color: var(--text-2);
    font-weight: 400;
    text-align: center;
    text-decoration: none;
  }

  .cal-steps a:hover {
    color: var(--text);
  }

  .cal {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 4px;
  }

  .weekday {
    font-size: 11px;
    color: var(--text-2);
    text-align: center;
  }

  .cal a {
    height: 42px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    border: 1px solid transparent;
    border-radius: 8px;
    color: var(--text);
    font-family: var(--mono);
    font-size: 12px;
    text-decoration: none;
  }

  .cal a:hover {
    background: var(--field);
  }

  .cal a.selected {
    background: #17302e;
    border-color: var(--accent);
  }

  .cal a.future {
    color: #6f6f6f;
    pointer-events: none;
  }

  .bar {
    height: 3px;
    border-radius: 2px;
    background: var(--accent);
  }

  .hint {
    margin: 0;
    font-size: 12px;
    color: var(--text-2);
  }

  .other {
    min-width: 0;
    display: flex;
    gap: 12px;
    align-items: baseline;
    font-size: 13px;
    text-decoration: none;
  }

  .year {
    width: 40px;
    flex-shrink: 0;
    font-family: var(--mono);
    color: var(--accent);
  }

  .text {
    min-width: 0;
    color: var(--text-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .other:hover .text {
    color: var(--text);
  }

  @media (max-width: 900px) {
    header {
      padding: calc(env(safe-area-inset-top)) max(14px, env(safe-area-inset-right)) 0 max(14px, env(safe-area-inset-left));
      height: calc(52px + env(safe-area-inset-top));
      gap: 14px;
    }

    .brand {
      width: auto;
    }

    .body {
      flex-direction: column;
    }

    main {
      padding: 18px max(14px, env(safe-area-inset-right)) 28px max(14px, env(safe-area-inset-left));
    }

    h1 {
      order: -1;
      flex-basis: 100%;
      font-size: 20px;
    }

    .time {
      width: 58px;
      font-size: 11px;
    }

    .moments li {
      gap: 10px;
    }

    .moment {
      min-height: 48px;
    }

    aside {
      position: static;
      width: auto;
      min-width: 0;
      align-self: stretch;
      max-height: none;
      border-left: none;
      border-top: 1px solid var(--line);
      padding: 22px max(14px, env(safe-area-inset-right)) calc(28px + env(safe-area-inset-bottom)) max(14px, env(safe-area-inset-left));
    }
  }
</style>
