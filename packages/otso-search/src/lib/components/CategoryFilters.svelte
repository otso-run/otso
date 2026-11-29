<script lang="ts">
  import { CATEGORIES } from '$lib/data/sources';
  import { compactCount } from '$lib/format';

  interface CategoryCount {
    key: string;
    count: number;
  }

  interface Props {
    categories: CategoryCount[];
    selected: Set<string>;
    onToggle: (key: string) => void;
    onClear: () => void;
  }

  let { categories, selected, onToggle, onClear }: Props = $props();

  let total = $derived(categories.reduce((sum, c) => sum + c.count, 0));
</script>

<div class="filters" role="group" aria-label="Kinds of record">
  <button class="cat all" aria-pressed={selected.size === 0} onclick={onClear}>
    All <span class="n">{compactCount(total)}</span>
  </button>
  {#each categories as { key, count } (key)}
    {@const cat = CATEGORIES[key]}
    <button
      class="cat"
      aria-pressed={selected.has(key)}
      style:--cat-color={cat?.color || '#737373'}
      title={`${count.toLocaleString()} ${count === 1 ? 'record' : 'records'}`}
      onclick={() => onToggle(key)}
    >
      <span class="dot"></span>{cat?.name ?? key} <span class="n">{compactCount(count)}</span>
    </button>
  {/each}
</div>

<style>
  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    flex: 1;
    min-width: 0;
  }

  .cat {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    height: 28px;
    padding: 0 10px;
    border-radius: 14px;
    border: 1px solid var(--line-2);
    background: transparent;
    color: var(--text);
    font-family: inherit;
    font-size: 13px;
    white-space: nowrap;
    cursor: pointer;
  }

  .cat:hover {
    background: var(--field);
  }

  .cat[aria-pressed="true"] {
    border-color: var(--cat-color, #5a5a5a);
    background: color-mix(in srgb, var(--cat-color, #888) 18%, transparent);
  }

  .cat.all[aria-pressed="true"] {
    border-color: #5a5a5a;
    background: #333;
  }

  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--cat-color);
  }

  .n {
    font-size: 12px;
    color: var(--text-2);
  }

  /* Phones: one swipeable row of chips instead of a wrapped block */
  @media (max-width: 720px), (max-width: 950px) and (pointer: coarse) {
    .filters {
      flex-wrap: nowrap;
      overflow-x: auto;
      overscroll-behavior-x: contain;
      -webkit-overflow-scrolling: touch;
      scrollbar-width: none;
      padding-right: 12px;
    }

    .filters::-webkit-scrollbar {
      display: none;
    }

    .cat {
      height: 36px;
      padding: 0 12px;
      border-radius: 18px;
    }
  }
</style>
