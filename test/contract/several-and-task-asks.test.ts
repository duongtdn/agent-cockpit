/**
 * @module-tag agent
 * These rows run the pinned agent alone, no code of the cockpit's: its
 * behavior, checked when the pin moves and before a push, not by CI's gate.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { expect, it } from 'vitest';
import type { AgentSession } from '../support/agent-session.ts';
import {
  elicitAnswers,
  elicitationReply,
  elicitServerOf,
  serverListed,
} from '../support/elicitations.ts';
import { cameTrue } from '../support/eventually.ts';
import { heldTurn, type ScriptedAnswer, toolUse, turn } from '../support/fake-api/index.ts';
import { closedWithin, type ReceivedHook, staysOpen } from '../support/hooks/hook-receiver.ts';
import { DENIED_BY_HOOK } from '../support/hooks/payload-recording.ts';
import { PATIENCE, POLL } from '../support/patience.ts';
import { FRUIT, ONE_QUESTION } from '../support/questions-and-plans.ts';
import {
  form,
  goneOf,
  hookRunning,
  interruption,
  interruptionForToolUse,
  ownQueued,
  permission,
  pressOnDialog,
  recordedIn,
  shows,
  stopAgentsHint,
  taskOwner,
  taskQueued,
  untilRecorded,
  untilShows,
  waitingForTask,
} from './dialog-keys.ts';
import { acceptFlat } from './form-keys.ts';
import {
  type ContractAgent,
  type ContractAgentOptions,
  startContractAgent,
  submitPrompt,
} from './harness.ts';

/**
 * Several asks pending at once, and a background task's ask, met by the
 * agent alone: the session's own asks of mixed kinds held together and
 * answered in any order; a task's ask hidden while its hook holds and shown
 * once it lets go, however late; what the session's own interrupt does
 * beside a task's ask, held or shown; the terminal's queue of dialogs; a
 * task's MCP form, question and plan; a task's held hook at the session's
 * end and when the person stops the task. The driver reads these payloads,
 * and a recording run keeps them for its unit tests.
 */

/** The hook's answer that lets a call run. */
const ALLOW = {
  hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
};

/** The hook's deny with no message. */
const BARE_DENY = {
  hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny' } },
};

/** The hook's deny that also interrupts the session's turn. */
const DENY_AND_INTERRUPT = {
  hookSpecificOutput: {
    hookEventName: 'PermissionRequest',
    decision: { behavior: 'deny', interrupt: true },
  },
};

/** The hook's allow, with the input the call goes on with. */
function allowWith(updatedInput: object) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: { behavior: 'allow', updatedInput },
    },
  };
}

/** What the agent gives a task's call the person refused with Esc. */
const DENIED_IN_TERMINAL = /^Permission for this tool use was denied/u;

/** The prompt of the background task, and of a second one. */
const TASK = 'Make the inner file.';
const SECOND_TASK = 'Make the second file.';

/** The task's shell call, which asks. */
const TASK_CALL = { command: 'touch inner.txt', description: 'Make inner' };
const SECOND_TASK_CALL = { command: 'touch second.txt', description: 'Make second' };

/** The session's own shell call, which asks. */
const OWN_CALL = { command: 'touch main.txt', description: 'Make main' };

/** The server's form tool, which asks for a roof. */
const ROOF_TOOL = 'mcp__elicit__choose_roof';

/** The session's call that starts a background task. */
function taskStarted(prompt: string, description = 'Inner file') {
  return toolUse('Agent', {
    description,
    prompt,
    subagent_type: 'general-purpose',
    run_in_background: true,
  });
}

/** Scripts the task's own conversation: one call, then its answer. */
function scriptTask(
  agent: ContractAgent,
  call: ReturnType<typeof toolUse>,
  prompt = TASK,
  after: ScriptedAnswer = turn('Made.'),
): void {
  agent.api.scriptConversation(prompt, turn(call), after);
}

/** Starts the agent with no rule of the person's, so that every call that may ask, asks. */
function askingAgent(options: ContractAgentOptions = {}): Promise<ContractAgent> {
  return startContractAgent({ permissions: {}, ...options });
}

async function startedSession(agent: ContractAgent): Promise<AgentSession> {
  const session = await agent.startNew();
  await agent.hook('SessionStart');
  return session;
}

type Whose = 'own' | 'task';

