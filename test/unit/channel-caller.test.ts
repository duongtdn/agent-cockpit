import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { assignment, defineChannel, notice, request } from '../../src/channel/index.ts';
import type { Caller, GatedCall } from '../../src/channel-server/index.ts';
import { cancellation, gate, QUEST, toolCall, toolError } from '../support/channel-client.ts';
import {
  answerTo,
  isHeld,
  newcomer,
  pass,
  remoteChannel,
  settle,
  useRemoteChannels,
} from '../support/channel-remote.ts';

// Who a request is from, when the runtime's user tells clients apart itself: a caller refused
// before its body, one no longer good by the time it is served, one that names no client yet.

useRemoteChannels();

const INITIALIZE = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} };
const PING = { jsonrpc: '2.0', id: 1, method: 'ping' };
const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

describe('a caller refused', () => {
  it.each([400, 401, 404, 405, 429, 503] as const)(
    'is answered %i with its text, or none, and the connection closed, its body never read',
    async (refused) => {
      const world = remoteChannel();
      const agent = world.agent('c1');
      const text = refused === 401 ? undefined : `Refused, and why: ${refused}.`;
      const as: Caller = { refused, ...(text === undefined ? {} : { text }) };

      const answer = await agent.wait({ as });

      expect(answer.status).toBe(refused);
      expect(answer.body).toBe(text);
      expect(answer.headers.connection).toBe('close');
      expect(answer.pulled).toBe(0);
      expect(answer.ended).toBe(true);
      expect(world.told).toEqual([]);
    },
  );
});

describe('a caller no longer valid', () => {
  it.each([
    ['initialize', INITIALIZE],
    ['ping', PING],
    ['tools/list', LIST],
    ['a cancellation', cancellation('held')],
    ['a notice', toolCall(1, 'say', { text: 'Hello.' })],
    ['a request', toolCall(1, 'ask', { question: 'Which?' })],
    ['a waiting call', toolCall(1, 'next_assignment')],
  ])(
    'once the body is in is answered 401 with no body, and acts on nothing: %s',
    async (_name, message) => {
      const world = remoteChannel();
      const agent = world.agent('c1');
      const held = await agent.ask({ rpcId: 'held' });
      const from = world.told.length;

      const answer = await agent.send(message, { bodyHeld: true });
      agent.valid = false;
      answer.release();
      await settle();

      expect(answer.status).toBe(401);
      expect(answer.body).toBeUndefined();
      expect(answer.frames).toEqual([]);
      expect(world.told.slice(from)).toEqual([]);
      expect(isHeld(held)).toBe(true);
    },
  );

  it.each([
    ['a notice', 'say', { text: 'x' }],
    ['a request', 'ask', { question: 'x' }],
    ['a result', 'return_check', { result: { passed: true } }],
  ])(
    'while its schema is awaited has its stream ended with no event, and nothing told: %s',
    async (_name, tool, args) => {
      const held = gate();
      const slowly = async () => {
        await held.wait();
        return true;
      };
      const world = remoteChannel({
        declaration: defineChannel({
          say: notice({
            description: 'Say.',
            input: z.object({ text: z.string() }).refine(slowly),
          }),
          ask: request({
            description: 'Ask.',
            input: z.object({ question: z.string() }).refine(slowly),
            output: z.string(),
          }),
          check: assignment({
            description: 'Check.',
            input: QUEST.check.input,
            output: z.object({ passed: z.boolean() }).refine(slowly),
          }),
        }),
      });
      const agent = world.agent('c1');
      await agent.wait();
      const { id } = await world.assign('c1', 'a');
      const from = world.told.length;

      const call = await agent.call(tool, { assignment: id, ...args });
      await held.entered;
      expect(isHeld(call)).toBe(true);
      agent.valid = false;
      held.release();
      await settle();

      expect(call.ended).toBe(true);
      expect(call.frames).toEqual([]);
      expect(world.told.slice(from)).toEqual([]);
      expect(world.server.assignments()).toHaveLength(1);
      expect(world.failures).toEqual([]);
    },
  );
});

