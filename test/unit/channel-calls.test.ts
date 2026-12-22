import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { defineChannel, notice } from '../../src/channel/index.ts';
import {
  CLOCK_START,
  cancellation,
  closeServedChannels,
  END,
  gate,
  PROGRESS_INTERVAL_MS,
  progressEvent,
  QUEST,
  readEvents,
  resultEvent,
  rpc,
  rpcJson,
  serveChannel,
  textResult,
  toldOf,
  toolCall,
  UUID,
} from '../support/channel-client.ts';
import { eventually } from '../support/eventually.ts';

/**
 * A call of the agent's, `tools/call`: misshapen ones answered as JSON, a
 * declared message's answered as an event stream from the start, then
 * refused, delivered or opened as its input is found to fit.
 */

afterEach(async () => {
  vi.useRealTimers();
  await closeServedChannels();
});

const at = (seconds: number) => new Date(CLOCK_START + 1000 * seconds).toISOString();
const META = { 'claudecode/toolUseId': 'toolu_1', progressToken: 7 };
const ROOMS = { rooms: [{ name: 'kitchen' }] };

/** Sends a call and reads its event stream. */
async function sendCall(base: string, message: unknown) {
  const response = await rpc(base, message);
  return { response, events: readEvents(response) };
}

describe('a call before its stream', () => {
  it.each([
    { jsonrpc: '2.0', id: 1, method: 'tools/call' },
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: 3 },
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 4 } },
    toolCall(1, 'publishModel', 'x'),
    toolCall(1, 'publishModel', []),
  ])('refuses misshapen params as JSON: %j', async (message) => {
    const { base, told } = await serveChannel();

    const response = await rpc(base, message);

    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32602, message: 'Invalid params' },
    });
    expect(told).toEqual([]);
  });

  it.each([
    'nope',
    'toString',
    '__proto__',
    'constructor',
    'next_assignment',
    'fail_assignment',
    'return_check',
  ])('refuses a tool no message of its own names: %s', async (name) => {
    const { base, told } = await serveChannel();

    expect(await rpcJson(base, toolCall(1, name, {}))).toEqual({
      status: 200,
      body: { jsonrpc: '2.0', id: 1, error: { code: -32602, message: `Unknown tool: ${name}` } },
    });
    expect(told).toEqual([]);
  });
});

describe('a call of an assignment’s own name', () => {
  it('is refused as an unknown tool: an assignment has no tool at its name', async () => {
    const { base, told } = await serveChannel({ declaration: QUEST });

    expect(await rpcJson(base, toolCall(1, 'check', { code: 'x' }))).toEqual({
      status: 200,
      body: { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'Unknown tool: check' } },
    });
    expect(told).toEqual([]);
  });
});

describe('a notice', () => {
  it('starts its event stream before its input is checked', async () => {
    const held = gate();
    const { base } = await serveChannel({
      declaration: defineChannel({
        slow: notice({
          description: 'Slow.',
          input: z.object({}).refine(async () => {
            await held.wait();
            return true;
          }),
        }),
      }),
    });

    const response = await rpc(base, toolCall(1, 'slow', {}));
    await held.entered;

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    held.release();
    expect(await readEvents(response).rest()).toEqual([
      resultEvent(1, textResult('Delivered to the app.')),
      END,
    ]);
  });

  it('is delivered: one result, the end, the notice sink told once', async () => {
    const { base, told } = await serveChannel();

    const { events } = await sendCall(base, toolCall(1, 'publishModel', ROOMS, META));

    expect(await events.rest()).toEqual([resultEvent(1, textResult('Delivered to the app.')), END]);
    expect(told).toEqual([['notice', expect.anything()]]);
  });

  it('is told as a call: its parsed input, connection, time and meta, a new id each', async () => {
    const { base, told } = await serveChannel();

    await (await sendCall(base, toolCall(1, 'publishModel', ROOMS, META))).events.rest();
    await (await sendCall(base, toolCall(2, 'publishModel', ROOMS, META))).events.rest();
    const [first, second] = toldOf(told, 'notice') as { id: string }[];

    expect(first).toEqual({
      id: expect.stringMatching(UUID),
      connection: 'launch-1',
      message: 'publishModel',
      kind: 'notice',
      input: { rooms: [{ name: 'kitchen' }], floors: 1 },
      arguments: ROOMS,
      since: at(0),
      meta: META,
    });
    expect(second?.id).not.toBe(first?.id);
  });

  it('is told with its arguments as received beside its input as the schema gives it', async () => {
    const { base, told } = await serveChannel();

    await (await sendCall(base, toolCall(1, 'publishModel', { rooms: [] }))).events.rest();

    expect(toldOf(told, 'notice')).toEqual([
      expect.objectContaining({ arguments: { rooms: [] }, input: { rooms: [], floors: 1 } }),
    ]);
  });

  it('is told with empty meta when it has none, and its arguments left out checked as {}', async () => {
    const { base, told } = await serveChannel({
      declaration: defineChannel({
        loose: notice({ description: 'Loose.', input: z.object({ a: z.string().optional() }) }),
      }),
    });

    await (await sendCall(base, toolCall(1, 'loose'))).events.rest();

    expect(toldOf(told, 'notice')).toEqual([expect.objectContaining({ input: {}, meta: {} })]);
  });

  it('is told frozen to its deepest field', async () => {
    const { base, told } = await serveChannel();

    await (
      await sendCall(base, toolCall(1, 'publishModel', ROOMS, { nested: { deep: [1] } }))
    ).events.rest();
    const [call] = toldOf<{
      input: { rooms: object[] };
      meta: { nested: { deep: number[] } };
    }>(told, 'notice');

    expect(Object.isFrozen(call)).toBe(true);
    expect(Object.isFrozen(call?.input)).toBe(true);
    expect(Object.isFrozen(call?.input.rooms)).toBe(true);
    expect(Object.isFrozen(call?.input.rooms[0])).toBe(true);
    expect(Object.isFrozen(call?.meta)).toBe(true);
    expect(Object.isFrozen(call?.meta.nested.deep)).toBe(true);
  });

  it('draws no progress, whatever its progress token', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { base, failures } = await serveChannel();

    const { events } = await sendCall(base, toolCall(1, 'publishModel', ROOMS, META));
    const result = await events.next();
    vi.advanceTimersByTime(3 * PROGRESS_INTERVAL_MS);

    expect([result, ...(await events.rest())]).toEqual([
      resultEvent(1, textResult('Delivered to the app.')),
      END,
    ]);
    expect(vi.getTimerCount()).toBe(0);
    expect(failures).toEqual([]);
  });
});

