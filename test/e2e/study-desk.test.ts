import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type ExampleApp, startExampleApp, stopLeavingNothing } from '../support/example-app.ts';
import { keepPageOnFailure } from '../support/page-on-failure.ts';
import { PATIENCE } from '../support/patience.ts';
import { answerTextTo } from '../support/scripted-study-desk.ts';

/**
 * Assignments end to end: one journey, on the built package, a real
 * Chromium on the "Study desk" example (the pinned agent against the
 * scripted API). What only this level shows: work an app's route handed
 * reaching the browser client's channel socket as records (queued with its
 * place, taken, cancelled, done with its result) and as the agent's
 * presence; the agent's request drawn with the assignment it was made in;
 * the page's cancel reaching the line. What the agent is told at a cancel,
 * the refusals, an interrupt, an end and a restart are the contract
 * suite's (rows 230–235) and the unit tests'; the example's own store,
 * routes and page are not under test.
 *
 * The page's read of the app's store is answered empty: every row then
 * comes from the client's follow alone. With the store answering, a client
 * that never told a settlement would go unseen, the row filled from there.
 */

/** Shorter than the test's timeout, so that a failed wait says what it waited for. */
const WAIT_MS = PATIENCE.exampleApp;

/** A question the scripted agent asks the person about, and so holds until they reply or cancel. */
const HELD_QUESTION = 'Ask me what I mean.';
const PLAIN_QUESTION = 'What is a tide?';

let app: ExampleApp;
let browser: Browser;
let page: Page;

keepPageOnFailure({ page: () => page, app: () => app });

beforeAll(async () => {
  app = await startExampleApp('study-desk', ['--port', '0']);
  browser = await chromium.launch();
  page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(WAIT_MS);
});

afterAll(async () => {
  await browser?.close();
  await stopLeavingNothing(app);
});

/** The one row of a question, whatever its state: two would fail the read. */
const row = (question: string) => page.locator('#line > li').filter({ hasText: question });
const rowIn = (state: string, question: string) =>
  page.locator(`#line > li[data-state="${state}"]`).filter({ hasText: question });
const presence = (state: string) => page.locator(`#presence[data-state="${state}"]`);

async function ask(question: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Question' }).fill(question);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
}

it("shows the assignments an app's route handed: one taken with the agent's question under it, the next queued at place 1; the first cancelled on the page, its question gone, the agent does the next, its result shown, and waits for work again", async () => {
  await page.route('**/api/work', (route) => route.fulfill({ json: [] }));
  await page.goto(app.link);
  await page.getByText('Following.', { exact: true }).waitFor();
  expect(await page.locator('#presence').getAttribute('data-state')).toBe('absent');

  await page.getByRole('button', { name: 'Put the agent to work', exact: true }).click();
  await presence('waiting').waitFor();

  await ask(HELD_QUESTION);
  await rowIn('taken', HELD_QUESTION).waitFor();
  await row(HELD_QUESTION).locator('.agent-question').waitFor();
  await presence('working').waitFor();

  await ask(PLAIN_QUESTION);
  await rowIn('queued', PLAIN_QUESTION).waitFor();
  expect(await row(PLAIN_QUESTION).getAttribute('data-place')).toBe('1');

  await row(HELD_QUESTION).getByRole('button', { name: 'Cancel', exact: true }).click();
  await rowIn('cancelled', HELD_QUESTION).waitFor();
  await page.locator('.agent-question').waitFor({ state: 'detached' });

  await rowIn('done', PLAIN_QUESTION).waitFor();
  expect(await row(PLAIN_QUESTION).locator('.output').textContent()).toBe(
    answerTextTo(PLAIN_QUESTION),
  );
  await presence('waiting').waitFor();
});
