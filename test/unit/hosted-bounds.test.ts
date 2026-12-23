import { describe, expect, it, vi } from 'vitest';
import { toolError } from '../support/channel-client.ts';
import { assignmentIn } from '../support/channel-loop.ts';
import {
  answerTo,
  failing,
  HOSTED,
  HOSTED_TEXT,
  type HostedAgent,
  type HostedExchange,
  type HostedWorld,
  hostedWorld,
  INITIALIZE,
  isHeld,
  pass,
  pingsOn,
  settle,
  UNJUDGED_STATUS,
  useHostedWorlds,
} from '../support/hosted-world.ts';

// What one user may hold of the server: each bound at its last value and one over, and nobody
// else's use of it changed.

useHostedWorlds();

const TOO_MANY_CALLS = toolError(HOSTED_TEXT.tooManyCalls);
const PING = { jsonrpc: '2.0', id: 1, method: 'ping' };

/** Counts from 1 to a number. */
const upTo = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

/** Opens so many requests of an agent's, each held. */
async function asks(agent: HostedAgent, count: number): Promise<HostedExchange[]> {
  const open: HostedExchange[] = [];
  for (const _ of upTo(count)) open.push(await agent.ask());
  expect(open.filter(isHeld)).toHaveLength(count);
  return open;
}

describe('a body', () => {
  it.each([
    ['by default', {}, HOSTED.bodyBytes],
    ['of the size the app gives', { limits: { callBytes: 1024 } }, 1024],
  ])('%s is served at its largest, refused one byte over', async (_name, options, most) => {
    const world = hostedWorld(options);
    const agent = world.agent('ann', 'k1');
    const sized = (bytes: number) => {
      const bare = JSON.stringify({ ...INITIALIZE, pad: '' }).length;
      return JSON.stringify({ ...INITIALIZE, pad: 'x'.repeat(bytes - bare) });
    };

    expect((await agent.send(INITIALIZE, { text: sized(most) })).status).toBe(200);
    expect((await agent.send(INITIALIZE, { text: sized(most + 1) })).status).toBe(413);
  });
});

describe('the calls a user holds open', () => {
  it('are 32 over every key and session, of either kind: one more is refused, and there is room once one ends', async () => {
    const world = hostedWorld();
    // At the eighth key: an agent that returned its work, the next one in its line.
    const last = await world.connected('ann', 'k8');
    await last.wait();
    const { id } = await world.assign('ann', 'k8', 'w');
    const { id: inLine } = await world.assign('ann', 'k8', 'x');
    await last.returns(id);

    const waiting: HostedExchange[] = [];
    const agents: HostedAgent[] = [];
    for (const key of upTo(7)) {
      const agent = await world.connected('ann', `k${key}`);
      agents.push(agent);
      waiting.push(await agent.wait());
    }
    const [first] = agents as [HostedAgent];
    first.pings = 'never';
    const standsBy = await first.wait();
    const asked = await asks(first, HOSTED.callsPerUser - 8);
    expect([...waiting, standsBy].filter(isHeld)).toHaveLength(8);

    expect(answerTo(await first.ask())).toEqual(TOO_MANY_CALLS);
    expect(answerTo(await last.ask())).toEqual(TOO_MANY_CALLS);
    expect(answerTo(await last.wait())).toEqual(TOO_MANY_CALLS);
    expect(isHeld(await (await world.connected('bob', 'k1')).wait())).toBe(true);

    await first.cancel(asked[0]?.rpcId ?? 0);
    expect(assignmentIn(answerTo(await last.wait())).id).toBe(inLine);
    expect(isHeld(await last.ask())).toBe(true);
    expect(answerTo(await last.ask())).toEqual(TOO_MANY_CALLS);
  });

  it('keep a newer agent out, with no place taken and no rank given, when they are too many', async () => {
    const world = hostedWorld();
    const holder = await world.connected('ann', 'k1');
    const holds = await holder.wait();
    const elsewhere = await world.connected('ann', 'k2');
    const asked = await asks(elsewhere, HOSTED.callsPerUser - 1);
    const from = world.told.length;

    const refused = await world.connected('ann', 'k1');
    expect(answerTo(await refused.wait())).toEqual(TOO_MANY_CALLS);
    expect(isHeld(holds)).toBe(true);
    expect(world.linesSince(from)).toEqual([]);

    // One that waits after it, and is served, is the older of the two.
    await elsewhere.cancel(asked[0]?.rpcId ?? 0);
    const served = await world.connected('ann', 'k1');
    const serveds = await served.wait();
    expect(isHeld(serveds)).toBe(true);
    expect(isHeld(await refused.wait())).toBe(true);
    expect(answerTo(serveds)).toEqual(toolError(HOSTED_TEXT.stop));
  });
});