/** Gives the hooks received so far of an event, the session's own or a task's. */
function received(agent: ContractAgent, event: string, whose?: Whose): ReceivedHook[] {
  return agent.hooks.received.filter(
    (hook) =>
      hook.event === event &&
      (whose === undefined || (hook.payload.agent_id === undefined) === (whose === 'own')),
  );
}

/**
 * Waits, under the bound of the agent's step, until something the agent
 * sends has come: a hook no single event's wait gives (the n-th of a task's,
 * the end of one call).
 */
async function arrival<T>(
  agent: ContractAgent,
  what: string,
  find: () => T | undefined,
): Promise<T> {
  let waiting = true;
  const found = (async () => {
    for (;;) {
      const value = find();
      if (value !== undefined || !waiting) return value as T;
      await pause(POLL.condition);
    }
  })();
  try {
    return await agent.waitFor(what, found);
  } finally {
    waiting = false;
  }
}

/** Waits for the n-th hook of an event, the session's own or a task's. */
function nth(agent: ContractAgent, event: string, whose: Whose, n = 1): Promise<ReceivedHook> {
  return arrival(agent, `the ${whose} ${event} #${n}`, () => received(agent, event, whose)[n - 1]);
}

/** The hooks that end a call, by its id. */
function endsOf(agent: ContractAgent, pre: ReceivedHook): ReceivedHook[] {
  return agent.hooks.received.filter(
    (hook) =>
      (hook.event === 'PostToolUse' || hook.event === 'PostToolUseFailure') &&
      hook.payload.tool_use_id === pre.payload.tool_use_id,
  );
}

/** Waits for the hook that ends a call. */
function ended(agent: ContractAgent, pre: ReceivedHook): Promise<ReceivedHook> {
  return arrival(
    agent,
    `the end of ${String(pre.payload.tool_use_id)}`,
    () => endsOf(agent, pre)[0],
  );
}

/** The task's call, by its PreToolUse. */
function taskPre(agent: ContractAgent, tool = 'Bash'): Promise<ReceivedHook> {
  return arrival(agent, `the task's PreToolUse of ${tool}`, () =>
    received(agent, 'PreToolUse', 'task').find((hook) => hook.payload.tool_name === tool),
  );
}

/** Waits until the session's terminal shows a text of the test's own (a command it scripted). */
function untilShown(agent: ContractAgent, session: AgentSession, text: string) {
  return agent.eventually(async () => {
    const screen = await session.screen();
    expect(screen).toContain(text);
    return screen;
  });
}

/** Waits until the session's terminal shows a signal of the agent's, the agent's own step bounding it. */
function untilSignal(
  agent: ContractAgent,
  session: AgentSession,
  signal: Parameters<typeof untilShows>[1],
  args?: Parameters<typeof untilShows>[2],
) {
  return untilShows(session, signal, args, agent.eventually);
}

/** Presses a key on the permission dialog once it shows, until it is gone. */
async function pressOnPermission(
  agent: ContractAgent,
  session: AgentSession,
  key: string,
): Promise<void> {
  await untilSignal(agent, session, permission);
  await pressOnDialog(session, key, goneOf(permission));
}

/** Two files outside the work folder, which a Read asks about. */
function outsideFiles(agent: ContractAgent): [string, string] {
  const outside = join(dirname(agent.workFolder), 'outside');
  mkdirSync(outside);
  const files = ['first.txt', 'second.txt'].map((name) => join(outside, name)) as [string, string];
  for (const file of files) writeFileSync(file, 'read me\n');
  return files;
}

/** A session whose turn started a task and ended; the task's call asks, its hook held. */
async function taskAsking(agent: ContractAgent) {
  agent.hooks.hold('PermissionRequest');
  agent.api.script(turn(taskStarted(TASK)), turn('Started.'), turn('Noted.'));
  scriptTask(agent, toolUse('Bash', TASK_CALL));
  const session = await startedSession(agent);
  await submitPrompt(agent, session, 'start a task');
  const ask = await nth(agent, 'PermissionRequest', 'task');
  const turnEnd = await nth(agent, 'Stop', 'own');
  return { session, ask, turnEnd };
}

/**
 * How the session's own turn runs on after it started a task: held at the
 * API's next answer (`busy`), asking about its own shell call (`asking`),
 * or held at the answer that then asks (`busy-then-asking`).
 */
type OwnTurn = 'busy' | 'asking' | 'busy-then-asking';