describe('a misfit', () => {
  it('is answered as a tool error the model reads to correct itself', async () => {
    const { base } = await serveChannel({
      declaration: defineChannel({
        publishModel: notice({
          description: 'Publish.',
          input: z
            .object({ rooms: z.array(z.object({ name: z.string({ error: 'a room name' }) })) })
            .refine(() => false, { message: 'the model has no door', when: () => true }),
        }),
      }),
    });

    const { events } = await sendCall(base, toolCall(1, 'publishModel', { rooms: [{ name: 3 }] }));

    expect(await events.rest()).toEqual([
      resultEvent(1, {
        isError: true,
        content: [
          {
            type: 'text',
            text: 'The input does not fit:\n- rooms.0.name: a room name\n- input: the model has no door',
          },
        ],
      }),
      END,
    ]);
  });

  it('is told as a refusal: the input as sent, frozen, its issues, and no assignment ended', async () => {
    const { base, told } = await serveChannel();
    const sent = { rooms: [{ name: 3 }] };

    await (await sendCall(base, toolCall(1, 'publishModel', sent, META))).events.rest();
    const [, refusal] = told[0] ?? [];

    expect(told).toEqual([
      [
        'callRefused',
        {
          connection: 'launch-1',
          message: 'publishModel',
          kind: 'notice',
          arguments: sent,
          issues: [{ path: ['rooms', 0, 'name'], message: 'a room name' }],
          at: at(0),
          meta: META,
        },
      ],
    ]);
    expect(Object.isFrozen((refusal as { arguments: object }).arguments)).toBe(true);
    expect('input' in (refusal as object)).toBe(false);
    // Nothing of the assignment loop ended here: the input was judged, and found wrong.
    expect(refusal).not.toHaveProperty('ended');
  });
});

describe('a check that throws', () => {
  it("is the app's failure, reported, and an internal error to the agent", async () => {
    const failure = new Error('the refinement broke');
    const { base, told, failures } = await serveChannel({
      declaration: defineChannel({
        broken: notice({
          description: 'Broken.',
          input: z.object({}).refine(() => {
            throw failure;
          }),
        }),
      }),
    });

    const { events } = await sendCall(base, toolCall(1, 'broken', {}));

    expect(await events.rest()).toEqual([
      { jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'Internal error' } },
      END,
    ]);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toBe(failure);
    expect(told).toEqual([]);
  });

  it('awaits an asynchronous refinement that passes', async () => {
    const { base, told } = await serveChannel({
      declaration: defineChannel({
        later: notice({ description: 'Later.', input: z.object({}).refine(async () => true) }),
      }),
    });

    const { events } = await sendCall(base, toolCall(1, 'later', {}));

    expect(await events.rest()).toEqual([resultEvent(1, textResult('Delivered to the app.')), END]);
    expect(toldOf(told, 'notice')).toHaveLength(1);
  });
});

