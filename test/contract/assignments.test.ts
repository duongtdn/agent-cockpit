import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { assignment, defineChannel, request } from '../../src/channel/index.ts';
import type { Cockpit } from '../../src/server/index.ts';
import type {
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelSettled,
} from '../../src/shared/channel.ts';
import type { Session } from '../../src/shared/session.ts';
import {
  type FollowedActivity,
  type FollowedEvent,
  followedActivity,
  historyThrough,
} from '../support/activity-events.ts';
import { LOOP_TEXT } from '../support/channel-loop.ts';
import { heldTurn, toolUse, turn } from '../support/fake-api/index.ts';
import { PATIENCE } from '../support/patience.ts';
import { findTranscript } from '../support/transcript-files.ts';
import { agentWill, turnEnded } from './asks-harness.ts';
import { type ContractCockpit, SAID_KEY, startContractCockpit } from './cockpit-harness.ts';
import { type GivenToolResult, toolResultsGiven } from './harness.ts';

/**
 * The assignment loop on the pinned agent: work the app hands the agent
 * through `channel.assign`, taken by the agent's own call of
 * `next_assignment` and returned through `return_check`. The model is
 * scripted; a reply that names an assignment's id is scripted inside the
 * follower's handler told `taken`, which runs before the waiting call's
 * result leaves the cockpit, so that the agent's next request to the API
 * always finds its reply.
 */

/** The rows' declaration: one assignment, and a request the agent makes within one. */
const CHECKS = defineChannel({
  check: assignment({
    description: 'Check whether a claim holds.',
    input: z.object({ question: z.string() }),
    output: z.object({ passed: z.boolean(), note: z.string() }),
  }),
  say: request({
    description: 'Say something to the person and wait for their reply.',
    input: z.object({ text: z.string() }),
    output: z.object({ reply: z.string() }),
  }),
});

type Check = ChannelAssignment<'check', { question: string }, { passed: boolean; note: string }>;

/** The tools the agent is offered for {@link CHECKS}. */
type LoopTool = 'next_assignment' | 'return_check' | 'fail_assignment' | 'say';

const TARGET = { key: SAID_KEY };
const FITS = { passed: true, note: 'It holds.' };

/** A cockpit with {@link CHECKS}, and what its app was told of the loop. */
interface LoopCockpit {
  readonly cockpit: ContractCockpit;
  /** The channel of the cockpit there is now: the new one after a restart. */
  channel(): Cockpit<typeof CHECKS>['channel'];
  /** Every record told to the follower of `check`, in order. */
  readonly assignments: Check[];
  /** Every presence told, in order. */
  readonly presences: ChannelPresence[];
  /** Every request `say` told to `on`. */
  readonly calls: ChannelCall[];
  /** Every settlement of a request `say`. */
  readonly settled: ChannelSettled[];
  /**
   * What was told, in the order it was told, in one list: `<state> <id>` for
   * an assignment's record, `presence <state>`, and `session <state>` at
   * each change of the session's state.
   */
  readonly order: string[];
  /** The key's activity, followed from before the launch. */
  readonly activity: FollowedActivity;
  /** A tool of the channel as the agent names it: `mcp__<app>__<tool>`. */
  tool(name: LoopTool): string;
  /** Has the next assignment told `taken` script the model's replies, in the follower's handler. */
  atTaken(script: (taken: Check) => void): void;
  /** Follows the cockpit there is now, as an app's new process does after a restart. */
  follow(): void;
}

