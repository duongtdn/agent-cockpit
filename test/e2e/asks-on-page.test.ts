import { type Browser, chromium, type Locator, type Page } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type ExampleApp, startExampleApp, stopLeavingNothing } from '../support/example-app.ts';
import { keepPageOnFailure } from '../support/page-on-failure.ts';
import { PATIENCE } from '../support/patience.ts';

/**
 * Asks end to end, on the built package, a real Chromium on the "Asks on
 * the page" example (the pinned agent against the scripted API). What only
 * this level shows: an ask the agent makes reaching the browser client,
 * drawn on the page, and the page's answer reaching the agent. Every kind
 * of ask, its interleavings and an answer given in the terminal are the
 * contract suite's (rows 137–166); each test here has a session of its own.
 */

/** The session of the job "Create a file". */
const CREATE = 'create';
/** The session of the job "Ask me". */
const QUESTION = 'question';
/** What the scripted agent answers once its command ran. */
const COMMAND_RAN = 'Done: the command ran.';
/** Shorter than the test's timeout, so that a failed wait says what it waited for. */
const WAIT_MS = PATIENCE.exampleApp;

let app: ExampleApp;
let browser: Browser;
let page: Page;

keepPageOnFailure({ page: () => page, app: () => app });

beforeAll(async () => {
  app = await startExampleApp('asks-on-page', ['--port', '0']);
  browser = await chromium.launch();
  page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(WAIT_MS);
  await page.goto(app.link);
  await page.getByText('Following the sessions and their asks.').waitFor();
});

afterAll(async () => {
  await browser?.close();
  await stopLeavingNothing(app);
});

const pendingAsk = (key: string) => page.locator(`#pending li.ask[data-key="${key}"]`);
const settledAsk = (id: string) => page.locator(`#settled li[data-id="${id}"]`);
const sessionRow = (key: string) => page.locator(`#sessions tr[data-key="${key}"]`);

/** Waits for a session's row to show a state. */
async function inState(key: string, state: string): Promise<void> {
  await sessionRow(key).locator('.state').getByText(state, { exact: true }).waitFor();
}

/** The id an ask's item carries: the cockpit's, which its settlement names. */
async function idOf(ask: Locator): Promise<string> {
  const id = await ask.getAttribute('data-id');
  if (id === null) throw new Error('The ask shows no id.');
  return id;
}

it('shows the permission the agent asks; Allow on the page lets the turn go on, the ask settled by app', async () => {
  await page.getByRole('textbox', { name: 'File' }).fill('allowed.txt');
  await page.getByRole('button', { name: 'Create it', exact: true }).click();

  const ask = pendingAsk(CREATE);
  await ask.waitFor();
  await inState(CREATE, 'waiting');
  expect(await ask.locator('.tool').textContent()).toBe('Bash');
  const id = await idOf(ask);

  await ask.getByRole('button', { name: 'Allow', exact: true }).click();

  await settledAsk(id).waitFor();
  expect(await settledAsk(id).locator('.by').textContent()).toBe('app');
  await inState(CREATE, 'idle');
  expect(await sessionRow(CREATE).locator('.last-answer').textContent()).toContain(COMMAND_RAN);
});

it('shows a question; a choice and a free answer submitted on the page reach the agent, the ask settled by app', async () => {
  await page.getByRole('button', { name: 'Ask me', exact: true }).click();

  const ask = pendingAsk(QUESTION);
  await ask.waitFor();
  await inState(QUESTION, 'waiting');
  const [fruit, colors] = await ask.locator('fieldset.question').all();
  if (fruit === undefined || colors === undefined) throw new Error('Two questions expected.');
  const id = await idOf(ask);

  await fruit.getByRole('radio', { name: /^Mango/u }).check();
  await colors.getByRole('textbox').fill('Purple, please');
  await ask.getByRole('button', { name: 'Submit', exact: true }).click();

  await settledAsk(id).waitFor();
  expect(await settledAsk(id).locator('.by').textContent()).toBe('app');
  await inState(QUESTION, 'idle');
  const answer = await sessionRow(QUESTION).locator('.last-answer').textContent();
  expect(answer).toContain('Mango');
  expect(answer).toContain('Purple, please');
});
