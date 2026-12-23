import { describe, expect, it } from 'vitest';
import type { ChannelAssignment } from '../../src/hosted/index.ts';
import { toolError } from '../support/channel-client.ts';
import { assignmentIn, LOOP_TEXT } from '../support/channel-loop.ts';
import {
  answerTo,
  connectionAt,
  connectionOf,
  HOSTED,
  HOSTED_TEXT,
  type HostedAgent,
  type HostedExchange,
  type HostedWorld,
  hostedWorld,
  isHeld,
  pass,
  useHostedWorlds,
} from '../support/hosted-world.ts';

// Two agents of one user and one key: which one has the place, what the other is told, and which
// session is the same agent's, connected anew.

useHostedWorlds();

const STOP = toolError(HOSTED_TEXT.stop);
const REPLACED = toolError(HOSTED_TEXT.replaced);
const ALREADY_OPEN = toolError(HOSTED_TEXT.alreadyOpen);

/** An agent at the place every test here is about. */
const atThePlace = (world: HostedWorld) => world.connected('ann', 'k1');

/** Two agents of the place, connected in turn, neither ranked, with their connections. */
async function two() {
  const world = hostedWorld();
  const [one, other] = [await atThePlace(world), await atThePlace(world)];
  return {
    world,
    one,
    other,
    ones: await connectionOf(world, one),
    others: await connectionOf(world, other),
  };
}

type State = 'waits' | 'works' | 'is in its grace';

/** Has an agent wait, then work, then return its work, as far as the state asks. */
async function bring(world: HostedWorld, agent: HostedAgent, state: State): Promise<void> {
  await agent.wait();
  if (state === 'waits') return;
  const { id } = await world.assign('ann', 'k1', 'w');
  if (state === 'is in its grace') await agent.returns(id);
}

/** The connection a waiting call was held for, and what the call was answered. */
const outcome = (world: HostedWorld, call: HostedExchange) => ({
  holder: connectionAt(world, 'ann', 'k1'),
  held: isHeld(call),
  answer: answerTo(call),
});

describe('a waiting call', () => {
  it('is served at a place nobody has, and at one its own agent has', async () => {
    const { world, one, ones } = await two();
    expect(outcome(world, await one.wait())).toEqual({ holder: ones, held: true });

    const { id } = await world.assign('ann', 'k1', 'w');
    await one.returns(id);
    expect(outcome(world, await one.wait())).toEqual({ holder: ones, held: true });
  });

  it.each<State>(['waits', 'works', 'is in its grace'])(
    'of a newer agent takes the place of an older that %s',
    async (state) => {
      const { world, one, other, others } = await two();
      await bring(world, one, state);

      expect(outcome(world, await other.wait())).toEqual({ holder: others, held: true });
      expect(world.cockpit.channel.presence(other.target).state).toBe('waiting');
    },
  );

  it.each<State>(['waits', 'works', 'is in its grace'])(
    'of an older agent is refused while a newer %s',
    async (state) => {
      const { world, one, other, others } = await two();
      await one.wait();
      await bring(world, other, state);
      const from = world.told.length;

      expect(outcome(world, await one.wait())).toEqual({
        holder: others,
        held: false,
        answer: STOP,
      });
      expect(world.linesSince(from)).toEqual([]);
    },
  );

  it('of an older agent is served once the newer has left', async () => {
    const { world, one, other, ones } = await two();
    await one.wait();
    const newers = await other.wait();
    await other.cancel(newers.rpcId);

    expect(outcome(world, await one.wait())).toEqual({ holder: ones, held: true });
  });

  it.each<[string, (agent: HostedAgent) => Promise<unknown>]>([
    ['initialize', async () => {}],
    ['ping', (agent) => agent.send({ jsonrpc: '2.0', id: 1, method: 'ping' })],
    ['tools/list', (agent) => agent.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })],
    ['a notice', (agent) => agent.say()],
    ['a request', (agent) => agent.ask()],
  ])(
    'is what ranks an agent, not %s: the one that waits first is the older',
    async (_name, act) => {
      const world = hostedWorld();
      const [early, late] = [await atThePlace(world), await atThePlace(world)];
      await act(early);

      const lates = await late.wait();
      expect(isHeld(lates)).toBe(true);
      const earlys = await early.wait();

      expect(isHeld(earlys)).toBe(true);
      expect(answerTo(lates)).toEqual(STOP);
    },
  );
});

