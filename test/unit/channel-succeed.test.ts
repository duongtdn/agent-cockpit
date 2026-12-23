import { describe, expect, it } from 'vitest';
import type { ChannelAssignment, ServedCaller } from '../../src/channel-server/index.ts';
import {
  cancellation,
  textResult,
  toldOf,
  toolCall,
  toolError,
} from '../support/channel-client.ts';
import { assignmentIn, LOOP_TEXT } from '../support/channel-loop.ts';
import {
  answerTo,
  isHeld,
  pass,
  type RemoteAgent,
  type RemoteChannel,
  remoteChannel,
  type Succession,
  settle,
  twoAgents,
  useRemoteChannels,
} from '../support/channel-remote.ts';
import { HOSTED, HOSTED_TEXT, REMOTE } from '../support/hosted-numbers.ts';

// A connection's place in the loop given to another: to a newer agent, the older's work lost and
// its line passed on; to the same agent connected anew, the work it holds passed as well.

useRemoteChannels();

const LOST: Succession = { told: HOSTED_TEXT.stop, held: 'lost' };
const PASSED: Succession = { told: HOSTED_TEXT.replaced, held: 'passed' };
const DELIVERED = textResult('Delivered to the app.');

/** The assignment last told of an id. */
function lastTold(world: RemoteChannel, id: string): ChannelAssignment | undefined {
  return world.told
    .filter(([sink]) => sink.startsWith('assignment'))
    .map(([, record]) => record as ChannelAssignment)
    .findLast((record) => record.id === id);
}

/** Has the older agent take `a`, the labels given queued behind it. */
async function atWork(world: RemoteChannel, old: RemoteAgent, ...line: readonly string[]) {
  await old.wait();
  const held = await world.assign('old', 'a');
  const queued: ChannelAssignment[] = [];
  for (const label of line) queued.push(await world.assign('old', label));
  return { held, queued };
}

const say = (agent: RemoteAgent) => agent.call('say', { text: 'Hello.' });

describe('the place of an agent given to a newer one', () => {
  it('that waited: its absence is told, then the newer waits; its call is answered with the text', async () => {
    const world = twoAgents(LOST);
    const waiting = await world.old.wait();
    const from = world.told.length;

    const newers = await world.newer.wait();

    expect(world.factsSince(from)).toEqual(['absent @old', 'waiting @new']);
    expect(answerTo(waiting)).toEqual(toolError(HOSTED_TEXT.stop));
    expect(waiting.ended).toBe(true);
    expect(isHeld(newers)).toBe(true);
    // It was told: its next call is served.
    expect(answerTo(await say(world.old))).toEqual(DELIVERED);
  });

  it('that worked: its request within the work is cancelled, the work lost, its absence told, its line passed, the head taken', async () => {
    const world = twoAgents(LOST);
    const before = await world.old.ask();
    const { held, queued } = await atWork(world, world.old, 'b', 'c');
    const within = await world.old.ask();
    const from = world.told.length;

    const newers = await world.newer.wait();

    expect(world.factsSince(from)).toEqual([
      'cancelled ask @old',
      'lost a @old',
      'absent @old',
      'queued b 1 @new',
      'queued c 2 @new',
      'taken b @new',
      'queued c 1 @new',
      'working @new',
    ]);
    expect(within.ended).toBe(true);
    expect(isHeld(before)).toBe(true);
    expect(world.server.pending().map(({ assignment }) => assignment)).toEqual([undefined]);
    expect(lastTold(world, held.id)).toMatchObject({ state: 'lost', connection: 'old' });
    expect(assignmentIn(answerTo(newers))).toEqual({
      id: queued[0]?.id,
      kind: 'check',
      input: { code: 'b', strict: false },
    });
    expect(world.server.assignments()).toMatchObject([
      { id: queued[0]?.id, state: 'taken', connection: 'new' },
      { id: queued[1]?.id, state: 'queued', place: 1, connection: 'new' },
    ]);
  });

  it.each([
    ['a waiting call', undefined, (old: RemoteAgent) => old.wait()],
    ['a result', undefined, (old: RemoteAgent, id: string) => old.returns(id)],
    ['a notice', undefined, say],
    ['a request', undefined, (old: RemoteAgent) => old.ask()],
    [
      'a notice, in the grace after its work',
      (_world: RemoteChannel, old: RemoteAgent, id: string) => old.returns(id),
      say,
    ],
    [
      'a notice, its work cancelled and not told yet',
      async (world: RemoteChannel, _old: RemoteAgent, id: string) => {
        world.server.cancel(id);
      },
      say,
    ],
  ])('tells the older once, at its next call, whatever it is: %s', async (_name, first, call) => {
    const world = twoAgents(LOST);
    const { held } = await atWork(world, world.old);
    await first?.(world, world.old, held.id);
    await world.newer.wait();
    const from = world.told.length;

    const next = await call(world.old, held.id);

    expect(answerTo(next)).toEqual(toolError(HOSTED_TEXT.stop));
    expect(world.factsSince(from).filter((fact) => !fact.startsWith('refused'))).toEqual([]);
    expect(answerTo(await say(world.old))).toEqual(DELIVERED);
  });

  it('counts a refusal of the gate with that text as the telling', async () => {
    let displaced = false;
    const world: RemoteChannel = remoteChannel({
      gate: ({ connection }) => {
        if (connection === 'old') return displaced ? HOSTED_TEXT.stop : undefined;
        if (!displaced) world.server.succeed('old', 'new', LOST);
        displaced = true;
        return undefined;
      },
    });
    const old = world.agent('old');
    await atWork(world, old);
    await world.agent('new').wait();

    expect(answerTo(await old.wait())).toEqual(toolError(HOSTED_TEXT.stop));
    expect(answerTo(await say(old))).toEqual(DELIVERED);
  });
});