describe('a request', () => {
  it('opens: told once, its stream open, pending', async () => {
    const { base, told, server } = await serveChannel();

    await sendCall(base, toolCall(3, 'awaitReview', { summary: 'two rooms' }, META));
    await eventually(() => expect(told).toHaveLength(1));

    expect(told).toEqual([
      [
        'requestOpened',
        {
          id: expect.stringMatching(UUID),
          connection: 'launch-1',
          message: 'awaitReview',
          kind: 'request',
          input: { summary: 'two rooms' },
          arguments: { summary: 'two rooms' },
          since: at(0),
          meta: META,
        },
      ],
    ]);
    expect(server.pending()).toEqual([told[0]?.[1]]);
  });

  it('opens with the id its context gives, asked with the call as sent', async () => {
    const asked: unknown[] = [];
    const { base, told } = await serveChannel({
      idOf: (call) => {
        asked.push(call);
        return 'id-of-context';
      },
    });

    await sendCall(base, toolCall(3, 'awaitReview', { summary: 'two rooms' }, META));
    await eventually(() => expect(told).toHaveLength(1));

    expect(told[0]?.[1]).toMatchObject({ id: 'id-of-context' });
    expect(asked).toEqual([{ connection: 'launch-1', message: 'awaitReview', meta: META }]);
  });

  it.each([7, 'tok'])('sends progress with its own token while open: %j', async (progressToken) => {
    const { base } = await serveChannel();

    const { events } = await sendCall(
      base,
      toolCall(3, 'awaitReview', { summary: 's' }, { progressToken }),
    );

    expect([await events.next(), await events.next(), await events.next()]).toEqual([
      progressEvent(progressToken, 1),
      progressEvent(progressToken, 2),
      progressEvent(progressToken, 3),
    ]);
  });

  it('sends no progress when it carries no token', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { base, told, server, failures } = await serveChannel();

    const { events } = await sendCall(base, toolCall(3, 'awaitReview', { summary: 's' }));
    await eventually(() => expect(toldOf(told, 'requestOpened')).toHaveLength(1));
    vi.advanceTimersByTime(3 * PROGRESS_INTERVAL_MS);
    const [opened] = toldOf(told, 'requestOpened') as { id: string }[];
    await server.respond(opened?.id ?? '', { approved: true });

    expect(await events.rest()).toEqual([
      resultEvent(3, textResult('{"approved":true,"note":""}')),
      END,
    ]);
    expect(failures).toEqual([]);
  });

  describe('every 15 seconds by default, its timer stopped when it ends', () => {
    /** A request opened with the default interval, its progress faked. */
    async function openWithDefaultInterval() {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const served = await serveChannel({ progressIntervalMs: undefined });
      const { events } = await sendCall(
        served.base,
        toolCall(3, 'awaitReview', { summary: 's' }, META),
      );
      await eventually(() => expect(toldOf(served.told, 'requestOpened')).toHaveLength(1));
      const [opened] = toldOf(served.told, 'requestOpened') as { id: string }[];
      vi.advanceTimersByTime(15_000);
      return { ...served, events, id: opened?.id ?? '' };
    }

    it('answered', async () => {
      const { server, events, id } = await openWithDefaultInterval();

      await server.respond(id, { approved: false });

      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(15_000);
      expect(await events.rest()).toEqual([
        progressEvent(7, 1),
        resultEvent(3, textResult('{"approved":false,"note":""}')),
        END,
      ]);
    });

    it('cancelled', async () => {
      const { base, told, events } = await openWithDefaultInterval();
      expect(await events.next()).toEqual(progressEvent(7, 1));

      await rpc(base, cancellation(3));
      await eventually(() => expect(toldOf(told, 'requestSettled')).toHaveLength(1));

      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(15_000);
      expect(await events.rest()).toEqual([END]);
    });

    it('ended by close()', async () => {
      const { server, events } = await openWithDefaultInterval();
      expect(await events.next()).toEqual(progressEvent(7, 1));

      server.close();

      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(15_000);
      expect(await events.rest()).toEqual([END]);
    });
  });

  it('leaves its requests open when the same connection sends a notice', async () => {
    const { base, server, told } = await serveChannel();
    const { events } = await sendCall(base, toolCall(3, 'awaitReview', { summary: 's' }, META));
    await eventually(() => expect(toldOf(told, 'requestOpened')).toHaveLength(1));

    const delivered = await (
      await sendCall(base, toolCall(4, 'publishModel', ROOMS))
    ).events.rest();

    expect(delivered).toEqual([resultEvent(4, textResult('Delivered to the app.')), END]);
    expect(server.pending()).toHaveLength(1);
    expect(await events.next()).toEqual(progressEvent(7, 1));
  });

  it('opens two on one connection, each its own id and stream, pending in opening order', async () => {
    const { base, server, told } = await serveChannel();

    const first = await sendCall(base, toolCall(3, 'awaitReview', { summary: 'a' }));
    await eventually(() => expect(toldOf(told, 'requestOpened')).toHaveLength(1));
    const second = await sendCall(base, toolCall(4, 'awaitReview', { summary: 'b' }));
    await eventually(() => expect(toldOf(told, 'requestOpened')).toHaveLength(2));
    const [a, b] = toldOf(told, 'requestOpened') as { id: string }[];

    expect(a?.id).not.toBe(b?.id);
    expect(server.pending()).toEqual([a, b]);
    await server.respond(b?.id ?? '', { approved: true });
    await server.respond(a?.id ?? '', { approved: false });
    expect(await first.events.rest()).toEqual([
      resultEvent(3, textResult('{"approved":false,"note":""}')),
      END,
    ]);
    expect(await second.events.rest()).toEqual([
      resultEvent(4, textResult('{"approved":true,"note":""}')),
      END,
    ]);
  });
});
