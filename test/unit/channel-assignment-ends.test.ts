import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { assignment, defineChannel } from '../../src/channel/index.ts';
import {
  closeServedChannels,
  END,
  gate,
  OTHER_TOKEN,
  QUEST,
  readEvents,
  recordingSinks,
  rpc,
  type Told,
  textResult,
  toolCall,
} from '../support/channel-client.ts';
import {
  assignmentIn,
  at,
  callTool,
  checkResult,
  fakeTimeouts,
  handed,
  holdAssignment,
  LOOP_TEXT,
  openAsk,
  presencesTold,
  queueCheck,
  type ServedLoop,
  serveLoop,
  settledTold,
  waitForWork,
} from '../support/channel-loop.ts';

/**
 * How assignments end without the agent or the app ending them: a closed
 * connection (its work `lost`), an id of an earlier process held as `lost`,
 * and a closed runtime, which tells nobody.
 */

beforeEach(fakeTimeouts);

afterEach(async () => {
  vi.useRealTimers();
  await closeServedChannels();
});

/** A short grace and limit, so that a test can pass both. */
const SHORT = { graceMs: 1000, silenceLimitMs: 5000 };
const PAST_BOTH = 4 * SHORT.silenceLimitMs;

/** A declaration whose `check` result waits on a gate. */
function questWithHeldResultCheck() {
  const held = gate();
  const declaration = defineChannel({
    check: assignment({
      description: 'Check a piece of code.',
      input: QUEST.check.input,
      output: z.object({ passed: z.boolean() }).refine(async () => {
        await held.wait();
        return true;
      }),
    }),
  });
  return { held, declaration };
}

describe('a closed connection', () => {
  it('loses its work: its request cancelled, its taken assignment lost, each queued one lost in order, then absent; another connection untouched', async () => {
    const served = await serveLoop();
    const elsewhere = await waitForWork(served, 1, { token: OTHER_TOKEN });
    const a = await holdAssignment(served, 1);
    const b = await queueCheck(served, 'b');
    const c = await queueCheck(served, 'c');
    const { opened: request } = await openAsk(served, 2);
    const toldBefore = served.told.length;
    served.setTime(3000);

    served.server.closeConnection('launch-1');

    const lost = { state: 'lost', settledAt: at(3000) };
    expect(served.told.slice(toldBefore)).toEqual([
      [
        'requestSettled',
        { id: request.id, connection: 'launch-1', message: 'ask', by: 'cancelled', at: at(3000) },
      ],
      ['assignmentSettled', { ...a.assignment, ...lost }],
      ['assignmentSettled', { ...b, ...lost }],
      ['assignmentSettled', { ...c, ...lost }],
      ['presenceChanged', { connection: 'launch-1', state: 'absent', since: at(3000) }],
    ]);
    expect(served.server.assignments()).toEqual([]);
    const { id } = handed(await served.server.assign('launch-2', 'check', { code: 'x' }));
    expect(
      assignmentIn(((await elsewhere.events.rest())[0] as { result: unknown }).result).id,
    ).toBe(id);
  });

  it('while it waits: the waiting call’s stream ends with no result, absent told once', async () => {
    const served = await serveLoop();
    const { events } = await waitForWork(served, 1);

    served.server.closeConnection('launch-1');

    expect(await events.rest()).toEqual([END]);
    expect(presencesTold(served.told).map(({ state }) => state)).toEqual(['waiting', 'absent']);
  });

  it('with a cancelled assignment its agent was not told of: not settled again, absent told, and forgotten', async () => {
    const served = await serveLoop();
    const { id } = await holdAssignment(served, 1);
    served.server.cancel(id);

    served.server.closeConnection('launch-1');

    expect(settledTold(served.told)).toEqual([expect.objectContaining({ id, state: 'cancelled' })]);
    expect(presencesTold(served.told).at(-1)?.state).toBe('absent');
    // Forgotten: a later waiting call on the connection is held, not told of the cancellation.
    await waitForWork(served, 2);
    expect(served.server.presence('launch-1').state).toBe('waiting');
  });

  it('keeps nothing of its loop: no work taken, the grace and the limit cleared, closing again tells nothing', async () => {
    const served = await serveLoop({ assignments: SHORT });
    const inGrace = await holdAssignment(served, 1);
    await callTool(served, 2, 'return_check', checkResult(inGrace.id));
    await holdAssignment(served, 1, { token: OTHER_TOKEN });

    served.server.closeConnection('launch-1');
    served.server.closeConnection('launch-2');
    const toldAfterClosing = [...served.told];
    served.pass(PAST_BOTH);
    served.server.closeConnection('launch-1');
    served.server.closeConnection('launch-2');

    expect(presencesTold(toldAfterClosing).slice(-2)).toEqual([
      { connection: 'launch-1', state: 'absent', since: at(0) },
      { connection: 'launch-2', state: 'absent', since: at(0) },
    ]);
    expect(served.told).toEqual(toldAfterClosing);
    expect(await served.server.assign('launch-1', 'check', { code: 'x' })).toEqual({
      refused: 'no-agent',
    });
  });

  it('while a result’s check is awaited: nothing answered, the assignment lost once, never done', async () => {
    const { held, declaration } = questWithHeldResultCheck();
    const served = await serveLoop({ declaration });
    const { id } = await holdAssignment(served, 1);

    const returning = await rpc(served.base, toolCall(2, 'return_check', checkResult(id)));
    await held.entered;
    served.server.closeConnection('launch-1');
    held.release();

    expect(await readEvents(returning).rest()).toEqual([END]);
    expect(settledTold(served.told)).toEqual([expect.objectContaining({ id, state: 'lost' })]);
  });
});

