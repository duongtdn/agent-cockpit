import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { QuestionAsk } from '../../src/shared/ask.ts';
import { cameTrue } from '../support/eventually.ts';
import { toolUse, turn } from '../support/fake-api/index.ts';
import { PATIENCE } from '../support/patience.ts';
import {
  COLORS,
  FRUIT,
  ONE_QUESTION,
  PLAN,
  PLAN_DIALOG,
  planFileNamedIn,
  QUESTION_DIALOG,
  TWO_QUESTIONS,
} from '../support/questions-and-plans.ts';
import {
  type AskingCockpit,
  askAt,
  askingCockpit,
  eventsRead,
  markersIn,
  noHookLeftOpen,
  pendingIn,
  settlementOf,
  turnEnded,
  untilShown,
} from './asks-harness.ts';
import {
  type ContractCockpit,
  type HookPayload,
  SAID_KEY,
  sessionAfter,
} from './cockpit-harness.ts';
import { toolResults } from './confinement-probes.ts';
import { pressOnDialog, selectOnDialog, typeOnDialog } from './dialog-keys.ts';
import { INTERRUPTED_FOR_TOOL_USE } from './harness.ts';

/**
 * The cockpit's half of the question and plan rows: a question the agent
 * asks and a plan it asks to have approved, held by the cockpit and offered
 * to the app as asks, met by the real agent. What the agent does with each
 * reply the cockpit writes, and what the cockpit makes of the person's
 * answers in the terminal, of an interrupt, of a question in `auto` and in
 * `dontAsk`, and of a cockpit closed under a held question. The agent's
 * half is `questions-and-plans.test.ts`'s.
 */

/** The question asks of {@link ONE_QUESTION}, as the app is offered it. */
const FRUIT_ASKED: QuestionAsk['questions'][number] = {
  text: FRUIT.question,
  header: 'Fruit',
  options: [
    { label: 'Mango', description: 'Sweet and yellow' },
    { label: 'Kiwi', description: 'Green inside' },
  ],
  multiple: false,
};

const askQuestion = (input: Readonly<Record<string, unknown>>) => toolUse('AskUserQuestion', input);
const exitPlanMode = () => toolUse('ExitPlanMode', {});

/** The hooks the cockpit read of an event. */
function readOf(cockpit: ContractCockpit, event: string): HookPayload[] {
  return eventsRead(cockpit).filter((hook) => hook.hook_event_name === event);
}

/** The keys the cockpit pressed since a count of them, each write's last key. */
function keysSince(cockpit: ContractCockpit, before: number): (string | undefined)[] {
  return cockpit
    .keysSent()
    .slice(before)
    .map((write) => write.at(-1));
}

/**
 * Learns the plan file the agent names to the model in plan mode, from the
 * request of the session's first turn, which the app's run starts.
 */
async function planFileOf(asking: AskingCockpit): Promise<string> {
  const { cockpit } = asking;
  cockpit.api.script(turn('Hello.'));
  await cockpit.say('hi');
  await turnEnded(cockpit, 'Hello.');
  const file = planFileNamedIn(
    cockpit.api
      .requests()
      .filter((request) => request.kind === 'conversation')
      .at(-1)?.body,
  );
  if (file === undefined) throw new Error('The agent named no plan file to the model.');
  return file;
}

/** The mode the session's next call is made in, as its PreToolUse says: a `Read` no mode asks. */
async function modeOfNextCall(asking: AskingCockpit, reply: string): Promise<unknown> {
  const { cockpit } = asking;
  const file = join(cockpit.workFolder, 'mode.txt');
  writeFileSync(file, 'mode\n');
  const before = readOf(cockpit, 'PreToolUse').length;
  cockpit.api.script(turn(toolUse('Read', { file_path: file })), turn(reply));
  await cockpit.send(SAID_KEY, 'next');
  await turnEnded(cockpit, reply);
  return readOf(cockpit, 'PreToolUse').slice(before).at(-1)?.permission_mode;
}

