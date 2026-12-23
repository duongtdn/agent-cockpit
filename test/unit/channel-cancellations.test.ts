import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineChannel, request } from '../../src/channel/index.ts';
import { CockpitError } from '../../src/shared/cockpit-error.ts';
import {
  CLOCK_START,
  cancellation,
  closeServedChannels,
  connectionOf,
  END,
  type Gate,
  gate,
  OTHER_TOKEN,
  progressEvent,
  rawRequest,
  readEvents,
  resultEvent,
  rpc,
  type ServedChannel,
  serveChannel,
  TOKEN,
  textResult,
  toldOf,
  toolCall,
} from '../support/channel-client.ts';
import { sendInMemory } from '../support/channel-in-memory.ts';
import { eventually } from '../support/eventually.ts';

/**
 * Cancellations and connections: a cancellation settles its own
 * connection's call of its JSON-RPC id, or drops it while it arrives, or
 * waits only on the requests in flight when it came; a connection that
 * closes settles its open request.
 */

afterEach(closeServedChannels);

const at = (seconds: number) => new Date(CLOCK_START + 1000 * seconds).toISOString();
const review = (id: string | number, summary = 's') =>
  toolCall(id, 'awaitReview', { summary }, { progressToken: id });

/** Opens a request and waits until it is told opened; gives its stream and its id. */
async function openRequest(served: ServedChannel, rpcId: number, token = TOKEN) {
  const before = toldOf(served.told, 'requestOpened').length;
  const response = await rpc(served.base, review(rpcId), { token });
  await eventually(() => expect(toldOf(served.told, 'requestOpened')).toHaveLength(before + 1));
  const opened = toldOf(served.told, 'requestOpened')[before];
  return { response, events: readEvents(response), id: opened?.id ?? '' };
}

/** A runtime whose first `count` calls of `authenticate` each wait on a gate of their own. */
async function serveWithHeldAuthentication(count: number) {
  const gates: Gate[] = Array.from({ length: count }, () => gate());
  let calls = 0;
  const served = await serveChannel({
    authenticate: async (token) => {
      const held = gates[calls++];
      if (held !== undefined) await held.wait();
      return connectionOf(token);
    },
  });
  return { ...served, gates };
}

/** A runtime whose request's input check waits on a gate. */
async function serveWithHeldCheck() {
  const held = gate();
  const served = await serveChannel({
    declaration: defineChannel({
      awaitReview: request({
        description: 'Review.',
        input: z.object({ summary: z.string() }).refine(async () => {
          await held.wait();
          return true;
        }),
        output: z.object({ approved: z.boolean() }),
      }),
    }),
  });
  return { ...served, held };
}

/**
 * A call that has finished: its result read. The runtime's own steps after
 * a released gate run before the next request is read, so a call answered
 * after them comes after them.
 */
async function afterARoundTrip(served: ServedChannel): Promise<void> {
  await (await rpc(served.base, { jsonrpc: '2.0', id: 'barrier', method: 'ping' })).json();
}

async function settledBy(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(CockpitError);
  const coded = error as CockpitError<'already-settled'>;
  expect(coded.code).toBe('already-settled');
  return coded.by;
}