describe('the requests of a user being received', () => {
  /** Sends so many requests of an agent's whose bodies do not end. */
  async function arriving(agent: HostedAgent, count: number): Promise<HostedExchange[]> {
    const sent: HostedExchange[] = [];
    for (const _ of upTo(count)) sent.push(await agent.send(PING, { bodyHeld: true }));
    return sent;
  }

  it('are 32: one more is refused unread, before anything else of it is looked at', async () => {
    const world = hostedWorld();
    const agent = await world.connected('ann', 'k1');
    const sent = await arriving(agent, HOSTED.callsPerUser);

    for (const given of [{}, { path: '/' }, { method: 'GET' }, { sessionId: 'none' }]) {
      const refused = await agent.send(PING, given);
      expect(refused.status).toBe(403);
      expect(refused.body).toBe(HOSTED_TEXT.tooManyCalls);
      expect(refused.headers.connection).toBe('close');
      expect(refused.pulled).toBe(0);
    }
    expect((await (await world.connected('bob', 'k1')).send(PING)).status).toBe(200);

    sent[0]?.release();
    await settle();
    expect(sent[0]?.status).toBe(200);
    expect((await agent.send(PING)).status).toBe(200);
  });

  it('count until their refusal is over: a body given up on, a second more, while its agent may read why', async () => {
    const world = hostedWorld();
    const agent = await world.connected('ann', 'k1');
    const sent = await arriving(agent, HOSTED.callsPerUser);

    await pass(HOSTED.bodyMs);
    expect(sent.map(({ status }) => status)).toEqual(sent.map(() => 408));
    await pass(HOSTED.refusedBodyMs - 1);
    expect((await agent.send(PING)).status).toBe(403);
    await pass(1);

    expect((await agent.send(PING)).status).toBe(200);
  });

  it('count so too when their token could not be judged and they might have cancelled a call; else not at all', async () => {
    const world = hostedWorld({ limits: { callsPerUser: 1 } });
    const agent = await world.connected('ann', 'k1');
    const other = await world.connected('ann', 'k2', world.token('ann'));
    const statusOfAnother = async () => (await other.send(PING)).status;
    world.lookups(agent.token, failing());
    expect((await agent.send(PING, { bodyHeld: true })).status).toBe(UNJUDGED_STATUS);
    expect(await statusOfAnother()).toBe(200);

    world.lookups(agent.token, () => 'ann');
    await agent.ask();
    world.lookups(agent.token, failing());
    const sent = await agent.send(PING, { bodyHeld: true });
    await pass(HOSTED.bodyMs);
    expect(sent.status).toBe(UNJUDGED_STATUS);
    await pass(HOSTED.refusedBodyMs - 1);
    expect(await statusOfAnother()).toBe(403);
    await pass(1);

    expect(await statusOfAnother()).toBe(200);
  });

  it('are counted apart from the calls held: the answer to a ping is heard with 32 of them', async () => {
    const world = hostedWorld();
    const agent = await world.connected('ann', 'k1');
    agent.pings = 'never';
    const [first] = await asks(agent, HOSTED.callsPerUser);

    const ping = pingsOn(first as HostedExchange)[0]?.id as string;
    expect((await agent.answer(ping)).status).toBe(202);
  });

  it('are nobody’s while their token is being looked up', async () => {
    const world = hostedWorld();
    const agent = await world.connected('ann', 'k1');
    const slow = world.token('ann');
    world.lookups(slow, () => new Promise(() => {}));
    for (const _ of upTo(HOSTED.callsPerUser)) await agent.send(PING, { token: slow });

    expect((await agent.send(PING)).status).toBe(200);
  });

  it.each<[string, () => unknown]>([
    ['knew it', () => 'ann'],
    ['failed', failing()],
  ])(
    'are none of those whose client left while their token was looked up, once the lookup %s',
    async (_name, outcome) => {
      const world = hostedWorld();
      const agent = await world.connected('ann', 'k1');
      // Its call held: a request of the same token may bring its cancellation, whatever the lookup says.
      const held = await agent.ask();
      const other = await world.connected('ann', 'k1', world.token('ann'));
      const ends: (() => void)[] = [];
      world.lookups(agent.token, () =>
        new Promise((resolve) => ends.push(() => resolve(undefined))).then(outcome),
      );
      const timers = vi.getTimerCount();
      const gone: HostedExchange[] = [];
      for (const _ of upTo(HOSTED.callsPerUser)) {
        gone.push(await agent.send(PING, { bodyHeld: true }));
      }
      for (const each of gone) each.close();
      await settle();

      for (const end of ends) end();
      await settle();

      expect(ends).toHaveLength(HOSTED.callsPerUser);
      expect((await other.send(PING)).status).toBe(200);
      expect(isHeld(held)).toBe(true);
      expect(vi.getTimerCount()).toBe(timers);
    },
  );
});

