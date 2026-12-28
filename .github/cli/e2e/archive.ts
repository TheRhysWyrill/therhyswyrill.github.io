import { expect, Page } from '@playwright/test';

/**
 * The reviews archive renders one page of cards as real markup, and only
 * downloads its card index when someone uses a control: the filters, sort and
 * search look at the whole archive, so they need every card. Anything that
 * reads the grid after filtering therefore has to wait for that fetch rather
 * than for the page's `load` event.
 *
 * This nudges the archive the way a visitor would (a change on the sort
 * dropdown, which keeps its current value) and then waits for it to settle.
 */
export async function waitForArchive(page: Page): Promise<void> {
  const sort = page.locator('#sort-order');
  if (await sort.count()) {
    await sort.dispatchEvent('change');
  }

  await page.waitForFunction(() => document.documentElement.dataset.archiveReady === 'true', undefined, {
    timeout: 20_000,
  });

  // "Ready" also covers a card index that never arrived — the archive then
  // falls back to the page that is already built — so check it actually did:
  // the grid has to hold more cards than one page renders on its own.
  const grid = page.locator('.archive-grid');
  const pageSize = Number(await grid.getAttribute('data-page-size')) || 20;
  const cards = await grid.locator('.game-archive-card').count();
  expect(cards, 'the card index should extend the page that was built').toBeGreaterThan(pageSize);
}
