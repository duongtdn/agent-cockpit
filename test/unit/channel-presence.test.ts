import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CancelOutcome } from '../../src/channel-server/index.ts';
import {
  closeServedChannels,
  recordingSinks,
  rpcJson,
  type ServedChannel,
  type Told,
  toolCall,
  toolError,
} from '../support/channel-client.ts';
import {
  at,
  besidesLoopCalls,
  callTool,
  checkResult,
  fakeTimeouts,
  holdAssignment,
  isDeeplyFrozen,
  LOOP_TEXT,
  openAsk,
  presencesTold,
  queueCheck,
  serveLoop,
  settledTold,
  unplaced,
  waitForWork,
} from '../support/channel-loop.ts';

/**
 * Presence: what a connection's calls show of its place in the loop
 * (waiting, working, absent) and since when it has been silent; the grace
 * after the work it held ended; the silence limit behind. The two times run
 * on `setTimeout`, faked here; the records' times come from a clock the
 * test sets, and `pass` moves both together.
 */

beforeEach(fakeTimeouts);

afterEach(async () => {
  vi.useRealTimers();
  await closeServedChannels();
});

const GRACE_MS = 30_000;
const SILENCE_LIMIT_MS = 3_600_000;
/** A short grace and limit, given as options: how the options are shown to be honored. */
const SHORT = { graceMs: 1000, silenceLimitMs: 5000 };
const ABSENT = { connection: 'launch-1', state: 'absent' };

/** The place a queued assignment was told at. */
const placeOf = (queued: unknown) => (queued as { place?: number }).place;

const working = (since: number, silentSince?: number) => ({
  connection: 'launch-1',
  state: 'working',
  since: at(since),
  ...(silentSince === undefined ? {} : { silentSince: at(silentSince) }),
});

describe('the presence of a connection', () => {
  it('the runtime knows nothing of is absent, since the moment of each reading, and told to nobody', async () => {
    const served = await serveLoop();

    expect(served.server.presence('nobody')).toEqual({
      connection: 'nobody',
      state: 'absent',
      since: at(0),
    });
    served.setTime(5000);
    expect(served.server.presence('nobody').since).toBe(at(5000));
    expect(served.told).toEqual([]);
  });

  it('whose waiting call is open is waiting, with that call’s meta and no silence', async () => {
    const served = await serveLoop();
    const meta = { 'claudecode/toolUseId': 'toolu_9' };
    served.setTime(1000);

    await waitForWork(served, 1, { meta });

    const waiting = { connection: 'launch-1', state: 'waiting', since: at(1000), meta };
    expect(served.server.presence('launch-1')).toEqual(waiting);
    expect(besidesLoopCalls(served.told)).toEqual([['presenceChanged', waiting]]);
    expect(isDeeplyFrozen(presencesTold(served.told)[0])).toBe(true);
  });

  it('that took an assignment is working, silent since the taking, with no meta', async () => {
    const served = await serveLoop();
    const waiting = await waitForWork(served, 1, { meta: { progressToken: 1 } });
    served.setTime(1000);

    await served.server.assign('launch-1', 'check', { code: 'x' });
    await waiting.events.rest();

    expect(served.server.presence('launch-1')).toEqual(working(1000, 1000));
    expect(served.server.presence('launch-1')).not.toHaveProperty('meta');
    expect(presencesTold(served.told).at(-1)).toEqual(working(1000, 1000));
  });
});

describe('the silence of a working connection', () => {
  it.each([
    ['a notice', 'say', () => ({ text: 'hello' })],
    ['a result that is refused', 'return_check', (id: string) => checkResult(id, 'yes')],
  ] as const)('is counted from its last call: %s moves it, and is told', async (_, tool, args) => {
    const served = await serveLoop();
    const { id } = await holdAssignment(served, 1);
    const presencesBefore = presencesTold(served.told).length;
    served.setTime(2000);

    await callTool(served, 2, tool, args(id));

    expect(served.server.presence('launch-1')).toEqual(working(0, 2000));
    expect(presencesTold(served.told).slice(presencesBefore)).toEqual([working(0, 2000)]);
  });

  it.each([
    ['the list of tools', { jsonrpc: '2.0', id: 2, method: 'tools/list' }],
    ['a ping', { jsonrpc: '2.0', id: 2, method: 'ping' }],
    ['a call of an unknown tool', toolCall(2, 'nope', {})],
  ])('is not moved by %s: a process, not an agent at work', async (_, message) => {
    const served = await serveLoop();
    await holdAssignment(served, 1);
    const toldBefore = [...served.told];
    served.setTime(2000);

    await rpcJson(served.base, message);

    expect(served.server.presence('launch-1')).toEqual(working(0, 0));
    expect(served.told).toEqual(toldBefore);
  });

  it('is none while a request of its is open, until the last one ended: then counted from that end', async () => {
    const served = await serveLoop();
    await holdAssignment(served, 1);
    const presencesBefore = presencesTold(served.told).length;

    served.setTime(1000);
    const { id: first } = (await openAsk(served, 2)).opened;
    served.setTime(2000);
    const { id: second } = (await openAsk(served, 3)).opened;
    const whileOpen = served.server.presence('launch-1');
    served.setTime(3000);
    await served.server.respond(first, { answer: 'a' });
    const oneLeft = served.server.presence('launch-1');
    served.setTime(4000);
    await served.server.respond(second, { answer: 'b' });

    expect(whileOpen).toEqual(working(0));
    expect(oneLeft).toEqual(working(0));
    expect(served.server.presence('launch-1')).toEqual(working(0, 4000));
    expect(presencesTold(served.told).slice(presencesBefore)).toEqual([
      working(0),
      working(0, 4000),
    ]);
  });
});

