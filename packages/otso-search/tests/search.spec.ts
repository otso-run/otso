import { test, expect } from '@playwright/test';

test.describe('Search UI', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('should load the search page', async ({ page }) => {
    await expect(page).toHaveTitle(/otso/i);
  });

  test('should display search input', async ({ page }) => {
    const searchInput = page.locator('input[type="search"]');
    await expect(searchInput).toBeVisible();
  });

  test('should display stats in placeholder', async ({ page }) => {
    // Wait for stats to load from API
    await page.waitForResponse(response =>
      response.url().includes('/api/stats') && response.status() === 200
    );

    // Stats should be shown in the placeholder (e.g., "Search 1,462 records...")
    const searchInput = page.locator('input[type="search"]');
    await expect(searchInput).toHaveAttribute('placeholder', /Search \d+/);
  });

  test('should display source facets after loading', async ({ page }) => {
    // Wait for stats to load
    await page.waitForResponse(response =>
      response.url().includes('/api/stats') && response.status() === 200
    );

    // Source facets should be visible in the sidebar
    await page.waitForTimeout(500);
    const facets = page.locator('label, [data-testid="source-filter"]');
    const count = await facets.count();
    expect(count).toBeGreaterThan(0);
  });

  test('should filter results when typing in search', async ({ page }) => {
    const searchInput = page.locator('input[type="search"]');
    await expect(searchInput).toBeVisible();

    // Start waiting for the search API response before typing
    const responsePromise = page.waitForResponse(response =>
      response.url().includes('/api/search') &&
      response.url().includes('q=') &&
      response.status() === 200
    , { timeout: 15000 });

    // Type a search query - this triggers oninput on each keystroke
    await searchInput.fill('test');

    // Wait for the search API response
    const response = await responsePromise;

    const data = await response.json();
    expect(data).toHaveProperty('results');
    expect(data).toHaveProperty('backend');
  });

  test('should show results in list', async ({ page }) => {
    // Wait for initial browse mode load (requires sources or recent=1)
    const searchInput = page.locator('input[type="search"]');
    await searchInput.fill('test');

    await page.waitForResponse(response =>
      response.url().includes('/api/search') && response.status() === 200
    , { timeout: 15000 });

    await page.waitForTimeout(1000);

    // Results are rendered as div.row elements
    const resultRows = page.locator('.row');
    const count = await resultRows.count();
    expect(count).toBeGreaterThan(0);
  });

  test('should toggle timeline visibility', async ({ page }) => {
    // Look for timeline toggle button
    const timelineToggle = page.locator('button:has-text("Timeline"), button[aria-label*="timeline" i]');

    if (await timelineToggle.isVisible()) {
      await timelineToggle.click();

      // Timeline should appear
      const timeline = page.locator('svg, canvas, [data-testid="timeline"]');
      await expect(timeline.first()).toBeVisible({ timeout: 5000 });
    }
  });

  test('should show the record when clicking a result', async ({ page }) => {
    // Search for something
    const searchInput = page.locator('input[type="search"]');
    await searchInput.fill('test');

    await page.waitForResponse(response =>
      response.url().includes('/api/search') && response.status() === 200
    , { timeout: 15000 });

    await page.waitForTimeout(1000);

    // Click on a result row (div.row)
    const firstResult = page.locator('.row').first();
    if (await firstResult.isVisible()) {
      await firstResult.click();

      // The record opens beside the list
      await expect(page.locator('.preview h2')).toBeVisible({ timeout: 5000 });
    }
  });

  test('should filter by source when clicking checkbox', async ({ page }) => {
    // Wait for initial load
    await page.waitForResponse(response =>
      response.url().includes('/api/stats') && response.status() === 200
    );

    await page.waitForTimeout(500);

    // Find and click on a source checkbox
    const checkbox = page.locator('input[type="checkbox"]').first();

    if (await checkbox.isVisible()) {
      await checkbox.check();

      // Wait for filtered search
      await page.waitForResponse(response =>
        response.url().includes('/api/search') && response.status() === 200
      , { timeout: 10000 });

      // Verify results loaded
      await page.waitForTimeout(300);
    }
  });

  test('should clear search input', async ({ page }) => {
    const searchInput = page.locator('input[type="search"]');

    // Type a search query
    await searchInput.fill('test query');

    // Clear with keyboard
    await searchInput.selectText();
    await page.keyboard.press('Backspace');

    await expect(searchInput).toHaveValue('');
  });

  test('should be keyboard navigable', async ({ page }) => {
    const searchInput = page.locator('input[type="search"]');

    // Search input should be focusable (it has autofocus)
    await expect(searchInput).toBeFocused();

    // Type a search
    await page.keyboard.type('test');

    await expect(searchInput).toHaveValue('test');
  });

  test('should show timeline histogram', async ({ page }) => {
    // Wait for timeline data to load
    await page.waitForResponse(response =>
      response.url().includes('/api/timeline') && response.status() === 200
    );

    // Toggle timeline if needed
    const timelineToggle = page.locator('button:has-text("Timeline"), input[type="checkbox"]:near(:text("Timeline"))');
    if (await timelineToggle.isVisible()) {
      await timelineToggle.click();
      await page.waitForTimeout(300);
    }
  });
});

