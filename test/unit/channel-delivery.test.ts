import { describe, expect, it } from 'vitest';
import { ChannelClosedError } from '../../src/channel-server/index.ts';
import { type Gate, gate, textResult, toolError } from '../support/channel-client.ts';
import { assignmentIn, handed, LOOP_TEXT } from '../support/channel-loop.ts';
import {
  answerTo,
  isHeld,
  type PingHabit,
  pass,
  pingsOn,
  type RemoteAgent,
  type RemoteChannel,
  type RemoteExchange,
  remoteChannel,
  settle,
  since,
  twoAgents,
  useRemoteChannels,
} from '../support/channel-remote.ts';
import { HOSTED, HOSTED_TEXT, REMOTE } from '../support/hosted-numbers.ts';

// What is written to a call held open across a network: an assignment, an answer. Neither goes out
// before the agent's token stands and the agent has answered.

useRemoteChannels();

const ROUND = HOSTED.askEveryMs;
const ANSWER_IN = HOSTED.pingWithinMs;
const REPLY = { answer: 'This one.' };

/** How the two questions are answered once something is to be written. */
interface Questions {
  readonly name: string;
  readonly token: 'stands' | 'fails' | 'no longer the user’s' | 'fails beside';
  readonly pings: PingHabit;
  /** Whether the agent never answered any ping before, either. */
  readonly answeredNone?: boolean;
}

const YES: Questions = { name: 'both answered', token: 'stands', pings: 'at-once' };
const NEVER_ANSWERED: Questions = {
  name: 'the ping missed by an agent that never answered one',
  token: 'stands',
  pings: 'never',
  answeredNone: true,
};
const MISSED: Questions = { name: 'the ping missed', token: 'stands', pings: 'never' };
const FAILED: Questions = {
  name: 'the token not judged, the ping answered',
  token: 'fails',
  pings: 'at-once',
};
const FAILED_UNANSWERED: Questions = {
  name: 'the token not judged, the ping not answered',
  token: 'fails',
  pings: 'never',
};
const VOID: Questions = {
  name: 'the ping not answered, a lookup of the token failing beside it',
  token: 'fails beside',
  pings: 'never',
};
const REFUSED: Questions = {
  name: 'the token no longer the user’s',
  token: 'no longer the user’s',
  pings: 'at-once',
};

/** Has the agent answer from now on as a row says. */
function answersAs(agent: RemoteAgent, { token, pings }: Questions): void {
  agent.lookupsFail(token === 'fails');
  if (token === 'no longer the user’s') agent.stands = () => false;
  agent.pings = pings;
}

/** An agent whose call has been open for a second, its opening ping answered or not as a row says. */
async function opened(questions: Questions, open: (agent: RemoteAgent) => Promise<RemoteExchange>) {
  const world = remoteChannel({ remote: REMOTE });
  const agent = world.agent('c1');
  if (questions.answeredNone === true) agent.pings = 'never';
  const call = await open(agent);
  await pass(1000);
  return { world, agent, call, from: world.told.length };
}

/** Lets the longest answer there may be to a ping sent now go by, a token failing meanwhile if a row says so. */
async function answered(agent: RemoteAgent, { token }: Questions): Promise<void> {
  await pass(1000);
  if (token === 'fails beside') agent.fail();
  await pass(ANSWER_IN - 1000);
}

/** An agent that waits, its token's lookups held from now on until released. */
async function waitingWithHeldLookups(overrides: Parameters<typeof remoteChannel>[0] = {}) {
  const world = remoteChannel({ remote: REMOTE, ...overrides });
  const agent = world.agent('c1');
  const call = await agent.wait();
  const lookup = holdLookups(agent);
  return { world, agent, call, lookup, from: world.told.length };
}

/** Holds each lookup of an agent's token until the gate is released; each then says that it stands. */
function holdLookups(agent: RemoteAgent): Gate {
  const lookup = gate();
  agent.stands = async () => {
    await lookup.wait();
    return true;
  };
  return lookup;
}

