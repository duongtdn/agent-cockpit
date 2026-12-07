import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Channel, ChannelMessage } from '../channel/index.js';
import { issuesOf } from '../shared/cockpit-error.js';
import { deepFrozen } from '../shared/deep-frozen.js';
import { readBodyWithin } from './body.js';
import { checkedDeclaration, type Tool } from './declaration-check.js';
import { type EventStream, openEventStream } from './event-stream.js';
import {
  classify,
  isJsonRpcId,
  type JsonRpcId,
  RPC_ERROR,
  rpcError,
  rpcResult,
} from './json-rpc.js';
import { type AcceptedArrival, type Arrival, OpenRequests, type Schema } from './open-requests.js';
import type { ChannelCall, ChannelRefusal, ChannelSinks } from './records.js';

/** The protocol versions the runtime speaks, oldest first: the ones the tested agents ask for. */
const PROTOCOL_VERSIONS = ['2025-11-25'] as const;

/** The largest body taken: far above any call an agent makes, so that a larger one is refused rather than held. */
const MAX_BODY_BYTES = 16 * 1024 * 1024;

/** How often a request's progress is sent by default: a keep-alive the agent's client resets its idle limit on. */
const PROGRESS_INTERVAL_MS = 15_000;

/** A call whose input fits, as its id is asked for: where it came from and what it sent beside its arguments. */
export interface ChannelCallOrigin {
  /** The connection it came on, as `authenticate` gave it. */
  readonly connection: string;
  /** The message's name in the declaration. */
  readonly message: string;
  /** The call's `_meta` as received, frozen; `{}` when none. */
  readonly meta: Readonly<Record<string, unknown>>;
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
   * asynchronously.
   */
  readonly authenticate: (token: string) => string | undefined | Promise<string | undefined>;
  /** Told what the runtime learns. */
  readonly sinks: ChannelSinks;
  /**
   * Told what failed while serving: a sink's throw, `authenticate`'s, an
   * input check that throws, an unexpected one.
   */
  readonly reportFailure: (cause: unknown) => void;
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
}

/** The channel's runtime: its endpoint and its requests. */
export interface ChannelServer {
  /**
   * Serves one HTTP request of an agent's MCP client, whatever its path:
   * stateless streamable HTTP, every request carrying `Authorization:
   * Bearer <token>`.
   */
  handle(request: IncomingMessage, response: ServerResponse): void;
  /**
   * Answers an open request.
   *
   * @param id - The request's id, the one its call record carries.
   * @param output - The answer, checked against the request's output schema.
   * @returns A promise fulfilled once the answer is written to the agent.
   * @throws `CockpitError` `already-settled`, `unknown-id` or
   * `invalid-answer`, checked in this order; what the output check throws;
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
   * Closes a connection, as its client may no longer call: each of its open
   * requests settled `cancelled`, each told, its stream ended with no
   * result; each of its calls still arriving dropped at its check. It keeps
   * nothing of the connection after: `authenticate` refuses its later
   * requests. Closing one with nothing open does nothing.
   *
   * @param connection - The connection, as `authenticate` gave it.
   */
  closeConnection(connection: string): void;
  /**
   * Closes the runtime: every open stream ended with no event, nobody told;
   * from then on requests are answered 503 and answers refused. Idempotent.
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
  const { channel, tools } = checkedDeclaration(options.declaration);
  const clock = options.clock ?? (() => new Date());
  const sinks = reportingSinks(options.sinks, options.reportFailure);
  const requests = new OpenRequests({
    clock,
    progressIntervalMs: options.progressIntervalMs ?? PROGRESS_INTERVAL_MS,
    told: sinks,
  });
  const idOf = options.idOf ?? (() => randomUUID());
  const endpoint = new Endpoint({ ...options, channel, tools, clock, sinks, requests, idOf });
  return {
    handle: (request, response) => endpoint.handle(request, response),
    respond: (id, output) => requests.respond(id, output),
    lost: (id) => requests.lost(id),
    pending: () => requests.pending(),
    closeConnection: (connection) => requests.closeConnection(connection),
    close: () => requests.close(),
  };
}

interface EndpointContext {
  readonly channel: Channel;
  readonly tools: readonly Tool[];
  readonly serverInfo: ChannelServerOptions['serverInfo'];
  readonly authenticate: ChannelServerOptions['authenticate'];
  readonly reportFailure: ChannelServerOptions['reportFailure'];
  readonly clock: () => Date;
  readonly sinks: ChannelSinks;
  readonly requests: OpenRequests;
  readonly idOf: (call: ChannelCallOrigin) => string;
}

/** A call of a declared message, its id and connection known. */
interface DeclaredCall {
  readonly name: string;
  readonly message: ChannelMessage;
  readonly connection: string;
  readonly rpcId: JsonRpcId;
  readonly args: unknown;
  readonly meta: Readonly<Record<string, unknown>>;
}

class Endpoint {
  readonly #context: EndpointContext;

