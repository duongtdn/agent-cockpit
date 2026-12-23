import { describe, expect, it } from 'vitest';
import type { ChannelAssignment } from '../../src/channel-server/index.ts';
import { SETTLEMENTS_KEPT } from '../../src/channel-server/recent-settlements.ts';
import { textResult, toolError } from '../support/channel-client.ts';
import { assignmentIn, besidesLoopCalls, LOOP_TEXT } from '../support/channel-loop.ts';
import {
  answerTo,
  isHeld,
  pass,
  pingsOn,
  type RemoteAgent,
  type RemoteChannel,
  type RemoteExchange,
  remoteChannel,
  since,
  twoAgents,
  useRemoteChannels,
} from '../support/channel-remote.ts';
import { HOSTED, HOSTED_TEXT, REMOTE } from '../support/hosted-numbers.ts';

// The assignment an agent holds, given to it again at each of its waiting calls: how long the call
// is held first, what ends the hold, and what a result sent twice is answered.

useRemoteChannels();

const FIRST_HOLD = HOSTED.giveAgainFirstMs;
const HOLD = HOSTED.giveAgainMs;
const ROUND = HOSTED.askEveryMs;
const ANSWER_IN = HOSTED.pingWithinMs;

/** Has an agent take the assignment `a`, the labels given queued behind it; gives the ids. */
async function take(
  world: RemoteChannel,
  agent: RemoteAgent,
  ...line: readonly string[]
): Promise<string[]> {
  await agent.wait();
  const ids = [(await world.assign(agent.connection, 'a')).id];
  for (const label of line) ids.push((await world.assign(agent.connection, label)).id);
  return ids;
}

/** An agent at work on `a`, the labels given queued behind it. */
async function atWork(
  line: readonly string[] = [],
  overrides: Parameters<typeof remoteChannel>[0] = {},
) {
  const world = remoteChannel({ remote: REMOTE, ...overrides });
  const agent = world.agent('c1');
  const [id, behind] = (await take(world, agent, ...line)) as [string, string];
  return { world, agent, id, behind, from: world.told.length };
}

/** Has the agent given what it holds once: the hold that follows is the longer one. */
async function givenOnce(agent: RemoteAgent): Promise<void> {
  const call = await agent.wait();
  await pass(FIRST_HOLD);
  expect(assignmentIn(answerTo(call))).toHaveProperty('note');
}

/** Expects a call given `a` again: one text, the same assignment, with the note. */
function expectGivenAgain(call: RemoteExchange, id: string): void {
  const answer = answerTo(call) as { content: unknown[]; isError?: true } | undefined;
  expect(answer).toBeDefined();
  expect(answer).not.toHaveProperty('isError');
  expect(answer?.content).toHaveLength(1);
  expect(assignmentIn(answer)).toStrictEqual({
    id,
    kind: 'check',
    input: { code: 'a', strict: false },
    note: HOSTED_TEXT.note,
  });
  expect(call.ended).toBe(true);
}