describe('an app that closes the connection from the sink told of a settlement', () => {
  /** Serves the loop with sinks that close `launch-1` as they are told the first assignment settled. */
  async function serveClosingAtSettlement() {
    const told: Told[] = [];
    const recording = recordingSinks(told);
    let close: (() => void) | undefined;
    const served = await serveLoop({
      assignments: SHORT,
      sinks: {
        ...recording,
        assignmentSettled: (settled) => {
          recording.assignmentSettled(settled);
          const closing = close;
          close = undefined;
          closing?.();
        },
      },
    });
    close = () => served.server.closeConnection('launch-1');
    return { ...served, told };
  }

  it.each([
    {
      title: 'cancelled by the app',
      state: 'cancelled',
      end: async (served: ServedLoop, id: string) => {
        served.server.cancel(id);
      },
    },
    {
      title: 'returned by the agent',
      state: 'done',
      end: async (served: ServedLoop, id: string) => {
        expect(await callTool(served, 2, 'return_check', checkResult(id))).toEqual(
          textResult(LOOP_TEXT.returned(id)),
        );
      },
    },
    {
      title: 'said to be impossible by the agent',
      state: 'failed',
      end: async (served: ServedLoop, id: string) => {
        expect(
          await callTool(served, 2, 'fail_assignment', { assignment: id, reason: 'No.' }),
        ).toEqual(textResult(LOOP_TEXT.failed(id)));
      },
    },
    {
      title: 'lost to the silence limit',
      state: 'lost',
      end: async (served: ServedLoop) => {
        served.pass(SHORT.silenceLimitMs);
      },
    },
    {
      title: 'lost to a close of its connection',
      state: 'lost',
      end: async (served: ServedLoop) => {
        served.server.closeConnection('launch-1');
      },
    },
  ])(
    'an assignment $title is settled once, and its connection absent: no grace, nothing told later',
    async ({ state, end }) => {
      const served = await serveClosingAtSettlement();
      const { id } = await holdAssignment(served, 1);
      const toldBefore = served.told.length;

      await end(served, id);

      const toldByTheEnd = served.told.slice(toldBefore);
      expect(toldByTheEnd).toEqual([
        ['assignmentSettled', expect.objectContaining({ id, state })],
        ['presenceChanged', expect.objectContaining({ connection: 'launch-1', state: 'absent' })],
      ]);
      expect(served.server.presence('launch-1').state).toBe('absent');
      expect(await served.server.assign('launch-1', 'check', { code: 'y' })).toEqual({
        refused: 'no-agent',
      });
      served.pass(PAST_BOTH);
      expect(served.told.slice(toldBefore)).toEqual(toldByTheEnd);
      expect(served.failures).toEqual([]);
    },
  );
});

