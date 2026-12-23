import { describe, expect, it } from 'vitest';
import type { ServedCaller } from '../../src/channel-server/index.ts';
import { cancellation, toolError } from '../support/channel-client.ts';
import { assignmentIn } from '../support/channel-loop.ts';
import {
  answerTo,
  isHeld,
  type PingHabit,
  pass,
  pingsOn,
  type RemoteAgent,
  type RemoteExchange,
  remoteChannel,
  settle,
  since,
  twoAgents,
  useRemoteChannels,
} from '../support/channel-remote.ts';
import { HOSTED, HOSTED_TEXT, REMOTE } from '../support/hosted-numbers.ts';

// A waiting call made while another of the same connection is open: it stands by for the ping of
// the first, and is refused, or has its place.

useRemoteChannels();

const ROUND = HOSTED.askEveryMs;
const ANSWER_IN = HOSTED.pingWithinMs;
const FIRST = 'first';
const SECOND = 'second';

/** Has the pings of the first call answered so, those of any other at once. */
const firstAnswers =
  (habit: PingHabit): RemoteAgent['pings'] =>
  (rpcId) =>
    rpcId === FIRST ? habit : 'at-once';

/** An agent whose first waiting call has been open for a second, its opening ping answered at once. */
async function waiting() {
  const world = remoteChannel({ remote: REMOTE });
  const agent = world.agent('c1');
  const first = await agent.wait({ rpcId: FIRST });
  await pass(1000);
  return { world, agent, first, from: world.told.length };
}

const expectRefused = (call: RemoteExchange) =>
  expect(answerTo(call)).toEqual(toolError(HOSTED_TEXT.alreadyOpen));
const expectReplaced = (call: RemoteExchange) =>
  expect(answerTo(call)).toEqual(toolError(HOSTED_TEXT.replaced));

