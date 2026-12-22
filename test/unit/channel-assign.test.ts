import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { assignment, defineChannel } from '../../src/channel/index.ts';
import { ChannelClosedError } from '../../src/channel-server/index.ts';
import {
  cancellation,
  closeServedChannels,
  END,
  gate,
  HOUSE,
  OTHER_TOKEN,
  QUEST,
  resultEvent,
  rpc,
  textResult,
  toldOf,
  UUID,
} from '../support/channel-client.ts';
import {
  assignmentIn,
  at,
  besidesLoopCalls,
  callTool,
  checkResult,
  handed,
  holdAssignment,
  isDeeplyFrozen,
  presencesTold,
  queueCheck,
  serveLoop,
  unplaced,
  waitForWork,
} from '../support/channel-loop.ts';
import { eventually } from '../support/eventually.ts';

/**
 * The app's side of the assignment loop: `assign`, checked in order, then
 * decided in one step on what the connection shows then: taken by an open
 * waiting call, queued in line behind the work the agent is on, or refused.
 */

afterEach(closeServedChannels);

const CODE = { code: 'x' };

/** A declaration whose `check` input is checked by what a test gives. */
function questCheckingInput(checked: () => Promise<boolean>) {
  return defineChannel({
    say: QUEST.say,
    check: assignment({
      description: 'Check a piece of code.',
      input: z.object({ code: z.string() }).refine(checked),
      output: QUEST.check.output,
    }),
  });
}

describe('an assignment handed to an agent that waits', () => {
  it('is taken at once: the record given, the waiting call answered with it as one text, taken told then working', async () => {
    const served = await serveLoop();
    const waiting = await waitForWork(served, 1);
    served.setTime(2000);

    const outcome = await served.server.assign('launch-1', 'check', CODE);

    const record = {
      id: expect.stringMatching(UUID),
      connection: 'launch-1',
      message: 'check',
      input: { code: 'x', strict: false },
      state: 'taken',
      since: at(2000),
      takenAt: at(2000),
    };
    expect(outcome).toEqual({ assignment: record });
    const { id } = handed(outcome);
    expect(isDeeplyFrozen(handed(outcome))).toBe(true);
    expect(await waiting.events.rest()).toEqual([
      resultEvent(
        1,
        textResult(`{"id":"${id}","kind":"check","input":{"code":"x","strict":false}}`),
      ),
      END,
    ]);
    expect(besidesLoopCalls(served.told)).toEqual([
      ['presenceChanged', expect.objectContaining({ state: 'waiting' })],
      ['assignmentTaken', handed(outcome)],
      [
        'presenceChanged',
        { connection: 'launch-1', state: 'working', since: at(2000), silentSince: at(2000) },
      ],
    ]);
  });

  it('two handed at once to one waiting call: one taken, the other queued, one result written', async () => {
    const served = await serveLoop();
    const waiting = await waitForWork(served, 1);

    const outcomes = await Promise.all([
      served.server.assign('launch-1', 'check', { code: 'a' }),
      served.server.assign('launch-1', 'check', { code: 'b' }),
    ]);

    expect(outcomes.map((outcome) => handed(outcome).state).sort()).toEqual(['queued', 'taken']);
    const events = await waiting.events.rest();
    expect(events).toHaveLength(2);
    expect(events[1]).toBe(END);
  });
});