describe('the grace after an assignment ended', () => {
  it('lasts 30 s by default: working until then, then absent and no work taken, until a waiting call', async () => {
    const served = await serveLoop();
    const { id } = await holdAssignment(served, 1);
    served.setTime(1000);

    await callTool(served, 2, 'return_check', checkResult(id));
    const toldAfterResult = [...served.told];
    served.pass(GRACE_MS - 1);
    const justBefore = served.server.presence('launch-1');
    const toldJustBefore = [...served.told];
    served.pass(1);

    expect(justBefore).toEqual(working(0, 1000));
    expect(toldJustBefore).toEqual(toldAfterResult);
    expect(served.told.slice(toldAfterResult.length)).toEqual([
      ['presenceChanged', { ...ABSENT, since: at(1000 + GRACE_MS) }],
    ]);
    expect(await served.server.assign('launch-1', 'check', { code: 'x' })).toEqual({
      refused: 'no-agent',
    });
    await waitForWork(served, 3);
    expect(served.server.presence('launch-1').state).toBe('waiting');
  });

  it.each<{ title: string; end: (served: ServedChannel, id: string) => Promise<unknown> }>([
    {
      title: 'its failure taken',
      end: (served, id) =>
        callTool(served, 2, 'fail_assignment', { assignment: id, reason: 'No.' }),
    },
    {
      title: 'a call told of its cancellation',
      end: async (served, id) => {
        served.server.cancel(id);
        expect(await callTool(served, 2, 'say', { text: 'hello' })).toEqual(
          toolError(LOOP_TEXT.cancelled(id)),
        );
      },
    },
    {
      title: 'a request answered by its cancellation',
      end: async (served, id) => {
        await openAsk(served, 2);
        served.server.cancel(id);
      },
    },
  ])('begins at every call that ends what was held: $title', async ({ end }) => {
    const served = await serveLoop({ assignments: { graceMs: SHORT.graceMs } });
    const { id } = await holdAssignment(served, 1);

    await end(served, id);
    const afterTheEnd = served.server.presence('launch-1').state;
    served.pass(SHORT.graceMs - 1);
    const justBefore = served.server.presence('launch-1').state;
    served.pass(1);

    expect([afterTheEnd, justBefore]).toEqual(['working', 'working']);
    expect(served.server.presence('launch-1').state).toBe('absent');
    expect(presencesTold(served.told).at(-1)).toEqual({
      ...ABSENT,
      since: at(SHORT.graceMs),
    });
  });

  it('begins at the call told of a loss', async () => {
    const served = await serveLoop({ assignments: SHORT });
    const { id } = await holdAssignment(served, 1);
    served.pass(SHORT.silenceLimitMs);
    expect(served.server.presence('launch-1').state).toBe('absent');

    expect(await callTool(served, 2, 'say', { text: 'hello' })).toEqual(
      toolError(LOOP_TEXT.lost(id)),
    );
    const afterTheCall = served.server.presence('launch-1');
    served.pass(SHORT.graceMs - 1);
    const justBefore = served.server.presence('launch-1').state;
    served.pass(1);

    expect(afterTheCall).toEqual(working(SHORT.silenceLimitMs, SHORT.silenceLimitMs));
    expect(justBefore).toBe('working');
    expect(served.server.presence('launch-1').state).toBe('absent');
  });

  it('is ended by a waiting call: past its length the connection still waits, nothing told', async () => {
    const served = await serveLoop({ assignments: { graceMs: SHORT.graceMs } });
    const { id } = await holdAssignment(served, 1);
    await callTool(served, 2, 'return_check', checkResult(id));
    await waitForWork(served, 3);
    const toldBefore = [...served.told];

    served.pass(5 * SHORT.graceMs);

    expect(served.server.presence('launch-1').state).toBe('waiting');
    expect(served.told).toEqual(toldBefore);
  });

  it('is ended by a waiting call that takes the head of the line: past its length still working, the assignment still taken', async () => {
    const served = await serveLoop({ assignments: { graceMs: SHORT.graceMs } });
    const a = await holdAssignment(served, 1);
    const b = await queueCheck(served, 'b');
    await callTool(served, 2, 'return_check', checkResult(a.id));
    await callTool(served, 3, 'next_assignment');

    served.pass(5 * SHORT.graceMs);

    expect(served.server.presence('launch-1').state).toBe('working');
    expect(served.server.assignments()).toEqual([
      expect.objectContaining({ id: b.id, state: 'taken' }),
    ]);
    expect(settledTold(served.told).map(({ id }) => id)).toEqual([a.id]);
  });

  it('run out empties the line: each queued assignment lost with no place, in order, none told its place again, then absent told', async () => {
    const served = await serveLoop({ assignments: { graceMs: SHORT.graceMs } });
    const a = await holdAssignment(served, 1);
    await callTool(served, 2, 'return_check', checkResult(a.id));
    const b = await queueCheck(served, 'b');
    const c = await queueCheck(served, 'c');
    const toldBefore = served.told.length;

    served.pass(SHORT.graceMs);

    const lostAt = at(SHORT.graceMs);
    expect(served.told.slice(toldBefore)).toEqual([
      ['assignmentSettled', { ...unplaced(b), state: 'lost', settledAt: lostAt }],
      ['assignmentSettled', { ...unplaced(c), state: 'lost', settledAt: lostAt }],
      ['presenceChanged', { ...ABSENT, since: lostAt }],
    ]);
    expect([b, c].map(placeOf)).toEqual([1, 2]);
    for (const lost of settledTold(served.told).slice(-2)) expect(lost).not.toHaveProperty('place');
    expect(served.server.assignments()).toEqual([]);
  });

  it('run out, told to an app that cancels the one behind as it hears of the first lost: that one is cancelled, each settled once', async () => {
    const told: Told[] = [];
    const recording = recordingSinks(told);
    let cancelBehind: (() => CancelOutcome) | undefined;
    let cancelled: CancelOutcome | undefined;
    const served = await serveLoop({
      assignments: { graceMs: SHORT.graceMs },
      sinks: {
        ...recording,
        assignmentSettled: (assignment) => {
          recording.assignmentSettled(assignment);
          if (assignment.state === 'lost') cancelled = cancelBehind?.();
        },
      },
    });
    const a = await holdAssignment({ ...served, told }, 1);
    await callTool(served, 2, 'return_check', checkResult(a.id));
    const b = await queueCheck(served, 'b');
    const c = await queueCheck(served, 'c');
    cancelBehind = () => served.server.cancel(c.id);
    const toldBefore = told.length;

    served.pass(SHORT.graceMs);

    const lostAt = at(SHORT.graceMs);
    const cCancelled = { ...unplaced(c), state: 'cancelled', settledAt: lostAt };
    expect([b, c].map(placeOf)).toEqual([1, 2]);
    expect(served.failures).toEqual([]);
    expect(cancelled).toEqual({ cancelled: cCancelled });
    expect(told.slice(toldBefore)).toEqual([
      ['assignmentSettled', { ...unplaced(b), state: 'lost', settledAt: lostAt }],
      ['assignmentSettled', cCancelled],
      ['presenceChanged', { ...ABSENT, since: lostAt }],
    ]);
    expect(served.server.assignments()).toEqual([]);
  });
});

