import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { Ask } from '../../src/shared/ask.ts';
import {
  elicitAnswers,
  elicitServerOf,
  FORM_SHOWN,
  serverListed,
} from '../support/elicitations.ts';
import { cameTrue, eventually } from '../support/eventually.ts';
import {
  type HeldRequest,
  heldTurn,
  type ScriptedAnswer,
  type Turn,
  toolUse,
  turn,
} from '../support/fake-api/index.ts';
import { PATIENCE } from '../support/patience.ts';
import {
  type AskingCockpit,
  agentWill,
  askAt,
  askingCockpit,
  eventsRead,
  pendingIn,
  settlementOf,
  turnEnded,
  untilShown,
} from './asks-harness.ts';
import {
  type ContractCockpitOptions,
  type HookPayload,
  SAID_KEY,
  sessionAfter,
} from './cockpit-harness.ts';
import { pressOnDialog } from './dialog-keys.ts';
import { cancelByEsc } from './form-keys.ts';
import { conversationTexts } from './harness.ts';

/**
 * The cockpit's half of a background task's ask: a subagent the session
 * started in the background asks, and the cockpit holds its ask for the
 * app while no terminal is attached to the session, or lets it go to the
 * agent's terminal when one is, handing a held one over when a terminal
 * attaches; the session waits on it whatever its own turn does, and is
 * back to what its own turn left once it is settled. An interrupt and an
 * end of the session's own turn beside it, and a task's MCP form by the
 * app's `elicitations`. The agent's half is `several-and-task-asks.test.ts`'s.
 */

/** What the session's background task is told: its conversation is scripted by it. */
const TASK = 'Make the inner file.';

const PERMISSION_DIALOG = 'Do you want to proceed?';

/** The model's call that starts the background task. */
const startTask = () =>
  toolUse('Agent', {
    description: 'Inner file',
    prompt: TASK,
    subagent_type: 'general-purpose',
    run_in_background: true,
  });

/** The background task's first answer: a `touch` it asks the person's permission for. */
const touchInner = () =>
  turn(toolUse('Bash', { command: 'touch inner.txt', description: 'Make inner' }));

/** A session's task and its first request to the model, held until the test lets it ask. */
interface TaskStarted {
  readonly asking: AskingCockpit;
  /** The task's first request, held: released, the task asks. */
  readonly taskHeld: HeldRequest;
  /** The session's own request after it started the task, when the test holds it: its own turn busy. */
  readonly ownHeld?: HeldRequest;
}

/**
 * Starts a cockpit whose session starts a background task, the task held
 * at its first request to the model so that the test chooses when it
 * asks: once the session's own turn ended (idle), or with the session's
 * own next request held too (`busy`), its turn running.
 */
async function taskStarted(
  ownTurn: 'idle' | 'busy',
  options: ContractCockpitOptions = {},
  taskAnswers: readonly [Turn, ...ScriptedAnswer[]] = [touchInner(), turn('Made.')],
): Promise<TaskStarted> {
  const asking = await askingCockpit(options);
  const { cockpit } = asking;
  const [taskFirst, ...taskRest] = taskAnswers;
  cockpit.api.script(
    turn(startTask()),
    ownTurn === 'idle' ? turn('Started.') : heldTurn(turn('Main done.')),
    // The turn the task's end starts.
    turn('Noted.'),
  );
  cockpit.api.scriptConversation(TASK, heldTurn(taskFirst), ...taskRest);
  await cockpit.say('start a task');
  if (ownTurn === 'idle') {
    await turnEnded(cockpit, 'Started.');
    return { asking, taskHeld: await cockpit.api.heldRequest() };
  }
  const held = [await cockpit.api.heldRequest(1), await cockpit.api.heldRequest(2)];
  const isTasks = (request: HeldRequest) =>
    conversationTexts(request.request).join('\n').includes(TASK);
  return {
    asking,
    taskHeld: held.find(isTasks) as HeldRequest,
    ownHeld: held.find((request) => !isTasks(request)) as HeldRequest,
  };
}

/** The hooks of the background task's, of an event, that the cockpit read. */
function tasksHooks(asking: AskingCockpit, event: string): HookPayload[] {
  return eventsRead(asking.cockpit).filter(
    (hook) => hook.hook_event_name === event && hook.agent_id !== undefined,
  );
}

