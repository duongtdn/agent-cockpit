import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineChannel, request } from '../../src/channel/index.ts';
import type { EventStream } from '../../src/channel-server/event-stream.ts';
import { HeldCalls } from '../../src/channel-server/held-calls.ts';
import { type ChannelCall, ChannelClosedError } from '../../src/channel-server/index.ts';
import { OpenRequests } from '../../src/channel-server/open-requests.ts';
import { CockpitError, type CockpitErrorCode } from '../../src/shared/cockpit-error.ts';
import {
  CLOCK_START,
  cancellation,
  closeServedChannels,
  END,
  gate,
  readEvents,
  recordingSinks,
  resultEvent,
  rpc,
  type ServedChannel,
  serveChannel,
  textResult,
  toldOf,
  toolCall,
} from '../support/channel-client.ts';
import { callInMemory } from '../support/channel-in-memory.ts';
import {
  answerTo,
  isHeld,
  type RemoteChannel,
  remoteChannel,
  settle,
  useRemoteChannels,
} from '../support/channel-remote.ts';
import { eventually } from '../support/eventually.ts';
import { HOSTED, REMOTE } from '../support/hosted-numbers.ts';

/**
 * Answering a request, `respond`, checked in order and written in one
 * synchronous step; and `close()`, which ends every stream and tells nobody.
 */

afterEach(closeServedChannels);

/** Opens a request with no progress token, so that its stream holds only its result. */
async function openRequest(
  served: ServedChannel,
  rpcId = 3,
  name = 'awaitReview',
  args: unknown = { summary: 's' },
) {
  const before = toldOf(served.told, 'requestOpened').length;
  const response = await rpc(served.base, toolCall(rpcId, name, args));
  await eventually(() => expect(toldOf(served.told, 'requestOpened')).toHaveLength(before + 1));
  return {
    events: readEvents(response),
    id: toldOf(served.told, 'requestOpened')[before]?.id ?? '',
  };
}

/** What a promise rejected with, as a `CockpitError` of the code expected. */
async function refusal<C extends CockpitErrorCode>(promise: Promise<unknown>, code: C) {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(CockpitError);
  expect((error as CockpitError).code).toBe(code);
  return error as CockpitError<C>;
}

/** A runtime whose request's output check waits on a gate. */
async function serveWithHeldAnswerCheck() {
  const held = gate();
  const served = await serveChannel({
    declaration: defineChannel({
      awaitReview: request({
        description: 'Review.',
        input: z.object({ summary: z.string() }),
        output: z.object({ approved: z.boolean() }).refine(async () => {
          await held.wait();
          return true;
        }),
      }),
    }),
  });
  return { ...served, held };
}

