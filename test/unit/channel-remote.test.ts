import { describe, expect, it } from 'vitest';
import type { ServedCaller } from '../../src/channel-server/index.ts';
import { gate } from '../support/channel-client.ts';
import {
  isHeld,
  type PingHabit,
  pass,
  pingsOn,
  type RemoteAgent,
  type RemoteChannel,
  type RemoteExchange,
  remoteChannel,
  type SendOptions,
  settle,
  since,
  standStill,
  useRemoteChannels,
} from '../support/channel-remote.ts';
import { HOSTED, HOSTED_TEXT, REMOTE } from '../support/hosted-numbers.ts';

// A call held open for an agent across a network: how it is asked whether it is still there, whose
// answer counts, and what each outcome does.

useRemoteChannels();

const ROUND = HOSTED.askEveryMs;
const ANSWER_IN = HOSTED.pingWithinMs;

/** The two calls that are held, and what is told when each is over. */
const BOTH = [
  {
    held: 'a waiting call',
    open: (agent: RemoteAgent, options?: SendOptions) => agent.wait(options),
    over: 'absent @c1',
  },
  {
    held: 'a request',
    open: (agent: RemoteAgent, options?: SendOptions) => agent.ask(options),
    over: 'cancelled ask @c1',
  },
] as const;

/** A runtime with one agent, `c1`, and one call of its held, its first ping answered at once. */
async function holding(
  open: (agent: RemoteAgent, options?: SendOptions) => Promise<RemoteExchange>,
) {
  const world = remoteChannel({ remote: REMOTE });
  const agent = world.agent('c1');
  const call = await open(agent);
  const from = world.told.length;
  return { world, agent, call, from };
}

/** The id of the ping last sent on a call's stream. */
const lastPing = (call: RemoteExchange) => pingsOn(call).at(-1)?.id as string;

const rounds = (upTo: number, from = 0) =>
  Array.from({ length: upTo / ROUND + 1 }, (_, round) => from + round * ROUND);