describe('an agent displaced', () => {
  it.each<[string, (agent: HostedAgent) => Promise<HostedExchange>, served: string]>([
    ['a waiting call', (agent) => agent.wait(), 'held'],
    ['a result', (agent) => agent.returns('x'), LOOP_TEXT.notYoursHoldingNone('x')],
    [
      'a failure',
      (agent) => agent.call('fail_assignment', { assignment: 'x', reason: 'I cannot.' }),
      LOOP_TEXT.notYoursHoldingNone('x'),
    ],
  ])(
    'is told to stop at each %s while the newer has the place, and served after',
    async (_name, call, served) => {
      const world = hostedWorld();
      const [older, newer] = [await atThePlace(world), await atThePlace(world)];
      await older.wait();
      const newers = await newer.wait();

      expect(answerTo(await call(older))).toEqual(STOP);
      expect(answerTo(await call(older))).toEqual(STOP);
      expect(isHeld(newers)).toBe(true);

      await newer.cancel(newers.rpcId);
      const after = await call(older);
      if (served === 'held') expect(isHeld(after)).toBe(true);
      else expect(answerTo(after)).toEqual(toolError(served));
    },
  );

  it('is the newest once it begins again', async () => {
    const world = hostedWorld();
    const [older, newer] = [await atThePlace(world), await atThePlace(world)];
    await older.wait();
    const newers = await newer.wait();
    expect(answerTo(await older.wait())).toEqual(STOP);

    await older.initialize();
    expect(isHeld(await older.wait())).toBe(true);
    expect(answerTo(newers)).toEqual(STOP);
  });
});

/** The records of an assignment told since a point, as `state` and `connection`. */
function pathOf(world: HostedWorld, id: string, from: number) {
  return world.told.slice(from).flatMap(({ record }) => {
    const { id: told, state, connection, target } = record as unknown as ChannelAssignment;
    return told === id ? [{ state, connection, target }] : [];
  });
}

describe('the work of the agent that had the place', () => {
  it.each([
    ['is lost when a newer agent takes it', 'mark-2', 'lost'],
    ['is passed on when it is the same agent, connected anew', 'mark-1', 'passed'],
  ] as const)('%s: the records say whose it is now', async (_name, mark, becomes) => {
    const { world, one, other, ones, others } = await two();
    const target = { user: 'ann', key: 'k1' };
    await one.wait('mark-1');
    const { id: work } = await world.assign('ann', 'k1', 'a');
    const { id: behind } = await world.assign('ann', 'k1', 'b');
    const from = world.told.length;

    await other.wait(mark);

    expect(pathOf(world, work, from)).toEqual([
      becomes === 'lost'
        ? { state: 'lost', connection: ones, target }
        : { state: 'taken', connection: others, target },
    ]);
    expect(pathOf(world, behind, from).at(-1)).toEqual({
      state: becomes === 'lost' ? 'taken' : 'queued',
      connection: others,
      target,
    });
    expect(world.cockpit.channel.presence(target)).toMatchObject({
      state: 'working',
      connection: others,
      target,
    });
  });

  it('stays its own when it was killed at it: an older agent is let in at the silence limit, not before', async () => {
    const { world, one, other, ones } = await two();
    await one.wait();
    await other.wait();
    await world.assign('ann', 'k1', 'a');
    const from = world.told.length;

    expect(answerTo(await one.wait())).toEqual(STOP);
    await pass(HOSTED.silenceLimitMs - 1);
    expect(answerTo(await one.wait())).toEqual(STOP);
    expect(world.linesSince(from)).toEqual([]);
    await pass(1);

    expect(outcome(world, await one.wait())).toEqual({ holder: ones, held: true });
    expect(world.linesSince(from)).toEqual(['lost a ann/k1', 'absent ann/k1', 'waiting ann/k1']);
  });

  it('is lost at once to a new session, whose first waiting call has the place and the line', async () => {
    const { world, one, other } = await two();
    await one.wait();
    await other.wait();
    await world.assign('ann', 'k1', 'a');
    const { id } = await world.assign('ann', 'k1', 'b');
    const from = world.told.length;

    const started = await atThePlace(world);
    expect(assignmentIn(answerTo(await started.wait())).id).toBe(id);
    expect(world.linesSince(from)).toContain('lost a ann/k1');
  });
});

