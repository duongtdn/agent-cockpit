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
  type ChannelLoopCall,
  type ChannelRefusal,
  type ChannelServer,
  type ChannelServerOptions,
  type ChannelSettlement,
  type ChannelSinks,
  createChannelServer,
  type ChannelPresence as RuntimePresence,
  SETTLEMENTS_KEPT,
} from '../../channel-server/index.js';
import type { AskingTask } from '../../shared/ask.js';
import type {
  CancelResult,
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelRequest,
  ChannelSettled,
  ChannelTarget,
} from '../../shared/channel.js';
import {
  checkAssignmentName,
  checkMessageName,
  loopToolOf,
  toolNamesOf,
} from '../../shared/channel-shape.js';
import { CockpitError } from '../../shared/cockpit-error.js';
import { deepFrozen } from '../../shared/deep-frozen.js';
import { type AssignmentFollowing, createAssignmentFollowing } from '../assignment-following.js';
import type { ChannelWatcher, FollowedChannel } from '../http/handler.js';
import { tellHandler } from '../tell-handler.js';
import { createTellings, type Recipient } from '../tellings.js';
import { requestIdOf } from './request-ids.js';
import type { Sessions, SessionsChannel } from './sessions.js';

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
  /** The assignment loop's limits; the runtime's own for each one left out. */
  readonly assignments?: ChannelServerOptions['assignments'];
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
  | ({ readonly type: 'loop' } & RecordPlace & ChannelLoopCall)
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
  | 'connectionOf'
  | 'requestOpened'
  | 'requestSettled'
  | 'workAwaited'
  | 'workNoLongerAwaited'
  | 'callTaskOf'
  | 'keyOfConnection'
  | 'channelLaunchOf'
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
  /** `cockpit.channel.assign`: see `ServerChannelMembers`. */
  assign(target: ChannelTarget, message: string, input: unknown): Promise<ChannelAssignment>;
  /** `cockpit.channel.cancel`: see `ChannelMembers`. */
  cancel(id: string): Promise<CancelResult>;
  /** `cockpit.channel.presence`: see `ServerChannelMembers`. */
  presence(target: ChannelTarget): ChannelPresence;
  /** `cockpit.channel.followAssignments`: see `ChannelMembers`. */
  followAssignments(message: string, handler: (assignment: ChannelAssignment) => void): () => void;
  /** `cockpit.channel.followPresence`: see `ChannelMembers`. */
  followPresence(handler: (presence: ChannelPresence) => void): () => void;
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

/** Someone told what a message's calls bring: an `on`, a `follow`, or for the wire, of every message. */
interface Follower<Fact> extends Recipient<Fact> {
  readonly message?: string;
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
  /** Told each call: the `on` handlers and the wire's watchers. */
  readonly #callFollowers = new Set<Follower<ChannelCall>>();
  /** Told each request: the `follow` handlers. */
  readonly #requestFollowers = new Set<Follower<ChannelRequest>>();
  /** Told each settlement: the `follow`s given a handler of them, and the wire's watchers. */
  readonly #settlementFollowers = new Set<Follower<ChannelSettled>>();
  /** One order for all the channel tells, the assignments and the presence among it. */
  readonly #tellings = createTellings();
  readonly #following: AssignmentFollowing;
  readonly #recordListeners = new Set<(record: ChannelRecord) => void>();
  readonly #now: () => Date;