describe('the keys of a user in the loop', () => {
  it.each([
    ['8 by default', {}, HOSTED.keysPerUser],
    ['as many as the app gives', { limits: { keysPerUser: 1 } }, 1],
  ])(
    'are %s: at one more a waiting call is refused, a notice is not',
    async (_name, options, most) => {
      const world = hostedWorld(options);
      const bobs = await (await world.connected('bob', 'k1')).wait();
      const held: HostedExchange[] = [];
      const agents: HostedAgent[] = [];
      for (const key of upTo(most)) {
        const agent = await world.connected('ann', `k${key}`);
        agents.push(agent);
        held.push(await agent.wait());
      }
      expect(held.filter(isHeld)).toHaveLength(most);

      const over = await world.connected('ann', 'one-more');
      expect(answerTo(await over.wait())).toEqual(toolError(HOSTED_TEXT.tooManyKeys(most)));
      await over.say();
      expect(world.linesSince(0).at(-1)).toBe('notice say ann/one-more');

      // A newer agent at a key that is in the loop is no key more.
      const newer = await world.connected('ann', 'k1');
      const newers = await newer.wait();
      expect(isHeld(newers)).toBe(true);
      expect(answerTo(held[0] as HostedExchange)).toEqual(toolError(HOSTED_TEXT.stop));

      await newer.cancel(newers.rpcId);
      expect(isHeld(await over.wait())).toBe(true);
      expect(isHeld(bobs)).toBe(true);
    },
  );
});

describe('the limits of the loop', () => {
  it('are 16 in line behind the one taken, by default', async () => {
    const world = hostedWorld();
    await (await world.connected('ann', 'k1')).wait();
    await world.assign('ann', 'k1', 'taken');
    for (const place of upTo(HOSTED.lineLimit)) {
      expect(await world.assign('ann', 'k1', 'x')).toMatchObject({ state: 'queued', place });
    }

    await expect(world.assign('ann', 'k1', 'over')).rejects.toMatchObject({
      code: 'line-full',
      limit: HOSTED.lineLimit,
    });
  });

  it('are those the app gives: the line, the grace, the silence', async () => {
    const world = hostedWorld({
      assignments: { lineLimit: 0, grace: '2s', silenceLimit: '10m' },
    });
    const agent = await world.connected('ann', 'k1');
    await agent.wait();
    const { id } = await world.assign('ann', 'k1', 'a');
    await expect(world.assign('ann', 'k1', 'b')).rejects.toMatchObject({ limit: 0 });
    await agent.returns(id);
    const from = world.told.length;
    await pass(1999);
    expect(world.linesSince(from)).toEqual([]);
    await pass(1);
    expect(world.linesSince(from)).toEqual(['absent ann/k1']);

    await agent.wait();
    await world.assign('ann', 'k1', 'c');
    await pass(600_000 - 1);
    expect(world.linesSince(from)).not.toContain('lost c ann/k1');
    await pass(1);
    expect(world.linesSince(from)).toContain('lost c ann/k1');
  });
});

describe('the sessions of a user', () => {
  /** Whether an agent's session is known still: any other answer than 404 to a request of its. */
  const known = async (agent: HostedAgent) => (await agent.send(PING)).status !== 404;

  /** Begins so many sessions of ann's, a millisecond apart. */
  async function begin(world: HostedWorld, count: number): Promise<HostedAgent[]> {
    const agents: HostedAgent[] = [];
    for (const _ of upTo(count)) {
      agents.push(await world.connected('ann', 'k1'));
      await pass(1);
    }
    return agents;
  }

  it.each<[string, (world: HostedWorld, agent: HostedAgent) => Promise<unknown>]>([
    ['a call held', (_world, agent) => agent.ask()],
    [
      'an assignment',
      async (world, agent) => {
        await agent.wait();
        await world.assign('ann', 'k1', 'a');
      },
    ],
    ['a request being received', (_world, agent) => agent.send(PING, { bodyHeld: true })],
  ])(
    'are 64: one more ends the one longest idle, never one with %s, nor another user’s',
    async (_name, open) => {
      const world = hostedWorld();
      const bobs = await world.connected('bob', 'k1');
      await pass(1);
      const agents = await begin(world, HOSTED.sessionsPerUser);
      const [busy, idle, next] = agents as [HostedAgent, HostedAgent, HostedAgent];
      await open(world, busy);
      // Its last request ended, and nothing it left makes the first one busy but what is open.
      await pass(1);

      const more = await world.connected('ann', 'k1');
      expect(more.session).toBeDefined();
      expect(await known(idle)).toBe(false);
      expect([await known(busy), await known(next), await known(more), await known(bobs)]).toEqual([
        true,
        true,
        true,
        true,
      ]);
    },
  );

  it('are refused to begin with all 64 open; another user’s begins', async () => {
    const world = hostedWorld({ limits: { callsPerUser: 100 } });
    const agents = await begin(world, HOSTED.sessionsPerUser);
    for (const agent of agents) expect(isHeld(await agent.ask())).toBe(true);

    const refused = await world.agent('ann', 'k1').initialize();
    expect(refused.status).toBe(403);
    expect(refused.body).toBe(HOSTED_TEXT.tooManyAgents);
    expect(refused.headers).not.toHaveProperty('mcp-session-id');
    expect((await world.agent('bob', 'k1').initialize()).status).toBe(200);
  });

  it('end after 24 h with nothing open, as what was settled is forgotten then', async () => {
    const world = hostedWorld();
    const idle = await world.connected('ann', 'k1');
    const used = await world.connected('ann', 'k1');
    const busy = await world.connected('ann', 'k2');
    await busy.wait();
    const { id: held } = await world.assign('ann', 'k2', 'a');
    const { id: settled } = await world.assign('ann', 'k2', 'b');
    const { channel } = world.cockpit;
    await channel.cancel(settled);
    await busy.returns(held);
    const call = await busy.wait();

    await pass(HOSTED.keptMs - HOSTED.hourMs);
    expect(await known(used)).toBe(true);
    expect(await channel.cancel(settled)).toMatchObject({ action: 'nothing-to-cancel' });

    await pass(2 * HOSTED.hourMs);
    expect(await known(idle)).toBe(false);
    expect(await known(used)).toBe(true);
    expect(isHeld(call)).toBe(true);
    await expect(channel.cancel(settled)).rejects.toMatchObject({ code: 'unknown-id' });
  });
});

