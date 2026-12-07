import { test, expect, type Page } from '@playwright/test';
import { decodeLane, trimStrays } from '../src/lib/data/coverage';

// Coverage view. Needs an index; the synthetic one has gaps built in:
//   node scripts/seed-synthetic.cjs /tmp/otso-demo
//   OTSO_DATA_DIR=/tmp/otso-demo npx playwright test coverage
/** How many lanes with records have nothing drawn on them */
const blankCanvases = (page: Page) => () =>
  page.locator('.lanes canvas').evaluateAll(
    (canvases) =>
      (canvases as HTMLCanvasElement[]).filter(
        (c) => !c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.some((v) => v)
      ).length
  );

test.describe('Coverage view', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/coverage');
    await expect(page.locator('.lanes canvas').first()).toBeVisible();
  });

  test('draws one lane per source on a shared axis', async ({ page }) => {
    const stats = await (await page.request.get('/api/coverage')).json();
    await page.getByRole('button', { name: 'by category' }).click();
    await expect(page.locator('.lanes > .lane')).toHaveCount(stats.sources.length);
    await expect(page.locator('.axis-track .tick').first()).toBeVisible();

    // Every lane's track starts and ends where the axis does
    const axis = await page.locator('.axis-track').boundingBox();
    for (const box of await page.locator('.lane-track').evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().toJSON())
    )) {
      expect(Math.round(box.x)).toBe(Math.round(axis!.x));
      expect(Math.round(box.width)).toBe(Math.round(axis!.width));
    }
  });

  test('lists a source’s gaps and zooms to one', async ({ page }) => {
    await page.getByRole('button', { name: 'Expand all' }).click();
    const lane = page
      .locator('.lanes > .lane:not(.group)')
      .filter({ has: page.locator('.lane-stats .gap-text') })
      .first();
    await lane.locator('.lane-label').click();
    const gap = lane.locator('.gap-list button').first();
    await expect(gap).toBeVisible();
    await gap.click();
    await expect(page.getByRole('button', { name: 'Reset zoom' })).toBeVisible();
    await page.getByRole('button', { name: 'Reset zoom' }).click();
    await expect(page.getByRole('button', { name: 'All', exact: true })).toHaveClass(/active/);
  });

  test('drags across the lanes to zoom', async ({ page }) => {
    const track = (await page.locator('.lane-track').first().boundingBox())!;
    await page.mouse.move(track.x + track.width * 0.3, track.y + 8);
    await page.mouse.down();
    await page.mouse.move(track.x + track.width * 0.6, track.y + 8, { steps: 4 });
    await expect(page.locator('.drag-box')).toBeVisible();
    await page.mouse.up();
    await expect(page.getByRole('button', { name: 'Reset zoom' })).toBeVisible();
  });

  test('shows the count under the pointer', async ({ page }) => {
    const track = (await page.locator('.lane-track').first().boundingBox())!;
    await page.mouse.move(track.x + track.width - 4, track.y + 8);
    await expect(page.getByRole('tooltip')).toBeVisible();
  });

  test('links a source to search', async ({ page }) => {
    await page.getByRole('button', { name: 'Expand all' }).click();
    const lane = page.locator('.lanes > .lane:not(.group)').first();
    await lane.locator('.lane-label').click();
    await lane.getByRole('link', { name: /Browse in search/ }).click();
    await expect(page).toHaveURL(/\/\?sources?=/);
    await expect(page.locator('.facets label.selected')).toHaveCount(1);
  });

  test('groups sources by category and opens a group', async ({ page }) => {
    const group = page.locator('.lanes > .lane.group').first();
    await expect(group).toBeVisible();
    const members = Number(await group.locator('.members').textContent());
    expect(members).toBeGreaterThan(1);
    await expect(page.locator('.lanes > .lane.member')).toHaveCount(0);

    await group.locator('.lane-label').click();
    await expect(page.locator('.lanes > .lane.member')).toHaveCount(members);

    await page.getByRole('button', { name: 'expand all' }).click();
    await expect(page.getByRole('button', { name: 'collapse all' })).toBeVisible();
    await page.getByRole('button', { name: 'collapse all' }).click();
    await expect(page.locator('.lanes > .lane.member')).toHaveCount(0);
  });

  test('puts every source under a category heading', async ({ page }) => {
    await expect(page.locator('.lanes > .lane.group').first()).toBeVisible();
    await expect(page.locator('.lanes > .lane:not(.group)')).toHaveCount(0);
    await page.getByRole('button', { name: 'Expand all' }).click();
    const members = await page.locator('.lanes > .lane.group .members').allTextContents();
    const total = members.reduce((n, m) => n + Number(m), 0);
    await expect(page.locator('.lanes > .lane.member')).toHaveCount(total);
    await expect.poll(blankCanvases(page)).toBe(0);

    // Lanes that only just appeared are drawn too, grouped or not
    await page.getByRole('button', { name: 'By category' }).click();
    await expect(page.locator('.lanes > .lane.group')).toHaveCount(0);
    await expect.poll(blankCanvases(page)).toBe(0);
  });

  test('archives a source into its own group and back', async ({ page }) => {
    // Keep the archived list in the page so parallel tests don't see it
    let archived: string[] = [];
    await page.route('**/api/archived', async (route) => {
      if (route.request().method() === 'POST') {
        const { source, archived: on } = route.request().postDataJSON();
        archived = on ? [...archived, source] : archived.filter((a) => a !== source);
      }
      await route.fulfill({ json: { archived } });
    });
    await page.goto('/coverage');
    await expect(page.locator('.lanes canvas').first()).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.lanes > .lane.group', { hasText: 'Archived' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Expand all' }).click();

    const lane = page.locator('.lanes > .lane:not(.group)').first();
    const name = (await lane.locator('.lane-label .name').textContent())!;
    await lane.locator('.lane-label').click();
    await lane.getByRole('button', { name: /^Archive/ }).click();

    const group = page.locator('.lanes > .lane.group', { hasText: 'Archived' });
    await expect(group).toBeVisible();
    await expect(page.locator('.summary')).toContainText('1 archived');
    await group.locator('.lane-label').click();
    const member = page.locator('.lanes > .lane.member.archived', { hasText: name });
    await expect(member).toBeVisible();

    // Its details stay open after the move
    await member.getByRole('button', { name: 'Unarchive' }).click();
    await expect(group).toHaveCount(0);
    expect(archived).toEqual([]);
  });
});

