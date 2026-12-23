import { afterEach, beforeEach, expect, vi } from 'vitest';
import {
  type Caller,
  type ChannelAssignment,
  type ChannelCall,
  type ChannelPresence,
  type ChannelServer,
  type ChannelServerOptions,
  type ChannelSettlement,
  createChannelServer,
  type ServedCaller,
} from '../../src/channel-server/index.ts';
import { callRefOf } from '../../src/shared/call-ref.ts';
import { CLOCK_START, QUEST, recordingSinks, type Told } from './channel-client.ts';
import {
  type InMemoryExchange,
  type InMemoryRequest,
  resultFrameOf,
  sendInMemory,
} from './channel-in-memory.ts';
import { handed } from './channel-loop.ts';
import {
  createSecrets,
  noteDigests,
  type Secrets,
  stopNotingDigests,
  watchConsole,
} from './secrets.ts';

/**
 * The channel's runtime as a cockpit whose agents are across a network gives
 * it its callers: the real runtime on a declaration with an assignment loop,
 * every timer and the clock faked, each request made in memory. What the
 * runtime asks of a caller (is the request still good, does the token still
 * stand, could it be judged) is answered as the test says.
 */

/** When an agent answers a ping: at once, some milliseconds after it, or never by itself. */
export type PingHabit = 'at-once' | 'never' | number;

/** A ping the agent was sent on a call's stream. */
export interface SentPing {
  readonly id: string | number;
  /** The JSON-RPC id of the call whose stream carried it. */
  readonly rpcId: string | number;
  readonly at: number;
}

/** A request of an agent's, and what the runtime knows its sender by. */
export interface RemoteExchange extends InMemoryExchange {
  readonly rpcId: string | number;
  /** The caller its request was admitted as; `undefined` for one refused, or still being looked up. */
  readonly caller: () => ServedCaller | undefined;
}

/** How a call is sent, beside its tool and its arguments. */
export interface SendOptions extends InMemoryRequest {
  readonly rpcId?: string | number;
  readonly meta?: Record<string, unknown>;
  readonly bodyHeld?: boolean;
  /** Whom `authenticate` says this request is from, in place of the agent. */
  readonly as?: Caller | Promise<Caller>;
  /** Whether the body goes as the test wrote it, with no mark in it. */
  readonly exact?: boolean;
}

/** An agent of the test's: one connection, one token, and how it behaves. */
export interface RemoteAgent {
  readonly token: string;
  readonly connection: string;
  /** Whether its requests may still be served, read by the runtime when it acts for one. */
  valid: boolean;
  /** What the app answers when it is asked again about the token; it may be a promise the test settles. */
  stands: () => boolean | Promise<boolean>;
  /** What the runtime is told of the token's failures; by default those {@link fail} noted. */
  unjudgedSince: (time: Date) => Promise<{ readonly cause: unknown } | undefined>;
  /** When it answers the ping of a call. */
  pings: PingHabit | ((rpcId: string | number) => PingHabit);
  /** The times the app was asked again about its token. */
  readonly standsAsked: number[];
  /** Every ping it was sent, in order. */
  readonly pinged: SentPing[];
  /** Notes that the app's function failed for its token, now. */
  fail(cause?: unknown): void;
  /** The lookups of its token fail from now on, or work again. */
  lookupsFail(failing: boolean): void;
  /**
   * Sends any JSON-RPC message and waits for nothing: for two requests in one
   * step, and for one sent while the timers run.
   */
  post(message: Record<string, unknown>, options?: SendOptions): RemoteExchange;
  /** Sends any JSON-RPC message, and waits for what follows at once. */
  send(message: Record<string, unknown>, options?: SendOptions): Promise<RemoteExchange>;
  /** Calls a tool. */
  call(
    tool: string,
    args?: Record<string, unknown>,
    options?: SendOptions,
  ): Promise<RemoteExchange>;
  /** Calls the waiting tool. */
  wait(options?: SendOptions): Promise<RemoteExchange>;
  /** Makes the declared request `ask`. */
  ask(options?: SendOptions): Promise<RemoteExchange>;
  /** Returns a `check`. */
  returns(id: string, options?: SendOptions): Promise<RemoteExchange>;
  /** Cancels a call, as an Esc does. */
  cancel(rpcId: string | number, options?: SendOptions): Promise<RemoteExchange>;
  /** Answers a ping by hand. */
  answer(id: string | number, options?: SendOptions): Promise<RemoteExchange>;
}