const OWN_TURN_NEXT: Readonly<Record<OwnTurn, () => ScriptedAnswer>> = {
  busy: () => heldTurn(turn('Main done.')),
  asking: () => turn(toolUse('Bash', OWN_CALL)),
  'busy-then-asking': () => heldTurn(turn(toolUse('Bash', OWN_CALL))),
};

/** A session whose turn started a task, then runs on as `own` says; the task's call asks. */
async function taskBesideOwnTurn(agent: ContractAgent, own: OwnTurn) {
  agent.hooks.hold('PermissionRequest');
  agent.api.script(
    turn(taskStarted(TASK)),
    OWN_TURN_NEXT[own](),
    turn('Main done.'),
    turn('Noted.'),
  );
  scriptTask(agent, toolUse('Bash', TASK_CALL));
  const session = await startedSession(agent);
  await submitPrompt(agent, session, 'start a task and go on');
  const task = await nth(agent, 'PermissionRequest', 'task');
  return { session, task };
}

it(
  "157 — The session's own calls of mixed kinds in one reply (a Read outside the folder, a question, a Read): their three PermissionRequests come held at once, in the calls' order; answered out of order — the question's hook, then the second Read's — and the first Read by the person's Yes in the terminal, each settles its own call (PostToolUse of its tool_use_id), in one PostToolBatch. 61 — Concurrent calls hold their asks at once, each answer settling its own call",
  async () => {
    const agent = await askingAgent();
    agent.hooks.hold('PermissionRequest');
    const [first, second] = outsideFiles(agent);
    agent.api.script(
      turn(
        toolUse('Read', { file_path: first }),
        toolUse('AskUserQuestion', ONE_QUESTION),
        toolUse('Read', { file_path: second }),
      ),
      turn('All done.'),
    );
    const session = await startedSession(agent);
    await submitPrompt(agent, session, 'read and ask');

    const asks = await arrival(agent, 'three PermissionRequests', () => {
      const held = received(agent, 'PermissionRequest', 'own');
      return held.length === 3 ? held : undefined;
    });
    const openTogether = asks.map((ask) => ask.isOpen());
    const pres = received(agent, 'PreToolUse', 'own');
    const [firstRead, question, secondRead] = asks as [ReceivedHook, ReceivedHook, ReceivedHook];
    const answers = { [FRUIT.question]: 'Kiwi' };
    question.answer(allowWith({ ...ONE_QUESTION, answers }));
    const questionEnd = await ended(agent, pres[1] as ReceivedHook);
    secondRead.answer(ALLOW);
    const secondEnd = await ended(agent, pres[2] as ReceivedHook);
    const shownLast = await untilSignal(agent, session, permission);
    await pressOnDialog(session, 'Enter', goneOf(permission));
    const firstEnd = await ended(agent, pres[0] as ReceivedHook);
    await nth(agent, 'Stop', 'own');

    expect(openTogether).toEqual([true, true, true]);
    expect(asks.map((ask) => ask.payload.tool_input)).toEqual([
      { file_path: first },
      ONE_QUESTION,
      { file_path: second },
    ]);
    expect(pres.map((pre) => pre.payload.tool_input)).toEqual(
      asks.map((ask) => ask.payload.tool_input),
    );
    expect(questionEnd.payload).toMatchObject({
      hook_event_name: 'PostToolUse',
      tool_input: { ...ONE_QUESTION, answers },
    });
    expect(secondEnd.payload).toMatchObject({
      hook_event_name: 'PostToolUse',
      tool_input: { file_path: second },
    });
    expect(shownLast).toContain(first);
    expect(firstEnd.payload).toMatchObject({
      hook_event_name: 'PostToolUse',
      tool_input: { file_path: first },
    });
    expect(firstRead.isOpen()).toBe(true);
    const batches = received(agent, 'PostToolBatch', 'own');
    expect(batches).toHaveLength(1);
    expect(batches[0]?.payload.tool_calls).toEqual(
      pres.map((pre) => expect.objectContaining({ tool_use_id: pre.payload.tool_use_id })),
    );
  },
  PATIENCE.longContractTest,
);