describe('a cancellation of an open request', () => {
  it('settles it cancelled: its stream ends with no result, the settlement told', async () => {
    const served = await serveChannel();
    const { events, id } = await openRequest(served, 3);
    expect(await events.next()).toEqual(progressEvent(3, 1));

    const answer = await rpc(served.base, cancellation(3));
    const rest = await events.rest();

    expect(answer.status).toBe(202);
    expect(rest.at(-1)).toBe(END);
    expect(
      rest
        .slice(0, -1)
        .every((event) => (event as { method?: string }).method === 'notifications/progress'),
    ).toBe(true);
    expect(served.told).toEqual([
      ['requestOpened', expect.objectContaining({ id })],
      [
        'requestSettled',
        { id, connection: 'launch-1', message: 'awaitReview', by: 'cancelled', at: at(1) },
      ],
    ]);
    expect(served.server.pending()).toEqual([]);
  });

  it('refuses a later answer: already settled, cancelled', async () => {
    const served = await serveChannel();
    const { id } = await openRequest(served, 3);
    await rpc(served.base, cancellation(3));
    await eventually(() => expect(toldOf(served.told, 'requestSettled')).toHaveLength(1));

    expect(await settledBy(served.server.respond(id, { approved: true }))).toBe('cancelled');
  });

  it("never settles another connection's request of the same id", async () => {
    const served = await serveChannel();
    const { events, id } = await openRequest(served, 3);

    expect((await rpc(served.base, cancellation(3), { token: OTHER_TOKEN })).status).toBe(202);
    await served.server.respond(id, { approved: true });

    expect(served.told.map(([sink]) => sink)).toEqual(['requestOpened', 'requestSettled']);
    expect(served.told[1]?.[1]).toEqual(expect.objectContaining({ by: 'app' }));
    expect((await events.rest()).at(-2)).toEqual(
      resultEvent(3, textResult('{"approved":true,"note":""}')),
    );
  });

  it.each([
    ['another id', cancellation(4)],
    ['the id as another type', cancellation('3')],
    ['no params', { jsonrpc: '2.0', method: 'notifications/cancelled' }],
    ['no request id', { jsonrpc: '2.0', method: 'notifications/cancelled', params: {} }],
  ])('does nothing for %s', async (_, message) => {
    const served = await serveChannel();
    await openRequest(served, 3);

    expect((await rpc(served.base, message)).status).toBe(202);
    await afterARoundTrip(served);

    expect(served.told.map(([sink]) => sink)).toEqual(['requestOpened']);
    expect(served.server.pending()).toHaveLength(1);
  });

  it('settles only the request of its id when two are open', async () => {
    const served = await serveChannel();
    const three = await openRequest(served, 3);
    const four = await openRequest(served, 4);

    await rpc(served.base, cancellation(3));
    await eventually(() => expect(toldOf(served.told, 'requestSettled')).toHaveLength(1));

    expect(toldOf(served.told, 'requestSettled')).toEqual([
      expect.objectContaining({ id: three.id }),
    ]);
    expect(served.server.pending()).toEqual([expect.objectContaining({ id: four.id })]);
    await served.server.respond(four.id, { approved: true });
    expect((await four.events.rest()).at(-2)).toEqual(
      resultEvent(4, textResult('{"approved":true,"note":""}')),
    );
  });
});