/** The runtime, its agents and all it told. */
export interface RemoteChannel {
  readonly server: ChannelServer;
  readonly told: Told[];
  readonly failures: unknown[];
  readonly secrets: Secrets;
  /** Called inside each sink, after the record was noted. */
  onTold: ((sink: Told[0], record: unknown) => void) | undefined;
  /** A new agent, on a connection of the name given. */
  agent(connection: string): RemoteAgent;
  /**
   * Hands a `check` whose code is its label, and waits for what follows at once.
   *
   * @returns What the runtime answered, once it did.
   */
  assign(connection: string, label: string): Promise<ChannelAssignment>;
  /** What was told since a point of {@link told}, a line each: see {@link factsOf}. */
  factsSince(from: number): string[];
}

const T0 = CLOCK_START;
const served: { readonly world: RemoteChannel; readonly answers: InMemoryExchange[] }[] = [];
let consoleLines: (readonly unknown[])[] = [];

/**
 * Prepares a file's tests of such a runtime: the clock and the timers faked
 * before each, and after each, every runtime closed and the search made that
 * no token, header, body, session id or digest showed anywhere.
 */
export function useRemoteChannels(): void {
  beforeEach(() => {
    vi.useFakeTimers({ now: T0 });
    noteDigests();
    consoleLines = watchConsole();
  });
  afterEach(() => {
    const found = served.flatMap(({ world, answers }) =>
      world.secrets.foundIn({
        // The arguments and the `_meta` as received are the runtime's own to its cockpit,
        // which makes the app's records without them.
        records: world.told.map(([, record]) => {
          const { arguments: _args, meta: _meta, ...rest } = record as Record<string, unknown>;
          return rest;
        }),
        errors: world.failures,
        answers,
        console: consoleLines,
      }),
    );
    for (const { world } of served.splice(0)) world.server.close();
    vi.restoreAllMocks();
    vi.useRealTimers();
    stopNotingDigests();
    expect(found).toEqual([]);
  });
}

/**
 * Lets everything that waits on no time happen.
 *
 * @param turns - How many turns of the loop it is given: more than any of it takes.
 */
export async function settle(turns = 8): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await vi.advanceTimersByTimeAsync(0);
}

/** Lets some time pass, the timers run as it does. */
export async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
}