it(
  "150 — A question offered to the app (kind question, its questions, answerable app), the session waiting; the app's choice, then two choices of a multiple, then a free answer each settle it app, the model given them as the agent words them",
  async () => {
    const asking = await askingCockpit();
    const { cockpit } = asking;
    cockpit.api.script(turn(askQuestion(TWO_QUESTIONS)), turn('Answered.'));
    await cockpit.say('ask me');

    const ask = await askAt(asking, 0);
    const waiting = await cockpit.sessionIn(SAID_KEY, 'waiting');
    await cockpit.cockpit.asks.answer(ask.id, {
      answers: [{ choices: ['Mango'] }, { choices: ['Blue', 'Red'] }],
    });
    await turnEnded(cockpit, 'Answered.');
    const choices = toolResults(cockpit.api);

    cockpit.api.script(turn(askQuestion(ONE_QUESTION)), turn('Answered again.'));
    await cockpit.send(SAID_KEY, 'ask again');
    const free = await askAt(asking, 1);
    await cockpit.cockpit.asks.answer(free.id, { answers: [{ text: 'Durian, when ripe' }] });
    await turnEnded(cockpit, 'Answered again.');

    expect(ask).toMatchObject({
      kind: 'question',
      answerable: 'app',
      questions: [
        FRUIT_ASKED,
        {
          text: COLORS.question,
          header: 'Colors',
          options: [
            { label: 'Red', description: 'Warm' },
            { label: 'Blue', description: 'Cool' },
            { label: 'Green', description: 'Calm' },
          ],
          multiple: true,
        },
      ],
    });
    expect(waiting).toMatchObject({ pending: [{ kind: 'ask', id: ask.id }] });
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'app' });
    expect(await settlementOf(asking, free.id)).toMatchObject({ by: 'app' });
    expect(choices).toEqual([
      { text: expect.stringMatching(/"Mango"[\s\S]*"Blue, Red"/u), isError: false },
    ]);
    expect(toolResults(cockpit.api).at(-1)).toEqual({
      text: expect.stringContaining('Durian, when ripe'),
      isError: false,
    });
  },
  PATIENCE.longContractTest,
);

it(
  '150 — A question answered in the terminal, each settled by what the agent tells: an option at its PostToolUse, terminal; "Chat about this" at PostToolBatch, terminal; Esc cancelled; the session idle after each turn, no hook left open',
  async () => {
    const asking = await askingCockpit();
    const { cockpit } = asking;
    cockpit.api.script(turn(askQuestion(ONE_QUESTION)), turn('Picked.'));
    await cockpit.say('ask me');
    const session = asking.terminal();

    const picked = await askAt(asking, 0);
    await untilShown(session, QUESTION_DIALOG);
    await pressOnDialog(session, 'Enter', (screen) => !screen?.includes(QUESTION_DIALOG));
    await turnEnded(cockpit, 'Picked.');

    cockpit.api.script(turn(askQuestion(ONE_QUESTION)), turn('Chatting.'));
    await cockpit.send(SAID_KEY, 'ask again');
    const chat = await askAt(asking, 1);
    await untilShown(session, QUESTION_DIALOG);
    await selectOnDialog(session, /❯ 4\. Chat about this/u, 'Down', 4);
    await pressOnDialog(session, 'Enter', (screen) => !screen?.includes(QUESTION_DIALOG));
    await turnEnded(cockpit, 'Chatting.');

    cockpit.api.script(turn(askQuestion(ONE_QUESTION)));
    await cockpit.send(SAID_KEY, 'ask once more');
    const escaped = await askAt(asking, 2);
    await untilShown(session, QUESTION_DIALOG);
    const beforeEsc = cockpit.timeline.length;
    await pressOnDialog(session, 'Escape', (screen) => !screen?.includes(QUESTION_DIALOG));
    const cancelled = await settlementOf(asking, escaped.id);
    await sessionAfter(cockpit, 'idle', beforeEsc);

    expect(await settlementOf(asking, picked.id)).toMatchObject({
      by: 'terminal',
      afterHook: 'PostToolUse',
    });
    expect(await settlementOf(asking, chat.id)).toMatchObject({
      by: 'terminal',
      afterHook: 'PostToolBatch',
    });
    expect(cancelled).toMatchObject({ by: 'cancelled' });
    await noHookLeftOpen(cockpit);
  },
  PATIENCE.longContractTest,
);

