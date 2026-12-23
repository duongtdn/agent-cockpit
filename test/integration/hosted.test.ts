import { once } from 'node:events';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { createInterface } from 'node:readline';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type ChannelAssignment,
  createHostedCockpit,
  type HostedCockpit,
  type HostedPlace,
} from '../../src/hosted/index.ts';
import { QUEST, toolCall, toolError } from '../support/channel-client.ts';
import { eventually } from '../support/eventually.ts';
import { HOSTED, HOSTED_TEXT } from '../support/hosted-numbers.ts';
import { PATIENCE } from '../support/patience.ts';

// A hosted cockpit behind an app's own `node:http` server, as its users' agents reach it: real
// connections, one held for each call that waits, others beside it for all else.

const MOUNT = '/agent';
/** What a machine may keep of a stream nobody reads, both sockets' buffers together. */
const BUFFERED_BYTES = 16 * 1024 * 1024;
const USERS = new Map([
  ['token-of-ann', 'ann'],
  ['token-of-bob', 'bob'],
]);

let server: Server;
let port: number;
let cockpit: HostedCockpit<typeof QUEST>;
let told: (ChannelAssignment<'check', unknown, unknown> & HostedPlace)[];
let presences: string[];
let failures: Error[];
/** Whether the app reads each body itself before it hands the request over. */
let parsesFirst: boolean;

