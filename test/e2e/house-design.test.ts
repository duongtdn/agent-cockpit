import { existsSync } from 'node:fs';
import { type Browser, chromium, type Locator, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOKEN_HEADER } from '../../src/shared/wire.ts';
import { type ExampleApp, startExampleApp } from '../support/example-app.ts';
import { keepPageOnFailure } from '../support/page-on-failure.ts';
import { PATIENCE } from '../support/patience.ts';

/**
 * "House design" end to end, as a person uses it: the example started as
 * its DEMO.md says (the pinned agent against the scripted API), a real
 * Chromium on its link. What only this level shows: the built package, the
 * client's channel socket and the page together with the agent — a notice
 * drawn on the page, a request drawn and answered there, the answer
 * reaching the model (the next version drawn), a settlement closing a
 * panel, and a review given later, sent through the app's own route,
 * resuming an ended session. The tests go on, in order, from where the one
 * before left the houses.
 */

/** Shorter than the test's timeout, so that a failed wait says what it waited for. */
const WAIT_MS = PATIENCE.exampleApp;

/**
 * What the page tells of a prompt sent into an idle session: `sent`, with
 * the state the session is in once the send returns. The turn runs on as it
 * returns, so that state is any the turn may have reached by then: `busy`,
 * or already `waiting` on what it asks, or `idle` when its short scripted
 * turn ended first (seen on CI).
 *
 * @param said - What the page says before the result.
 * @param states - The states the turn may be in when the send returns.
 */
function sentInto(said: string, states: readonly string[]): RegExp {
  return new RegExp(`^${said}: sent → (${states.join('|')})\\.$`);
}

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
  if (app === undefined) return;
  const exitCode = await app.stop();
  expect(exitCode, app.printed()).toBe(0);
  const root = app.temporaryRoot();
  if (root === undefined) throw new Error(`The example named no folder:\n${app.printed()}`);
  expect(existsSync(root), 'its temporary folder is removed').toBe(false);
});

const house = (key: string, version?: number) =>
  page.locator(
    `#houses li.house[data-key="${key}"]${version === undefined ? '' : `[data-version="${version}"]`}`,
  );
const reviewPanel = (kind: 'now' | 'later', key: string, version: number) =>
  page.locator(
    `#reviews li.review[data-kind="${kind}"][data-key="${key}"][data-version="${version}"]`,
  );
const settled = (id: string) => page.locator(`#settled li[data-id="${id}"]`);
const sessionRow = (key: string) => page.locator(`#sessions tr[data-key="${key}"]`);

/** Runs "Design a house", as a person fills the form and presses Design. */
async function design(name: string, review: 'now' | 'later'): Promise<void> {
  await page.getByRole('textbox', { name: 'House' }).fill(name);
  await page.getByRole('radio', { name: review, exact: true }).check();
  await page.getByRole('button', { name: 'Design', exact: true }).click();
}

/** Waits for a session's row to show a state. */
async function inState(key: string, state: string): Promise<void> {
  await page.locator(`#sessions tr[data-key="${key}"][data-state="${state}"]`).waitFor();
}

/** The id a request's panel carries: the cockpit's, which its settlement names. */
async function idOf(panel: Locator): Promise<string> {
  const id = await panel.getAttribute('data-id');
  if (id === null) throw new Error('The panel shows no id.');
  return id;
}

/** The area a house's room shows. */
function areaOf(where: Locator, room: string): Promise<string | null> {
  return where.locator(`.room[data-room="${room}"] .area`).textContent();
}

function tokenOf(link: string): string {
  return new URL(link).hash.replace('#cockpit=', '');
}

function originOf(link: string): string {
  return new URL(link).origin;
}

