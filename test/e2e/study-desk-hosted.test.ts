import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ClaudeCodeSetup } from '../../src/claude-code/index.ts';
import { assertNothingLeftOf, trustsTheFolder, typesPrompt } from '../contract/hosted-harness.ts';
import { type ExampleApp, startExampleApp, stopLeavingNothing } from '../support/example-app.ts';
import { type FakeApi, startFakeApi } from '../support/fake-api/index.ts';
import { freePort } from '../support/free-port.ts';
import { keepPageOnFailure } from '../support/page-on-failure.ts';
import { PATIENCE } from '../support/patience.ts';
import { type UsersAgent, usersAgent } from '../support/real-agent/users-agent.ts';
import { runAll } from '../support/run-all.ts';
import { answerTextTo, studyDeskAnswer } from '../support/scripted-study-desk.ts';

/**
 * A hosted cockpit end to end: one journey, on the built package, a real
 * Chromium on the "Study desk" example's hosted server, and the pinned agent
 * (against the scripted API) that its user starts beside it with the very
 * commands the page shows. What only this level shows: those commands, read
 * from the page, connect an agent; work the site's route handed it reaches
 * the hosted client as a record, done with its result. The agent's dialogs,
 * the background, a restart and a take-over are the contract suite's (rows
 * 236–245), whose a page is the unit tests'.
 *
 * Beside it, what an app that copies the example must not lose: a request
 * drawn for another user, or for nobody named, is done for nobody.
 *
 * The page's read of the app's store is answered empty, as in the local
 * journey, so that the row comes from the client's follow alone.
 */

/** Shorter than the test's timeout, so that a failed wait says what it waited for. */
const WAIT_MS = PATIENCE.exampleApp;

const QUESTION = 'What is a tide?';

/** The loop's tools the agent calls here, allowed beforehand: the asks are the contract suite's. */
const LOOP_TOOLS = ['next_assignment', 'return_answer'].map((tool) => `mcp__study-desk__${tool}`);

/** Each route of the app's that changes something for its user. */
const CHANGES: readonly (readonly [method: string, route: string])[] = [
  ['POST', '/api/questions'],
  ['POST', '/api/checks'],
  ['POST', '/api/token'],
  ['DELETE', '/api/token'],
  ['POST', '/api/sign-out'],
];

let app: ExampleApp;
let api: FakeApi;
let agent: UsersAgent;
let browser: Browser;
let page: Page;

keepPageOnFailure({ page: () => page, app: () => app });

beforeAll(async () => {
  const port = await freePort();
  app = await startExampleApp('study-desk', ['--port', String(port)], {
    file: 'server-hosted.js',
    runsAnAgent: false,
  });
  api = await startFakeApi({ fallback: studyDeskAnswer });
  agent = await usersAgent({
    api: { kind: 'scripted', origin: api.baseUrl },
    endpoint: `http://127.0.0.1:${port}`,
  });
  browser = await chromium.launch();
  page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(WAIT_MS);
});

afterAll(() =>
  runAll([
    () => browser?.close(),
    async () => {
      if (agent === undefined) return;
      await agent.close();
      await assertNothingLeftOf(agent.root);
    },
    () => api?.close(),
    () => stopLeavingNothing(app),
  ]),
);

const presence = (state: string) => page.locator(`#presence[data-state="${state}"]`);

/** A command as the page shows it, by its place there. */
async function shown(place: string): Promise<string> {
  return (await page.locator(`#${place} code`).textContent()) ?? '';
}

async function commandsShown(): Promise<ClaudeCodeSetup['commands']> {
  return {
    keepToken: await shown('keep-token'),
    addEntry: await shown('add-entry'),
    start: await shown('start'),
    removeEntry: await shown('remove-entry'),
    forgetToken: await shown('forget-token'),
  };
}

/** What each route that changes something answers a request of the page's own, drawn for another or for nobody named. */
function refusalsToAnother(): Promise<{ status: number; error: string }[]> {
  return page.evaluate(async (changes) => {
    const drawnFor: Record<string, string>[] = [{ 'study-desk-user': 'ben' }, {}];
    const asked = changes.flatMap(([method, route]) =>
      drawnFor.map((headers) => fetch(route, { method, headers })),
    );
    return Promise.all(
      asked.map(async (answered) => {
        const answer = await answered;
        const { error } = await answer.json().catch(() => ({ error: 'none' }));
        return { status: answer.status, error };
      }),
    );
  }, CHANGES);
}

it('connects the agent a user starts by the commands their page shows: it waits for work, and a question asked on the page comes back done; a request drawn for another user is refused by every route that changes something', async () => {
  await page.route('**/api/work', (route) => route.fulfill({ json: [] }));
  await page.goto(app.link);
  await page.getByLabel('Name').fill('ann');
  await page.getByLabel('Password').fill(passwordOf('ann'));
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await presence('absent').waitFor();

  await page.getByRole('button', { name: 'Make a token', exact: true }).click();
  await page.locator('#token code').waitFor();
  const commands = await commandsShown();
  await agent.setUp(commands, await shown('token'));
  await allowTheLoop();
  const session = await agent.start(commands.start);
  await trustsTheFolder(session);
  await typesPrompt(session, await shown('sentence'));
  await presence('waiting').waitFor();

  expect(await refusalsToAnother()).toEqual(
    CHANGES.flatMap(() => Array(2).fill({ status: 401, error: 'no-user' })),
  );

  await page.getByRole('textbox', { name: 'Question' }).fill(QUESTION);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await page.locator('#line > li[data-state="done"]').waitFor();
  // Alone on the line: nothing refused above was handed.
  expect(await page.locator('#line > li .output').allTextContents()).toEqual([
    answerTextTo(QUESTION),
  ]);
  await presence('waiting').waitFor();
});

function passwordOf(user: string): string {
  const password = new RegExp(`^Sign in as ${user}, password (\\S+)$`, 'm').exec(
    app.printed(),
  )?.[1];
  if (password === undefined) throw new Error(`No password of ${user}'s in:\n${app.printed()}`);
  return password;
}

async function allowTheLoop(): Promise<void> {
  const folder = join(agent.workFolder, '.claude');
  await mkdir(folder);
  await writeFile(
    join(folder, 'settings.local.json'),
    JSON.stringify({ permissions: { allow: LOOP_TOOLS } }),
  );
}