describe('an assignment handed while the agent is on other work', () => {
  it('is queued with its place, 1 the next to be taken: an id of its own, queued told, no presence told, and listed among the open ones', async () => {
    const served = await serveLoop();
    const { assignment: taken } = await holdAssignment(served, 1);
    const toldBefore = served.told.length;
    served.setTime(3000);

    const first = await served.server.assign('launch-1', 'check', { code: 'b' });
    const second = await served.server.assign('launch-1', 'grade', { answer: 'c' });

    expect(first).toEqual({
      assignment: {
        id: expect.stringMatching(UUID),
        connection: 'launch-1',
        message: 'check',
        input: { code: 'b', strict: false },
        state: 'queued',
        place: 1,
        since: at(3000),
      },
    });
    expect(handed(second)).toEqual({
      id: expect.stringMatching(UUID),
      connection: 'launch-1',
      message: 'grade',
      input: { answer: 'c' },
      state: 'queued',
      place: 2,
      since: at(3000),
    });
    // Only a queued one says where it stands.
    expect(taken).not.toHaveProperty('place');
    expect(new Set([taken.id, handed(first).id, handed(second).id]).size).toBe(3);
    expect(served.told.slice(toldBefore)).toEqual([
      ['assignmentQueued', handed(first)],
      ['assignmentQueued', handed(second)],
    ]);
    expect(served.server.assignments()).toEqual([taken, handed(first), handed(second)]);
  });

  it('is taken in order: the next waiting call is answered at once with the head of the line, and held only once the line is empty', async () => {
    const served = await serveLoop();
    const a = await holdAssignment(served, 1);
    const b = await queueCheck(served, 'b');
    const c = await queueCheck(served, 'c');
    await callTool(served, 2, 'return_check', checkResult(a.id));
    const presencesBefore = presencesTold(served.told).length;

    const second = await callTool(served, 3, 'next_assignment');
    await callTool(served, 4, 'return_check', checkResult(b.id));
    const third = await callTool(served, 5, 'next_assignment');
    await callTool(served, 6, 'return_check', checkResult(c.id));

    expect(assignmentIn(second)).toEqual({ id: b.id, kind: 'check', input: b.input });
    expect(assignmentIn(third)).toEqual({ id: c.id, kind: 'check', input: c.input });
    expect(toldOf(served.told, 'assignmentTaken').slice(1)).toEqual([
      { ...unplaced(b), state: 'taken', takenAt: at(0) },
      { ...unplaced(c), state: 'taken', takenAt: at(0) },
    ]);
    for (const taken of toldOf(served.told, 'assignmentTaken')) {
      expect(taken).not.toHaveProperty('place');
    }
    // The clock stood still, so nothing of its presence changed: no `waiting` between two of the line.
    expect(presencesTold(served.told)).toHaveLength(presencesBefore);
    await waitForWork(served, 7);
    expect(served.server.presence('launch-1').state).toBe('waiting');
  });

  it('tells each one behind its new place once the head is taken, after the taking is told', async () => {
    const served = await serveLoop();
    const a = await holdAssignment(served, 1);
    const b = await queueCheck(served, 'b');
    const c = await queueCheck(served, 'c');
    const d = await queueCheck(served, 'd');
    await callTool(served, 2, 'return_check', checkResult(a.id));
    const toldBefore = served.told.length;
    served.setTime(5000);

    await callTool(served, 3, 'next_assignment');

    const cMoved = { ...c, place: 1 };
    const dMoved = { ...d, place: 2 };
    expect(served.told.slice(toldBefore)).toEqual([
      ['loopCalled', expect.objectContaining({ tool: 'next_assignment' })],
      ['assignmentTaken', { ...unplaced(b), state: 'taken', takenAt: at(5000) }],
      ['assignmentQueued', cMoved],
      ['assignmentQueued', dMoved],
      [
        'presenceChanged',
        { connection: 'launch-1', state: 'working', since: at(0), silentSince: at(5000) },
      ],
    ]);
    // A new frozen record each time: what was told before still says the place it had.
    expect([b.place, c.place, d.place]).toEqual([1, 2, 3]);
    const retold = toldOf(served.told, 'assignmentQueued').slice(-2);
    expect(retold.every(isDeeplyFrozen)).toBe(true);
    expect(served.server.assignments().slice(1)).toEqual([cMoved, dMoved]);
  });

  describe('with three in line, one cancelled', () => {
    it.each([
      { cancelled: 'the first', at: 0, retold: [1, 2] },
      { cancelled: 'the middle one', at: 1, retold: [2] },
      { cancelled: 'the last', at: 2, retold: [] },
    ])(
      '$cancelled: settled with no place, then only those behind it told their new place',
      async ({ at: index, retold }) => {
        const served = await serveLoop();
        await holdAssignment(served, 1);
        const line = [
          await queueCheck(served, 'b'),
          await queueCheck(served, 'c'),
          await queueCheck(served, 'd'),
        ];
        const toldBefore = served.told.length;
        served.setTime(4000);
        const gone = line[index] as (typeof line)[number];

        served.server.cancel(gone.id);

        const settled = { ...unplaced(gone), state: 'cancelled', settledAt: at(4000) };
        expect(served.told.slice(toldBefore)).toEqual([
          ['assignmentSettled', settled],
          ...retold.map((position) => ['assignmentQueued', { ...line[position], place: position }]),
        ]);
        expect(toldOf(served.told, 'assignmentSettled').at(-1)).not.toHaveProperty('place');
        expect(
          served.server
            .assignments()
            .slice(1)
            .map((queued) => (queued as { place?: number }).place),
        ).toEqual([1, 2]);
      },
    );
  });

  it('is refused once the line holds its limit, an option: nothing told, the line unchanged, and room again once one is taken', async () => {
    const served = await serveLoop({ assignments: { lineLimit: 2 } });
    const a = await holdAssignment(served, 1);
    await queueCheck(served, 'b');
    await queueCheck(served, 'c');
    const toldBefore = [...served.told];
    const openBefore = served.server.assignments();

    const refused = await served.server.assign('launch-1', 'check', { code: 'd' });

    expect(refused).toEqual({ refused: 'line-full', limit: 2 });
    expect(served.told).toEqual(toldBefore);
    expect(served.server.assignments()).toEqual(openBefore);
    await callTool(served, 2, 'return_check', checkResult(a.id));
    await callTool(served, 3, 'next_assignment');
    expect(handed(await served.server.assign('launch-1', 'check', { code: 'd' })).state).toBe(
      'queued',
    );
  });

  it('is refused at 16 in line by default', async () => {
    const served = await serveLoop();
    await holdAssignment(served, 1);
    for (let place = 1; place <= 16; place += 1) await queueCheck(served, `q${place}`);

    expect(await served.server.assign('launch-1', 'check', CODE)).toEqual({
      refused: 'line-full',
      limit: 16,
    });
    expect(served.server.assignments()).toHaveLength(17);
  });

  it('with a limit of 0 is never queued, and still handed to a waiting call', async () => {
    const served = await serveLoop({ assignments: { lineLimit: 0 } });

    const { assignment } = await holdAssignment(served, 1);

    expect(assignment.state).toBe('taken');
    expect(await served.server.assign('launch-1', 'check', CODE)).toEqual({
      refused: 'line-full',
      limit: 0,
    });
  });
});

