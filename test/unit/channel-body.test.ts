import { describe, expect, it } from 'vitest';
import type { Caller, ServedCaller } from '../../src/channel-server/index.ts';
import { cancellation, toolCall } from '../support/channel-client.ts';
import {
  isHeld,
  pass,
  type RemoteAgent,
  type RemoteChannel,
  type RemoteExchange,
  remoteChannel,
  type SendOptions,
  settle,
  useRemoteChannels,
} from '../support/channel-remote.ts';
import { HOSTED, HOSTED_TEXT } from '../support/hosted-numbers.ts';

// The body of a request from anywhere: how much of it is read, for how long, and what is done
// with that of a request whose token could not be judged.

useRemoteChannels();

const MAX_BYTES = 4096;
const LIMITS = { body: { maxBytes: MAX_BYTES, withinMs: HOSTED.bodyMs } };

/** A message as JSON of exactly so many bytes, by a member no schema knows. */
function sized(message: Record<string, unknown>, bytes: number): string {
  const bare = JSON.stringify({ ...message, pad: '' });
  return JSON.stringify({ ...message, pad: 'x'.repeat(bytes - bare.length) });
}

const PING = { jsonrpc: '2.0', id: 1, method: 'ping' };

describe('a body with a limit', () => {
  it('is served at its declared length, and refused one byte over with nothing read', async () => {
    const world = remoteChannel(LIMITS);
    const agent = world.agent('c1');

    const most = await agent.send(PING, {
      text: sized(PING, MAX_BYTES),
      declaredLength: MAX_BYTES,
    });
    const over = await agent.send(PING, {
      text: sized(PING, MAX_BYTES + 1),
      declaredLength: MAX_BYTES + 1,
    });

    expect(most.status).toBe(200);
    expect(over.status).toBe(413);
    expect(over.pulled).toBe(0);
    expect(over.headers.connection).toBe('close');
  });

  it('of no declared length and no end is read up to the limit, and cut at the byte that passes it', async () => {
    const world = remoteChannel(LIMITS);
    const agent = world.agent('c1');
    const whole = sized(PING, MAX_BYTES);

    const most = await agent.send(PING, { openBody: whole });
    const over = await agent.send(PING, { openBody: whole });
    expect([most.status, over.status]).toEqual([undefined, undefined]);
    expect(over.pulled).toBe(MAX_BYTES);

    most.finish();
    over.push(' ');
    await settle();
    expect(most.status).toBe(200);
    expect(over.status).toBe(413);
    expect(over.headers.connection).toBe('close');

    // Closed at once, with more on its way, it would be reset and the answer lost.
    over.push('more');
    await pass(999);
    expect(over.requestDestroyed).toBe(false);
    expect(over.pulled).toBeLessThanOrEqual(MAX_BYTES + 1);
    await pass(1);
    expect(over.requestDestroyed).toBe(true);
  });

  it('is refused when it is not whole in its time, counted from its start, whatever trickles in', async () => {
    const world = remoteChannel(LIMITS);
    const agent = world.agent('c1');
    const whole = await agent.send(PING, { openBody: JSON.stringify(PING) });
    const never = await agent.send(PING, { openBody: JSON.stringify(PING) });

    for (let second = 0; second < HOSTED.bodyMs / 1000 - 1; second += 1) {
      await pass(1000);
      never.push(' ');
    }
    await pass(999);
    whole.finish();
    await settle();
    expect(whole.status).toBe(200);
    expect(never.status).toBeUndefined();

    await pass(1);
    expect(never.status).toBe(408);
    expect(never.headers.connection).toBe('close');
    await pass(1000);
    expect(never.requestDestroyed).toBe(true);
  });
});

describe('an answer given before the body is whole', () => {
  it.each<[string, number, () => Caller | Promise<Caller>, (world: RemoteChannel) => void]>([
    ['once the runtime is closed', 503, () => ({ refused: 401 }), (world) => world.server.close()],
    ['when the lookup throws', 500, () => Promise.reject(new Error('Away.')), () => {}],
    ['when the lookup gives no caller', 500, () => 7 as unknown as Caller, () => {}],
  ])(
    'closes the connection where bodies have limits, and there alone: %s',
    async (_name, status, as, before) => {
      const connections: (string | undefined)[] = [];
      for (const options of [LIMITS, {}]) {
        const world = remoteChannel(options);
        before(world);
        const answer = await world.agent('c1').send(PING, { as: as(), openBody: '{' });
        expect(answer.status).toBe(status);
        connections.push(answer.headers.connection);
      }

      expect(connections).toEqual(['close', undefined]);
    },
  );
});

describe('a body read before it reached the endpoint', () => {
  it.each([
    ['with limits', LIMITS],
    ['with none', {}],
  ])(
    'is the mounting’s fault, not the agent’s: 500 at once, and reported, %s',
    async (_name, options) => {
      const world = remoteChannel(options);

      const answer = await world.agent('c1').send(PING, { parsed: true });

      expect(answer.status).toBe(500);
      expect(answer.body).toBeUndefined();
      expect(world.failures).toEqual([
        expect.objectContaining({ message: expect.stringContaining('ahead of any body parser') }),
      ]);
    },
  );
});

/** An agent that waits and one that asks, each with a call open of the same JSON-RPC id. */
async function twoAgents() {
  const world = remoteChannel(LIMITS);
  const waiter = world.agent('waits');
  const asker = world.agent('asks');
  const waiting = await waiter.wait({ rpcId: 7 });
  const asking = await asker.ask({ rpcId: 7 });
  return { world, waiter, asker, waiting, asking };
}