describe('a call held open', () => {
  it('is asked for on its own stream as it opens and every 40 s, its token with it; its progress goes on', async () => {
    const world = remoteChannel({ remote: REMOTE });
    const agent = world.agent('c1');
    const later = 5000;

    const waiting = await agent.wait({ meta: { progressToken: 'w' } });
    await pass(later);
    const asking = await agent.ask({ meta: { progressToken: 'a' } });
    const from = world.told.length;
    await pass(3 * ROUND);

    expect(pingsOn(waiting).map(({ at }) => at)).toEqual(rounds(3 * ROUND));
    expect(pingsOn(asking).map(({ at }) => at)).toEqual(rounds(3 * ROUND, later));
    const ids = [waiting, asking].flatMap(pingsOn).map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(agent.standsAsked.map(since)).toEqual(
      [ROUND, 2 * ROUND, 3 * ROUND].flatMap((at) => [at, at + later]),
    );
    for (const [call, opened] of [
      [waiting, 0],
      [asking, later],
    ] as const) {
      const progress = call.events.filter(
        ({ message }) => (message as { method?: string }).method === 'notifications/progress',
      );
      const ran = 3 * ROUND + later - opened;
      expect(progress.map(({ at }) => since(at) - opened)).toEqual(
        Array.from(
          { length: Math.floor(ran / HOSTED.progressMs) },
          (_, n) => (n + 1) * HOSTED.progressMs,
        ),
      );
      expect(call.headers['x-accel-buffering']).toBe('no');
      expect(isHeld(call)).toBe(true);
    }
    expect(world.told.slice(from)).toEqual([]);
  });

  /** What becomes of a call at a round: how its token and its ping are answered. */
  const OUTCOMES: readonly {
    readonly round: string;
    readonly token?: 'fails';
    readonly pings: PingHabit;
    readonly failsBeside?: boolean;
    readonly call: 'lives' | 'over' | 'asked again';
  }[] = [
    { round: 'stands, answered at once', pings: 'at-once', call: 'lives' },
    { round: 'stands, answered 1 ms before the end', pings: ANSWER_IN - 1, call: 'lives' },
    { round: 'stands, not answered', pings: 'never', call: 'over' },
    { round: 'fails, answered', token: 'fails', pings: 'at-once', call: 'lives' },
    { round: 'fails, not answered', token: 'fails', pings: 'never', call: 'asked again' },
    {
      round: 'stands, not answered, the token failing beside it',
      pings: 'never',
      failsBeside: true,
      call: 'asked again',
    },
  ];

  it.each(OUTCOMES.flatMap((row) => BOTH.map((which) => ({ ...row, ...which }))))(
    'at a round where its token $round: $held $call',
    async ({ open, over, token, pings, failsBeside, call: outcome }) => {
      const { world, agent, call, from } = await holding(open);
      agent.lookupsFail(token === 'fails');
      agent.pings = pings;
      await pass(ROUND);
      expect(pingsOn(call)).toHaveLength(2);
      agent.lookupsFail(false);
      await pass(ANSWER_IN / 2);
      if (failsBeside === true) agent.fail();
      await pass(ANSWER_IN / 2 - 1);
      expect(isHeld(call)).toBe(true);
      expect(world.factsSince(from)).toEqual([]);
      await pass(1);

      expect(world.failures).toHaveLength(token === 'fails' ? 1 : 0);
      if (outcome === 'over') {
        expect(call.destroyed).toBe(true);
        expect(world.factsSince(from)).toEqual([over]);
        return;
      }
      expect(isHeld(call)).toBe(true);
      expect(world.factsSince(from)).toEqual([]);

      // The next round asks again, and a miss there ends it.
      agent.pings = 'never';
      await pass(ROUND - ANSWER_IN);
      expect(pingsOn(call)).toHaveLength(3);
      await pass(ANSWER_IN);
      expect(call.destroyed).toBe(true);
      expect(world.factsSince(from)).toEqual([over]);
    },
  );

  it.each(['at-once', 'never'] as const)(
    'whose token is no longer the user’s has its connection closed, all of it settled, whatever its ping (%s)',
    async (pings) => {
      const world = remoteChannel({ remote: REMOTE });
      const agent = world.agent('c1');
      const other = world.agent('c2');
      await agent.wait();
      const first = await world.assign('c1', 'a');
      await world.assign('c1', 'b');
      expect(world.server.assignments()[0]).toMatchObject({ id: first.id, state: 'taken' });
      const asking = await agent.ask();
      const others = await other.wait();
      const from = world.told.length;

      agent.stands = () => false;
      agent.pings = pings;
      await pass(ROUND);

      expect(world.factsSince(from)).toEqual([
        'cancelled ask @c1',
        'lost a @c1',
        'lost b @c1',
        'absent @c1',
      ]);
      expect(asking.ended || asking.destroyed).toBe(true);
      expect(isHeld(others)).toBe(true);
      await pass(ANSWER_IN);
      expect(world.factsSince(from)).toHaveLength(4);
      expect(world.failures).toEqual([]);
    },
  );
});

