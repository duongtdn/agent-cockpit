import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { CHANNEL_PATH } from '../../src/server/driver.ts';
import type { ChannelCall, ChannelSettled } from '../../src/shared/channel.ts';
import { type CockpitError, isCockpitError } from '../../src/shared/cockpit-error.ts';
import type { Session } from '../../src/shared/session.ts';
import { HOUSE } from '../support/channel-client.ts';
import { cameTrue } from '../support/eventually.ts';
import { heldTurn, toolUse, turn } from '../support/fake-api/index.ts';
import { holdRequests } from '../support/hooks/held-requests.ts';
import { PATIENCE } from '../support/patience.ts';
import { agentWill, turnEnded } from './asks-harness.ts';
import {
  type ContractCockpit,
  type ContractCockpitOptions,
  type HookPayload,
  SAID_KEY,
  startContractCockpit,
} from './cockpit-harness.ts';
import { toolResultsGiven } from './harness.ts';

/**
 * The cockpit's half of the channel: a cockpit declaring a channel, whose
 * driver configures the agent's MCP client with the launch's token, and
 * the core serving it on its agent-facing listener. A notice told, a
 * request offered and answered, its answer reaching the model; a request
 * outliving the agent's tool timeout; interrupt and end over one; a denied
 * channel reported on the session; a background task's request. The
 * agent's half is `channel.test.ts`'s.
 */

const SUMMARY = { summary: 'Two floors, four rooms.' };
const ANSWER = { approved: true, note: 'Fine.' };
const TASK = 'Ask the app for a review through its channel.';

/** A cockpit with the channel, what its app was told, and the full names of its tools. */
interface ChannelCockpit {
  readonly cockpit: ContractCockpit;
  /** Every call told to `on`, of either message. */
  readonly calls: ChannelCall[];
  /** Every settlement told to `follow`'s settled. */
  readonly settled: ChannelSettled[];
  /** Every listing of the session, in order. */
  readonly listings: Session[];
  /** Each settlement and each state of the session, in the order they were told: `settled` or the state. */
  readonly order: string[];
  /** A message's tool as the agent names it: `mcp__<app>__<message>`. */
  tool(message: keyof typeof HOUSE): string;
}

async function channelCockpit(options: ContractCockpitOptions = {}): Promise<ChannelCockpit> {
  const cockpit = await startContractCockpit({ channel: HOUSE, ...options });
  const calls: ChannelCall[] = [];
  const settled: ChannelSettled[] = [];
  const listings: Session[] = [];
  const order: string[] = [];
  cockpit.channel.on('publishModel', (call) => void calls.push(call));
  cockpit.channel.on('awaitReview', (call) => void calls.push(call));
  cockpit.channel.follow(
    'awaitReview',
    () => {},
    (each) => {
      settled.push(each);
      order.push('settled');
    },
  );
  cockpit.cockpit.sessions.follow((list) => {
    const session = list.find((each) => each.key === SAID_KEY);
    if (session === undefined) return;
    if (listings.at(-1)?.state !== session.state) order.push(session.state);
    listings.push(session);
  });
  return {
    cockpit,
    calls,
    settled,
    listings,
    order,
    tool: (message) => `mcp__${cockpit.name}__${message}`,
  };
}

/**
 * Whether the model was told of the tool in a request to the API: the agent
 * lists its MCP servers' tools as deferred ones, by name, once connected.
 */
function offered(cockpit: ContractCockpit, tool: string): boolean {
  return cockpit.api
    .requests()
    .some(
      (request) => request.kind === 'conversation' && JSON.stringify(request.body).includes(tool),
    );
}

/**
 * Runs a first turn, then more while the model was not offered the
 * channel's tools: the agent connects to its MCP servers beside its first
 * turn, and a call of a tool not listed yet would find none.
 */
async function ready(channel: ChannelCockpit): Promise<void> {
  const { cockpit } = channel;
  cockpit.api.script(turn('Hello.'));
  await cockpit.say('hi');
  await turnEnded(cockpit, 'Hello.');
  const deadline = Date.now() + PATIENCE.agentStep;
  for (let round = 1; !offered(cockpit, channel.tool('awaitReview')); round++) {
    if (Date.now() > deadline) throw new Error("The model was never offered the channel's tools.");
    cockpit.api.script(turn(`Ready ${round}.`));
    await cockpit.send(SAID_KEY, `ready ${round}?`);
    await turnEnded(cockpit, `Ready ${round}.`);
  }
}

