import { expect, it } from 'vitest';
import type { InputAsk } from '../../src/shared/ask.ts';
import { elicitAnswers, elicitServerOf, giveUp, serverListed } from '../support/elicitations.ts';
import { cameTrue } from '../support/eventually.ts';
import { pacedTurn, type ScriptedAnswer, toolUse, turn } from '../support/fake-api/index.ts';
import { PATIENCE } from '../support/patience.ts';
import {
  type AskingCockpit,
  agentWill,
  askAt,
  askingCockpit,
  eventsRead,
  noHookLeftOpen,
  pendingIn,
  settlementOf,
  turnEnded,
} from './asks-harness.ts';
import { SAID_KEY } from './cockpit-harness.ts';
import { toolResults } from './confinement-probes.ts';
import {
  anyInterruption,
  form,
  interruptionForToolUse,
  recordedIn,
  shows,
  untilRecorded,
  untilShows,
} from './dialog-keys.ts';
import { acceptFlat, cancelByEsc } from './form-keys.ts';

/**
 * The cockpit's half of the input request rows: an MCP server's
 * elicitation, held by the cockpit and offered to the app with
 * `elicitations: 'app'`, or left to the agent's terminal by default, met by
 * the real agent and the suite's MCP server. What the agent does with each
 * reply the cockpit writes, what the cockpit makes of the person's answers
 * in the terminal, of a server that gives up, of an interrupt, an end and a
 * cockpit closed under a held request. The agent's half is
 * `elicitations.test.ts`'s.
 */

/** The roof form as the app is offered it. */
const ROOF_FORM: InputAsk['form'] = {
  type: 'object',
  properties: {
    roof: { type: 'string', title: 'Roof', description: 'The roof', enum: ['flat', 'pitched'] },
  },
  required: ['roof'],
};

const ROOF_TOOL = 'mcp__elicit__choose_roof';

/**
 * Starts a cockpit whose sessions have the suite's MCP server that elicits
 * (the person's), its tools allowed, and runs a first turn, so that the
 * agent has listed the server's tools before a test's turn calls one.
 */
async function formsCockpit(elicitations?: 'terminal' | 'app'): Promise<AskingCockpit> {
  const asking = await askingCockpit({
    shim: { mcpServers: elicitServerOf },
    driver: { permissions: { allow: ['mcp__elicit'] } },
    ...(elicitations === undefined ? {} : { elicitations }),
  });
  const { cockpit } = asking;
  cockpit.api.script(turn('Hello.'));
  await cockpit.say('hi');
  await turnEnded(cockpit, 'Hello.');
  await agentWill(cockpit, () => expect(serverListed(cockpit.root)).toBe(true));
  return asking;
}

/** Has the model call a tool of the server, then answer with `after`. */
async function calls(
  asking: AskingCockpit,
  tool: string,
  after: readonly ScriptedAnswer[] = [turn('After the form.')],
): Promise<void> {
  asking.cockpit.api.script(turn(toolUse(tool, {})), ...after);
  await asking.cockpit.send(SAID_KEY, `call ${tool}`);
}

/** The keys the cockpit pressed since a count of them, each write's last key. */
function keysSince(asking: AskingCockpit, before: number): (string | undefined)[] {
  return asking.cockpit
    .keysSent()
    .slice(before)
    .map((write) => write.at(-1));
}

/** Whether the session's terminal shows a form within a bound: an absence has no sign to wait for. */
function formShownWithin(asking: AskingCockpit, ms: number): Promise<boolean> {
  return cameTrue(async () => shows(await asking.terminal().screen(), form), ms);
}