async function loopCockpit(): Promise<LoopCockpit> {
  const started = await startContractCockpit({ channel: CHECKS });
  // The suite's helpers read no channel: they take the cockpit as any row's.
  const cockpit = started as unknown as ContractCockpit;
  const assignments: Check[] = [];
  const presences: ChannelPresence[] = [];
  const calls: ChannelCall[] = [];
  const settled: ChannelSettled[] = [];
  const order: string[] = [];
  const scripts: ((taken: Check) => void)[] = [];
  const activity = followedActivity();
  let lastState: string | undefined;
  function follow(): void {
    const channel = started.channel;
    channel.followAssignments('check', (record) => {
      assignments.push(record);
      order.push(`${record.state} ${record.id}`);
      if (record.state === 'taken') scripts.shift()?.(record);
    });
    channel.followPresence((presence) => {
      presences.push(presence);
      order.push(`presence ${presence.state}`);
    });
    channel.on('say', (call) => void calls.push(call));
    channel.follow(
      'say',
      () => {},
      (each) => void settled.push(each),
    );
    cockpit.cockpit.sessions.follow((list) => {
      const session = list.find((each) => each.key === SAID_KEY);
      if (session === undefined || session.state === lastState) return;
      lastState = session.state;
      order.push(`session ${session.state}`);
    });
    cockpit.cockpit.activity.follow(SAID_KEY, activity.onEvent);
  }
  follow();
  return {
    cockpit,
    channel: () => started.channel,
    assignments,
    presences,
    calls,
    settled,
    order,
    activity,
    tool: (name) => `mcp__${cockpit.name}__${name}`,
    atTaken: (script) => void scripts.push(script),
    follow,
  };
}

/** Whether the model was told of a tool in a request to the API. */
function offered(cockpit: ContractCockpit, tool: string): boolean {
  return cockpit.api
    .requests()
    .some((each) => each.kind === 'conversation' && JSON.stringify(each.body).includes(tool));
}

/**
 * Runs a first turn, then more while the model was not offered the loop's
 * tools: the agent connects to its MCP servers beside its first turn.
 */
async function ready(loop: LoopCockpit): Promise<void> {
  const { cockpit } = loop;
  cockpit.api.script(turn('Hello.'));
  await cockpit.say('hi');
  await turnEnded(cockpit, 'Hello.');
  const deadline = Date.now() + PATIENCE.agentStep;
  for (let round = 1; !offered(cockpit, loop.tool('next_assignment')); round++) {
    if (Date.now() > deadline) throw new Error("The model was never offered the loop's tools.");
    cockpit.api.script(turn(`Ready ${round}.`));
    await cockpit.send(SAID_KEY, `ready ${round}?`);
    await turnEnded(cockpit, `Ready ${round}.`);
  }
}

function listed(cockpit: ContractCockpit): Session | undefined {
  return cockpit.cockpit.sessions.list().find((each) => each.key === SAID_KEY);
}

/** Waits until the session lists that its agent waits for work, and nothing else. */
function waitsForWork(loop: LoopCockpit): Promise<Session> {
  return agentWill(loop.cockpit, () => {
    const session = listed(loop.cockpit);
    const pending = session !== undefined && 'pending' in session ? session.pending : [];
    if (
      session?.state !== 'waiting' ||
      JSON.stringify(pending) !== '[{"kind":"next-assignment"}]'
    ) {
      throw new Error(
        `Waited for the session to list next-assignment; it is ${session?.state}, pending ${JSON.stringify(pending)}.`,
      );
    }
    return session;
  });
}

/** Sends a prompt whose scripted reply calls `next_assignment`; waits until the session waits for work. */
async function entersTheLoop(loop: LoopCockpit, prompt = 'work for the app'): Promise<void> {
  loop.cockpit.api.script(turn(toolUse(loop.tool('next_assignment'))));
  await loop.cockpit.send(SAID_KEY, prompt);
  await waitsForWork(loop);
}

/** A reply of the model that returns a result for an assignment. */
function returns(loop: LoopCockpit, id: string, result: unknown) {
  return turn(toolUse(loop.tool('return_check'), { assignment: id, result }));
}

/** A reply of the model that waits for the next assignment. */
function waitsAgain(loop: LoopCockpit) {
  return turn(toolUse(loop.tool('next_assignment')));
}

/** Waits until the follower was told an assignment in a state, and gives that record. */
function told(loop: LoopCockpit, id: string, state: Check['state']): Promise<Check> {
  return agentWill(loop.cockpit, () => {
    const record = loop.assignments.find((each) => each.id === id && each.state === state);
    if (record === undefined) {
      throw new Error(
        `Waited for the assignment ${id} to be told ${state}: ${loop.order.join(', ')}.`,
      );
    }
    return record;
  });
}

/** The states the follower was told for an assignment, in order. */
function statesOf(loop: LoopCockpit, id: string): string[] {
  return loop.assignments.filter((each) => each.id === id).map((each) => each.state);
}