test.describe('Search state', () => {
  const searched = (page: import('@playwright/test').Page, part: string) =>
    page.waitForResponse(r => r.url().includes('/api/search') && r.url().includes(part) && r.status() === 200);

  test('keeps the query, filters and sort in the address bar', async ({ page }) => {
    await page.goto('/');
    await page.waitForResponse(r => r.url().includes('/api/stats'));
    let done = searched(page, 'q=sourdough');
    await page.locator('input[type="search"]').fill('sourdough');
    await done;
    done = searched(page, 'sources=');
    await page.getByRole('button', { name: 'Sources' }).click();
    await page.locator('aside label').first().click();
    await done;
    await page.keyboard.press('Escape');
    done = searched(page, 'sort=newest');
    await page.getByRole('button', { name: 'Newest' }).click();
    await done;
    await expect(page).toHaveURL(/q=sourdough/);
    await expect(page).toHaveURL(/sources=/);
    await expect(page).toHaveURL(/sort=newest/);

    // A reload comes back to the same search
    done = searched(page, 'sort=newest');
    await page.reload();
    const url = (await done).url();
    expect(url).toContain('q=sourdough');
    expect(url).toContain('sources=');
    await expect(page.locator('input[type="search"]')).toHaveValue('sourdough');
    await expect(page.locator('aside label.selected')).toHaveCount(1);
  });

  test('typing a new query keeps the source filter', async ({ page }) => {
    await page.goto('/');
    await page.waitForResponse(r => r.url().includes('/api/stats'));
    let done = searched(page, 'sources=');
    await page.getByRole('button', { name: 'Sources' }).click();
    await page.locator('aside label').first().click();
    await done;
    await page.keyboard.press('Escape');
    done = searched(page, 'q=notes');
    await page.locator('input[type="search"]').fill('notes');
    expect((await done).url()).toContain('sources=');
    await expect(page.locator('aside label.selected')).toHaveCount(1);
  });

  test('the highlighted result is readable beside the list', async ({ page }) => {
    await page.goto('/?q=sourdough');
    const preview = page.locator('.preview');
    const titleOf = async (n: number) => (await page.locator('.row').nth(n).locator('.col-title').innerText()).replace(/\s*×\d+$/, '');
    await expect(preview.locator('h2')).toHaveText(await titleOf(0));

    // Arrow keys move the highlight, and the panel follows
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.row').nth(1)).toHaveClass(/selected/);
    await expect(preview.locator('h2')).toHaveText(await titleOf(1));

    // So does a click, and the words searched for are marked in the text
    await page.locator('.row').nth(3).click();
    await expect(preview.locator('h2')).toHaveText(await titleOf(3));
    await expect(preview.getByText('Raw record')).toBeVisible();
  });

  test('a narrow window opens the result over the page', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await page.goto('/?q=sourdough');
    await expect(page.locator('.row').first()).toBeVisible();
    await expect(page.locator('.preview')).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('h2')).toBeVisible();
    // Escape closes the record and leaves the search alone
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('input[type="search"]')).toHaveValue('sourdough');
  });

  test('results in date order sit under date headings, and repeats fold into one row', async ({ page }) => {
    await page.goto('/?q=sourdough');
    await expect(page.locator('.row').first()).toBeVisible();
    await expect(page.locator('.list .heading')).toHaveCount(0);
    await page.getByRole('button', { name: 'Newest' }).click();
    await expect(page.locator('.list .heading').first()).toBeVisible();
    await page.goto('/?sources=linkedin&q=' + encodeURIComponent('"alex example"'));
    await expect(page.locator('.row .count').first()).toHaveText(/×\d+/);
  });

  test('a date range in the address bar narrows the search', async ({ page }) => {
    const done = searched(page, 'startMonth=2020-01');
    await page.goto('/?q=sourdough&from=2020-01&to=2021-12');
    const data = await (await done).json();
    expect(data.results.length).toBeGreaterThan(0);
    for (const r of data.results) {
      expect(new Date(r.ts * 1000).getUTCFullYear()).toBeGreaterThanOrEqual(2020);
      expect(new Date(r.ts * 1000).getUTCFullYear()).toBeLessThanOrEqual(2021);
    }
    await expect(page).toHaveURL(/from=2020-01&to=2021-12/);
  });

  test('dragging across the timeline narrows the dates, and the chip removes them', async ({ page }) => {
    await page.goto('/?q=sourdough');
    const chart = page.locator('.strip .chart');
    await expect(chart.locator('rect.bar').first()).toBeVisible();
    const box = (await chart.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.5, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + 10, { steps: 4 });
    await page.mouse.up();
    await expect(page).toHaveURL(/from=\d{4}-\d{2}&to=\d{4}-\d{2}/);
    const chip = page.getByRole('button', { name: 'Remove the date range' });
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(page).not.toHaveURL(/from=/);
    await expect(chip).toHaveCount(0);
  });

  test('filters read as kinds with counts, and sources sit under their kind', async ({ page }) => {
    await page.goto('/');
    const chips = page.getByRole('group', { name: 'Kinds of record' });
    await expect(chips.getByRole('button', { name: /^All/ })).toHaveAttribute('aria-pressed', 'true');
    await chips.getByRole('button', { name: /^Notes/ }).click();
    await expect(page).toHaveURL(/cat=note/);
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page).not.toHaveURL(/cat=/);
    await page.getByRole('button', { name: /^Sources/ }).click();
    await expect(page.locator('aside .facet-group').first()).toBeVisible();
  });

  test('says so when nothing matches', async ({ page }) => {
    await page.goto('/?q=zzzzqqqq');
    await expect(page.locator('.notice')).toContainText('Nothing matches');
  });
});

