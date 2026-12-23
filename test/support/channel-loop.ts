import { expect, vi } from 'vitest';
import type {
  AssignOutcome,
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelServerOptions,
} from '../../src/channel-server/index.ts';
import {
  CLOCK_START,
  connectionOf,
  END,
  type EventReader,
  QUEST,
  type RpcOptions,
  readEvents,
  rpc,
  type ServedChannel,
  serveChannel,
  TOKEN,
  type Told,
  toldOf,
  toolCall,
} from './channel-client.ts';
import { eventually } from './eventually.ts';

/**
 * The assignment loop's tests: the runtime serving {@link QUEST} on a clock
 * the test sets, and an agent's calls of the loop's tools made by a real
 * HTTP client. No session, no driver.
 */

/**
 * Every text the loop answers the agent with, written out here a second
 * time on purpose: the tests hold the wording the agent reads, to the
 * letter, whatever the module that builds it says.
 */
export const LOOP_TEXT = {
  holds: (id: string, kind: string) =>
    `You hold the assignment ${id}, of kind "${kind}", and have not returned it. Return its result with return_${kind}, or call fail_assignment with a reason if you cannot do it. Then call next_assignment again.`,
  oneAtATime:
    'A call of next_assignment is already open on this connection. Wait for its result: one call at a time.',
  cancelled: (id: string) =>
    `The app cancelled the assignment ${id}. Stop working on it: nothing more is returned for it. Call next_assignment to wait for the next one.`,
  lost: (id: string) =>
    `The assignment ${id} was given up as lost: no call came for it in time. Stop working on it: nothing more is returned for it. Call next_assignment to wait for the next one.`,
  notYoursHoldingNone: (given: string) =>
    `The assignment ${given} is no longer yours: nothing is returned for it. You hold no assignment. Call next_assignment to wait for one.`,
  holdNone: 'You hold no assignment. Call next_assignment to wait for one.',
  notYours: (given: string, id: string, kind: string) =>
    `The assignment ${given} is no longer yours: nothing is returned for it. You hold the assignment ${id}, of kind "${kind}": return its result with return_${kind}, or call fail_assignment with a reason.`,
  otherTool: (id: string, kind: string) =>
    `You hold the assignment ${id}, of kind "${kind}": return it with return_${kind}.`,
  misfit: (...lines: string[]) => ['The input does not fit:', ...lines].join('\n'),
  unwritable: (id: string, kind: string, why: string) =>
    `Your result fits, but the app cannot take it: what its own schema makes of it cannot be written as JSON (${why}). Nothing was returned, and the same result will be refused again. You still hold the assignment ${id}: return another result with return_${kind} only if a different one is also true, else call fail_assignment and give this as the reason.`,
  returned: (id: string) =>
    `Returned to the app as the result of the assignment ${id}. Call next_assignment to wait for the next one.`,
  failed: (id: string) =>
    `The app was told that the assignment ${id} cannot be done. Call next_assignment to wait for the next one.`,
} as const;

/** The time `ms` after the loop's clock starts, as a record carries it. */
export const at = (ms: number) => new Date(CLOCK_START + ms).toISOString();

/** The runtime serving a declaration with assignments, on a clock the test sets. */
export interface ServedLoop extends ServedChannel {
  /** Sets the clock to `ms` after its start; no timer runs. */
  setTime(ms: number): void;
  /** Lets `ms` pass: the clock moved, then the faked timers run (see {@link fakeTimeouts}). */
  pass(ms: number): void;
}

/**
 * Fakes `setTimeout` and `clearTimeout`, the two the grace and the silence
 * limit run on, and nothing the HTTP server or `eventually` need. `fetch`
 * needs one on some versions of Node (22.23) before it uses a connection
 * again, so {@link serveLoop} gives each request a connection of its own.
 * Called before the runtime is served; undone by `vi.useRealTimers()`.
 */
export function fakeTimeouts(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}

/**
 * Serves {@link QUEST} (or the declaration given) with a clock that stands
 * still until the test moves it, so that every time in a record is exact.
 */
export async function serveLoop(
  overrides: Partial<ChannelServerOptions> = {},
): Promise<ServedLoop> {
  let now = CLOCK_START;
  const options = { declaration: QUEST, clock: () => new Date(now), ...overrides };
  const served = await serveChannel(options, 1);
  return {
    ...served,
    setTime(ms) {
      now = CLOCK_START + ms;
    },
    pass(ms) {
      now += ms;
      vi.advanceTimersByTime(ms);
    },
  };
}

/** The presence records told, in order; of one connection when given. */
export function presencesTold(told: readonly Told[], connection?: string): ChannelPresence[] {
  return toldOf<ChannelPresence>(told, 'presenceChanged').filter(
    (presence) => connection === undefined || presence.connection === connection,
  );
}

/** The assignments told settled, in order. */
export function settledTold(told: readonly Told[]): ChannelAssignment[] {
  return toldOf<ChannelAssignment>(told, 'assignmentSettled');
}

/** How a loop call presents itself: its token, and its `_meta`. */
export interface LoopCallOptions extends RpcOptions {
  readonly meta?: Record<string, unknown>;
}

/**
 * The connection a call comes on: the stub `authenticate`'s for its two
 * tokens; any other token is its own connection, for a test that serves
 * with `authenticate: (token) => token` to have more than two.
 */
function connectionOfCall(options: LoopCallOptions): string {
  const token = options.token ?? TOKEN;
  return connectionOf(token) ?? token;
}