/** The person's Yes on the permission dialog in the terminal: Enter, once it shows, until it is gone. */
async function yesInTerminal(asking: AskingCockpit): Promise<void> {
  const session = asking.terminal();
  await untilShown(session, PERMISSION_DIALOG);
  await pressOnDialog(session, 'Enter', (screen) => !screen?.includes(PERMISSION_DIALOG));
}

/** Waits for an ask to be given again to the app, answerable in the terminal, within the bound of a condition. */
function deliveredToTheTerminal(asking: AskingCockpit, id: string): Promise<Ask> {
  return eventually(
    () => {
      const again = asking.seen.asks.find((ask) => ask.id === id && ask.answerable === 'terminal');
      if (again === undefined) throw new Error(`The ask ${id} was not given again, terminal.`);
      return again;
    },
    undefined,
    PATIENCE.condition,
  );
}

/** What an answer of the app's was refused with, or `undefined` when it was taken. */
function refusalOf(answering: Promise<unknown>): Promise<unknown> {
  return answering.then(
    () => undefined,
    (error: unknown) => error,
  );
}

it(
  "163 — A background task's ask with no terminal attached: offered answerable app, its task's id (the one the session's backgroundTasks lists) and type general-purpose; the session idle, then waiting on it, then idle again with its last message and its task; the app's allow runs the task's call",
  async () => {
    const { asking, taskHeld } = await taskStarted('idle');
    const { cockpit } = asking;
    const idle = await cockpit.sessionIn(SAID_KEY, 'idle');

    taskHeld.release();
    const ask = await askAt(asking, 0);
    const waiting = await cockpit.sessionIn(SAID_KEY, 'waiting');
    const from = cockpit.timeline.length;
    await cockpit.cockpit.asks.answer(ask.id, { allow: true });
    const idleAgain = await sessionAfter(cockpit, 'idle', from);
    const ran = await agentWill(cockpit, () => {
      const [after] = tasksHooks(asking, 'PostToolUse');
      if (after === undefined) throw new Error("Waited for the task's PostToolUse.");
      return after;
    });

    expect(idle).toMatchObject({
      lastMessage: 'Started.',
      backgroundTasks: [{ id: ask.task?.id, type: 'general-purpose' }],
    });
    expect(ask).toMatchObject({
      kind: 'permission',
      tool: 'Bash',
      answerable: 'app',
      task: { id: expect.any(String), type: 'general-purpose' },
    });
    expect(waiting).toMatchObject({ pending: [{ kind: 'ask', id: ask.id }] });
    expect(idleAgain).toMatchObject({
      lastMessage: 'Started.',
      backgroundTasks: [{ id: ask.task?.id }],
    });
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'app' });
    expect(ran).toMatchObject({ agent_id: ask.task?.id, tool_name: 'Bash' });
    expect(existsSync(join(cockpit.workFolder, 'inner.txt'))).toBe(true);
  },
  PATIENCE.longContractTest,
);

it(
  "163 — The app's deny of a background task's ask: settled app, the task goes on to its end, the session idle",
  async () => {
    const { asking, taskHeld } = await taskStarted('idle', {}, [touchInner(), turn('Told no.')]);
    const { cockpit } = asking;

    taskHeld.release();
    const ask = await askAt(asking, 0);
    const from = cockpit.timeline.length;
    await cockpit.cockpit.asks.answer(ask.id, { allow: false, message: 'Not this file' });
    const idle = await sessionAfter(cockpit, 'idle', from);
    await agentWill(cockpit, () => expect(tasksHooks(asking, 'SubagentStop')).toHaveLength(1));

    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'app' });
    expect(idle).toMatchObject({ state: 'idle', lastMessage: 'Started.' });
    expect(tasksHooks(asking, 'PostToolUse')).toEqual([]);
    expect(existsSync(join(cockpit.workFolder, 'inner.txt'))).toBe(false);
  },
  PATIENCE.longContractTest,
);