it('61 — Three concurrent Reads hold their PermissionRequests at once; one Esc on the dialog closes all three connections, the marker for tool use, no call run', async () => {
  const agent = await askingAgent();
  agent.hooks.hold('PermissionRequest');
  const [first, second] = outsideFiles(agent);
  const third = join(dirname(first), 'third.txt');
  writeFileSync(third, 'read me\n');
  agent.api.script(
    turn(...[first, second, third].map((file) => toolUse('Read', { file_path: file }))),
  );
  const session = await startedSession(agent);
  await submitPrompt(agent, session, 'read the three files');

  const asks = await arrival(agent, 'three PermissionRequests', () => {
    const held = received(agent, 'PermissionRequest', 'own');
    return held.length === 3 ? held : undefined;
  });
  await untilSignal(agent, session, permission);
  await pressOnDialog(session, 'Escape', goneOf(permission));
  const closed = await Promise.all(asks.map((ask) => closedWithin(ask, PATIENCE.agentStep)));

  expect(closed).toEqual([true, true, true]);
  await untilRecorded(session, interruptionForToolUse, agent.eventually);
  expect(received(agent, 'PostToolUse', 'own')).toEqual([]);
});

it(
  "158 — A background task's PermissionRequest held: no dialog and no Notification past the agent's notice, the main view waiting for the task; answered {} then, its dialog shows over the main input box naming the task's type, then a Notification permission_prompt with no agent_id; the person's Yes runs the call: the task's PostToolUse with its agent_id and tool_use_id. 63 — A task's held PermissionRequest is not shown, and shows on no decision",
  async () => {
    const agent = await askingAgent();
    const { session, ask, turnEnd } = await taskAsking(agent);
    const pre = await taskPre(agent);
    const notifiedBefore = received(agent, 'Notification').length;

    const shownWhileHeld = await cameTrue(
      async () =>
        shows(await session.screen(), permission) ||
        received(agent, 'Notification').length > notifiedBefore,
      PATIENCE.heldAskNotification,
    );
    const heldScreen = await session.screen();
    ask.answer({});
    const shown = await untilSignal(agent, session, taskOwner);
    const notified = await arrival(agent, 'a Notification permission_prompt', () =>
      received(agent, 'Notification')
        .slice(notifiedBefore)
        .find((hook) => hook.payload.notification_type === 'permission_prompt'),
    );
    await pressOnPermission(agent, session, 'Enter');
    const ran = await ended(agent, pre);
    await nth(agent, 'SubagentStop', 'task');
    await nth(agent, 'Stop', 'own', 2);

    expect(turnEnd.payload).toMatchObject({
      last_assistant_message: 'Started.',
      background_tasks: [expect.objectContaining({ id: ask.payload.agent_id, type: 'subagent' })],
    });
    expect(ask.payload).toMatchObject({
      agent_id: pre.payload.agent_id,
      agent_type: 'general-purpose',
    });
    expect(shownWhileHeld).toBe(false);
    expect(shows(heldScreen, waitingForTask)).toBe(true);
    expect(shows(shown, waitingForTask)).toBe(true);
    expect(shown).toContain(TASK_CALL.command);
    expect(shows(shown, permission)).toBe(true);
    expect(notified.payload).not.toHaveProperty('agent_id');
    expect(ran.payload).toMatchObject({
      hook_event_name: 'PostToolUse',
      agent_id: ask.payload.agent_id,
      tool_use_id: pre.payload.tool_use_id,
    });
  },
  PATIENCE.longContractTest,
);

it(
  "158 — Esc on a background task's dialog let go: the task's PostToolBatch gives the call the agent's denial, with the task's agent_id; no PostToolUse or PostToolUseFailure of the call, no hook of the session's own; the task goes on to SubagentStop",
  async () => {
    const agent = await askingAgent();
    const { session, ask } = await taskAsking(agent);
    const pre = await taskPre(agent);
    ask.answer({});
    await untilSignal(agent, session, taskOwner);
    const from = agent.hooks.received.length;

    await pressOnPermission(agent, session, 'Escape');
    const batch = await nth(agent, 'PostToolBatch', 'task');
    const stop = await nth(agent, 'SubagentStop', 'task');
    const between = agent.hooks.received.slice(from, agent.hooks.received.indexOf(stop));

    expect(batch.payload).toMatchObject({
      agent_id: ask.payload.agent_id,
      agent_type: 'general-purpose',
      tool_calls: [
        expect.objectContaining({
          tool_use_id: pre.payload.tool_use_id,
          tool_response: expect.stringMatching(DENIED_IN_TERMINAL),
        }),
      ],
    });
    expect(endsOf(agent, pre)).toEqual([]);
    expect(
      between
        .filter((hook) => hook.payload.agent_id === undefined && hook.event !== 'Notification')
        .map((hook) => hook.event),
    ).toEqual([]);
  },
  PATIENCE.longContractTest,
);

