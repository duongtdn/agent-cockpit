import {
  createServer,
  request as httpRequest,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { assignment, defineChannel, notice, request } from '../../src/channel/index.ts';
import {
  type ChannelServer,
  type ChannelServerOptions,
  type ChannelSinks,
  createChannelServer,
} from '../../src/channel-server/index.ts';
import { PATIENCE } from './patience.ts';

/**
 * The channel's runtime served on loopback, and a real HTTP client of it:
 * `fetch`, as an agent's MCP client calls it, and `node:http` for what
 * `fetch` cannot do. No session, no driver, no tmux: a stub `authenticate`
 * maps two tokens no session owns to two connections.
 */

/** A token no session owns, which the stub `authenticate` takes as the connection `launch-1`. */
export const TOKEN = 'a-token-no-session-owns';
/** Another, the connection `launch-2`: a second MCP client. */
export const OTHER_TOKEN = 'another-launch-token';

/**
 * The interval of a request's progress the tests give the runtime: how often
 * it writes, not a bound a test waits under (each notification is awaited
 * under `PATIENCE.condition`).
 */
export const PROGRESS_INTERVAL_MS = 20;

/** The first time the stub clock gives; each reading is one second later. */
export const CLOCK_START = Date.parse('2026-11-29T00:00:00.000Z');

/** The declaration most tests serve. */
export const HOUSE = defineChannel({
  publishModel: notice({
    description: 'Publish the house model for the page to show.',
    input: z.object({
      rooms: z.array(z.object({ name: z.string({ error: 'a room name' }) })),
      floors: z.number().default(1),
    }),
  }),
  awaitReview: request({
    description: 'Wait for the person to review the model.',
    input: z.object({ summary: z.string() }),
    output: z.object({ approved: z.boolean(), note: z.string().default('') }),
  }),
});

/**
 * A declaration with assignments, which the loop's tests serve: a notice, a
 * request, and two kinds of assignment. The defaults tell the value as a
 * schema gave it from the value as sent; `grade`'s output is no object.
 */
export const QUEST = defineChannel({
  say: notice({
    description: 'Say something to the person.',
    input: z.object({ text: z.string() }),
  }),
  ask: request({
    description: 'Ask the person a question.',
    input: z.object({ question: z.string() }),
    output: z.object({ answer: z.string() }),
  }),
  check: assignment({
    description: 'Check a piece of code.',
    input: z.object({ code: z.string(), strict: z.boolean().default(false) }),
    output: z.object({ passed: z.boolean(), notes: z.string().default('') }),
  }),
  grade: assignment({
    description: 'Grade an answer from 0 to 10.',
    input: z.object({ answer: z.string() }),
    output: z.int().min(0).max(10),
  }),
});

/** A UUID as `randomUUID` writes it (version 4). */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** One sink call: the sink's name and the record it was told. */
export type Told = [sink: keyof ChannelSinks, record: unknown];

/** Sinks that record each call in a list, in order. */
export function recordingSinks(told: Told[]): ChannelSinks {
  return {
    notice: (call) => told.push(['notice', call]),
    requestOpened: (call) => told.push(['requestOpened', call]),
    requestSettled: (settlement) => told.push(['requestSettled', settlement]),
    callRefused: (refusal) => told.push(['callRefused', refusal]),
    assignmentQueued: (assignment) => told.push(['assignmentQueued', assignment]),
    assignmentTaken: (assignment) => told.push(['assignmentTaken', assignment]),
    assignmentSettled: (assignment) => told.push(['assignmentSettled', assignment]),
    presenceChanged: (presence) => told.push(['presenceChanged', presence]),
    loopCalled: (call) => told.push(['loopCalled', call]),
  };
}

/** The records one sink was told, in order: each a call, a refusal or a settlement, all with an `id` but refusals. */
export function toldOf<Fact = { id: string }>(told: readonly Told[], sink: Told[0]): Fact[] {
  return told.filter(([name]) => name === sink).map(([, record]) => record as Fact);
}

/** The runtime, listening, with what it told and what it reported. */
export interface ServedChannel {
  readonly server: ChannelServer;
  /** `http://127.0.0.1:<port>` */
  readonly base: string;
  readonly port: number;
  /** Every sink call, in order. */
  readonly told: Told[];
  /** Every cause given to `reportFailure`. */
  readonly failures: unknown[];
  /** Every token `authenticate` was asked about, in order. */
  readonly authenticated: string[];
  /** How many responses lost their connection before they finished. */
  lost(): number;
}

const served = new Set<{ readonly http: Server; readonly server: ChannelServer }>();

/**
 * Creates the runtime with {@link HOUSE}, the stub `authenticate`, a stub
 * clock, a sink recorder and {@link PROGRESS_INTERVAL_MS}, and serves it on
 * `127.0.0.1`. Options override any of these.
 *
 * @param overrides - The runtime's options.
 * @param requestsAConnection - How many requests a connection serves; any number by default.
 */
export async function serveChannel(
  overrides: Partial<ChannelServerOptions> = {},
  requestsAConnection = 0,
): Promise<ServedChannel> {
  const told: Told[] = [];
  const failures: unknown[] = [];
  const authenticated: string[] = [];
  let readings = 0;
  let lost = 0;
  const server = createChannelServer({
    declaration: HOUSE,
    serverInfo: { name: 'house', version: '0.0.0' },
    authenticate: (token) => {
      authenticated.push(token);
      return connectionOf(token);
    },
    sinks: recordingSinks(told),
    reportFailure: (cause) => failures.push(cause),
    clock: () => new Date(CLOCK_START + 1000 * readings++),
    progressIntervalMs: PROGRESS_INTERVAL_MS,
    ...overrides,
  });
  const http = createServer((incoming, response: ServerResponse) => {
    response.on('close', () => {
      if (!response.writableFinished) lost += 1;
    });
    server.handle(incoming, response);
  });
  http.maxRequestsPerSocket = requestsAConnection;
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  served.add({ http, server });
  const { port } = http.address() as AddressInfo;
  return {
    server,
    base: `http://127.0.0.1:${port}`,
    port,
    told,
    failures,
    authenticated,
    lost: () => lost,
  };
}

/** The stub `authenticate`'s map: a plain lookup, no session behind it. */
export function connectionOf(token: string): string | undefined {
  if (token === TOKEN) return 'launch-1';
  if (token === OTHER_TOKEN) return 'launch-2';
  return undefined;
}

/** Closes every runtime served and its HTTP server, and every connection still open: for `afterEach`. */
export async function closeServedChannels(): Promise<void> {
  for (const entry of served) {
    entry.server.close();
    entry.http.closeAllConnections();
    await new Promise<void>((resolve) => entry.http.close(() => resolve()));
  }
  served.clear();
}

/** How a call presents itself. */
export interface RpcOptions {
  /** The bearer token; {@link TOKEN} when left out, none when `null`. */
  readonly token?: string | null;
  readonly headers?: Record<string, string>;
  readonly path?: string;
  readonly signal?: AbortSignal;
}

/** Posts a JSON-RPC message as the agent's MCP client does. */
export function rpc(base: string, message: unknown, options: RpcOptions = {}): Promise<Response> {
  return post(base, JSON.stringify(message), options);
}

/** Posts a body as it is. */
export function post(base: string, body: string, options: RpcOptions = {}): Promise<Response> {
  const token = options.token === undefined ? TOKEN : options.token;
  return fetch(new URL(options.path ?? '/', base), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      ...options.headers,
    },
    body,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
}

/** Posts a JSON-RPC request and reads its JSON answer. */
export async function rpcJson(
  base: string,
  message: unknown,
  options: RpcOptions = {},
): Promise<{ status: number; body: unknown }> {
  const response = await rpc(base, message, options);
  return { status: response.status, body: await response.json() };
}

/** A `tools/call` request as the pinned agent sends it. */
export function toolCall(
  id: string | number,
  name: string,
  args?: unknown,
  meta?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: {
      name,
      ...(args === undefined ? {} : { arguments: args }),
      ...(meta === undefined ? {} : { _meta: meta }),
    },
  };
}