describe('a sender that names no client', () => {
  it('begins one at initialize, once, after its body, and is told its session’s id; or is refused there', async () => {
    const world = remoteChannel();
    const agent = world.agent('unused');
    const begun: string[] = [];
    const begin = () => {
      begun.push('begun');
      return { session: 'the-id-it-was-given' };
    };

    const answer = await agent.send(INITIALIZE, { as: newcomer(begin), bodyHeld: true });
    expect(begun).toEqual([]);
    answer.release();
    await settle();

    expect(begun).toEqual(['begun']);
    expect(answer.status).toBe(200);
    expect(answer.headers['mcp-session-id']).toBe('the-id-it-was-given');
    expect(answer.body).toMatchObject({ id: 1, result: { serverInfo: { name: 'quest' } } });

    // A client known begins nothing, and is told no id.
    const known = await agent.send(INITIALIZE);
    expect(known.status).toBe(200);
    expect(known.headers).not.toHaveProperty('mcp-session-id');

    const refused = await agent.send(INITIALIZE, {
      as: newcomer(() => ({ refused: 429, text: 'Too many.' })),
    });
    expect(refused.status).toBe(429);
    expect(refused.body).toBe('Too many.');
    expect(refused.headers).not.toHaveProperty('mcp-session-id');
    expect(begun).toEqual(['begun']);
    expect(world.told).toEqual([]);
  });

  it.each([
    ['ping', PING, 200, { jsonrpc: '2.0', id: 1, result: {} }],
    [
      'an unknown method',
      { jsonrpc: '2.0', id: 1, method: 'resources/list' },
      200,
      {
        jsonrpc: '2.0',
        id: 1,
        error: { code: -32601, message: 'Method not found: resources/list' },
      },
    ],
    ['tools/list', LIST, 400, expect.anything()],
    ['a call', toolCall(1, 'say', { text: 'Hello.' }), 400, expect.anything()],
    ['a notification', { jsonrpc: '2.0', method: 'notifications/initialized' }, 400, undefined],
    ['a response', { jsonrpc: '2.0', id: 'p', result: {} }, 400, undefined],
  ])(
    'is served or refused by what it asks, and begins nothing: %s',
    async (_name, message, status, body) => {
      const world = remoteChannel();
      const agent = world.agent('unused');
      let begun = 0;
      const begin = () => {
        begun += 1;
        return { session: 'an-id' };
      };

      const answer = await agent.send(message, { as: newcomer(begin) });

      expect(answer.status).toBe(status);
      if (status === 200) expect(answer.body).toEqual(body);
      expect(answer.headers).not.toHaveProperty('mcp-session-id');
      expect(begun).toBe(0);
      await pass(0);
      expect(world.told).toEqual([]);
    },
  );
});

describe('the gate before a call', () => {
  it.each([
    ['next_assignment', {}, 'next'],
    ['return_check', { assignment: 'x', result: { passed: true } }, 'return'],
    ['fail_assignment', { assignment: 'x', reason: 'I cannot.' }, 'fail'],
    ['ask', { question: 'Which?' }, 'request'],
    ['say', { text: 'Hello.' }, undefined],
  ] as const)(
    'is asked first in the step, for the loop’s tools and a request; its text refuses the call, and nothing is told: %s',
    async (name, args, tool) => {
      const asked: (GatedCall & { readonly toldBefore: number })[] = [];
      const world = remoteChannel({
        gate: (call) => {
          asked.push({ ...call, toldBefore: world.told.length });
          return 'Not now, and here is why.';
        },
      });
      const agent = world.agent('c1');

      const marked = await agent.call(name, args, { meta: { 'claudecode/toolUseId': 'use-1' } });
      const bare = await agent.call(name, args);

      if (tool === undefined) {
        expect(asked).toEqual([]);
        expect(world.factsSince(0)).toEqual(['notice say @c1', 'notice say @c1']);
        return;
      }
      expect(asked).toEqual([
        { connection: 'c1', tool, ref: 'use-1', toldBefore: 0 },
        { connection: 'c1', tool, ref: undefined, toldBefore: 0 },
      ]);
      expect([marked, bare].map(answerTo)).toEqual([
        toolError('Not now, and here is why.'),
        toolError('Not now, and here is why.'),
      ]);
      expect([marked.ended, bare.ended]).toEqual([true, true]);
      expect(world.told).toEqual([]);
      expect(world.server.presence('c1').state).toBe('absent');
      expect(world.server.pending()).toEqual([]);
    },
  );

  it('is not asked for a request whose input does not fit', async () => {
    const asked: GatedCall[] = [];
    const world = remoteChannel({
      gate: (call) => {
        asked.push(call);
        return 'Not now.';
      },
    });
    const agent = world.agent('c1');

    await agent.call('ask', { question: 3 });
    expect(asked).toEqual([]);
    expect(world.factsSince(0)).toEqual(['refused ask @c1']);

    await agent.ask();
    expect(asked).toHaveLength(1);
  });
});