describe('an assignment handed to an agent that waits', () => {
  it.each([
    { ...YES, outcome: 'taken' },
    { ...NEVER_ANSWERED, outcome: 'taken' },
    { ...MISSED, outcome: 'over' },
    { ...FAILED, outcome: 'queued' },
    { ...FAILED_UNANSWERED, outcome: 'queued' },
    { ...VOID, outcome: 'queued' },
    { ...REFUSED, outcome: 'over' },
  ] as const)(
    'is queued first, then goes by the two answers: $name: $outcome',
    async ({ outcome, ...row }) => {
      const { world, agent, call, from } = await opened(row, (each) => each.wait());
      answersAs(agent, row);

      const assignment = handed(await world.server.assign('c1', 'check', { code: 'a' }));
      expect(assignment).toMatchObject({ state: 'queued', place: 1 });
      expect(world.server.presence('c1').state).toBe('waiting');
      expect(world.factsSince(from)).toEqual(['queued a 1 @c1']);
      expect(answerTo(call)).toBeUndefined();
      await settle();
      await answered(agent, row);

      if (outcome === 'taken') {
        expect(world.factsSince(from)).toEqual(['queued a 1 @c1', 'taken a @c1', 'working @c1']);
        expect(assignmentIn(answerTo(call))).toEqual({
          id: assignment.id,
          kind: 'check',
          input: { code: 'a', strict: false },
        });
        return;
      }
      expect(answerTo(call)).toBeUndefined();
      expect(isHeld(call)).toBe(outcome === 'queued');
      expect(world.factsSince(from)).toEqual(
        outcome === 'queued' ? ['queued a 1 @c1'] : ['queued a 1 @c1', 'lost a @c1', 'absent @c1'],
      );
      expect(world.failures).toHaveLength(row.token === 'fails' ? 1 : 0);
    },
  );

  it.each(['the ping first', 'the token first'])(
    'is written at the later of the two answers, never before: %s',
    async (order) => {
      const { world, agent, call, lookup, from } = await waitingWithHeldLookups();
      agent.pings = 'never';
      await world.assign('c1', 'a');
      expect(pingsOn(call)).toHaveLength(2);
      const { id: ping } = pingsOn(call).at(-1) as { id: string };
      const steps = [
        () => agent.answer(ping),
        async () => {
          lookup.release();
          await settle();
        },
      ];
      if (order === 'the token first') steps.reverse();

      await steps[0]?.();
      await pass(1000);
      expect(answerTo(call)).toBeUndefined();
      expect(world.factsSince(from)).toEqual(['queued a 1 @c1']);
      await steps[1]?.();
      expect(answerTo(call)).toBeDefined();
      expect(world.factsSince(from)).toEqual(['queued a 1 @c1', 'taken a @c1', 'working @c1']);
    },
  );

  it('sends no second ping while one is out, and is judged at that one’s end', async () => {
    const { world, agent, call, from } = await opened(YES, (each) => each.wait());
    agent.pings = 'never';
    await pass(ROUND - 1000);
    expect(pingsOn(call).map(({ at }) => at)).toEqual([0, ROUND]);

    await pass(10_000);
    await world.assign('c1', 'a');
    await pass(ANSWER_IN - 10_000 - 1);
    expect(pingsOn(call)).toHaveLength(2);
    expect(world.factsSince(from)).toEqual(['queued a 1 @c1']);
    await pass(1);
    expect(world.factsSince(from)).toEqual(['queued a 1 @c1', 'lost a @c1', 'absent @c1']);
  });

  it('needs a lookup of the token begun after it came: one under way does not do', async () => {
    const { world, agent, call, from } = await opened(YES, (each) => each.wait());
    const lookups = [gate(), gate()];
    let begun = 0;
    agent.stands = async () => {
      await lookups[begun++]?.wait();
      return true;
    };
    await pass(ROUND - 1000);
    expect(begun).toBe(1);

    await world.assign('c1', 'a');
    lookups[0]?.release();
    await pass(1000);
    expect(begun).toBe(2);
    expect(answerTo(call)).toBeUndefined();
    expect(world.factsSince(from)).toEqual(['queued a 1 @c1']);

    lookups[1]?.release();
    await settle();
    expect(answerTo(call)).toBeDefined();
    expect(world.factsSince(from)).toEqual(['queued a 1 @c1', 'taken a @c1', 'working @c1']);
  });

  it('left queued by a token not judged is taken at the next round, both asked again', async () => {
    const { world, agent, call, from } = await opened(YES, (each) => each.wait());
    agent.lookupsFail(true);
    await world.assign('c1', 'a');
    agent.lookupsFail(false);
    const [asked, pinged] = [agent.standsAsked.length, pingsOn(call).length];

    await pass(ROUND - 1000 - 1);
    expect(world.factsSince(from)).toEqual(['queued a 1 @c1']);
    await pass(1);

    expect(agent.standsAsked.slice(asked).map(since)).toEqual([ROUND]);
    expect(
      pingsOn(call)
        .slice(pinged)
        .map(({ at }) => at),
    ).toEqual([ROUND]);
    expect(world.factsSince(from)).toEqual(['queued a 1 @c1', 'taken a @c1', 'working @c1']);
  });

  it.each([
    [0, false],
    [2, false],
    [2, true],
  ])(
    'is not counted against a line of %i while it is delivered, nor when a token not judged left it (%s)',
    async (lineLimit, failed) => {
      const { world, agent } = await waitingWithHeldLookups({ assignments: { lineLimit } });
      if (failed) agent.lookupsFail(true);

      for (let place = 1; place <= lineLimit + 1; place += 1) {
        expect(await world.assign('c1', `n${place}`)).toMatchObject({ state: 'queued', place });
      }
      expect(await world.server.assign('c1', 'check', { code: 'over' })).toEqual({
        refused: 'line-full',
        limit: lineLimit,
      });
    },
  );

  it.each<{
    what: string;
    behind?: boolean;
    meanwhile: (given: {
      world: RemoteChannel;
      agent: RemoteAgent;
      call: RemoteExchange;
      ids: readonly string[];
    }) => unknown;
    told: readonly string[];
    call: 'held' | 'answered' | 'over';
  }>([
    {
      what: 'it is cancelled: the call waits on',
      meanwhile: ({ world, ids }) => world.server.cancel(ids[0] as string),
      told: ['cancelled a @c1'],
      call: 'held',
    },
    {
      what: 'it is cancelled with one behind: that one is delivered',
      behind: true,
      meanwhile: ({ world, ids }) => world.server.cancel(ids[0] as string),
      told: ['cancelled a @c1', 'queued b 1 @c1', 'taken b @c1', 'working @c1'],
      call: 'answered',
    },
    {
      what: 'the one behind is cancelled',
      behind: true,
      meanwhile: ({ world, ids }) => world.server.cancel(ids[1] as string),
      told: ['cancelled b @c1', 'taken a @c1', 'working @c1'],
      call: 'answered',
    },
    {
      what: 'the agent cancels its call',
      meanwhile: ({ agent, call }) => agent.cancel(call.rpcId),
      told: ['lost a @c1', 'absent @c1'],
      call: 'over',
    },
    {
      what: 'the call’s stream closes',
      meanwhile: ({ call }) => call.close(),
      told: ['lost a @c1', 'absent @c1'],
      call: 'over',
    },
    {
      what: 'its connection is closed',
      meanwhile: ({ world }) => world.server.closeConnection('c1'),
      told: ['lost a @c1', 'absent @c1'],
      call: 'over',
    },
    {
      what: 'the runtime is closed: nothing is told',
      meanwhile: ({ world }) => world.server.close(),
      told: [],
      call: 'over',
    },
  ])(
    'meets what happens before the answers: $what',
    async ({ behind, meanwhile, told, call: ends }) => {
      const { world, agent, call, lookup } = await waitingWithHeldLookups();
      const ids = [(await world.assign('c1', 'a')).id];
      if (behind === true) ids.push((await world.assign('c1', 'b')).id);
      const from = world.told.length;

      await meanwhile({ world, agent, call, ids });
      await settle();
      lookup.release();
      await settle();

      expect(world.factsSince(from)).toEqual(told);
      expect(isHeld(call)).toBe(ends === 'held');
      expect(answerTo(call) !== undefined).toBe(ends === 'answered');
    },
  );

  it('meets a newer agent before the answers: it goes with the line, and nothing of it to the older call', async () => {
    const world = twoAgents({ told: HOSTED_TEXT.stop, held: 'lost' }, { remote: REMOTE });
    const olders = await world.old.wait();
    const lookup = holdLookups(world.old);
    const { id } = await world.assign('old', 'a');
    const from = world.told.length;

    const newers = await world.newer.wait();
    lookup.release();
    await settle();

    expect(world.factsSince(from)).toEqual([
      'absent @old',
      'queued a 1 @new',
      'taken a @new',
      'working @new',
    ]);
    expect(answerTo(olders)).toEqual(toolError(HOSTED_TEXT.stop));
    expect(assignmentIn(answerTo(newers)).id).toBe(id);
  });
});

