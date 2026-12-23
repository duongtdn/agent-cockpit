import { afterEach, describe, expect, it } from 'vitest';
import type { ChannelServerOptions } from '../../src/channel-server/index.ts';
import {
  closeServedChannels,
  connectionOf,
  gate,
  post,
  QUEST,
  rawRequest,
  rpc,
  rpcJson,
  serveChannel,
  TOKEN,
} from '../support/channel-client.ts';
import { eventually } from '../support/eventually.ts';
import { HOSTED_TEXT, REMOTE } from '../support/hosted-numbers.ts';

/**
 * The runtime's endpoint, served by `node:http` on loopback and called by
 * `fetch`: each request checked in order, the first check that applies
 * answering it, then the methods served.
 */

afterEach(closeServedChannels);

const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
const SIXTEEN_MIB = 16 * 1024 * 1024;

describe("the channel's endpoint", () => {
  it('answers 503 once closed, asking nothing of authenticate', async () => {
    const { base, server, authenticated } = await serveChannel();
    server.close();

    const response = await rpc(base, ping);

    expect(response.status).toBe(503);
    expect(authenticated).toEqual([]);
  });

  it.each([
    ['null', TOKEN],
    ['http://127.0.0.1', TOKEN],
    ['http://evil.example', TOKEN],
    ['http://evil.example', null],
  ])(
    'refuses 403 a request with an Origin header (%s), its token never looked at',
    async (origin, token) => {
      const { base, authenticated } = await serveChannel();

      const response = await rpc(base, ping, { token, headers: { origin } });

      expect(response.status).toBe(403);
      expect(authenticated).toEqual([]);
    },
  );

  it.each([
    ['no authorization', undefined],
    ['a basic one', 'Basic dXNlcjpwYXNz'],
    ['a bearer with no token', 'Bearer '],
    ['a bearer of two words', 'Bearer a b'],
  ])('refuses 401 a request with %s, its body unread', async (_, authorization) => {
    const { base, authenticated } = await serveChannel();

    const response = await rpc(base, ping, {
      token: null,
      headers: authorization === undefined ? {} : { authorization },
    });

    expect(response.status).toBe(401);
    expect(await response.text()).toBe('');
    expect(authenticated).toEqual([]);
  });

  it('refuses 401 a token authenticate does not know', async () => {
    const { base } = await serveChannel();

    const response = await rpc(base, ping, { token: 'nobody-holds-this' });

    expect(response.status).toBe(401);
    expect(await response.text()).toBe('');
  });

  it('refuses 401 before the body ends: an unknown client makes it read nothing', async () => {
    const { port } = await serveChannel();
    const sent = rawRequest(port, {
      authorization: 'Bearer nobody-holds-this',
      'content-type': 'application/json',
      'content-length': '1000',
    });
    sent.write('{"jsonrpc":');

    expect(await sent.status).toBe(401);
    sent.destroy();
  });

  it.each([
    [
      'throws',
      (failure: Error) => {
        throw failure;
      },
    ],
    ['rejects', (failure: Error) => Promise.reject(failure)],
  ])('answers 500 when authenticate %s, and reports it', async (_, failing) => {
    const failure = new Error('the store is down');
    const { base, failures } = await serveChannel({ authenticate: () => failing(failure) });

    const response = await rpc(base, ping);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('');
    expect(failures).toHaveLength(1);
    expect(failures[0]).toBe(failure);
  });

  it('serves a request once an asynchronous authenticate gives its connection', async () => {
    const held = gate();
    const { base } = await serveChannel({
      authenticate: async (token) => {
        await held.wait();
        return connectionOf(token);
      },
    });

    const answered = rpcJson(base, ping);
    await held.entered;
    held.release();

    expect(await answered).toEqual({ status: 200, body: { jsonrpc: '2.0', id: 1, result: {} } });
  });

  it.each(['GET', 'DELETE'])('answers 405 to %s, after the token', async (method) => {
    const { base } = await serveChannel();

    const allowed = await fetch(base, { method, headers: { authorization: `Bearer ${TOKEN}` } });
    const anonymous = await fetch(base, { method: 'GET' });

    expect(allowed.status).toBe(405);
    expect(allowed.headers.get('allow')).toBe('POST');
    expect(anonymous.status).toBe(401);
  });

  it('serves a body of exactly 16 MiB, and refuses 413 one byte more', async () => {
    const { base } = await serveChannel();
    const text = JSON.stringify(ping);
    const atBound = text + ' '.repeat(SIXTEEN_MIB - text.length);

    const served = await post(base, atBound);
    const over = await post(base, `${atBound} `);

    expect(served.status).toBe(200);
    expect(await served.json()).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
    expect(over.status).toBe(413);
  });

  it('says nothing of a body cut by its socket, and serves the next request', async () => {
    const served = await serveChannel();
    const sent = rawRequest(served.port, {
      authorization: `Bearer ${TOKEN}`,
      'content-type': 'application/json',
      'content-length': '1000',
    });
    sent.write('{"jsonrpc":');
    await eventually(() => expect(served.authenticated).toEqual([TOKEN]));
    sent.destroy();
    await eventually(() => expect(served.lost()).toBe(1));

    expect(await rpcJson(served.base, ping)).toEqual({
      status: 200,
      body: { jsonrpc: '2.0', id: 1, result: {} },
    });
    expect(served.failures).toEqual([]);
    expect(served.told).toEqual([]);
  });

  it('refuses 400 a body that is no JSON: a parse error', async () => {
    const { base } = await serveChannel();

    const response = await post(base, '{"jsonrpc": "2.0",');

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    });
  });

  it.each([[[ping]], [{ jsonrpc: '1.0', id: 1, method: 'ping' }]])(
    'refuses 400 an invalid request: %j',
    async (message) => {
      const { base } = await serveChannel();

      expect(await rpcJson(base, message)).toEqual({
        status: 400,
        body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
      });
    },
  );

  it.each([
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', method: 'notifications/nobody-names-this', params: {} },
    { jsonrpc: '2.0', id: 9, result: {} },
  ])('answers 202 with no body to a notification or a response: %j', async (message) => {
    const { base, told } = await serveChannel();

    const response = await rpc(base, message);

    expect(response.status).toBe(202);
    expect(await response.text()).toBe('');
    expect(told).toEqual([]);
  });

  it.each(['/', '/mcp', '/a/b?x=1'])('serves any path the mount chooses: %s', async (path) => {
    const { base } = await serveChannel();

    expect(await rpcJson(base, ping, { path })).toEqual({
      status: 200,
      body: { jsonrpc: '2.0', id: 1, result: {} },
    });
  });

  it('answers initialize with the version asked, its tools capability and the server', async () => {
    const { base } = await serveChannel();

    const response = await rpc(base, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x' } },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'house', version: '0.0.0' },
      },
    });
  });

  it('tells a declaration with an assignment’s loop in the instructions of initialize, and nothing else new', async () => {
    const { base } = await serveChannel({ declaration: QUEST });

    const { body } = await rpcJson(base, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x' } },
    });

    expect(body).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'house', version: '0.0.0' },
        instructions:
          "This server hands you work as assignments. Call next_assignment and wait: its result is one assignment, { id, kind, input }. Do the work, then return its result with return_<kind>, or call fail_assignment with a reason if it cannot be done, each time giving the assignment's id. Then call next_assignment again, every time, until the person tells you to stop. Wait for the result of return_<kind> or fail_assignment before you call next_assignment: never send the two calls together, since next_assignment gives you nothing new while you hold an assignment. You hold one assignment at a time.",
      },
    });
  });

  it('adds what an agent across a network does after a lost connection, below the loop’s own', async () => {
    const instructionsOf = async (overrides: Partial<ChannelServerOptions>) => {
      const { base } = await serveChannel({ declaration: QUEST, ...overrides });
      const message = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} };
      const { body } = await rpcJson(base, message);
      return (body as { result: { instructions: string } }).result.instructions;
    };
    const { instructions } = HOSTED_TEXT;

    const loops = await instructionsOf({});
    expect(await instructionsOf({ remote: { ...REMOTE, instructions } })).toBe(
      `${loops}\n\n${instructions}`,
    );
  });

  it.each([{ protocolVersion: '2099-01-01' }, {}, undefined])(
    'answers its newest version to one it does not speak: %j',
    async (params) => {
      const { base } = await serveChannel();

      const { body } = await rpcJson(base, { jsonrpc: '2.0', id: 1, method: 'initialize', params });

      expect((body as { result: { protocolVersion: string } }).result.protocolVersion).toBe(
        '2025-11-25',
      );
    },
  );

  it.each([7, 'seven'])('answers ping, the id given back as it came: %j', async (id) => {
    const { base } = await serveChannel();

    expect((await rpcJson(base, { jsonrpc: '2.0', id, method: 'ping' })).body).toEqual({
      jsonrpc: '2.0',
      id,
      result: {},
    });
  });

  it.each([undefined, { cursor: 'x' }])('lists the tools in one page: %j', async (params) => {
    const { base } = await serveChannel();

    const { body } = await rpcJson(base, { jsonrpc: '2.0', id: 1, method: 'tools/list', params });
    const result = (body as { result: { tools: { name: string }[] } }).result;

    expect(result.tools.map(({ name }) => name)).toEqual(['publishModel', 'awaitReview']);
    expect(Object.keys(result)).toEqual(['tools']);
  });

  it.each(['server/discover', 'resources/list'])(
    'answers -32601 to a method it does not serve: %s',
    async (method) => {
      const { base } = await serveChannel();

      expect(await rpcJson(base, { jsonrpc: '2.0', id: 'p', method })).toEqual({
        status: 200,
        body: {
          jsonrpc: '2.0',
          id: 'p',
          error: { code: -32601, message: `Method not found: ${method}` },
        },
      });
    },
  );

  it('reads neither the protocol version header nor accept', async () => {
    const { base } = await serveChannel();
    const message = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

    const plain = await rpcJson(base, message);
    const odd = await rpcJson(base, message, {
      headers: { 'mcp-protocol-version': '2026-07-28', accept: 'text/html' },
    });

    expect(odd).toEqual(plain);
    expect(odd.status).toBe(200);
  });

  it('answers 500 to a failure before any header, and reports it', async () => {
    const failure = new Error('no name today');
    const { base, failures } = await serveChannel({
      serverInfo: {
        get name(): string {
          throw failure;
        },
        version: '0.0.0',
      },
    });

    const response = await rpc(base, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });

    expect(response.status).toBe(500);
    expect(failures).toEqual([failure]);
    expect(failures[0]).toBe(failure);
  });
});
