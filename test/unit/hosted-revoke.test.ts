import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { request } from '../../src/channel/index.ts';
import { isCockpitError } from '../../src/hosted/index.ts';
import { cancellation, gate, QUEST, toolCall } from '../support/channel-client.ts';
import {
  answerTo,
  consoleSaid,
  HOSTED,
  type HostedAgent,
  type HostedExchange,
  type HostedWorld,
  hostedWorld,
  INITIALIZE,
  isHeld,
  type Lookup,
  pass,
  pingsOn,
  settle,
  useHostedWorlds,
} from '../support/hosted-world.ts';

// What `revoke` and `close` end, at whatever point it is: nothing of a user's is served, told or
// written once `revoke` resolved, but what they begin anew.

useHostedWorlds();

/** A lookup that waits for the test: it gives the user once it is let go. */
function slowly(user: string): { readonly lookup: Lookup; readonly end: () => void } {
  const held = gate();
  return { lookup: () => held.wait().then(() => user), end: held.release };
}

/** Whether a call's stream ended, and with nothing for its agent. */
const endedWithNothing = (call: HostedExchange): boolean =>
  call.status === 200 && call.ended && answerTo(call) === undefined;

/** The request told opened last: a presence may be told after it. */
const lastAsked = (world: HostedWorld) =>
  world.told.findLast(({ line }) => line.startsWith('opened'))?.record as unknown as {
    readonly id: string;
  };

const codeOf = (error: unknown) => (isCockpitError(error) ? error.code : error);

/** What a call of the app's was refused with: the error's code, or the error itself. */
const refusalOf = async (act: () => unknown): Promise<unknown> => {
  try {
    await act();
    return undefined;
  } catch (error) {
    return codeOf(error);
  }
};

describe('a request on its way when its user is revoked', () => {
  const KINDS: [string, (held: HostedExchange) => Record<string, unknown>][] = [
    ['initialize', () => INITIALIZE],
    ['ping', () => ({ jsonrpc: '2.0', id: 1, method: 'ping' })],
    ['tools/list', () => ({ jsonrpc: '2.0', id: 1, method: 'tools/list' })],
    ['a cancellation', ({ rpcId }) => cancellation(rpcId)],
    ['a notice', () => toolCall(1, 'say', { text: 'Hello.' })],
    ['a request', () => toolCall(1, 'ask', { question: 'Which?' })],
    ['a waiting call', () => toolCall(1, 'next_assignment')],
    [
      'the answer to a ping',
      (held) => ({ jsonrpc: '2.0', id: pingsOn(held)[0]?.id ?? 'none', result: {} }),
    ],
  ];

  it.each(
    KINDS.flatMap(([kind, of]) => [
      [kind, 'its token looked up', of] as const,
      [kind, 'its body arriving', of] as const,
    ]),
  )('is refused 401, and nothing of it is told or begun: %s, %s', async (kind, point, of) => {
    const world = hostedWorld();
    const agent = await world.connected('ann', 'k1');
    agent.pings = 'never';
    const message = of(await agent.ask());
    const lookup = slowly('ann');
    const begins = kind === 'initialize';
    const sessions = world.sessionIds.length;

    const onItsWay = { ...(begins ? { token: agent.token } : {}) };
    if (begins) agent.session = undefined;
    if (point === 'its token looked up') world.lookups(agent.token, lookup.lookup);
    const answer = await agent.send(message, {
      ...onItsWay,
      bodyHeld: point === 'its body arriving',
    });
    await world.cockpit.revoke('ann');
    const from = world.told.length;
    lookup.end();
    answer.release();
    await settle();

    expect(answer.status).toBe(401);
    expect(answer.body).toBeUndefined();
    expect(answer.headers).not.toHaveProperty('mcp-session-id');
    expect(world.sessionIds).toHaveLength(sessions);
    expect(world.linesSince(from)).toEqual([]);
  });

  it('leaves nothing behind, at whatever moment of its lookup’s end the revocation comes', async () => {
    for (let turns = 0; turns < 24; turns += 1) {
      const world = hostedWorld();
      const agent = world.agent('ann', 'k1');
      const lookup = slowly('ann');
      world.lookups(agent.token, lookup.lookup);
      const begins = agent.post(INITIALIZE);
      await settle();

      lookup.end();
      for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
      await world.cockpit.revoke('ann');
      await settle();

      if (begins.status === 200) {
        // It was served before: its session is ended.
        world.lookups(agent.token, () => 'ann');
        const later = await agent.send(
          { jsonrpc: '2.0', id: 1, method: 'ping' },
          { sessionId: begins.headers['mcp-session-id'] as string },
        );
        expect({ turns, status: later.status }).toEqual({ turns, status: 404 });
      } else expect({ turns, status: begins.status }).toEqual({ turns, status: 401 });
    }
  });

  it('is served when it is another user’s, though its lookup was under way then', async () => {
    const world = hostedWorld();
    await world.connected('ann', 'k1');
    const bob = await world.connected('bob', 'k1');
    const lookup = slowly('bob');
    world.lookups(bob.token, lookup.lookup);

    const says = await bob.say();
    await world.cockpit.revoke('ann');
    lookup.end();
    await settle();

    expect(says.status).toBe(200);
    expect(world.linesSince(0)).toEqual(['notice say bob/k1']);
  });
});

