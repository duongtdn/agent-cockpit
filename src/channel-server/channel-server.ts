import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { Channel, Notice, Request } from '../channel/index.js';
import { type LoopTool, loopToolOf } from '../shared/channel-shape.js';
import { issuesOf } from '../shared/cockpit-error.js';
import { deepFrozen } from '../shared/deep-frozen.js';
import type { AskingTimes } from './asked-call.js';
import {
  type AssignmentLimits,
  Assignments,
  type Checked,
  type EndingCall,
  type Succession,
} from './assignments.js';
import { type BodyLimits, readBodyWhole, readBodyWithin } from './body.js';
import type { Caller, GatedCall, RefusedCaller, ServedCaller } from './caller.js';
import { checkedDeclaration, type Tool } from './declaration-check.js';
import { type EventStream, openEventStream } from './event-stream.js';
import { type AcceptedArrival, type Arrival, HeldCalls } from './held-calls.js';
import {
  classify,
  isJsonRpcId,
  type JsonRpcId,
  type JsonRpcMessage,
  RPC_ERROR,
  rpcError,
  rpcResult,
} from './json-rpc.js';
import { OpenRequests, type Schema } from './open-requests.js';
import type { OwnerOf } from './recent-settlements.js';
import type {
  AssignOutcome,
  CancelOutcome,
  ChannelAssignment,
  ChannelCall,
  ChannelLoopCall,
  ChannelPresence,
  ChannelRefusal,
  ChannelSinks,
} from './records.js';
import { misfitError, type ToolResult, textResult, toolError } from './tool-results.js';

/** The protocol versions the runtime speaks, oldest first: the ones the tested agents ask for. */
const PROTOCOL_VERSIONS = ['2025-11-25'] as const;

/** The largest body taken: far above any call an agent makes, so that a larger one is refused rather than held. */
const MAX_BODY_BYTES = 16 * 1024 * 1024;

/** The largest body read of a request whose token could not be judged: a cancellation is far smaller. */
const MAX_CANCELLATION_BYTES = 8 * 1024;

/** How long such a body may take where bodies have no limits of their own. */
const CANCELLATION_WITHIN_MS = 30_000;

/** How long a client still sending the body it was refused has to read the answer, its connection open. */
const READ_REFUSAL_MS = 1000;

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

/** The loop's own arguments, checked as a message's input is: the id a result or a failure names, a failure's reason. */
const ASSIGNMENT_ID = z.string();
const FAILURE_REASON = z.string().min(1);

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
   * @returns A promise fulfilled once the answer is written to the agent.
   * @throws `CockpitError` `already-settled`, `unknown-id` or
   * `invalid-answer`, checked in this order; what the output check throws;
   * with `remote`, `internal-failure` where `authenticate` when nobody could
   * tell whether the agent's token stands, the request still open;
   * `ChannelClosedError` once closed.
   */
  respond(id: string, output: unknown): Promise<void>;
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
   * @returns The assignment, `cancelled`; or `already-settled` with its
   * `state`; or `unknown-id`.
   * @throws `ChannelClosedError` once closed.
   */
  cancel(id: string): CancelOutcome;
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
    respond: (id, output) => requests.respond(id, output),
    lost: (id) => requests.lost(id),
    pending: () => requests.pending(),
    assign: (connection, message, input) => assignments.assign(connection, message, input),
    cancel: (id) => assignments.cancel(id),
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

interface EndpointContext {
  readonly channel: Channel;
  readonly tools: readonly Tool[];
  /** What `initialize` tells the agent of the assignment loop; none without an assignment. */
  readonly instructions: string | undefined;
  readonly serverInfo: ChannelServerOptions['serverInfo'];
  readonly authenticate: ChannelServerOptions['authenticate'];
  readonly body: BodyLimits | undefined;
  /** The headers of a call's event stream, beside its own. */
  readonly streamHeaders: Record<string, string>;
  readonly gate: ChannelServerOptions['gate'];
  readonly callRefOf: NonNullable<ChannelServerOptions['callRefOf']>;
  readonly reportFailure: ChannelServerOptions['reportFailure'];
  readonly clock: () => Date;
  readonly sinks: ChannelSinks;
  readonly held: HeldCalls;
  readonly requests: OpenRequests;
  readonly assignments: Assignments;
  readonly idOf: (call: ChannelCallOrigin) => string;
}