/** A waiting call the runtime holds. */
export interface WaitingCall {
  readonly response: Response;
  readonly events: EventReader;
}

/**
 * Calls `next_assignment` and comes back once the runtime holds the call:
 * its connection told `waiting`.
 */
export async function waitForWork(
  served: ServedChannel,
  rpcId: string | number,
  options: LoopCallOptions = {},
): Promise<WaitingCall> {
  const connection = connectionOfCall(options);
  const waits = () =>
    presencesTold(served.told, connection).filter(({ state }) => state === 'waiting').length;
  const before = waits();
  const { meta, ...rpcOptions } = options;
  const response = await rpc(served.base, toolCall(rpcId, 'next_assignment', {}, meta), rpcOptions);
  await eventually(() => expect(waits()).toBe(before + 1));
  return { response, events: readEvents(response) };
}

/**
 * Makes a call that is answered at once and reads its stream to the end.
 *
 * @returns Its result, as the agent reads it: a text, or a tool error.
 */
export async function callTool(
  served: ServedChannel,
  rpcId: string | number,
  name: string,
  args: unknown = {},
  options: LoopCallOptions = {},
): Promise<unknown> {
  const { meta, ...rpcOptions } = options;
  const response = await rpc(served.base, toolCall(rpcId, name, args, meta), rpcOptions);
  const events = await readEvents(response).rest();
  expect(events).toEqual([{ jsonrpc: '2.0', id: rpcId, result: expect.anything() }, END]);
  return (events[0] as { result: unknown }).result;
}

/** A request the runtime holds open. */
export interface OpenedAsk {
  readonly events: EventReader;
  /** Its call, as `requestOpened` was told it. */
  readonly opened: ChannelCall;
}

/**
 * Opens the request `ask` and comes back once it is told opened.
 *
 * @returns Its stream and its record.
 */
export async function openAsk(
  served: ServedChannel,
  rpcId: string | number,
  options: RpcOptions = {},
): Promise<OpenedAsk> {
  const before = toldOf(served.told, 'requestOpened').length;
  const response = await rpc(served.base, toolCall(rpcId, 'ask', { question: 'Which?' }), options);
  await eventually(() => expect(toldOf(served.told, 'requestOpened')).toHaveLength(before + 1));
  const opened = toldOf<ChannelCall>(served.told, 'requestOpened')[before] as ChannelCall;
  return { events: readEvents(response), opened };
}

/** The assignment `assign` gave; fails when it was refused. */
export function handed(outcome: AssignOutcome): ChannelAssignment {
  if (!('assignment' in outcome)) {
    throw new Error(`The assignment was refused: ${JSON.stringify(outcome)}`);
  }
  return outcome.assignment;
}

/** The assignment a waiting call's result carries, as the agent parses it. */
export function assignmentIn(result: unknown): { id: string; kind: string; input: unknown } {
  const [{ text }] = (result as { content: [{ text: string }] }).content;
  return JSON.parse(text) as { id: string; kind: string; input: unknown };
}

/** What an agent holds once it waited and was handed work. */
export interface HeldAssignment {
  /** The assignment, as `assign` gave it: `taken`. */
  readonly assignment: ChannelAssignment;
  readonly id: string;
}

/**
 * Puts a connection in the loop holding an assignment: it waits, the app
 * hands it one, the waiting call's result is read to the end.
 *
 * @param rpcId - The waiting call's JSON-RPC id.
 * @param work - The kind and input handed; a `check` of `{ code: 'x' }` by default.
 */
export async function holdAssignment(
  served: ServedChannel,
  rpcId: string | number,
  options: LoopCallOptions = {},
  work: { readonly kind: string; readonly input: unknown } = {
    kind: 'check',
    input: { code: 'x' },
  },
): Promise<HeldAssignment> {
  const waiting = await waitForWork(served, rpcId, options);
  const assignment = handed(
    await served.server.assign(connectionOfCall(options), work.kind, work.input),
  );
  await waiting.events.rest();
  return { assignment, id: assignment.id };
}

/** Hands a `check` to a connection whose agent is on other work; gives it as queued. */
export async function queueCheck(
  served: ServedChannel,
  code: string,
  connection = 'launch-1',
): Promise<ChannelAssignment> {
  const assignment = handed(await served.server.assign(connection, 'check', { code }));
  expect(assignment.state).toBe('queued');
  return assignment;
}

/**
 * A queued assignment's record without its place: what its later records
 * (taken, or settled from the line) are built on, since only a queued one
 * says where it stands.
 */
export function unplaced(queued: ChannelAssignment): Omit<ChannelAssignment, 'place'> {
  const { place: _place, ...rest } = queued as ChannelAssignment & { place?: number };
  return rest;
}

/**
 * What was told, the calls of the loop's tools left out: every such call is
 * told to a sink of its own (`loopCalled`), which its own tests hold; a
 * test of what a call changed reads the list without them.
 */
export function besidesLoopCalls(told: readonly Told[]): Told[] {
  return told.filter(([sink]) => sink !== 'loopCalled');
}

/** The sinks told from a point on, by name, in order. */
export function sinksTold(told: readonly Told[], from = 0): string[] {
  return told.slice(from).map(([sink]) => sink);
}

/** A result that fits `check`, naming an assignment. */
export function checkResult(assignment: unknown, passed: unknown = true) {
  return { assignment, result: { passed } };
}

/** Whether a value is frozen to its deepest field. */
export function isDeeplyFrozen(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true;
  return Object.isFrozen(value) && Object.values(value).every(isDeeplyFrozen);
}