/** A `notifications/cancelled` for a call's JSON-RPC id. */
export function cancellation(requestId: unknown): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    method: 'notifications/cancelled',
    params: { requestId, reason: 'AbortError: user-cancel' },
  };
}

/** What a stream gave next: an event's message, or its end. */
export const END = Symbol('the end of the stream');

/** A reader of an event stream's `data:` events as they arrive. */
export interface EventReader {
  /** The next event's message parsed, or {@link END}; rejects when none comes within `PATIENCE.condition`. */
  next(): Promise<unknown>;
  /** Every event until the end, then {@link END} last. */
  rest(): Promise<unknown[]>;
}

/** Reads an event stream's body. */
export function readEvents(response: Response): EventReader {
  if (response.body === null) throw new Error('The response has no body.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const queued: unknown[] = [];
  let buffer = '';
  let ended = false;
  async function fill(): Promise<void> {
    while (queued.length === 0 && !ended) {
      const { value, done } = await reader.read();
      if (done) {
        ended = true;
        queued.push(END);
        return;
      }
      buffer += value;
      for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = block
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice('data:'.length).trimStart())
          .join('\n');
        if (data !== '') queued.push(JSON.parse(data));
      }
    }
  }
  async function next(): Promise<unknown> {
    if (queued.length === 0 && ended) return END;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('No event came within the patience of a condition.')),
        PATIENCE.condition,
      );
    });
    try {
      await Promise.race([fill(), late]);
    } finally {
      clearTimeout(timer);
    }
    return queued.shift();
  }
  return {
    next,
    async rest() {
      const all: unknown[] = [];
      for (;;) {
        const event = await next();
        all.push(event);
        if (event === END) return all;
      }
    },
  };
}

/** A progress notification as the runtime writes it. */
export function progressEvent(progressToken: string | number, progress: number) {
  return { jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken, progress } };
}

/** A result event of a call. */
export function resultEvent(id: string | number, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}

/** A text result, as the agent reads it. */
export function textResult(text: string) {
  return { content: [{ type: 'text', text }] };
}

/** A tool error, as the agent reads it. */
export function toolError(text: string) {
  return { isError: true, content: [{ type: 'text', text }] };
}

/** A point a step is held at until the test releases it. */
export interface Gate {
  /** Resolves once a step reached the gate. */
  readonly entered: Promise<void>;
  /** Called by the held step: resolves when released. */
  wait(): Promise<void>;
  release(): void;
}

/** Creates a {@link Gate}. */
export function gate(): Gate {
  let enter = () => {};
  let release = () => {};
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    entered,
    wait() {
      enter();
      return released;
    },
    release,
  };
}

/** A raw HTTP request, for what `fetch` cannot do: a body that never ends, a socket destroyed. */
export interface RawRequest {
  /** Resolves with the response's status once it arrives. */
  readonly status: Promise<number>;
  write(chunk: string | Buffer): void;
  end(): void;
  destroy(): void;
}

/** Sends a raw `POST /` to the runtime, its body written by the test. */
export function rawRequest(port: number, headers: OutgoingHttpHeaders): RawRequest {
  const sent = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/', headers });
  sent.on('error', () => {});
  const status = new Promise<number>((resolve) => {
    sent.on('response', (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
  });
  sent.flushHeaders();
  return {
    status,
    write: (chunk) => sent.write(chunk),
    end: () => sent.end(),
    destroy: () => sent.destroy(),
  };
}