it(
  "158 — The hook's bare deny of a background task's held call: the task's PostToolBatch gives the call 'Permission denied by hook', with the task's agent_id; no PostToolUse, no dialog; the task goes on to SubagentStop",
  async () => {
    const agent = await askingAgent();
    const { session, ask } = await taskAsking(agent);
    const pre = await taskPre(agent);

    ask.answer(BARE_DENY);
    const batch = await nth(agent, 'PostToolBatch', 'task');
    await nth(agent, 'SubagentStop', 'task');

    expect(batch.payload).toMatchObject({
      agent_id: ask.payload.agent_id,
      agent_type: 'general-purpose',
      tool_calls: [
        expect.objectContaining({
          tool_use_id: pre.payload.tool_use_id,
          tool_response: DENIED_BY_HOOK,
        }),
      ],
    });
    expect(endsOf(agent, pre)).toEqual([]);
    expect(shows(await session.screen(), permission)).toBe(false);
  },
  PATIENCE.longContractTest,
);

it(
  "158 — A background task's held hook whose connection is closed with no answer: its dialog shows in the terminal, as one let go. 63 — A task's hook closed with no answer shows its dialog",
  async () => {
    const agent = await askingAgent();
    const { session, ask } = await taskAsking(agent);

    ask.drop();

    expect(shows(await untilSignal(agent, session, taskOwner), permission)).toBe(true);
  },
  PATIENCE.longContractTest,
);

it.each([
  ['the own hook’s interrupt reply', 'reply', interruptionForToolUse],
  ['one Esc on the busy own turn', 'esc-busy', interruption],
  ['the person’s Esc on the own dialog', 'esc-dialog', interruptionForToolUse],
] as const)(
  "159 — Beside a background task's held hook, %s stops the session's own turn (its marker) and leaves the task's hook open",
  async (_way, way, marker) => {
    const agent = await askingAgent();
    const { session, task } = await taskBesideOwnTurn(
      agent,
      way === 'esc-busy' ? 'busy' : 'asking',
    );

    if (way === 'esc-busy') {
      await agent.waitFor('the held answer', agent.api.heldRequest());
      await session.press('Escape');
    } else {
      const own = await nth(agent, 'PermissionRequest', 'own');
      if (way === 'reply') own.answer(DENY_AND_INTERRUPT);
      else {
        await untilShown(agent, session, OWN_CALL.command);
        await untilSignal(agent, session, permission);
        await pressOnDialog(session, 'Escape', goneOf(permission));
      }
    }
    await untilRecorded(session, marker, agent.eventually);

    expect(await staysOpen(task, PATIENCE.keyWithoutEffect)).toBe(true);
  },
  PATIENCE.longContractTest,
);

it(
  "159 — A background task's dialog queued behind the session's own: the own hook's interrupt reply stops the own turn and leaves the task's dialog, which the person's Yes then answers (the task's PostToolUse)",
  async () => {
    const agent = await askingAgent();
    const { session, task } = await taskBesideOwnTurn(agent, 'asking');
    const own = await nth(agent, 'PermissionRequest', 'own');
    const pre = await taskPre(agent);
    task.answer({});
    await untilSignal(agent, session, ownQueued, { position: 1, total: 2 });

    own.answer(DENY_AND_INTERRUPT);
    await untilRecorded(session, interruptionForToolUse, agent.eventually);
    const left = await untilSignal(agent, session, taskOwner);
    await pressOnPermission(agent, session, 'Enter');
    const ran = await ended(agent, pre);

    expect(left).toContain(TASK_CALL.command);
    expect(ran.payload).toMatchObject({
      hook_event_name: 'PostToolUse',
      agent_id: task.payload.agent_id,
    });
  },
  PATIENCE.longContractTest,
);