beforeEach(async () => {
  told = [];
  presences = [];
  failures = [];
  parsesFirst = false;
  cockpit = createHostedCockpit({
    name: 'quest',
    channel: QUEST,
    authenticate: async (token) => USERS.get(token),
    browserUser: () => undefined,
    origins: ['https://quest.example'],
  });
  cockpit.channel.followAssignments('check', (assignment) => told.push(assignment));
  cockpit.channel.followPresence(({ state, target }) =>
    presences.push(`${state} ${target.user}/${target.key}`),
  );
  cockpit.on('error', (error) => failures.push(error));
  server = createServer(async (request, response) => {
    const url = request.url ?? '/';
    if (!url.startsWith(`${MOUNT}/`)) return void response.writeHead(418).end();
    request.url = url.slice(MOUNT.length);
    if (parsesFirst) await text(request);
    cockpit.handleAgent(request, response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  await cockpit.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

/** A call open on a connection of its own. */
interface OpenCall {
  /** Its result, once it is there. */
  readonly result: () => unknown;
  /** How many pings it brought, each answered on another connection. */
  readonly pings: () => number;
  /** Destroys its connection, as a machine that goes. */
  destroy(): void;
}

/** An agent: a small MCP client over real connections. */
class Agent {
  readonly #path: string;
  readonly #token: string;
  #session: string | undefined;
  #ids = 0;
  /** The status each ping's answer was given. */
  readonly answered: (number | undefined)[] = [];

  constructor(user: string, key: string) {
    this.#path = `${MOUNT}/${key}`;
    this.#token = `token-of-${user}`;
  }

  async #post(message: Record<string, unknown>): Promise<IncomingMessage> {
    const sent = httpRequest({
      port,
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
    sent.end(JSON.stringify(message));
    const [response] = (await once(sent, 'response', {
      signal: AbortSignal.timeout(PATIENCE.condition),
    }).catch(() => {
      throw new Error(`No answer came to ${message.method ?? 'the answer of a ping'}.`);
    })) as [IncomingMessage];
    response.on('error', () => {});
    return response;
  }

  async begin(): Promise<number | undefined> {
    const answer = await this.#post({
      jsonrpc: '2.0',
      id: 'begin',
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x' } },
    });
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
async function resultOf(call: OpenCall): Promise<unknown> {
  await eventually(() => expect(call.result()).toBeDefined());
  return call.result();
}

/** The assignment a waiting call brought. */
async function workOf(call: OpenCall): Promise<{ id: string; input: { code: string } }> {
  const { content } = (await resultOf(call)) as { content: [{ text: string }] };
  return JSON.parse(content[0].text);
}

describe('agents of an app’s users, over real connections', () => {
  it('each wait, answer their pings beside the call, and return their own work, whoever shares a key or a user', async () => {
    const places = [
      ['ann', 'k1'],
      ['bob', 'k1'],
      ['ann', 'k2'],
    ] as const;
    const agents = places.map(([user, key]) => ({ user, key, agent: new Agent(user, key) }));
    for (const { agent } of agents) expect(await agent.begin()).toBe(200);
    const waiting = await Promise.all(agents.map(({ agent }) => agent.call('next_assignment')));
    await eventually(() => expect(presences).toHaveLength(3));

    for (const { user, key } of agents) {
      await cockpit.channel.assign({ user, key }, 'check', { code: `for ${user}/${key}` });
    }
    for (const [index, { user, key, agent }] of agents.entries()) {
      const call = waiting[index] as OpenCall;
      const work = await workOf(call);
      expect(work.input.code).toBe(`for ${user}/${key}`);
      expect(call.pings()).toBeGreaterThanOrEqual(1);
      await resultOf(
        await agent.call('return_check', {
          assignment: work.id,
          result: { passed: true, notes: `by ${user}/${key}` },
        }),
      );
    }

    const done = told.flatMap((each) =>
      each.state === 'done' ? [{ target: each.target, output: each.output }] : [],
    );
    expect(done).toEqual(
      places.map(([user, key]) => ({
        target: { user, key },
        output: { passed: true, notes: `by ${user}/${key}` },
      })),
    );
    for (const { agent } of agents) {
      expect(agent.answered.length).toBeGreaterThanOrEqual(1);
      expect(new Set(agent.answered)).toEqual(new Set([202]));
    }
    expect(failures).toEqual([]);
  });
});

describe('a body with no end', () => {
  /** Sends one until its connection ends, `most` at most: a connection open still by then fails the test. */
  async function sendWithNoEnd(): Promise<{ answer: string; sent: number; most: number }> {
    const socket = connect(port, '127.0.0.1');
    await once(socket, 'connect');
    let answer = '';
    let closed = false;
    socket.on('data', (chunk) => {
      answer += chunk.toString('latin1');
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      closed = true;
    });
    const head = [
      `POST ${MOUNT}/k1 HTTP/1.1`,
      'Host: 127.0.0.1',
      'Authorization: Bearer token-of-ann',
      'Content-Type: application/json',
      'Transfer-Encoding: chunked',
    ];
    socket.write(`${head.join('\r\n')}\r\n\r\n`);

    const chunk = `10000\r\n${' '.repeat(0x10000)}\r\n`;
    let sent = 0;
    const most = HOSTED.bodyBytes + BUFFERED_BYTES;
    const send = () => {
      while (!socket.destroyed && sent <= most) {
        sent += 0x10000;
        if (!socket.write(chunk)) return void socket.once('drain', send);
      }
    };
    send();

    await eventually(() => expect(closed).toBe(true));
    return { answer, sent, most };
  }

  it('is answered 413 and cut, little more of it sent than the limit; the next request is served', async () => {
    const { answer, sent, most } = await sendWithNoEnd();

    expect(answer).toMatch(/^HTTP\/1\.1 413 /);
    expect(answer.toLowerCase()).toContain('connection: close');
    expect(sent).toBeLessThanOrEqual(most);
    expect(await new Agent('ann', 'k1').begin()).toBe(200);
  });

  it('has its connection ended by a closed cockpit too', async () => {
    await cockpit.close();

    const { sent, most } = await sendWithNoEnd();

    expect(sent).toBeLessThanOrEqual(most);
  });
});

describe('a handler mounted behind a body parser', () => {
  it('answers 500 at once and tells the app why', async () => {
    parsesFirst = true;

    expect(await new Agent('ann', 'k1').begin()).toBe(500);
    expect(failures.map(({ message }) => message)).toEqual([
      expect.stringContaining('ahead of any body parser'),
    ]);
  });
});

describe('an agent whose connection is gone as it waits', () => {
  it('is told absent, and its place is an older agent’s to take', async () => {
    const [older, newer] = [new Agent('ann', 'k1'), new Agent('ann', 'k1')];
    await older.begin();
    await newer.begin();
    const olders = await older.call('next_assignment');
    await eventually(() => expect(presences).toEqual(['waiting ann/k1']));
    const newers = await newer.call('next_assignment');
    expect(await resultOf(olders)).toEqual(toolError(HOSTED_TEXT.stop));

    const from = presences.length;
    newers.destroy();
    await eventually(() => expect(presences.slice(from)).toEqual(['absent ann/k1']));
    const again = await older.call('next_assignment');
    await cockpit.channel.assign({ user: 'ann', key: 'k1' }, 'check', { code: 'for the older' });

    expect((await workOf(again)).input.code).toBe('for the older');
  });
});
