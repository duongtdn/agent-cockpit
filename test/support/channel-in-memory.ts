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

/** A request made in memory, as the runtime answered it so far. */
export interface InMemoryExchange {
  /** The status the runtime wrote; `undefined` while it wrote none. */
  readonly status: number | undefined;
  /** The JSON body of an answer that is not an event stream; `undefined` for none. */
  readonly body: unknown;
  /** Each event of an event stream, parsed: the JSON-RPC messages the runtime sent. */
  readonly frames: readonly unknown[];
  /** Whether the runtime ended the response. */
  readonly ended: boolean;
  /** Closes the connection, as the agent closing the call's connection. */
  close(): void;
  /** Sends the last chunk of a body held back (`bodyHeld`): its check can begin. */
  release(): void;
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

/** The response double: what `openEventStream` and the runtime's answers use of a `ServerResponse`. */
class RecordedResponse extends EventEmitter {
  statusCode: number | undefined;
  headersSent = false;
  writableEnded = false;
  writableFinished = false;
  destroyed = false;
  readonly socket = { writable: true };
  readonly frames: unknown[] = [];
  body: unknown;

  writeHead(status: number): this {
    this.statusCode = status;
    this.headersSent = true;
    return this;
  }

  flushHeaders(): void {}

  write(chunk: string): boolean {
    for (const line of chunk.split('\n')) {
      if (line.startsWith('data: ')) this.frames.push(JSON.parse(line.slice('data: '.length)));
    }
    return true;
  }

  end(chunk?: string): this {
    if (this.writableEnded) return this;
    if (chunk !== undefined && chunk !== '') this.body = JSON.parse(chunk);
    this.writableEnded = true;
    this.writableFinished = true;
    // As Node tells them: after the step that ended the response.
    process.nextTick(() => {
      this.emit('finish');
      this.emit('close');
    });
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

/**
 * Sends one request to a runtime: a POST with the token and the JSON body.
 *
 * @param handle - The runtime's `handle`.
 * @param token - The bearer token.
 * @param message - The JSON-RPC message.
 * @param bodyHeld - Whether the body's last chunk waits for `release()`.
 * @returns What the runtime answers, as it answers it.
 */
export function sendInMemory(
  handle: ChannelHandle,
  token: string,
  message: unknown,
  bodyHeld = false,
): InMemoryExchange {
  const text = JSON.stringify(message);
  const request = new Readable({ read() {} }) as Readable & {
    headers: Record<string, string>;
    method: string;
    url: string;
  };
  request.headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  request.method = 'POST';
  request.url = '/channel';
  const response = new RecordedResponse();
  const half = Math.floor(text.length / 2);
  let released = !bodyHeld;
  if (bodyHeld) request.push(text.slice(0, half));
  else {
    request.push(text);
    request.push(null);
  }
  handle(request as unknown as IncomingMessage, response as unknown as ServerResponse);
  return {
    get status() {
      return response.statusCode;
    },
    get body() {
      return response.body;
    },
    frames: response.frames,
    get ended() {
      return response.writableEnded;
    },
    close: () => response.drop(),
    release() {
      if (released) return;
      released = true;
      request.push(text.slice(half));
      request.push(null);
    },
  };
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

/** The result frame of a call among its frames: the one that is no progress notification. */
export function resultFrameOf(exchange: InMemoryExchange): unknown {
  return exchange.frames.find(
    (frame) => (frame as { method?: unknown }).method !== 'notifications/progress',
  );
}