describe('answering a request', () => {
  it('writes the answer as the output schema gives it, then settles it app, then resolves', async () => {
    const served = await serveChannel();
    const { events, id } = await openRequest(served);

    await served.server.respond(id, { approved: true });

    expect(toldOf(served.told, 'requestSettled')).toEqual([
      {
        id,
        connection: 'launch-1',
        message: 'awaitReview',
        by: 'app',
        at: expect.any(String),
        output: { approved: true, note: '' },
      },
    ]);
    expect(await events.rest()).toEqual([
      resultEvent(3, textResult('{"approved":true,"note":""}')),
      END,
    ]);
    expect(served.server.pending()).toEqual([]);
  });

  it('tells no output of a request settled otherwise than by an answer', async () => {
    const served = await serveChannel();
    await openRequest(served);

    served.server.closeConnection('launch-1');

    const [settlement] = toldOf<object>(served.told, 'requestSettled');
    expect(settlement).toMatchObject({ by: 'cancelled' });
    expect('output' in (settlement as object)).toBe(false);
  });

  it('writes null for an answer of nothing', async () => {
    const served = await serveChannel({
      declaration: defineChannel({
        ack: request({ description: 'Ack.', input: z.object({}), output: z.undefined() }),
      }),
    });
    const { events, id } = await openRequest(served, 3, 'ack', {});

    await served.server.respond(id, undefined);

    expect(await events.rest()).toEqual([resultEvent(3, textResult('null')), END]);
  });

  it("refuses an id never opened, and a notice's: unknown id", async () => {
    const served = await serveChannel();
    await (await rpc(served.base, toolCall(1, 'publishModel', { rooms: [] }))).text();
    const [delivered] = toldOf(served.told, 'notice');

    for (const id of ['nope', delivered?.id ?? '']) {
      const error = await refusal(served.server.respond(id, { approved: true }), 'unknown-id');
      expect(error.id).toBe(id);
    }
  });

  it('refuses an answer that does not fit, the request left open', async () => {
    const served = await serveChannel();
    const { events, id } = await openRequest(served);

    const error = await refusal(served.server.respond(id, { approved: 'yes' }), 'invalid-answer');

    expect(error.id).toBe(id);
    expect(error.issues.map(({ path }) => path)).toEqual([['approved']]);
    expect(served.server.pending()).toEqual([expect.objectContaining({ id })]);
    await served.server.respond(id, { approved: false });
    expect(await events.rest()).toEqual([
      resultEvent(3, textResult('{"approved":false,"note":""}')),
      END,
    ]);
  });

  it('rejects with what the output check threw, the request left open', async () => {
    const failure = new Error('the check broke');
    const served = await serveChannel({
      declaration: defineChannel({
        awaitReview: request({
          description: 'Review.',
          input: z.object({ summary: z.string() }),
          output: z.object({}).refine(async () => {
            throw failure;
          }),
        }),
      }),
    });
    const { id } = await openRequest(served);

    await expect(served.server.respond(id, {})).rejects.toBe(failure);
    expect(served.server.pending()).toHaveLength(1);
  });

  it.each([
    ['a bigint', z.bigint(), 1n],
    [
      'a cycle',
      z.any(),
      (() => {
        const cycle: Record<string, unknown> = {};
        cycle.self = cycle;
        return cycle;
      })(),
    ],
  ])('refuses an answer JSON cannot write: %s', async (_, output, answer) => {
    const served = await serveChannel({
      declaration: defineChannel({
        awaitReview: request({ description: 'Review.', input: z.object({}), output }),
      }),
    });
    const { id } = await openRequest(served, 3, 'awaitReview', {});

    const error = await refusal(served.server.respond(id, answer), 'invalid-answer');

    expect(error.issues).toEqual([{ path: [], message: expect.any(String) }]);
    expect(served.server.pending()).toHaveLength(1);
  });

  it('refuses a settled request before it checks the answer', async () => {
    const served = await serveChannel();
    const { id } = await openRequest(served);
    await served.server.respond(id, { approved: true });

    const error = await refusal(served.server.respond(id, { approved: 'yes' }), 'already-settled');

    expect(error.by).toBe('app');
  });

  it('refuses any answer once closed, before anything else, with no code', async () => {
    const served = await serveChannel();
    const { id } = await openRequest(served);
    await served.server.respond(id, { approved: true });
    served.server.close();

    const error = await served.server.respond(id, { approved: true }).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(ChannelClosedError);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe('ChannelClosedError');
    expect((error as Error).message).toBe(
      `The channel was closed before the answer to the request ${id}.`,
    );
    expect(error).not.toHaveProperty('code');
  });

  it('writes one answer of two given at once', async () => {
    const served = await serveWithHeldAnswerCheck();
    const { events, id } = await openRequest(served);

    const first = served.server.respond(id, { approved: true });
    const second = served.server.respond(id, { approved: false });
    await served.held.entered;
    served.held.release();
    const outcomes = await Promise.allSettled([first, second]);

    expect(outcomes.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
    expect((rejected as PromiseRejectedResult).reason).toMatchObject({
      code: 'already-settled',
      by: 'app',
    });
    expect(await events.rest()).toHaveLength(2);
    expect(toldOf(served.told, 'requestSettled')).toHaveLength(1);
  });

  it('refuses an answer whose request was cancelled while it was checked', async () => {
    const served = await serveWithHeldAnswerCheck();
    const { events, id } = await openRequest(served);
    const answering = served.server.respond(id, { approved: true });
    await served.held.entered;

    await rpc(served.base, cancellation(3));
    await eventually(() => expect(toldOf(served.told, 'requestSettled')).toHaveLength(1));
    served.held.release();

    expect((await refusal(answering, 'already-settled')).by).toBe('cancelled');
    expect(await events.rest()).toEqual([END]);
  });

  it('refuses an answer when the runtime closed while it was checked', async () => {
    const served = await serveWithHeldAnswerCheck();
    const { id } = await openRequest(served);
    const answering = served.server.respond(id, { approved: true });
    await served.held.entered;

    served.server.close();
    served.held.release();

    await expect(answering).rejects.toBeInstanceOf(ChannelClosedError);
  });

  it('refuses an answer whose connection went while it was checked, settled cancelled once', async () => {
    const served = await serveWithHeldAnswerCheck();
    const aborting = new AbortController();
    const response = await rpc(served.base, toolCall(3, 'awaitReview', { summary: 's' }), {
      signal: aborting.signal,
    });
    await eventually(() => expect(toldOf(served.told, 'requestOpened')).toHaveLength(1));
    const [opened] = toldOf(served.told, 'requestOpened');
    const answering = served.server.respond(opened?.id ?? '', { approved: true });
    await served.held.entered;

    aborting.abort();
    await response.body?.cancel().catch(() => {});
    await eventually(() => expect(served.lost()).toBe(1));
    served.held.release();

    expect((await refusal(answering, 'already-settled')).by).toBe('cancelled');
    expect(toldOf(served.told, 'requestSettled')).toEqual([
      expect.objectContaining({ by: 'cancelled' }),
    ]);
  });

  it('takes an answer a sink gives as the request opens', async () => {
    let respond: ServedChannel['server']['respond'] = async () => {};
    const told: unknown[] = [];
    const served = await serveChannel({
      sinks: {
        ...recordingSinks([]),
        requestOpened: (call) => {
          told.push(['requestOpened', call]);
          void respond(call.id, { approved: true });
        },
        requestSettled: (settlement) => told.push(['requestSettled', settlement]),
      },
    });
    respond = (id, output) => served.server.respond(id, output);

    const response = await rpc(served.base, toolCall(3, 'awaitReview', { summary: 's' }));

    expect(await readEvents(response).rest()).toEqual([
      resultEvent(3, textResult('{"approved":true,"note":""}')),
      END,
    ]);
    expect(told).toEqual([
      ['requestOpened', expect.anything()],
      ['requestSettled', expect.objectContaining({ by: 'app' })],
    ]);
  });
});

describe('closing the runtime', () => {
  it('ends each open stream with no event and tells nobody; then refuses everything', async () => {
    const served = await serveChannel();
    const { events, id } = await openRequest(served);

    served.server.close();

    expect(await events.rest()).toEqual([END]);
    expect(served.told.map(([sink]) => sink)).toEqual(['requestOpened']);
    await expect(served.server.respond(id, { approved: true })).rejects.toBeInstanceOf(
      ChannelClosedError,
    );
    expect((await rpc(served.base, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(503);
    expect(() => served.server.close()).not.toThrow();
  });

  it.each<[string, (server: ServedChannel['server']) => void]>([
    ['closed', (server) => server.close()],
    ['whose connection is closed', (server) => server.closeConnection('launch-1')],
  ])('ends the stream of a call at once, its input still being checked: %s', async (_, close) => {
    const held = gate();
    const served = await serveChannel({
      declaration: defineChannel({
        awaitReview: request({
          description: 'Review.',
          input: z.object({}).refine(async () => {
            await held.wait();
            return true;
          }),
          output: z.object({}),
        }),
      }),
    });
    const response = await rpc(served.base, toolCall(3, 'awaitReview', {}));
    await held.entered;

    close(served.server);
    expect(await readEvents(response).rest()).toEqual([END]);
    held.release();

    // Whatever its check still did is done by the time another request is answered.
    await rpc(served.base, { jsonrpc: '2.0', id: 4, method: 'ping' });
    expect(served.told).toEqual([]);
    expect(served.failures).toEqual([]);
  });
});

describe('the settled requests remembered', () => {
  /** A stream that records nothing and is never gone. */
  const quietStream = (): EventStream => ({
    send() {},
    end() {},
    gone: false,
    onClose() {},
  });

  it('are the 1,000 most recent, whatever their connection', async () => {
    const requests = new OpenRequests({
      clock: () => new Date(0),
      held: new HeldCalls({ progressIntervalMs: 1000 }),
      told: { requestOpened: () => {}, requestSettled: () => {} },
    });
    for (let index = 0; index < 1001; index += 1) {
      const call: ChannelCall = {
        id: `request-${index}`,
        connection: index % 2 === 0 ? 'launch-1' : 'launch-2',
        message: 'awaitReview',
        kind: 'request',
        input: {},
        arguments: {},
        since: new Date(0).toISOString(),
        meta: {},
      };
      requests.open({ call, rpcId: index, output: z.object({}), stream: quietStream() });
      await requests.respond(call.id, {});
    }

    await refusal(requests.respond('request-0', {}), 'unknown-id');
    expect((await refusal(requests.respond('request-1', {}), 'already-settled')).by).toBe('app');
  });

  it('are the last 200 of each owner given owners; an owner’s are forgotten, and those older than a time', async () => {
    let now = CLOCK_START;
    let opened: (id: string) => void = () => {};
    const served = await serveChannel({
      sinks: { ...recordingSinks([]), requestOpened: ({ id }) => opened(id) },
      authenticate: (token) => token,
      ownerOf: (connection) => connection.split('/')[0] as string,
      clock: () => new Date(now),
    });
    /** Opens a request of a connection and answers it; gives its id. */
    async function answered(connection: string): Promise<string> {
      const id = await new Promise<string>((resolve) => {
        opened = resolve;
        callInMemory(served.server.handle, {
          token: connection,
          message: 'awaitReview',
          arguments: { summary: 's' },
        });
      });
      await served.server.respond(id, { approved: true });
      return id;
    }
    const again = async (id: string) =>
      served.server.respond(id, { approved: true }).then(
        () => 'answered',
        (error: CockpitError) => error.code,
      );

    const others = await answered('u2/a');
    const first = await answered('u1/a');
    const second = await answered('u1/b');
    for (let count = 2; count < HOSTED.perOwnerKept; count += 1) await answered('u1/b');
    expect(await again(first)).toBe('already-settled');
    await answered('u1/a');
    expect([await again(first), await again(second), await again(others)]).toEqual([
      'unknown-id',
      'already-settled',
      'already-settled',
    ]);

    served.server.forget('u1');
    expect([await again(second), await again(others)]).toEqual(['unknown-id', 'already-settled']);

    now = CLOCK_START + 999;
    const older = await answered('u1/a');
    now = CLOCK_START + 1000;
    const newer = await answered('u1/a');
    served.server.forgetBefore(new Date(now));
    expect([await again(others), await again(older), await again(newer)]).toEqual([
      'unknown-id',
      'unknown-id',
      'already-settled',
    ]);
  });
});

describe('an answer to a connection that went before Node told its close', () => {
  it('is refused already settled, the request settled cancelled once, nothing written', async () => {
    // A socket no longer writable is gone before its close event comes:
    // through HTTP the close usually wins the race, so the registry is
    // driven with a stream double whose close never comes.
    const settled: unknown[] = [];
    const written: unknown[] = [];
    let gone = false;
    const requests = new OpenRequests({
      clock: () => new Date(0),
      held: new HeldCalls({ progressIntervalMs: 1000 }),
      told: { requestOpened: () => {}, requestSettled: (settlement) => settled.push(settlement) },
    });
    const call: ChannelCall = {
      id: 'request-1',
      connection: 'launch-1',
      message: 'awaitReview',
      kind: 'request',
      input: {},
      arguments: {},
      since: new Date(0).toISOString(),
      meta: {},
    };
    requests.open({
      call,
      rpcId: 3,
      output: z.object({}),
      stream: {
        send: (message) => written.push(message),
        end() {},
        get gone() {
          return gone;
        },
        onClose() {},
      },
    });

    gone = true;

    expect((await refusal(requests.respond(call.id, {}), 'already-settled')).by).toBe('cancelled');
    expect(settled).toEqual([expect.objectContaining({ id: call.id, by: 'cancelled' })]);
    expect(written).toEqual([]);
    expect(requests.pending()).toEqual([]);
  });
});

describe('answering a request for an owner', () => {
  useRemoteChannels();

  /** How many times the output schema was asked. */
  let checked: number;

  /** Two owners' agents across a network, each with a request open. */
  async function owned() {
    checked = 0;
    const world = remoteChannel({
      declaration: defineChannel({
        ask: request({
          description: 'Ask.',
          input: z.object({ question: z.string() }),
          output: z.object({ answer: z.string() }).refine(() => {
            checked += 1;
            return true;
          }),
        }),
      }),
      ownerOf: (connection) => connection.split('/')[0] as string,
      remote: REMOTE,
    });
    const ann = world.agent('ann/a');
    const bob = world.agent('bob/a');
    const [hers, his] = [await ann.ask(), await bob.ask()];
    const [ofAnn = '', ofBob = ''] = idsOf(world);
    return { world, ann, hers, his, ofAnn, ofBob };
  }

  const idsOf = (world: RemoteChannel) =>
    world.told.flatMap(([sink, record]) =>
      sink === 'requestOpened' ? [(record as ChannelCall).id] : [],
    );

  /** The refusal of an id, whole but for the id itself. */
  async function refusedFor(world: RemoteChannel, id: string, owner: string) {
    const error = await refusal(world.server.respond(id, { answer: 'x' }, owner), 'unknown-id');
    expect(error.id).toBe(id);
    return JSON.stringify(error).replaceAll(id, '<id>');
  }

  it('refuses another owner’s as an id never known, open or settled, before its schema or its agent is asked, and leaves it as it was', async () => {
    const { world, ann, hers, ofAnn } = await owned();
    const pinged = ann.pinged.length;
    const never = await refusedFor(world, 'never', 'bob');

    expect(await refusedFor(world, ofAnn, 'bob')).toBe(never);
    expect(checked).toBe(0);
    expect(ann.pinged).toHaveLength(pinged);
    expect(isHeld(hers)).toBe(true);
    expect(world.server.pending().map(({ id }) => id)).toContain(ofAnn);

    await world.server.respond(ofAnn, { answer: 'Hers.' }, 'ann');
    await settle();
    checked = 0;
    expect(await refusedFor(world, ofAnn, 'bob')).toBe(never);
    expect(checked).toBe(0);
    await refusal(world.server.respond(ofAnn, { answer: 'x' }, 'ann'), 'already-settled');
  });

  it('answers the owner’s own, and anyone’s when none is named', async () => {
    const { world, hers, his, ofAnn, ofBob } = await owned();

    await world.server.respond(ofAnn, { answer: 'For its owner.' }, 'ann');
    await world.server.respond(ofBob, { answer: 'For the app.' });
    await settle();

    expect(answerTo(hers)).toMatchObject(textResult('{"answer":"For its owner."}'));
    expect(answerTo(his)).toMatchObject(textResult('{"answer":"For the app."}'));
  });
});