describe('a waiting call that finds work in line', () => {
  it('is given it at once, with nothing asked of its agent', async () => {
    const world = remoteChannel({ remote: REMOTE });
    const agent = world.agent('c1');
    await agent.wait();
    const { id } = await world.assign('c1', 'a');
    const next = await world.assign('c1', 'b');
    await agent.returns(id);
    agent.stands = () => {
      throw new Error('It is not to be asked.');
    };
    const asked = agent.standsAsked.length;

    const call = agent.post({
      jsonrpc: '2.0',
      id: 90,
      method: 'tools/call',
      params: { name: 'next_assignment', arguments: {} },
    });
    await settle();

    expect(assignmentIn(answerTo(call)).id).toBe(next.id);
    expect(pingsOn(call)).toEqual([]);
    expect(agent.standsAsked).toHaveLength(asked);
    expect(world.failures).toEqual([]);
  });
});

/** What an answer to a request came to: nothing, or what it was refused with. */
function refusalOf(answer: Promise<void>): Promise<unknown> {
  return answer.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
}

const settledBy = (by: string) => expect.objectContaining({ code: 'already-settled', by });

describe('an answer to a request', () => {
  it.each([
    { ...YES, outcome: 'written' },
    { ...NEVER_ANSWERED, outcome: 'written' },
    { ...MISSED, outcome: 'cancelled' },
    { ...FAILED, outcome: 'refused' },
    { ...FAILED_UNANSWERED, outcome: 'refused' },
    { ...VOID, outcome: 'refused' },
    { ...REFUSED, outcome: 'cancelled' },
  ] as const)('goes by the two answers: $name: $outcome', async ({ outcome, ...row }) => {
    const { world, agent, call, from } = await opened(row, (each) => each.ask());
    const id = world.server.pending()[0]?.id as string;
    const cause = new Error('The database is away, and this is the cause.');
    answersAs(agent, row);
    if (row.token === 'fails') {
      agent.lookupsFail(false);
      agent.stands = () => {
        agent.fail(cause);
        throw cause;
      };
    }

    const answer = refusalOf(world.server.respond(id, REPLY));
    await pass(1000);
    // One asked for this answer, but where the opening's is still out.
    expect(pingsOn(call)).toHaveLength(row.answeredNone === true ? 1 : 2);
    if (row.pings === 'never') expect(answerTo(call)).toBeUndefined();
    if (row.token === 'fails beside') agent.fail(cause);
    await pass(ANSWER_IN - 1000);
    const refusal = await answer;

    if (outcome === 'written') {
      expect(refusal).toBeUndefined();
      expect(answerTo(call)).toEqual(textResult(JSON.stringify(REPLY)));
      expect(world.factsSince(from)).toEqual(['app ask @c1']);
      return;
    }
    expect(answerTo(call)).toBeUndefined();
    if (outcome === 'cancelled') {
      expect(refusal).toEqual(settledBy('cancelled'));
      expect(world.factsSince(from)).toEqual(['cancelled ask @c1']);
      return;
    }
    // The cause itself, or an error that carries it.
    expect([refusal, (refusal as Error).cause]).toContain(cause);
    expect(world.factsSince(from)).toEqual([]);
    expect(isHeld(call)).toBe(true);

    agent.stands = () => true;
    agent.pings = 'at-once';
    expect(await refusalOf(world.server.respond(id, REPLY))).toBeUndefined();
    expect(answerTo(call)).toEqual(textResult(JSON.stringify(REPLY)));
    expect(world.factsSince(from)).toEqual(['app ask @c1']);
  });

  /** A request open, made within an assignment, the lookups of its token held, and an answer given to it. */
  async function answering() {
    const world = remoteChannel({ remote: REMOTE });
    const agent = world.agent('c1');
    await agent.wait();
    const { id: assignment } = await world.assign('c1', 'a');
    const call = await agent.ask();
    const id = world.server.pending()[0]?.id as string;
    const lookup = holdLookups(agent);
    const from = world.told.length;
    const answer = refusalOf(world.server.respond(id, REPLY));
    await settle();
    expect(answerTo(call)).toBeUndefined();
    return { world, agent, call, id, assignment, lookup, answer, from };
  }

  it('meets the agent’s cancellation before the two answers', async () => {
    const { world, agent, call, lookup, answer, from } = await answering();
    await agent.cancel(call.rpcId);
    lookup.release();
    expect(await answer).toEqual(settledBy('cancelled'));
    await settle();
    expect(answerTo(call)).toBeUndefined();
    expect(world.factsSince(from)).toEqual(['cancelled ask @c1']);
  });

  it('meets the runtime’s close before the two answers', async () => {
    const { world, call, lookup, answer, from } = await answering();
    world.server.close();
    lookup.release();
    expect(await answer).toBeInstanceOf(ChannelClosedError);
    await settle();
    expect(answerTo(call)).toBeUndefined();
    expect(world.factsSince(from)).toEqual([]);
  });

  it('meets a second answer before the two answers: the first is written, the second refused', async () => {
    const { world, call, id, lookup, answer, from } = await answering();
    const second = refusalOf(world.server.respond(id, { answer: 'That one.' }));
    await settle();
    lookup.release();
    expect(await answer).toBeUndefined();
    expect(await second).toEqual(settledBy('app'));
    expect(answerTo(call)).toEqual(textResult(JSON.stringify(REPLY)));
    expect(world.factsSince(from)).toEqual(['app ask @c1']);
  });

  it('meets the cancellation of the work it was asked within', async () => {
    const { world, call, assignment, lookup, answer, from } = await answering();
    world.server.cancel(assignment);
    lookup.release();
    expect(await answer).toEqual(settledBy('cancelled'));
    await settle();
    expect(answerTo(call)).toEqual(toolError(LOOP_TEXT.cancelled(assignment)));
    expect(world.factsSince(from).toSorted()).toEqual(['cancelled a @c1', 'cancelled ask @c1']);
  });
});