describe('a call let go before it opened', () => {
  it('is dropped when its cancellation comes while its input is checked', async () => {
    const served = await serveWithHeldCheck();
    const response = await rpc(served.base, review(3));
    await served.held.entered;

    expect((await rpc(served.base, cancellation(3))).status).toBe(202);
    served.held.release();

    expect(await readEvents(response).rest()).toEqual([END]);
    expect(served.told).toEqual([]);
    expect(served.server.pending()).toEqual([]);
  });

  it('is dropped, its failure reported, when its check throws after its cancellation came', async () => {
    const held = gate();
    const failure = new Error('the refinement broke');
    const served = await serveChannel({
      declaration: defineChannel({
        awaitReview: request({
          description: 'Review.',
          input: z.object({ summary: z.string() }).refine(async () => {
            await held.wait();
            throw failure;
          }),
          output: z.object({ approved: z.boolean() }),
        }),
      }),
    });
    const response = await rpc(served.base, review(3));
    await held.entered;

    expect((await rpc(served.base, cancellation(3))).status).toBe(202);
    held.release();

    expect(await readEvents(response).rest()).toEqual([END]);
    expect(served.failures).toEqual([failure]);
    expect(served.told).toEqual([]);
  });

  it('is dropped when its connection closes while its input is checked', async () => {
    const served = await serveWithHeldCheck();
    const aborting = new AbortController();
    const response = await rpc(served.base, review(3), { signal: aborting.signal });
    await served.held.entered;

    aborting.abort();
    await response.body?.cancel().catch(() => {});
    await eventually(() => expect(served.lost()).toBe(1));
    served.held.release();
    await afterARoundTrip(served);

    expect(served.told).toEqual([]);
    expect(served.failures).toEqual([]);
    expect(served.server.pending()).toEqual([]);
  });

  it('is dropped when its cancellation was read before its id was known', async () => {
    const served = await serveWithHeldAuthentication(1);
    const calling = rpc(served.base, review(3));
    await served.gates[0]?.entered;

    expect((await rpc(served.base, cancellation(3))).status).toBe(202);
    served.gates[0]?.release();

    expect(await readEvents(await calling).rest()).toEqual([END]);
    expect(served.told).toEqual([]);
  });

  it('never drops a call accepted after a cancellation kept against another in flight', async () => {
    const served = await serveWithHeldAuthentication(1);
    const calling = rpc(served.base, review(5));
    await served.gates[0]?.entered;
    await rpc(served.base, cancellation(3));

    const three = await openRequest(served, 3);

    expect(served.server.pending()).toEqual([expect.objectContaining({ id: three.id })]);
    served.gates[0]?.release();
    await calling;
    await eventually(() => expect(served.server.pending()).toHaveLength(2));
  });

  it('keeps no cancellation once what was in flight turned out to be another call', async () => {
    const served = await serveWithHeldAuthentication(1);
    const calling = rpc(served.base, review(4));
    await served.gates[0]?.entered;
    await rpc(served.base, cancellation(3));

    served.gates[0]?.release();
    await calling;
    await eventually(() => expect(toldOf(served.told, 'requestOpened')).toHaveLength(1));
    await openRequest(served, 3);

    expect(served.server.pending()).toHaveLength(2);
  });

  it("never drops another connection's call that was in flight", async () => {
    const served = await serveWithHeldAuthentication(1);
    const calling = rpc(served.base, review(3), { token: OTHER_TOKEN });
    await served.gates[0]?.entered;
    await rpc(served.base, cancellation(3));

    served.gates[0]?.release();
    await calling;

    await eventually(() => expect(toldOf(served.told, 'requestOpened')).toHaveLength(1));
    expect(served.told[0]?.[1]).toEqual(expect.objectContaining({ connection: 'launch-2' }));
  });

  it('is consumed by the one of two calls in flight that has its id', async () => {
    const served = await serveWithHeldAuthentication(2);
    const five = rpc(served.base, review(5));
    await served.gates[0]?.entered;
    const three = rpc(served.base, review(3));
    await served.gates[1]?.entered;
    await rpc(served.base, cancellation(3));

    served.gates[0]?.release();
    served.gates[1]?.release();

    expect(await readEvents(await three).rest()).toEqual([END]);
    await five;
    await eventually(() => expect(toldOf(served.told, 'requestOpened')).toHaveLength(1));
    expect(served.server.pending()).toEqual([expect.objectContaining({ input: { summary: 's' } })]);
    expect(served.told.map(([sink]) => sink)).toEqual(['requestOpened']);
  });

  it('lapses with nothing to wait on: a later call of its id opens, and a relaunch reusing it', async () => {
    const served = await serveChannel();

    expect((await rpc(served.base, cancellation(3))).status).toBe(202);
    await openRequest(served, 3);
    await openRequest(served, 3, OTHER_TOKEN);

    expect(served.server.pending().map(({ connection }) => connection)).toEqual([
      'launch-1',
      'launch-2',
    ]);
  });

  it('keeps the latest 32 of a connection that match nothing yet, and another connection’s own', async () => {
    const served = await serveChannel();
    const send = (message: unknown, token = TOKEN, bodyHeld = false) =>
      sendInMemory(served.server.handle, token, message, bodyHeld);
    const ids = Array.from({ length: 33 }, (_, index) => index + 1);

    // The other's comes first of all: the oldest cancellation kept.
    const others = send(review(1), OTHER_TOKEN, true);
    const calls = ids.map((id) => send(review(id), TOKEN, true));
    const otherCancelled = send(cancellation(1), OTHER_TOKEN);
    await eventually(() => expect(otherCancelled.status).toBe(202));
    for (const id of ids) {
      const sent = send(cancellation(id));
      await eventually(() => expect(sent.status).toBe(202));
    }
    expect(served.told).toEqual([]);

    for (const call of [others, ...calls]) call.release();
    await afterARoundTrip(served);

    expect(served.told).toEqual([
      ['requestOpened', expect.objectContaining({ connection: 'launch-1' })],
    ]);
    expect(calls.filter(({ ended }) => !ended)).toEqual([calls[0]]);
    expect(calls.slice(1).flatMap(({ frames }) => frames)).toEqual([]);
  });
});

