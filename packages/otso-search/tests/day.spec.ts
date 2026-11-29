import { test, expect } from '@playwright/test';

test.describe('Home and day view', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'desktop layout');
  });

  test('the search page opens on today, and steps aside for a search', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
    await expect(page.locator('.row').first()).toBeVisible();
    await page.getByLabel('Search your archive').fill('sourdough');
    await expect(page.getByRole('heading', { name: 'Today' })).toHaveCount(0);
  });

  test('a search made a moment ago is offered again', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('otso.recentSearches', JSON.stringify(['sourdough'])));
    await page.goto('/');
    await page.getByRole('button', { name: 'sourdough', exact: true }).click();
    await expect(page).toHaveURL(/q=sourdough/);
    await expect(page.locator('.row').first()).toBeVisible();
  });

  test('a day lists what happened, in order, and steps to the next day', async ({ page }) => {
    await page.goto('/day/2024-03-16');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Saturday, March 16, 2024');
    await expect(page.locator('.moments li').first()).toBeVisible();
    await expect(page.locator('.cal a[aria-current="date"]')).toHaveText(/16/);

    await page.locator('.moments .moment').first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.getByRole('link', { name: 'Next day' }).click();
    await expect(page).toHaveURL(/\/day\/2024-03-17$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sunday, March 17, 2024');
  });

  test('a record links to its day', async ({ page }) => {
    await page.goto('/?q=sourdough');
    await page.locator('.preview').getByRole('link', { name: 'See that day' }).click();
    await expect(page).toHaveURL(/\/day\/\d{4}-\d{2}-\d{2}$/);
  });

  test('a date that is not one is not found', async ({ page }) => {
    await page.goto('/day/2024-13-40');
    await expect(page.getByText('Not found')).toBeVisible();
  });
});

test.describe('Day API', () => {
  test('returns one day in order, with its sources', async ({ request }) => {
    const response = await request.get('/api/day?date=2024-03-16&years=2');
    expect(response.ok()).toBeTruthy();
    const day = await response.json();
    expect(day.total).toBeGreaterThan(0);
    expect(day.sources.reduce((sum: number, s: { count: number }) => sum + s.count, 0)).toBe(day.total);
    const times = day.entries.map((e: { date: string }) => e.date);
    expect(times).toEqual([...times].sort());
    for (const time of times) expect(time.startsWith('2024-03-16')).toBeTruthy();
    expect(Array.isArray(day.years)).toBeTruthy();
  });

  test('the time zone offset moves the edges of the day', async ({ request }) => {
    const day = await (await request.get('/api/day?date=2024-03-16&tzOffset=-300')).json();
    for (const entry of day.entries) {
      expect(entry.date >= '2024-03-16T05:00:00' && entry.date < '2024-03-17T05:00:00').toBeTruthy();
    }
  });

  test('counts each day of a month', async ({ request }) => {
    const month = await (await request.get('/api/day/month?month=2024-02')).json();
    expect(month.days).toHaveLength(29);
    const day = await (await request.get('/api/day?date=2024-02-10')).json();
    expect(month.days[9]).toBe(day.total);
  });

  test('refuses a date that is not one', async ({ request }) => {
    expect((await request.get('/api/day?date=tomorrow')).status()).toBe(400);
    expect((await request.get('/api/day?date=2023-02-30')).status()).toBe(400);
    expect((await request.get('/api/day/month?month=2024')).status()).toBe(400);
  });
});