test('the archived list API saves to the settings file', async ({ request }) => {
  const name = `test-${Date.now()}`;
  let res = await request.post('/api/archived', { data: { source: name, archived: true } });
  expect(res.ok()).toBe(true);
  expect((await res.json()).archived).toContain(name);
  res = await request.post('/api/archived', { data: { source: name, archived: false } });
  expect((await res.json()).archived).not.toContain(name);
  expect((await request.post('/api/archived', { data: { source: name } })).status()).toBe(400);
});

test.describe('stray early dates', () => {
  const lane = (days: number[], counts: number[]) =>
    decodeLane({
      source: 'x',
      total: counts.reduce((a, b) => a + b, 0),
      undated: 0,
      firstDay: days[0],
      lastDay: days[days.length - 1],
      // The API sends each day as the distance from the one before
      days: days.map((d, i) => (i === 0 ? d : d - days[i - 1])),
      counts
    });

  test('leaves off a record dated decades before the rest', () => {
    const out = trimStrays(lane([283, 12500, 12501, 12600], [1, 40, 40, 40]));
    expect(out.firstDay).toBe(12500);
    expect(Array.from(out.days)).toEqual([12500, 12501, 12600]);
    expect(out.strays).toEqual({ count: 1, firstDay: 283, lastDay: 283 });
    expect(out.gaps.every((g) => g.start >= 12500)).toBe(true);
  });

  test('leaves off a few scattered early records together', () => {
    const out = trimStrays(lane([7800, 8000, 9300, 14000, 14001], [3, 2, 2, 500, 500]));
    expect(out.firstDay).toBe(14000);
    expect(out.strays).toEqual({ count: 7, firstDay: 7800, lastDay: 9300 });
  });

  test('keeps an early stretch that is a real share of the source', () => {
    const early = lane([10000, 10001, 14000], [5, 5, 10]);
    expect(trimStrays(early)).toBe(early);
    const steady = lane([10000, 10400, 10800, 11200], [1, 1, 1, 100]);
    expect(trimStrays(steady)).toBe(steady);
  });
});
