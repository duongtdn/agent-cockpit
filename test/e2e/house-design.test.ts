import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type ExampleApp, startExampleApp, stopLeavingNothing } from '../support/example-app.ts';
import { keepPageOnFailure } from '../support/page-on-failure.ts';
import { PATIENCE } from '../support/patience.ts';

/**
 * The channel end to end: one journey, on the built package, a real
 * Chromium on the "House design" example (the pinned agent against the
 * scripted API). What only this level shows: the agent's notice and
 * request reaching the browser client's channel socket, drawn on the page,
 * and the page's answer reaching the agent, which goes on with it. The
 * channel's delivery, refusals and its requests across interrupts, ends
 * and restarts are the contract suite's (rows 167–179, 214); the
 * example's own store and page are not under test.
 */

/** Shorter than the test's timeout, so that a failed wait says what it waited for. */
const WAIT_MS = PATIENCE.exampleApp;

let app: ExampleApp;
let browser: Browser;
let page: Page;

keepPageOnFailure({ page: () => page, app: () => app });

beforeAll(async () => {
  app = await startExampleApp('house-design', ['--port', '0']);
  browser = await chromium.launch();
  page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(WAIT_MS);
});

afterAll(async () => {
  await browser?.close();
  await stopLeavingNothing(app);
});

const house = (key: string, version: number) =>
  page.locator(`#houses li.house[data-key="${key}"][data-version="${version}"]`);
const reviewPanel = (key: string, version: number) =>
  page.locator(`#reviews li.review[data-kind="now"][data-key="${key}"][data-version="${version}"]`);
const settled = (id: string | null) => page.locator(`#settled li[data-id="${id}"]`);

it('draws the notice of a model; the request for its review, answered on the page, reaches the agent, which publishes the next version', async () => {
  await page.goto(app.link);
  await page.getByText('Following the sessions.').waitFor();

  await page.getByRole('textbox', { name: 'House' }).fill('cottage');
  await page.getByRole('radio', { name: 'now', exact: true }).check();
  await page.getByRole('button', { name: 'Design', exact: true }).click();

  await house('cottage', 1).waitFor();
  const first = reviewPanel('cottage', 1);
  await first.waitFor();
  const firstId = await first.getAttribute('data-id');
  await first.getByLabel('Comment on Kitchen').fill('Wider, please');
  await first.getByRole('button', { name: 'Send comments', exact: true }).click();

  await settled(firstId).waitFor();
  expect(await settled(firstId).locator('.by').textContent()).toBe('app');
  await house('cottage', 2).waitFor();
  expect(await house('cottage', 2).locator('.room[data-room="kitchen"] .area').textContent()).toBe(
    '20 m²',
  );
  const second = reviewPanel('cottage', 2);
  const secondId = await second.getAttribute('data-id');
  await second.getByRole('button', { name: 'Approve', exact: true }).click();

  await settled(secondId).waitFor();
  await page.locator('#sessions tr[data-key="cottage"][data-state="idle"]').waitFor();
});