/** The server stands still for some time: the clock moves, no timer runs. */
export function standStill(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

/** How long it is since the test's start, as the times noted are. */
export const since = (at: number): number => at - T0;

/**
 * Creates the runtime on `QUEST`, with callers the test's agents are.
 *
 * @param overrides - Its options: `gate`, `body`, `remote`, `ownerOf`, or any of those today's tests give.
 */
export function remoteChannel(overrides: Partial<ChannelServerOptions> = {}): RemoteChannel {
  const told: Told[] = [];
  const failures: unknown[] = [];
  const answers: InMemoryExchange[] = [];
  const secrets = createSecrets();
  const agents = new Map<string, () => Caller | Promise<Caller>>();
  let next: Caller | Promise<Caller> | undefined;
  let rpcIds = 0;
  const recording = recordingSinks(told);
  const sinks = Object.fromEntries(
    Object.entries(recording).map(([sink, note]) => [
      sink,
      (record: never) => {
        note(record);
        world.onTold?.(sink as Told[0], record);
      },
    ]),
  ) as unknown as ChannelServerOptions['sinks'];
  const server = createChannelServer({
    declaration: QUEST,
    serverInfo: { name: 'quest', version: '0.0.0' },
    authenticate: (token) => {
      const given = next;
      next = undefined;
      return given ?? agents.get(token)?.();
    },
    sinks,
    reportFailure: (cause) => failures.push(cause),
    callRefOf,
    ...overrides,
  });

  function agent(connection: string): RemoteAgent {
    const token = secrets.token();
    const failed: { readonly at: number; readonly cause: unknown }[] = [];
    let failing = false;
    let admitted: ServedCaller | undefined;
    const self: RemoteAgent = {
      token,
      connection,
      valid: true,
      stands: () => true,
      unjudgedSince: async (time) => failed.findLast(({ at }) => at >= time.getTime()),
      pings: 'at-once',
      standsAsked: [],
      pinged: [],
      fail: (cause = new Error('The database is away.')) => {
        failed.push({ at: Date.now(), cause });
      },
      lookupsFail: (now) => {
        failing = now;
      },
      post(message, options = {}) {
        const { rpcId, as, bodyHeld, meta: _meta, exact, onEvent, ...request } = options;
        admitted = undefined;
        next = as;
        const id = rpcId ?? (message.id as string | number | undefined) ?? 0;
        const exchange = sendInMemory(
          server.handle,
          token,
          exact === true ? message : marked(message, secrets),
          bodyHeld,
          {
            ...request,
            headers: { 'x-marked': secrets.header(), ...request.headers },
            onEvent: (event) => {
              heard(event, id);
              onEvent?.(event);
            },
          },
        );
        next = undefined;
        answers.push(exchange);
        const caller = admitted;
        return Object.defineProperties(exchange, {
          rpcId: { value: id },
          caller: { value: () => caller },
        }) as RemoteExchange;
      },
      async send(message, options) {
        const exchange = self.post(message, options);
        await settle();
        return exchange;
      },
      call(tool, args = {}, options = {}) {
        rpcIds += 1;
        const id = options.rpcId ?? rpcIds;
        const params = {
          name: tool,
          arguments: args,
          ...(options.meta === undefined ? {} : { _meta: options.meta }),
        };
        return self.send(
          { jsonrpc: '2.0', id, method: 'tools/call', params },
          { ...options, rpcId: id },
        );
      },
      wait: (options) => self.call('next_assignment', {}, options),
      ask: (options) => self.call('ask', { question: 'Which?' }, options),
      returns: (id, options) =>
        self.call('return_check', { assignment: id, result: { passed: true } }, options),
      cancel: (rpcId, options) =>
        self.send(
          { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: rpcId } },
          options,
        ),
      answer: (id, options) => self.send(pong(id), options),
    };
    /** Sees the pings among a call's events, and answers each as the agent does. */
    function heard(event: unknown, rpcId: string | number): void {
      const { method, id } = event as { method?: unknown; id?: string | number };
      if (method !== 'ping' || id === undefined) return;
      self.pinged.push({ id, rpcId, at: Date.now() });
      const habit = typeof self.pings === 'function' ? self.pings(rpcId) : self.pings;
      if (habit === 'never') return;
      // A request of its own, once the step that wrote the ping is over.
      if (habit === 'at-once') process.nextTick(() => self.post(pong(id)));
      else setTimeout(() => self.post(pong(id)), habit);
    }
    agents.set(token, () => {
      const caller = {
        connection,
        valid: () => self.valid,
        stands: async () => {
          self.standsAsked.push(Date.now());
          if (!failing) return self.stands();
          const cause = new Error('The database is away.');
          self.fail(cause);
          throw cause;
        },
        unjudgedSince: (time: Date) => self.unjudgedSince(time),
      };
      admitted = caller;
      return caller;
    });
    return self;
  }

  const world: RemoteChannel = {
    server,
    told,
    failures,
    secrets,
    onTold: undefined,
    agent,
    async assign(connection, label) {
      const assigned = server.assign(connection, 'check', { code: label });
      await settle();
      return handed(await assigned);
    },
    factsSince: (from) => factsOf(told).slice(factsOf(told.slice(0, from)).length),
  };
  served.push({ world, answers });
  return world;
}

/** The answer to a ping. */
const pong = (id: string | number) => ({ jsonrpc: '2.0', id, result: {} });

/** A sender that names no client yet, as `authenticate` gives it: `initialize` makes it one, by `begin`. */
export function newcomer(
  begin: () => { readonly session: string } | { readonly refused: 403; readonly text: string },
  valid: () => boolean = () => true,
): Caller {
  return { valid, stands: async () => true, unjudgedSince: async () => undefined, begin };
}