describe('the place of an agent passed to its own new connection', () => {
  it('that waited: the call of the connection it left is answered as replaced', async () => {
    const world = twoAgents(PASSED);
    const waiting = await world.old.wait();
    const from = world.told.length;

    const newers = await world.newer.wait();

    expect(world.factsSince(from)).toEqual(['absent @old', 'waiting @new']);
    expect(answerTo(waiting)).toEqual(toolError(HOSTED_TEXT.replaced));
    expect(isHeld(newers)).toBe(true);
    expect(answerTo(await say(world.old))).toEqual(DELIVERED);
  });

  it.each([
    ['its work alone', [], false],
    ['its work, with a line and a request open within it', ['b', 'c'], true],
  ] as const)(
    'that worked passes %s: told taken once more, and settled by the new connection alone',
    async (_name, line, asks) => {
      const world = twoAgents(PASSED);
      const { held, queued } = await atWork(world, world.old, ...line);
      const asked = asks ? await world.old.ask() : undefined;
      const from = world.told.length;

      const newers = await world.newer.wait();

      expect(world.factsSince(from)).toEqual([
        'absent @old',
        'taken a @new',
        ...line.map((label, at) => `queued ${label} ${at + 1} @new`),
        'working @new',
      ]);
      expect(toldOf<ChannelAssignment>(world.told.slice(from), 'assignmentTaken')).toStrictEqual([
        { ...held, connection: 'new' },
      ]);
      // With no work given again: the call is refused as of an agent that holds work.
      expect(answerTo(newers)).toEqual(toolError(LOOP_TEXT.holds(held.id, 'check')));

      if (asked !== undefined) {
        expect(isHeld(asked)).toBe(true);
        const open = world.server.pending()[0]?.id as string;
        await world.server.respond(open, { answer: 'This one.' });
        expect(answerTo(asked)).toEqual(textResult('{"answer":"This one."}'));
      }

      const settledFrom = world.told.length;
      expect(answerTo(await world.old.returns(held.id))).toEqual(
        toolError(LOOP_TEXT.notYoursHoldingNone(held.id)),
      );
      expect(answerTo(await say(world.old))).toEqual(DELIVERED);
      expect(world.factsSince(settledFrom)).toEqual(['notice say @old']);
      expect(answerTo(await world.newer.returns(held.id))).toEqual(
        textResult(LOOP_TEXT.returned(held.id)),
      );
      expect(lastTold(world, held.id)).toMatchObject({ state: 'done', connection: 'new' });

      const next = await world.newer.wait();
      if (queued[0] === undefined) expect(isHeld(next)).toBe(true);
      else expect(assignmentIn(answerTo(next)).id).toBe(queued[0].id);
    },
  );
});

describe('a request the older connection left open, once the place was passed on', () => {
  const LIMIT = 60_000;

  it('made within the work: holds the silence on the new connection too, counted from its end', async () => {
    const world = twoAgents(PASSED, { assignments: { silenceLimitMs: LIMIT } });
    const { held } = await atWork(world, world.old);
    const asked = await world.old.ask();
    await world.newer.wait();

    expect(world.server.presence('new')).toMatchObject({ state: 'working' });
    expect(world.server.presence('new')).not.toHaveProperty('silentSince');
    await pass(2 * LIMIT);
    expect(isHeld(asked)).toBe(true);
    expect(world.server.assignments()).toMatchObject([{ id: held.id, state: 'taken' }]);

    await world.server.respond(world.server.pending()[0]?.id as string, { answer: 'This one.' });
    expect(world.server.presence('new')).toHaveProperty('silentSince', new Date().toISOString());
    await pass(LIMIT - 1);
    expect(world.server.assignments()).toHaveLength(1);
    await pass(1);
    expect(world.server.assignments()).toEqual([]);
  });

  it('made before the work: holds nothing on the new connection', async () => {
    const world = twoAgents(PASSED, { assignments: { silenceLimitMs: LIMIT } });
    const asked = await world.old.ask();
    await atWork(world, world.old);
    await world.newer.wait();

    await pass(LIMIT);

    expect(isHeld(asked)).toBe(true);
    expect(world.server.assignments()).toEqual([]);
  });

  it('made before the work, which it held for longer than the limit: the silence is counted from the passing', async () => {
    const world = twoAgents(PASSED, {
      remote: REMOTE,
      assignments: { silenceLimitMs: LIMIT },
    });
    await world.old.ask();
    const { held } = await atWork(world, world.old);
    await pass(2 * LIMIT);

    await world.newer.wait();

    expect(world.server.presence('new')).toHaveProperty('silentSince', new Date().toISOString());
    await pass(LIMIT - 1);
    expect(world.server.assignments()).toMatchObject([{ id: held.id, state: 'taken' }]);
    await pass(1);
    expect(world.server.assignments()).toEqual([]);
  });
});