describe('an assignment of an earlier process', () => {
  it('is held as lost: cancelling it is refused already settled, lost, and no sink is told', async () => {
    const served = await serveLoop();

    expect(served.server.assignmentLost('of-an-earlier-process')).toBe(true);

    expect(served.server.cancel('of-an-earlier-process')).toEqual({
      refused: 'already-settled',
      state: 'lost',
    });
    expect(served.told).toEqual([]);
  });

  it('is never one in line here: nothing held, and it can still be cancelled', async () => {
    const served = await serveLoop();
    await holdAssignment(served, 1);
    const queued = await queueCheck(served, 'b');

    expect(served.server.assignmentLost(queued.id)).toBe(false);

    expect(served.server.cancel(queued.id)).toEqual({
      cancelled: expect.objectContaining({ id: queued.id, state: 'cancelled' }),
    });
  });

  it('is never one taken here: nothing held, and it can still be cancelled', async () => {
    const served = await serveLoop();
    const { id } = await holdAssignment(served, 1);

    expect(served.server.assignmentLost(id)).toBe(false);

    expect(served.server.cancel(id)).toEqual({
      cancelled: expect.objectContaining({ id, state: 'cancelled' }),
    });
  });

  it('is never one settled here: nothing held, and it keeps its own state', async () => {
    const served = await serveLoop();
    const { id } = await holdAssignment(served, 1);
    await callTool(served, 2, 'return_check', checkResult(id));

    expect(served.server.assignmentLost(id)).toBe(false);

    expect(served.server.cancel(id)).toEqual({ refused: 'already-settled', state: 'done' });
  });
});

describe('a closed runtime', () => {
  it('ends every stream of the loop with no event and tells nobody, then or later: no timer outlives it', async () => {
    const served = await serveLoop({
      authenticate: (token) => token,
      assignments: SHORT,
    });
    const waiting = await waitForWork(served, 1, { token: 'launch-2' });
    await holdAssignment(served, 1, { token: 'launch-1' });
    await queueCheck(served, 'b', 'launch-1');
    const inGrace = await holdAssignment(served, 1, { token: 'launch-3' });
    await callTool(served, 2, 'return_check', checkResult(inGrace.id), { token: 'launch-3' });
    const toldBefore = [...served.told];

    served.server.close();
    served.pass(PAST_BOTH);

    expect(await waiting.events.rest()).toEqual([END]);
    expect(served.told).toEqual(toldBefore);
    expect(served.failures).toEqual([]);
  });

  it('closed while a result’s check is awaited: the call’s stream ends with no event, nothing settled, nothing reported', async () => {
    const { held, declaration } = questWithHeldResultCheck();
    const served = await serveLoop({ declaration });
    const { id } = await holdAssignment(served, 1);
    const returning = await rpc(served.base, toolCall(2, 'return_check', checkResult(id)));
    await held.entered;
    const toldBefore = [...served.told];

    served.server.close();
    held.release();

    expect(await readEvents(returning).rest()).toEqual([END]);
    expect(served.told).toEqual(toldBefore);
    expect(served.failures).toEqual([]);
  });
});

describe('the timers of one connection', () => {
  it('hold nothing of another: one’s grace run out leaves another’s taken assignment and a third’s waiting call', async () => {
    const served = await serveLoop({
      authenticate: (token) => token,
      assignments: { graceMs: SHORT.graceMs },
    });
    const leaving = await holdAssignment(served, 1, { token: 'launch-1' });
    await callTool(served, 2, 'return_check', checkResult(leaving.id), { token: 'launch-1' });
    const working = await holdAssignment(served, 1, { token: 'launch-2' });
    await waitForWork(served, 1, { token: 'launch-3' });

    served.pass(SHORT.graceMs);

    expect(served.server.presence('launch-1').state).toBe('absent');
    expect(served.server.presence('launch-2').state).toBe('working');
    expect(served.server.presence('launch-3').state).toBe('waiting');
    expect(served.server.assignments()).toEqual([working.assignment]);
  });
});
