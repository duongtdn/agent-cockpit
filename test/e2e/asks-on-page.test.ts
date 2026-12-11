import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Locator, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cameTrue, eventually } from '../support/eventually.ts';
import { type ExampleApp, startExampleApp } from '../support/example-app.ts';
import { keepPageOnFailure } from '../support/page-on-failure.ts';
import { PATIENCE, POLL } from '../support/patience.ts';

/**
 * "Asks on the page" end to end, as a person uses it: the example started
 * as its DEMO.md says (the pinned agent against the scripted API), a real
 * Chromium on its link, no terminal in the page. What only this level
 * shows: the built package, the client's socket and the page together, an
 * ask drawn and answered there, and an answer given in the session's own
 * terminal told there. The second test goes on from where the first left
 * the session.
 */

/** The session both tests run the job "Create a file" on: its key, whatever the file. */
const CREATE = 'create';
/** The session of the job "Ask me". */
const QUESTION = 'question';
/** The session of the job "Plan a change". */
const PLAN = 'plan-approval';
/** The session of the job "Describe the house". */
const HOUSE = 'house';
/** The session of the job "Read and ask". */
const SEVERAL = 'several';
/** The session of the job "A background task". */
const TASK = 'task';
/** The file the job "A background task"'s task creates in the work folder. */
const TASK_FILE = 'task-file.txt';
/** What the agent's permission dialog says, in its terminal. */
const PERMISSION_DIALOG = 'Do you want to proceed?';
/** What the scripted agent answers once its command ran. */
const COMMAND_RAN = 'Done: the command ran.';
/** How many times a key is pressed on a dialog that shows nothing of it. */
const DIALOG_KEY_PRESSES = 3;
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
});

afterAll(async () => {
  await browser?.close();
  if (app === undefined) return;
  const exitCode = await app.stop();
  expect(exitCode, app.printed()).toBe(0);
  expect(existsSync(temporaryRoot()), 'its temporary folder is removed').toBe(false);
});

/** The folder the example says its scripted agent keeps everything in. */
function temporaryRoot(): string {
  const root = app.temporaryRoot();
  if (root === undefined) throw new Error(`The example named no folder:\n${app.printed()}`);
  return root;
}

const pendingAsk = (key: string) => page.locator(`#pending li.ask[data-key="${key}"]`);
const settledAsk = (id: string) => page.locator(`#settled li[data-id="${id}"]`);
const sessionRow = (key: string) => page.locator(`#sessions tr[data-key="${key}"]`);

/** Runs "Create a file" on a file, as a person fills the form and presses its button. */
async function createFile(file: string): Promise<void> {
  await page.getByRole('textbox', { name: 'File' }).fill(file);
  await page.getByRole('button', { name: 'Create it', exact: true }).click();
}

/** Runs a job of no arguments, as a person presses its button. */
async function runJob(title: string): Promise<void> {
  await page.getByRole('button', { name: title, exact: true }).click();
}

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

/** Runs tmux on the socket the example's cockpit runs its sessions on, under its scripted agent's folder. */
function tmux(...args: string[]): string {
  const socket = join(
    temporaryRoot(),
    'tmux',
    `tmux-${userInfo().uid}`,
    'agent-cockpit-asks-on-page',
  );
  return execFileSync('tmux', ['-S', socket, ...args], { encoding: 'utf8' });
}

/** What a session's terminal shows. */
function screenOf(key: string): string {
  return tmux('capture-pane', '-p', '-t', key);
}

/**
 * Answers the permission dialog in a session's terminal with its first
 * option, "Yes", as a person at the terminal presses Enter: once the dialog
 * shows, and again only when a whole scaled patience for its answer passed
 * with it still shown (a dialog was seen to drop a key pressed as it showed).
 */
async function answerYesInTerminal(key: string): Promise<void> {
  await eventually(() => expect(screenOf(key)).toContain(PERMISSION_DIALOG), undefined, WAIT_MS);
  for (let presses = 1; presses <= DIALOG_KEY_PRESSES; presses++) {
    tmux('send-keys', '-t', key, 'Enter');
    const answered = () => !screenOf(key).includes(PERMISSION_DIALOG);
    if (await cameTrue(answered, PATIENCE.dialogAnswered, POLL.screen)) return;
  }
  throw new Error(`The dialog did not take Enter:\n${screenOf(key)}`);
}

/**
 * Presses a key in a session's terminal until its screen shows the key
 * taken, a few times at most: the agent's dialogs were seen to drop a key
 * pressed as they draw themselves.
 */
async function pressUntil(key: string, keys: string, taken: (screen: string) => boolean) {
  for (let presses = 1; presses <= DIALOG_KEY_PRESSES; presses++) {
    tmux('send-keys', '-t', key, keys);
    if (await cameTrue(() => taken(screenOf(key)), PATIENCE.dialogAnswered, POLL.screen)) return;
  }
  throw new Error(`The terminal did not take ${keys}:\n${screenOf(key)}`);
}