/** A call of a tool of the server, its id and connection known. */
interface ToolCall {
  readonly name: string;
  readonly connection: string;
  readonly caller: ServedCaller | undefined;
  readonly rpcId: JsonRpcId;
  readonly args: Record<string, unknown>;
  readonly meta: Readonly<Record<string, unknown>>;
}

/** The client a request is from; no caller for one told by its token alone. */
interface Client {
  readonly connection: string;
  readonly caller?: ServedCaller;
}

/** A sender that names no client. */
interface Newcomer {
  readonly caller: ServedCaller;
  readonly begin: () => { readonly session: string } | RefusedCaller;
}

/** The methods that need a client. */
const CLIENTS_METHODS: readonly string[] = ['tools/list', 'tools/call'];

/** A message the agent calls: an assignment's name is no tool. */
type CalledMessage = Notice | Request;

/** What a call asks for, its arguments checked: by the message's schema, or as the loop's tool takes them. */
type CheckedCall =
  | { readonly tool: 'message'; readonly message: CalledMessage; readonly input: Checked }
  | { readonly tool: 'next' }
  | {
      readonly tool: 'return';
      readonly message: string;
      readonly assignment: Checked;
      readonly result: Checked;
    }
  | { readonly tool: 'fail'; readonly assignment: Checked; readonly reason: Checked };

class Endpoint {
  readonly #context: EndpointContext;

  constructor(context: EndpointContext) {
    this.#context = context;
  }

  async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (this.#context.held.closed) return answer(response, 503);
    const arrival = this.#context.held.accept();
    try {
      await this.#serve(request, response, arrival);
    } catch (cause) {
      this.#context.reportFailure(cause);
      if (!response.headersSent) answer(response, 500);
      else response.end();
    } finally {
      arrival.answered();
    }
  }

