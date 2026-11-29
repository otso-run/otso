<script lang="ts">
  import { monthLabel } from '$lib/format';

  // A slim, always-visible bar chart of the current results by month. Drag
  // across it to keep only those months; click one bar for a single month.

  interface Bucket {
    month: string;
    source: string;
    count: number;
  }

  interface DateRange {
    start: string;
    end: string;
  }

  interface Props {
    query: string;
    sources?: string[];
    dateRange: DateRange | null;
    onDateRangeChange: (range: DateRange | null) => void;
  }

  let { query, sources, dateRange, onDateRangeChange }: Props = $props();

  // The whole archive by month: it sets the axis, so the bars keep their
  // place whatever is searched for.
  let archive = $state<Record<string, number>>({});
  let counts = $state<Record<string, number>>({});
  let loaded = $state(false);
  let lastParams = '';

  function byMonth(buckets: Bucket[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const b of buckets) {
      if (b.month) out[b.month] = (out[b.month] ?? 0) + b.count;
    }
    return out;
  }

  let whole: Promise<{ buckets?: Bucket[] }> | null = null;
  const fetchWhole = () => (whole ??= fetch('/api/timeline').then((res) => res.json()));

  $effect(() => {
    fetchWhole().then((data) => {
      archive = byMonth(data.buckets ?? []);
      loaded = true;
    });
  });

  $effect(() => {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (sources) params.set('sources', sources.join(','));
    const key = params.toString();
    if (key === lastParams && loaded) return;
    lastParams = key;
    // No sources left to show
    if (sources && sources.length === 0) {
      counts = {};
      return;
    }
    const request = key ? fetch(`/api/timeline?${key}`).then((res) => res.json()) : fetchWhole();
    request.then((data) => {
      if (key === lastParams) counts = byMonth(data.buckets ?? []);
    });
  });

  /**
   * The months along the axis. A few records with stray dates (1970, or years
   * ahead) would squeeze everything else into a sliver, so the axis starts
   * where the first thousandth of the archive ends, and stops at this month.
   */
  let months = $derived.by(() => {
    const dated = Object.keys(archive).sort();
    if (dated.length === 0) return [];
    const total = dated.reduce((sum, m) => sum + archive[m], 0);
    let seen = 0;
    let first = dated[0];
    for (const m of dated) {
      seen += archive[m];
      if (seen >= total / 1000) {
        first = m;
        break;
      }
    }
    const now = new Date();
    const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const last = dated[dated.length - 1] < thisMonth ? dated[dated.length - 1] : thisMonth;
    if (first > last) return [];

    const out: string[] = [];
    let [y, m] = first.split('-').map(Number);
    for (let guard = 0; guard < 1200; guard++) {
      const key = `${y}-${String(m).padStart(2, '0')}`;
      out.push(key);
      if (key >= last) break;
      if (++m > 12) {
        m = 1;
        y++;
      }
    }
    return out;
  });

  let peak = $derived(Math.max(1, ...months.map((m) => counts[m] ?? 0)));

  // Dragging
  let chart: HTMLDivElement | null = $state(null);
  let dragFrom = $state<number | null>(null);
  let dragTo = $state<number | null>(null);
  let hover = $state<number | null>(null);

  function indexAt(clientX: number): number {
    if (!chart || months.length === 0) return 0;
    const rect = chart.getBoundingClientRect();
    const i = Math.floor(((clientX - rect.left) / rect.width) * months.length);
    return Math.max(0, Math.min(months.length - 1, i));
  }

  function pointerDown(e: PointerEvent) {
    if (e.button !== 0 || months.length === 0) return;
    chart?.setPointerCapture(e.pointerId);
    dragFrom = dragTo = indexAt(e.clientX);
  }

  function pointerMove(e: PointerEvent) {
    hover = indexAt(e.clientX);
    if (dragFrom !== null) dragTo = hover;
  }

  function pointerUp() {
    if (dragFrom === null || dragTo === null) return;
    const a = months[Math.min(dragFrom, dragTo)];
    const b = months[Math.max(dragFrom, dragTo)];
    dragFrom = dragTo = null;
    onDateRangeChange({ start: `${a}-01`, end: `${b}-31` });
  }

  // What is marked: the drag in progress, or the range in effect
  let marked = $derived.by((): [number, number] | null => {
    if (dragFrom !== null && dragTo !== null) return [Math.min(dragFrom, dragTo), Math.max(dragFrom, dragTo)];
    if (!dateRange || months.length === 0) return null;
    const start = dateRange.start.slice(0, 7);
    const end = dateRange.end.slice(0, 7);
    if (end < months[0] || start > months[months.length - 1]) return null;
    const from = months.findIndex((m) => m >= start);
    let to = months.length - 1;
    while (to > 0 && months[to] > end) to--;
    return [Math.max(0, from), to];
  });

  // A label under each January, thinned out until they fit
  let years = $derived.by(() => {
    const all = months.map((m, i) => ({ m, i })).filter(({ m }) => m.endsWith('-01'));
    const step = Math.max(1, Math.ceil(all.length / 14));
    return all
      .filter(({ m }) => parseInt(m) % step === 0)
      .map(({ m, i }) => ({ text: m.slice(0, 4), left: (i / months.length) * 100 }));
  });

  let tip = $derived.by(() => {
    if (dragFrom !== null && dragTo !== null) {
      const a = months[Math.min(dragFrom, dragTo)];
      const b = months[Math.max(dragFrom, dragTo)];
      return { at: dragTo, text: a === b ? monthLabel(a) : `${monthLabel(a)} to ${monthLabel(b)}` };
    }
    if (hover === null || !months[hover]) return null;
    const n = counts[months[hover]] ?? 0;
    return { at: hover, text: `${monthLabel(months[hover])} · ${n.toLocaleString()}` };
  });