/**
 * Answers the job "Ask me"'s two questions in its session's terminal, as a
 * person does: Enter on the first's first option, Enter on the second's
 * (a check box), Tab to the review, Enter to submit.
 */
async function answerQuestionsInTerminal(key: string): Promise<void> {
  // The tab of an answered question is ticked (`Fruit ✔`; `☒ Fruit` up to 2.1.337).
  const firstAnswered = /Fruit ✔/u;
  await eventually(() => expect(screenOf(key)).toContain('Which fruit'), undefined, WAIT_MS);
  await pressUntil(key, 'Enter', (screen) => firstAnswered.test(screen));
  await pressUntil(key, 'Enter', (screen) => screen.includes('[✔]'));
  // The review's own option (`Review your answers` above it up to 2.1.337).
  await pressUntil(key, 'Tab', (screen) => screen.includes('Submit answers'));
  await pressUntil(key, 'Enter', (screen) => !screen.includes('Submit answers'));
}

describe('asks on the page, against the scripted API', () => {
  it('shows the permission the agent asks, its tool, input and description; Allow lets the turn go on, the ask settled by app', async () => {
    await page.goto(app.link);
    await page.getByText('Following the sessions and their asks.').waitFor();
    await page.getByText('Nothing asked.').waitFor();

    await createFile('allowed.txt');

    const ask = pendingAsk(CREATE);
    await ask.waitFor();
    await inState(CREATE, 'waiting');
    expect(await ask.getAttribute('data-answerable')).toBe('app');
    expect(await ask.locator('.tool').textContent()).toBe('Bash');
    expect(JSON.parse((await ask.locator('.input').textContent()) ?? '')).toEqual({
      command: 'touch allowed.txt',
      description: 'Create the empty file allowed.txt',
    });
    expect(await ask.locator('.description').textContent()).toBe(
      'Create the empty file allowed.txt',
    );
    const id = await idOf(ask);

    await ask.getByRole('button', { name: 'Allow', exact: true }).click();

    await settledAsk(id).waitFor();
    expect(await settledAsk(id).locator('.by').textContent()).toBe('app');
    await inState(CREATE, 'idle');
    expect(await sessionRow(CREATE).locator('.last-answer').textContent()).toContain(COMMAND_RAN);
    expect(await pendingAsk(CREATE).count()).toBe(0);
  });

  it('shows a permission answered in the session’s terminal as settled by terminal', async () => {
    await createFile('in-terminal.txt');
    const ask = pendingAsk(CREATE);
    await ask.waitFor();
    const id = await idOf(ask);

    await answerYesInTerminal(CREATE);

    await settledAsk(id).waitFor();
    expect(await settledAsk(id).locator('.by').textContent()).toBe('terminal');
    await expect.poll(() => pendingAsk(CREATE).count(), { timeout: WAIT_MS }).toBe(0);
    await inState(CREATE, 'idle');
    expect(await sessionRow(CREATE).locator('.last-answer').textContent()).toContain(COMMAND_RAN);
  });

  it('shows a question, its headers, texts and options, radio buttons for one choice and check boxes for several; a choice and a free answer, Submit: settled by app, the agent given both', async () => {
    await runJob('Ask me');

    const ask = pendingAsk(QUESTION);
    await ask.waitFor();
    await inState(QUESTION, 'waiting');
    expect(await ask.getAttribute('data-answerable')).toBe('app');
    const [fruit, colors] = await ask.locator('fieldset.question').all();
    if (fruit === undefined || colors === undefined) throw new Error('Two questions expected.');
    expect(await fruit.locator('legend').textContent()).toContain('Fruit');
    expect(await fruit.locator('legend').textContent()).toContain('Which fruit');
    expect(await fruit.getByRole('radio').count()).toBe(2);
    expect(await colors.getByRole('checkbox').count()).toBe(3);
    expect(await colors.locator('legend').textContent()).toContain('Which colors');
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

  it('shows a plan to approve, its text preformatted; Approve: settled by app, the agent told it was approved', async () => {
    await runJob('Plan a change');

    const ask = pendingAsk(PLAN);
    await ask.waitFor();
    await inState(PLAN, 'waiting');
    expect(await ask.locator('pre.plan').textContent()).toContain('greet.txt');
    const id = await idOf(ask);

    await ask.getByRole('button', { name: 'Approve', exact: true }).click();

    await settledAsk(id).waitFor();
    expect(await settledAsk(id).locator('.by').textContent()).toBe('app');
    await inState(PLAN, 'idle');
    expect(await sessionRow(PLAN).locator('.last-answer').textContent()).toContain('approved');
  });

  it('shows a question answered in the session’s terminal as settled by terminal', async () => {
    await runJob('Ask me');
    const ask = pendingAsk(QUESTION);
    await ask.waitFor();
    const id = await idOf(ask);

    await answerQuestionsInTerminal(QUESTION);

    await settledAsk(id).waitFor();
    expect(await settledAsk(id).locator('.by').textContent()).toBe('terminal');
    await expect.poll(() => pendingAsk(QUESTION).count(), { timeout: WAIT_MS }).toBe(0);
    await inState(QUESTION, 'idle');
  });

  it('shows a form an MCP server asks for, a control per field; filled and accepted: settled by app, the server given the values', async () => {
    await runJob('Describe the house');

    const ask = pendingAsk(HOUSE);
    await ask.waitFor();
    await inState(HOUSE, 'waiting');
    expect(await ask.getAttribute('data-answerable')).toBe('app');
    expect(await ask.textContent()).toContain('A form from plugin:forms:house');
    const roof = ask.getByRole('combobox', { name: /Roof/u });
    expect(await roof.locator('option').allTextContents()).toEqual(
      expect.arrayContaining(['flat', 'pitched']),
    );
    expect(await roof.getAttribute('required')).not.toBeNull();
    const floors = ask.getByRole('spinbutton', { name: /Floors/u });
    expect(await floors.getAttribute('min')).toBe('1');
    expect(await floors.getAttribute('max')).toBe('5');
    expect(await floors.getAttribute('step')).toBe('1');
    const name = ask.getByRole('textbox', { name: /Name/u });
    expect(await name.getAttribute('maxlength')).toBe('40');
    const id = await idOf(ask);

    await roof.selectOption('pitched');
    await floors.fill('2');
    await ask.getByRole('checkbox', { name: /Garden/u }).check();
    await name.fill('Rose Cottage');
    await ask.getByRole('button', { name: 'Accept', exact: true }).click();

    await settledAsk(id).waitFor();
    expect(await settledAsk(id).locator('.by').textContent()).toBe('app');
    await inState(HOUSE, 'idle');
    const answer = await sessionRow(HOUSE).locator('.last-answer').textContent();
    expect(answer).toContain('The form came back');
    for (const value of [
      '"roof":"pitched"',
      '"floors":2',
      '"garden":true',
      '"name":"Rose Cottage"',
    ]) {
      expect(answer).toContain(value);
    }
  });

  it('shows several asks of one reply at once, two reads and a question; answered in another order than asked, each settles by app and the turn ends', async () => {
    await runJob('Read and ask');

    await expect.poll(() => pendingAsk(SEVERAL).count(), { timeout: WAIT_MS }).toBe(3);
    await inState(SEVERAL, 'waiting');
    const question = pendingAsk(SEVERAL).filter({ has: page.locator('fieldset.question') });
    const readOf = (file: string) =>
      pendingAsk(SEVERAL).filter({ has: page.locator('.input', { hasText: file }) });
    const ids = [
      await idOf(question),
      await idOf(readOf('/etc/shells')),
      await idOf(readOf('/etc/hosts')),
    ];

    const [fruit, colors] = await question.locator('fieldset.question').all();
    if (fruit === undefined || colors === undefined) throw new Error('Two questions expected.');
    await fruit.getByRole('radio', { name: /^Mango/u }).check();
    await colors.getByRole('checkbox').first().check();
    await question.getByRole('button', { name: 'Submit', exact: true }).click();
    await settledAsk(ids[0] as string).waitFor();
    await readOf('/etc/shells').getByRole('button', { name: 'Allow', exact: true }).click();
    await settledAsk(ids[1] as string).waitFor();
    await readOf('/etc/hosts').getByRole('button', { name: 'Allow', exact: true }).click();
    await settledAsk(ids[2] as string).waitFor();

    for (const id of ids) {
      expect(await settledAsk(id).locator('.by').textContent()).toBe('app');
    }
    await inState(SEVERAL, 'idle');
    expect(await pendingAsk(SEVERAL).count()).toBe(0);
  });

  it('shows a background task’s ask, labelled from its task; Allow: settled by app, the session idle again, the task’s file made', async () => {
    await runJob('A background task');

    // The task may ask before or after the session's own turn ends (the agent orders neither): the page shows its ask either way.
    const ask = pendingAsk(TASK);
    await ask.waitFor();
    await inState(TASK, 'waiting');
    expect(await ask.getAttribute('data-answerable')).toBe('app');
    expect(await ask.textContent()).toContain('from a background task (general-purpose)');
    const id = await idOf(ask);

    await ask.getByRole('button', { name: 'Allow', exact: true }).click();

    await settledAsk(id).waitFor();
    expect(await settledAsk(id).locator('.by').textContent()).toBe('app');
    await inState(TASK, 'idle');
    await eventually(
      () => expect(existsSync(join(temporaryRoot(), 'work', TASK_FILE))).toBe(true),
      undefined,
      WAIT_MS,
    );
  });
});
