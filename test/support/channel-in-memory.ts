import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

/**
 * MCP calls straight into a channel runtime's `handle`, with no socket: a
 * request double (its JSON-RPC body as a stream, a bearer token, no
 * `Origin`) and a response double that records what the runtime wrote. The
 * core's unit tests and the interleavings run on fake timers with it, and
 * stay deterministic: nothing waits on the network.
 */

/** What serves one HTTP request: a runtime's `handle`. */
export type ChannelHandle = (request: IncomingMessage, response: ServerResponse) => void;

/** A message of an event stream, and when it was written, by the clock. */
export interface WrittenEvent {
  readonly at: number;
  readonly message: unknown;
}

/** A request made in memory, as the runtime answered it so far. */
export interface InMemoryExchange {
  /** The status the runtime wrote; `undefined` while it wrote none. */
  readonly status: number | undefined;
  /** The answer's headers, by their names in lower case. */
  readonly headers: Readonly<Record<string, string>>;
  /** The JSON body of an answer that is not an event stream, or its text when it is no JSON; `undefined` for none. */
  readonly body: unknown;
  /** Each event of an event stream, parsed: the JSON-RPC messages the runtime sent. */
  readonly frames: readonly unknown[];
  /** Those events, each with the time it was written. */
  readonly events: readonly WrittenEvent[];
  /** Whether the runtime ended the response. */
  readonly ended: boolean;
  /** Whether the connection is gone with the response not ended: the runtime destroyed it, or the agent closed it. */
  readonly destroyed: boolean;
  /** How many bytes of the body the runtime took. */
  readonly pulled: number;
  /** Whether the runtime destroyed the request. */
  readonly requestDestroyed: boolean;
  /** Closes the connection, as the agent closing the call's connection. */
  close(): void;
  /** Sends the last chunk of a body held back (`bodyHeld`): its check can begin. */
  release(): void;
  /** Sends one more chunk of a body begun with `openBody`. */
  push(chunk: string): void;
  /** Ends a body begun with `openBody`. */
  finish(): void;
}

/** A `tools/call`, as the agent sends it. */
export interface InMemoryCall {
  /** The bearer token: the launch's. */
  readonly token: string;
  /** The message's name: the tool called. */
  readonly message: string;
  /** The call's arguments; `{}` when left out. */
  readonly arguments?: unknown;
  /** The call's `_meta`; none when left out. */
  readonly meta?: Record<string, unknown>;
  /** The call's JSON-RPC id; 1 when left out. */
  readonly rpcId?: string | number;
  /** Whether the body's last chunk is kept until `release()`: the call accepted, its check not begun. */
  readonly bodyHeld?: boolean;
}

/** How a request differs from a `POST /channel` with a token and a whole JSON body; each left out changes nothing. */
export interface InMemoryRequest {
  /** The path, `/channel` when left out. */
  readonly path?: string;
  /** The method, `POST` when left out. */
  readonly method?: string;
  /** More headers, their names in lower case; one given `undefined` is left out of the request. */
  readonly headers?: Readonly<Record<string, string | undefined>>;
  /** The session id the request carries. */
  readonly sessionId?: string;
  /** The body, as it is, in place of the message's JSON. */
  readonly text?: string;
  /** Whether the body is only what the test pushes, from this first chunk on, until `finish()`. */
  readonly openBody?: string;
  /** Whether something before the runtime read the body to its end, as an app's body parser does. */
  readonly parsed?: boolean;
  /** The length the request declares, whatever its body's. */
  readonly declaredLength?: number;
  /** Told each event as the runtime writes it, inside the runtime's step. */
  readonly onEvent?: (message: unknown) => void;
}

/** The response double: what `openEventStream` and the runtime's answers use of a `ServerResponse`. */
class RecordedResponse extends EventEmitter {
  statusCode: number | undefined;
  headersSent = false;
  writableEnded = false;
  writableFinished = false;
  destroyed = false;
  readonly socket = { writable: true };
  readonly req: BodyStream;
  readonly headers: Record<string, string> = {};
  readonly events: WrittenEvent[] = [];
  readonly frames: unknown[] = [];
  body: unknown;
  readonly #onEvent: (message: unknown) => void;

  constructor(req: BodyStream, onEvent: (message: unknown) => void) {
    super();
    this.req = req;
    this.#onEvent = onEvent;
  }

  setHeader(name: string, value: string | number): this {
    this.headers[name.toLowerCase()] = String(value);
    return this;
  }

  writeHead(status: number, headers: Record<string, string | number> = {}): this {
    this.statusCode = status;
    this.headersSent = true;
    for (const [name, value] of Object.entries(headers)) this.setHeader(name, value);
    return this;
  }

  flushHeaders(): void {}

  write(chunk: string): boolean {
    const type = this.headers['content-type'];
    if (type?.startsWith('text/plain') === true) this.body = chunk;
    if (type?.startsWith('application/json') === true) this.body = jsonOrText(chunk);
    for (const line of chunk.split('\n')) {
      if (!line.startsWith('data: ')) continue;
      const message: unknown = JSON.parse(line.slice('data: '.length));
      this.frames.push(message);
      this.events.push({ at: Date.now(), message });
      this.#onEvent(message);
    }
    return true;
  }

  end(chunk?: string): this {
    if (this.writableEnded) return this;
    if (chunk !== undefined && chunk !== '') this.body = jsonOrText(chunk);
    this.writableEnded = true;
    this.writableFinished = true;
    // As Node tells them: after the step that ended the response.
    process.nextTick(() => {
      this.emit('finish');
      this.emit('close');
    });
    return this;
  }

  /** The runtime destroys the response: its socket gone at once, its close told after the step. */
  destroy(): this {
    this.drop();
    return this;
  }