describe('a waiting call of an agent that holds an assignment', () => {
  it('is held 2 s the first time and 90 s each later one, then given the same assignment with a note', async () => {
    const { world, agent, id, from } = await atWork();

    // One the agent lets go unwritten is no time.
    const letGo = await agent.wait();
    await pass(FIRST_HOLD - 1);
    expect(isHeld(letGo)).toBe(true);
    await agent.cancel(letGo.rpcId);

    for (const hold of [FIRST_HOLD, HOLD, HOLD]) {
      const call = await agent.wait();
      const [opened, asked] = [Date.now(), agent.standsAsked.length];
      await pass(hold - 1);
      expect(answerTo(call)).toBeUndefined();
      expect(isHeld(call)).toBe(true);
      await pass(1);
      expectGivenAgain(call, id);
      expect(pingsOn(call).at(-1)?.at).toBe(since(opened + hold));
      expect(agent.standsAsked.length).toBeGreaterThan(asked);
      expect(agent.standsAsked.at(-1)).toBe(opened + hold);
      expect(world.server.presence('c1').state).toBe('working');
    }
    expect(besidesLoopCalls(world.told.slice(from))).toEqual([]);

    // The next assignment begins its own count.
    await agent.returns(id);
    await agent.wait();
    const { id: second } = await world.assign('c1', 'b');
    const again = await agent.wait();
    await pass(FIRST_HOLD - 1);
    expect(answerTo(again)).toBeUndefined();
    await pass(1);
    expect(assignmentIn(answerTo(again))).toMatchObject({ id: second, note: HOSTED_TEXT.note });
  });

  it.each([
    ['a result 1 ms before the hold’s end', 'done', FIRST_HOLD - 1, false],
    ['a result while the ping is out', 'done', FIRST_HOLD + 500, true],
    ['a failure before the hold’s end', 'failed', FIRST_HOLD / 2, false],
  ] as const)(
    'that %s frees becomes a plain waiting one: the head of the line is delivered to it',
    async (_name, state, at, pingOut) => {
      const { world, agent, id, behind, from } = await atWork(['b']);
      const call = await agent.wait();
      if (pingOut) agent.pings = 'never';
      await pass(at);
      expect(isHeld(call)).toBe(true);
      const pinged = pingsOn(call).at(-1)?.id as string;

      const ended =
        state === 'done'
          ? await agent.returns(id)
          : await agent.call('fail_assignment', { assignment: id, reason: 'I cannot.' });
      expect(answerTo(ended)).toEqual(
        textResult(state === 'done' ? LOOP_TEXT.returned(id) : LOOP_TEXT.failed(id)),
      );
      if (pingOut) {
        expect(world.factsSince(from)).toEqual([`${state} a @c1`, 'waiting @c1']);
        await agent.answer(pinged);
      }

      expect(world.factsSince(from)).toEqual([
        `${state} a @c1`,
        'waiting @c1',
        'taken b @c1',
        'working @c1',
      ]);
      expect(assignmentIn(answerTo(call))).toStrictEqual({
        id: behind,
        kind: 'check',
        input: { code: 'b', strict: false },
      });
    },
  );

  it('given the assignment again before its result leaves that result to settle it, once', async () => {
    const { world, agent, id, behind, from } = await atWork(['b']);
    const call = await agent.wait();
    await pass(FIRST_HOLD);
    expectGivenAgain(call, id);

    await agent.returns(id);
    expect(world.factsSince(from)).toEqual(['done a @c1']);
    expect(assignmentIn(answerTo(await agent.wait())).id).toBe(behind);
    expect(world.factsSince(from)).toEqual(['done a @c1', 'taken b @c1']);
  });

  it.each([
    ['during its hold', FIRST_HOLD / 2],
    ['while its ping is out', FIRST_HOLD + 500],
  ])(
    'is answered at once with a cancellation of the assignment %s, and the next one waits',
    async (_name, at) => {
      const { world, agent, id, from } = await atWork();
      const call = await agent.wait();
      agent.pings = 'never';
      await pass(at);
      expect(isHeld(call)).toBe(true);

      world.server.cancel(id);

      expect(answerTo(call)).toEqual(toolError(LOOP_TEXT.cancelled(id)));
      expect(world.factsSince(from)).toEqual(['cancelled a @c1']);
      agent.pings = 'at-once';
      const next = await agent.wait();
      expect(isHeld(next)).toBe(true);
      expect(world.factsSince(from)).toEqual(['cancelled a @c1', 'waiting @c1']);
    },
  );

  it('goes with the ping of its hold’s end, missed: the call alone is over, the work and the line kept', async () => {
    const { world, agent, id, behind, from } = await atWork(['b']);
    const call = await agent.wait();
    agent.pings = 'never';
    await pass(FIRST_HOLD + ANSWER_IN - 1);
    expect(isHeld(call)).toBe(true);
    await pass(1);

    expect(call.destroyed).toBe(true);
    expect(world.factsSince(from)).toEqual([]);
    expect(world.server.assignments()).toMatchObject([
      { id, state: 'taken' },
      { id: behind, state: 'queued' },
    ]);
    expect(world.server.presence('c1').state).toBe('working');
  });

  it('is written to when an agent that never answered a ping misses it', async () => {
    const world = remoteChannel({ remote: REMOTE });
    const agent = world.agent('c1');
    agent.pings = 'never';
    await agent.wait();
    const { id } = await world.assign('c1', 'a');
    await pass(ANSWER_IN);
    expect(world.server.presence('c1').state).toBe('working');

    const call = await agent.wait();
    await pass(ANSWER_IN - 1);
    expect(answerTo(call)).toBeUndefined();
    await pass(1);
    expectGivenAgain(call, id);
  });

  it.each([
    ['its token not judged', true, false],
    ['the ping void', false, true],
  ])('stays held to the next round, then is written to: %s', async (_name, fails, voided) => {
    const { world, agent, id, from } = await atWork();
    const call = await agent.wait();
    agent.lookupsFail(fails);
    if (voided) agent.pings = 'never';
    await pass(FIRST_HOLD + 1000);
    if (voided) agent.fail();
    await pass(ROUND - FIRST_HOLD - 1000 - 1);
    expect(isHeld(call)).toBe(true);
    expect(answerTo(call)).toBeUndefined();
    agent.lookupsFail(false);
    agent.pings = 'at-once';
    await pass(1);

    expectGivenAgain(call, id);
    expect(world.factsSince(from)).toEqual([]);
  });

  it('ends with its connection, the work lost, when the token is no longer the user’s', async () => {
    const { world, agent, from } = await atWork(['b']);
    const call = await agent.wait();
    agent.stands = () => false;
    await pass(FIRST_HOLD);

    expect(isHeld(call)).toBe(false);
    expect(answerTo(call)).toBeUndefined();
    expect(world.factsSince(from)).toEqual(['lost a @c1', 'lost b @c1', 'absent @c1']);
  });
});

