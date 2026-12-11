import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type ExampleApp,
  LINK_LINE,
  startExampleApp,
  stopLeavingNothing,
} from '../support/example-app.ts';
import { keepPageOnFailure } from '../support/page-on-failure.ts';
import { PATIENCE } from '../support/patience.ts';
import { SCRIPTED_API_FAILURE, SCRIPTED_TRANSLATION } from '../support/scripted-agent.ts';

/**
 * The one-shot call and the page's access end to end, on the built package,
 * a real Chromium on the "Translate and access" example (the pinned agent
 * against the scripted API). What only this level shows: a one-shot call
 * made through an app's route reaching the page with its result or its
 * failure's code; the token taken off the address bar by the browser
 * client, and a renewed token closing the page's sockets, the old link
 * refused and the new one served. The request checks, the token's rules
 * and the terminal refused to a page of the network are the unit and
 * browser suites'; the example's own sign-in is not under test. Each
 * journey runs its own example.
 */

/** Shorter than the test's timeout, so that a failed wait says what it waited for. */
const WAIT_MS = PATIENCE.exampleApp;
/** The session a run for "Ada" has. */
const KEY = 'hello-ada';
const FOLLOWING = 'Following the sessions.';
const NO_TOKEN = 'This page has no valid token: open the link the server printed.';

let browser: Browser;
let app: ExampleApp;
let page: Page;

keepPageOnFailure({ page: () => page, app: () => app });

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

/** Starts the example and opens its link in a new page. */
async function startAndOpen(): Promise<void> {
  app = await startExampleApp('translate-and-access', ['--port', '0']);
  page = await newPage();
  await page.goto(app.link);
  await page.getByText(FOLLOWING).waitFor();
}

async function newPage(): Promise<Page> {
  const opened = await (await browser.newContext()).newPage();
  opened.setDefaultTimeout(WAIT_MS);
  return opened;
}

describe('a one-shot call', () => {
  beforeAll(startAndOpen);
  afterAll(() => stopLeavingNothing(app));

  it('made through the app’s route: the page shows its result, then a failed call’s code and status', async () => {
    await page.getByLabel('Text to translate').fill('good morning');
    await page.getByRole('button', { name: 'Translate' }).click();
    await page.locator('#translation').getByText(SCRIPTED_TRANSLATION).waitFor();

    await page.getByLabel('Text to translate').fill(`${SCRIPTED_API_FAILURE} good evening`);
    await page.getByRole('button', { name: 'Translate' }).click();

    await page.getByText('The translation failed (api-error · 403).').waitFor();
    expect(await page.locator('#translation').textContent()).toBe('');
  });
});

describe('the page’s access', () => {
  beforeAll(startAndOpen);
  afterAll(() => stopLeavingNothing(app));

  it('takes the token off the address bar; a renewed token closes the page’s sockets, the old link refused, the new one served', async () => {
    expect(page.url()).not.toContain('#');
    expect(page.url()).not.toContain(new URL(app.link).hash.slice(1));
    await page.getByLabel('Name').fill('Ada');
    await page.getByRole('button', { name: 'Say hello' }).click();
    await page.getByRole('button', { name: `Open the terminal of ${KEY}` }).click();
    await page.getByText('(open)').waitFor();

    const renewed = app.nextLine(LINK_LINE);
    await page.getByRole('button', { name: 'Renew the token' }).click();
    const newLink = (await renewed)[1] as string;

    await page.locator('#connection').getByText(NO_TOKEN).waitFor();
    await page.locator('#terminal-error').getByText(NO_TOKEN).waitFor();
    const withTheOldLink = await newPage();
    await withTheOldLink.goto(app.link);
    await withTheOldLink.getByText(NO_TOKEN).waitFor();
    const withTheNewLink = await newPage();
    await withTheNewLink.goto(newLink);
    await withTheNewLink.getByText(FOLLOWING).waitFor();
    await withTheNewLink.locator(`tr[data-key="${KEY}"]`).waitFor();
  });
});