describe('a connection that closes', () => {
  it('settles its open request cancelled, once, reporting nothing', async () => {
    const served = await serveChannel();
    const aborting = new AbortController();
    const response = await rpc(served.base, review(3), { signal: aborting.signal });
    await eventually(() => expect(toldOf(served.told, 'requestOpened')).toHaveLength(1));
    const [opened] = toldOf(served.told, 'requestOpened');

    aborting.abort();
    await response.body?.cancel().catch(() => {});
    await eventually(() => expect(toldOf(served.told, 'requestSettled')).toHaveLength(1));
    await afterARoundTrip(served);

    expect(served.told).toEqual([
      ['requestOpened', opened],
      [
        'requestSettled',
        {
          id: opened?.id,
          connection: 'launch-1',
          message: 'awaitReview',
          by: 'cancelled',
          at: expect.any(String),
        },
      ],
    ]);
    expect(served.server.pending()).toEqual([]);
    expect(served.failures).toEqual([]);
    expect(await settledBy(served.server.respond(opened?.id ?? '', { approved: true }))).toBe(
      'cancelled',
    );
  });

  it('is not asked for again: a token revoked leaves its open request answerable', async () => {
    const live = new Set([TOKEN]);
    const served = await serveChannel({
      authenticate: (token) => (live.has(token) ? connectionOf(token) : undefined),
    });
    const { events, id } = await openRequest(served, 3);

    live.delete(TOKEN);
    expect(await events.next()).toEqual(progressEvent(3, 1));
    await served.server.respond(id, { approved: true });

    expect(toldOf(served.told, 'requestSettled')).toEqual([
      expect.objectContaining({ id, by: 'app' }),
    ]);
  });
});

describe('closing a connection, as the core does when its launch leaves', () => {
  it("settles each of its open requests cancelled, each told once, another connection's left pending", async () => {
    const served = await serveChannel();
    const first = await openRequest(served, 1);
    const second = await openRequest(served, 2);
    const other = await openRequest(served, 1, OTHER_TOKEN);

    served.server.closeConnection('launch-1');

    expect(toldOf(served.told, 'requestSettled')).toEqual([
      expect.objectContaining({ id: first.id, by: 'cancelled' }),
      expect.objectContaining({ id: second.id, by: 'cancelled' }),
    ]);
    expect(served.server.pending().map(({ id }) => id)).toEqual([other.id]);
    // Its stream ends with no result; progress written while it was open, every few
    // milliseconds here, may come before the end.
    const rest = await first.events.rest();
    expect(rest.at(-1)).toBe(END);
    expect(
      rest
        .slice(0, -1)
        .every((event) => (event as { method?: string }).method === 'notifications/progress'),
    ).toBe(true);
  });

  it('drops a call of it still arriving, its connection known, while another connection’s call opens', async () => {
    const served = await serveChannel();
    const body = JSON.stringify(review(1));
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'content-length': Buffer.byteLength(body),
    };
    const held = rawRequest(served.port, { ...headers, authorization: `Bearer ${TOKEN}` });
    const heldOther = rawRequest(served.port, {
      ...headers,
      authorization: `Bearer ${OTHER_TOKEN}`,
    });
    held.write(body.slice(0, 10));
    heldOther.write(body.slice(0, 10));
    await eventually(() => expect(served.authenticated).toEqual([TOKEN, OTHER_TOKEN]));

    served.server.closeConnection('launch-1');
    held.write(body.slice(10));
    held.end();
    heldOther.write(body.slice(10));
    heldOther.end();
    await held.status;
    await eventually(() => expect(toldOf(served.told, 'requestOpened')).toHaveLength(1));
    await afterARoundTrip(served);

    expect(served.told).toEqual([
      ['requestOpened', expect.objectContaining({ connection: 'launch-2' })],
    ]);
  });

  it('does nothing for a connection with nothing open, closed twice', async () => {
    const served = await serveChannel();

    served.server.closeConnection('launch-1');
    served.server.closeConnection('launch-1');

    expect(served.told).toEqual([]);
    expect(served.failures).toEqual([]);
  });
});
