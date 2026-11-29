<script lang="ts">
  import { CATEGORIES, getSourceInfo } from '$lib/data/sources';
  import { dayEdges, isoDay, tzOffsetOn } from '$lib/format';

  // What the search page shows before anything is typed: today so far, this
  // day in earlier years, and the searches made lately.

  interface Entry {
    id: number;
    source: string;
    title: string;
    snippet: string;
  }

  interface Day {
    total: number;
    sources: { source: string; count: number }[];
    entries: Entry[];
    years?: { year: number; count: number; entries: Entry[] }[];
  }

  interface Props {
    recent: string[];
    onSearch: (query: string) => void;
    onOpen: (id: number) => void;
  }

  let { recent, onSearch, onOpen }: Props = $props();

  const now = new Date();
  const today = isoDay(now);
  let day = $state<Day | null>(null);

  $effect(() => {
    const { start, end } = dayEdges(today);
    fetch(`/api/day?date=${today}&start=${start}&end=${end}&tzOffset=${tzOffsetOn(today)}&limit=300&years=3`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => (day = body))
      .catch(() => {});
  });

  const plain = (s: string) => s.replace(/<\/?mark>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const nameOf = (e: Entry) => plain(e.title).trim() || plain(e.snippet).trim();

  // Today by kind of record: the four biggest, each with a taste of what's in it
  let tiles = $derived.by(() => {
    if (!day) return [];
    const kinds = new Map<string, { count: number; names: string[] }>();
    for (const s of day.sources) {
      const cat = getSourceInfo(s.source).cat;
      const kind = kinds.get(cat) ?? { count: 0, names: [] };
      kind.count += s.count;
      kinds.set(cat, kind);
    }
    for (const e of day.entries) {
      const kind = kinds.get(getSourceInfo(e.source).cat);
      const name = nameOf(e);
      if (kind && name && kind.names.length < 3 && !kind.names.includes(name)) kind.names.push(name);
    }
    return [...kinds]
      .map(([key, kind]) => ({ key, ...kind }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 4);
  });

  // The three most recent years that have something on this day
  let years = $derived([...(day?.years ?? [])].reverse().slice(0, 3));

  let dateLine = now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  let dayName = now.toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
</script>

<div class="home">
  {#if recent.length > 0}
    <section class="recent" aria-label="Recent searches">
      <span class="label">Recent searches</span>
      {#each recent as text (text)}
        <button onclick={() => onSearch(text)}>{text}</button>
      {/each}
    </section>
  {/if}

  {#if day}
    <section>
      <div class="head">
        <h2>Today</h2>
        <span class="when">{dateLine}</span>
        <span class="grow"></span>
        {#if day.total > 0}<a href="/day/{today}">Open the whole day</a>{/if}
      </div>
      {#if tiles.length > 0}
        <div class="tiles">
          {#each tiles as tile (tile.key)}
            {@const cat = CATEGORIES[tile.key]}
            <a class="tile" href="/day/{today}">
              <span class="kind"><span class="dot" style:background={cat?.color ?? '#737373'}></span>{cat?.name ?? tile.key}</span>
              <span class="big">{tile.count.toLocaleString()}</span>
              <span class="sub">{tile.names.join(', ')}</span>
            </a>
          {/each}
        </div>
      {:else}
        <p class="quiet">Nothing has been recorded yet today.</p>
      {/if}
    </section>

    {#if years.length > 0}
      <section>
        <div class="head">
          <h2>On this day</h2>
          <span class="when">{dayName} in earlier years</span>
        </div>
        <div class="years">
          {#each years as year (year.year)}
            {@const ago = now.getFullYear() - year.year}
            <div class="card">
              <div class="card-head">
                <span class="year">{year.year}</span>
                <span class="ago">{ago} {ago === 1 ? 'year' : 'years'} ago</span>
                <span class="grow"></span>
                <a href="/day/{year.year}{today.slice(4)}">{year.count.toLocaleString()} {year.count === 1 ? 'record' : 'records'}</a>
              </div>
              {#each year.entries as entry (entry.id)}
                <button class="item" onclick={() => onOpen(entry.id)}>
                  <span class="dot" style:background={CATEGORIES[getSourceInfo(entry.source).cat]?.color ?? '#737373'}></span>
                  <span class="text">{nameOf(entry) || 'Untitled'}</span>
                </button>
              {/each}
            </div>
          {/each}
        </div>
      </section>
    {/if}
  {/if}
</div>

<style>
  .home {
    display: flex;
    flex-direction: column;
    gap: 26px;
    padding: 22px 20px 6px 146px;
  }

  .home:empty {
    display: none;
  }

  section {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }

  .recent {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .label {
    margin-right: 4px;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-2);
  }

  .recent button {
    height: 28px;
    max-width: 240px;
    padding: 0 12px;
    border: 1px solid var(--line-2);
    border-radius: 14px;
    background: none;
    color: var(--text);
    font-family: inherit;
    font-size: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
  }

  .recent button:hover {
    background: var(--field);
  }

  .head {
    display: flex;
    align-items: baseline;
    gap: 12px;
  }

  h2 {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
  }

  .when,
  .quiet {
    margin: 0;
    font-size: 13px;
    color: var(--text-2);
  }

  .grow {
    flex: 1;
  }

  a {
    color: var(--accent);
    font-size: 13px;
    text-decoration: none;
  }

  .tiles {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
    gap: 12px;
  }

  .tile,
  .card {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    padding: 14px 16px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: #1c1c1c;
  }

  .tile {
    color: var(--text);
  }

  .tile:hover {
    border-color: var(--line-2);
  }

  .kind {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 12px;
    color: var(--text-2);
  }

  .dot {
    flex-shrink: 0;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }

  .big {
    font-size: 18px;
    font-weight: 600;
  }

  .sub {
    font-size: 13px;
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .years {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 12px;
  }

  .card {
    gap: 8px;
  }

  .card-head {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }

  .year {
    font-family: var(--mono);
    font-size: 16px;
    font-weight: 500;
  }

  .ago {
    font-size: 12px;
    color: var(--text-2);
  }

  .card-head a {
    font-size: 12px;
  }

  .item {
    display: flex;
    align-items: baseline;
    gap: 9px;
    min-width: 0;
    padding: 0;
    border: none;
    background: none;
    color: var(--text-1);
    font-family: inherit;
    font-size: 13px;
    line-height: 1.4;
    text-align: left;
    cursor: pointer;
  }

  .item:hover {
    color: var(--text);
  }

  .text {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  @media (max-width: 720px), (max-width: 950px) and (pointer: coarse) {
    .home {
      gap: 22px;
      padding: 16px max(14px, env(safe-area-inset-right)) 4px max(14px, env(safe-area-inset-left));
    }

    .recent button {
      height: 36px;
      border-radius: 18px;
    }

    .item {
      min-height: 32px;
      align-items: center;
    }
  }
</style>