</script>

{#if months.length > 1}
  <div class="strip">
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="chart"
      bind:this={chart}
      onpointerdown={pointerDown}
      onpointermove={pointerMove}
      onpointerup={pointerUp}
      onpointercancel={() => (dragFrom = dragTo = null)}
      onpointerleave={() => (hover = null)}
      title="Drag to keep only these months"
    >
      <svg viewBox="0 0 {months.length} 100" preserveAspectRatio="none" aria-hidden="true">
        {#if marked}
          <rect class="band" x={marked[0]} y="0" width={marked[1] - marked[0] + 1} height="100" />
        {/if}
        {#each months as month, i (month)}
          {@const n = counts[month] ?? 0}
          {#if n > 0}
            {@const h = Math.max(4, Math.sqrt(n / peak) * 100)}
            <rect
              class="bar"
              class:on={marked !== null && i >= marked[0] && i <= marked[1]}
              class:off={marked !== null && (i < marked[0] || i > marked[1])}
              x={i + 0.1}
              y={100 - h}
              width="0.8"
              height={h}
            />
          {/if}
        {/each}
      </svg>
      {#if tip}
        <span class="tip" style:left="{((tip.at + 0.5) / months.length) * 100}%">{tip.text}</span>
      {/if}
    </div>
    <div class="years" aria-hidden="true">
      {#each years as year}
        <span style:left="{year.left}%">{year.text}</span>
      {/each}
    </div>
  </div>
{/if}

<style>
  .strip {
    flex: 1;
    min-width: 0;
    user-select: none;
  }

  .chart {
    position: relative;
    height: 34px;
    cursor: crosshair;
    touch-action: none;
  }

  svg {
    display: block;
    width: 100%;
    height: 100%;
  }

  .bar {
    fill: #4a4a4a;
  }

  .bar.on {
    fill: var(--accent);
  }

  .bar.off {
    fill: #333;
  }

  .band {
    fill: rgba(78, 205, 196, 0.1);
  }

  .tip {
    position: absolute;
    bottom: calc(100% + 2px);
    transform: translateX(-50%);
    padding: 2px 8px;
    border-radius: 4px;
    background: #2a2a2a;
    color: var(--text);
    font-family: var(--mono);
    font-size: 11px;
    white-space: nowrap;
    pointer-events: none;
    z-index: 2;
  }

  .years {
    position: relative;
    height: 14px;
    font-family: var(--mono);
    font-size: 10px;
    color: var(--text-2);
  }

  .years span {
    position: absolute;
    top: 2px;
  }
</style>