/** A message with a mark in each member no schema knows: beside `jsonrpc`, in its `params`, its arguments and its `_meta`. */
export function marked(message: Record<string, unknown>, secrets: Secrets): unknown {
  const params = message.params as Record<string, unknown> | undefined;
  const isCall = message.method === 'tools/call' && params !== undefined;
  return {
    ...message,
    marked: secrets.body(),
    ...(params === undefined
      ? {}
      : {
          params: {
            ...params,
            marked: secrets.body(),
            ...(isCall
              ? {
                  arguments: { ...(params.arguments as object), marked: secrets.body() },
                  _meta: { ...(params._meta as object | undefined), marked: secrets.body() },
                }
              : {}),
          },
        }),
  };
}

/**
 * What the sinks were told, a line each, in order: `queued b 1 @c2`,
 * `taken b @c2`, `lost a @c1`, `waiting @c2`, `opened ask @c1`,
 * `cancelled ask @c1`, `notice say @c1`, `refused say @c1`. An assignment
 * is named by its `code`. The calls of the loop's tools are left out, and
 * a presence told again in the same state, as a silence that moves tells it.
 */
export function factsOf(told: readonly Told[]): string[] {
  const states = new Map<string, string>();
  return told.flatMap(([sink, record]) => {
    const { connection } = record as { connection: string };
    switch (sink) {
      case 'loopCalled':
        return [];
      case 'presenceChanged': {
        const { state } = record as ChannelPresence;
        if (states.get(connection) === state) return [];
        states.set(connection, state);
        return [`${state} @${connection}`];
      }
      case 'requestOpened':
        return [`opened ${(record as ChannelCall).message} @${connection}`];
      case 'requestSettled': {
        const { by, message } = record as ChannelSettlement;
        return [`${by} ${message} @${connection}`];
      }
      case 'notice':
        return [`notice ${(record as ChannelCall).message} @${connection}`];
      case 'callRefused':
        return [`refused ${(record as ChannelCall).message} @${connection}`];
      default: {
        const { state, place, input } = record as ChannelAssignment;
        const label = (input as { code: string }).code;
        return [
          [state, label, ...(place === undefined ? [] : [place]), `@${connection}`].join(' '),
        ];
      }
    }
  });
}

/** What a call was answered with, as the agent reads it; `undefined` while it is held, or once it ended with nothing. */
export function answerTo(exchange: InMemoryExchange): unknown {
  return (resultFrameOf(exchange) as { result?: unknown } | undefined)?.result;
}

/** Whether a call is held open. */
export function isHeld(exchange: InMemoryExchange): boolean {
  return exchange.status === 200 && !exchange.ended && !exchange.destroyed;
}

/** The pings written on a call's stream, each with the time since the test's start. */
export function pingsOn(
  exchange: InMemoryExchange,
): { readonly id: string; readonly at: number }[] {
  return exchange.events.flatMap(({ at, message }) => {
    const { method, id } = message as { method?: unknown; id?: string };
    return method === 'ping' && id !== undefined ? [{ id, at: since(at) }] : [];
  });
}

/** How a test gives the place of the connection `old` to `new`: the text the older is told, and what becomes of its work. */
export type Succession = Parameters<ChannelServer['succeed']>[2];

/** An older agent and a newer one: the newer's first waiting call is given the older's place. */
export interface TwoAgents extends RemoteChannel {
  readonly old: RemoteAgent;
  readonly newer: RemoteAgent;
}

/**
 * The runtime with two agents of one place, on the connections `old` and
 * `new`: its gate gives the place over at the first waiting call of `new`.
 *
 * @param how - What `succeed` is given.
 * @param overrides - The runtime's other options.
 */
export function twoAgents(
  how: Succession,
  overrides: Partial<ChannelServerOptions> = {},
): TwoAgents {
  let given = false;
  const world = remoteChannel({
    gate: ({ connection, tool }) => {
      if (tool !== 'next' || connection !== 'new' || given) return undefined;
      given = true;
      world.server.succeed('old', 'new', how);
      return undefined;
    },
    ...overrides,
  });
  return Object.assign(world, { old: world.agent('old'), newer: world.agent('new') });
}