describe('the answer to a ping', () => {
  /** A caller of the agent's connection by another token, its request good as long as `valid` says. */
  const sameConnection = (
    valid: () => boolean,
  ): ServedCaller & { readonly connection: string } => ({
    connection: 'c1',
    valid,
    stands: async () => true,
    unjudgedSince: async () => undefined,
  });

  it.each<{
    who: string;
    answer: (sent: {
      world: RemoteChannel;
      agent: RemoteAgent;
      call: RemoteExchange;
      firstPing: string;
    }) => Promise<RemoteExchange>;
    status: number;
    counts: boolean;
  }>([
    {
      who: 'a request of the connection',
      answer: ({ agent, call }) => agent.answer(lastPing(call)),
      status: 202,
      counts: true,
    },
    {
      who: 'a request of the connection by another token',
      answer: ({ agent, call }) => agent.answer(lastPing(call), { as: sameConnection(() => true) }),
      status: 202,
      counts: true,
    },
    {
      who: 'another connection',
      answer: ({ world, call }) => world.agent('c2').answer(lastPing(call)),
      status: 202,
      counts: false,
    },
    {
      who: 'the connection, for an id never sent',
      answer: ({ agent }) => agent.answer('no such ping'),
      status: 202,
      counts: false,
    },
    {
      who: 'the connection, for a ping answered already',
      answer: ({ agent, firstPing }) => agent.answer(firstPing),
      status: 202,
      counts: false,
    },
    {
      who: 'a request no longer valid once its body is in',
      answer: async ({ agent, call }) => {
        let valid = true;
        const sent = await agent.answer(lastPing(call), {
          as: sameConnection(() => valid),
          bodyHeld: true,
        });
        valid = false;
        sent.release();
        await settle();
        return sent;
      },
      status: 401,
      counts: false,
    },
    {
      who: 'a request whose token could not be judged',
      answer: ({ agent, call }) =>
        agent.answer(lastPing(call), {
          as: {
            refused: 503,
            text: HOSTED_TEXT.unjudged,
            mayCancel: { calls: [call.caller() as ServedCaller], withinMs: HOSTED.bodyMs },
          },
        }),
      status: 503,
      counts: false,
    },
  ])('from $who: $status, and it counts: $counts', async ({ answer, status, counts }) => {
    const { world, agent, call, from } = await holding((each) => each.wait());
    const firstPing = lastPing(call);
    agent.pings = 'never';
    await pass(ROUND);

    const sent = await answer({ world, agent, call, firstPing });
    expect(sent.status).toBe(status);
    expect(isHeld(call)).toBe(true);

    await pass(ANSWER_IN);
    expect(isHeld(call)).toBe(counts);
    expect(world.factsSince(from)).toEqual(counts ? [] : ['absent @c1']);
  });

  it('that comes 1 ms late revives nothing', async () => {
    const { world, agent, call, from } = await holding((each) => each.wait());
    agent.pings = ANSWER_IN + 1;
    await pass(ROUND + ANSWER_IN);
    expect(call.destroyed).toBe(true);
    await pass(1);

    expect((await agent.answer(lastPing(call))).status).toBe(202);
    expect(world.factsSince(from)).toEqual(['absent @c1']);
    expect(world.server.presence('c1').state).toBe('absent');
    expect(await world.server.assign('c1', 'check', { code: 'a' })).toEqual({
      refused: 'no-agent',
    });
  });

  it.each([
    ['it lets in the answer', true, undefined, true],
    ['it fails', false, { cause: new Error('The database is away.') }, true],
    ['it ends with neither', false, undefined, false],
  ] as const)(
    'is waited for past its time while its token is being looked up, and the verdict comes then: %s',
    async (_name, answers, failure, lives) => {
      const { world, agent, call, from } = await holding((each) => each.wait());
      const lookup = gate();
      const askedSince: Date[] = [];
      agent.unjudgedSince = async (time) => {
        askedSince.push(time);
        await lookup.wait();
        return failure;
      };
      agent.pings = 'never';
      await pass(ROUND + ANSWER_IN - 1);
      // It comes in its time, and is read after.
      const answer = answers ? await agent.answer(lastPing(call), { bodyHeld: true }) : undefined;
      await pass(1);
      expect(askedSince.map((time) => since(time.getTime()))).toEqual([ROUND]);
      await pass(HOSTED.lookupMs / 2);
      expect(isHeld(call)).toBe(true);
      expect(world.factsSince(from)).toEqual([]);

      answer?.release();
      await settle();
      lookup.release();
      await settle();

      expect(isHeld(call)).toBe(lives);
      expect(world.factsSince(from)).toEqual(lives ? [] : ['absent @c1']);
    },
  );

  it('that never came once proves nothing when it is missed; it does once one came', async () => {
    const world = remoteChannel({ remote: REMOTE });
    const agent = world.agent('c1');
    agent.pings = 'never';
    const call = await agent.wait();
    const from = world.told.length;

    await pass(10 * ROUND + ANSWER_IN);
    expect(pingsOn(call)).toHaveLength(11);
    expect(isHeld(call)).toBe(true);

    agent.pings = 'at-once';
    await pass(ROUND);
    expect(isHeld(call)).toBe(true);
    agent.pings = 'never';
    await pass(ROUND);
    expect(isHeld(call)).toBe(false);
    expect(world.factsSince(from)).toEqual(['absent @c1']);
  });
});