describe('the silence of an agent that holds an assignment', () => {
  const LIMIT = 600_000;
  const limited = { assignments: { silenceLimitMs: LIMIT } };

  it('is not ended by its waiting calls: the work is lost a whole limit after, and a call in its hold is told', async () => {
    const { world, agent, id, from } = await atWork([], limited);
    let gone = 0;
    for (const hold of [FIRST_HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD]) {
      const call = await agent.wait();
      await pass(hold);
      gone += hold;
      expectGivenAgain(call, id);
    }
    const inItsHold = await agent.wait();
    await pass(LIMIT - gone - 1);
    expect(isHeld(inItsHold)).toBe(true);
    expect(world.factsSince(from)).toEqual([]);
    await pass(1);

    expect(world.factsSince(from).filter((fact) => fact.startsWith('lost'))).toEqual([
      'lost a @c1',
    ]);
    expect(answerTo(inItsHold)).toEqual(toolError(LOOP_TEXT.lost(id)));
  });

  it.each([
    ['a notice', (agent: RemoteAgent) => agent.call('say', { text: 'Hello.' })],
    [
      'a request',
      async (agent: RemoteAgent) => {
        const call = await agent.ask();
        await agent.cancel(call.rpcId);
      },
    ],
    [
      'a result refused',
      (agent: RemoteAgent, id: string) =>
        agent.call('return_check', { assignment: id, result: { passed: 'maybe' } }),
    ],
  ])('is ended by %s, a waiting call beside it or not', async (_name, call) => {
    const { world, agent, id } = await atWork([], limited);
    await pass(LIMIT / 2);
    await call(agent, id);
    const again = await agent.wait();
    await pass(FIRST_HOLD);
    expectGivenAgain(again, id);

    await pass(LIMIT - FIRST_HOLD - 1);
    expect(world.server.assignments()).toMatchObject([{ id, state: 'taken' }]);
    await pass(1);
    expect(world.server.assignments()).toEqual([]);
  });
});

describe('an agent whose work was lost to its silence', () => {
  it.each([
    ['a notice', (agent: RemoteAgent) => agent.call('say', { text: 'Hello.' })],
    ['a result', (agent: RemoteAgent, id: string) => agent.returns(id)],
  ])(
    'is told so by its next call, and is in the loop again by a waiting call alone: %s',
    async (_name, call) => {
      const LIMIT = 60_000;
      const { world, agent, id } = await atWork([], { assignments: { silenceLimitMs: LIMIT } });
      await pass(LIMIT);
      const from = world.told.length;

      expect(answerTo(await call(agent, id))).toEqual(toolError(LOOP_TEXT.lost(id)));
      expect(world.factsSince(from).filter((fact) => !fact.startsWith('refused'))).toEqual([]);
      expect(world.server.presence('c1').state).toBe('absent');

      expect(isHeld(await agent.wait())).toBe(true);
      expect(world.server.presence('c1').state).toBe('waiting');
    },
  );
});

describe('a request the app settles as it is told it opened', () => {
  it('holds no silence back after: the next assignment is lost at the limit', async () => {
    const LIMIT = 60_000;
    const { world, agent, id } = await atWork([], { assignments: { silenceLimitMs: LIMIT } });
    world.onTold = (sink) => {
      if (sink === 'requestOpened') world.server.cancel(id);
    };
    const asked = await agent.ask();
    expect(answerTo(asked)).toEqual(toolError(LOOP_TEXT.cancelled(id)));
    world.onTold = undefined;

    await agent.wait();
    await world.assign('c1', 'b');
    expect(world.server.presence('c1')).toHaveProperty('silentSince');
    await pass(LIMIT);

    expect(world.server.assignments()).toEqual([]);
  });
});