/** What was told between two entries of the order, both left out. */
function between(loop: LoopCockpit, from: string, to: string): string[] {
  const start = loop.order.indexOf(from);
  const end = loop.order.indexOf(to, start + 1);
  if (start === -1 || end === -1) {
    throw new Error(`"${from}" then "${to}" were not both told: ${loop.order.join(', ')}.`);
  }
  return loop.order.slice(start + 1, end);
}

/** The tool results the model was given that are errors. */
function toolErrors(cockpit: ContractCockpit): GivenToolResult[] {
  return toolResultsGiven(cockpit.api).filter((result) => result.isError);
}

/**
 * Whether a tool result the model was given is the cockpit's text: the
 * text alone, or the text then a paragraph of the agent's own, which it
 * adds to an error of a tool the model called without loading it first.
 */
function isTheCockpits(result: GivenToolResult | undefined, text: string): boolean {
  return result !== undefined && (result.text === text || result.text.startsWith(`${text}\n\n`));
}

/** Whether the model was given the cockpit's text as a tool error. */
function givenAsAnError(cockpit: ContractCockpit, text: string): boolean {
  return toolErrors(cockpit).some((result) => isTheCockpits(result, text));
}

/** The entries of the transcript of the session's conversation. */
function transcriptOf(cockpit: ContractCockpit): string[] {
  const path = findTranscript(cockpit.configFolder, cockpit.conversationOf(SAID_KEY));
  return path === undefined ? [] : readFileSync(path, 'utf8').split('\n');
}

/**
 * Waits until the agent recorded the result of the waiting call that handed
 * an assignment: it records a moment behind its hooks, and a cockpit
 * started before then would read a record that ends at the turn before.
 */
function handingRecorded(cockpit: ContractCockpit, id: string): Promise<void> {
  return agentWill(cockpit, () => {
    const recorded = transcriptOf(cockpit).some(
      (line) => line.includes('"tool_result"') && line.includes(id),
    );
    if (!recorded) throw new Error(`The transcript records no result that hands ${id}.`);
  });
}

/** A call of a tool of the loop, as the activity tells it. */
interface LoopCallTold {
  readonly message: unknown;
  readonly kind: unknown;
  readonly input: unknown;
  /** Whether the event carries an id of the channel's: a loop's call has none. */
  readonly hasId: boolean;
  /** How the call ended, as its `tool-finished` told it. */
  readonly outcome: unknown;
  readonly error: unknown;
}

/** The channel calls the live activity told, each with how its call ended. */
function loopCallsTold(events: readonly FollowedEvent[]): LoopCallTold[] {
  return events.flatMap((event) => {
    if (event.type !== 'channel-call') return [];
    const finished = events.find(
      (each) => each.type === 'tool-finished' && each.call === event.call,
    ) as { outcome?: unknown; error?: unknown } | undefined;
    return [
      {
        message: event.message,
        kind: event.kind,
        input: event.input,
        hasId: 'id' in event,
        outcome: finished?.outcome,
        error: finished?.error,
      },
    ];
  });
}

/** Waits until the live activity told the reply that ends the turn: every event before it was told. */
function activityThrough(loop: LoopCockpit, reply: string): Promise<FollowedEvent[]> {
  return agentWill(loop.cockpit, () => {
    const end = loop.activity.events.findIndex(
      (event) => event.type === 'message' && event.text === reply,
    );
    if (end === -1) throw new Error(`The activity told no message "${reply}" yet.`);
    return loop.activity.events.slice(0, end);
  });
}

async function refusalOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
}