describe('a call held when its user is revoked', () => {
  /** What is open of ann's agent, and what comes after for it. */
  interface Open {
    readonly calls: readonly HostedExchange[];
    readonly later: () => unknown;
  }
  /** Has ann's agent hold an assignment. */
  async function working(world: HostedWorld, agent: HostedAgent): Promise<void> {
    await agent.wait();
    await world.assign('ann', 'k1', 'a');
  }

  it.each<[string, (world: HostedWorld, agent: HostedAgent, check: () => void) => Promise<Open>]>([
    [
      'a request whose input is being checked',
      async (_world, agent, check) => ({ calls: [await agent.ask()], later: check }),
    ],
    [
      'a waiting call, work on its way to it, its agent asked',
      async (world, agent) => {
        agent.pings = 'never';
        const call = await agent.wait();
        await world.assign('ann', 'k1', 'a');
        const ping = pingsOn(call).at(-1)?.id ?? 'none';
        return { calls: [call], later: () => agent.answer(ping) };
      },
    ],
    [
      'a waiting call, work on its way to it, its token looked up',
      async (world, agent) => {
        const call = await agent.wait();
        const lookup = slowly('ann');
        world.lookups(agent.token, lookup.lookup);
        await world.assign('ann', 'k1', 'a');
        return { calls: [call], later: lookup.end };
      },
    ],
    [
      'a waiting call kept a while before its agent’s work is given again',
      async (world, agent) => {
        await working(world, agent);
        return { calls: [await agent.wait()], later: () => {} };
      },
    ],
    [
      'a waiting call, and the one that stands by for it',
      async (_world, agent) => {
        agent.pings = 'never';
        return { calls: [await agent.wait(), await agent.wait()], later: () => {} };
      },
    ],
  ])(
    'has its stream ended with nothing, and what comes later does nothing: %s',
    async (_name, open) => {
      const checked = gate();
      const slow = request({
        description: 'Ask the person.',
        input: z.object({ question: z.string() }).refine(async () => {
          await checked.wait();
          return true;
        }),
        output: z.object({ answer: z.string() }),
      });
      const world = hostedWorld({ channel: { ...QUEST, ask: slow } as unknown as typeof QUEST });
      const agent = await world.connected('ann', 'k1');
      const { calls, later } = await open(world, agent, checked.release);
      expect(calls.map(isHeld)).toEqual(calls.map(() => true));

      await world.cockpit.revoke('ann');
      await settle();
      expect(calls.map(endedWithNothing)).toEqual(calls.map(() => true));
      const from = world.told.length;
      const written = calls.map(({ frames }) => frames.length);
      await later();
      await pass(HOSTED.giveAgainMs + HOSTED.askEveryMs);

      expect(world.linesSince(from)).toEqual([]);
      expect(calls.map(({ frames }) => frames.length)).toEqual(written);
    },
  );
});

