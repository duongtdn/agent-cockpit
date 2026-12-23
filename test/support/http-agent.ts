import { once } from 'node:events';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { createInterface } from 'node:readline';
import { expect } from 'vitest';
import { toolCall } from './channel-client.ts';
import { eventually } from './eventually.ts';
import { PATIENCE } from './patience.ts';

/**
 * An agent of a hosted cockpit's user over real connections: one for each
 * call it has open, others beside it for all else, as an agent makes them.
 */

/** A call open on a connection of its own. */
export interface OpenCall {
  /** Its result, once it is there. */
  readonly result: () => unknown;
  /** How many pings it brought, each answered on another connection. */
  readonly pings: () => number;
  /** Destroys its connection, as a machine that goes. */
  destroy(): void;
}

/** An agent: a small MCP client over real connections. */
export class HttpAgent {
  readonly #port: number;
  readonly #path: string;
  readonly #token: string;
  #session: string | undefined;
  #ids = 0;
  /** The status each ping's answer was given. */
  readonly answered: (number | undefined)[] = [];

  /**
   * @param port - Where the app's server listens, on 127.0.0.1.
   * @param path - The path of its endpoint: the app's mount, then its key.
   * @param token - The token it sends with each request.
   */
  constructor(port: number, path: string, token: string) {
    this.#port = port;
    this.#path = path;
    this.#token = token;
  }

  async #post(message: Record<string, unknown>, bodyBytes = 0): Promise<IncomingMessage> {
    const sent = httpRequest({
      port: this.#port,
      host: '127.0.0.1',
      // A connection of its own, never one kept from before.
      agent: false,
      method: 'POST',
      path: this.#path,
      headers: {
        authorization: `Bearer ${this.#token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(this.#session === undefined ? {} : { 'mcp-session-id': this.#session }),
      },
    });
    sent.on('error', () => {});
    sent.end(JSON.stringify(message).padEnd(bodyBytes));
    const [response] = (await once(sent, 'response', {
      signal: AbortSignal.timeout(PATIENCE.condition),
    }).catch(() => {
      throw new Error(`No answer came to ${message.method ?? 'the answer of a ping'}.`);
    })) as [IncomingMessage];
    response.on('error', () => {});
    return response;
  }

  /**
   * Begins its session.
   *
   * @param bodyBytes - How large the body is: spaces fill it.
   * @returns The answer's status.
   */
  async begin(bodyBytes = 0): Promise<number | undefined> {
    const answer = await this.#post(
      {
        jsonrpc: '2.0',
        id: 'begin',
        method: 'initialize',
        params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x' } },
      },
      bodyBytes,
    );
    answer.resume();
    const id = answer.headers['mcp-session-id'];
    this.#session = typeof id === 'string' ? id : undefined;
    return answer.statusCode;
  }

  /** Calls a tool, and answers each ping of the call on another connection. */
  async call(tool: string, args: Record<string, unknown> = {}): Promise<OpenCall> {
    this.#ids += 1;
    const response = await this.#post(toolCall(this.#ids, tool, args));
    let result: unknown;
    let pings = 0;
    createInterface({ input: response })
      .on('line', (line) => {
        if (!line.startsWith('data: ')) return;
        const event = JSON.parse(line.slice('data: '.length)) as Record<string, unknown>;
        if ('result' in event) result = event.result;
        if (event.method !== 'ping') return;
        pings += 1;
        void this.#post({ jsonrpc: '2.0', id: event.id, result: {} }).then((answer) => {
          answer.resume();
          this.answered.push(answer.statusCode);
        });
      })
      .on('error', () => {});
    return { result: () => result, pings: () => pings, destroy: () => response.destroy() };
  }
}

/** What a call brought, once it did. */
export async function resultOf(call: OpenCall): Promise<unknown> {
  await eventually(() => expect(call.result()).toBeDefined());
  return call.result();
}

/** The assignment a waiting call brought. */
export async function workOf(call: OpenCall): Promise<{ id: string; input: { code: string } }> {
  const { content } = (await resultOf(call)) as { content: [{ text: string }] };
  return JSON.parse(content[0].text);
}
