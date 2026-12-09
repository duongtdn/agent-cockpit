import type { IncomingMessage, ServerResponse } from 'node:http';
import { channelLaunchOptions, THIRTY_DAYS_MS } from './channel-agent.ts';

/**
 * An MCP server of the test's own, for the contract rows of how the agent
 * meets one: its timeouts, its annotations, its restart. It speaks the
 * streamable HTTP transport the agent's client uses, served on a hook
 * receiver's `/channel` path, where the guard lets an `http` server be,
 * and named in an MCP configuration written as the driver writes the
 * channel's. Each `tools/call` waits for the test, which answers it, sends
 * its headers or progress, or ends its connection as a dead server would.
 */

/** A tool the double lists. */
export interface DoubleTool {
  readonly name: string;
  /** Its annotations, as MCP gives them; none by default. */
  readonly annotations?: { readonly readOnlyHint?: boolean };
}

/** A `tools/call` the agent made, open until the test settles it. */
export interface DoubleCall {
  /** The tool called. */
  readonly name: string;
  /** When it arrived, `Date.now()`. */
  readonly at: number;
  /** Sends the event stream's headers at once: the call's first bytes. */
  openStream(): void;
  /** Sends one progress notification on the call's stream, opened first if it is not. */
  progress(): void;
  /** Answers the call with a text result. */
  answer(text: string): void;
  /** Ends the call's connection with no answer, as a server that died does. */
  endWithoutAnswer(): void;
  /** Tells whether the call's connection is still open: neither side closed it. */
  isOpen(): boolean;
}

/** What the double is made with. */
export interface McpDoubleOptions {
  /** The tools it lists. */
  readonly tools: readonly DoubleTool[];
  /**
   * The configuration's `timeout` for the server, in milliseconds, or
   * `'none'` for no such field; 30 days by default, as the driver writes the channel's.
   */
  readonly timeout?: number | 'none';
}

/** The double: its handler for a receiver's `/channel`, what it saw, and how a launch names it. */
export interface McpDouble {
  /** Hands it a request, as `HookReceiver.serveChannel` does. */
  handle(request: IncomingMessage, response: ServerResponse): void;
  /** The JSON-RPC methods of every request and notification it received, in order. */
  readonly methods: string[];
  /** Every `tools/call` received, in order. */
  readonly calls: DoubleCall[];
  /** Waits for the next `tools/call` not yet taken. */
  nextCall(): Promise<DoubleCall>;
  /**
   * Writes the MCP configuration that names the double at an address, in
   * the run's root, read-only, as the driver writes the channel's.
   *
   * @param root - The run's root.
   * @param address - The receiver's address, `http://127.0.0.1:<port>`.
   * @returns The options a launch adds: the configuration, and only its servers.
   */
  launchOptions(root: string, address: string): string[];
}

/** The server's name in the configuration: the agent's tools are `mcp__probe__<tool>`. */
const NAME = 'probe';

/** The MCP protocol version the double speaks: the channel's. */
const PROTOCOL_VERSION = '2025-11-25';

/** The bearer token the configuration names: the double reads none. */
const TOKEN = 'mcp-double-token';

/**
 * Makes an MCP double, stateless as the channel's runtime: it opens no
 * session. Nothing listens until it is given to a receiver.
 *
 * @param options - See {@link McpDoubleOptions}.
 */
export function createMcpDouble(options: McpDoubleOptions): McpDouble {
  const { tools, timeout = THIRTY_DAYS_MS } = options;
  const methods: string[] = [];
  const calls: DoubleCall[] = [];
  const untaken: DoubleCall[] = [];
  const waiting: ((call: DoubleCall) => void)[] = [];

  function received(call: DoubleCall): void {
    calls.push(call);
    const waiter = waiting.shift();
    if (waiter) waiter(call);
    else untaken.push(call);
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'POST') return void response.writeHead(405).end();
    let text = '';
    for await (const chunk of request.setEncoding('utf8')) text += chunk;
    const message = JSON.parse(text) as { id?: unknown; method: string; params?: unknown };
    methods.push(message.method);
    if (message.id === undefined) return void response.writeHead(202).end();
    if (message.method === 'tools/call') return received(callOf(message, response));
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify(answerOf(message, tools)));
  }

  return {
    handle: (request, response) => void handle(request, response),
    methods,
    calls,
    nextCall() {
      const call = untaken.shift();
      if (call) return Promise.resolve(call);
      return new Promise((resolve) => waiting.push(resolve));
    },
    launchOptions: (root, address) =>
      channelLaunchOptions(root, NAME, { address, token: TOKEN, timeout }),
  };
}

function answerOf(message: { id?: unknown; method: string }, tools: readonly DoubleTool[]): object {
  const result =
    message.method === 'initialize'
      ? {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: NAME, version: '0.0.0' },
        }
      : message.method === 'tools/list'
        ? {
            tools: tools.map((tool) => ({
              name: tool.name,
              description: `The ${tool.name} tool.`,
              inputSchema: { type: 'object', properties: {} },
              ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
            })),
          }
        : {};
  return { jsonrpc: '2.0', id: message.id, result };
}

function callOf(message: { id?: unknown; params?: unknown }, response: ServerResponse): DoubleCall {
  const params = (message.params ?? {}) as { name?: unknown; _meta?: { progressToken?: unknown } };
  const progressToken = params._meta?.progressToken;
  let streaming = false;
  let progressed = 0;
  let closed = false;
  response.on('close', () => {
    closed = true;
  });
  const openStream = () => {
    if (streaming) return;
    streaming = true;
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    response.flushHeaders();
  };
  const send = (body: object) =>
    response.write(`event: message\ndata: ${JSON.stringify(body)}\n\n`);
  return {
    name: String(params.name),
    at: Date.now(),
    openStream,
    progress() {
      if (closed) return;
      openStream();
      progressed += 1;
      send({
        jsonrpc: '2.0',
        method: 'notifications/progress',
        params: { progressToken, progress: progressed },
      });
    },
    answer(text) {
      const result = {
        jsonrpc: '2.0',
        id: message.id,
        result: { content: [{ type: 'text', text }] },
      };
      if (streaming) {
        send(result);
        response.end();
      } else {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
      }
    },
    endWithoutAnswer() {
      openStream();
      response.socket?.end();
    },
    isOpen: () => !closed,
  };
}
