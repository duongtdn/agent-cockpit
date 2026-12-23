import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Channel } from '../channel/index.js';
import type { AskingTimes } from './asked-call.js';
import { type AssignmentLimits, Assignments, type Succession } from './assignments.js';
import type { BodyLimits } from './body.js';
import type { Caller, GatedCall } from './caller.js';
import { checkedDeclaration } from './declaration-check.js';
import { Endpoint } from './endpoint.js';
import { HeldCalls } from './held-calls.js';
import { OpenRequests } from './open-requests.js';
import type { OwnerOf } from './recent-settlements.js';
import type {
  AssignOutcome,
  CancelOutcome,
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelSinks,
} from './records.js';

/** Asks a proxy between not to hold a stream's events back. */
const UNBUFFERED = { 'x-accel-buffering': 'no' };

/** How often a request's progress is sent by default: a keep-alive the agent's client resets its idle limit on. */
const PROGRESS_INTERVAL_MS = 15_000;

/**
 * The loop's limits by default: a line long enough for an app that hands
 * work in bursts; a grace that covers the model's turn from a result to its
 * next waiting call; a silence no agent at work keeps, since each call of
 * its ends it.
 */
const ASSIGNMENT_LIMITS: AssignmentLimits = {
  lineLimit: 16,
  graceMs: 30_000,
  silenceLimitMs: 3_600_000,
};

/** A call whose input fits, as its id is asked for: where it came from and what it sent beside its arguments. */
export interface ChannelCallOrigin {
  /** The connection it came on, as `authenticate` gave it. */
  readonly connection: string;
  /** The message's name in the declaration. */
  readonly message: string;
  /** The call's `_meta` as received, frozen; `{}` when none. */
  readonly meta: Readonly<Record<string, unknown>>;
}

/** What a runtime whose agents are across a network is given. */
export interface RemoteOptions extends AskingTimes {
  /** How long a waiting call is held before the assignment its connection holds is given again: the first time. */
  readonly giveAgainFirstMs: number;
  /** The same, each later time. */
  readonly giveAgainMs: number;
  /** Added to the server's instructions: what the agent does after a lost connection. */
  readonly instructions: string;
}