describe('the silence limit', () => {
  it('is an hour by default: then the assignment taken is lost, then each queued one, then absent; no work taken, and it cannot be cancelled', async () => {
    const served = await serveLoop();
    const { assignment, id } = await holdAssignment(served, 1);
    const queued = await queueCheck(served, 'b');
    const toldBefore = [...served.told];

    served.pass(SILENCE_LIMIT_MS - 1);
    const toldJustBefore = [...served.told];
    served.pass(1);

    const lostAt = at(SILENCE_LIMIT_MS);
    expect(toldJustBefore).toEqual(toldBefore);
    expect(served.told.slice(toldBefore.length)).toEqual([
      ['assignmentSettled', { ...assignment, state: 'lost', settledAt: lostAt }],
      ['assignmentSettled', { ...unplaced(queued), state: 'lost', settledAt: lostAt }],
      ['presenceChanged', { ...ABSENT, since: lostAt }],
    ]);
    expect(placeOf(queued)).toBe(1);
    expect(settledTold(served.told).at(-1)).not.toHaveProperty('place');
    expect(await served.server.assign('launch-1', 'check', { code: 'x' })).toEqual({
      refused: 'no-agent',
    });
    expect(served.server.cancel(id)).toEqual({ refused: 'already-settled', state: 'lost' });
  });

  it.each<{
    title: string;
    tool: string;
    args: (id: string) => unknown;
    /** What the call is told as, beside the presence: a message's as a refusal that says what ended. */
    told: 'callRefused' | 'loopCalled';
  }>([
    { title: 'a notice', tool: 'say', args: () => ({ text: 'hello' }), told: 'callRefused' },
    {
      title: 'the result',
      tool: 'return_check',
      args: (id) => checkResult(id),
      told: 'loopCalled',
    },
    { title: 'the waiting call', tool: 'next_assignment', args: () => ({}), told: 'loopCalled' },
  ])(
    'passed is told to the agent at its next call: $title; then the grace, and the next waiting call is held',
    async ({ tool, args, told }) => {
      const served = await serveLoop({ assignments: SHORT });
      const { id } = await holdAssignment(served, 1);
      served.pass(SHORT.silenceLimitMs);
      const sinksBefore = served.told.length;

      const answer = await callTool(served, 2, tool, args(id));

      expect(answer).toEqual(toolError(LOOP_TEXT.lost(id)));
      // Not delivered, not held, nothing settled again: the call told, then the presence, moved to the grace.
      expect(served.told.slice(sinksBefore)).toEqual([
        told === 'loopCalled'
          ? ['loopCalled', expect.objectContaining({ tool })]
          : [
              'callRefused',
              {
                connection: 'launch-1',
                message: 'say',
                kind: 'notice',
                arguments: { text: 'hello' },
                issues: [],
                ended: { assignment: id, state: 'lost' },
                at: at(SHORT.silenceLimitMs),
                meta: {},
              },
            ],
        ['presenceChanged', expect.objectContaining({ state: 'working' })],
      ]);
      expect(settledTold(served.told)).toEqual([expect.objectContaining({ id, state: 'lost' })]);
      expect(served.server.presence('launch-1').state).toBe('working');
      await waitForWork(served, 3);
      expect(served.server.presence('launch-1').state).toBe('waiting');
    },
  );

  it('starts again at each call: the assignment is lost only a whole limit after the last one', async () => {
    const served = await serveLoop({ assignments: SHORT });
    const { id } = await holdAssignment(served, 1);

    served.pass(SHORT.silenceLimitMs - 1);
    await callTool(served, 2, 'say', { text: 'still here' });
    served.pass(SHORT.silenceLimitMs - 1);
    const justBefore = settledTold(served.told);
    served.pass(1);

    expect(justBefore).toEqual([]);
    expect(settledTold(served.told)).toEqual([
      expect.objectContaining({
        id,
        state: 'lost',
        settledAt: at(2 * SHORT.silenceLimitMs - 1),
      }),
    ]);
  });

  it('never passes while a request is open: lost only a whole limit after it was answered', async () => {
    const served = await serveLoop({ assignments: SHORT });
    const { id } = await holdAssignment(served, 1);
    const { id: request } = (await openAsk(served, 2)).opened;

    served.pass(2 * SHORT.silenceLimitMs);
    const whileOpen = settledTold(served.told);
    await served.server.respond(request, { answer: 'a' });
    served.pass(SHORT.silenceLimitMs - 1);
    const justBefore = settledTold(served.told);
    served.pass(1);

    expect([whileOpen, justBefore]).toEqual([[], []]);
    expect(settledTold(served.told)).toEqual([
      expect.objectContaining({ id, state: 'lost', settledAt: at(3 * SHORT.silenceLimitMs) }),
    ]);
  });

  it('leaves an assignment already cancelled as it is: the line lost, absent told, and the next call told cancelled', async () => {
    const served = await serveLoop({ assignments: SHORT });
    const { id } = await holdAssignment(served, 1);
    const queued = await queueCheck(served, 'b');
    served.server.cancel(id);
    const toldBefore = served.told.length;

    served.pass(SHORT.silenceLimitMs);

    const lostAt = at(SHORT.silenceLimitMs);
    expect(served.told.slice(toldBefore)).toEqual([
      ['assignmentSettled', { ...unplaced(queued), state: 'lost', settledAt: lostAt }],
      ['presenceChanged', { ...ABSENT, since: lostAt }],
    ]);
    expect(placeOf(queued)).toBe(1);
    expect(settledTold(served.told).at(-1)).not.toHaveProperty('place');
    expect(settledTold(served.told).filter((settled) => settled.id === id)).toEqual([
      expect.objectContaining({ state: 'cancelled' }),
    ]);
    expect(await callTool(served, 2, 'say', { text: 'hello' })).toEqual(
      toolError(LOOP_TEXT.cancelled(id)),
    );
  });
});