it(
  '230 — The assignment loop over ten rounds in one turn: each assignment handed while the session lists next-assignment is taken, returned through return_check and told done with the output as sent; presence waiting then working each round; the session waiting and busy in turn, never idle before the end; no ask; each call of the loop a channel-call of kind assignment, live and in history',
  async () => {
    const ROUNDS = 10;
    const loop = await loopCockpit();
    const { cockpit } = loop;
    const asks: unknown[] = [];
    cockpit.cockpit.asks.follow('*', (ask) => void asks.push(ask));
    await ready(loop);
    const statesBefore = cockpit.states(SAID_KEY).length;
    const presencesBefore = loop.presences.length;
    const outputs = Array.from({ length: ROUNDS }, (_, round) => ({
      passed: round % 2 === 0,
      note: `Round ${round + 1}.`,
    }));
    const handed: Check[] = [];

    await entersTheLoop(loop);
    for (const [round, output] of outputs.entries()) {
      await waitsForWork(loop);
      loop.atTaken((taken) =>
        cockpit.api.script(
          returns(loop, taken.id, output),
          round === ROUNDS - 1 ? turn('Done.') : waitsAgain(loop),
        ),
      );
      const taken = await loop.channel().assign(TARGET, 'check', {
        question: `Does claim ${round + 1} hold?`,
      });
      handed.push(taken);
      await told(loop, taken.id, 'done');
    }
    await turnEnded(cockpit, 'Done.');
    const live = loopCallsTold(await activityThrough(loop, 'Done.'));

    expect(handed.map((each) => each.state)).toEqual(Array(ROUNDS).fill('taken'));
    expect(loop.assignments).toEqual(
      handed.flatMap((taken, round) => [
        taken,
        expect.objectContaining({ id: taken.id, state: 'done', output: outputs[round] }),
      ]),
    );
    const lastDone = loop.order.lastIndexOf(`done ${handed.at(-1)?.id}`);
    expect(
      loop.order
        .slice(0, lastDone)
        .filter((each) => each.startsWith('presence '))
        .slice(presencesBefore)
        .filter((each, index, all) => each !== all[index - 1]),
    ).toEqual(
      Array.from({ length: ROUNDS }, () => ['presence waiting', 'presence working']).flat(),
    );
    expect(cockpit.states(SAID_KEY).slice(statesBefore)).toEqual([
      'busy',
      ...Array.from({ length: ROUNDS }, () => ['waiting', 'busy']).flat(),
      'idle',
    ]);
    expect(asks).toEqual([]);
    const expected = handed.flatMap((taken, round) => [
      { message: 'next_assignment', kind: 'assignment', input: {} },
      {
        message: 'return_check',
        kind: 'assignment',
        input: { assignment: taken.id, result: outputs[round] },
      },
    ]);
    expect(live).toEqual(
      expected.map((call) => ({ ...call, hasId: false, outcome: 'done', error: undefined })),
    );
    const history = await agentWill(cockpit, async () => {
      const items = await historyThrough(cockpit.cockpit.activity, SAID_KEY);
      const read = items.filter((item) => item.type === 'channel-call');
      if (read.length < expected.length) {
        throw new Error(`History holds ${read.length} channel calls of ${expected.length}.`);
      }
      return read;
    });
    expect(history.map(({ message, kind, input }) => ({ message, kind, input }))).toEqual(expected);
  },
  PATIENCE.longContractTest,
);

it(
  '231 — A result that does not fit is corrected in the turn: the model is given a tool error naming the field under result, nothing is told between taken and done, the result that fits settles it done, and the activity tells the first call ended failed with that text',
  async () => {
    const loop = await loopCockpit();
    const { cockpit } = loop;
    await ready(loop);
    await entersTheLoop(loop);
    loop.atTaken((taken) =>
      cockpit.api.script(
        returns(loop, taken.id, { passed: 'yes', note: 'It holds.' }),
        returns(loop, taken.id, FITS),
        turn('Done.'),
      ),
    );

    const taken = await loop.channel().assign(TARGET, 'check', { question: 'Does it hold?' });
    await turnEnded(cockpit, 'Done.');
    const live = loopCallsTold(await activityThrough(loop, 'Done.'));

    const [misfit, ...others] = toolErrors(cockpit).filter(
      (result, index, all) =>
        all.findIndex((each) => each.toolUseId === result.toolUseId) === index,
    );
    expect(others).toEqual([]);
    expect(misfit?.text.startsWith('The input does not fit:')).toBe(true);
    expect(misfit?.text).toContain('result.passed');
    expect(statesOf(loop, taken.id)).toEqual(['taken', 'done']);
    expect(loop.assignments.at(-1)).toMatchObject({ id: taken.id, state: 'done', output: FITS });
    const returned = live.filter((call) => call.message === 'return_check');
    expect(returned).toEqual([
      expect.objectContaining({ outcome: 'failed' }),
      expect.objectContaining({ outcome: 'done' }),
    ]);
    expect(isTheCockpits(misfit, String(returned[0]?.error))).toBe(true);
  },
  PATIENCE.longContractTest,
);