describe('a second waiting call of a connection', () => {
  it('is refused once the first’s ping is answered', async () => {
    const { world, agent, first, from } = await waiting();
    agent.pings = firstAnswers(5000);

    const second = await agent.wait({ rpcId: SECOND });
    expect(isHeld(second)).toBe(true);
    await pass(5000);

    expectRefused(second);
    expect(isHeld(first)).toBe(true);
    expect(world.factsSince(from)).toEqual([]);
  });

  it('is refused when the ping is missed by an agent that never answered one', async () => {
    const world = remoteChannel({ remote: REMOTE });
    const agent = world.agent('c1');
    agent.pings = 'never';
    const first = await agent.wait({ rpcId: FIRST });
    const from = world.told.length;

    const second = await agent.wait({ rpcId: SECOND });
    await pass(ANSWER_IN - 1);
    expect(isHeld(second)).toBe(true);
    await pass(1);

    expectRefused(second);
    expect(isHeld(first)).toBe(true);
    expect(world.factsSince(from)).toEqual([]);
  });

  it('has the first’s place once its ping is missed: the first answered as replaced, nothing told', async () => {
    const { world, agent, first, from } = await waiting();
    agent.pings = firstAnswers('never');

    const second = await agent.wait({ rpcId: SECOND });
    await pass(ANSWER_IN - 1);
    expect([isHeld(first), isHeld(second)]).toEqual([true, true]);
    await pass(1);

    expectReplaced(first);
    expect(isHeld(second)).toBe(true);
    expect(world.factsSince(from)).toEqual([]);
    expect(world.server.presence('c1').state).toBe('waiting');
  });

  it('goes on standing by when the ping is void, and the next one decides', async () => {
    const { world, agent, first, from } = await waiting();
    agent.pings = firstAnswers('never');

    const second = await agent.wait({ rpcId: SECOND });
    agent.fail();
    await pass(ANSWER_IN);
    expect([isHeld(first), isHeld(second)]).toEqual([true, true]);
    agent.pings = firstAnswers('at-once');
    await pass(ROUND - ANSWER_IN - 1000);

    expectRefused(second);
    expect(isHeld(first)).toBe(true);
    expect(world.factsSince(from)).toEqual([]);
  });

  it('ends with the first when the token is no longer the user’s', async () => {
    const { world, agent, first, from } = await waiting();
    await pass(ROUND - 2000);
    agent.pings = firstAnswers('never');
    const second = await agent.wait({ rpcId: SECOND });
    expect([isHeld(first), isHeld(second)]).toEqual([true, true]);
    agent.stands = () => false;
    await pass(1000);

    expect([isHeld(first), isHeld(second)]).toEqual([false, false]);
    expect([first, second].map(answerTo)).toEqual([undefined, undefined]);
    expect(world.factsSince(from)).toEqual(['absent @c1']);
  });

  it('stands by for the ping already out on the first, and has one sent at once when none is', async () => {
    const out = await waiting();
    out.agent.pings = firstAnswers('never');
    await pass(ROUND - 1000 + 10_000);
    const byTheRound = await out.agent.wait({ rpcId: SECOND });
    await pass(ANSWER_IN - 10_000 - 1);
    expect(pingsOn(out.first).map(({ at }) => at)).toEqual([0, ROUND]);
    expect(isHeld(out.first)).toBe(true);
    await pass(1);
    expectReplaced(out.first);
    expect(isHeld(byTheRound)).toBe(true);

    const none = await waiting();
    const sent = pingsOn(none.first).length;
    none.agent.pings = firstAnswers('never');
    const at = since(Date.now());
    await none.agent.wait({ rpcId: SECOND });
    expect(pingsOn(none.first).slice(sent)).toEqual([{ id: expect.anything(), at }]);
  });

  it.each([
    ['it is cancelled', (agent: RemoteAgent) => agent.cancel(FIRST)],
    [
      'its stream closes',
      async (_agent: RemoteAgent, first: RemoteExchange) => {
        first.close();
        await settle();
      },
    ],
    [
      'it is cancelled by a request whose token could not be judged',
      (agent: RemoteAgent, first: RemoteExchange) =>
        agent.send(cancellation(FIRST), {
          as: {
            refused: 503,
            text: HOSTED_TEXT.unjudged,
            mayCancel: { calls: [first.caller() as ServedCaller], withinMs: HOSTED.bodyMs },
          },
        }),
    ],
  ])('has the first’s place at once when the agent lets that one go: %s', async (_name, letGo) => {
    const { world, agent, first, from } = await waiting();
    agent.pings = firstAnswers('never');
    const second = await agent.wait({ rpcId: SECOND });

    await letGo(agent, first);

    expect(isHeld(first)).toBe(false);
    expect(isHeld(second)).toBe(true);
    expect(world.factsSince(from)).toEqual([]);
    const { id } = await world.assign('c1', 'a');
    expect(assignmentIn(answerTo(second)).id).toBe(id);
    expect(world.factsSince(from)).toEqual(['queued a 1 @c1', 'taken a @c1', 'working @c1']);
  });

  it('that takes the place is delivered the head of the line, both questions asked of it', async () => {
    const { world, agent, first, from } = await waiting();
    agent.pings = firstAnswers('never');
    // A token not judged leaves the assignment in line, and voids the ping sent for it.
    agent.lookupsFail(true);
    const { id } = await world.assign('c1', 'a');
    agent.lookupsFail(false);
    const second = await agent.wait({ rpcId: SECOND });

    // The next round's ping, missed.
    await pass(ROUND + ANSWER_IN - 1000 - 1);
    expect([first, second].map(isHeld)).toEqual([true, true]);
    await pass(1);

    expectReplaced(first);
    expect(assignmentIn(answerTo(second)).id).toBe(id);
    expect(pingsOn(second).at(-1)?.at).toBe(ROUND + ANSWER_IN);
    expect(since(agent.standsAsked.at(-1) as number)).toBe(ROUND + ANSWER_IN);
    expect(world.factsSince(from)).toEqual(['queued a 1 @c1', 'taken a @c1', 'working @c1']);
  });

  it('that takes the place during a delivery to the first is delivered that very assignment', async () => {
    const { world, agent, first, from } = await waiting();
    agent.pings = firstAnswers('never');
    const { id } = await world.assign('c1', 'a');
    await pass(1000);
    const second = await agent.wait({ rpcId: SECOND });
    await pass(ANSWER_IN - 1000);

    expectReplaced(first);
    expect(assignmentIn(answerTo(second)).id).toBe(id);
    expect(pingsOn(second).at(-1)?.at).toBe(1000 + ANSWER_IN);
    expect(since(agent.standsAsked.at(-1) as number)).toBe(1000 + ANSWER_IN);
    expect(world.factsSince(from)).toEqual(['queued a 1 @c1', 'taken a @c1', 'working @c1']);
  });

  it('is refused as the first is given its work', async () => {
    const { world, agent, first, from } = await waiting();
    agent.pings = firstAnswers(5000);
    const { id } = await world.assign('c1', 'a');
    const second = await agent.wait({ rpcId: SECOND });
    expect(isHeld(second)).toBe(true);
    await pass(5000);

    expect(assignmentIn(answerTo(first)).id).toBe(id);
    expectRefused(second);
    expect(world.factsSince(from)).toEqual(['queued a 1 @c1', 'taken a @c1', 'working @c1']);
  });

  it('stands by alone: a third is refused at once, and neither of the two is touched', async () => {
    const { world, agent, first, from } = await waiting();
    agent.pings = firstAnswers('never');
    const second = await agent.wait({ rpcId: SECOND });
    const third = await agent.wait({ rpcId: 'third' });

    expectRefused(third);
    expect([first, second].map(isHeld)).toEqual([true, true]);
    expect(world.factsSince(from)).toEqual([]);
  });

  it('cancelled while it stands by leaves the first as it is, and nothing is told', async () => {
    const { world, agent, first, from } = await waiting();
    agent.pings = firstAnswers(5000);
    const second = await agent.wait({ rpcId: SECOND });
    expect(isHeld(second)).toBe(true);
    await agent.cancel(SECOND);

    expect(isHeld(second)).toBe(false);
    await pass(5000);
    expect(isHeld(first)).toBe(true);
    expect(world.factsSince(from)).toEqual([]);
  });

  it('is told to stop with the first when a newer agent takes the place', async () => {
    const world = twoAgents({ told: HOSTED_TEXT.stop, held: 'lost' }, { remote: REMOTE });
    const first = await world.old.wait({ rpcId: FIRST });
    world.old.pings = firstAnswers('never');
    const second = await world.old.wait({ rpcId: SECOND });
    const from = world.told.length;

    await world.newer.wait();

    expect([first, second].map(answerTo)).toEqual([
      toolError(HOSTED_TEXT.stop),
      toolError(HOSTED_TEXT.stop),
    ]);
    expect(world.factsSince(from)).toEqual(['absent @old', 'waiting @new']);
  });
});
