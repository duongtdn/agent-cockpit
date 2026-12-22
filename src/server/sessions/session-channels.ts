/**
 * The app's channel in the cockpit's sessions: the runtime, given the
 * sessions' `authenticate` and sinks, and what each record becomes — the
 * session's state, the public events of `cockpit.channel` and of the
 * wire's follower, and the records the activity listing will read.
 *
 * @packageDocumentation
 */

import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Channel } from '../../channel/index.js';
import {
  type ChannelCall as CallRecord,
  type ChannelCallOrigin,
  type ChannelRefusal,
  type ChannelServer,
  type ChannelSettlement,
  type ChannelSinks,
  createChannelServer,
} from '../../channel-server/index.js';
import type { AskingTask } from '../../shared/ask.js';
import type { ChannelCall, ChannelRequest, ChannelSettled } from '../../shared/channel.js';
import { checkMessageName } from '../../shared/channel-shape.js';
import { CockpitError } from '../../shared/cockpit-error.js';
import { deepFrozen } from '../../shared/deep-frozen.js';
import type { FollowedChannel } from '../http/handler.js';
import { requestIdOf } from './request-ids.js';
import type { Sessions, SessionsChannel } from './sessions.js';

/** How many settlements the snapshot keeps, as the runtime keeps them to refuse a late answer. */
const SETTLED_KEPT = 1_000;

/** What the core's channel is made with. */
export interface SessionChannelsOptions {
  /** The app's declaration, checked already. */
  readonly declaration: Channel;
  /** What `initialize` tells the agent of the server: the app's name, the package's version. */
  readonly serverInfo: { readonly name: string; readonly version: string };
  /** Where each launch's agent calls it: the agent-facing listener's URL and its channel's path. */
  readonly url: string;
  /** Reads the agent's own id of a call from its `_meta`: the driver's. */
  readonly callRefOf: (meta: Readonly<Record<string, unknown>>) => string | undefined;
  /** Told what failed while the runtime served. */
  readonly reportFailure: (cause: unknown) => void;
  /** The time now; the platform's clock by default. */
  readonly clock?: () => Date;
  /** The interval of a request's progress; the runtime's own by default. */
  readonly progressIntervalMs?: number;
}

/**
 * A record of the channel's, one per runtime record, with where it came
 * from: what the activity listing reads, live and in history alike (`ref`
 * is the agent's own id of the call, which its transcript and its tool
 * hooks carry).
 */
export type ChannelRecord =
  | ({ readonly type: 'call' } & RecordPlace & CallRecord)
  | ({ readonly type: 'refused' } & RecordPlace & ChannelRefusal)
  | ({ readonly type: 'settled' } & RecordPlace & ChannelSettlement);

/** Where a record came from. */
interface RecordPlace {
  /** The session's key; none for a connection no session has now. */
  readonly key?: string;
  /** The background task that called; none for the session's own call. */
  readonly task?: AskingTask;
  /** The agent's own id of the call; none when it carries none. */
  readonly ref?: string;
}

/** The sessions as the channel reads them. */
export type ChannelSessions = Pick<
  Sessions,
  'connectionOf' | 'requestOpened' | 'requestSettled' | 'keyOfConnection' | 'channelLaunchOf'
>;

/** The core's channel: the runtime, the members `cockpit.channel` gives, the wire's follower, the records. */
export interface SessionChannels extends SessionsChannel, FollowedChannel {
  /** `cockpit.channel.on`: see `ChannelMembers`. */
  on(message: string, handler: (call: ChannelCall) => void): () => void;
  /** `cockpit.channel.follow`: see `ChannelMembers`. */
  follow(
    message: string,
    handler: (request: ChannelRequest) => void,
    settled?: (settled: ChannelSettled) => void,
  ): () => void;
  /** `cockpit.channel.respond`: see `ChannelMembers`. */
  respond(id: string, output: unknown): Promise<void>;
  /** Serves one HTTP request of an agent's MCP client: the listener hands it the channel's path. */
  handle(request: IncomingMessage, response: ServerResponse): void;
  /** The sinks the runtime tells: each record made the session's state, the events and a record. */
  readonly sinks: ChannelSinks;
  /** Gives the sessions it reads: until then no token is taken and no request listed. */
  bind(sessions: ChannelSessions): void;
  /**
   * Tells each record, never public.
   *
   * @returns A function that stops telling them.
   */
  records(listener: (record: ChannelRecord) => void): () => void;
  /** Closes the runtime: open streams ended with no event, nobody told, every later answer refused. */
  close(): void;
}