  constructor(context: EndpointContext) {
    this.#context = context;
  }

  handle(request: IncomingMessage, response: ServerResponse): void {
    if (this.#context.requests.closed) {
      answer(response, 503);
      return;
    }
    const arrival = this.#context.requests.accept();
    this.#serve(request, response, arrival)
      .catch((cause: unknown) => {
        this.#context.reportFailure(cause);
        if (!response.headersSent) answer(response, 500);
        else response.end();
      })
      .finally(() => arrival.answered());
  }

  async #serve(
    request: IncomingMessage,
    response: ServerResponse,
    arrival: AcceptedArrival,
  ): Promise<void> {
    const admitted = await this.#admit(request, response, arrival);
    if (admitted === undefined) return;
    const { connection, text } = admitted;
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return writeJson(response, 400, rpcError(null, RPC_ERROR.parse));
    }
    const message = classify(body);
    switch (message.kind) {
      case 'invalid':
        return writeJson(response, 400, rpcError(null, RPC_ERROR.invalidRequest));
      case 'response':
        return answer(response, 202);
      case 'notification':
        if (message.method === 'notifications/cancelled') {
          const requestId = (message.params as { requestId?: unknown } | undefined)?.requestId;
          if (isJsonRpcId(requestId)) this.#context.requests.cancel(connection, requestId, arrival);
        }
        return answer(response, 202);
      case 'request':
        if (message.method !== 'tools/call') {
          return writeJson(
            response,
            200,
            this.#answerOf(message.id, message.method, message.params),
          );
        }
        return this.#call(response, arrival, connection, message.id, message.params);
    }
  }

  /**
   * The checks before a message is read: a browser-like request, the token,
   * the method, the body's size. A request refused is answered here.
   *
   * @returns The connection and the body's text; `undefined` once answered,
   * or when the agent left while it sent the body.
   */
  async #admit(
    request: IncomingMessage,
    response: ServerResponse,
    arrival: AcceptedArrival,
  ): Promise<{ connection: string; text: string } | undefined> {
    // Before the token: a page learns nothing of the runtime's answer to one.
    if (request.headers.origin !== undefined) return answer(response, 403);
    const token = bearerToken(request.headers.authorization);
    if (token === undefined) return answer(response, 401);
    let connection: string | undefined;
    try {
      connection = await this.#context.authenticate(token);
    } catch (cause) {
      this.#context.reportFailure(cause);
      return answer(response, 500);
    }
    if (connection === undefined) return answer(response, 401);
    // Known from here: closing the connection drops the call its body carries.
    arrival.authenticated(connection);
    if (request.method !== 'POST') return answer(response, 405, { allow: 'POST' });
    const text = await readBodyWithin(request, MAX_BODY_BYTES).catch(
      (): typeof CONNECTION_LOST => CONNECTION_LOST,
    );
    // The agent left while it sent the body: nothing to say.
    if (text === CONNECTION_LOST) return;
    if (text === undefined) return answer(response, 413);
    return { connection, text };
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
    connection: string,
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
    if (!Object.hasOwn(this.#context.channel, name)) {
      return writeJson(
        response,
        200,
        rpcError(rpcId, { code: RPC_ERROR.invalidParams.code, message: `Unknown tool: ${name}` }),
      );
    }
    const arriving = arrival.call(connection, rpcId);
    const stream = openEventStream(response);
    const call: DeclaredCall = {
      name,
      message: this.#context.channel[name] as ChannelMessage,
      connection,
      rpcId,
      args,
      meta: deepFrozen(meta),
    };
    let parsed: Awaited<ReturnType<Schema['safeParseAsync']>> | undefined;
    try {
      parsed = await (call.message.input as unknown as Schema).safeParseAsync(args);
    } catch (cause) {
      // The app's refinement failed: its bug, not the agent's mistake.
      this.#context.reportFailure(cause);
    }
    // One synchronous step from here: what the agent let go meanwhile is dropped.
    try {
      if (arriving.dropped || stream.gone || this.#context.requests.closed) return stream.end();
      if (parsed === undefined) {
        stream.send(rpcError(rpcId, RPC_ERROR.internal));
        return stream.end();
      }
      if (!parsed.success) return this.#refuse(call, stream, issuesOf(parsed.error.issues));
      this.#take(call, stream, parsed.data);
    } finally {
      arriving.leave();
    }
  }

  #refuse(call: DeclaredCall, stream: EventStream, issues: ChannelRefusal['issues']): void {
    const refusal: ChannelRefusal = deepFrozen({
      connection: call.connection,
      message: call.name,
      kind: call.message.kind,
      arguments: call.args,
      issues,
      at: this.#context.clock().toISOString(),
      meta: call.meta,
    });
    this.#context.sinks.callRefused(refusal);
    const lines = issues.map(
      ({ path, message }) => `- ${path.length === 0 ? 'input' : path.join('.')}: ${message}`,
    );
    stream.send(
      rpcResult(call.rpcId, {
        isError: true,
        content: [{ type: 'text', text: ['The input does not fit:', ...lines].join('\n') }],
      }),
    );
    stream.end();
  }

  /** A call whose input fits: a notice delivered, a request opened. */
  #take(call: DeclaredCall, stream: EventStream, input: unknown): void {
    const record: ChannelCall = deepFrozen({
      id: this.#context.idOf({
        connection: call.connection,
        message: call.name,
        meta: call.meta,
      }),
      connection: call.connection,
      message: call.name,
      kind: call.message.kind,
      input,
      arguments: call.args,
      since: this.#context.clock().toISOString(),
      meta: call.meta,
    });
    if (call.message.kind === 'notice') {
      this.#context.sinks.notice(record);
      stream.send(
        rpcResult(call.rpcId, { content: [{ type: 'text', text: 'Delivered to the app.' }] }),
      );
      stream.end();
      return;
    }
    const progressToken = call.meta.progressToken;
    this.#context.requests.open({
      call: record,
      rpcId: call.rpcId,
      output: call.message.output as unknown as Schema,
      progressToken: isJsonRpcId(progressToken) ? progressToken : undefined,
      stream,
    });
  }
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
  };
}

/** The version asked for when the runtime speaks it, else the newest it speaks. */
function protocolVersionFor(params: unknown): string {
  const asked = isObject(params) ? params.protocolVersion : undefined;
  const spoken: readonly string[] = PROTOCOL_VERSIONS;
  return typeof asked === 'string' && spoken.includes(asked) ? asked : (spoken.at(-1) ?? '');
}

const CONNECTION_LOST = Symbol('the connection was lost');

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bearerToken(header: string | undefined): string | undefined {
  return /^Bearer (\S+)$/.exec(header ?? '')?.[1];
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

function writeJson(response: ServerResponse, status: number, message: object): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(message));
}