describe('an assignment handed with no agent in the loop', () => {
  it('is refused on a connection the runtime never saw', async () => {
    const served = await serveLoop();

    expect(await served.server.assign('nobody', 'check', CODE)).toEqual({ refused: 'no-agent' });
    expect(served.told).toEqual([]);
  });

  it('is refused on a connection that only sent a notice', async () => {
    const served = await serveLoop();
    await callTool(served, 1, 'say', { text: 'hello' });

    expect(await served.server.assign('launch-1', 'check', CODE)).toEqual({ refused: 'no-agent' });
    expect(served.told.map(([sink]) => sink)).toEqual(['notice']);
  });

  it('is refused on a connection whose waiting call was cancelled', async () => {
    const served = await serveLoop();
    const waiting = await waitForWork(served, 1);
    await rpc(served.base, cancellation(1));
    await waiting.events.rest();
    const toldBefore = [...served.told];

    expect(await served.server.assign('launch-1', 'check', CODE)).toEqual({ refused: 'no-agent' });
    expect(served.told).toEqual(toldBefore);
  });
});

describe('an assignment of a kind the declaration lacks', () => {
  it.each(['nope', 'say', 'ask', 'toString', '__proto__', 'next_assignment', 'return_check'])(
    'is refused, an agent waiting or none, before anything else: %s',
    async (name) => {
      const served = await serveLoop();
      await waitForWork(served, 1);
      const toldBefore = [...served.told];

      expect(await served.server.assign('launch-1', name, CODE)).toEqual({
        refused: 'unknown-kind',
      });
      expect(await served.server.assign('nobody', name, CODE)).toEqual({ refused: 'unknown-kind' });
      expect(served.told).toEqual(toldBefore);
      expect(served.server.presence('launch-1').state).toBe('waiting');
    },
  );

  it.each(['awaitReview', 'publishModel', 'check'])(
    'is refused for every name of a declaration with no assignment: %s',
    async (name) => {
      const served = await serveLoop({ declaration: HOUSE });

      expect(await served.server.assign('launch-1', name, {})).toEqual({ refused: 'unknown-kind' });
    },
  );
});

describe('an assignment whose input does not fit', () => {
  it('is refused with each issue, an agent waiting or none: nothing told, the waiting call still held', async () => {
    const served = await serveLoop();
    const waiting = await waitForWork(served, 1);
    const toldBefore = [...served.told];
    const misfit = {
      refused: 'invalid-input',
      issues: [{ path: ['code'], message: 'Invalid input: expected string, received number' }],
    };

    expect(await served.server.assign('launch-1', 'check', { code: 7 })).toEqual(misfit);
    expect(await served.server.assign('nobody', 'check', { code: 7 })).toEqual(misfit);
    expect(served.told).toEqual(toldBefore);
    const { id } = handed(await served.server.assign('launch-1', 'check', CODE));
    expect(assignmentIn(((await waiting.events.rest())[0] as { result: unknown }).result).id).toBe(
      id,
    );
  });

  it('that JSON cannot write is refused with one issue: never taken, the waiting call still held and handed the next', async () => {
    const served = await serveLoop({
      declaration: defineChannel({
        check: QUEST.check,
        count: assignment({
          description: 'Count.',
          input: z.object({ upTo: z.bigint() }),
          output: z.object({}),
        }),
      }),
    });
    const waiting = await waitForWork(served, 1);
    const toldBefore = [...served.told];

    const refused = await served.server.assign('launch-1', 'count', { upTo: 3n });

    expect(refused).toEqual({
      refused: 'invalid-input',
      issues: [{ path: [], message: 'Do not know how to serialize a BigInt' }],
    });
    expect(served.told).toEqual(toldBefore);
    expect(served.server.assignments()).toEqual([]);
    const { id } = handed(await served.server.assign('launch-1', 'check', CODE));
    expect(assignmentIn(((await waiting.events.rest())[0] as { result: unknown }).result).id).toBe(
      id,
    );
  });

  it('rejects with what the input’s check throws, as it is, nothing told', async () => {
    const broken = new Error('the schema broke');
    const served = await serveLoop({
      declaration: questCheckingInput(async () => {
        throw broken;
      }),
    });
    await waitForWork(served, 1);
    const toldBefore = [...served.told];

    await expect(served.server.assign('launch-1', 'check', CODE)).rejects.toBe(broken);
    expect(served.told).toEqual(toldBefore);
  });
});