/** What the runtime is given. */
export interface ChannelServerOptions {
  /** The app's declaration, checked here. */
  readonly declaration: Channel;
  /** What `initialize` tells the agent of the server. */
  readonly serverInfo: { readonly name: string; readonly version: string };
  /**
   * The connection a bearer token belongs to, or nothing. A connection names
   * one MCP client (in a session, one launch of the agent): calls and
   * cancellations are matched by connection and JSON-RPC id, and the
   * client's ids are unique only within it. It may look the token up
   * asynchronously. One that tells clients apart by more than their token
   * reads the request and answers a {@link Caller}: it may refuse the
   * request, and is asked again, by the caller, whether it still stands.
   */
  readonly authenticate: (
    token: string,
    request: IncomingMessage,
  ) => string | undefined | Caller | Promise<string | undefined | Caller>;
  /** Told what the runtime learns. */
  readonly sinks: ChannelSinks;
  /**
   * Told what failed while serving: a sink's throw, `authenticate`'s, an
   * input check that throws, an unexpected one; `where` for `authenticate`
   * alone, a caller's part of it among it.
   */
  readonly reportFailure: (cause: unknown, where?: 'authenticate') => void;
  /** The time now; the platform's clock by default. */
  readonly clock?: (() => Date) | undefined;
  /** The interval of a request's progress notifications, 15 s by default. */
  readonly progressIntervalMs?: number | undefined;
  /**
   * The id of a call whose input fits, a random UUID by default. It must
   * give no id the runtime holds, open or settled: the runtime keeps one
   * request by id.
   */
  readonly idOf?: ((call: ChannelCallOrigin) => string) | undefined;
  /**
   * The assignment loop's limits, each taken as given: `lineLimit`, how
   * many assignments wait behind the one a connection works on (16 by
   * default; 0 queues nothing); `graceMs`, how long after its work ended a
   * connection still counts as working (30 s); `silenceLimitMs`, how long a
   * connection that holds an assignment may make no call before the
   * assignment is lost (an hour).
   */
  readonly assignments?: Partial<AssignmentLimits> | undefined;
  /**
   * The limits of a request's body, for an endpoint anyone may reach: a body
   * past one is refused and cut there, never read to its end, and every
   * request refused before its body ended has its connection closed. Without
   * it a body is read to its end, whatever its size, and refused over 16 MiB.
   */
  readonly body?: BodyLimits | undefined;
  /**
   * For agents across a network, where a call held open may be dead with
   * nobody told: every `askEveryMs`, and as it opens, each held call's agent
   * is asked, by a ping on the call's stream, whether it is there, and has
   * `pingWithinMs` to answer; and the caller whether its token still stands.
   * A call whose agent does not answer is over; the connection of a token
   * that no longer stands is closed. An assignment, and an answer, is
   * written once both said yes; the assignment a connection holds is given
   * to it again at its waiting calls, since the call that brought it may
   * have been lost. Without it a call lives as long as its stream, and is
   * written to at once.
   */
  readonly remote?: RemoteOptions | undefined;
  /**
   * Whose memory of settlements a connection's is, where one owner has
   * several: each owner's 200 last are then remembered, and no owner pushes
   * out another's. Without it, the 1,000 last of all.
   */
  readonly ownerOf?: OwnerOf | undefined;
  /**
   * Asked first in the step of every call of the loop's tools, and of a
   * declared request whose input fits: a text refuses the call with it, as a
   * tool error. A call refused is told to no sink; an agent whose place was
   * given to another ({@link ChannelServer.succeed}), refused with the text
   * it was to be told, has been told. Without it no call is refused so.
   */
  readonly gate?: ((call: GatedCall) => string | undefined) | undefined;
  /**
   * Reads the agent's own mark of a call from its `_meta`: what the gate is
   * given as `ref`, and {@link ChannelServer.marksOf} answers. None without it.
   */
  readonly callRefOf?:
    | ((meta: Readonly<Record<string, unknown>>) => string | undefined)
    | undefined;
}