it(
  "159 — While a background task's dialog shows and the session's own turn runs: Ctrl+C changes nothing; one Esc answers the task's dialog (its PostToolBatch, the call denied) and the own turn goes on to its answer, with no marker",
  async () => {
    const agent = await askingAgent();
    const { session, task } = await taskBesideOwnTurn(agent, 'busy');
    const held = await agent.waitFor('the held answer', agent.api.heldRequest());
    const pre = await taskPre(agent);
    task.answer({});
    await untilSignal(agent, session, taskOwner);

    await session.press('C-c');
    const changedByCtrlC = await cameTrue(
      async () =>
        !shows(await session.screen(), taskOwner) ||
        received(agent, 'PostToolBatch', 'task').length > 0 ||
        recordedIn(session, interruption).length > 0,
      PATIENCE.keyWithoutEffect,
    );
    await pressOnPermission(agent, session, 'Escape');
    const batch = await nth(agent, 'PostToolBatch', 'task');
    held.release();
    const turnEnd = await nth(agent, 'Stop', 'own');

    expect(changedByCtrlC).toBe(false);
    expect(batch.payload).toMatchObject({
      tool_calls: [
        expect.objectContaining({
          tool_use_id: pre.payload.tool_use_id,
          tool_response: expect.stringMatching(DENIED_IN_TERMINAL),
        }),
      ],
    });
    expect(turnEnd.payload.last_assistant_message).toBe('Main done.');
    expect(recordedIn(session, interruption)).toEqual([]);
  },
  PATIENCE.longContractTest,
);

it(
  "160 — The terminal queues dialogs in the order shown: the session's own dialog first, then a task's let go behind it (\"2 of 2\"); the own allowed by its hook, the task's shows and the person's Yes answers it",
  async () => {
    const agent = await askingAgent();
    const { session, task } = await taskBesideOwnTurn(agent, 'asking');
    const own = await nth(agent, 'PermissionRequest', 'own');
    const pre = await taskPre(agent);
    await untilShown(agent, session, OWN_CALL.command);

    task.answer({});
    const queued = await untilSignal(agent, session, ownQueued, { position: 1, total: 2 });
    own.answer(ALLOW);
    const next = await untilSignal(agent, session, taskQueued, { position: 2, total: 2 });
    await pressOnPermission(agent, session, 'Enter');
    const ran = await ended(agent, pre);

    expect(queued).toContain(OWN_CALL.command);
    expect(shows(queued, taskOwner)).toBe(false);
    expect(next).toContain(TASK_CALL.command);
    expect(ran.payload).toMatchObject({ agent_id: task.payload.agent_id });
  },
  PATIENCE.longContractTest,
);

it(
  "160 — The terminal queues dialogs in the order shown: a task's let go first, then the session's own behind it; the person's Yes answers the task's, then the own's dialog shows",
  async () => {
    const agent = await askingAgent();
    const { session, task } = await taskBesideOwnTurn(agent, 'busy-then-asking');
    const held = await agent.waitFor('the held answer', agent.api.heldRequest());
    const pre = await taskPre(agent);
    task.answer({});
    await untilSignal(agent, session, taskOwner);

    held.release();
    const own = await nth(agent, 'PermissionRequest', 'own');
    const queued = await untilSignal(agent, session, taskQueued, { position: 1, total: 2 });
    await pressOnDialog(session, 'Enter', goneOf(taskOwner));
    const ran = await ended(agent, pre);
    const next = await untilShown(agent, session, OWN_CALL.command);
    own.answer(ALLOW);
    await nth(agent, 'Stop', 'own');

    expect(queued).toContain(TASK_CALL.command);
    expect(ran.payload).toMatchObject({ agent_id: task.payload.agent_id });
    expect(shows(next, permission)).toBe(true);
  },
  PATIENCE.longContractTest,
);