it("150 — cockpit.interrupt on a held question: the hook's interrupt reply stops the turn, no key pressed; one marker for tool use; the ask settled cancelled; interrupted, idle", async () => {
  const asking = await askingCockpit();
  const { cockpit } = asking;
  cockpit.api.script(turn(askQuestion(ONE_QUESTION)));
  await cockpit.say('ask me');

  const ask = await askAt(asking, 0);
  await untilShown(asking.terminal(), QUESTION_DIALOG);
  const keysBefore = cockpit.keysSent().length;
  const interrupted = await cockpit.interrupt(SAID_KEY);

  expect(interrupted).toEqual({ action: 'interrupted', state: 'idle' });
  expect(keysSince(cockpit, keysBefore)).toEqual([]);
  expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'cancelled' });
  expect(markersIn(asking.terminal())).toEqual([INTERRUPTED_FOR_TOOL_USE]);
});

it("150 — In auto mode, a question is offered to the app as in default, and the app's answer settles it", async () => {
  const asking = await askingCockpit({ driver: { permissionMode: 'auto' } });
  const { cockpit } = asking;
  cockpit.api.script(turn(askQuestion(ONE_QUESTION)), turn('Answered.'));
  await cockpit.say('ask me');

  const ask = await askAt(asking, 0);
  await cockpit.cockpit.asks.answer(ask.id, { answers: [{ choices: ['Kiwi'] }] });
  await turnEnded(cockpit, 'Answered.');

  expect(ask).toMatchObject({ kind: 'question', answerable: 'app', questions: [FRUIT_ASKED] });
  expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'app' });
  expect(toolResults(cockpit.api)).toEqual([
    { text: expect.stringContaining('Kiwi'), isError: false },
  ]);
});

it('150 — The cockpit closed under a held question: the agent keeps its dialog, no marker', async () => {
  const asking = await askingCockpit();
  const { cockpit, seen } = asking;
  cockpit.api.script(turn(askQuestion(ONE_QUESTION)));
  await cockpit.say('ask me');
  const session = asking.terminal();

  await askAt(asking, 0);
  await untilShown(session, QUESTION_DIALOG);
  await cockpit.cockpit.close();
  const goneMeanwhile = await cameTrue(
    async () => !(await session.screen()).includes(QUESTION_DIALOG),
    PATIENCE.heldAskNotification,
  );

  expect(goneMeanwhile).toBe(false);
  expect(markersIn(session)).toEqual([]);
  expect(seen.settled).toEqual([]);
});

it(
  "151 — A plan offered to the app with the plan file's text (kind plan, answerable app); approved, the session goes on in default; with no plan file, offered with no text and approved all the same; approved into acceptEdits, it goes on in acceptEdits",
  async () => {
    const asking = await askingCockpit({ driver: { permissionMode: 'plan' } });
    const { cockpit } = asking;
    const planFile = await planFileOf(asking);
    cockpit.api.script(
      turn(toolUse('Write', { file_path: planFile, content: PLAN })),
      turn(exitPlanMode()),
      turn('Approved.'),
    );
    await cockpit.send(SAID_KEY, 'plan it');
    const planned = await askAt(asking, 0);
    await cockpit.cockpit.asks.answer(planned.id, { approve: true });
    await turnEnded(cockpit, 'Approved.');
    const afterPlan = await modeOfNextCall(asking, 'Read 1.');

    const other = await askingCockpit({ driver: { permissionMode: 'plan' } });
    other.cockpit.api.script(turn(exitPlanMode()), turn('Approved into acceptEdits.'));
    await other.cockpit.say('plan it');
    const bare = await askAt(other, 0);
    await other.cockpit.cockpit.asks.answer(bare.id, { approve: true, mode: 'acceptEdits' });
    await turnEnded(other.cockpit, 'Approved into acceptEdits.');
    const afterAcceptEdits = await modeOfNextCall(other, 'Read 2.');

    expect(planned).toMatchObject({ kind: 'plan', plan: PLAN, answerable: 'app' });
    expect(await settlementOf(asking, planned.id)).toMatchObject({ by: 'app' });
    expect(afterPlan).toBe('default');
    expect(bare).toMatchObject({ kind: 'plan', plan: '', answerable: 'app' });
    expect(await settlementOf(other, bare.id)).toMatchObject({ by: 'app' });
    expect(afterAcceptEdits).toBe('acceptEdits');
  },
  PATIENCE.longContractTest,
);