it(
  "155 — With elicitations app, an MCP server's form is offered to the app (kind input, its server, message and form, answerable app), the session waiting, the terminal showing no form; the app's accept with values, then a decline, then a cancel each settle it app, the server given each",
  async () => {
    const asking = await formsCockpit('app');
    const { cockpit } = asking;

    await calls(asking, ROOF_TOOL);
    const ask = await askAt(asking, 0);
    const waiting = await cockpit.sessionIn(SAID_KEY, 'waiting');
    const formShown = await formShownWithin(asking, PATIENCE.keyWithoutEffect);
    await cockpit.cockpit.asks.answer(ask.id, { action: 'accept', values: { roof: 'pitched' } });
    await turnEnded(cockpit, 'After the form.');
    const accepted = toolResults(cockpit.api).at(-1)?.text;

    await calls(asking, ROOF_TOOL, [turn('Declined.')]);
    const declined = await askAt(asking, 1);
    await cockpit.cockpit.asks.answer(declined.id, { action: 'decline' });
    await turnEnded(cockpit, 'Declined.');
    await calls(asking, ROOF_TOOL, [turn('Cancelled.')]);
    const cancelled = await askAt(asking, 2);
    await cockpit.cockpit.asks.answer(cancelled.id, { action: 'cancel' });
    await turnEnded(cockpit, 'Cancelled.');

    expect(ask).toMatchObject({
      kind: 'input',
      server: 'elicit',
      message: 'Which roof should the house have?',
      form: ROOF_FORM,
      answerable: 'app',
    });
    expect(ask).not.toHaveProperty('url');
    expect(waiting).toMatchObject({ pending: [{ kind: 'ask', id: ask.id }] });
    expect(formShown).toBe(false);
    expect(accepted).toContain('pitched');
    for (const each of [ask, declined, cancelled]) {
      expect(await settlementOf(asking, each.id)).toMatchObject({ by: 'app' });
    }
    expect(elicitAnswers(cockpit.root)).toEqual([
      { action: 'accept', content: { roof: 'pitched' } },
      { action: 'decline' },
      { action: 'cancel', content: {} },
    ]);
    await noHookLeftOpen(cockpit);
  },
  PATIENCE.longContractTest,
);

it(
  '155 — An accept whose value is off the form is refused invalid-answer at the field, the ask still pending and nothing sent to the server; a fitting accept then settles it app',
  async () => {
    const asking = await formsCockpit('app');
    const { cockpit } = asking;

    await calls(asking, ROOF_TOOL);
    const ask = await askAt(asking, 0);
    const refused = await cockpit.cockpit.asks
      .answer(ask.id, { action: 'accept', values: { roof: 'domed' } })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    const pendingAfterRefusal = pendingIn(asking.seen);
    const answersAfterRefusal = elicitAnswers(cockpit.root);
    await cockpit.cockpit.asks.answer(ask.id, { action: 'accept', values: { roof: 'flat' } });
    await turnEnded(cockpit, 'After the form.');

    expect(refused).toMatchObject({
      code: 'invalid-answer',
      issues: [{ path: ['values', 'roof'] }],
    });
    expect(pendingAfterRefusal).toEqual([ask]);
    expect(answersAfterRefusal).toEqual([]);
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'app' });
    expect(elicitAnswers(cockpit.root)).toEqual([{ action: 'accept', content: { roof: 'flat' } }]);
  },
  PATIENCE.longContractTest,
);

it(
  '155 — A URL request is offered with its URL and no form; an accept with no values settles it app',
  async () => {
    const asking = await formsCockpit('app');
    const { cockpit } = asking;

    await calls(asking, 'mcp__elicit__open_link');
    const ask = await askAt(asking, 0);
    await cockpit.cockpit.asks.answer(ask.id, { action: 'accept' });
    await turnEnded(cockpit, 'After the form.');

    expect(ask).toMatchObject({
      kind: 'input',
      server: 'elicit',
      message: 'Open the page to connect your account.',
      url: 'https://example.com/connect?state=abc',
      answerable: 'app',
    });
    expect(ask).not.toHaveProperty('form');
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'app' });
    expect(elicitAnswers(cockpit.root)).toEqual([{ action: 'accept' }]);
  },
  PATIENCE.longContractTest,
);