it(
  "160 — Two background tasks' asks let go one after the other: the terminal queues both in the order shown, the first let go in front; each Yes runs that task's call, its PostToolUse with its own agent_id",
  async () => {
    const agent = await askingAgent();
    agent.hooks.hold('PermissionRequest');
    agent.api.script(
      turn(taskStarted(TASK), taskStarted(SECOND_TASK, 'Second file')),
      turn('Started both.'),
      turn('Noted.'),
      turn('Noted again.'),
    );
    scriptTask(agent, toolUse('Bash', TASK_CALL));
    scriptTask(agent, toolUse('Bash', SECOND_TASK_CALL), SECOND_TASK, turn('Made too.'));
    const session = await startedSession(agent);
    await submitPrompt(agent, session, 'start two tasks');
    const firstAsk = await nth(agent, 'PermissionRequest', 'task', 1);
    const secondAsk = await nth(agent, 'PermissionRequest', 'task', 2);
    const firstCommand = (firstAsk.payload.tool_input as { command: string }).command;
    const secondCommand = (secondAsk.payload.tool_input as { command: string }).command;

    // Let go in the same instant, the two show in either order: the queue follows the order shown.
    firstAsk.answer({});
    await untilShown(agent, session, firstCommand);
    secondAsk.answer({});
    const queued = await untilSignal(agent, session, taskQueued, { position: 1, total: 2 });
    await pressOnDialog(session, 'Enter', (screen) => !screen?.includes(firstCommand));
    const firstRan = await nth(agent, 'PostToolUse', 'task', 1);
    await untilShown(agent, session, secondCommand);
    await pressOnPermission(agent, session, 'Enter');
    const secondRan = await nth(agent, 'PostToolUse', 'task', 2);

    expect(firstAsk.payload.agent_id).not.toBe(secondAsk.payload.agent_id);
    expect(queued).toContain(firstCommand);
    expect(queued).not.toContain(secondCommand);
    expect(firstRan.payload).toMatchObject({
      agent_id: firstAsk.payload.agent_id,
      tool_input: { command: firstCommand },
    });
    expect(secondRan.payload).toMatchObject({
      agent_id: secondAsk.payload.agent_id,
      tool_input: { command: secondCommand },
    });
  },
  PATIENCE.longContractTest,
);

/** A session whose turn started a task that calls the server's form tool, its Elicitation held. */
async function taskEliciting() {
  const agent = await askingAgent({
    permissions: { allow: ['mcp__elicit'] },
    runner: { mcpServers: elicitServerOf },
  });
  agent.hooks.hold('Elicitation');
  agent.api.script(turn(taskStarted(TASK)), turn('Started.'), turn('Noted.'));
  scriptTask(agent, toolUse(ROOF_TOOL, {}), TASK, turn('Formed.'));
  const session = await startedSession(agent);
  await agent.eventually(() => expect(serverListed(agent.root)).toBe(true));
  await submitPrompt(agent, session, 'start a task');
  const asked = await agent.hook('Elicitation');
  const pre = await taskPre(agent, ROOF_TOOL);
  await nth(agent, 'Stop', 'own');
  return { agent, session, asked, pre };
}

it(
  "161 — A background task's MCP form: its call's PreToolUse and PostToolUse carry the task's agent_id, its Elicitation and ElicitationResult carry none (nor a tool_use_id; the turn's prompt_id); held, nothing of it shows once the session's turn is over (while the turn runs, its spinner names the hook running); let go, the form shows, and the person's accept reaches the server",
  async () => {
    const { agent, session, asked, pre } = await taskEliciting();
    // The session's own turn draws its spinner, which names any hook running, the task's too, until it is over.
    await agent.eventually(async () => {
      const screen = await session.screen();
      expect(screen).toContain('Started.');
      expect(shows(screen, hookRunning, { event: 'Elicitation' })).toBe(false);
    });

    const shownWhileHeld = await cameTrue(async () => {
      const screen = await session.screen();
      return shows(screen, form) || shows(screen, hookRunning, { event: 'Elicitation' });
    }, PATIENCE.heldAskNotification);
    asked.answer({});
    await untilSignal(agent, session, form);
    await acceptFlat(session);
    const result = await agent.hook('ElicitationResult');
    const ran = await ended(agent, pre);

    expect(pre.payload).toMatchObject({
      agent_id: expect.any(String),
      agent_type: 'general-purpose',
      mcp_server: { name: 'elicit' },
    });
    for (const hook of [asked, result]) {
      expect(hook.payload).not.toHaveProperty('agent_id');
      expect(hook.payload).not.toHaveProperty('agent_type');
      expect(hook.payload).not.toHaveProperty('tool_use_id');
      expect(hook.payload.prompt_id).toBe(pre.payload.prompt_id);
    }
    expect(asked.payload).toMatchObject({ mcp_server_name: 'elicit', mode: 'form' });
    expect(shownWhileHeld).toBe(false);
    expect(result.payload).toMatchObject({ action: 'accept', content: { roof: 'flat' } });
    expect(ran.payload).toMatchObject({
      hook_event_name: 'PostToolUse',
      agent_id: pre.payload.agent_id,
      tool_use_id: pre.payload.tool_use_id,
    });
    expect(elicitAnswers(agent.root)).toEqual([{ action: 'accept', content: { roof: 'flat' } }]);
  },
  PATIENCE.longContractTest,
);

