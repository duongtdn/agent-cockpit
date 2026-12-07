import { request } from 'node:http';

/** The app channel's server, as the launch's MCP configuration names it. */
export interface ChannelServer {
  /** The server's name: the middle of its tools' names, `mcp__<name>__<message>`. */
  readonly name: string;
  /** Where its calls are posted. */
  readonly url: string;
  /** The headers each of its calls carries: the launch's token. */
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * Reads the launch's MCP configuration: one HTTP server, the app's
 * channel, as the cockpit writes it.
 *
 * @param text - The configuration file's content.
 * @returns The server.
 * @throws `Error` for a configuration of anything but one HTTP server with
 * its URL and headers: the fake agent calls no other.
 */
export function parseChannelServer(text: string): ChannelServer {
  const servers = Object.entries(
    (JSON.parse(text) as { mcpServers?: Record<string, unknown> }).mcpServers ?? {},
  );
  const [[name, server] = []] = servers;
  const candidate = (server ?? {}) as Record<string, unknown>;
  if (
    servers.length !== 1 ||
    name === undefined ||
    candidate.type !== 'http' ||
    typeof candidate.url !== 'string' ||
    typeof candidate.headers !== 'object' ||
    candidate.headers === null
  ) {
    throw new Error("the launch's --mcp-config names no one HTTP server for the app's channel");
  }
  return {
    name,
    url: candidate.url,
    headers: candidate.headers as Record<string, string>,
  };
}

/** A call of the channel the agent made, waiting for its answer. */
export interface ChannelCalling {
  /**
   * Fulfilled with what answered the call: a result on its stream, or an
   * answer that is no stream. Never while the stream is open, once it
   * closed with no result (the agent does not notice), or once the call
   * was cancelled.
   */
  readonly answered: Promise<string>;
  /**
   * Cancels the call as the agent does on Esc: `notifications/cancelled`
   * for its id, its connection left open. What the server answers after is
   * not taken; a cancellation the server does not take changes nothing.
   */
  cancel(): Promise<void>;
}

/** The JSON-RPC id of the call: the agent's MCP client numbers its requests, the call one of them. */
const CALL_RPC_ID = 2;

/**
 * Posts a `tools/call` of a channel's message, as the agent's MCP client
 * does: the server's headers, `_meta` naming the call by the agent's id of
 * it, its progress token the call's JSON-RPC id.
 *
 * @param server - The channel's server.
 * @param call - The message, its arguments and the agent's id of the call.
 * @returns The call, on its way.
 */
export function callChannel(
  server: ChannelServer,
  call: { readonly message: string; readonly input: unknown; readonly ref: unknown },
): ChannelCalling {
  let cancelled = false;
  let answer: (what: string) => void = () => {};
  const answered = new Promise<string>((resolve) => {
    answer = (what) => {
      if (!cancelled) resolve(what);
    };
  });
  const posting = post(server, {
    jsonrpc: '2.0',
    id: CALL_RPC_ID,
    method: 'tools/call',
    params: {
      name: call.message,
      arguments: call.input,
      _meta: { 'claudecode/toolUseId': call.ref, progressToken: CALL_RPC_ID },
    },
  });
  let responded = false;
  posting.on('response', (response) => {
    responded = true;
    if (!isEventStream(response.statusCode, response.headers['content-type'])) {
      answer(`the channel's call was answered the status ${response.statusCode} with no stream`);
      response.resume();
      return;
    }
    let buffer = '';
    response.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk;
      const events = buffer.split('\n\n');
      buffer = events.pop() ?? '';
      if (events.some(isResultOfTheCall)) answer("a result on the channel's call's stream");
    });
    // A stream that closes, or breaks, with no result: the agent waits on, as it does.
    response.on('error', () => {});
  });
  posting.on('error', (error) => {
    if (!responded) answer(`the channel's call could not be posted (${error.message})`);
  });
  return {
    answered,
    async cancel() {
      cancelled = true;
      const cancelling = post(server, {
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: CALL_RPC_ID, reason: 'AbortError: user-cancel' },
      });
      await new Promise<void>((resolve) => {
        cancelling.on('response', (response) => {
          response.resume();
          response.on('end', resolve);
          response.on('error', () => resolve());
        });
        cancelling.on('error', () => resolve());
      });
    },
  };
}

/** Posts a JSON-RPC message on a connection of its own. */
function post(server: ChannelServer, message: object) {
  const posting = request(server.url, {
    method: 'POST',
    agent: false,
    headers: {
      ...server.headers,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
  });
  posting.end(JSON.stringify(message));
  return posting;
}

function isEventStream(status: number | undefined, type: string | undefined): boolean {
  return status === 200 && type?.startsWith('text/event-stream') === true;
}

/** Whether an event of the stream is the call's answer: a JSON-RPC response of its id. */
function isResultOfTheCall(event: string): boolean {
  const data = event
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).trimStart())
    .join('\n');
  if (data === '') return false;
  const message = JSON.parse(data) as Record<string, unknown>;
  return message.id === CALL_RPC_ID && ('result' in message || 'error' in message);
}