it(
  "155 — A server that gives up on a held form: the agent closes the hook, the ask settled cancelled; the app's answer then refused already-settled",
  async () => {
    const asking = await formsCockpit('app');
    const { cockpit } = asking;

    await calls(asking, 'mcp__elicit__choose_roof_given_up');
    const ask = await askAt(asking, 0);
    giveUp(cockpit.root);
    const settled = await settlementOf(asking, ask.id);
    const refused = await cockpit.cockpit.asks.answer(ask.id, { action: 'decline' }).then(
      () => undefined,
      (error: unknown) => error,
    );
    await turnEnded(cockpit, 'After the form.');

    expect(settled).toMatchObject({ by: 'cancelled' });
    expect(refused).toMatchObject({ code: 'already-settled', by: 'cancelled' });
  },
  PATIENCE.longContractTest,
);

it(
  '155 — cockpit.interrupt on a held form presses one Esc, writing no reply: the marker for tool use, the ask settled cancelled, interrupted; no form shown after, every hook closed',
  async () => {
    const asking = await formsCockpit('app');
    const { cockpit } = asking;

    await calls(asking, ROOF_TOOL, []);
    const ask = await askAt(asking, 0);
    const keysBefore = cockpit.keysSent().length;
    const interrupted = await cockpit.interrupt(SAID_KEY);

    expect(interrupted).toEqual({ action: 'interrupted', state: 'idle' });
    expect(keysSince(asking, keysBefore)).toEqual(['Escape']);
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'cancelled' });
    await untilRecorded(asking.terminal(), interruptionForToolUse);
    await untilRecorded(asking.terminal(), anyInterruption);
    expect(recordedIn(asking.terminal(), interruptionForToolUse)).toHaveLength(1);
    expect(recordedIn(asking.terminal(), anyInterruption)).toHaveLength(1);
    expect(await formShownWithin(asking, PATIENCE.keyWithoutEffect)).toBe(false);
    await noHookLeftOpen(cockpit);
  },
  PATIENCE.longContractTest,
);

it('155 — The cockpit closed under a held form: the agent shows the form, no marker', async () => {
  const asking = await formsCockpit('app');
  const { cockpit, seen } = asking;

  await calls(asking, ROOF_TOOL, []);
  await askAt(asking, 0);
  const session = asking.terminal();
  await cockpit.cockpit.close();
  await untilShows(session, form);

  expect(recordedIn(session, anyInterruption)).toEqual([]);
  expect(seen.settled).toEqual([]);
});

it(
  "156 — By default, an MCP server's form is shown in the terminal and offered answerable terminal, the session waiting on the terminal; the app's answer refused terminal-only",
  async () => {
    const asking = await formsCockpit();
    const { cockpit } = asking;

    await calls(asking, ROOF_TOOL);
    const ask = await askAt(asking, 0);
    const waiting = await cockpit.sessionIn(SAID_KEY, 'waiting');
    await untilShows(asking.terminal(), form);
    const refused = await cockpit.cockpit.asks.answer(ask.id, { action: 'decline' }).then(
      () => undefined,
      (error: unknown) => error,
    );
    await cancelByEsc(asking.terminal());
    await turnEnded(cockpit, 'After the form.');

    expect(ask).toMatchObject({ kind: 'input', form: ROOF_FORM, answerable: 'terminal' });
    expect(waiting).toMatchObject({ pending: [{ kind: 'terminal', id: ask.id }] });
    expect(refused).toMatchObject({ code: 'terminal-only' });
  },
  PATIENCE.longContractTest,
);

it(
  "156 — A person's accept in the terminal settles the ask terminal with their answer; their Esc on the next form, terminal with a cancel; each turn goes on, idle",
  async () => {
    const asking = await formsCockpit();
    const { cockpit } = asking;

    await calls(asking, ROOF_TOOL);
    const accepted = await askAt(asking, 0);
    await untilShows(asking.terminal(), form);
    await acceptFlat(asking.terminal());
    await turnEnded(cockpit, 'After the form.');
    await calls(asking, ROOF_TOOL, [turn('Cancelled.')]);
    const cancelled = await askAt(asking, 1);
    await untilShows(asking.terminal(), form);
    await cancelByEsc(asking.terminal());
    await turnEnded(cockpit, 'Cancelled.');

    expect(await settlementOf(asking, accepted.id)).toMatchObject({
      by: 'terminal',
      answer: { action: 'accept', values: { roof: 'flat' } },
    });
    expect(await settlementOf(asking, cancelled.id)).toMatchObject({
      by: 'terminal',
      answer: { action: 'cancel' },
    });
  },
  PATIENCE.longContractTest,
);