describe('a call nothing was written to while the server stood still', () => {
  const STILL = HOSTED.stillMs;

  it.each([
    ['1 ms less than the limit', STILL - 1, false],
    ['the limit', STILL, true],
  ] as const)(
    'is over before a round writes to it, an assignment or an answer: %s',
    async (_name, stood, over) => {
      // A round: the ping of the opening is the last thing written, the round's own timer 40 s after.
      const round = await holding((agent) => agent.wait());
      const written = round.call.events.length;
      standStill(stood - ROUND);
      await pass(ROUND);
      expect(isHeld(round.call)).toBe(!over);
      expect(round.call.events).toHaveLength(over ? written : written + 1);
      expect(round.world.factsSince(round.from)).toEqual(over ? ['absent @c1'] : []);

      const assigned = await holding((agent) => agent.wait());
      standStill(stood);
      const outcome = await assigned.world.server.assign('c1', 'check', { code: 'a' });
      await settle();
      if (over) {
        expect(outcome).toEqual({ refused: 'no-agent' });
        expect(assigned.world.factsSince(assigned.from)).toEqual(['absent @c1']);
        expect(assigned.call.events).toHaveLength(written);
      } else {
        expect(outcome).toHaveProperty('assignment');
        expect(assigned.world.factsSince(assigned.from)).toContain('taken a @c1');
      }

      const answered = await holding((agent) => agent.ask());
      const id = answered.world.server.pending()[0]?.id as string;
      standStill(stood);
      const answer = answered.world.server.respond(id, { answer: 'This one.' });
      const settled = expect(answer);
      await (over
        ? settled.rejects.toMatchObject({ code: 'already-settled', by: 'cancelled' })
        : settled.resolves.toBeUndefined());
      expect(answered.world.factsSince(answered.from)).toEqual([
        over ? 'cancelled ask @c1' : 'app ask @c1',
      ]);
      if (over) expect(answered.call.events).toHaveLength(written);
    },
  );
});

describe('a call its agent cancelled', () => {
  it.each(BOTH)(
    'is over at once, though the agent goes on answering pings: $held',
    async ({ open, over }) => {
      const { world, agent, call, from } = await holding(open);
      await pass(ROUND);
      expect(pingsOn(call)).toHaveLength(2);

      await agent.cancel(call.rpcId);
      expect(isHeld(call)).toBe(false);
      expect(world.factsSince(from)).toEqual([over]);

      await agent.answer(lastPing(call));
      await pass(3 * ROUND);
      expect(pingsOn(call)).toHaveLength(2);
      expect(world.factsSince(from)).toEqual([over]);
      expect(world.server.presence('c1').state).toBe('absent');
    },
  );
});

describe('a runtime whose agents are not across a network', () => {
  it('writes a held call its progress and nothing else, and keeps it whatever becomes of its token', async () => {
    const world = remoteChannel();
    const agent = world.agent('c1');
    const calls = [
      await agent.wait({ meta: { progressToken: 'w' } }),
      await agent.ask({ meta: { progressToken: 'a' } }),
    ];
    const from = world.told.length;
    agent.valid = false;
    agent.stands = () => false;

    await pass(HOSTED.hourMs);

    for (const call of calls) {
      expect(call.events).toHaveLength(HOSTED.hourMs / HOSTED.progressMs);
      expect(
        call.frames.every(
          (frame) => (frame as { method: string }).method === 'notifications/progress',
        ),
      ).toBe(true);
      expect(isHeld(call)).toBe(true);
    }
    expect(agent.standsAsked).toEqual([]);
    expect(world.told.slice(from)).toEqual([]);
  });
});