  constructor(options: SessionChannelsOptions) {
    this.#declaration = options.declaration;
    this.#callRefOf = options.callRefOf;
    this.launch = {
      server: options.serverInfo.name,
      url: options.url,
      messages: toolNamesOf(options.declaration),
    };
    this.#following = createAssignmentFollowing({
      sessionOf: (connection) => {
        const key = this.#sessions?.keyOfConnection(connection);
        return key === undefined ? undefined : { key };
      },
      open: () => this.#runtime.assignments(),
      tellings: this.#tellings,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
    });
    this.#now = options.clock ?? (() => new Date());
    this.sinks = {
      notice: (call) => this.#noticed(call),
      requestOpened: (call) => this.#opened(call),
      requestSettled: (settlement) => this.#settledBy(settlement),
      callRefused: (refusal) => this.#refused(refusal),
      loopCalled: (call) => this.#loopCalled(call),
      assignmentQueued: this.#following.sinks.assignmentQueued,
      assignmentTaken: this.#following.sinks.assignmentTaken,
      assignmentSettled: this.#following.sinks.assignmentSettled,
      presenceChanged: (presence) => this.#presenceChanged(presence),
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
      ...(options.assignments === undefined ? {} : { assignments: options.assignments }),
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
    return added(this.#callFollowers, { message, handler, stopped: false });
  }

  follow(
    message: string,
    handler: (request: ChannelRequest) => void,
    settled?: (settled: ChannelSettled) => void,
  ): () => void {
    checkMessageName(this.#declaration, message, true);
    const pending = this.#pending().filter((request) => request.message === message);
    const follower: Follower<ChannelRequest> = { message, handler, stopped: false };
    const stops = [added(this.#requestFollowers, follower)];
    if (settled !== undefined) {
      stops.push(added(this.#settlementFollowers, { message, handler: settled, stopped: false }));
    }
    this.#tellings.giveStanding(follower, pending);
    return () => {
      for (const stop of stops) stop();
    };
  }

  respond(id: string, output: unknown): Promise<void> {
    return this.#runtime.respond(id, output);
  }

  async assign(target: ChannelTarget, message: string, input: unknown): Promise<ChannelAssignment> {
    checkTarget(target);
    checkAssignmentName(this.#declaration, message);
    const { key } = target;
    // A key with no session has no connection: its input is still checked first, as any other's.
    const connection = this.#sessions?.channelLaunchOf(key)?.connection ?? NO_CONNECTION;
    const outcome = await this.#runtime.assign(connection, message, input);
    if ('assignment' in outcome) return this.#following.publicAssignment(outcome.assignment);
    const quoted = JSON.stringify(key);
    switch (outcome.refused) {
      case 'invalid-input':
        throw new CockpitError(
          'invalid-input',
          `The input does not fit the assignment ${JSON.stringify(message)}.`,
          { issues: outcome.issues },
        );
      case 'no-agent':
        throw new CockpitError(
          'agent-absent',
          `No agent is in the assignment loop for the key ${quoted}.`,
          { target: { key } },
        );
      case 'line-full':
        throw new CockpitError(
          'line-full',
          `The line of the key ${quoted} holds ${outcome.limit} assignments already.`,
          { target: { key }, limit: outcome.limit },
        );
      case 'unknown-kind':
        // The name was checked against the same declaration: the runtime cannot disagree.
        throw new Error(`The runtime knows no assignment ${JSON.stringify(message)}.`);
    }
  }

  async cancel(id: string): Promise<CancelResult> {
    const outcome = this.#runtime.cancel(id);
    if ('cancelled' in outcome) return { action: 'cancelled', state: 'cancelled' };
    if (outcome.refused === 'already-settled') {
      return { action: 'nothing-to-cancel', state: outcome.state };
    }
    throw unknownAssignment(id);
  }

  presence(target: ChannelTarget): ChannelPresence {
    checkTarget(target);
    const { key } = target;
    const connection = this.#sessions?.channelLaunchOf(key)?.connection;
    if (connection === undefined) return absentOf(key, this.#now());
    return this.#following.publicPresence(this.#runtime.presence(connection));
  }

  followAssignments(message: string, handler: (assignment: ChannelAssignment) => void): () => void {
    checkAssignmentName(this.#declaration, message);
    return this.#following.followAssignments(message, handler);
  }

  followPresence(handler: (presence: ChannelPresence) => void): () => void {
    return this.#following.followPresence(handler);
  }

  isLoopTool(tool: string): boolean {
    return loopToolOf(this.#declaration, tool) !== undefined;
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
    return {
      pending: this.#pending(),
      settled: [...this.#settled],
      ...this.#following.snapshot(),
    };
  }

  watch({ call, settled, assignment, presence }: ChannelWatcher): () => void {
    const stops = [
      added(this.#callFollowers, { handler: call, stopped: false }),
      added(this.#settlementFollowers, { handler: settled, stopped: false }),
      this.#following.watch(assignment, presence),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }

  records(listener: (record: ChannelRecord) => void): () => void {
    const subscription = (record: ChannelRecord): void => listener(record);
    this.#recordListeners.add(subscription);
    return () => void this.#recordListeners.delete(subscription);
  }

  close(): void {
    this.#runtime.close();
  }

  /** The requests pending, as the app is given them, in the order they opened. */
  #pending(): ChannelRequest[] {
    return (
      this.#runtime
        .pending()
        // Read live: in the step a request opens, its session lists it before it is told.
        .map((call) => this.#requests.get(call.id) ?? (this.#publicCall(call) as ChannelRequest))
    );
  }

  #noticed(call: CallRecord): void {
    const told = this.#publicCall(call);
    this.#record({ type: 'call', ...placeOf(told, this.#callRefOf(call.meta)), ...call });
    this.#tellings.tell(followersOf(this.#callFollowers, told), told);
  }

  /**
   * A request the runtime opened: listed by its session, then told. One its
   * session no longer opens (its launch left `launching` or `live`) is
   * neither: its connection is closed, which settles it.
   */
  #opened(call: CallRecord): void {
    // The followers before the step: one a handler or a sessions listener starts during it is
    // given the request by its own replay of the pending, once.
    const followers = followersOf(this.#requestFollowers, call);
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
    // One telling: a handler that settles it has that told once all were told it opened.
    this.#tellings.tell([...followersOf(this.#callFollowers, told), ...followers], told);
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
    this.#tellings.tell(followersOf(this.#settlementFollowers, told), told);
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

  /**
   * A call of a message answered with a tool error, for an input that does
   * not fit or with the news that the assignment its connection held ended:
   * a record only.
   */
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

  /** A call of a tool of the assignment loop, whatever came of it: a record only. */
  #loopCalled(call: ChannelLoopCall): void {
    const key = this.#sessions?.keyOfConnection(call.connection);
    const ref = this.#callRefOf(call.meta);
    const task = ref === undefined ? undefined : this.#sessions?.callTaskOf(call.connection, ref);
    this.#record({
      type: 'loop',
      ...(key === undefined ? {} : { key }),
      ...(task === undefined ? {} : { task }),
      ...(ref === undefined ? {} : { ref }),
      ...call,
    });
  }

  /**
   * A connection's place in the loop changed: its session lists the wait
   * for an assignment, or drops it, before anyone is told, so that a
   * follower of the presence reads the session as the presence says. A
   * waiting call of a session that takes no call any more (its launch left
   * `launching` or `live`) is told, then its connection is closed, which
   * lets the call go.
   */
  #presenceChanged(presence: RuntimePresence): void {
    const { connection } = presence;
    if (presence.state !== 'waiting') {
      this.#sessions?.workNoLongerAwaited(connection);
      this.#following.sinks.presenceChanged(presence);
      return;
    }
    const place = this.#sessions?.workAwaited(connection, this.#callRefOf(presence.meta ?? {}));
    this.#following.sinks.presenceChanged(presence);
    if (place === undefined) this.closeConnection(connection);
  }

  /** A call as the public events carry it: its session by its connection now, unless given. */
  #publicCall(
    call: CallRecord,
    key = this.#sessions?.keyOfConnection(call.connection),
    task?: AskingTask,
  ): ChannelCall {
    const { id, message, kind, input, since, connection, assignment } = call;
    return deepFrozen({
      id,
      message,
      kind,
      input,
      since,
      connection,
      ...(key === undefined ? {} : { session: { key } }),
      ...(task === undefined ? {} : { task }),
      ...(assignment === undefined ? {} : { assignment }),
    });
  }

  #remember(told: ChannelSettled): void {
    this.#settled.push(told);
    if (this.#settled.length > SETTLEMENTS_KEPT) this.#settled.shift();
  }

  #record(record: ChannelRecord): void {
    const frozen = deepFrozen(record);
    for (const listener of [...this.#recordListeners]) tellHandler(listener, frozen);
  }
}

/** Adds a follower, and gives the function that stops it: one per call, a handler given twice being two followers. */
function added<Fact>(followers: Set<Follower<Fact>>, follower: Follower<Fact>): () => void {
  followers.add(follower);
  return () => {
    follower.stopped = true;
    followers.delete(follower);
  };
}

/** Those told what happens to a call of a message, now, in the order they began. */
function followersOf<Fact>(
  followers: Iterable<Follower<Fact>>,
  { message }: { readonly message: string },
): Follower<Fact>[] {
  return [...followers].filter((each) => each.message === undefined || each.message === message);
}

/** Where a told call came from, as its record carries it. */
function placeOf(told: ChannelCall, ref: string | undefined): RecordPlace {
  return {
    ...(told.session === undefined ? {} : { key: told.session.key }),
    ...(told.task === undefined ? {} : { task: told.task }),
    ...(ref === undefined ? {} : { ref }),
  };
}

/** A connection no agent has: what a key with no session is handed to, which finds nobody. */
const NO_CONNECTION = '';

/** Refuses a target that is no object with a string `key`. */
function checkTarget(target: unknown): asserts target is ChannelTarget {
  const key = typeof target === 'object' && target !== null ? (target as { key?: unknown }).key : 0;
  if (typeof key !== 'string') throw new TypeError('The target of an assignment is { key }.');
}

/** The presence of a key with no session: absent since now, no connection. */
function absentOf(key: string, now: Date): ChannelPresence {
  return deepFrozen({ state: 'absent', since: now.toISOString(), session: { key } });
}

function unknownAssignment(id: string): CockpitError<'unknown-id'> {
  return new CockpitError('unknown-id', `No assignment has the id ${JSON.stringify(id)}.`, { id });
}

/**
 * The channel's members of a cockpit with no channel: every message name
 * refused `TypeError`, every answer and every cancel `unknown-id`, since no
 * request opens and no assignment is handed, every target absent.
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
    assign: async (target: ChannelTarget, message: string) => {
      checkTarget(target);
      // No declaration: every name is refused.
      return checkAssignmentName(undefined, message) as never;
    },
    cancel: async (id: string) => {
      throw unknownAssignment(id);
    },
    presence: (target: ChannelTarget) => {
      checkTarget(target);
      return absentOf(target.key, new Date());
    },
    followAssignments: (message: string) => {
      checkAssignmentName(undefined, message);
      return () => {};
    },
    followPresence: () => () => {},
  };
}

/** The channel's members as the core holds them, by name and value: the public types are the cockpit's. */
export type UntypedChannelMembers = Pick<
  SessionChannels,
  | 'on'
  | 'follow'
  | 'respond'
  | 'assign'
  | 'cancel'
  | 'presence'
  | 'followAssignments'
  | 'followPresence'
>;