/** The channel's runtime: its endpoint, its requests and its assignments. */
export interface ChannelServer {
  /**
   * Serves one HTTP request of an agent's MCP client, whatever its path:
   * stateless streamable HTTP, every request carrying `Authorization:
   * Bearer <token>`.
   *
   * @returns A promise fulfilled once the request is answered, or its call
   * held open. It never rejects.
   */
  handle(request: IncomingMessage, response: ServerResponse): Promise<void>;
  /**
   * Answers an open request.
   *
   * @param id - The request's id, the one its call record carries.
   * @param output - The answer, checked against the request's output schema.
   * @param owner - Who answers, as `ownerOf` names them: a request of
   * another owner's is refused `unknown-id`. Anybody's without it.
   * @returns A promise fulfilled once the answer is written to the agent.
   * @throws `CockpitError` `already-settled`, `unknown-id` or
   * `invalid-answer`, checked in this order; what the output check throws;
   * with `remote`, `internal-failure` where `authenticate` when nobody could
   * tell whether the agent's token stands, the request still open;
   * `ChannelClosedError` once closed.
   */
  respond(id: string, output: unknown, owner?: string): Promise<void>;
  /**
   * Holds a request this runtime never opened, pending in an earlier
   * process of the app, as settled `lost`: an answer to its id is refused
   * `already-settled` with `by: 'lost'`. No sink is told: the caller tells
   * it.
   *
   * @param id - The request's id.
   * @returns `false`, holding nothing, when a request of that id is open.
   */
  lost(id: string): boolean;
  /** The open requests' calls, in the order they opened. */
  pending(): readonly ChannelCall[];
  /**
   * Hands an assignment to a connection.
   *
   * @param connection - The connection, as `authenticate` gives it.
   * @param message - The assignment's name in the declaration.
   * @param input - What the agent is sent, checked against the assignment's input schema.
   * @returns The assignment, `taken` by the agent that waits or `queued`
   * behind the work it is on; or why it was refused, checked in this order:
   * `unknown-kind`, `invalid-input` with `issues`, `no-agent` (no agent of
   * the connection is in the loop), `line-full` with `limit`.
   * @throws What the input check throws; `ChannelClosedError` once closed.
   */
  assign(connection: string, message: string, input: unknown): Promise<AssignOutcome>;
  /**
   * Cancels an assignment. One queued leaves the line, each one behind it
   * told its new place; one taken is settled at once, each request made
   * within it answered with the cancellation, and the agent told at its
   * next call.
   *
   * @param id - The assignment's id.
   * @param owner - Who cancels, as `ownerOf` names them: an assignment of
   * another owner's is `unknown-id`. Anybody's without it.
   * @returns The assignment, `cancelled`; or `already-settled` with its
   * `state`; or `unknown-id`.
   * @throws `ChannelClosedError` once closed.
   */
  cancel(id: string, owner?: string): CancelOutcome;
  /**
   * Reads a connection's place in the assignment loop.
   *
   * @param connection - The connection.
   * @returns Its presence; `absent` since now for one never seen in the loop.
   */
  presence(connection: string): ChannelPresence;
  /**
   * Lists the open assignments: connection by connection in the order
   * their loops began, each connection's taken one, then its line in order,
   * each queued one as it was last told, with its place.
   */
  assignments(): readonly ChannelAssignment[];
  /**
   * Closes a connection, as its client may no longer call: each of its open
   * requests settled `cancelled`, each told, its stream ended with no
   * result; its waiting call let go; the assignment it holds, then each in
   * its line, settled `lost`, each told; then its presence `absent`, told
   * if it was not; each of its calls still arriving dropped, its stream ended.
   * It keeps nothing of the connection after: `authenticate` refuses its
   * later requests. Closing one with nothing open does nothing.
   *
   * @param connection - The connection, as `authenticate` gave it.
   */
  closeConnection(connection: string): void;
  /**
   * Gives a connection's place in the loop to another, in one step: called
   * from the gate, for the waiting call that takes the place. The older's
   * waiting call is answered with a text, a tool error, or it is told it at
   * its next call; it is told absent, and its line goes to the newer in
   * order, each assignment told again. Nothing for a connection not in the
   * loop.
   *
   * @param from - The connection that has the place.
   * @param to - The connection it is given to.
   * @param how - `told`, the text. `held`: `lost`, the assignment the older
   * holds is settled so, each request made within it `cancelled` first;
   * `passed`, for one agent connected anew, that assignment goes too, told
   * `taken` once more, the requests within it stay open, and the older is
   * told nothing at its next call.
   */
  succeed(from: string, to: string, how: Succession): void;
  /**
   * The marks a connection is known by, by `callRefOf`: of its waiting calls
   * held open; with none open, of the last one served (held, or given work
   * at once), until the connection is closed. Never of a call refused.
   *
   * @param connection - The connection.
   */
  marksOf(connection: string): readonly string[];
  /**
   * Forgets one owner's settlements.
   *
   * @param owner - The owner, as `ownerOf` gives it.
   */
  forget(owner: string): void;
  /**
   * Forgets the settlements older than a time.
   *
   * @param time - The time.
   */
  forgetBefore(time: Date): void;
  /**
   * Closes the runtime: every open stream ended with no event, nobody told;
   * from then on requests are answered 503, and answers, assignments and
   * cancellations refused. Idempotent.
   */
  close(): void;
}

/**
 * Creates the channel's runtime: an MCP server of the app's declaration,
 * given a token function and sinks, knowing no session.
 *
 * @param options - See {@link ChannelServerOptions}.
 * @returns The runtime.
 * @throws `CockpitError` `invalid-options` with every issue of the
 * declaration, each path starting at the message's name.
 */