  async #serve(
    request: IncomingMessage,
    response: ServerResponse,
    arrival: AcceptedArrival,
  ): Promise<void> {
    const admitted = await this.#admit(request, response, arrival);
    if (admitted === undefined) return;
    // One synchronous step from here, but for a tool's schema: what was read before the body is read anew.
    const { client, text } = admitted;
    if (client.caller?.valid() === false) return answer(response, 401);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return writeJson(response, 400, rpcError(null, RPC_ERROR.parse));
    }
    const message = classify(body);
    if (message.kind === 'invalid') {
      return writeJson(response, 400, rpcError(null, RPC_ERROR.invalidRequest));
    }
    if (!('connection' in client)) return this.#serveNewcomer(response, client, message);
    switch (message.kind) {
      case 'response':
        this.#context.held.answered(client.connection, message.id, arrival);
        return answer(response, 202);
      case 'notification': {
        const cancelled = cancelledBy(message);
        if (cancelled !== undefined) {
          this.#context.held.cancel(client.connection, cancelled, arrival);
        }
        return answer(response, 202);
      }
      case 'request':
        if (message.method !== 'tools/call') {
          return writeJson(
            response,
            200,
            this.#answerOf(message.id, message.method, message.params),
          );
        }
        return this.#call(response, arrival, client, message.id, message.params);
    }
  }

  /** Serves a sender that names no client: `initialize` makes it one; a `ping` or a method there is none of needs none. */
  #serveNewcomer(
    response: ServerResponse,
    { begin }: Newcomer,
    message: Exclude<JsonRpcMessage, { kind: 'invalid' }>,
  ): undefined {
    if (message.kind !== 'request' || CLIENTS_METHODS.includes(message.method)) {
      return answer(response, 400);
    }
    const { id, method, params } = message;
    const begun = method === 'initialize' ? begin() : undefined;
    if (begun !== undefined && 'refused' in begun) return refuse(response, begun);
    const named = begun === undefined ? {} : { 'mcp-session-id': begun.session };
    writeJson(response, 200, this.#answerOf(id, method, params), named);
    return undefined;
  }

  /**
   * The checks before a message is read: a browser-like request, the token,
   * the method, the body's limits. A request refused is answered here.
   *
   * @returns Who sent it and the body's text; `undefined` once answered,
   * or when the agent left while it sent the body.
   */
  async #admit(
    request: IncomingMessage,
    response: ServerResponse,
    arrival: AcceptedArrival,
  ): Promise<{ client: Client | Newcomer; text: string } | undefined> {
    // Before the token: a page learns nothing of the runtime's answer to one.
    if (request.headers.origin !== undefined) return this.#turnAway(response, 403);
    const token = bearerToken(request.headers.authorization);
    if (token === undefined) return this.#turnAway(response, 401);
    let given: string | undefined | Caller;
    try {
      given = await this.#context.authenticate(token, request);
    } catch (cause) {
      this.#context.reportFailure(cause, 'authenticate');
      return answer(response, 500);
    }
    if (given === undefined) return this.#turnAway(response, 401);
    if (typeof given === 'object' && 'refused' in given) {
      if (given.mayCancel === undefined) return refuse(response, given);
      await this.#cancelUnjudged(request, given.mayCancel);
      return refuse(response, given, request);
    }
    const client = clientOf(given);
    // Known from here: closing the connection drops the call its body carries.
    if ('connection' in client) arrival.authenticated(client.connection);
    if (request.method !== 'POST') return this.#turnAway(response, 405, { allow: 'POST' });
    const { body: limits } = this.#context;
    const read = await (limits === undefined
      ? readBodyWhole(request, MAX_BODY_BYTES)
      : readBodyWithin(request, limits));
    if ('text' in read) return { client, text: read.text };
    // The agent left while it sent the body: nothing to say.
    if (read.failed === 'lost') return;
    if (limits === undefined) return answer(response, 413);
    return refuse(response, { refused: read.failed === 'too-large' ? 413 : 408 }, request);
  }

  /**
   * Reads the body of a request whose token could not be judged, for the one
   * thing still heard from it: a cancellation of a held call that very token
   * opened, which the agent sends once only.
   */
  async #cancelUnjudged(
    request: IncomingMessage,
    mayCancel: readonly ServedCaller[],
  ): Promise<void> {
    const read = await readBodyWithin(request, {
      maxBytes: MAX_CANCELLATION_BYTES,
      withinMs: this.#context.body?.withinMs ?? CANCELLATION_WITHIN_MS,
    });
    if (!('text' in read)) return;
    let body: unknown;
    try {
      body = JSON.parse(read.text);
    } catch {
      return;
    }
    // The calls held now, not when the token was looked up.
    const cancelled = cancelledBy(classify(body));
    if (cancelled !== undefined) this.#context.held.cancelOf(mayCancel, cancelled);
  }

  /** Answers a request the runtime's own checks refuse; where bodies have limits, its connection is closed. */
  #turnAway(
    response: ServerResponse,
    status: number,
    headers: Record<string, string> = {},
  ): undefined {
    if (this.#context.body === undefined) return answer(response, status, headers);
    return refuse(response, { refused: status });
  }

  /** The answer to a request other than `tools/call`. */
  #answerOf(id: JsonRpcId, method: string, params: unknown): object {
    switch (method) {
      case 'initialize':
        return rpcResult(id, {
          protocolVersion: protocolVersionFor(params),
          capabilities: { tools: {} },
          serverInfo: {
            name: this.#context.serverInfo.name,
            version: this.#context.serverInfo.version,
          },
          ...(this.#context.instructions === undefined
            ? {}
            : { instructions: this.#context.instructions }),
        });
      case 'ping':
        return rpcResult(id, {});
      case 'tools/list':
        return rpcResult(id, { tools: this.#context.tools });
      default:
        return rpcError(id, {
          code: RPC_ERROR.methodNotFound.code,
          message: `${RPC_ERROR.methodNotFound.message}: ${method}`,
        });
    }
  }

  /** A `tools/call`: refused as JSON when misshapen, else answered as an event stream from the start. */
  async #call(
    response: ServerResponse,
    arrival: Arrival,
    { connection, caller }: Client,
    rpcId: JsonRpcId,
    params: unknown,
  ): Promise<void> {
    if (!isObject(params) || typeof params.name !== 'string') {
      return writeJson(response, 200, rpcError(rpcId, RPC_ERROR.invalidParams));
    }
    const { name, arguments: args = {}, _meta: meta = {} } = params;
    if (!isObject(args) || !isObject(meta)) {
      return writeJson(response, 200, rpcError(rpcId, RPC_ERROR.invalidParams));
    }
    const called = this.#toolOf(name);
    if (called === undefined) {
      return writeJson(
        response,
        200,
        rpcError(rpcId, { code: RPC_ERROR.invalidParams.code, message: `Unknown tool: ${name}` }),
      );
    }
    const stream = openEventStream(response, this.#context.streamHeaders);
    const arriving = arrival.call(connection, rpcId, stream);
    const call: ToolCall = { name, connection, caller, rpcId, args, meta: deepFrozen(meta) };
    let checked: CheckedCall | undefined;
    try {
      checked = await this.#checked(called, args);
    } catch (cause) {
      // The app's refinement failed: its bug, not the agent's mistake.
      this.#context.reportFailure(cause);
    }
    // One synchronous step from here: what the agent let go meanwhile is dropped.
    arriving.checked();
    try {
      if (arriving.dropped || stream.gone || this.#context.held.closed) return stream.end();
      if (caller?.valid() === false) return stream.end();
      if (checked === undefined) {
        stream.send(rpcError(rpcId, RPC_ERROR.internal));
        return stream.end();
      }
      const reached = checked;
      const dropped = () => arriving.dropped || this.#context.held.closed;
      const result = this.#context.assignments.step(() => {
        const refusal = this.#refusalOf(call, reached);
        // A place given over in the gate is told: a sink may have closed the connection, or the runtime.
        if (dropped()) return DROPPED;
        if (refusal !== undefined) return refusal;
        if (reached.tool !== 'message') {
          this.#tellLoopCall(call);
          // So may this one.
          if (dropped()) return DROPPED;
        }
        return this.#answerTo(call, stream, reached);
      });
      if (result === DROPPED) return stream.end();
      if (result === undefined) return;
      stream.send(rpcResult(rpcId, result));
      stream.end();
    } finally {
      arriving.leave();
    }
  }

  /** The gate's refusal of a call it is asked about, for the loop as good as told; nothing when it lets the call in. */
  #refusalOf(call: ToolCall, checked: CheckedCall): ToolResult | undefined {
    const { gate, callRefOf, assignments } = this.#context;
    if (gate === undefined) return undefined;
    const tool = checked.tool === 'message' ? 'request' : checked.tool;
    if (
      checked.tool === 'message' &&
      !(checked.message.kind === 'request' && checked.input.success)
    ) {
      return undefined;
    }
    const { connection, meta } = call;
    const text = gate({ connection, tool, ref: callRefOf(meta) });
    if (text === undefined) return undefined;
    assignments.refused(connection, text);
    return toolError(text);
  }

  /** What a tool's name calls: a notice or a request of the declaration, or a tool of the loop; nothing for any other name. */
  #toolOf(name: string): LoopTool | CalledMessage | undefined {
    const { channel } = this.#context;
    const loopTool = loopToolOf(channel, name);
    if (loopTool !== undefined) return loopTool;
    const message = Object.hasOwn(channel, name) ? channel[name] : undefined;
    // An assignment's own name is no tool: the agent returns it through its result tool.
    return message === undefined || message.kind === 'assignment' ? undefined : message;
  }

  /** Checks a call's arguments, before its step; what a schema's own check throws is thrown. */
  async #checked(
    called: LoopTool | CalledMessage,
    args: Record<string, unknown>,
  ): Promise<CheckedCall> {
    if ('kind' in called) {
      const input = await (called.input as unknown as Schema).safeParseAsync(args);
      return { tool: 'message', message: called, input };
    }
    if (called.tool === 'next') return called;
    const assignment = await ASSIGNMENT_ID.safeParseAsync(args.assignment);
    if (called.tool === 'fail') {
      return { tool: 'fail', assignment, reason: await FAILURE_REASON.safeParseAsync(args.reason) };
    }
    const { output } = this.#context.channel[called.message] as { output: unknown };
    const result = await (output as Schema).safeParseAsync(args.result);
    return { tool: 'return', message: called.message, assignment, result };
  }

  /**
   * A call's step, within one step of the loop: what the connection was to
   * be told of the assignment it held comes before anything the call asked
   * for.
   *
   * @returns The call's result; nothing when the call is held open.
   */
  #answerTo(call: ToolCall, stream: EventStream, checked: CheckedCall): ToolResult | undefined {
    const { assignments } = this.#context;
    const { connection, caller, rpcId, meta } = call;
    const news = assignments.called(connection, checked.tool === 'next');
    if (news !== undefined) {
      // A message's call is told as a refusal that says what ended: its input was never judged.
      if (checked.tool === 'message') this.#tellRefusal(call, checked.message, [], news.ended);
      return news.answer;
    }
    switch (checked.tool) {
      case 'next':
        return assignments.next({
          connection,
          caller,
          rpcId,
          meta,
          ref: this.#context.callRefOf(meta),
          progressToken: progressTokenOf(meta),
          stream,
        });
      case 'return':
        return assignments.returned(endingOf(call, checked), checked.message, checked.result);
      case 'fail':
        return assignments.failed(endingOf(call, checked), checked.reason);
      case 'message':
        return checked.input.success
          ? this.#take(call, checked.message, stream, checked.input.data)
          : this.#refuse(call, checked.message, issuesOf(checked.input.error.issues));
    }
  }

  /** A call of a tool of the loop, at its step: told before anything the call changes. */
  #tellLoopCall(call: ToolCall): void {
    const told: ChannelLoopCall = deepFrozen({
      connection: call.connection,
      tool: call.name,
      arguments: call.args,
      at: this.#context.clock().toISOString(),
      meta: call.meta,
    });
    this.#context.sinks.loopCalled(told);
  }

  #refuse(call: ToolCall, message: CalledMessage, issues: ChannelRefusal['issues']): ToolResult {
    this.#tellRefusal(call, message, issues, undefined);
    return misfitError(issues);
  }

  #tellRefusal(
    call: ToolCall,
    message: CalledMessage,
    issues: ChannelRefusal['issues'],
    ended: ChannelRefusal['ended'],
  ): void {
    const refusal: ChannelRefusal = deepFrozen({
      connection: call.connection,
      message: call.name,
      kind: message.kind,
      arguments: call.args,
      issues,
      ...(ended === undefined ? {} : { ended }),
      at: this.#context.clock().toISOString(),
      meta: call.meta,
    });
    this.#context.sinks.callRefused(refusal);
  }

  /**
   * A call whose input fits: a notice delivered, a request opened.
   *
   * @returns A notice's result; nothing for a request, held open.
   */
  #take(
    call: ToolCall,
    message: CalledMessage,
    stream: EventStream,
    input: unknown,
  ): ToolResult | undefined {
    // The call names no assignment: it is read as made within the one its connection holds now.
    const assignment = this.#context.assignments.heldBy(call.connection);
    const record: ChannelCall = deepFrozen({
      id: this.#context.idOf({
        connection: call.connection,
        message: call.name,
        meta: call.meta,
      }),
      connection: call.connection,
      message: call.name,
      kind: message.kind,
      input,
      arguments: call.args,
      since: this.#context.clock().toISOString(),
      meta: call.meta,
      ...(assignment === undefined ? {} : { assignment }),
    });
    if (message.kind === 'notice') {
      this.#context.sinks.notice(record);
      return textResult('Delivered to the app.');
    }
    this.#context.requests.open({
      call: record,
      caller: call.caller,
      rpcId: call.rpcId,
      output: message.output as unknown as Schema,
      progressToken: progressTokenOf(call.meta),
      stream,
    });
    return undefined;
  }
}