/** A request to the app's own API, with the page's token unless told otherwise. */
function api(
  path: string,
  init: { method?: string; body?: unknown; origin?: string; token?: boolean } = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (init.token !== false) headers[TOKEN_HEADER] = tokenOf(app.link);
  if (init.origin !== undefined) headers.origin = init.origin;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return fetch(`${originOf(app.link)}${path}`, {
    method: init.method ?? 'GET',
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

const APPROVED = { approved: true, comments: [] };

describe('house design, against the scripted API', () => {
  it('publishes a model and waits for a review; a review that does not fit is refused under its panel; comments sent from the page reach the agent, which publishes the next version; Approve ends the turn', async () => {
    await page.goto(app.link);
    await page.getByText('Following the sessions.').waitFor();
    await page.getByText('No houses yet.').waitFor();
    await page.getByText('No review waits.').waitFor();

    await design('cottage', 'now');

    await house('cottage', 1).waitFor();
    expect(await house('cottage', 1).locator('.room').count()).toBe(6);
    expect(await areaOf(house('cottage'), 'kitchen')).toBe('16 m²');
    await inState('cottage', 'waiting');
    const first = reviewPanel('now', 'cottage', 1);
    await first.waitFor();
    expect(await first.locator('.summary').textContent()).toBe('Version 1: two floors, six rooms.');

    await first.getByRole('button', { name: 'Send comments', exact: true }).click();
    await first
      .locator('.refusal')
      .getByText('Say what to change: a comment on one room at least')
      .waitFor();
    expect(await first.count()).toBe(1);
    await inState('cottage', 'waiting');

    const firstId = await idOf(first);
    await first.getByLabel('Comment on Kitchen').fill('Wider, please');
    await first.getByRole('button', { name: 'Send comments', exact: true }).click();

    await settled(firstId).waitFor();
    expect(await settled(firstId).locator('.by').textContent()).toBe('app');
    await house('cottage', 2).waitFor();
    expect(await areaOf(house('cottage'), 'kitchen')).toBe('20 m²');
    const second = reviewPanel('now', 'cottage', 2);
    await second.waitFor();
    const secondId = await idOf(second);

    await second.getByRole('button', { name: 'Approve', exact: true }).click();

    await settled(secondId).waitFor();
    expect(await settled(secondId).locator('.by').textContent()).toBe('app');
    await inState('cottage', 'idle');
    expect(await sessionRow('cottage').locator('.last-answer').textContent()).toContain(
      'approved at version 2',
    );
    expect(await page.locator('#reviews li.review[data-key="cottage"]').count()).toBe(0);
  });

  it('a reload while the agent waits finds its panel and plan again; Stop closes the panel, settled cancelled; the next prompt, asking for a later review, is taken in its own mode', async () => {
    await design('cottage', 'now');
    await page
      .locator('#run-result')
      .getByText(sentInto('design on cottage', ['busy', 'waiting']))
      .waitFor();
    await reviewPanel('now', 'cottage', 3).waitFor();

    await page.reload();

    const panel = reviewPanel('now', 'cottage', 3);
    await panel.locator('.room').first().waitFor();
    expect(await panel.locator('.room').count()).toBe(6);
    await panel.getByRole('button', { name: 'Approve', exact: true }).waitFor();
    expect(await page.locator('#settled li').count()).toBe(0);
    const id = await idOf(panel);

    await sessionRow('cottage').getByRole('button', { name: 'Stop', exact: true }).click();

    await settled(id).waitFor();
    expect(await settled(id).locator('.by').textContent()).toBe('cancelled');
    await expect.poll(() => panel.count(), { timeout: WAIT_MS }).toBe(0);
    await inState('cottage', 'idle');

    await design('cottage', 'later');

    await house('cottage', 4).waitFor();
    await reviewPanel('later', 'cottage', 4).waitFor();
    await inState('cottage', 'idle');
    expect(
      await page.locator('#reviews li.review[data-kind="now"][data-key="cottage"]').count(),
    ).toBe(0);
  });

  it('a read-back that fails is shown in the status line, and the next sessions’ delivery reads the houses back', async () => {
    let failed = false;
    await page.route('**/api/houses', async (route) => {
      if (failed) return route.continue();
      failed = true;
      return route.fulfill({ status: 500, body: 'down' });
    });
    try {
      await page.reload();

      await page.locator('#connection').getByText('500').waitFor();
      expect(await house('cottage').count()).toBe(0);
      expect(await page.locator('#reviews li.review[data-key="cottage"]').count()).toBe(0);

      await design('shed', 'later');

      await house('cottage', 4).waitFor();
      expect(await house('cottage', 4).locator('.room').count()).toBe(6);
      await reviewPanel('later', 'cottage', 4).waitFor();
    } finally {
      await page.unroute('**/api/houses');
    }
  });

  it('a review asked for later: the turn ends; after the session ended, the review sent through the app’s route resumes it, and the agent publishes the next version', async () => {
    await design('barn', 'later');

    await house('barn', 1).waitFor();
    const first = reviewPanel('later', 'barn', 1);
    await first.waitFor();
    await inState('barn', 'idle');
    expect(await sessionRow('barn').locator('.last-answer').textContent()).toContain(
      'it comes later',
    );

    await sessionRow('barn').getByRole('button', { name: 'End', exact: true }).click();

    await inState('barn', 'ended');
    expect(await first.count()).toBe(1);

    await first.getByLabel('Comment on Study').fill('Bigger');
    await first.getByRole('button', { name: 'Send comments', exact: true }).click();

    await page.locator('#run-result').getByText('barn: review sent: resumed → busy.').waitFor();
    await house('barn', 2).waitFor();
    expect(await areaOf(house('barn'), 'study')).toBe('16 m²');
    const second = reviewPanel('later', 'barn', 2);
    await second.waitFor();
    await inState('barn', 'idle');

    await second.getByRole('button', { name: 'Approve', exact: true }).click();

    await page
      .locator('#run-result')
      .getByText(sentInto('barn: review sent', ['busy', 'idle']))
      .waitFor();
    await inState('barn', 'idle');
    await expect
      .poll(() => sessionRow('barn').locator('.last-answer').textContent(), { timeout: WAIT_MS })
      .toContain('approved at version 2');
    await expect
      .poll(() => page.locator('#reviews li.review[data-key="barn"]').count(), {
        timeout: WAIT_MS,
      })
      .toBe(0);
  });

  it.each([
    ['GET', '/api/houses'],
    ['POST', '/api/houses/barn/review'],
  ])('refuses %s %s without the token: 401', async (method, path) => {
    const answer = await api(path, {
      method,
      token: false,
      body: method === 'POST' ? {} : undefined,
    });

    expect(answer.status).toBe(401);
  });

  it('refuses a review from a page of another origin, the token with it: wrong-origin', async () => {
    const port = Number(new URL(app.link).port);
    for (const origin of [`http://127.0.0.1:${port + 1}`, 'http://localhost']) {
      const answer = await api('/api/houses/barn/review', { method: 'POST', body: {}, origin });

      expect(answer.status, origin).toBe(403);
      expect(await answer.json()).toMatchObject({ error: 'wrong-origin' });
    }
    const own = await api('/api/houses/barn/review', {
      method: 'POST',
      body: {},
      origin: originOf(app.link),
    });
    expect(own.status).toBe(400);
  });

  it('checks a later review with the declaration’s schema and the claim before it sends', async () => {
    const unfit = await api('/api/houses/cottage/review', {
      method: 'POST',
      body: { version: 4, review: { approved: false, comments: [] } },
    });
    expect(unfit.status).toBe(400);
    expect(await unfit.json()).toMatchObject({
      error: 'invalid-review',
      issues: [
        { path: ['comments'], message: 'Say what to change: a comment on one room at least' },
      ],
    });

    const stale = await api('/api/houses/cottage/review', {
      method: 'POST',
      body: { version: 3, review: APPROVED },
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: 'stale-review' });
    const houses = (await (await api('/api/houses')).json()) as {
      key: string;
      awaited?: { version: number };
    }[];
    expect(houses.find(({ key }) => key === 'cottage')?.awaited?.version).toBe(4);

    const done = await api('/api/houses/barn/review', {
      method: 'POST',
      body: { version: 2, review: APPROVED },
    });
    expect(done.status).toBe(409);
    expect(await done.json()).toMatchObject({ error: 'not-awaited' });
  });

  it.each([
    ['/server.js', 404],
    ['/jobs.js', 404],
    ['/houses.js', 404],
    ['/modules/zod/package.json', 404],
    ['/modules/zod/index.js', 200],
  ])('serves only the page’s files: GET %s gives %i', async (path, status) => {
    const answer = await fetch(`${originOf(app.link)}${path}`);

    expect(answer.status).toBe(status);
  });
});
