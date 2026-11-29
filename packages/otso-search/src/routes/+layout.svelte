<script lang="ts">
	import favicon from '$lib/assets/favicon.svg';

	let { children } = $props();
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
</svelte:head>

{@render children()}

<style>
	:global(:root) {
		--bg: #151515;
		--panel: #1a1a1a;
		--field: #1f1f1f;
		--hover: #1c1c1c;
		--selected: #1e2f3f;
		--line: #262626;
		--line-2: #3a3a3a;
		--text: #f2f2f2;
		--text-1: #d4d4d4;
		--text-2: #a3a3a3;
		--accent: #4ecdc4;
		--mark: #fbbf24;
		--sans: -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', system-ui, sans-serif;
		--mono: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, monospace;
	}

	:global(body) {
		margin: 0;
		font-family: var(--sans);
		font-size: 14px;
		background: var(--bg);
		color: var(--text);
	}
</style>