describe('a newer agent during a hold', () => {
  it('has the held call answered with the text, the work lost, and nothing written after', async () => {
    const world = twoAgents({ told: HOSTED_TEXT.stop, held: 'lost' }, { remote: REMOTE });
    await take(world, world.old);
    const call = await world.old.wait();
    await pass(FIRST_HOLD / 2);
    expect(isHeld(call)).toBe(true);
    const from = world.told.length;

    await world.newer.wait();

    expect(answerTo(call)).toEqual(toolError(HOSTED_TEXT.stop));
    expect(world.factsSince(from)).toEqual(['lost a @old', 'absent @old', 'waiting @new']);
    const written = call.events.length;
    await pass(HOLD);
    expect(call.events).toHaveLength(written);
    expect(world.factsSince(from)).toHaveLength(3);
  });
});

describe('a result or a failure sent twice', () => {
  const fail = (agent: RemoteAgent, id: string) =>
    agent.call('fail_assignment', { assignment: id, reason: 'I cannot.' });
  const DONE = HOSTED_TEXT.alreadyDone;
  const FAILED = HOSTED_TEXT.alreadyFailed;

  it.each<{
    what: string;
    first: (agent: RemoteAgent, id: string) => Promise<unknown>;
    again: (agent: RemoteAgent, id: string) => Promise<RemoteExchange>;
    text: (id: string) => string;
    holdsAnother?: boolean;
  }>([
    {
      what: 'a result, by the result',
      first: (agent, id) => agent.returns(id),
      again: (agent, id) => agent.returns(id),
      text: DONE,
    },
    {
      what: 'a result, by one that no longer fits',
      first: (agent, id) => agent.returns(id),
      again: (agent, id) =>
        agent.call('return_check', { assignment: id, result: { passed: 'maybe' } }),
      text: DONE,
    },
    {
      what: 'a result, by the other kind’s tool',
      first: (agent, id) => agent.returns(id),
      again: (agent, id) => agent.call('return_grade', { assignment: id, result: 5 }),
      text: DONE,
    },
    {
      what: 'a result, by a failure',
      first: (agent, id) => agent.returns(id),
      again: fail,
      text: DONE,
    },
    { what: 'a failure, by a failure', first: fail, again: fail, text: FAILED },
    {
      what: 'a failure, by a result',
      first: fail,
      again: (agent, id) => agent.returns(id),
      text: FAILED,
    },
    {
      what: 'a result, by the result, once the next one is taken',
      first: (agent, id) => agent.returns(id),
      again: (agent, id) => agent.returns(id),
      text: DONE,
      holdsAnother: true,
    },
  ])(
    'is told the app has it, and nothing is told twice: $what',
    async ({ first, again, text, holdsAnother }) => {
      const { world, agent, id, behind } = await atWork(['b']);
      await first(agent, id);
      if (holdsAnother === true) await agent.wait();
      else world.server.cancel(behind);
      const from = world.told.length;

      const answer = answerTo(await again(agent, id));

      const then =
        holdsAnother === true ? HOSTED_TEXT.goOn(behind, 'check') : HOSTED_TEXT.waitForNext;
      expect(answer).toEqual(textResult(`${text(id)} ${then}`));
      expect(world.factsSince(from)).toEqual([]);
    },
  );

  it.each<[string, (given: Awaited<ReturnType<typeof atWork>>) => Promise<RemoteAgent>]>([
    [
      'one cancelled',
      async ({ world, agent, id }) => {
        world.server.cancel(id);
        await agent.call('say', { text: 'Hello.' });
        return agent;
      },
    ],
    [
      'one lost',
      async ({ agent }) => {
        await pass(HOSTED.silenceLimitMs);
        await agent.call('say', { text: 'Hello.' });
        return agent;
      },
    ],
    [
      'one another connection returned',
      async ({ world, agent, id }) => {
        await agent.returns(id);
        return world.agent('c2');
      },
    ],
    [
      'one returned and forgotten since',
      async ({ world, agent, id }) => {
        await agent.returns(id);
        const other = world.agent('c2');
        await other.wait();
        await world.assign('c2', 'x');
        for (let settled = 0; settled < SETTLEMENTS_KEPT; settled += 1) {
          world.server.cancel((await world.assign('c2', 'y')).id);
        }
        return agent;
      },
    ],
  ])('is no longer the agent’s when it is not its own to know: %s', async (_name, ends) => {
    const given = await atWork();
    const agent = await ends(given);
    expect(answerTo(await agent.returns(given.id))).toEqual(
      toolError(LOOP_TEXT.notYoursHoldingNone(given.id)),
    );
  });
});

