import { describe, expect, it } from 'vitest';
import type { CockpitError } from '../../src/hosted/index.ts';
import { cancellation } from '../support/channel-client.ts';
import {
  failing,
  HOSTED,
  HOSTED_TEXT,
  type HostedAgent,
  type HostedExchange,
  type HostedWorld,
  hostedWorld,
  isHeld,
  type Lookup,
  pass,
  pingsOn,
  UNJUDGED_STATUS,
  useHostedWorlds,
} from '../support/hosted-world.ts';

// The app's `authenticate` failing while calls are held: what it ends, and what it does not.

useHostedWorlds();

const PING = { jsonrpc: '2.0', id: 1, method: 'ping' };

/** A lookup that ends after some time, as another would at once. */
const later =
  (ms: number, lookup: Lookup): Lookup =>
  () =>
    new Promise((resolve, reject) =>
      setTimeout(() => {
        try {
          resolve(lookup());
        } catch (error) {
          reject(error as Error);
        }
      }, ms),
    );
const never: Lookup = () => new Promise(() => {});
const seconds = (count: number) => count * 1000;

/** A waiting call whose agent answered its first ping and answers none after. */
interface Fading {
  readonly world: HostedWorld;
  readonly agent: HostedAgent;
  readonly call: HostedExchange;
}

async function fading(): Promise<Fading> {
  const world = hostedWorld();
  const agent = await world.connected('ann', 'k1');
  const call = await agent.wait();
  agent.pings = 'never';
  return { world, agent, call };
}

describe('a held call whose agent does not answer a ping in time', () => {
  const ASKED = HOSTED.askEveryMs;
  const VERDICT = ASKED + HOSTED.pingWithinMs;
  const NEXT_VERDICT = VERDICT + HOSTED.askEveryMs;
  const well: Lookup = () => 'ann';

  /** What happens, by the time since the call opened. */
  type Script = readonly (readonly [at: number, does: (fading: Fading) => unknown])[];
  /** A request of an agent's whose token does this from then on. */
  const asksWith =
    (lookup: Lookup, tokenOf: (world: HostedWorld, agent: HostedAgent) => string) =>
    async ({ world, agent }: Fading) => {
      const token = tokenOf(world, agent);
      world.lookups(token, lookup);
      await world.request(PING, { path: '/k1', token });
    };
  const own = (_world: HostedWorld, agent: HostedAgent) => agent.token;
  const sameUsers = (world: HostedWorld) => world.token('ann');
  const strangers = (world: HostedWorld) => world.token();
  const from = (lookup: Lookup) => (given: Fading) =>
    given.world.lookups(given.agent.token, lookup);

  const failures: [string, Lookup][] = [
    ['by a throw', failing()],
    ['by its 10 s', never],
  ];

  it.each([
    ...failures.flatMap(
      ([how, fails]): [string, Script, { overAt: number } | { livesAt: number }][] => [
        [
          `it fails at the server’s own check, ${how}`,
          [[ASKED - 1, from(fails)]],
          { livesAt: NEXT_VERDICT },
        ],
        [
          `it fails at a request of the agent’s, ${how}`,
          [
            [ASKED + seconds(5), asksWith(fails, own)],
            [ASKED + seconds(6), from(well)],
          ],
          { livesAt: NEXT_VERDICT - 1 },
        ],
        [
          `it fails for another token of the same user, ${how}`,
          [[ASKED + seconds(5), asksWith(fails, sameUsers)]],
          { overAt: VERDICT },
        ],
        [
          `it fails for a stranger’s token, ${how}`,
          [[ASKED + seconds(5), asksWith(fails, strangers)]],
          { overAt: VERDICT },
        ],
        [
          `it failed for its token, and is well again: the next is a miss, ${how}`,
          [
            [ASKED - 1, from(fails)],
            [ASKED + seconds(15), from(well)],
          ],
          { overAt: NEXT_VERDICT },
        ],
      ],
    ),
    [
      'the answer came in time, its lookup under way, and that ends well',
      [
        [
          VERDICT - seconds(1),
          async ({ world, agent, call }: Fading) => {
            world.lookups(agent.token, later(seconds(6), well));
            await agent.answer(pingsOn(call).at(-1)?.id ?? 'none');
          },
        ],
      ],
      { livesAt: VERDICT + seconds(9) },
    ],
    [
      'the answer came in time, its lookup under way, and that fails',
      [
        [
          VERDICT - seconds(1),
          async ({ world, agent, call }: Fading) => {
            world.lookups(agent.token, later(seconds(6), failing()));
            await agent.answer(pingsOn(call).at(-1)?.id ?? 'none');
          },
        ],
      ],
      { livesAt: VERDICT + seconds(9) },
    ],
    [
      'the answer came late, while another lookup of its token was waited for',
      [
        [VERDICT - seconds(1), asksWith(later(seconds(6), well), own)],
        [
          VERDICT + 1,
          async ({ world, agent, call }: Fading) => {
            world.lookups(agent.token, well);
            await agent.answer(pingsOn(call).at(-1)?.id ?? 'none');
          },
        ],
      ],
      { overAt: VERDICT + seconds(5) },
    ],
    [
      'only another token’s lookup is under way',
      [[VERDICT - seconds(1), asksWith(never, sameUsers)]],
      { overAt: VERDICT },
    ],
  ] as [string, Script, { overAt: number } | { livesAt: number }][])(
    'is over or not by its own token alone: %s',
    async (_name, script, outcome) => {
      const given = await fading();
      const { world, call } = given;
      let now = 0;
      for (const [at, does] of script) {
        await pass(at - now);
        now = at;
        await does(given);
      }

      if ('livesAt' in outcome) {
        await pass(outcome.livesAt - now);
        expect(isHeld(call)).toBe(true);
        expect(world.linesSince(0)).toEqual(['waiting ann/k1']);
        return;
      }
      await pass(outcome.overAt - 1 - now);
      expect(isHeld(call)).toBe(true);
      await pass(1);
      expect(isHeld(call)).toBe(false);
      expect(world.linesSince(0)).toEqual(['waiting ann/k1', 'absent ann/k1']);
    },
  );
});