it(
  '232 — Cancel while a request is open within an assignment: the request names its assignment and the session waits on it; the cancel resolves cancelled, the follower and the request’s settlement are told cancelled, the model is given the cancellation as the request’s result, an answer is refused already-settled; the agent then waits for work again, and a second cancel has nothing to cancel',
  async () => {
    const loop = await loopCockpit();
    const { cockpit } = loop;
    await ready(loop);
    await entersTheLoop(loop);
    loop.atTaken(() =>
      cockpit.api.script(
        turn(toolUse(loop.tool('say'), { text: 'Shall I go on?' })),
        waitsAgain(loop),
      ),
    );
    const taken = await loop.channel().assign(TARGET, 'check', { question: 'Does it hold?' });
    const asked = await agentWill(cockpit, () => {
      const [call] = loop.calls;
      if (call === undefined) throw new Error('Waited for the request made within the assignment.');
      return call;
    });
    expect(asked).toMatchObject({ message: 'say', kind: 'request', assignment: taken.id });
    await agentWill(cockpit, () =>
      expect(listed(cockpit)).toMatchObject({
        state: 'waiting',
        pending: [{ kind: 'request', id: asked.id }],
      }),
    );

    const cancelled = await loop.channel().cancel(taken.id);

    expect(cancelled).toEqual({ action: 'cancelled', state: 'cancelled' });
    expect(statesOf(loop, taken.id)).toEqual(['taken', 'cancelled']);
    await agentWill(cockpit, () =>
      expect(loop.settled).toEqual([expect.objectContaining({ id: asked.id, by: 'cancelled' })]),
    );
    const refused = await refusalOf(loop.channel().respond(asked.id, { reply: 'Yes.' }));
    expect(refused).toMatchObject({ code: 'already-settled', by: 'cancelled' });
    await waitsForWork(loop);
    expect(
      toolResultsGiven(cockpit.api).some((result) =>
        isTheCockpits(result, LOOP_TEXT.cancelled(taken.id)),
      ),
    ).toBe(true);
    expect(await loop.channel().cancel(taken.id)).toEqual({
      action: 'nothing-to-cancel',
      state: 'cancelled',
    });
  },
  PATIENCE.longContractTest,
);

it(
  '233 — An interrupt while the agent waits for work: a send is refused wrong-state naming next-assignment; the interrupt presses one Esc and leaves the session idle, the agent absent, an assignment refused agent-absent; a prompt sent then puts the agent back in the loop, and an assignment is taken',
  async () => {
    const loop = await loopCockpit();
    const { cockpit } = loop;
    await ready(loop);
    await entersTheLoop(loop);

    const unsent = await refusalOf(cockpit.send(SAID_KEY, 'one more thing'));
    expect(unsent).toMatchObject({
      code: 'wrong-state',
      state: 'waiting',
      pending: [{ kind: 'next-assignment' }],
    });
    const keysBefore = cockpit.keysSent().length;

    const interrupted = await cockpit.interrupt(SAID_KEY);

    expect(interrupted).toEqual({ action: 'interrupted', state: 'idle' });
    expect(
      cockpit
        .keysSent()
        .slice(keysBefore)
        .map((write) => write.at(-1)),
    ).toEqual(['Escape']);
    await agentWill(cockpit, () =>
      expect(loop.presences.at(-1)).toMatchObject({ state: 'absent' }),
    );
    const unhanded = await refusalOf(
      loop.channel().assign(TARGET, 'check', { question: 'Is anyone there?' }),
    );
    expect(unhanded).toMatchObject({ code: 'agent-absent', target: TARGET });

    await entersTheLoop(loop, 'work for the app again');
    // The model goes on once it is handed work: its replies end the turn the row leaves behind.
    loop.atTaken((taken) => cockpit.api.script(returns(loop, taken.id, FITS), turn('Done.')));
    const taken = await loop.channel().assign(TARGET, 'check', { question: 'Does it hold?' });
    expect(taken.state).toBe('taken');
    await turnEnded(cockpit, 'Done.');
  },
  PATIENCE.longContractTest,
);

