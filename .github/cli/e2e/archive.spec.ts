import { test, expect } from '@playwright/test';
import { waitForArchive } from './archive';

// Every page of the reviews archive is built as real markup, so browsing,
// refresh and the back button work with script off. These specs cover that
// half, plus the card index the filters fetch on demand.

const REVIEWS_URL = '/reviews/';
const INDEX_URL = 'reviews-cards.json';

test('a plain visit ships one page of cards and never fetches the index', async ({ page }) => {
  const requested: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes(INDEX_URL)) requested.push(request.url());
  });

  await page.goto(REVIEWS_URL);
  const pageSize = Number(await page.locator('.archive-grid').getAttribute('data-page-size')) || 20;
  await expect(page.locator('.archive-grid .game-archive-card')).toHaveCount(pageSize);

  await page.waitForLoadState('networkidle');
  expect(requested, 'reading the archive must not download the card index').toEqual([]);
});

test('the page numbers are real links, and the next page continues the list', async ({ page }) => {
  await page.goto(REVIEWS_URL);

  await expect(page.locator('a.pagination-btn.is-active')).toHaveAttribute('aria-current', 'page');
  const second = page.locator('a.pagination-btn[aria-label="Page 2"]');
  await expect(second).toBeVisible();

  await second.click();
  await expect(page).toHaveURL(/\/reviews\/page\/2\/$/);

  const pageSize = Number(await page.locator('.archive-grid').getAttribute('data-page-size')) || 20;
  await expect(page.locator('.archive-grid .game-archive-card')).toHaveCount(pageSize);
  await expect(page.locator('#reviews-result-count')).toHaveText(/Showing 21 to 40 of \d+ reviews/);
});

test('an old ?page= link lands on the matching archive page', async ({ page }) => {
  await page.goto(`${REVIEWS_URL}?page=3`);
  await expect(page).toHaveURL(/\/reviews\/page\/3\/$/);
  await expect(page.locator('#reviews-result-count')).toHaveText(/Showing 41 to 60 of \d+ reviews/);
});

test('a filtered deep link still fetches the card index', async ({ page }) => {
  await page.goto(`${REVIEWS_URL}?genre=Horror`);
  await waitForArchive(page);
  await expect(page.locator('#filter-genre')).toHaveValue('Horror');
});

test('a card index that never arrives leaves the pages browsable', async ({ page }) => {
  await page.route(`**/${INDEX_URL}`, (route) => route.fulfill({ status: 500, body: 'no index today' }));
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto(`${REVIEWS_URL}?genre=Horror`);
  await page.waitForFunction(() => document.documentElement.dataset.archiveReady === 'true');

  // The page that was built is still there, and so are the links onward.
  const pageSize = Number(await page.locator('.archive-grid').getAttribute('data-page-size')) || 20;
  await expect(page.locator('.archive-grid .game-archive-card')).toHaveCount(pageSize);

  expect(pageErrors).toEqual([]);
});