describe('another waiting call during a hold', () => {
  /** An agent whose waiting call is in its longer hold, whose first ping only is answered. */
  async function inALongHold(overrides: Parameters<typeof remoteChannel>[0] = {}) {
    const given = await atWork([], overrides);
    await givenOnce(given.agent);
    const first = await given.agent.wait({ rpcId: 'first' });
    return { ...given, first, from: given.world.told.length };
  }

  it.each([
    ['into the hold: written when the first’s hold ends', 50_000, HOLD],
    ['after the hold’s end: written then', 70_000, 70_000 + ANSWER_IN],
  ])(
    'of the same connection has the first’s place, its ping missed %s',
    async (_name, came, written) => {
      const { world, agent, id, first, from } = await inALongHold();
      const opened = since(Date.now());
      await pass(came);
      agent.pings = (rpcId) => (rpcId === 'first' ? 'never' : 'at-once');
      const second = await agent.wait({ rpcId: 'second' });
      await pass(ANSWER_IN);
      expect(answerTo(first)).toEqual(toolError(HOSTED_TEXT.replaced));
      if (written > came + ANSWER_IN) {
        await pass(written - came - ANSWER_IN - 1);
        expect(answerTo(second)).toBeUndefined();
        expect(isHeld(second)).toBe(true);
        await pass(1);
      }

      expectGivenAgain(second, id);
      // Both were asked of the second, then.
      expect(pingsOn(second).at(-1)?.at).toBe(opened + written);
      expect(since(agent.standsAsked.at(-1) as number)).toBe(opened + written);
      expect(world.factsSince(from)).toEqual([]);
    },
  );

  it.each([
    ['a cancellation', 'cancelled'],
    ['the loss', 'lost'],
  ] as const)(
    'of the same connection is refused as the first is answered with %s',
    async (_name, state) => {
      const { world, agent, id, first } = await inALongHold({
        assignments: { silenceLimitMs: HOLD },
      });
      // The first giving took its hold of the limit's time.
      await pass(HOLD - FIRST_HOLD - 5000);
      agent.pings = (rpcId) => (rpcId === 'first' ? 'never' : 'at-once');
      const second = await agent.wait({ rpcId: 'second' });
      expect(isHeld(second)).toBe(true);
      if (state === 'cancelled') world.server.cancel(id);
      else await pass(5000);

      expect(answerTo(first)).toEqual(toolError(LOOP_TEXT[state](id)));
      expect(answerTo(second)).toEqual(toolError(HOSTED_TEXT.alreadyOpen));
    },
  );

  /** The same agent connected anew: its new connection is passed the place at its first waiting call. */
  async function connectedAnew() {
    const world = twoAgents({ told: HOSTED_TEXT.replaced, held: 'passed' }, { remote: REMOTE });
    const [id] = (await take(world, world.old)) as [string];
    return { world, id };
  }

  it('of the agent connected anew: the first is answered as replaced, the rest of the hold goes on', async () => {
    const { world, id } = await connectedAnew();
    await givenOnce(world.old);
    const first = await world.old.wait();
    await pass(50_000);
    const from = world.told.length;

    const second = await world.newer.wait();

    expect(answerTo(first)).toEqual(toolError(HOSTED_TEXT.replaced));
    expect(world.factsSince(from)).toEqual(['absent @old', 'taken a @new', 'working @new']);
    await pass(HOLD - 50_000 - 1);
    expect(answerTo(second)).toBeUndefined();
    expect(isHeld(second)).toBe(true);
    await pass(1);
    expectGivenAgain(second, id);
    expect(world.factsSince(from)).toHaveLength(3);
  });

  it('of the agent connected anew with none open is held as a first one, and given the note', async () => {
    const { world, id } = await connectedAnew();
    const call = await world.newer.wait();
    await pass(FIRST_HOLD - 1);
    expect(isHeld(call)).toBe(true);
    await pass(1);

    expectGivenAgain(call, id);
    const [taken] = world.server.assignments() as [ChannelAssignment];
    expect(taken).toMatchObject({ id, state: 'taken', connection: 'new' });
  });
});