describe('a cancellation whose token could not be judged', () => {
  /** What a cancellation is sent with. */
  interface Sent {
    readonly token: string;
    readonly sessionId?: string;
    readonly rpcId: string | number;
  }
  interface Case {
    readonly status: number;
    readonly lookup: Lookup;
    readonly sent: (its: Sent, world: HostedWorld) => Sent | Promise<Sent>;
  }
  const unjudged = (sent: Case['sent']): Case => ({
    status: UNJUDGED_STATUS,
    lookup: failing(),
    sent,
  });

  it.each<[string, Case]>([
    ['its own', unjudged((its) => its)],
    [
      'by another token of the same user',
      unjudged((its, world) => ({ ...its, token: world.token('ann') })),
    ],
    ['by a stranger’s token', unjudged((its, world) => ({ ...its, token: world.token() }))],
    [
      'on another session of the same token',
      unjudged(async (its, world) => {
        const other = await world.connected('ann', 'k1', its.token);
        return { ...its, sessionId: String(other.session) };
      }),
    ],
    ['on no session', unjudged(({ token, rpcId }) => ({ token, rpcId }))],
    ['of no call', unjudged((its) => ({ ...its, rpcId: 'no such call' }))],
    ['by its token, now nobody’s', { status: 401, lookup: () => undefined, sent: (its) => its }],
    [
      'after its user was revoked',
      unjudged(async (its, world) => {
        await world.cockpit.revoke('ann');
        return its;
      }),
    ],
  ])(
    'ends a held call only by the very token, session and id it was made with: %s',
    async (name, each) => {
      const { status, lookup, sent } = each;
      const world = hostedWorld();
      const agent = await world.connected('ann', 'k1');
      const call = await agent.ask();
      const its = { token: agent.token, sessionId: String(agent.session), rpcId: call.rpcId };
      const { token, sessionId, rpcId } = await sent(its, world);
      const held = isHeld(call);
      const from = world.told.length;
      world.lookups(token, lookup);

      const answer = await world.request(cancellation(rpcId), {
        path: '/k1',
        token,
        ...(sessionId === undefined ? {} : { sessionId }),
      });

      expect(answer.status).toBe(status);
      expect(answer.body).toBe(status === 401 ? undefined : HOSTED_TEXT.unjudged);
      if (status === 401) expect(answer.pulled).toBe(0);
      expect(isHeld(call)).toBe(name === 'its own' ? false : held);
      expect(world.linesSince(from)).toEqual(name === 'its own' ? ['cancelled ask ann/k1'] : []);
    },
  );

  it.each<
    [string, (world: HostedWorld, agent: HostedAgent) => Promise<HostedExchange | undefined>]
  >([
    ['no call is held', async () => undefined],
    [
      'the call held was made with another token',
      async (world) => (await world.connected('ann', 'k1', world.token('ann'))).ask({ rpcId: 7 }),
    ],
    [
      'as many requests of the user’s as may be are being received',
      async (_world, agent) => {
        const call = await agent.ask({ rpcId: 7 });
        for (let sent = 0; sent < HOSTED.callsPerUser; sent += 1) {
          await agent.send(PING, { bodyHeld: true });
        }
        return call;
      },
    ],
  ])('is not read at all when %s', async (_name, open) => {
    const world = hostedWorld();
    const agent = await world.connected('ann', 'k1');
    const call = await open(world, agent);
    world.lookups(agent.token, failing());

    const answer = await agent.cancel(7);

    expect(answer.status).toBe(UNJUDGED_STATUS);
    expect(answer.body).toBe(HOSTED_TEXT.unjudged);
    expect(answer.pulled).toBe(0);
    if (call !== undefined) expect(isHeld(call)).toBe(true);
  });
});