describe('what happens while a place is given over', () => {
  /** Each settlement told, by what was settled: twice for one told twice. */
  const settledIds = (world: RemoteChannel) =>
    toldOf(world.told, 'assignmentSettled').map(({ id }) => id);

  it('one in the line cancelled as the work is told lost: the next of the line is the newer’s', async () => {
    const world = twoAgents(LOST);
    const { held, queued } = await atWork(world, world.old, 'b', 'c');
    const [b, c] = queued as [ChannelAssignment, ChannelAssignment];
    world.onTold = (sink) => {
      if (sink !== 'assignmentSettled') return;
      world.onTold = undefined;
      world.server.cancel(b.id);
    };

    const newers = await world.newer.wait();

    expect(settledIds(world)).toEqual([held.id, b.id]);
    expect(lastTold(world, b.id)?.state).toBe('cancelled');
    expect(assignmentIn(answerTo(newers)).id).toBe(c.id);
    expect(world.server.assignments()).toMatchObject([
      { id: c.id, state: 'taken', connection: 'new' },
    ]);
    expect(world.server.presence('old').state).toBe('absent');
    expect(world.server.presence('new').state).toBe('working');
  });

  it('the newer’s connection closed as the work is told lost: everything is settled once, and nobody stays', async () => {
    const world = twoAgents(LOST);
    const { held, queued } = await atWork(world, world.old, 'b', 'c');
    world.onTold = (sink) => {
      if (sink !== 'assignmentSettled') return;
      world.onTold = undefined;
      world.server.closeConnection('new');
    };

    const newers = await world.newer.wait();

    expect(settledIds(world)).toEqual([held.id, ...queued.map(({ id }) => id)]);
    expect(
      toldOf<ChannelAssignment>(world.told, 'assignmentSettled').map(({ state }) => state),
    ).toEqual(['lost', 'lost', 'lost']);
    expect(newers.ended).toBe(true);
    expect(answerTo(newers)).toBeUndefined();
    expect(world.server.assignments()).toEqual([]);
    for (const connection of ['old', 'new']) {
      expect(world.server.presence(connection).state).toBe('absent');
      const last = world
        .factsSince(0)
        .findLast((fact) =>
          ['absent', 'waiting', 'working'].some((state) => fact === `${state} @${connection}`),
        );
      expect([undefined, `absent @${connection}`]).toContain(last);
    }
  });

  it.each([['assignmentSettled'], ['presenceChanged']])(
    'the newer’s connection closed as the older’s end is told, by %s: nothing is told of it after',
    async (told) => {
      const world = twoAgents(LOST);
      const { held, queued } = await atWork(world, world.old, 'b', 'c');
      const from = world.told.length;
      world.onTold = (sink) => {
        if (sink !== told) return;
        world.onTold = undefined;
        world.server.closeConnection('new');
      };

      await world.newer.wait();

      const facts = world.factsSince(from);
      expect(facts.toSorted()).toEqual([
        'absent @old',
        'lost a @old',
        'lost b @old',
        'lost c @old',
      ]);
      expect(settledIds(world)).toEqual([held.id, ...queued.map(({ id }) => id)]);
      expect(world.server.assignments()).toEqual([]);
    },
  );

  it('a cancellation of the older’s call, its token not judged, whose body ends after: it finds nothing', async () => {
    const world = twoAgents(LOST, { body: { maxBytes: 4096, withinMs: 30_000 } });
    const waiting = await world.old.wait({ rpcId: 7 });
    const text = JSON.stringify(cancellation(7));
    const mayCancel = { calls: [waiting.caller() as ServedCaller], withinMs: HOSTED.bodyMs };
    const from = world.told.length;

    const unjudged = await world.old.send(
      {},
      {
        as: { refused: 503, text: HOSTED_TEXT.unjudged, mayCancel },
        exact: true,
        openBody: text.slice(0, 20),
      },
    );
    // The newer's call has the very JSON-RPC id the cancellation names.
    const newers = await world.newer.send(toolCall(7, 'next_assignment'));
    unjudged.push(text.slice(20));
    unjudged.finish();
    await settle();

    expect(unjudged.status).toBe(503);
    expect(world.factsSince(from)).toEqual(['absent @old', 'waiting @new']);
    expect(answerTo(waiting)).toEqual(toolError(HOSTED_TEXT.stop));
    expect(isHeld(newers)).toBe(true);
  });
});