/** What a result's or a failure's call named: the argument as received, and as checked. */
function endingOf(call: ToolCall, checked: { readonly assignment: Checked }): EndingCall {
  return {
    connection: call.connection,
    given: call.args.assignment,
    assignment: checked.assignment,
  };
}

/** A call's own progress token, when its `_meta` carries one. */
function progressTokenOf(meta: Readonly<Record<string, unknown>>): JsonRpcId | undefined {
  return isJsonRpcId(meta.progressToken) ? meta.progressToken : undefined;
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

/** The version asked for when the runtime speaks it, else the newest it speaks. */
function protocolVersionFor(params: unknown): string {
  const asked = isObject(params) ? params.protocolVersion : undefined;
  const spoken: readonly string[] = PROTOCOL_VERSIONS;
  return typeof asked === 'string' && spoken.includes(asked) ? asked : (spoken.at(-1) ?? '');
}

/** A sink, told of the call, had it let go (its connection closed): its stream ends with no result. */
const DROPPED = Symbol('the call was dropped at its step');

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bearerToken(header: string | undefined): string | undefined {
  return /^Bearer (\S+)$/.exec(header ?? '')?.[1];
}

/** What `authenticate` answered, as the endpoint reads it: a text names the connection alone. */
function clientOf(given: string | Exclude<Caller, RefusedCaller>): Client | Newcomer {
  if (typeof given === 'string') return { connection: given };
  if ('begin' in given) return { caller: given, begin: given.begin };
  return { connection: given.connection, caller: given };
}

/** The JSON-RPC id a `notifications/cancelled` names; nothing for any other message, or one that names none. */
function cancelledBy(message: JsonRpcMessage): JsonRpcId | undefined {
  if (message.kind !== 'notification' || message.method !== 'notifications/cancelled') return;
  const requestId = (message.params as { requestId?: unknown } | undefined)?.requestId;
  return isJsonRpcId(requestId) ? requestId : undefined;
}

/**
 * Refuses a request, with a text its agent may read or none, and closes its
 * connection, whatever is left of its body unread.
 *
 * @param response - Its response.
 * @param refusal - The status, and the text.
 * @param cut - The request, its body read or given up on the way. Given up, its
 * connection is closed a moment after the answer was written whole. Closed at
 * once, with more of the body on its way, it is reset, and the client may lose
 * the answer with it.
 */
function refuse(
  response: ServerResponse,
  { refused, text }: { readonly refused: number; readonly text?: string },
  cut?: IncomingMessage,
): undefined {
  response.writeHead(refused, {
    connection: 'close',
    'content-length': String(Buffer.byteLength(text ?? '')),
    ...(refused === 405 ? { allow: 'POST' } : {}),
    ...(text === undefined ? {} : { 'content-type': 'text/plain; charset=utf-8' }),
  });
  if (cut === undefined || cut.readableEnded) {
    response.end(text);
    return undefined;
  }
  if (text === undefined) response.flushHeaders();
  else response.write(text);
  const closing = setTimeout(() => {
    response.end();
    cut.destroy();
  }, READ_REFUSAL_MS);
  // The client left first.
  response.once('close', () => clearTimeout(closing));
  return undefined;
}

/** Answers with a status and no body; gives nothing, so that a check can `return` it. */
function answer(
  response: ServerResponse,
  status: number,
  headers: Record<string, string> = {},
): undefined {
  response.writeHead(status, headers).end();
  return undefined;
}

function writeJson(
  response: ServerResponse,
  status: number,
  message: object,
  headers: Record<string, string> = {},
): void {
  response
    .writeHead(status, { 'content-type': 'application/json', ...headers })
    .end(JSON.stringify(message));
}
