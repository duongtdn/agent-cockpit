import { expect, it } from 'vitest';
import type { Ask, PermissionAsk } from '../../src/shared/ask.ts';
import type { Session } from '../../src/shared/session.ts';
import { toolUse, turn } from '../support/fake-api/index.ts';
import { PATIENCE } from '../support/patience.ts';
import { ONE_QUESTION } from '../support/questions-and-plans.ts';
import {
  type AskingCockpit,
  askAt,
  askingCockpit,
  filesIn,
  outsideFolder,
  settlementOf,
  turnEnded,
} from './asks-harness.ts';
import { SAID_KEY } from './cockpit-harness.ts';
import {
  anyInterruption,
  goneOf,
  interruptionForToolUse,
  permission,
  pressOnDialog,
  recordedIn,
  untilShows,
} from './dialog-keys.ts';

/**
 * The cockpit's half of several asks at once: the session's own asks of
 * mixed kinds in one reply of the model's (a `Read` outside the work
 * folder, a question, another `Read`), offered to the app together, each
 * settled on its own whichever answers it first, the app or the person at
 * the terminal, in either order; and one interrupt settling them all. The
 * agent's half is `several-and-task-asks.test.ts`'s.
 */

/** The three asks of one reply, in the order the model called them. */
interface ThreeAsks {
  readonly first: PermissionAsk;
  readonly question: Ask;
  readonly second: PermissionAsk;
  /** The session as listed once the three were offered. */
  readonly waiting: Session | undefined;
}

/**
 * Has the model call a `Read` of a file outside the work folder, ask a
 * question, and call a `Read` of another, in one reply, then end its turn
 * with `reply` (none when left out); waits until the three are offered.
 */
async function threeAsks(asking: AskingCockpit, reply?: string): Promise<ThreeAsks> {
  const { cockpit } = asking;
  const [first, second] = filesIn(outsideFolder(cockpit), 'first.txt', 'second.txt') as [
    string,
    string,
  ];
  cockpit.api.script(
    turn(
      toolUse('Read', { file_path: first }),
      toolUse('AskUserQuestion', ONE_QUESTION),
      toolUse('Read', { file_path: second }),
    ),
    ...(reply === undefined ? [] : [turn(reply)]),
  );
  await cockpit.say('read the files and ask me');
  const asks = [await askAt(asking, 0), await askAt(asking, 1), await askAt(asking, 2)];
  const readOf = (file: string) =>
    asks.find((ask) => ask.kind === 'permission' && ask.input.file_path === file) as PermissionAsk;
  return {
    first: readOf(first),
    question: asks.find((ask) => ask.kind === 'question') as Ask,
    second: readOf(second),
    waiting: cockpit.cockpit.sessions.list().find((session) => session.key === SAID_KEY),
  };
}

/** The person's Yes on the permission dialog at the front of the terminal's queue: Enter, until it is gone. */
async function yesInTerminal(asking: AskingCockpit): Promise<void> {
  const session = asking.terminal();
  await untilShows(session, permission);
  await pressOnDialog(session, 'Enter', goneOf(permission));
}

it(
  "162 — Several asks through the cockpit: a Read, a question and a Read in one reply offered at once, the session waiting on the three in order; the app answers the question, then the second Read, the person's Yes the first in the terminal: settled app, app, terminal; the session busy, then idle",
  async () => {
    const asking = await askingCockpit();
    const { cockpit } = asking;

    const { first, question, second, waiting } = await threeAsks(asking, 'Done.');
    await cockpit.cockpit.asks.answer(question.id, { answers: [{ choices: ['Mango'] }] });
    await cockpit.cockpit.asks.answer(second.id, { allow: true });
    await yesInTerminal(asking);
    await turnEnded(cockpit, 'Done.');

    expect(waiting).toMatchObject({
      state: 'waiting',
      pending: [
        { kind: 'ask', id: first.id },
        { kind: 'ask', id: question.id },
        { kind: 'ask', id: second.id },
      ],
    });
    expect(await settlementOf(asking, question.id)).toMatchObject({ by: 'app' });
    expect(await settlementOf(asking, second.id)).toMatchObject({ by: 'app' });
    expect(await settlementOf(asking, first.id)).toMatchObject({
      by: 'terminal',
      afterHook: 'PostToolUse',
    });
    expect(cockpit.states(SAID_KEY).slice(-3)).toEqual(['waiting', 'busy', 'idle']);
  },
  PATIENCE.longContractTest,
);

it(
  "162 — The other order: the person's Yes on the first Read (the front of the terminal's queue), then the app answers the question, then the second Read: settled terminal, app, app; the session idle",
  async () => {
    const asking = await askingCockpit();
    const { cockpit } = asking;

    const { first, question, second } = await threeAsks(asking, 'Done.');
    await yesInTerminal(asking);
    const firstSettled = await settlementOf(asking, first.id);
    await cockpit.cockpit.asks.answer(question.id, { answers: [{ choices: ['Kiwi'] }] });
    await cockpit.cockpit.asks.answer(second.id, { allow: true });
    await turnEnded(cockpit, 'Done.');

    expect(firstSettled).toMatchObject({ by: 'terminal', afterHook: 'PostToolUse' });
    expect(await settlementOf(asking, question.id)).toMatchObject({ by: 'app' });
    expect(await settlementOf(asking, second.id)).toMatchObject({ by: 'app' });
    expect(asking.seen.settled.map((settled) => settled.id)).toEqual([
      first.id,
      question.id,
      second.id,
    ]);
  },
  PATIENCE.longContractTest,
);

it(
  '162 — cockpit.interrupt on the three: one interrupt reply, no key; all three settled cancelled, one marker for tool use; interrupted, idle',
  async () => {
    const asking = await askingCockpit();
    const { cockpit } = asking;

    const { first, question, second } = await threeAsks(asking);
    const keysBefore = cockpit.keysSent().length;
    const interrupted = await cockpit.interrupt(SAID_KEY);

    expect(interrupted).toEqual({ action: 'interrupted', state: 'idle' });
    expect(cockpit.keysSent().slice(keysBefore)).toEqual([]);
    for (const ask of [first, question, second]) {
      expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'cancelled' });
    }
    expect(recordedIn(asking.terminal(), interruptionForToolUse)).toHaveLength(1);
    expect(recordedIn(asking.terminal(), anyInterruption)).toHaveLength(1);
  },
  PATIENCE.longContractTest,
);