describe('an assignment handed to a closed runtime', () => {
  it.each(['check', 'nope'])(
    'is refused before any other check, saying what was closed before: %s',
    async (name) => {
      const served = await serveLoop();
      served.server.close();

      const error = await served.server.assign('launch-1', name, CODE).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );

      expect(error).toBeInstanceOf(ChannelClosedError);
      expect((error as Error).message).toBe(
        `The channel was closed before the assignment "${name}" was handed.`,
      );
    },
  );

  it('that closed while the input was checked is refused the same', async () => {
    const held = gate();
    const served = await serveLoop({
      declaration: questCheckingInput(async () => {
        await held.wait();
        return true;
      }),
    });
    await waitForWork(served, 1);
    const toldBefore = [...served.told];

    const assigning = served.server.assign('launch-1', 'check', CODE);
    await held.entered;
    served.server.close();
    held.release();

    await expect(assigning).rejects.toThrow(
      new ChannelClosedError('the assignment "check" was handed'),
    );
    await expect(assigning).rejects.toBeInstanceOf(ChannelClosedError);
    expect(served.told).toEqual(toldBefore);
  });
});

describe('what an assignment meets is decided once its input is checked, not before', () => {
  /** A runtime whose `check` input waits on a gate. */
  async function serveWithHeldInputCheck() {
    const held = gate();
    const served = await serveLoop({
      declaration: questCheckingInput(async () => {
        await held.wait();
        return true;
      }),
    });
    return { served, held };
  }

  it('the waiting call cancelled meanwhile: no agent', async () => {
    const { served, held } = await serveWithHeldInputCheck();
    await waitForWork(served, 1);

    const assigning = served.server.assign('launch-1', 'check', CODE);
    await held.entered;
    await rpc(served.base, cancellation(1));
    await eventually(() => expect(served.server.presence('launch-1').state).toBe('absent'));
    held.release();

    expect(await assigning).toEqual({ refused: 'no-agent' });
    expect(toldOf(served.told, 'assignmentTaken')).toEqual([]);
  });

  it('a waiting call opened meanwhile: taken', async () => {
    const { served, held } = await serveWithHeldInputCheck();

    const assigning = served.server.assign('launch-1', 'check', CODE);
    await held.entered;
    const waiting = await waitForWork(served, 1);
    held.release();

    const { id, state } = handed(await assigning);
    expect(state).toBe('taken');
    expect(assignmentIn(((await waiting.events.rest())[0] as { result: unknown }).result).id).toBe(
      id,
    );
  });
});

describe('two connections', () => {
  it('each has its own loop: work for one is never handed to the other’s waiting call', async () => {
    const served = await serveLoop();
    await waitForWork(served, 1);

    expect(await served.server.assign('launch-2', 'check', CODE)).toEqual({ refused: 'no-agent' });
    expect(served.server.presence('launch-1').state).toBe('waiting');
    expect(toldOf(served.told, 'assignmentTaken')).toEqual([]);
  });

  it('each has its own line: one full leaves the other’s free', async () => {
    const served = await serveLoop({ assignments: { lineLimit: 1 } });
    await holdAssignment(served, 1);
    await holdAssignment(served, 1, { token: OTHER_TOKEN });
    await queueCheck(served, 'b', 'launch-1');

    expect(await served.server.assign('launch-1', 'check', CODE)).toEqual({
      refused: 'line-full',
      limit: 1,
    });
    expect(handed(await served.server.assign('launch-2', 'check', CODE)).state).toBe('queued');
  });

  it('are read connection by connection in the order their loops began, each one’s taken then its line', async () => {
    const served = await serveLoop();
    const second = await holdAssignment(served, 1, { token: OTHER_TOKEN });
    const first = await holdAssignment(served, 1);
    const firstQueued = await queueCheck(served, 'b', 'launch-1');
    const secondQueued = await queueCheck(served, 'c', 'launch-2');

    expect(served.server.assignments()).toEqual([
      second.assignment,
      secondQueued,
      first.assignment,
      firstQueued,
    ]);
  });
});