export function createChannelServer(options: ChannelServerOptions): ChannelServer {
  const { channel, tools, instructions } = checkedDeclaration(options.declaration);
  const clock = options.clock ?? (() => new Date());
  const sinks = reportingSinks(options.sinks, options.reportFailure);
  const { remote } = options;
  const held = new HeldCalls({
    progressIntervalMs: options.progressIntervalMs ?? PROGRESS_INTERVAL_MS,
    remote: remote && {
      askEveryMs: remote.askEveryMs,
      pingWithinMs: remote.pingWithinMs,
      clock,
      closeConnection: (connection) => assignments.closeConnection(connection),
      reportFailure: options.reportFailure,
    },
  });
  const { ownerOf } = options;
  const requests = new OpenRequests({
    clock,
    ownerOf,
    held,
    told: {
      // Counted before the sink, which may have it settled; the presence it changes is told at the step's end.
      requestOpened: (call) => {
        assignments.requestOpened(call);
        sinks.requestOpened(call);
      },
      // The sink first: the presence a request changes is told after the request.
      requestSettled: (settlement, call) => {
        sinks.requestSettled(settlement);
        assignments.requestSettled(call);
      },
    },
  });
  const assignments: Assignments = new Assignments({
    channel,
    clock,
    ownerOf,
    limits: { ...ASSIGNMENT_LIMITS, ...definedOf(options.assignments) },
    givingAgain: remote && { firstMs: remote.giveAgainFirstMs, laterMs: remote.giveAgainMs },
    held,
    requests,
    told: sinks,
  });
  const idOf = options.idOf ?? (() => randomUUID());
  const endpoint = new Endpoint({
    serverInfo: options.serverInfo,
    authenticate: options.authenticate,
    body: options.body,
    streamHeaders: remote === undefined ? {} : UNBUFFERED,
    gate: options.gate,
    callRefOf: options.callRefOf ?? (() => undefined),
    reportFailure: options.reportFailure,
    channel,
    tools,
    instructions:
      instructions && [instructions, ...(remote ? [remote.instructions] : [])].join('\n\n'),
    clock,
    sinks,
    held,
    requests,
    assignments,
    idOf,
  });
  return {
    handle: (request, response) => endpoint.handle(request, response),
    respond: (id, output, owner) => requests.respond(id, output, owner),
    lost: (id) => requests.lost(id),
    pending: () => requests.pending(),
    assign: (connection, message, input) => assignments.assign(connection, message, input),
    cancel: (id, owner) => assignments.cancel(id, owner),
    presence: (connection) => assignments.presence(connection),
    assignments: () => assignments.assignments(),
    closeConnection: (connection) => assignments.closeConnection(connection),
    succeed: (from, to, how) => assignments.succeed(from, to, how),
    marksOf: (connection) => assignments.marksOf(connection),
    forget: (owner) => {
      requests.forget(owner);
      assignments.forget(owner);
    },
    forgetBefore: (time) => {
      requests.forgetBefore(time);
      assignments.forgetBefore(time);
    },
    close: () => {
      held.close();
      requests.close();
      assignments.close();
    },
  };
}

/** The limits given, without those left undefined: a default is never overwritten by nothing. */
function definedOf(limits: Partial<AssignmentLimits> | undefined): Partial<AssignmentLimits> {
  return Object.fromEntries(
    Object.entries(limits ?? {}).filter(([, value]) => value !== undefined),
  );
}

/** The sinks, each throw given to `reportFailure`: following has no effect on the agent. */
function reportingSinks(
  sinks: ChannelSinks,
  reportFailure: (cause: unknown) => void,
): ChannelSinks {
  const tell =
    <R>(sink: (record: R) => void) =>
    (record: R) => {
      try {
        sink(record);
      } catch (cause) {
        reportFailure(cause);
      }
    };
  return {
    notice: tell((call) => sinks.notice(call)),
    requestOpened: tell((call) => sinks.requestOpened(call)),
    requestSettled: tell((settlement) => sinks.requestSettled(settlement)),
    callRefused: tell((refusal) => sinks.callRefused(refusal)),
    assignmentQueued: tell((assignment) => sinks.assignmentQueued(assignment)),
    assignmentTaken: tell((assignment) => sinks.assignmentTaken(assignment)),
    assignmentSettled: tell((assignment) => sinks.assignmentSettled(assignment)),
    presenceChanged: tell((presence) => sinks.presenceChanged(presence)),
    loopCalled: tell((call) => sinks.loopCalled(call)),
  };
}