/** A follower of a request message. */
interface Follower {
  readonly message: string;
  readonly handler: (request: ChannelRequest) => void;
  readonly settled: ((settled: ChannelSettled) => void) | undefined;
}

/**
 * Creates the core's channel.
 *
 * @param options - See {@link SessionChannelsOptions}.
 * @returns The channel, its runtime created, no sessions bound yet.
 */
export function createSessionChannels(options: SessionChannelsOptions): SessionChannels {
  return new CoreChannel(options);
}

class CoreChannel implements SessionChannels {
  // A field: the listener is handed the function itself.
  readonly handle = (request: IncomingMessage, response: ServerResponse): void => {
    this.#runtime.handle(request, response);
  };
  readonly launch: SessionChannels['launch'];
  readonly sinks: ChannelSinks;
  readonly #declaration: Channel;
  readonly #callRefOf: SessionChannelsOptions['callRefOf'];
  readonly #runtime: ChannelServer;
  #sessions: ChannelSessions | undefined;
  /** The public request of each request told opened and not yet settled. */
  readonly #requests = new Map<string, ChannelRequest>();
  /** The agent's own id of the call of each of those requests that carried one. */
  readonly #refs = new Map<string, string>();
  /** The settlements remembered for the snapshot, oldest first. */
  readonly #settled: ChannelSettled[] = [];
  readonly #handlers = new Map<string, Set<(call: ChannelCall) => void>>();
  readonly #followers = new Set<Follower>();
  readonly #watchers = new Set<{
    readonly onCall: (call: ChannelCall) => void;
    readonly onSettled: (settled: ChannelSettled) => void;
  }>();
  readonly #recordListeners = new Set<(record: ChannelRecord) => void>();

  constructor(options: SessionChannelsOptions) {
    this.#declaration = options.declaration;
    this.#callRefOf = options.callRefOf;
    this.launch = {
      server: options.serverInfo.name,
      url: options.url,
      messages: Object.keys(options.declaration),
    };
    this.sinks = {
      notice: (call) => this.#noticed(call),
      requestOpened: (call) => this.#opened(call),
      requestSettled: (settlement) => this.#settledBy(settlement),
      callRefused: (refusal) => this.#refused(refusal),
      // The assignment loop reaches no session yet: nothing follows these.
      assignmentQueued: () => {},
      assignmentTaken: () => {},
      assignmentSettled: () => {},
      presenceChanged: () => {},
    };
    this.#runtime = createChannelServer({
      declaration: options.declaration,
      serverInfo: options.serverInfo,
      authenticate: (token) => this.#sessions?.connectionOf(token),
      sinks: this.sinks,
      reportFailure: options.reportFailure,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      ...(options.progressIntervalMs === undefined
        ? {}
        : { progressIntervalMs: options.progressIntervalMs }),
      idOf: (call) => this.#idOf(call),
    });
  }

  bind(sessions: ChannelSessions): void {
    this.#sessions = sessions;
  }

  closeConnection(connection: string): void {
    this.#runtime.closeConnection(connection);
  }

  on(message: string, handler: (call: ChannelCall) => void): () => void {
    checkMessageName(this.#declaration, message, false);
    // A handler given twice is two subscriptions, each stopped by its own function.
    const subscription = (call: ChannelCall): void => handler(call);
    const handlers = this.#handlers.get(message) ?? new Set();
    handlers.add(subscription);
    this.#handlers.set(message, handlers);
    return () => void handlers.delete(subscription);
  }

  follow(
    message: string,
    handler: (request: ChannelRequest) => void,
    settled?: (settled: ChannelSettled) => void,
  ): () => void {
    checkMessageName(this.#declaration, message, true);
    const follower: Follower = { message, handler, settled };
    for (const request of this.snapshot().pending) {
      if (request.message === message) tell(handler, request);
    }
    this.#followers.add(follower);
    return () => void this.#followers.delete(follower);
  }

  respond(id: string, output: unknown): Promise<void> {
    return this.#runtime.respond(id, output);
  }

  lostAtStart(key: string, id: string, message: string, at: string): boolean {
    const launch = this.#sessions?.channelLaunchOf(key);
    // A session gone meanwhile has no request to settle; a request of the id
    // this process opened, open or settled already, is not lost.
    if (launch === undefined || this.#held(id) || !this.#runtime.lost(id)) return false;
    const settlement: ChannelSettlement = {
      id,
      connection: launch.connection,
      message,
      by: 'lost',
      at,
    };
    this.#tellSettled(settlement, { key });
    return true;
  }

  snapshot(): ReturnType<FollowedChannel['snapshot']> {
    const pending = this.#runtime
      .pending()
      // Read live: in the step a request opens, its session lists it before it is told.
      .map((call) => this.#requests.get(call.id) ?? (this.#publicCall(call) as ChannelRequest));
    return { pending, settled: [...this.#settled] };
  }

  watch(
    onCall: (call: ChannelCall) => void,
    onSettled: (settled: ChannelSettled) => void,
  ): () => void {
    const watcher = { onCall, onSettled };
    this.#watchers.add(watcher);
    return () => void this.#watchers.delete(watcher);
  }

  records(listener: (record: ChannelRecord) => void): () => void {
    const subscription = (record: ChannelRecord): void => listener(record);
    this.#recordListeners.add(subscription);
    return () => void this.#recordListeners.delete(subscription);
  }

  close(): void {
    this.#runtime.close();
  }

  #noticed(call: CallRecord): void {
    const told = this.#publicCall(call);
    this.#record({ type: 'call', ...placeOf(told, this.#callRefOf(call.meta)), ...call });
    this.#tellCall(told);
  }

  /**
   * A request the runtime opened: listed by its session, then told. One its
   * session no longer opens (its launch left `launching` or `live`) is
   * neither: its connection is closed, which settles it.
   */
  #opened(call: CallRecord): void {
    // The followers before the step: one a handler or a sessions listener starts during it is
    // given the request by its own replay of the pending, once.
    const followers = [...this.#followers];
    const ref = this.#callRefOf(call.meta);
    const place = this.#sessions?.requestOpened(call.connection, call.id, ref);
    if (place === undefined) {
      this.closeConnection(call.connection);
      return;
    }
    const told = this.#publicCall(call, place.key, place.task) as ChannelRequest;
    this.#requests.set(call.id, told);
    if (ref !== undefined) this.#refs.set(call.id, ref);
    this.#record({ type: 'call', ...placeOf(told, ref), ...call });
    this.#tellCall(told);
    for (const follower of followers) {
      if (follower.message === call.message && this.#followers.has(follower)) {
        tell(follower.handler, told);
      }
    }
  }

  /** A request settled: dropped from its session's list, then told, remembered for the snapshot. */
  #settledBy(settlement: ChannelSettlement): void {
    this.#sessions?.requestSettled(settlement.connection, settlement.id);
    const opened = this.#requests.get(settlement.id);
    const ref = this.#refs.get(settlement.id);
    this.#requests.delete(settlement.id);
    this.#refs.delete(settlement.id);
    this.#tellSettled(settlement, opened === undefined ? {} : placeOf(opened, ref));
  }

  /** A settlement remembered for the snapshot, recorded, then told to its followers and the watchers. */
  #tellSettled(settlement: ChannelSettlement, place: RecordPlace): void {
    const { id, message, by, at, connection } = settlement;
    const told: ChannelSettled = deepFrozen({
      id,
      message,
      by,
      at,
      connection,
      ...(place.key === undefined ? {} : { session: { key: place.key } }),
    });
    this.#remember(told);
    this.#record({ type: 'settled', ...place, ...settlement });
    for (const follower of [...this.#followers]) {
      if (follower.message === message && follower.settled !== undefined)
        tell(follower.settled, told);
    }
    for (const watcher of [...this.#watchers]) tell(watcher.onSettled, told);
  }

  /**
   * The id of a call: made from its session, its conversation and the
   * agent's own id of the call, so that a later process of the app gives a
   * call pending across its restart the id the app holds; random for a
   * call that carries no id of the agent's, or whose made id is held, open
   * or settled, so that no two requests share one.
   */
  #idOf(call: ChannelCallOrigin): string {
    const ref = this.#callRefOf(call.meta);
    const key = ref === undefined ? undefined : this.#sessions?.keyOfConnection(call.connection);
    const launch = key === undefined ? undefined : this.#sessions?.channelLaunchOf(key);
    if (ref === undefined || key === undefined || launch === undefined) return randomUUID();
    const made = requestIdOf(key, launch.conversationId, ref);
    return this.#held(made) ? randomUUID() : made;
  }

  /** Whether an id is a request's, open or among the settlements kept. */
  #held(id: string): boolean {
    return (
      this.#runtime.pending().some((call) => call.id === id) ||
      this.#settled.some((settled) => settled.id === id)
    );
  }

  /** A call refused for an input that does not fit: the agent's tool error, a record only. */
  #refused(refusal: ChannelRefusal): void {
    const key = this.#sessions?.keyOfConnection(refusal.connection);
    const ref = this.#callRefOf(refusal.meta);
    this.#record({
      type: 'refused',
      ...(key === undefined ? {} : { key }),
      ...(ref === undefined ? {} : { ref }),
      ...refusal,
    });
  }

  /** A call as the public events carry it: its session by its connection now, unless given. */
  #publicCall(
    call: CallRecord,
    key = this.#sessions?.keyOfConnection(call.connection),
    task?: AskingTask,
  ): ChannelCall {
    const { id, message, kind, input, since, connection } = call;
    return deepFrozen({
      id,
      message,
      kind,
      input,
      since,
      connection,
      ...(key === undefined ? {} : { session: { key } }),
      ...(task === undefined ? {} : { task }),
    });
  }

  #tellCall(told: ChannelCall): void {
    for (const handler of [...(this.#handlers.get(told.message) ?? [])]) tell(handler, told);
    for (const watcher of [...this.#watchers]) tell(watcher.onCall, told);
  }

  #remember(told: ChannelSettled): void {
    this.#settled.push(told);
    if (this.#settled.length > SETTLED_KEPT) this.#settled.shift();
  }

  #record(record: ChannelRecord): void {
    const frozen = deepFrozen(record);
    for (const listener of [...this.#recordListeners]) tell(listener, frozen);
  }
}

/** Where a told call came from, as its record carries it. */
function placeOf(told: ChannelCall, ref: string | undefined): RecordPlace {
  return {
    ...(told.session === undefined ? {} : { key: told.session.key }),
    ...(told.task === undefined ? {} : { task: told.task }),
    ...(ref === undefined ? {} : { ref }),
  };
}

/** Calls a handler; what it throws goes to `console.error`, and the others are still told. */
function tell<T>(handler: (value: T) => void, value: T): void {
  try {
    handler(value);
  } catch (thrown) {
    console.error(thrown);
  }
}

/**
 * The channel's members of a cockpit with no channel: every message name
 * refused `TypeError`, every answer `unknown-id`, since no request opens.
 *
 * @returns The members.
 */
export function noChannel(): UntypedChannelMembers {
  return {
    on: (message: string) => {
      checkMessageName(undefined, message, false);
      return () => {};
    },
    follow: (message: string) => {
      checkMessageName(undefined, message, true);
      return () => {};
    },
    respond: async (id: string) => {
      throw new CockpitError('unknown-id', `No channel request has the id ${JSON.stringify(id)}.`, {
        id,
      });
    },
  };
}

/** The channel's members as the core holds them, by name and value: the public types are the cockpit's. */
export type UntypedChannelMembers = Pick<SessionChannels, 'on' | 'follow' | 'respond'>;