/** Has the model call `awaitReview`, then answer `after`; waits until the session waits on the request. */
async function requested(channel: ChannelCockpit, after = 'Reviewed.'): Promise<ChannelCall> {
  const { cockpit } = channel;
  cockpit.api.script(turn(toolUse(channel.tool('awaitReview'), SUMMARY)), turn(after));
  await cockpit.send(SAID_KEY, 'ask for a review');
  await cockpit.sessionIn(SAID_KEY, 'waiting');
  return agentWill(cockpit, () => {
    const request = channel.calls.find((call) => call.message === 'awaitReview');
    if (request === undefined) throw new Error('Waited for a channel call; none came.');
    return request;
  });
}

/** The text of every tool result the model was given so far. */
function toolResultTexts(cockpit: ContractCockpit): string[] {
  return toolResultsGiven(cockpit.api).map(({ text }) => text);
}

/**
 * Has the model start a background task whose first answer calls
 * `awaitReview`; the task's call held until the session's own turn ended,
 * so that the session is `idle` beneath the request; gives the request.
 */
async function taskRequested(channel: ChannelCockpit): Promise<ChannelCall> {
  const { cockpit } = channel;
  cockpit.api.scriptConversation(
    TASK,
    heldTurn(turn(toolUse(channel.tool('awaitReview'), SUMMARY))),
    turn('Task done.'),
  );
  cockpit.api.script(
    turn(
      toolUse('Agent', {
        description: 'Review',
        prompt: TASK,
        subagent_type: 'general-purpose',
        run_in_background: true,
      }),
    ),
    turn('Started a task.'),
    turn('Noted.'),
  );
  await cockpit.send(SAID_KEY, 'start a task');
  await turnEnded(cockpit, 'Started a task.');
  (await cockpit.api.heldRequest()).release();
  await cockpit.sessionIn(SAID_KEY, 'waiting');
  return agentWill(cockpit, () => {
    const call = channel.calls.find((each) => each.task !== undefined);
    if (call === undefined) throw new Error("Waited for the task's channel call.");
    return call;
  });
}

async function refusalOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
}

function listsARequest(session: Session | undefined): boolean {
  return session?.state === 'waiting' && session.pending.some((each) => each.kind === 'request');
}

it(
  "172 — A notice: channel.on is told it with the session's key and the parsed input; the model is given `Delivered to the app.`; the session never waits on it",
  async () => {
    const channel = await channelCockpit();
    const { cockpit } = channel;
    await ready(channel);
    const statesBefore = cockpit.states(SAID_KEY).length;
    cockpit.api.script(
      turn(toolUse(channel.tool('publishModel'), { rooms: [{ name: 'Hall' }] })),
      turn('Published.'),
    );

    await cockpit.send(SAID_KEY, 'publish the model');
    await turnEnded(cockpit, 'Published.');

    expect(channel.calls).toEqual([
      expect.objectContaining({
        message: 'publishModel',
        kind: 'notice',
        input: { rooms: [{ name: 'Hall' }], floors: 1 },
        session: { key: SAID_KEY },
      }),
    ]);
    expect(toolResultTexts(cockpit)).toContain('Delivered to the app.');
    expect(cockpit.states(SAID_KEY).slice(statesBefore)).not.toContain('waiting');
  },
  PATIENCE.longContractTest,
);

it(
  '173 — A request answered by channel.respond: the session waits on it; an answer that does not fit is refused invalid-answer, the request still listed; the answer that fits reaches the model as the tool result; busy, then idle',
  async () => {
    const channel = await channelCockpit();
    const { cockpit } = channel;
    await ready(channel);
    const request = await requested(channel);
    expect(cockpit.cockpit.sessions.list().find((each) => each.key === SAID_KEY)).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'request', id: request.id }],
    });
    const statesBefore = cockpit.states(SAID_KEY).length;

    const refused = await refusalOf(
      cockpit.channel.respond(request.id, { approved: 'yes' } as never),
    );
    expect(isCockpitError(refused, 'invalid-answer')).toBe(true);
    expect(
      listsARequest(cockpit.cockpit.sessions.list().find((each) => each.key === SAID_KEY)),
    ).toBe(true);

    await cockpit.channel.respond(request.id, ANSWER);
    await turnEnded(cockpit, 'Reviewed.');

    expect(toolResultTexts(cockpit)).toContain(JSON.stringify(ANSWER));
    expect(cockpit.states(SAID_KEY).slice(statesBefore)).toEqual(['busy', 'idle']);
  },
  PATIENCE.longContractTest,
);