describe('the same agent, connected anew', () => {
  it('has its rank again by the call it sends again, the old one gone', async () => {
    const world = hostedWorld();
    const [first, second] = [await atThePlace(world), await atThePlace(world)];
    const lost = await first.wait('mark-1');
    lost.close();
    const seconds = await second.wait('mark-2');
    await second.cancel(seconds.rpcId);

    const anew = await atThePlace(world);
    const again = await anew.wait('mark-1');
    expect(isHeld(again)).toBe(true);
    // The second is still the newer of the two.
    expect(isHeld(await second.wait('mark-3'))).toBe(true);
    expect(answerTo(again)).toEqual(STOP);
  });

  it('has its work again by the call that brought it, sent again', async () => {
    const world = hostedWorld();
    const agent = await atThePlace(world);
    await agent.wait('mark-0');
    const { id: first } = await world.assign('ann', 'k1', 'a');
    const { id } = await world.assign('ann', 'k1', 'b');
    await agent.returns(first);
    expect(assignmentIn(answerTo(await agent.wait('mark-1'))).id).toBe(id);
    const from = world.told.length;

    const anew = await atThePlace(world);
    const again = await anew.wait('mark-1');
    await pass(HOSTED.giveAgainFirstMs);

    expect(assignmentIn(answerTo(again))).toMatchObject({ id, note: HOSTED_TEXT.note });
    expect(world.linesSince(from)).toEqual(['absent ann/k1', 'taken b ann/k1', 'working ann/k1']);
  });

  it('has the place at once while the old call is open, and gives it back to the old session', async () => {
    const world = hostedWorld();
    const old = await atThePlace(world);
    const olds = await old.wait('mark-1');
    const from = world.told.length;

    const anew = await atThePlace(world);
    const again = await anew.wait('mark-1');
    expect(answerTo(olds)).toEqual(REPLACED);
    expect(isHeld(again)).toBe(true);
    expect(world.linesSince(from)).toEqual(['absent ann/k1', 'waiting ann/k1']);

    const back = await old.wait('mark-2');
    expect(answerTo(again)).toEqual(REPLACED);
    expect(isHeld(back)).toBe(true);
  });

  it.each([
    ['was refused', 'at-once'],
    ['stands by', 'never'],
  ] as const)(
    'is known by the call it holds open, though a second of its %s',
    async (_name, pings) => {
      const world = hostedWorld();
      const old = await atThePlace(world);
      const first = await old.wait('mark-1');
      old.pings = pings;
      const second = await old.wait('mark-2');
      if (pings === 'at-once') expect(answerTo(second)).toEqual(ALREADY_OPEN);
      else expect(isHeld(second)).toBe(true);

      const anew = await atThePlace(world);
      const again = await anew.wait('mark-1');

      expect(answerTo(first)).toEqual(REPLACED);
      expect(answerTo(second)).toEqual(pings === 'at-once' ? ALREADY_OPEN : REPLACED);
      expect(isHeld(again)).toBe(true);
    },
  );

  it('is displaced still when a newer agent took its place', async () => {
    const world = hostedWorld();
    const [old, newer] = [await atThePlace(world), await atThePlace(world)];
    await old.wait('mark-1');
    const newers = await newer.wait('mark-2');

    const anew = await atThePlace(world);
    expect(answerTo(await anew.wait('mark-1'))).toEqual(STOP);
    expect(isHeld(newers)).toBe(true);
  });
});

describe('an agent of its own', () => {
  it('is a session that has a rank, whatever mark a later call of its carries', async () => {
    const world = hostedWorld();
    const [ranked, holder] = [await atThePlace(world), await atThePlace(world)];
    await ranked.wait('mark-0');
    const holders = await holder.wait('mark-1');

    expect(answerTo(await ranked.wait('mark-1'))).toEqual(STOP);
    expect(isHeld(holders)).toBe(true);
  });

  it.each<[string, string | undefined]>([
    ['no mark', undefined],
    ['a mark nobody sent', 'mark-9'],
    ['the mark of the same user’s agent at another key', 'mark-k2'],
    ['the mark of another user’s agent', 'mark-bob'],
  ])(
    'is a session whose first waiting call carries %s: the place is its own, the work lost',
    async (_name, mark) => {
      const world = hostedWorld();
      const elsewhere = [
        await (await world.connected('ann', 'k2')).wait('mark-k2'),
        await (await world.connected('bob', 'k1')).wait('mark-bob'),
      ];
      const holder = await atThePlace(world);
      await holder.wait('mark-1');
      await world.assign('ann', 'k1', 'a');
      const from = world.told.length;

      const newer = await atThePlace(world);
      expect(isHeld(await newer.wait(mark))).toBe(true);

      expect(world.linesSince(from)).toEqual(['lost a ann/k1', 'absent ann/k1', 'waiting ann/k1']);
      expect(answerTo(await holder.wait('mark-2'))).toEqual(STOP);
      expect(elsewhere.map(isHeld)).toEqual([true, true]);
    },
  );

  it('is even the same agent whose new call comes before the one it sends again: that one is its second', async () => {
    const world = hostedWorld();
    const old = await atThePlace(world);
    await old.wait('mark-1');
    await world.assign('ann', 'k1', 'a');
    const from = world.told.length;

    const anew = await atThePlace(world);
    const fresh = await anew.wait('mark-2');
    const again = await anew.wait('mark-1');

    expect(world.linesSince(from)).toEqual(['lost a ann/k1', 'absent ann/k1', 'waiting ann/k1']);
    expect(isHeld(fresh)).toBe(true);
    expect(answerTo(again)).toEqual(ALREADY_OPEN);
  });
});

describe('two agents that call again each time they are told to stop', () => {
  it('change the place once, whatever they do', async () => {
    const { world, one, other, ones, others } = await two();
    const from = world.told.length;
    await one.wait();
    const others1 = await other.wait();
    for (let turn = 0; turn < 10; turn += 1) expect(answerTo(await one.wait())).toEqual(STOP);

    expect(isHeld(others1)).toBe(true);
    const holders = world.told
      .slice(from)
      .map(({ record }) => record as unknown as { state: string; connection: string })
      .filter(({ state }) => state === 'waiting')
      .map(({ connection }) => connection);
    expect(holders).toEqual([ones, others]);
  });
});