  /** The agent closes the connection: the socket gone at once, its close told after the step, as Node tells it. */
  drop(): void {
    if (this.destroyed || this.writableEnded) return;
    this.destroyed = true;
    this.socket.writable = false;
    process.nextTick(() => this.emit('close'));
  }
}

function jsonOrText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The request double: its body as a stream that counts what is taken of it. */
class BodyStream extends Readable {
  readonly headers: Record<string, string>;
  readonly method: string;
  readonly url: string;
  /** Its connection: gone with a request not read whole, or as the client closes it. */
  readonly socket = Object.assign(new EventEmitter(), { destroyed: false });
  pulled = 0;

  constructor(url: string, method: string, headers: Record<string, string>) {
    super({ read() {} });
    this.url = url;
    this.method = method;
    this.headers = headers;
  }

  /** Counts each chunk as it is given out, however it is read: Node tells `data` for every one. */
  override emit(name: string | symbol, ...args: unknown[]): boolean {
    if (name === 'data') this.pulled += (args[0] as Buffer).length;
    return super.emit(name, ...args);
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    if (!this.readableEnded) this.loseConnection();
    done(error);
  }

  /** The connection is gone, its close told after the step. */
  loseConnection(): void {
    if (this.socket.destroyed) return;
    this.socket.destroyed = true;
    process.nextTick(() => this.socket.emit('close'));
  }

  /** Sends more of the body, or its end; nothing once the request is destroyed. */
  more(chunk: string | null): void {
    if (!this.destroyed) this.push(chunk);
  }
}

/**
 * Sends one request to a runtime: a POST with the token and the JSON body.
 *
 * @param handle - The runtime's `handle`.
 * @param token - The bearer token; `null` for a request with none.
 * @param message - The JSON-RPC message.
 * @param bodyHeld - Whether the body's last chunk waits for `release()`.
 * @param given - How the request differs from the plain one: see {@link InMemoryRequest}.
 * @returns What the runtime answers, as it answers it.
 */
export function sendInMemory(
  handle: ChannelHandle,
  token: string | null,
  message: unknown,
  bodyHeld = false,
  given: InMemoryRequest = {},
): InMemoryExchange {
  const text = given.text ?? JSON.stringify(message);
  const request = new BodyStream(given.path ?? '/channel', given.method ?? 'POST', {
    ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    'content-type': 'application/json',
    ...(given.sessionId === undefined ? {} : { 'mcp-session-id': given.sessionId }),
    // As every client does: a body is announced, by its length or as chunks.
    ...(given.declaredLength !== undefined
      ? { 'content-length': String(given.declaredLength) }
      : text === '' && given.openBody === undefined
        ? {}
        : { 'transfer-encoding': 'chunked' }),
    ...definedOf(given.headers),
  });
  const response = new RecordedResponse(request, given.onEvent ?? (() => {}));
  const half = Math.floor(text.length / 2);
  let released = !bodyHeld;
  if (given.openBody !== undefined) request.more(given.openBody);
  else if (bodyHeld) request.more(text.slice(0, half));
  else {
    request.more(text);
    request.more(null);
  }
  const serve = () =>
    handle(request as unknown as IncomingMessage, response as unknown as ServerResponse);
  if (given.parsed === true) request.resume().once('end', serve);
  else serve();
  return {
    get status() {
      return response.statusCode;
    },
    headers: response.headers,
    get body() {
      return response.body;
    },
    frames: response.frames,
    events: response.events,
    get ended() {
      return response.writableEnded;
    },
    get destroyed() {
      return response.destroyed;
    },
    get pulled() {
      return request.pulled;
    },
    get requestDestroyed() {
      return request.destroyed;
    },
    close() {
      // As Node does it: a request not answered yet goes with its connection.
      if (!response.writableEnded) request.destroy();
      request.loseConnection();
      response.drop();
    },
    release() {
      if (released) return;
      released = true;
      request.more(text.slice(half));
      request.more(null);
    },
    push: (chunk) => request.more(chunk),
    finish: () => request.more(null),
  };
}

function definedOf(
  headers: Readonly<Record<string, string | undefined>> | undefined,
): Record<string, string> {
  const given = Object.entries(headers ?? {});
  return Object.fromEntries(
    given.filter((each): each is [string, string] => each[1] !== undefined),
  );
}

/**
 * Makes a `tools/call` of a message in memory.
 *
 * @param handle - The runtime's `handle`.
 * @param call - See {@link InMemoryCall}.
 */
export function callInMemory(handle: ChannelHandle, call: InMemoryCall): InMemoryExchange {
  const params: Record<string, unknown> = { name: call.message, arguments: call.arguments ?? {} };
  if (call.meta !== undefined) params._meta = call.meta;
  return sendInMemory(
    handle,
    call.token,
    { jsonrpc: '2.0', id: call.rpcId ?? 1, method: 'tools/call', params },
    call.bodyHeld === true,
  );
}

/**
 * Sends `notifications/cancelled` for a call, as the agent does on an Esc.
 *
 * @param handle - The runtime's `handle`.
 * @param token - The bearer token of the call's launch.
 * @param rpcId - The call's JSON-RPC id.
 */
export function cancelInMemory(
  handle: ChannelHandle,
  token: string,
  rpcId: string | number,
): InMemoryExchange {
  return sendInMemory(handle, token, {
    jsonrpc: '2.0',
    method: 'notifications/cancelled',
    params: { requestId: rpcId },
  });
}

/** The result frame of a call among its frames: the one that is no message with a method. */
export function resultFrameOf(exchange: InMemoryExchange): unknown {
  return exchange.frames.find((frame) => (frame as { method?: unknown }).method === undefined);
}