it(
  "161 — A background task's MCP form held: the hook's accept with content reaches the server, and the task's call ends (its PostToolUse)",
  async () => {
    const { agent, asked, pre } = await taskEliciting();

    asked.answer(elicitationReply('accept', { roof: 'pitched' }));
    const ran = await ended(agent, pre);

    expect(ran.payload).toMatchObject({
      hook_event_name: 'PostToolUse',
      agent_id: pre.payload.agent_id,
    });
    expect(elicitAnswers(agent.root)).toEqual([{ action: 'accept', content: { roof: 'pitched' } }]);
  },
  PATIENCE.longContractTest,
);

it.each([
  ['AskUserQuestion', ONE_QUESTION],
  ['ExitPlanMode', {}],
] as const)(
  "161 — A subagent's %s fails as not available inside subagents: no PreToolUse, no PermissionRequest; the task's PostToolBatch and its next request carry the error",
  async (tool, input) => {
    const agent = await askingAgent();
    agent.hooks.hold('PermissionRequest');
    agent.api.script(turn(taskStarted(TASK)), turn('Started.'), turn('Noted.'));
    scriptTask(agent, toolUse(tool, input), TASK, turn('Gave up.'));
    const session = await startedSession(agent);
    await submitPrompt(agent, session, 'start a task');

    const batch = await nth(agent, 'PostToolBatch', 'task');
    await nth(agent, 'SubagentStop', 'task');
    const unavailable = `${tool} is not available inside subagents`;
    // The task's conversation is told by its first message, as the scripted
    // API tells it: the session's own later requests may quote the task too.
    const tasksLast = agent.api
      .requests()
      .filter((request) => request.kind === 'conversation')
      .findLast((request) =>
        JSON.stringify((request.body as { messages?: readonly unknown[] }).messages?.[0]).includes(
          TASK,
        ),
      );

    expect(batch.payload).toMatchObject({
      tool_calls: [
        expect.objectContaining({
          tool_name: tool,
          tool_response: expect.stringContaining(unavailable),
        }),
      ],
    });
    expect(received(agent, 'PermissionRequest')).toEqual([]);
    expect(received(agent, 'PreToolUse', 'task')).toEqual([]);
    expect(JSON.stringify(tasksLast?.body)).toContain(unavailable);
  },
  PATIENCE.longContractTest,
);

it(
  "161 — SIGTERM to the agent with a background task's hook held: the agent closes the hook",
  async () => {
    const agent = await askingAgent();
    const { session, ask } = await taskAsking(agent);

    const closing = closedWithin(ask, PATIENCE.agentStep);
    await agent.end(session, 'SIGTERM');

    expect(await closing).toBe(true);
  },
  PATIENCE.longContractTest,
);

it.each([
  ['held', false],
  ['let go and shown', true],
] as const)(
  "161 — The person stops background agents (ctrl+x ctrl+k twice) with a task's ask %s: its hook closed or its dialog gone, no hook of the task's, no SubagentStop; the session's next turn, started by itself, ends with a Stop whose background_tasks no longer lists the task",
  async (_case, letGo) => {
    const agent = await askingAgent();
    const { session, ask } = await taskAsking(agent);
    let shownBefore = '';
    if (letGo) {
      ask.answer({});
      shownBefore = await untilSignal(agent, session, taskOwner);
    }
    const closing = closedWithin(ask, PATIENCE.agentStep);
    const from = agent.hooks.received.length;

    await session.press('C-x', 'C-k');
    await untilSignal(agent, session, stopAgentsHint);
    await session.press('C-x', 'C-k');
    // The agent's own turn is what the row holds, not the words it begins with: they changed
    // from a sentence to a task-notification block between releases.
    await nth(agent, 'UserPromptSubmit', 'own', 2);
    const turnEnd = await nth(agent, 'Stop', 'own', 2);
    const after = agent.hooks.received.slice(from);

    expect(turnEnd.payload).toMatchObject({ background_tasks: [] });
    expect(after.filter((hook) => hook.payload.agent_id !== undefined)).toEqual([]);
    expect(received(agent, 'SubagentStop')).toEqual([]);
    if (letGo) {
      expect(shows(shownBefore, permission)).toBe(true);
      expect(shows(await session.screen(), permission)).toBe(false);
    } else expect(await closing).toBe(true);
  },
  PATIENCE.longContractTest,
);