describe('what a user settled', () => {
  it('is remembered by user, over their keys: another’s flood forgets none of it', async () => {
    const world = hostedWorld({ limits: { keysPerUser: 2 } });
    const { channel } = world.cockpit;
    for (const [user, key] of [
      ['ann', 'k1'],
      ['ann', 'k2'],
      ['bob', 'k1'],
    ] as const) {
      await (await world.connected(user, key)).wait();
      await world.assign(user, key, 'held');
    }
    /** Hands so many at a place and cancels each; gives the ids. */
    async function cancelled(user: string, key: string, count: number): Promise<string[]> {
      const ids: string[] = [];
      for (const _ of upTo(count)) {
        const { id } = await channel.assign({ user, key }, 'check', { code: 'x' });
        await channel.cancel(id);
        ids.push(id);
      }
      return ids;
    }
    const known = (id: string) =>
      channel.cancel(id).then(
        ({ action }) => action,
        ({ code }: { code: string }) => code,
      );

    const [first] = (await cancelled('ann', 'k1', 1)) as [string];
    const [second] = (await cancelled('ann', 'k2', HOSTED.perOwnerKept - 1)) as [string];
    await cancelled('bob', 'k1', 1001);
    expect(await known(first)).toBe('nothing-to-cancel');

    await cancelled('ann', 'k2', 1);
    expect([await known(first), await known(second)]).toEqual(['unknown-id', 'nothing-to-cancel']);
  });
});

describe('what a user used up', () => {
  it('is theirs again once their agents left, were revoked or lapsed; nothing of them runs on', async () => {
    const world = hostedWorld();
    const { cockpit } = world;
    const leaves = await world.connected('ann', 'k1');
    await leaves.cancel((await leaves.wait()).rpcId);
    const closes = await world.connected('ann', 'k2');
    (await closes.wait()).close();
    (await closes.ask()).close();
    await cockpit.revoke('ann');
    const revoked = await world.connected('ann', 'k3');
    await revoked.wait();
    await world.assign('ann', 'k3', 'a');
    await revoked.wait();
    await cockpit.revoke('ann');
    const lapses = await world.connected('ann', 'k4');
    await lapses.wait();
    await world.assign('ann', 'k4', 'b');

    await pass(HOSTED.keptMs + HOSTED.hourMs);
    expect(world.linesSince(0)).toContain('lost b ann/k4');
    // The hourly one alone.
    expect(vi.getTimerCount()).toBe(1);

    const agents: HostedAgent[] = [];
    for (const _ of upTo(HOSTED.sessionsPerUser)) {
      agents.push(await world.connected('ann', `k${(agents.length % HOSTED.keysPerUser) + 1}`));
    }
    expect((await (agents[0] as HostedAgent).send(PING)).status).toBe(200);
    const held: HostedExchange[] = [];
    for (const agent of agents.slice(0, HOSTED.keysPerUser)) held.push(await agent.wait());
    expect(held.filter(isHeld)).toHaveLength(HOSTED.keysPerUser);
    await asks(agents[0] as HostedAgent, HOSTED.callsPerUser - HOSTED.keysPerUser);

    await cockpit.close();
    expect(vi.getTimerCount()).toBe(0);
  });
});