it(
  '156 — A server that gives up while its form shows in the terminal: the form goes, the ask settled cancelled at the call’s end',
  async () => {
    const asking = await formsCockpit();
    const { cockpit } = asking;

    await calls(asking, 'mcp__elicit__choose_roof_given_up');
    const ask = await askAt(asking, 0);
    await untilShows(asking.terminal(), form);
    giveUp(cockpit.root);
    const settled = await settlementOf(asking, ask.id);
    await turnEnded(cockpit, 'After the form.');

    expect(settled).toMatchObject({ by: 'cancelled', afterHook: 'PostToolUse' });
    expect(settled).not.toHaveProperty('answer');
  },
  PATIENCE.longContractTest,
);

/** A slow reply after the form, which a second Esc can stop as it streams. */
const slowReply = () =>
  pacedTurn(turn('A slow answer after the form, written a few words at a time. '.repeat(8)), {
    pieceLength: 6,
    gapMs: 200,
  });

/**
 * Watches the cockpit's keys from a count of them on: whether the form's
 * answer (`ElicitationResult`) had been read when the second key was
 * pressed.
 */
function secondKeyAfterTheFormClosed(asking: AskingCockpit, before: number): Promise<boolean> {
  return agentWill(asking.cockpit, () => {
    if (keysSince(asking, before).length < 2) throw new Error('Waited for a second key.');
    return eventsRead(asking.cockpit).some(
      (hook) => hook.hook_event_name === 'ElicitationResult' && hook.action === 'cancel',
    );
  });
}

it(
  '156 — cockpit.interrupt on a form shown in the terminal closes the form with one Esc, then, once the agent told it closed, stops the turn with one more: the ask settled cancelled, not terminal; one marker, of tool use or plain, as the Esc meets the call still open or its result taken; interrupted, idle',
  async () => {
    const asking = await formsCockpit();
    const { cockpit } = asking;

    await calls(asking, ROOF_TOOL, [slowReply()]);
    const ask = await askAt(asking, 0);
    await untilShows(asking.terminal(), form);
    const keysBefore = cockpit.keysSent().length;
    const interrupting = cockpit.interrupt(SAID_KEY);
    const inOrder = secondKeyAfterTheFormClosed(asking, keysBefore);
    const interrupted = await interrupting;

    expect(interrupted).toEqual({ action: 'interrupted', state: 'idle' });
    expect(keysSince(asking, keysBefore)).toEqual(['Escape', 'Escape']);
    expect(await inOrder).toBe(true);
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'cancelled' });
    expect(asking.seen.settled.filter((each) => each.id === ask.id)).toHaveLength(1);
    await untilRecorded(asking.terminal(), anyInterruption);
    expect(recordedIn(asking.terminal(), anyInterruption)).toHaveLength(1);
  },
  PATIENCE.longContractTest,
);

it(
  '156 — cockpit.end on a form shown in the terminal closes the form, stops the turn, then signals the agent: ended, the ask settled cancelled',
  async () => {
    const asking = await formsCockpit();
    const { cockpit } = asking;

    await calls(asking, ROOF_TOOL, [slowReply()]);
    const ask = await askAt(asking, 0);
    await untilShows(asking.terminal(), form);
    const keysBefore = cockpit.keysSent().length;
    const ended = await cockpit.end(SAID_KEY);

    expect(ended).toMatchObject({ action: 'ended' });
    expect(keysSince(asking, keysBefore)).toEqual(['Escape', 'Escape']);
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'cancelled' });
  },
  PATIENCE.longContractTest,
);