describe('a token the app forgot, or gave to another, with no call of revoke', () => {
  it.each<[string, Lookup, number]>([
    ['deleted', () => undefined, 0],
    ['deleted, the app slow to say so', later(seconds(9), () => undefined), seconds(9)],
    ['another user’s now', () => 'bob', 0],
  ])('has its calls ended at the next check, and no other’s: %s', async (_name, lookup, takes) => {
    const world = hostedWorld();
    const agent = await world.connected('ann', 'k1');
    const other = await world.connected('ann', 'k2', world.token('ann'));
    const call = await agent.wait();
    const others = await other.wait();
    const from = world.told.length;
    await pass(1);
    world.lookups(agent.token, lookup);

    await pass(HOSTED.askEveryMs + takes - 2);
    expect(isHeld(call)).toBe(true);
    await pass(1);
    expect(isHeld(call)).toBe(false);
    expect(world.linesSince(from)).toEqual(['absent ann/k1']);
    expect(isHeld(others)).toBe(true);

    world.lookups(agent.token, () => 'ann');
    expect((await agent.wait()).status).toBe(404);
    expect((await other.send(PING)).status).toBe(200);
  });
});

describe('an answer of the app’s to a request', () => {
  it('that could not be sent, for the token could not be judged, is refused with what was thrown', async () => {
    const world = hostedWorld();
    const { channel } = world.cockpit;
    const cause = new Error('The database is away, and this is the cause.');
    const agent = await world.connected('ann', 'k1');
    const call = await agent.ask();
    const { id } = (world.told.at(-1)?.record ?? {}) as { id?: string };
    // An answer to the ping would be a request of its own, whose lookup fails as well.
    agent.pings = 'never';
    world.lookups(agent.token, failing(cause));

    const refusal = channel.respond(String(id), { answer: 'This one.' }).then(
      () => undefined,
      (error: unknown) => error as CockpitError<'internal-failure'>,
    );
    await pass(0);

    expect(await refusal).toMatchObject({ code: 'internal-failure', where: 'authenticate' });
    expect((await refusal)?.cause).toBe(cause);
    expect(world.errors.map(({ where }) => where)).toEqual(['authenticate']);
    expect(world.errors[0]?.cause).toBe(cause);
    expect(isHeld(call)).toBe(true);

    world.lookups(agent.token, () => 'ann');
    agent.pings = 'at-once';
    await agent.answer(pingsOn(call).at(-1)?.id ?? 'none');
    await channel.respond(String(id), { answer: 'This one.' });
    expect(isHeld(call)).toBe(false);
    expect(world.told.at(-1)?.line).toBe('app ask ann/k1');
  });
});