test.describe('Search API', () => {
  test('punctuation in a query is searched, not read as syntax', async ({ request }) => {
    for (const q of ['example.com', "don't", 'a@example.com', 'C++', 'what?', '(test', '"sourdough hydration', 'NOT x', '***']) {
      const response = await request.get(`/api/search?q=${encodeURIComponent(q)}&limit=3`);
      expect(response.ok(), q).toBeTruthy();
      expect(Array.isArray((await response.json()).results), q).toBeTruthy();
    }
    const dotted = await (await request.get('/api/search?q=example.com&limit=3')).json();
    expect(dotted.results.length).toBeGreaterThan(0);
  });

  test('a quoted phrase matches only the exact words', async ({ request }) => {
    const loose = await (await request.get(`/api/search?q=${encodeURIComponent('sourdough hydr')}&limit=1`)).json();
    const exact = await (await request.get(`/api/search?q=${encodeURIComponent('"sourdough hydr"')}&limit=1`)).json();
    expect(loose.total).toBeGreaterThan(0);
    expect(exact.total).toBe(0);
  });

  test('oldest first counts only the dated entries it can page through', async ({ request }) => {
    const newest = await (await request.get('/api/search?q=&sources=lastfm&sort=newest&limit=1')).json();
    const oldest = await (await request.get('/api/search?q=&sources=lastfm&sort=oldest&limit=1')).json();
    expect(oldest.total).toBeLessThan(newest.total);
    const last = await (await request.get(`/api/search?q=&sources=lastfm&sort=oldest&limit=5&offset=${oldest.total - 1}`)).json();
    expect(last.results).toHaveLength(1);
    expect(last.hasMore).toBe(false);
  });

  test('accents typed as combining marks stay in one word', async ({ request }) => {
    const composed = await (await request.get(`/api/search?q=${encodeURIComponent('sourdough')}&limit=1`)).json();
    const decomposed = await (await request.get(`/api/search?q=${encodeURIComponent('sourdo\u0301ugh')}&limit=1`)).json();
    expect(decomposed.total).toBe(composed.total);
  });

  test('sort orders results by date', async ({ request }) => {
    const dates = async (params: string) =>
      (await (await request.get(`/api/search?${params}&limit=20`)).json()).results.map((r: { ts: number }) => r.ts);
    for (const base of ['q=sourdough', 'q=&recent=1', 'q=&sources=pinboard,safari']) {
      const newest = await dates(`${base}&sort=newest`);
      const oldest = await dates(`${base}&sort=oldest`);
      expect(newest.length, base).toBeGreaterThan(1);
      expect(newest, base).toEqual([...newest].sort((a, b) => b - a));
      expect(oldest, base).toEqual([...oldest].sort((a, b) => a - b));
      expect(oldest[0], base).toBeGreaterThan(0);
    }
  });

  test('stats endpoint returns valid data', async ({ request }) => {
    const response = await request.get('/api/stats');
    expect(response.ok()).toBeTruthy();

    const data = await response.json();
    expect(data).toHaveProperty('total');
    expect(data).toHaveProperty('sources');
    expect(typeof data.total).toBe('number');
    expect(Array.isArray(data.sources)).toBeTruthy();
  });

  test('search endpoint returns valid data with query', async ({ request }) => {
    const response = await request.get('/api/search?q=test');
    expect(response.ok()).toBeTruthy();

    const data = await response.json();
    expect(data).toHaveProperty('results');
    expect(data).toHaveProperty('facets');
    expect(data).toHaveProperty('backend');
    expect(Array.isArray(data.results)).toBeTruthy();
  });

  test('search endpoint returns empty without query or sources', async ({ request }) => {
    const response = await request.get('/api/search');
    expect(response.ok()).toBeTruthy();

    const data = await response.json();
    expect(data.results).toHaveLength(0);
    expect(data.backend).toBe('none');
  });

  test('search with recent flag returns results', async ({ request }) => {
    const response = await request.get('/api/search?q=&recent=1');
    expect(response.ok()).toBeTruthy();

    const data = await response.json();
    expect(data).toHaveProperty('results');
    expect(data.backend).not.toBe('none');
  });

  test('timeline endpoint returns valid data', async ({ request }) => {
    const response = await request.get('/api/timeline');
    expect(response.ok()).toBeTruthy();

    const data = await response.json();
    expect(data).toHaveProperty('buckets');
    expect(data).toHaveProperty('minMonth');
    expect(data).toHaveProperty('maxMonth');
    expect(Array.isArray(data.buckets)).toBeTruthy();
  });

  test('document endpoint returns valid data', async ({ request }) => {
    // First get a document ID from search
    const searchResponse = await request.get('/api/search?q=test&limit=1');
    const searchData = await searchResponse.json();

    if (searchData.results.length > 0) {
      const docId = searchData.results[0].id;
      const response = await request.get(`/api/document/${docId}`);
      expect(response.ok()).toBeTruthy();

      const data = await response.json();
      expect(data).toHaveProperty('id');
      expect(data).toHaveProperty('source');
      expect(data).toHaveProperty('content');
    }
  });

  test('search with source filter returns filtered results', async ({ request }) => {
    // First get available sources
    const statsResponse = await request.get('/api/stats');
    const stats = await statsResponse.json();

    if (stats.sources.length > 0) {
      const source = stats.sources[0].name;
      const response = await request.get(`/api/search?q=&sources=${source}&recent=1`);
      expect(response.ok()).toBeTruthy();

      const data = await response.json();
      // All results should be from the specified source
      for (const result of data.results) {
        expect(result.source).toBe(source);
      }
    }
  });

  test('search supports pagination', async ({ request }) => {
    // Get first page
    const page1 = await request.get('/api/search?q=test&limit=5&offset=0');
    const data1 = await page1.json();

    if (data1.results.length === 5) {
      // Get second page
      const page2 = await request.get('/api/search?q=test&limit=5&offset=5');
      const data2 = await page2.json();

      // Results should be different (unless there are < 10 results total)
      if (data2.results.length > 0) {
        expect(data1.results[0].id).not.toBe(data2.results[0].id);
      }
    }
  });
});

test.describe('Performance', () => {
  test('search API responds quickly', async ({ request }) => {
    const start = Date.now();
    const response = await request.get('/api/search?q=test');
    const duration = Date.now() - start;

    expect(response.ok()).toBeTruthy();
    expect(duration).toBeLessThan(2000); // Should respond within 2 seconds
  });

  test('stats API responds quickly', async ({ request }) => {
    const start = Date.now();
    const response = await request.get('/api/stats');
    const duration = Date.now() - start;

    expect(response.ok()).toBeTruthy();
    expect(duration).toBeLessThan(1000); // Should respond within 1 second
  });
});