it(
  '234 — A restart of the app’s server with one assignment taken and one queued: the session is listed busy, waiting on nothing; the result the model then returns for the earlier assignment is answered “no longer yours”; its next waiting call is held by the new cockpit, which hands it an assignment, taken and told done',
  async () => {
    const loop = await loopCockpit();
    const { cockpit } = loop;
    await ready(loop);
    await entersTheLoop(loop);
    loop.atTaken((taken) =>
      cockpit.api.script(heldTurn(returns(loop, taken.id, FITS)), waitsAgain(loop)),
    );
    const before = await loop.channel().assign(TARGET, 'check', { question: 'Does A hold?' });
    const held = await cockpit.api.heldRequest();
    const queued = await loop.channel().assign(TARGET, 'check', { question: 'Does B hold?' });
    expect([before.state, queued.state]).toEqual(['taken', 'queued']);
    await handingRecorded(cockpit, before.id);

    await cockpit.restart();
    loop.follow();
    const toldBefore = loop.assignments.length;

    expect(listed(cockpit)).toMatchObject({ state: 'busy' });
    expect(listed(cockpit)).not.toHaveProperty('pending');
    held.release();
    await waitsForWork(loop);
    expect(givenAsAnError(cockpit, LOOP_TEXT.notYoursHoldingNone(before.id))).toBe(true);
    loop.atTaken((taken) => cockpit.api.script(returns(loop, taken.id, FITS), turn('Done.')));
    const after = await loop.channel().assign(TARGET, 'check', { question: 'Does C hold?' });
    await turnEnded(cockpit, 'Done.');

    expect(after.state).toBe('taken');
    expect(loop.assignments.slice(toldBefore)).toEqual([
      after,
      expect.objectContaining({ id: after.id, state: 'done', output: FITS }),
    ]);
  },
  PATIENCE.longContractTest,
);

it(
  '235 — A waiting call while an assignment is held is refused, and the loop goes on: the model is told which assignment it holds and how to return it; the session and the presence never wait meanwhile; the assignment queued behind, at place 1, is handed at once by the waiting call that follows the result; the activity tells the refused call, ended failed',
  async () => {
    const loop = await loopCockpit();
    const { cockpit } = loop;
    await ready(loop);
    await entersTheLoop(loop);
    loop.atTaken((taken) =>
      cockpit.api.script(waitsAgain(loop), returns(loop, taken.id, FITS), waitsAgain(loop)),
    );
    loop.atTaken((taken) => cockpit.api.script(returns(loop, taken.id, FITS), turn('Done.')));

    const first = await loop.channel().assign(TARGET, 'check', { question: 'Does A hold?' });
    const second = await loop.channel().assign(TARGET, 'check', { question: 'Does B hold?' });
    await turnEnded(cockpit, 'Done.');
    const live = loopCallsTold(await activityThrough(loop, 'Done.'));

    expect(first.state).toBe('taken');
    expect(second).toMatchObject({ state: 'queued', place: 1 });
    const refusal = LOOP_TEXT.holds(first.id, 'check');
    expect(givenAsAnError(cockpit, refusal)).toBe(true);
    const waits = (entries: string[]) =>
      entries.filter((each) => each === 'session waiting' || each === 'presence waiting');
    expect(waits(between(loop, `taken ${first.id}`, `done ${first.id}`))).toEqual([]);
    expect(waits(between(loop, `done ${first.id}`, `taken ${second.id}`))).toEqual([]);
    expect(statesOf(loop, first.id)).toEqual(['taken', 'done']);
    expect(statesOf(loop, second.id)).toEqual(['queued', 'taken', 'done']);
    expect(live.map(({ message, outcome }) => [message, outcome])).toEqual([
      ['next_assignment', 'done'],
      ['next_assignment', 'failed'],
      ['return_check', 'done'],
      ['next_assignment', 'done'],
      ['return_check', 'done'],
    ]);
    expect(live[1]).toMatchObject({ kind: 'assignment', hasId: false, error: refusal });
  },
  PATIENCE.longContractTest,
);