/** The options of a request whose token could not be judged, which may end these calls. */
function unjudged(...calls: readonly RemoteExchange[]): SendOptions {
  const mayCancel = {
    calls: calls.map((call) => call.caller() as ServedCaller),
    withinMs: HOSTED.bodyMs,
  };
  return { as: { refused: 503, text: HOSTED_TEXT.unjudged, mayCancel }, exact: true };
}

function expectUnjudged(answer: RemoteExchange): void {
  expect(answer.status).toBe(503);
  expect(answer.body).toBe(HOSTED_TEXT.unjudged);
  expect(answer.headers.connection).toBe('close');
}

describe('the body of a request whose token could not be judged', () => {
  it('cancels the held call it names, of those the token opened, and no other', async () => {
    const { world, waiter, asker, waiting, asking } = await twoAgents();
    const from = world.told.length;

    expectUnjudged(await waiter.send(cancellation('no such call'), unjudged(waiting)));
    expect(world.factsSince(from)).toEqual([]);
    expect([isHeld(waiting), isHeld(asking)]).toEqual([true, true]);

    expectUnjudged(await asker.send(cancellation(7), unjudged(asking)));
    expect(world.factsSince(from)).toEqual(['cancelled ask @asks']);
    expect([isHeld(waiting), isHeld(asking)]).toEqual([true, false]);

    expectUnjudged(await waiter.send(cancellation(7), unjudged(waiting)));
    expect(world.factsSince(from)).toEqual(['cancelled ask @asks', 'absent @waits']);
    expect(isHeld(waiting)).toBe(false);
    expect(
      [waiting.frames, asking.frames].flat().filter((frame) => 'result' in Object(frame)),
    ).toEqual([]);
  });

  it('is read up to 8 KiB, and for its time, no more', async () => {
    const most = HOSTED.cancellationBytes;
    // The ordinary limit is above both: another is read for these.
    const world = remoteChannel({ body: { maxBytes: 4 * most, withinMs: HOSTED.bodyMs } });
    const agent = world.agent('c1');
    const text = (rpcId: number, bytes: number) => sized(cancellation(rpcId), bytes);
    const [first, second, third, fourth] = [
      await agent.ask(),
      await agent.ask(),
      await agent.ask(),
      await agent.ask(),
    ];

    expectUnjudged(await agent.send({}, { ...unjudged(first), text: text(1, most) }));
    const over = await agent.send({}, { ...unjudged(second), text: text(2, most + 1) });
    expectUnjudged(over);
    expect([first, second].map(isHeld)).toEqual([false, true]);

    const late = await agent.send({}, { ...unjudged(third), openBody: text(3, 200) });
    const inTime = await agent.send({}, { ...unjudged(fourth), openBody: text(4, 200) });
    await pass(HOSTED.bodyMs - 1);
    inTime.finish();
    await settle();
    expectUnjudged(inTime);
    expect(isHeld(fourth)).toBe(false);
    expect(late.status).toBeUndefined();
    await pass(1);
    expectUnjudged(late);
    late.finish();
    await settle();
    expect(isHeld(third)).toBe(true);
  });

  it.each([
    ['a notice', () => JSON.stringify(toolCall(1, 'say', { text: 'Hello.' }))],
    ['a waiting call', () => JSON.stringify(toolCall(1, 'next_assignment'))],
    [
      'a result',
      (id: string) =>
        JSON.stringify(toolCall(1, 'return_check', { assignment: id, result: { passed: true } })),
    ],
    ['initialize', () => JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })],
    ['no JSON', () => '{"jsonrpc":'],
  ])('acts on nothing when it is anything but a cancellation: %s', async (_name, textOf) => {
    const world = remoteChannel(LIMITS);
    const agent = world.agent('c1');
    await agent.wait();
    const { id } = await world.assign('c1', 'a');
    const asking = await agent.ask({ rpcId: 1 });
    const from = world.told.length;

    const answer = await agent.send({}, { ...unjudged(asking), text: textOf(id) });

    expectUnjudged(answer);
    expect(world.told.slice(from)).toEqual([]);
    expect(isHeld(asking)).toBe(true);
    expect(world.server.assignments()).toMatchObject([{ id, state: 'taken' }]);
  });

  it.each([
    [
      'was answered',
      async (world: RemoteChannel) => {
        const { id } = world.server.pending()[0] as { id: string };
        await world.server.respond(id, { answer: 'This one.' });
      },
      ['app ask @c1'],
    ],
    [
      'went with its connection',
      async (world: RemoteChannel) => world.server.closeConnection('c1'),
      ['cancelled ask @c1'],
    ],
    [
      'was cancelled already',
      async (_world: RemoteChannel, agent: RemoteAgent) => {
        await agent.cancel(7);
      },
      ['cancelled ask @c1'],
    ],
    ['went with the runtime', async (world: RemoteChannel) => world.server.close(), []],
  ])(
    'finds the call as it is when the body ends: one that %s meanwhile',
    async (_name, meanwhile, told) => {
      const world = remoteChannel(LIMITS);
      const agent = world.agent('c1');
      const asking = await agent.ask({ rpcId: 7 });
      const from = world.told.length;
      const text = JSON.stringify(cancellation(7));

      const answer = await agent.send({}, { ...unjudged(asking), openBody: text.slice(0, 20) });
      await meanwhile(world, agent);
      answer.push(text.slice(20));
      answer.finish();
      await settle();

      expectUnjudged(answer);
      expect(world.factsSince(from)).toEqual(told);
      expect(world.failures).toEqual([]);
    },
  );
});