it(
  "174 — A request outliving the agent's tool timeout: with MCP_TOOL_TIMEOUT small, the request is held past twice it with nothing settling it and no PostToolUseFailure, then answered, the answer reaching the model",
  async () => {
    const channel = await channelCockpit({
      shim: { variables: { MCP_TOOL_TIMEOUT: String(PATIENCE.toolTimeoutOutlived / 2) } },
    });
    const { cockpit } = channel;
    await ready(channel);
    const request = await requested(channel);

    const cut = await cameTrue(
      () =>
        channel.settled.length > 0 ||
        cockpit.hooksRead.some(
          (hook) => (hook.body as HookPayload).hook_event_name === 'PostToolUseFailure',
        ),
      PATIENCE.toolTimeoutOutlived,
    );
    expect(cut).toBe(false);

    await cockpit.channel.respond(request.id, ANSWER);
    await turnEnded(cockpit, 'Reviewed.');
    expect(toolResultTexts(cockpit)).toContain(JSON.stringify(ANSWER));
  },
  PATIENCE.longContractTest,
);

it(
  '175 — Interrupt over a request: one Esc; the request settled `cancelled`, told to follow’s settled; interrupted, idle; a later answer refused already-settled `cancelled`',
  async () => {
    const channel = await channelCockpit();
    const { cockpit } = channel;
    await ready(channel);
    const request = await requested(channel);
    const keysBefore = cockpit.keysSent().length;

    const interrupted = await cockpit.interrupt(SAID_KEY);

    expect(interrupted).toEqual({ action: 'interrupted', state: 'idle' });
    expect(
      cockpit
        .keysSent()
        .slice(keysBefore)
        .map((write) => write.at(-1)),
    ).toEqual(['Escape']);
    expect(channel.settled).toEqual([expect.objectContaining({ id: request.id, by: 'cancelled' })]);
    const refused = await refusalOf(cockpit.channel.respond(request.id, ANSWER));
    expect((refused as CockpitError<'already-settled'>).by).toBe('cancelled');
  },
  PATIENCE.longContractTest,
);

it(
  "176 — End while a channel call blocks: the session's own request (one Esc first, the request `cancelled` before `ended`); a background task's request (settled `cancelled` as the end begins, the agent's call sent again never taken, no request listed once the end began, the task among the tasks stopped)",
  async () => {
    const own = await channelCockpit();
    await ready(own);
    const ownRequest = await requested(own);
    const keysBefore = own.cockpit.keysSent().length;

    const ownEnded = await own.cockpit.end(SAID_KEY);

    expect(ownEnded).toMatchObject({ action: 'ended' });
    expect(
      own.cockpit
        .keysSent()
        .slice(keysBefore)
        .map((write) => write.at(-1)),
    ).toEqual(['Escape']);
    expect(own.settled).toEqual([expect.objectContaining({ id: ownRequest.id, by: 'cancelled' })]);
    expect(own.order.indexOf('settled')).toBeLessThan(own.order.lastIndexOf('ended'));

    const tasks = await channelCockpit();
    const { cockpit } = tasks;
    await ready(tasks);
    const taskRequest = await taskRequested(tasks);
    const listedBefore = tasks.listings.length;

    const ended = await cockpit.end(SAID_KEY);

    expect(tasks.settled).toEqual([
      expect.objectContaining({ id: taskRequest.id, by: 'cancelled' }),
    ]);
    expect(tasks.order.indexOf('settled')).toBeLessThan(tasks.order.lastIndexOf('ended'));
    expect(tasks.calls.filter((call) => call.message === 'awaitReview')).toHaveLength(1);
    expect(tasks.listings.slice(listedBefore).filter(listsARequest)).toEqual([]);
    expect(ended).toMatchObject({
      action: 'ended',
      stoppedTasks: [expect.objectContaining({ id: taskRequest.task?.id })],
    });
  },
  PATIENCE.longContractTest * 2,
);

it.each([
  [
    'the person’s deny of the server',
    'user',
    (name: string) => ({ permissions: { deny: [`mcp__${name}`] } }),
    (name: string) => `permissions.deny "mcp__${name}"`,
    'all',
  ],
  [
    'deniedMcpServers by name in the project’s settings',
    'project',
    (name: string) => ({ deniedMcpServers: [{ serverName: name }] }),
    (name: string) => `deniedMcpServers {"serverName":"${name}"}`,
    'all',
  ],
  [
    'the person’s deny of one message',
    'user',
    (name: string) => ({ permissions: { deny: [`mcp__${name}__publishModel`] } }),
    (name: string) => `permissions.deny "mcp__${name}__publishModel"`,
    ['publishModel'],
  ],
] as const)(
  '177 — A denied channel reported: %s, with its source, file, rule and messages; the session otherwise works',
  async (_title, source, settingsOf, ruleOf, messages) => {
    const channel = await channelCockpit();
    const { cockpit } = channel;
    const file =
      source === 'user'
        ? join(cockpit.configFolder, 'settings.json')
        : join(cockpit.workFolder, '.claude', 'settings.json');
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify(settingsOf(cockpit.name)));
    cockpit.api.script(turn('Hello.'));

    await cockpit.say('hi');
    const idle = await turnEnded(cockpit, 'Hello.');

    expect('channelDenied' in idle ? idle.channelDenied : undefined).toEqual([
      { source, file, rule: ruleOf(cockpit.name), messages },
    ]);
    if (messages === 'all') return;
    const request = await requested(channel);
    await cockpit.channel.respond(request.id, ANSWER);
    await turnEnded(cockpit, 'Reviewed.');
  },
  PATIENCE.longContractTest,
);