it('151 — An approval into bypassPermissions, a mode the agent ignores after a plan, is refused invalid-answer at mode: the ask still pending, the dialog still shown; an approval with no mode then settles it app', async () => {
  const asking = await askingCockpit({ driver: { permissionMode: 'plan' } });
  const { cockpit } = asking;
  cockpit.api.script(turn(exitPlanMode()), turn('Approved.'));
  await cockpit.say('plan it');
  const session = asking.terminal();

  const ask = await askAt(asking, 0);
  await untilShown(session, 'Exit plan mode?');
  const refused = await cockpit.cockpit.asks
    .answer(ask.id, { approve: true, mode: 'bypassPermissions' })
    .then(
      () => undefined,
      (error: unknown) => error,
    );
  const pendingAfterRefusal = pendingIn(asking.seen);
  const shownAfterRefusal = await session.screen();
  await cockpit.cockpit.asks.answer(ask.id, { approve: true });
  await turnEnded(cockpit, 'Approved.');

  expect(refused).toMatchObject({
    code: 'invalid-answer',
    issues: [{ path: ['mode'], message: expect.stringContaining('bypassPermissions') }],
  });
  expect(pendingAfterRefusal).toEqual([ask]);
  expect(shownAfterRefusal).toContain('Exit plan mode?');
  expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'app' });
});

it(
  "151 — A plan rejected by the app with a message: the model is given it as the call's error, the turn going on, the session still in plan",
  async () => {
    const asking = await askingCockpit({ driver: { permissionMode: 'plan' } });
    const { cockpit } = asking;
    cockpit.api.script(turn(exitPlanMode()), turn('Understood.'));
    await cockpit.say('plan it');

    const ask = await askAt(asking, 0);
    await cockpit.cockpit.asks.answer(ask.id, { approve: false, message: 'Keep the old API.' });
    await turnEnded(cockpit, 'Understood.');
    const results = toolResults(cockpit.api);

    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'app' });
    expect(results).toEqual([{ text: 'Keep the old API.', isError: true }]);
    expect(await modeOfNextCall(asking, 'Read.')).toBe('plan');
  },
  PATIENCE.longContractTest,
);

it(
  '151 — A plan answered in the terminal or interrupted, each settled by what the agent tells: "Tell Claude what to change" and a text at PostToolBatch, terminal; Esc cancelled; cockpit.interrupt by the reply, no key, cancelled, one marker; option 2 at PostToolUse, terminal',
  async () => {
    const asking = await askingCockpit({ driver: { permissionMode: 'plan' } });
    const { cockpit } = asking;
    const planFile = await planFileOf(asking);
    const session = asking.terminal();

    cockpit.api.script(
      turn(toolUse('Write', { file_path: planFile, content: PLAN })),
      turn(exitPlanMode()),
      turn('Changing it.'),
    );
    await cockpit.send(SAID_KEY, 'plan it');
    const changed = await askAt(asking, 0);
    await untilShown(session, '3. Tell Claude what to change');
    await typeOnDialog(session, '3', (screen) => /❯ 3\./u.test(screen ?? ''));
    await session.type('Keep the old API.');
    await untilShown(session, '3. Keep the old API.');
    await pressOnDialog(session, 'Enter', (screen) => !screen?.includes(PLAN_DIALOG));
    await turnEnded(cockpit, 'Changing it.');

    cockpit.api.script(turn(exitPlanMode()));
    await cockpit.send(SAID_KEY, 'plan again');
    const escaped = await askAt(asking, 1);
    await untilShown(session, PLAN_DIALOG);
    const beforeEsc = cockpit.timeline.length;
    await pressOnDialog(session, 'Escape', (screen) => !screen?.includes(PLAN_DIALOG));
    const escapedSettled = await settlementOf(asking, escaped.id);
    await sessionAfter(cockpit, 'idle', beforeEsc);

    cockpit.api.script(turn(exitPlanMode()));
    await cockpit.send(SAID_KEY, 'plan once more');
    const interrupted = await askAt(asking, 2);
    await untilShown(session, PLAN_DIALOG);
    const markersBefore = markersIn(session).length;
    const keysBefore = cockpit.keysSent().length;
    const result = await cockpit.interrupt(SAID_KEY);
    const keys = keysSince(cockpit, keysBefore);
    const markers = markersIn(session).length - markersBefore;

    cockpit.api.script(turn(exitPlanMode()), turn('Approved.'));
    await cockpit.send(SAID_KEY, 'plan at last');
    const approved = await askAt(asking, 3);
    await untilShown(session, '2. Yes');
    await typeOnDialog(session, '2', (screen) => !screen?.includes(PLAN_DIALOG));
    await turnEnded(cockpit, 'Approved.');

    expect(await settlementOf(asking, changed.id)).toMatchObject({
      by: 'terminal',
      afterHook: 'PostToolBatch',
    });
    expect(escapedSettled).toMatchObject({ by: 'cancelled' });
    expect(result).toEqual({ action: 'interrupted', state: 'idle' });
    expect(keys).toEqual([]);
    expect(markers).toBe(1);
    expect(await settlementOf(asking, interrupted.id)).toMatchObject({ by: 'cancelled' });
    expect(await settlementOf(asking, approved.id)).toMatchObject({
      by: 'terminal',
      afterHook: 'PostToolUse',
    });
    await noHookLeftOpen(cockpit);
  },
  PATIENCE.longContractTest,
);