describe('revoke', () => {
  it('settles all of a user’s before it resolves, each told once, and touches no other user', async () => {
    const world = hostedWorld();
    const works = await world.connected('ann', 'k1');
    const waits = await world.connected('ann', 'k2');
    const bobs = await world.connected('bob', 'k1');
    await works.wait();
    await world.assign('ann', 'k1', 'a');
    await world.assign('ann', 'k1', 'b');
    await world.assign('ann', 'k1', 'c');
    const asks = await works.ask();
    const held = await waits.wait();
    const others = await bobs.wait();
    const from = world.told.length;

    const outcome = await world.cockpit.revoke('ann');
    const lines = world.linesSince(from);

    expect(outcome).toEqual({ action: 'revoked' });
    const at = (key: string) => lines.filter((line) => line.endsWith(` ann/${key}`));
    // The work and its line in their order, then the agent gone; the request once, wherever it comes.
    expect(at('k1').filter((line) => !line.includes(' ask '))).toEqual([
      'lost a ann/k1',
      'lost b ann/k1',
      'lost c ann/k1',
      'absent ann/k1',
    ]);
    expect(at('k1').filter((line) => line.includes(' ask '))).toEqual(['cancelled ask ann/k1']);
    expect(at('k2')).toEqual(['absent ann/k2']);
    expect(lines).toHaveLength(6);
    expect([asks, held].map(isHeld)).toEqual([false, false]);
    expect(isHeld(others)).toBe(true);
    expect(world.cockpit.channel.presence(bobs.target).state).toBe('waiting');

    await pass(HOSTED.askEveryMs);
    expect(world.linesSince(from)).toHaveLength(6);
  });

  it('finds nothing for a user with none, and refuses still a lookup of theirs under way', async () => {
    const world = hostedWorld();
    const token = world.token('ann');
    const lookup = slowly('ann');
    world.lookups(token, lookup.lookup);
    const agent = world.agent('ann', 'k1', token);
    const answer = await agent.send(INITIALIZE);

    expect(await world.cockpit.revoke('ann')).toEqual({ action: 'nothing-to-revoke' });
    lookup.end();
    await settle();

    expect(answer.status).toBe(401);
    expect(world.sessionIds).toEqual([]);
  });

  it('forgets what was settled, and is no ban: a token still known is served, from its beginning', async () => {
    const world = hostedWorld();
    const { channel } = world.cockpit;
    const agent = await world.connected('ann', 'k1');
    await agent.wait();
    const { id: work } = await world.assign('ann', 'k1', 'a');
    await agent.returns(work);
    await agent.ask();
    const { id: asked } = lastAsked(world);
    await channel.respond(asked, { answer: 'x' });
    expect(await channel.cancel(work)).toMatchObject({ action: 'nothing-to-cancel' });

    await world.cockpit.revoke('ann');

    expect(await refusalOf(() => channel.cancel(work))).toBe('unknown-id');
    expect(await refusalOf(() => channel.respond(asked, { answer: 'x' }))).toBe('unknown-id');
    expect((await agent.wait()).status).toBe(404);
    expect((await agent.initialize()).status).toBe(200);
    expect(isHeld(await agent.wait())).toBe(true);
    expect(channel.presence(agent.target).state).toBe('waiting');
  });

  it('called by a follower told of a take-over ends both agents, each record with its place, and forgets all of it', async () => {
    const world = hostedWorld();
    const { cockpit } = world;
    const older = await world.connected('ann', 'k1');
    await older.wait();
    await world.assign('ann', 'k1', 'a');
    const { id: behind } = await world.assign('ann', 'k1', 'b');
    const from = world.told.length;
    let revoked: Promise<unknown> | undefined;
    world.onTold = (line) => {
      if (line === 'lost a') revoked = cockpit.revoke('ann');
    };

    const newers = await (await world.connected('ann', 'k1')).wait();

    expect(await revoked).toEqual({ action: 'revoked' });
    expect(endedWithNothing(newers)).toBe(true);
    expect(world.linesSince(from).toSorted()).toEqual([
      'absent ann/k1',
      'lost a ann/k1',
      'lost b ann/k1',
    ]);
    expect(consoleSaid()).toEqual([]);
    expect(await refusalOf(() => cockpit.channel.cancel(behind))).toBe('unknown-id');
  });

  it.each([
    ['nothing', undefined],
    ['an empty text', ''],
    ['257 characters', 'u'.repeat(HOSTED.idLength + 1)],
  ])('of what is no user is a TypeError: %s', async (_name, user) => {
    const { cockpit } = hostedWorld();

    expect(await refusalOf(() => cockpit.revoke(user as string))).toBeInstanceOf(TypeError);
  });
});

describe('close', () => {
  it('ends every stream with no event, tells nobody, and refuses all that comes after', async () => {
    const world = hostedWorld();
    const { cockpit } = world;
    const works = await world.connected('ann', 'k1');
    await works.wait();
    const { id: work } = await world.assign('ann', 'k1', 'a');
    const asks = await works.ask();
    const { id: asked } = lastAsked(world);
    const waits = await (await world.connected('bob', 'k1')).wait();
    const calls = [asks, waits];
    expect(calls.map(isHeld)).toEqual([true, true]);
    const written = calls.map(({ frames }) => frames.length);
    const [from, lookups] = [world.told.length, world.asked.length];

    await cockpit.close();
    await cockpit.close();
    await settle();

    expect(calls.map(endedWithNothing)).toEqual([true, true]);
    expect(calls.map(({ frames }) => frames.length)).toEqual(written);
    const answers = [
      await works.say(),
      await works.say({ headers: { origin: 'https://quest.example' } }),
      await works.say({ token: null }),
      await works.say({ path: '/' }),
    ];
    expect(answers.map(({ status }) => status)).toEqual([503, 503, 503, 503]);
    expect(answers.map(({ pulled }) => pulled)).toEqual([0, 0, 0, 0]);
    expect(answers.map(({ headers }) => headers.connection)).toEqual(answers.map(() => 'close'));
    expect(world.asked).toHaveLength(lookups);

    const { channel } = cockpit;
    for (const act of [
      () => channel.assign(works.target, 'check', { code: 'x' }),
      () => channel.respond(asked, { answer: 'x' }),
      () => channel.cancel(work),
    ]) {
      const refusal = await refusalOf(act);
      expect(refusal).toBeInstanceOf(Error);
      expect(refusal).not.toHaveProperty('code');
    }
    expect(() => channel.presence(works.target)).not.toThrow();

    await pass(2 * HOSTED.silenceLimitMs);
    expect(world.told).toHaveLength(from);
    expect(world.errors).toEqual([]);
  });
});
