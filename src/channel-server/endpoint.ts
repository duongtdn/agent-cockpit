import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { Channel, Notice, Request } from '../channel/index.js';
import { type LoopTool, loopToolOf } from '../shared/channel-shape.js';
import { issuesOf } from '../shared/cockpit-error.js';
import { deepFrozen } from '../shared/deep-frozen.js';
import type { Assignments, Checked, EndingCall } from './assignments.js';
import { BodyAlreadyReadError, type BodyLimits, readBodyWhole, readBodyWithin } from './body.js';
import type { Caller, RefusedCaller, ServedCaller } from './caller.js';
import type { ChannelCallOrigin, ChannelServerOptions } from './channel-server.js';
import type { Tool } from './declaration-check.js';
import { type EventStream, openEventStream } from './event-stream.js';
import type { AcceptedArrival, Arrival, HeldCalls } from './held-calls.js';
import {
  classify,
  isJsonRpcId,
  type JsonRpcId,
  type JsonRpcMessage,
  RPC_ERROR,
  rpcError,
  rpcResult,
} from './json-rpc.js';
import type { OpenRequests, Schema } from './open-requests.js';
import type { ChannelCall, ChannelLoopCall, ChannelRefusal, ChannelSinks } from './records.js';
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

/** The loop's own arguments, checked as a message's input is: the id a result or a failure names, a failure's reason. */
const ASSIGNMENT_ID = z.string();
const FAILURE_REASON = z.string().min(1);

/** What the endpoint is made of. */
export interface EndpointContext {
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

/**
 * The channel's MCP endpoint over HTTP: which request is let in, what each
 * message of it is, and a tool's call from its arguments to its answer. It
 * keeps nothing of its own between two requests.
 */
export class Endpoint {
  readonly #context: EndpointContext;

  /** @param context - See {@link EndpointContext}. */
  constructor(context: EndpointContext) {
    this.#context = context;
  }

  /**
   * Serves one HTTP request.
   *
   * @returns A promise fulfilled once it is answered, or its call held open. It never rejects.
   */
  async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (this.#context.held.closed) return this.#turnAway(response, 503);
    const arrival = this.#context.held.accept();
    try {
      await this.#serve(request, response, arrival);
    } catch (cause) {
      this.#context.reportFailure(cause);
      if (!response.headersSent) this.#turnAway(response, 500);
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
      return this.#turnAway(response, 500);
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
    if (request.method !== 'POST') return this.#turnAway(response, 405);
    const { body: limits } = this.#context;
    const read = await (limits === undefined
      ? readBodyWhole(request, MAX_BODY_BYTES)
      : readBodyWithin(request, limits));
    if ('text' in read) return { client, text: read.text };
    // The agent left while it sent the body: nothing to say.
    if (read.failed === 'lost') return;
    if (read.failed === 'already-read') throw new BodyAlreadyReadError();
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

  /**
   * Answers a request the runtime itself refuses or fails, its body perhaps
   * unread; where bodies have limits, its connection is closed.
   */
  #turnAway(response: ServerResponse, status: number): undefined {
    if (this.#context.body === undefined) return answer(response, status);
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
    ...allowedAt(refused),
    ...(text === undefined ? {} : { 'content-type': 'text/plain; charset=utf-8' }),
  });
  // Read whole, or its client gone: there is nothing to leave open.
  if (cut === undefined || cut.readableEnded || cut.destroyed) {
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
function answer(response: ServerResponse, status: number): undefined {
  response.writeHead(status, allowedAt(status)).end();
  return undefined;
}

/** What a 405 says beside its status: the one method served. */
function allowedAt(status: number): Record<string, string> {
  return status === 405 ? { allow: 'POST' } : {};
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