it(
  "152 — In dontAsk mode, a question held on its PreToolUse is offered to the app alone (answerable app), the terminal showing none; held past the agent's notice it stays one ask; the app's answer settles it app, the model given it",
  async () => {
    const asking = await askingCockpit({ driver: { permissionMode: 'dontAsk' } });
    const { cockpit, seen } = asking;
    cockpit.api.script(turn(askQuestion(ONE_QUESTION)), turn('Answered.'));
    await cockpit.say('ask me');
    const session = asking.terminal();

    const ask = await askAt(asking, 0);
    await untilShown(session, 'running PreToolUse hook');
    await cameTrue(() => false, PATIENCE.heldAskNotification);
    const shown = await session.screen();
    const pending = pendingIn(asking.seen);
    await cockpit.cockpit.asks.answer(ask.id, { answers: [{ choices: ['Mango'] }] });
    await turnEnded(cockpit, 'Answered.');

    expect(ask).toMatchObject({ kind: 'question', answerable: 'app', questions: [FRUIT_ASKED] });
    expect(shown).not.toContain(QUESTION_DIALOG);
    expect(pending).toEqual([ask]);
    expect(seen.asks).toEqual([ask]);
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'app' });
    expect(readOf(cockpit, 'PermissionRequest')).toEqual([]);
    expect(toolResults(cockpit.api)).toEqual([
      { text: expect.stringContaining('Mango'), isError: false },
    ]);
  },
  PATIENCE.longContractTest,
);

it('152 — In dontAsk mode, cockpit.interrupt on a question held on its PreToolUse presses one Esc, writing no reply: the hook closes, one marker for tool use, the ask settled cancelled; interrupted, idle', async () => {
  const asking = await askingCockpit({ driver: { permissionMode: 'dontAsk' } });
  const { cockpit } = asking;
  cockpit.api.script(turn(askQuestion(ONE_QUESTION)));
  await cockpit.say('ask me');
  const session = asking.terminal();

  const ask = await askAt(asking, 0);
  await untilShown(session, 'running PreToolUse hook');
  const keysBefore = cockpit.keysSent().length;
  const interrupted = await cockpit.interrupt(SAID_KEY);
  const settled = await settlementOf(asking, ask.id);

  expect(interrupted).toEqual({ action: 'interrupted', state: 'idle' });
  expect(keysSince(cockpit, keysBefore)).toEqual(['Escape']);
  expect(settled).toMatchObject({ by: 'cancelled' });
  expect(markersIn(session)).toEqual([INTERRUPTED_FOR_TOOL_USE]);
});
