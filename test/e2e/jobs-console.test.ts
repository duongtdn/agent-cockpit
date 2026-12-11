import { type Browser, chromium, type Locator, type Page } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type ExampleApp, startExampleApp, stopLeavingNothing } from '../support/example-app.ts';
import { keepPageOnFailure } from '../support/page-on-failure.ts';
import { PATIENCE } from '../support/patience.ts';

/**
 * Jobs and units of work end to end: one journey, on the built package, a
 * real Chromium on the "Jobs console" example (the pinned agent against
 * the scripted API). What only this level shows: the browser client's run,
 * send, end and open reaching a real cockpit through the Fastify adapter,
 * and the terminal mounted in the page attached to the session. How the
 * core decides each of them is the unit and contract suites'; the
 * example's own page is not under test.
 */

/** The answer the example's fake API gives to every question. */
const SCRIPTED_ANSWER = 'scripted answer of the fake API';
/** The unit of work of the sample project's `src/greet.js`. */
const GREET = 'file-src-2f-greet-2e-js';
/** Shorter than the test's timeout, so that a failed wait says what it waited for. */
const WAIT_MS = PATIENCE.exampleApp;

let app: ExampleApp;
let browser: Browser;
let page: Page;

keepPageOnFailure({ page: () => page, app: () => app });

beforeAll(async () => {
  app = await startExampleApp('jobs-console', ['--port', '0']);
  browser = await chromium.launch();
  page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(WAIT_MS);
});

afterAll(async () => {
  await browser?.close();
  await stopLeavingNothing(app);
});

const card = (key: string) => page.locator(`li.session[data-key="${key}"]`);
const result = (key: string) => card(key).getByRole('status');

/** Waits for a session's card to show a state, its reason with `ended`. */
async function inState(key: string, state: string): Promise<void> {
  await card(key).locator('.state').getByText(state, { exact: true }).waitFor();
}

/** Waits for an operation's result: its action and reason, as the page shows them. */
async function settledAs(status: Locator, terms: string): Promise<void> {
  await status.getByText(new RegExp(`^${terms} → `)).waitFor();
}

/** The rows of the mounted terminal's screen, as a person reads them. */
async function terminalRows(): Promise<string[]> {
  const rows = await page.locator('#terminal .xterm-rows > div').allInnerTexts();
  return rows.map((row) => row.replace(/\s+/g, ' ').trim());
}

it('runs a job, sends to its session, ends it and opens it again, its conversation resumed; the terminal in the page shows the session', async () => {
  await page.goto(app.link);
  await page.getByText('Following the sessions.').waitFor();

  const explain = page.getByRole('region', { name: 'Explain a file', exact: true });
  await explain.getByLabel('Folder').selectOption({ label: 'src' });
  await explain.getByLabel('File').selectOption({ label: 'greet.js' });
  await explain.getByRole('button', { name: 'Run' }).click();
  await settledAs(explain.getByRole('status'), 'started');
  await inState(GREET, 'idle');
  expect(await card(GREET).locator('.last-answer').textContent()).toContain(SCRIPTED_ANSWER);

  await page.getByRole('button', { name: `Show the terminal of ${GREET}` }).click();
  await page.locator('#terminal-status').getByText('(open)').waitFor();

  const prompt = 'Summarize it in one line.';
  await card(GREET).getByLabel(`Prompt for ${GREET}`).fill(prompt);
  await card(GREET)
    .getByRole('button', { name: `Send to ${GREET}` })
    .click();
  await settledAs(result(GREET), 'sent');
  await inState(GREET, 'idle');
  await expect.poll(terminalRows, { timeout: WAIT_MS }).toContain(`❯ ${prompt}`);

  await page.getByRole('button', { name: `End the session of ${GREET}` }).click();
  await inState(GREET, 'ended · app');

  await page.getByRole('button', { name: `Open ${GREET}`, exact: true }).click();
  await settledAs(result(GREET), 'resumed');
  await inState(GREET, 'idle');
});
