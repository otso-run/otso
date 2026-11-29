<script lang="ts">
  import { onMount } from 'svelte';
  import { CATEGORIES, getSourceInfo, getSourceCategory } from '$lib/data/sources';
  import {
    type Lane,
    type Gap,
    decodeLane,
    trimStrays,
    mergeLanes,
    binLane,
    countBetween,
    axisTicks,
    formatRange,
    formatSpan,
    formatAgo,
    formatCount,
    formatDay,
    dayToDate
  } from '$lib/data/coverage';

  type SortMode = 'records' | 'recent' | 'stale' | 'first' | 'name';
  type Preset = 'all' | '10y' | '5y' | '1y' | '3m';

  const PRESETS: { key: Preset; label: string; days: number }[] = [
    { key: 'all', label: 'All', days: Infinity },
    { key: '10y', label: '10y', days: 3653 },
    { key: '5y', label: '5y', days: 1826 },
    { key: '1y', label: '1y', days: 365 },
    { key: '3m', label: '3m', days: 91 }
  ];

  const GAP_OPTIONS = [
    { days: 7, label: '1 week' },
    { days: 30, label: '1 month' },
    { days: 90, label: '3 months' },
    { days: 365, label: '1 year' }
  ];

  // Raw: the lanes are replaced whole, never changed in place, and tracking
  // every gap of every source made each redraw take seconds
  let lanes = $state.raw<Lane[]>([]);
  let loadError = $state<string | null>(null);
  let loaded = $state(false);
  let today = $state(Math.floor(Date.now() / 86_400_000));
  let fullStart = $state(0);
  /** Where the default view starts: drops a thin tail of very old records */
  let typicalStart = $state(0);
  let showAll = $state(false);
  let viewStart = $state(0);
  let viewEnd = $state(0);
  let preset = $state<Preset | null>('all');
  let gapThreshold = $state(30);
  let sortMode = $state<SortMode>('records');
  let expanded = $state<Set<string>>(new Set());
  /** Group sources by the home page's categories (browse, listen, …) */
  let grouped = $state(true);
  /** Categories whose sources are listed under their combined lane */
  let openGroups = $state<Set<string>>(new Set());
  /** Sources marked as no longer in use (shared with `otso archive`) */
  let archivedList = $state<string[]>([]);
  let archiveError = $state<string | null>(null);
  let trackWidth = $state(0);
  let trackEl: HTMLDivElement | null = $state(null);
  let lanesEl: HTMLDivElement | null = $state(null);
  // Plain, not $state: the drawing effect below would otherwise run again for
  // every canvas that mounts, redrawing every lane each time
  const canvases: Record<string, HTMLCanvasElement | undefined> = {};
  let isPhone = $state(false);

  // Cell counts for each lane as last drawn, for hover lookups
  const drawnBins = new Map<string, Float64Array>();

  let hover = $state<{
    source: string;
    start: number;
    end: number;
    count: number;
    gap: Gap | null;
    stale: boolean;
    lastDay: number;
    x: number;
    y: number;
  } | null>(null);

  onMount(() => {
    const mq = window.matchMedia('(max-width: 720px), (max-width: 950px) and (pointer: coarse)');
    const onMq = () => (isPhone = mq.matches);
    onMq();
    mq.addEventListener('change', onMq);

    try {
      const saved = JSON.parse(localStorage.getItem('otso.coverage') ?? '{}');
      if (GAP_OPTIONS.some((o) => o.days === saved.gapThreshold)) gapThreshold = saved.gapThreshold;
      if (['records', 'recent', 'stale', 'first', 'name'].includes(saved.sortMode)) sortMode = saved.sortMode;
      if (typeof saved.grouped === 'boolean') grouped = saved.grouped;
    } catch {
      // Private mode or blocked storage: use the defaults
    }

    load();
    return () => mq.removeEventListener('change', onMq);
  });

  $effect(() => {
    const prefs = JSON.stringify({ gapThreshold, sortMode, grouped });
    try {
      localStorage.setItem('otso.coverage', prefs);
    } catch {
      // Not saved; harmless
    }
  });

  async function load() {
    try {
      const [res, arch] = await Promise.all([
        fetch('/api/coverage'),
        fetch('/api/archived').then((r) => (r.ok ? r.json() : { archived: [] })).catch(() => ({ archived: [] }))
      ]);
      archivedList = arch.archived ?? [];
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      lanes = data.sources.map(decodeLane).map(trimStrays);
      today = data.today;
      // Where the lanes start once stray early dates are left off
      const dated = lanes.filter((l) => l.total > 0);
      fullStart = dated.length ? Math.min(...dated.map((l) => l.firstDay)) : data.minDay;
      typicalStart = findTypicalStart(lanes, data.minDay);
      setPreset('all');
      loaded = true;
    } catch (err) {
      loadError = err instanceof Error ? err.message : String(err);
    }
  }

  // The day by which 0.1% of dated records have happened. A handful of
  // records with bad or ancient timestamps shouldn't squash everything else
  // into the right-hand edge, so the default view starts there when the tail
  // before it is long.
  function findTypicalStart(all: Lane[], minDay: number): number {
    const total = all.reduce((n, l) => n + l.total, 0);
    if (total === 0) return minDay;
    const points: [number, number][] = [];
    for (const lane of all) {
      // Only the earliest records matter; cap the work per lane
      const n = Math.min(lane.days.length, 2000);
      for (let i = 0; i < n; i++) points.push([lane.days[i], lane.counts[i]]);
    }
    points.sort((a, b) => a[0] - b[0]);
    const target = total * 0.001;
    let seen = 0;
    for (const [day, count] of points) {
      seen += count;
      if (seen > target) return day - (dayToDate(day).getUTCDate() - 1); // start of that month
    }
    return minDay;
  }

  let axisEnd = $derived(Math.max(today, ...lanes.map((l) => l.lastDay)));
  let defaultStart = $derived(!showAll && typicalStart - fullStart > 730 ? typicalStart : fullStart);
  let hiddenEarly = $derived(
    defaultStart > fullStart ? lanes.reduce((n, l) => n + countBetween(l, fullStart, defaultStart - 1), 0) : 0
  );

  function setPreset(key: Preset) {
    const p = PRESETS.find((p) => p.key === key)!;
    preset = key;
    viewEnd = axisEnd;
    viewStart = Number.isFinite(p.days) ? Math.max(fullStart, axisEnd - p.days + 1) : defaultStart;
  }

  function zoomTo(start: number, end: number) {
    const pad = Math.max(3, Math.round((end - start) * 0.15));
    viewStart = Math.max(fullStart, start - pad);
    viewEnd = Math.min(axisEnd, end + pad);
    preset = null;
  }

  const GROUP_PREFIX = 'category:';
  const ARCHIVED_KEY = 'archived:all';

  function isArchived(name: string): boolean {
    return archivedList.some((a) => name === a || name.startsWith(`${a}-`));
  }

  /** Is this lane, or every source in it, archived? */
  function laneArchived(lane: Lane): boolean {
    return lane.source === ARCHIVED_KEY || isArchived(lane.source);
  }

  async function setArchived(source: string, archived: boolean) {
    archiveError = null;
    try {
      const res = await fetch('/api/archived', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source, archived })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      archivedList = data.archived;
    } catch (err) {
      archiveError = err instanceof Error ? err.message : String(err);
    }
  }

  function laneLabel(lane: Lane): string {
    if (lane.source === ARCHIVED_KEY) return 'Archived';
    if (lane.members) {
      const key = lane.source.slice(GROUP_PREFIX.length);
      return CATEGORIES[key]?.name ?? key;
    }
    return getSourceInfo(lane.source).label;
  }

  function laneColor(lane: Lane): string {
    if (lane.source === ARCHIVED_KEY) return '#737373';
    if (lane.members) return CATEGORIES[lane.source.slice(GROUP_PREFIX.length)]?.color ?? '#525252';
    return getSourceCategory(lane.source).color;
  }

  function sortLanes(list: Lane[]): Lane[] {
    const out = [...list];
    const label = (l: Lane) => laneLabel(l).toLowerCase();
    switch (sortMode) {
      case 'recent':
        return out.sort((a, b) => b.lastDay - a.lastDay);
      case 'stale':
        return out.sort((a, b) => (a.total ? a.lastDay : Infinity) - (b.total ? b.lastDay : Infinity));
      case 'first':
        return out.sort((a, b) => a.firstDay - b.firstDay);
      case 'name':
        return out.sort((a, b) => label(a).localeCompare(label(b)));
      default:
        return out.sort((a, b) => b.total - a.total);
    }
  }

  // Every category gets a combined lane that its sources sit under
  let activeLanes = $derived(lanes.filter((l) => !isArchived(l.source)));
  let archivedLanes = $derived(lanes.filter((l) => isArchived(l.source)));

  let groups = $derived.by(() => {
    const byCat = new Map<string, Lane[]>();
    for (const lane of activeLanes) {
      const cat = getSourceInfo(lane.source).cat;
      byCat.set(cat, [...(byCat.get(cat) ?? []), lane]);
    }
    return [...byCat.entries()].map(([cat, members]) => mergeLanes(GROUP_PREFIX + cat, members));
  });

  interface Row {
    lane: Lane;
    kind: 'source' | 'group' | 'member';
  }

  // Archived sources sit together at the bottom, closed until you open them
  let archivedGroup = $derived(archivedLanes.length ? mergeLanes(ARCHIVED_KEY, archivedLanes) : null);

  // What's on screen, top to bottom
  let rows = $derived.by((): Row[] => {
    const out: Row[] = [];
    const bySource = new Map(lanes.map((l) => [l.source, l]));
    const top = grouped ? sortLanes(groups) : sortLanes(activeLanes);
    for (const lane of top) {
      if (!lane.members) {
        out.push({ lane, kind: 'source' });
        continue;
      }
      out.push({ lane, kind: 'group' });
      if (openGroups.has(lane.source)) {
        for (const m of sortLanes(lane.members.map((s) => bySource.get(s)!))) out.push({ lane: m, kind: 'member' });
      }
    }
    if (archivedGroup) {
      out.push({ lane: archivedGroup, kind: 'group' });
      if (openGroups.has(ARCHIVED_KEY)) {
        for (const m of sortLanes(archivedLanes)) out.push({ lane: m, kind: 'member' });
      }
    }
    return out;
  });

  let groupLanes = $derived([...groups.filter((g) => g.members), ...(archivedGroup ? [archivedGroup] : [])]);
  let allOpen = $derived(groupLanes.length > 0 && groupLanes.every((g) => openGroups.has(g.source)));

  function toggleGroup(key: string) {
    const next = new Set(openGroups);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    openGroups = next;
  }

  function toggleAllGroups() {
    openGroups = allOpen ? new Set() : new Set(groupLanes.map((g) => g.source));
  }

  function bigGaps(lane: Lane): Gap[] {
    return lane.gaps.filter((g) => g.length >= gapThreshold);
  }

  function staleDays(lane: Lane): number {
    return lane.total ? today - lane.lastDay : 0;
  }

  let totals = $derived({
    records: lanes.reduce((n, l) => n + l.total, 0),
    undated: lanes.reduce((n, l) => n + l.undated, 0),
    strays: lanes.reduce((n, l) => n + (l.strays?.count ?? 0), 0),
    withGaps: activeLanes.filter((l) => bigGaps(l).length > 0).length,
    stale: activeLanes.filter((l) => l.total && staleDays(l) >= gapThreshold).length,
    archived: archivedLanes.length
  });

  let ticks = $derived(trackWidth > 0 && viewEnd > viewStart ? axisTicks(viewStart, viewEnd, trackWidth, isPhone ? 44 : 56) : []);

  function xOf(day: number): number {
    return ((day - viewStart) / (viewEnd - viewStart + 1)) * trackWidth;
  }

  // Track the shared width of the time axis
  $effect(() => {
    if (!trackEl) return;
    const ro = new ResizeObserver(([entry]) => (trackWidth = Math.floor(entry.contentRect.width)));
    ro.observe(trackEl);
    return () => ro.disconnect();
  });

  const LANE_H = 18;

  // Redraw every lane when the data, view, width or gap size changes
  $effect(() => {
    const width = trackWidth;
    const start = viewStart;
    const end = viewEnd;
    const threshold = gapThreshold;
    const cellPx = isPhone ? 2 : 3;
    if (!width || end <= start) return;
    const span = end - start + 1;
    const bins = Math.max(1, Math.min(span, Math.floor(width / cellPx)));
    const dpr = window.devicePixelRatio || 1;

    void archivedList; // redraw when a source is archived or unarchived
    for (const { lane } of rows) {
      const canvas = canvases[lane.source];
      if (!canvas) continue;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(LANE_H * dpr);
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, LANE_H);

      const x = (day: number) => ((day - start) / span) * width;
      const color = laneColor(lane);

      if (lane.total === 0) {
        drawnBins.set(lane.source, new Float64Array(bins));
        continue;
      }

      // Span the source has been collecting for
      const s0 = Math.max(start, lane.firstDay);
      const s1 = Math.min(end, lane.lastDay);
      if (s1 >= s0) {
        ctx.fillStyle = '#222222';
        ctx.fillRect(x(s0), 0, x(s1 + 1) - x(s0), LANE_H);
      }

      // Gaps inside that span
      ctx.fillStyle = 'rgba(248, 113, 113, 0.14)';
      const gapLines: [number, number][] = [];
      for (const g of lane.gaps) {
        if (g.length < threshold) break; // sorted longest first
        if (g.end < start || g.start > end) continue;
        const a = x(Math.max(g.start, start));
        const b = x(Math.min(g.end, end) + 1);
        ctx.fillRect(a, 0, b - a, LANE_H);
        gapLines.push([a, b]);
      }

      // Records, shaded by how many fell in each cell compared with this
      // source's busiest cell in view (log scale, so quiet stretches show)
      const binned = binLane(lane, start, end, bins);
      drawnBins.set(lane.source, binned);
      let max = 0;
      for (const v of binned) if (v > max) max = v;
      const logMax = Math.log1p(max);
      ctx.fillStyle = color;
      for (let b = 0; b < bins; b++) {
        const v = binned[b];
        if (!v) continue;
        ctx.globalAlpha = 0.3 + 0.7 * (logMax ? Math.log1p(v) / logMax : 1);
        const a = (b / bins) * width;
        const w = Math.max(1, ((b + 1) / bins) * width - a);
        ctx.fillRect(a, 1, w, LANE_H - 2);
      }
      ctx.globalAlpha = 1;

      ctx.fillStyle = '#f87171';
      for (const [a, b] of gapLines) ctx.fillRect(a, LANE_H - 2, Math.max(1, b - a), 2);

      // Nothing since the last record (expected once a source is archived)
      if (!laneArchived(lane) && today - lane.lastDay >= threshold && lane.lastDay < end) {
        const a = x(Math.max(start, lane.lastDay + 1));
        const b = x(end + 1);
        ctx.fillStyle = 'rgba(251, 191, 36, 0.1)';
        ctx.fillRect(a, 0, b - a, LANE_H);
        ctx.fillStyle = '#fbbf24';
        for (let px = a; px < b; px += 6) ctx.fillRect(px, LANE_H - 2, Math.min(3, b - px), 2);
      }
    }
  });

  function dayAt(clientX: number): number {
    if (!trackEl) return viewStart;
    const rect = trackEl.getBoundingClientRect();
    const f = Math.max(0, Math.min(0.9999, (clientX - rect.left) / rect.width));
    return viewStart + Math.floor(f * (viewEnd - viewStart + 1));
  }

  function showHover(lane: Lane, clientX: number, clientY: number) {
    const bins = drawnBins.get(lane.source);
    if (!bins || !trackEl) return;
    const rect = trackEl.getBoundingClientRect();
    const f = Math.max(0, Math.min(0.9999, (clientX - rect.left) / rect.width));
    const b = Math.floor(f * bins.length);
    const span = viewEnd - viewStart + 1;
    const start = viewStart + Math.ceil((b * span) / bins.length);
    const end = Math.max(start, viewStart + Math.ceil(((b + 1) * span) / bins.length) - 1);
    const day = dayAt(clientX);
    const gap = bins[b] ? null : (lane.gaps.find((g) => day >= g.start && day <= g.end) ?? null);
    hover = {
      source: lane.source,
      start,
      end,
      count: bins[b],
      gap,
      stale: lane.total > 0 && day > lane.lastDay && !laneArchived(lane),
      lastDay: lane.lastDay,
      x: clientX,
      y: clientY
    };
  }

  // Drag across the lanes (mouse) or the axis (any pointer) to zoom
  let drag = $state<{ from: number; to: number } | null>(null);

  function startDrag(e: PointerEvent) {
    if (e.button !== 0) return;
    if (e.pointerType !== 'mouse' && !(e.currentTarget as HTMLElement).classList.contains('axis-track')) return;
    const day = dayAt(e.clientX);
    drag = { from: day, to: day };
    hover = null;

    const move = (ev: PointerEvent) => {
      if (drag) drag = { ...drag, to: dayAt(ev.clientX) };
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (!drag) return;
      const a = Math.min(drag.from, drag.to);
      const b = Math.max(drag.from, drag.to);
      drag = null;
      // A click is not a zoom; anything narrower than ~6px probably wasn't meant
      if (xOf(b) - xOf(a) >= 6 && b > a) {
        viewStart = a;
        viewEnd = b;
        preset = null;
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  let dragBox = $derived.by(() => {
    if (!drag || !trackEl || !lanesEl) return null;
    const a = Math.min(drag.from, drag.to);
    const b = Math.max(drag.from, drag.to);
    return {
      left: trackEl.offsetLeft + xOf(a),
      width: Math.max(1, xOf(b + 1) - xOf(a)),
      label: formatRange(a, b)
    };
  });

  function toggleExpanded(source: string) {
    const next = new Set(expanded);
    if (next.has(source)) next.delete(source);
    else next.add(source);
    expanded = next;
  }

  function sinceLabel(lane: Lane): string {
    const s = staleDays(lane);
    return s < 2 ? 'now' : String(dayToDate(lane.lastDay).getUTCFullYear());
  }

  let isZoomed = $derived(preset === null);

  // Svelte delegates onclick to the document, so the browser doesn't see the
  // track itself as tappable and nudges taps onto the nearby lane label.
  // A listener on the element keeps taps where the finger lands.
  function tapTarget(node: HTMLElement, handler: (e: PointerEvent) => void) {
    const listener = (e: Event) => handler(e as PointerEvent);
    node.addEventListener('click', listener);
    return {
      update(next: (e: PointerEvent) => void) {
        handler = next;
      },
      destroy() {
        node.removeEventListener('click', listener);
      }
    };
  }
</script>

<svelte:head>
  <title>Coverage · Otso Search</title>
</svelte:head>

<svelte:window onscroll={() => (hover = null)} onpointerdown={() => (hover = null)} />

<div class="page">
  <header class="top">
    <a class="brand" href="/">otso</a>
    <a class="back" href="/">Search</a>
    <span class="grow"></span>
    <span class="here" aria-current="page">Coverage</span>
  </header>

  <div class="head">
    <div class="title-row">
      <h1>Coverage</h1>
      {#if loaded}
        <span class="summary">
          {lanes.length} sources · {formatCount(totals.records)} records
          {#if totals.withGaps}· <span class="gap-text">{totals.withGaps} with gaps</span>{/if}
          {#if totals.stale}· <span class="stale-text">{totals.stale} quiet</span>{/if}
          {#if totals.archived}· {totals.archived} archived{/if}
        </span>
      {/if}
    </div>

    <div class="controls">
      <div class="segmented" role="group" aria-label="Time range">
        {#each PRESETS as p}
          <button class:active={preset === p.key} aria-pressed={preset === p.key} onclick={() => setPreset(p.key)}>
            {p.label}
          </button>
        {/each}
        {#if isZoomed}
          <button class="active zoom-label" onclick={() => setPreset('all')} aria-label="Reset zoom">
            {formatRange(viewStart, viewEnd)} ×
          </button>
        {/if}
      </div>
      <label class="select">
        <span>Gaps of at least</span>
        <select bind:value={gapThreshold}>
          {#each GAP_OPTIONS as o}
            <option value={o.days}>{o.label}</option>
          {/each}
        </select>
      </label>
      <label class="select">
        <span>Sort by</span>
        <select bind:value={sortMode}>
          <option value="records">Most records</option>
          <option value="recent">Latest</option>
          <option value="stale">Quietest</option>
          <option value="first">Oldest</option>
          <option value="name">Name</option>
        </select>
      </label>
      <div class="segmented" role="group" aria-label="Grouping">
        <button class:active={grouped} aria-pressed={grouped} onclick={() => (grouped = !grouped)}>
          By category
        </button>
        {#if grouped && groupLanes.length}
          <button onclick={toggleAllGroups}>{allOpen ? 'Collapse all' : 'Expand all'}</button>
        {/if}
      </div>
    </div>

    <!-- Shared time axis -->
    <div class="lane axis-row">
      <div class="lane-label axis-spacer"></div>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="axis-track" bind:this={trackEl} onpointerdown={startDrag} title="Drag to zoom">
        {#each ticks as t (t.day)}
          <span class="tick" class:major={t.major} style:left="{xOf(t.day)}px">{t.label}</span>
        {/each}
      </div>
      <div class="lane-stats axis-spacer"></div>
    </div>
  </div>

  {#if loadError}
    <p class="message">Couldn't load coverage: {loadError}</p>
  {:else if !loaded}
    <p class="message">Reading the index<span class="loading">...</span></p>
  {:else if lanes.length === 0}
    <p class="message">The index has no records yet.</p>
  {:else}
    <div class="lanes" bind:this={lanesEl}>
      {#each rows as { lane, kind } (lane.source)}
        {@const label = laneLabel(lane)}
        {@const color = laneColor(lane)}
        {@const gaps = bigGaps(lane)}
        {@const stale = staleDays(lane)}
        {@const isGroup = kind === 'group'}
        {@const open = isGroup ? openGroups.has(lane.source) : expanded.has(lane.source)}
        {@const archived = laneArchived(lane)}
        <div class="lane" class:open class:group={isGroup} class:member={kind === 'member'} class:archived>
          <button
            class="lane-label"
            aria-expanded={open}
            onclick={() => (isGroup ? toggleGroup(lane.source) : toggleExpanded(lane.source))}
            title={isGroup ? lane.members!.map((s) => getSourceInfo(s).label).join(', ') : lane.source}
          >
            {#if isGroup}
              <span class="icon chevron">{open ? '▾' : '▸'}</span>
              <span class="dot" style:background={color}></span>
              <span class="name">{label}</span>
              <span class="members">{lane.members!.length}</span>
            {:else}
              <span class="icon" style:color>{getSourceInfo(lane.source).icon}</span>
              <span class="name">{label}</span>
            {/if}
          </button>
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="lane-track"
            onpointerdown={startDrag}
            onpointermove={(e) => !drag && e.pointerType === 'mouse' && showHover(lane, e.clientX, e.clientY)}
            onpointerleave={(e) => e.pointerType === 'mouse' && (hover = null)}
            use:tapTarget={(e) => {
              if (e.pointerType && e.pointerType !== 'mouse') showHover(lane, e.clientX, e.clientY);
            }}
          >
            <canvas
              bind:this={canvases[lane.source]}
              style:width="{trackWidth}px"
              style:height="{LANE_H}px"
              aria-label="{label}: {lane.total} records{gaps.length ? `, ${gaps.length} gaps` : ''}"
            ></canvas>
          </div>
          <div class="lane-stats">
            <span class="count">{formatCount(lane.total)}</span>
            {#if lane.total}
              <span class="years">
                {dayToDate(lane.firstDay).getUTCFullYear()}–<span class:stale-text={!archived && stale >= gapThreshold}
                  >{sinceLabel(lane)}</span
                >
              </span>
            {/if}
            {#if gaps.length}
              <span class="gap-text">{gaps.length} gap{gaps.length === 1 ? '' : 's'}</span>
            {/if}
          </div>

          {#if open && !isGroup}
            <div class="details">
              <div class="facts">
                {#if lane.total}
                  <span>First record {formatDay(lane.firstDay)}</span>
                  <span class:stale-text={!archived && stale >= gapThreshold}>
                    Latest {formatDay(lane.lastDay)} ({formatAgo(stale)})
                  </span>
                  <span>{lane.days.length.toLocaleString()} days with records</span>
                {/if}
                {#if lane.undated}
                  <span>{lane.undated.toLocaleString()} undated, not shown</span>
                {/if}
                {#if lane.strays}
                  {@const y0 = dayToDate(lane.strays.firstDay).getUTCFullYear()}
                  {@const y1 = dayToDate(lane.strays.lastDay).getUTCFullYear()}
                  <span>
                    {lane.strays.count.toLocaleString()} earlier {lane.strays.count === 1 ? 'record' : 'records'}
                    dated {y0 === y1 ? y0 : `${y0} to ${y1}`}, long before the rest, not shown
                  </span>
                {/if}
                <a href="/?source={encodeURIComponent(lane.source)}">Browse in search ❯</a>
                {#if archived}
                  <span class="muted">Archived: kept and searchable, not synced.</span>
                  <button class="link archive-toggle" onclick={() => setArchived(lane.source, false)}>Unarchive</button>
                {:else}
                  <button class="link archive-toggle" onclick={() => setArchived(lane.source, true)}>
                    Archive (no longer in use, stop syncing)
                  </button>
                {/if}
                {#if archiveError}<span class="gap-text">Couldn't save: {archiveError}</span>{/if}
              </div>
              {#if gaps.length}
                <ul class="gap-list">
                  {#each gaps.slice(0, 8) as g (g.start)}
                    <li>
                      <button onclick={() => zoomTo(g.start, g.end)}>
                        <span class="gap-range">{formatRange(g.start, g.end)}</span>
                        <span class="gap-len">{formatSpan(g.length)}</span>
                      </button>
                    </li>
                  {/each}
                  {#if gaps.length > 8}
                    <li class="more">and {gaps.length - 8} shorter</li>
                  {/if}
                </ul>
              {:else if lane.total}
                <p class="no-gaps">No gaps of {GAP_OPTIONS.find((o) => o.days === gapThreshold)?.label} or more.</p>
              {/if}
            </div>
          {/if}
        </div>
      {/each}

      {#if dragBox}
        <div class="drag-box" style:left="{dragBox.left}px" style:width="{dragBox.width}px">
          <span>{dragBox.label}</span>
        </div>
      {/if}
    </div>

    <footer class="legend">
      <span><i class="swatch fill"></i>records, brighter is busier</span>
      <span><i class="swatch gap"></i>gap of {GAP_OPTIONS.find((o) => o.days === gapThreshold)?.label} or more</span>
      <span><i class="swatch stale"></i>nothing since</span>
      {#if hiddenEarly > 0 && !isZoomed && preset === 'all'}
        <button class="link" onclick={() => { showAll = true; setPreset('all'); }}>
          Show {hiddenEarly.toLocaleString()} records before {dayToDate(defaultStart).getUTCFullYear()}
        </button>
      {/if}
      {#if totals.undated}
        <span>{totals.undated.toLocaleString()} undated records aren't shown</span>
      {/if}
      {#if totals.strays}
        <span>
          {totals.strays.toLocaleString()} {totals.strays === 1 ? 'record' : 'records'} dated long before the rest
          {totals.strays === 1 ? "isn't" : "aren't"} shown
        </span>
      {/if}
      <span class="hint">Drag the {isPhone ? 'date axis' : 'lanes or the axis'} to zoom</span>
    </footer>
  {/if}
</div>

{#if hover}
  {@const hoverLane =
    groups.find((g) => g.source === hover?.source) ??
    (archivedGroup?.source === hover?.source ? archivedGroup : undefined) ??
    lanes.find((l) => l.source === hover?.source)}
  <div
    class="tooltip"
    role="tooltip"
    style:left="{Math.min(hover.x + 12, (typeof window !== 'undefined' ? window.innerWidth : 9999) - 230)}px"
    style:top="{hover.y + 16}px"
  >
    <strong>{hoverLane ? laneLabel(hoverLane) : hover.source}</strong>
    {#if hoverLane?.members}<span class="muted">any of {hoverLane.members.length} sources</span>{/if}
    <span>{formatRange(hover.start, hover.end)}</span>
    {#if hover.count}
      <span>{hover.count.toLocaleString()} record{hover.count === 1 ? '' : 's'}</span>
    {:else if hover.gap}
      <span class="gap-text">Gap of {formatSpan(hover.gap.length)}: {formatRange(hover.gap.start, hover.gap.end)}</span>
    {:else if hover.stale}
      <span class="stale-text">Nothing since {formatDay(hover.lastDay)}</span>
    {:else}
      <span class="muted">No records</span>
    {/if}
  </div>
{/if}


<style>
  /* On the page itself, not body: these styles stay loaded after going back to search */
  .page {
    min-height: 100vh;
    min-height: 100dvh;
    font-family: var(--sans);
    font-size: 13px;
    color: var(--text);
    padding-bottom: env(safe-area-inset-bottom);
  }

  /* Same bar as the day view */
  .top {
    display: flex;
    align-items: center;
    gap: 18px;
    height: 56px;
    padding: 0 20px;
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

  .back,
  .here {
    font-size: 13px;
    color: var(--text-2);
    text-decoration: none;
  }

  .back:hover,
  .here {
    color: var(--text);
  }

  .grow {
    flex: 1;
  }

  /* Title, controls and the date axis stay in view while the lanes scroll */
  .head {
    position: sticky;
    top: 0;
    z-index: 10;
    background: var(--bg);
    border-bottom: 1px solid var(--line);
    padding: 20px 20px 0;
  }

  .title-row {
    display: flex;
    align-items: baseline;
    gap: 14px;
    flex-wrap: wrap;
  }

  h1 {
    margin: 0;
    font-size: 24px;
    font-weight: 600;
  }

  .summary {
    font-size: 13px;
    color: var(--text-2);
  }

  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 20px;
    margin: 16px 0 10px;
  }

  .segmented {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .segmented button {
    height: 30px;
    padding: 0 12px;
    border-radius: 15px;
    border: 1px solid var(--line-2);
    background: transparent;
    color: var(--text);
    font-family: inherit;
    font-size: 13px;
    white-space: nowrap;
    cursor: pointer;
  }

  .segmented button:hover {
    background: var(--field);
  }

  .segmented button.active {
    border-color: #5a5a5a;
    background: #333;
  }

  .segmented button.zoom-label {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 18%, transparent);
  }

  .select {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--text-2);
  }

  .select select {
    height: 30px;
    padding: 0 8px;
    border-radius: 8px;
    border: 1px solid var(--line-2);
    background: var(--field);
    color: var(--text);
    font-family: inherit;
    font-size: 13px;
    cursor: pointer;
  }

  /* Lane grid: label | track | stats, shared by the axis and every lane */
  .lane {
    display: grid;
    grid-template-columns: 220px minmax(0, 1fr) 200px;
    grid-template-areas: 'label track stats' 'details details details';
    align-items: center;
    column-gap: 14px;
  }

  .lane-label {
    grid-area: label;
  }

  .lane-track,
  .axis-track {
    grid-area: track;
  }

  .lane-stats {
    grid-area: stats;
  }

  /* Undo the head's side padding so the axis lines up with the lanes */
  .axis-row {
    height: 24px;
    margin: 0 -20px;
    padding: 0 20px 0 0;
  }

  .axis-track {
    position: relative;
    height: 100%;
    cursor: col-resize;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
  }

  .tick {
    position: absolute;
    bottom: 4px;
    font-family: var(--mono);
    font-size: 11px;
    color: #737373;
    padding-left: 4px;
    border-left: 1px solid var(--line-2);
    line-height: 13px;
    white-space: nowrap;
    pointer-events: none;
  }

  .tick.major {
    color: var(--text-2);
    border-left-color: #525252;
  }

  .lanes {
    position: relative;
    padding: 4px 20px 12px 0;
  }

  .lanes > .lane {
    padding: 3px 0;
  }

  .lanes > .lane:hover {
    background: var(--hover);
  }

  /* A category starts a new block */
  .lanes > .lane.group {
    margin-top: 10px;
  }

  .lanes > .lane.group:first-child {
    margin-top: 0;
  }

  .lane-label {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    height: 26px;
    padding: 0 0 0 20px;
    border: none;
    background: none;
    color: var(--text-1);
    font-family: inherit;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }

  .lane-label:hover,
  .lane.open .lane-label {
    color: var(--text);
  }

  .lane-label .icon {
    width: 16px;
    flex-shrink: 0;
    text-align: center;
    font-size: 12px;
  }

  .lane-label .chevron {
    width: 10px;
    color: var(--text-2);
  }

  .lane-label .dot {
    flex-shrink: 0;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }

  .lane-label .members {
    font-size: 12px;
    color: var(--text-2);
  }

  .lanes > .lane.group .lane-label {
    font-size: 14px;
    font-weight: 600;
    color: var(--text);
  }

  .lanes > .lane.group .members {
    font-weight: 400;
  }

  .lanes > .lane.archived canvas {
    opacity: 0.45;
  }

  .lanes > .lane.archived .lane-label {
    color: var(--text-2);
  }

  .archive-toggle {
    align-self: flex-start;
    margin-top: 4px;
  }

  .lanes > .lane.member .lane-label {
    padding-left: 38px;
  }

  .lane-label .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .lane-track {
    height: 18px;
    cursor: crosshair;
    touch-action: pan-y;
    user-select: none;
    -webkit-user-select: none;
  }

  canvas {
    display: block;
    border-radius: 3px;
  }

  .lane-stats {
    display: flex;
    gap: 12px;
    font-family: var(--mono);
    font-size: 12px;
    color: var(--text-2);
    white-space: nowrap;
  }

  .lane-stats .count {
    min-width: 38px;
    text-align: right;
    color: var(--text-1);
  }

  .gap-text {
    color: #f87171;
  }

  .stale-text {
    color: #fbbf24;
  }

  .muted {
    color: var(--text-2);
  }

  .details {
    grid-area: details;
    display: flex;
    flex-wrap: wrap;
    gap: 10px 40px;
    padding: 8px 20px 14px 62px;
    font-size: 13px;
    line-height: 1.45;
    color: var(--text-1);
  }

  .facts {
    display: flex;
    flex-direction: column;
    gap: 3px;
    max-width: 420px;
  }

  .facts a {
    color: var(--accent);
    text-decoration: none;
    margin-top: 4px;
  }

  .facts a:hover {
    text-decoration: underline;
  }

  .gap-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 300px;
  }

  .gap-list button {
    display: flex;
    justify-content: space-between;
    gap: 20px;
    width: 100%;
    border: none;
    background: none;
    padding: 2px 0;
    font-family: inherit;
    font-size: 13px;
    color: var(--text-1);
    cursor: zoom-in;
    text-align: left;
  }

  .gap-list button:hover .gap-range {
    text-decoration: underline;
  }

  .gap-len {
    color: #f87171;
  }

  .gap-list .more,
  .no-gaps {
    color: var(--text-2);
    margin: 0;
  }

  .drag-box {
    position: absolute;
    top: 0;
    bottom: 0;
    background: color-mix(in srgb, var(--accent) 14%, transparent);
    border-left: 1px solid var(--accent);
    border-right: 1px solid var(--accent);
    pointer-events: none;
  }

  .drag-box span {
    position: sticky;
    top: 4px;
    display: inline-block;
    margin: 4px;
    padding: 2px 7px;
    font-size: 12px;
    background: #17302e;
    color: var(--text);
    border-radius: 4px;
    white-space: nowrap;
  }

  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 22px;
    padding: 14px 20px 22px;
    border-top: 1px solid var(--line);
    font-size: 12px;
    color: var(--text-2);
  }

  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }

  .swatch {
    display: inline-block;
    width: 16px;
    height: 9px;
  }

  .swatch.fill {
    background: linear-gradient(90deg, rgba(16, 185, 129, 0.3), #10b981);
  }

  .swatch.gap {
    background: rgba(248, 113, 113, 0.2);
    border-bottom: 2px solid #f87171;
  }

  .swatch.stale {
    background: rgba(251, 191, 36, 0.15);
    border-bottom: 2px dashed #fbbf24;
  }

  .link {
    border: none;
    background: none;
    padding: 0;
    font-family: inherit;
    font-size: inherit;
    color: var(--accent);
    cursor: pointer;
    text-align: left;
  }

  .link:hover {
    text-decoration: underline;
  }

  .message {
    padding: 28px 20px;
    font-size: 14px;
    color: var(--text-2);
  }

  .loading {
    animation: pulse 0.8s infinite;
  }

  @keyframes pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.3;
    }
  }

  .tooltip {
    position: fixed;
    z-index: 30;
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-width: 220px;
    padding: 8px 10px;
    background: #262626;
    border: 1px solid var(--line-2);
    border-radius: 8px;
    font-size: 12px;
    color: var(--text);
    pointer-events: none;
  }

  /* ---------- Phones ---------- */
  @media (max-width: 720px), (max-width: 950px) and (pointer: coarse) {
    :global(html) {
      -webkit-text-size-adjust: 100%;
      background: var(--bg);
    }

    .top {
      height: auto;
      min-height: 48px;
      gap: 14px;
      padding: env(safe-area-inset-top) max(14px, env(safe-area-inset-right)) 0 max(14px, env(safe-area-inset-left));
    }

    .brand {
      width: auto;
    }

    /* Only the date axis stays pinned; the title and controls scroll away */
    .head {
      position: static;
      border-bottom: none;
      padding: 16px max(14px, env(safe-area-inset-right)) 0 max(14px, env(safe-area-inset-left));
    }

    .axis-row {
      position: sticky;
      top: 0;
      z-index: 10;
      height: 26px;
      margin: 0 calc(-1 * max(14px, env(safe-area-inset-right))) 0 calc(-1 * max(14px, env(safe-area-inset-left)));
      padding: 0 max(14px, env(safe-area-inset-right)) 0 max(14px, env(safe-area-inset-left));
      background: var(--bg);
      border-bottom: 1px solid var(--line);
    }

    h1 {
      font-size: 22px;
    }

    .summary {
      width: 100%;
    }

    .controls {
      margin: 14px 0 10px;
      gap: 10px 14px;
    }

    .segmented button {
      height: 36px;
    }

    /* Under 16px iOS zooms the page when a select gets focus */
    .select select {
      height: 36px;
      font-size: 16px;
    }

    /* Label and stats share a line above a full-width track */
    .lane {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas: 'label stats' 'track track' 'details details';
      column-gap: 8px;
    }

    .axis-spacer {
      display: none;
    }

    .lanes {
      padding: 6px max(14px, env(safe-area-inset-right)) 8px max(14px, env(safe-area-inset-left));
    }

    .lanes > .lane {
      padding: 2px 0 8px;
    }

    .lanes > .lane:hover {
      background: none;
    }

    .lane-label {
      height: 30px;
      padding: 0;
    }

    .lanes > .lane.member .lane-label {
      padding-left: 18px;
    }

    .lane-label .icon {
      font-size: 14px;
    }

    .lane-stats {
      font-size: 11px;
      gap: 8px;
    }

    .lane-stats .count {
      min-width: 0;
    }

    .details {
      padding: 8px 0 6px;
    }

    .gap-list {
      min-width: 0;
      width: 100%;
    }

    .gap-list button {
      min-height: 36px;
      align-items: center;
    }

    .facts a {
      display: inline-block;
      padding: 8px 0;
    }

    .legend {
      padding: 14px max(14px, env(safe-area-inset-left)) 22px;
    }

    .message {
      padding: 24px 16px;
    }
  }
</style>