it(
  "164 — A terminal attached through the cockpit when a background task asks: the ask offered answerable terminal, the session waiting on the terminal, the dialog shown; the person's Yes settles it terminal",
  async () => {
    const { asking, taskHeld } = await taskStarted('idle');
    const { cockpit } = asking;
    await cockpit.attachTerminal(SAID_KEY);

    taskHeld.release();
    const ask = await askAt(asking, 0);
    const waiting = await cockpit.sessionIn(SAID_KEY, 'waiting');
    await yesInTerminal(asking);

    expect(ask).toMatchObject({
      answerable: 'terminal',
      task: { id: expect.any(String), type: 'general-purpose' },
    });
    expect(waiting).toMatchObject({ pending: [{ kind: 'terminal', id: ask.id }] });
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'terminal' });
    await agentWill(cockpit, () => expect(tasksHooks(asking, 'PostToolUse')).toHaveLength(1));
  },
  PATIENCE.longContractTest,
);

it(
  "164 — A terminal attached while a background task's ask is held for the app: the ask given again, answerable terminal, under its id; the dialog shows; the app's answer refused terminal-only",
  async () => {
    const { asking, taskHeld } = await taskStarted('idle');
    const { cockpit } = asking;

    taskHeld.release();
    const ask = await askAt(asking, 0);
    const dialogWhileHeld = await cameTrue(
      async () => (await asking.terminal().screen()).includes(PERMISSION_DIALOG),
      PATIENCE.keyWithoutEffect,
    );
    await cockpit.attachTerminal(SAID_KEY);
    const again = await deliveredToTheTerminal(asking, ask.id);
    await untilShown(asking.terminal(), PERMISSION_DIALOG);
    const refused = await refusalOf(cockpit.cockpit.asks.answer(ask.id, { allow: true }));
    await yesInTerminal(asking);

    expect(ask).toMatchObject({ answerable: 'app' });
    expect(dialogWhileHeld).toBe(false);
    expect(again).toMatchObject({ id: ask.id, answerable: 'terminal', task: ask.task });
    expect(refused).toMatchObject({ code: 'terminal-only' });
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'terminal' });
  },
  PATIENCE.longContractTest,
);

it(
  "164 — The terminal detached after a background task's ask went to it: the ask stays answerable terminal; the person's Yes settles it terminal",
  async () => {
    const { asking, taskHeld } = await taskStarted('idle');
    const { cockpit } = asking;

    taskHeld.release();
    const ask = await askAt(asking, 0);
    const detach = await cockpit.attachTerminal(SAID_KEY);
    await deliveredToTheTerminal(asking, ask.id);
    await detach();
    const backToTheApp = await cameTrue(
      () => asking.seen.asks.filter((each) => each.id === ask.id).at(-1)?.answerable === 'app',
      PATIENCE.keyWithoutEffect,
    );
    await yesInTerminal(asking);

    expect(backToTheApp).toBe(false);
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'terminal' });
  },
  PATIENCE.longContractTest,
);

it(
  "165 — cockpit.interrupt on a busy session beside a background task's ask held for the app: one Esc, interrupted with the session still waiting; the task's ask still pending, then answered by the app",
  async () => {
    const { asking, taskHeld, ownHeld } = await taskStarted('busy');
    const { cockpit } = asking;

    taskHeld.release();
    const ask = await askAt(asking, 0);
    const keysBefore = cockpit.keysSent().length;
    const interrupted = await cockpit.interrupt(SAID_KEY);
    const keys = cockpit.keysSent().slice(keysBefore);
    const pendingAfter = pendingIn(asking.seen);
    ownHeld?.release();
    await cockpit.cockpit.asks.answer(ask.id, { allow: true });

    expect(interrupted).toEqual({ action: 'interrupted', state: 'waiting' });
    expect(keys.map((write) => write.at(-1))).toEqual(['Escape']);
    expect(pendingAfter).toEqual([ask]);
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'app' });
  },
  PATIENCE.longContractTest,
);

it(
  "165 — cockpit.interrupt on a busy session while a background task's ask shows in the terminal: refused wrong-state, the task's ask pending, no key pressed",
  async () => {
    const { asking, taskHeld, ownHeld } = await taskStarted('busy');
    const { cockpit } = asking;
    await cockpit.attachTerminal(SAID_KEY);

    taskHeld.release();
    const ask = await askAt(asking, 0);
    await untilShown(asking.terminal(), PERMISSION_DIALOG);
    const keysBefore = cockpit.keysSent().length;
    const refused = await refusalOf(cockpit.interrupt(SAID_KEY));
    const keys = cockpit.keysSent().slice(keysBefore);
    await yesInTerminal(asking);
    ownHeld?.release();
    await turnEnded(cockpit, 'Main done.');

    expect(ask).toMatchObject({ answerable: 'terminal' });
    expect(refused).toMatchObject({
      code: 'wrong-state',
      state: 'waiting',
      pending: [{ kind: 'terminal', id: ask.id }],
    });
    expect(keys).toEqual([]);
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'terminal' });
  },
  PATIENCE.longContractTest,
);