it(
  "178 — A background task's request: offered with its task; the idle session waits on it, an interrupt finds nothing to interrupt and leaves it waiting; answered, the task's PostToolUse, the session idle again",
  async () => {
    const channel = await channelCockpit();
    const { cockpit } = channel;
    await ready(channel);
    const statesBefore = cockpit.states(SAID_KEY).length;
    const request = await taskRequested(channel);
    expect(request.task).toEqual({ id: expect.any(String), type: 'general-purpose' });
    expect(cockpit.states(SAID_KEY).slice(statesBefore)).toEqual(['busy', 'idle', 'waiting']);

    const interrupted = await cockpit.interrupt(SAID_KEY);
    expect(interrupted).toMatchObject({ action: 'nothing-to-interrupt' });
    expect(cockpit.cockpit.sessions.list().find((each) => each.key === SAID_KEY)?.state).toBe(
      'waiting',
    );

    await cockpit.channel.respond(request.id, ANSWER);
    await agentWill(cockpit, () =>
      expect(
        cockpit.hooksRead.some((hook) => {
          const body = hook.body as HookPayload;
          return (
            body.hook_event_name === 'PostToolUse' &&
            body.tool_name === channel.tool('awaitReview') &&
            body.agent_id === request.task?.id
          );
        }),
      ).toBe(true),
    );
    await agentWill(cockpit, () =>
      expect(cockpit.states(SAID_KEY).slice(statesBefore, statesBefore + 4)).toEqual([
        'busy',
        'idle',
        'waiting',
        'idle',
      ]),
    );
  },
  PATIENCE.longContractTest,
);

/**
 * Runs `publish now` in a cockpit whose first reply calls the channel, the
 * agent's first request sent before it listed the channel (the request
 * names none of the channel's tools): the case of row 179. Which comes
 * first is the agent's own timing: it connects the channel's server as it
 * submits the launch prompt, and on a slower machine it lists the channel
 * first (`pnpm check:ci`, CI's runner: each of three tries on 2.1.341). The
 * channel's requests are held until the first request reached the API, as
 * a slow network would hold them, so that the case is met on any machine.
 *
 * @throws Error when the first request named the channel's tools all the same.
 */
async function firstReplyBeforeTheChannel(): Promise<{
  channel: ChannelCockpit;
  later: unknown[];
}> {
  const channel = await channelCockpit();
  const { cockpit } = channel;
  const publish = channel.tool('publishModel');
  cockpit.api.script(turn(toolUse(publish, { rooms: [{ name: 'Hall' }] })), turn('Published.'));
  const stopHolding = holdRequests(CHANNEL_PATH, () => true, cockpit.api.conversationRequest(1));
  onTestFinished(stopHolding);

  await cockpit.say('publish now');
  await turnEnded(cockpit, 'Published.');

  const [first, ...later] = cockpit.api
    .requests()
    .filter((request) => request.kind === 'conversation')
    .map((request) => request.body);
  if (JSON.stringify(first).includes(publish)) {
    throw new Error('The agent listed the channel before its first request, the channel held.');
  }
  return { channel, later };
}

it(
  "179 — A channel call in the first reply to a run's prompt, the first request naming none of the channel's tools: the call is held until the channel is listed, then told to channel.on with the session's key, the model given `Delivered to the app.`",
  async () => {
    const { channel, later } = await firstReplyBeforeTheChannel();
    const { cockpit } = channel;

    expect(channel.calls).toEqual([
      expect.objectContaining({
        message: 'publishModel',
        kind: 'notice',
        input: { rooms: [{ name: 'Hall' }], floors: 1 },
        session: { key: SAID_KEY },
      }),
    ]);
    expect(toolResultTexts(cockpit)).toContain('Delivered to the app.');
    expect(later.some((body) => JSON.stringify(body).includes(channel.tool('publishModel')))).toBe(
      true,
    );
  },
  PATIENCE.longContractTest,
);