it(
  "165 — cockpit.interrupt on a session whose own turn is over, waiting on a background task's ask alone: nothing to interrupt, waiting; no key",
  async () => {
    const { asking, taskHeld } = await taskStarted('idle');
    const { cockpit } = asking;

    taskHeld.release();
    const ask = await askAt(asking, 0);
    const keysBefore = cockpit.keysSent().length;
    const interrupted = await cockpit.interrupt(SAID_KEY);
    const keys = cockpit.keysSent().slice(keysBefore);
    await cockpit.cockpit.asks.answer(ask.id, { allow: true });

    expect(interrupted).toEqual({ action: 'nothing-to-interrupt', state: 'waiting' });
    expect(keys).toEqual([]);
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'app' });
  },
  PATIENCE.longContractTest,
);

it(
  "165 — cockpit.end with a background task's ask shown in the terminal: ended, the task among the stopped tasks, the ask settled cancelled; no key",
  async () => {
    const { asking, taskHeld } = await taskStarted('idle');
    const { cockpit } = asking;
    await cockpit.attachTerminal(SAID_KEY);

    taskHeld.release();
    const ask = await askAt(asking, 0);
    await untilShown(asking.terminal(), PERMISSION_DIALOG);
    const keysBefore = cockpit.keysSent().length;
    const ended = await cockpit.end(SAID_KEY);

    expect(ended).toMatchObject({
      action: 'ended',
      stoppedTasks: [{ id: ask.task?.id, type: 'general-purpose' }],
    });
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'cancelled' });
    expect(cockpit.keysSent().slice(keysBefore)).toEqual([]);
  },
  PATIENCE.longContractTest,
);

/** The options of a cockpit whose sessions have the suite's MCP server that elicits, its tools allowed. */
function formsOptions(elicitations: 'terminal' | 'app'): ContractCockpitOptions {
  return {
    shim: { mcpServers: elicitServerOf },
    driver: { permissions: { allow: ['mcp__elicit'] } },
    elicitations,
  };
}

/**
 * Starts a session whose background task calls the MCP server's tool
 * that asks for a form, once the agent listed the server's tools.
 */
async function taskFormStarted(elicitations: 'terminal' | 'app'): Promise<AskingCockpit> {
  const { asking, taskHeld } = await taskStarted('idle', formsOptions(elicitations), [
    turn(toolUse('mcp__elicit__choose_roof', {})),
    turn('Formed.'),
  ]);
  await agentWill(asking.cockpit, () => expect(serverListed(asking.cockpit.root)).toBe(true));
  taskHeld.release();
  return asking;
}

it(
  "166 — With elicitations app and no terminal attached, a background task's MCP form is held and offered (kind input, its task); the app's accept reaches the server",
  async () => {
    const asking = await taskFormStarted('app');
    const { cockpit } = asking;

    const ask = await askAt(asking, 0);
    await cockpit.cockpit.asks.answer(ask.id, { action: 'accept', values: { roof: 'pitched' } });
    await agentWill(cockpit, () => expect(tasksHooks(asking, 'PostToolUse')).toHaveLength(1));

    expect(ask).toMatchObject({
      kind: 'input',
      server: 'elicit',
      answerable: 'app',
      task: { id: expect.any(String), type: 'general-purpose' },
    });
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'app' });
    expect(elicitAnswers(cockpit.root)).toEqual([
      { action: 'accept', content: { roof: 'pitched' } },
    ]);
  },
  PATIENCE.longContractTest,
);

it(
  "166 — By default (elicitations terminal), a background task's MCP form goes to the terminal at once, no terminal attached: offered answerable terminal with its task, the form shown in the terminal",
  async () => {
    const asking = await taskFormStarted('terminal');

    const ask = await askAt(asking, 0);
    await untilShown(asking.terminal(), FORM_SHOWN);
    await cancelByEsc(asking.terminal());

    expect(ask).toMatchObject({
      kind: 'input',
      answerable: 'terminal',
      task: { id: expect.any(String), type: 'general-purpose' },
    });
    expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'terminal' });
  },
  PATIENCE.longContractTest,
);
