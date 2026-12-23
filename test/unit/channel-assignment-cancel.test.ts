import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { assignment, defineChannel } from '../../src/channel/index.ts';
import {
  type ChannelCall,
  ChannelClosedError,
  type ChannelSettlement,
  createChannelServer,
} from '../../src/channel-server/index.ts';
import { CockpitError } from '../../src/shared/cockpit-error.ts';
import {
  closeServedChannels,
  END,
  gate,
  OTHER_TOKEN,
  QUEST,
  readEvents,
  recordingSinks,
  resultEvent,
  rpc,
  type ServedChannel,
  TOKEN,
  type Told,
  textResult,
  toldOf,
  toolCall,
  toolError,
} from '../support/channel-client.ts';
import { callInMemory, resultFrameOf } from '../support/channel-in-memory.ts';
import {
  assignmentIn,
  at,
  callTool,
  checkResult,
  fakeTimeouts,
  handed,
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
import { HOSTED } from '../support/hosted-numbers.ts';

/**
 * Cancelling an assignment: always allowed while it is open. One in line is
 * taken out; one taken is `cancelled` for the app at once, and the agent
 * learns at its next call on the channel, whichever it is; a request it
 * waits on within the assignment is that call, answered at once.
 */

afterEach(async () => {
  vi.useRealTimers();
  await closeServedChannels();
});

/** The `by` an answer is refused `already-settled` with. */
async function settledBy(answering: Promise<unknown>): Promise<string> {
  const error = await answering.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(CockpitError);
  expect((error as CockpitError).code).toBe('already-settled');
  return (error as CockpitError<'already-settled'>).by;
}

describe('cancelling an assignment in line', () => {
  it('takes it out: cancelled with no place, told once, the one behind it told its new place, and the next waiting call takes that one', async () => {
    const served = await serveLoop();
    const a = await holdAssignment(served, 1);
    const b = await queueCheck(served, 'b');
    const c = await queueCheck(served, 'c');
    served.setTime(4000);

    const outcome = served.server.cancel(b.id);

    const cancelled = { ...unplaced(b), state: 'cancelled', settledAt: at(4000) };
    const moved = { ...c, place: 1 };
    expect(outcome).toEqual({ cancelled });
    expect(cancelled).not.toHaveProperty('takenAt');
    expect(served.told.slice(-2)).toEqual([
      ['assignmentSettled', cancelled],
      ['assignmentQueued', moved],
    ]);
    expect(settledTold(served.told)).toHaveLength(1);
    expect(settledTold(served.told)[0]).not.toHaveProperty('place');
    expect(served.server.assignments()).toEqual([a.assignment, moved]);
    await callTool(served, 2, 'return_check', checkResult(a.id));
    expect(assignmentIn(await callTool(served, 3, 'next_assignment')).id).toBe(c.id);
  });
});

describe('cancelling an assignment taken', () => {
  it('settles it cancelled for the app at once, while its connection still holds it: working, and what is handed is queued', async () => {
    const served = await serveLoop();
    const { assignment, id } = await holdAssignment(served, 1);
    served.setTime(4000);

    const outcome = served.server.cancel(id);

    const cancelled = { ...assignment, state: 'cancelled', settledAt: at(4000) };
    expect(outcome).toEqual({ cancelled });
    expect(served.told.at(-1)).toEqual(['assignmentSettled', cancelled]);
    expect(served.server.presence('launch-1')).toEqual({
      connection: 'launch-1',
      state: 'working',
      since: at(0),
      silentSince: at(0),
    });
    const next = await queueCheck(served, 'b');
    expect(served.server.assignments()).toEqual([next]);
  });

  /** What a call that was told of the cancellation must have left undone, and what the same call does when made again. */
  interface NextCall {
    readonly title: string;
    readonly tool: string;
    readonly args: (id: string) => unknown;
    /** The same call made again, nothing held: what the agent reads. */
    readonly again: (id: string) => unknown;
    /** The message the call names, when it names one: its call is told as a refusal that says what ended. */
    readonly refusedAs?: { readonly message: string; readonly kind: 'notice' | 'request' };
    /** The one sink the same call made again is told to, the presence left out. */
    readonly againTold: 'notice' | 'callRefused' | 'loopCalled';
  }

  const delivered = textResult('Delivered to the app.');

  it.each<NextCall>([
    {
      title: 'a notice',
      tool: 'say',
      args: () => ({ text: 'hello' }),
      again: () => delivered,
      refusedAs: { message: 'say', kind: 'notice' },
      againTold: 'notice',
    },
    {
      title: 'the result, with its id',
      tool: 'return_check',
      args: (id) => checkResult(id),
      again: (id) => toolError(LOOP_TEXT.notYoursHoldingNone(id)),
      againTold: 'loopCalled',
    },
    {
      title: 'the tool that says it cannot be done',
      tool: 'fail_assignment',
      args: (id) => ({ assignment: id, reason: 'No.' }),
      again: (id) => toolError(LOOP_TEXT.notYoursHoldingNone(id)),
      againTold: 'loopCalled',
    },
    {
      title: 'a notice that does not fit',
      tool: 'say',
      args: () => ({ text: 7 }),
      again: () =>
        toolError(LOOP_TEXT.misfit('- text: Invalid input: expected string, received number')),
      refusedAs: { message: 'say', kind: 'notice' },
      againTold: 'callRefused',
    },
    {
      title: 'a result that does not fit',
      tool: 'return_check',
      args: (id) => checkResult(id, 'yes'),
      again: (id) => toolError(LOOP_TEXT.notYoursHoldingNone(id)),
      againTold: 'loopCalled',
    },
  ])('tells the agent at its next call, whichever it is, once: $title', async (next) => {
    const served = await serveLoop();
    const { id } = await holdAssignment(served, 1);
    served.server.cancel(id);
    const toldBefore = served.told.length;
    const besidesPresence = (from: number) =>
      served.told.slice(from).filter(([sink]) => sink !== 'presenceChanged');
    served.setTime(5000);

    const first = await callTool(served, 2, next.tool, next.args(id));
    const toldByFirst = besidesPresence(toldBefore);
    const toldBeforeAgain = served.told.length;
    const again = await callTool(served, 3, next.tool, next.args(id));

    expect(first).toEqual(toolError(LOOP_TEXT.cancelled(id)));
    // Not delivered, not settled again. A message's call is told as a refusal that says what
    // ended, its input never judged; a call of a tool of the loop is told as one, and no refusal.
    expect(toldByFirst).toEqual(
      next.refusedAs === undefined
        ? [['loopCalled', expect.objectContaining({ tool: next.tool })]]
        : [
            [
              'callRefused',
              {
                connection: 'launch-1',
                ...next.refusedAs,
                arguments: next.args(id),
                issues: [],
                ended: { assignment: id, state: 'cancelled' },
                at: at(5000),
                meta: {},
              },
            ],
          ],
    );
    expect(toldByFirst.every(([, record]) => isDeeplyFrozen(record))).toBe(true);
    expect(again).toEqual(next.again(id));
    // Made again, the call is its own sink's, and says nothing of an assignment ended.
    const toldByAgain = besidesPresence(toldBeforeAgain);
    expect(toldByAgain.map(([sink]) => sink)).toEqual([next.againTold]);
    expect(toldByAgain[0]?.[1]).not.toHaveProperty('ended');
    expect(settledTold(served.told)).toEqual([expect.objectContaining({ id, state: 'cancelled' })]);
    for (const call of toldOf(served.told, 'notice')) expect(call).not.toHaveProperty('assignment');
  });

  it('tells the agent at its next call when that is a request: not opened; made again, it opens with no assignment', async () => {
    const served = await serveLoop();
    const { id } = await holdAssignment(served, 1);
    served.server.cancel(id);

    served.setTime(5000);

    const first = await callTool(served, 2, 'ask', { question: 'Which?' });
    expect(first).toEqual(toolError(LOOP_TEXT.cancelled(id)));
    expect(toldOf(served.told, 'requestOpened')).toEqual([]);
    expect(served.server.pending()).toEqual([]);
    const refusals = toldOf<unknown>(served.told, 'callRefused');
    expect(refusals).toEqual([
      {
        connection: 'launch-1',
        message: 'ask',
        kind: 'request',
        arguments: { question: 'Which?' },
        issues: [],
        ended: { assignment: id, state: 'cancelled' },
        at: at(5000),
        meta: {},
      },
    ]);
    expect(isDeeplyFrozen(refusals[0])).toBe(true);

    const { opened } = await openAsk(served, 3);
    expect(opened).not.toHaveProperty('assignment');
    expect(toldOf<unknown>(served.told, 'callRefused')).toHaveLength(1);
  });

  it('tells the agent at its next call when that is the waiting call: not held; made again, it is held', async () => {
    const served = await serveLoop();
    const { id } = await holdAssignment(served, 1);
    served.server.cancel(id);

    const first = await callTool(served, 2, 'next_assignment');

    expect(first).toEqual(toolError(LOOP_TEXT.cancelled(id)));
    expect(served.server.presence('launch-1').state).toBe('working');
    await waitForWork(served, 3);
    expect(served.server.presence('launch-1').state).toBe('waiting');
  });

  it('ends each request open within it: answered at once with the cancellation, settled cancelled after the assignment, and that answer told the agent', async () => {
    const served = await serveLoop();
    const { assignment, id } = await holdAssignment(served, 1);
    const first = await openAsk(served, 2);
    const second = await openAsk(served, 3);
    const toldBefore = served.told.length;
    served.setTime(4000);

    served.server.cancel(id);

    const settlement = (opened: ChannelCall): ChannelSettlement => ({
      id: opened.id,
      connection: 'launch-1',
      message: 'ask',
      by: 'cancelled',
      at: at(4000),
    });
    expect(await first.events.rest()).toEqual([
      resultEvent(2, toolError(LOOP_TEXT.cancelled(id))),
      END,
    ]);
    expect(await second.events.rest()).toEqual([
      resultEvent(3, toolError(LOOP_TEXT.cancelled(id))),
      END,
    ]);
    expect(served.told.slice(toldBefore)).toEqual([
      ['assignmentSettled', { ...assignment, state: 'cancelled', settledAt: at(4000) }],
      ['requestSettled', settlement(first.opened)],
      ['requestSettled', settlement(second.opened)],
      [
        'presenceChanged',
        { connection: 'launch-1', state: 'working', since: at(0), silentSince: at(4000) },
      ],
    ]);
    expect(served.server.pending()).toEqual([]);
    expect(await settledBy(served.server.respond(first.opened.id, { answer: 'a' }))).toBe(
      'cancelled',
    );
    // The agent was told by that answer: its next call is taken as usual.
    expect(await callTool(served, 4, 'say', { text: 'after' })).toEqual(
      textResult('Delivered to the app.'),
    );
    expect(toldOf(served.told, 'notice')[0]).not.toHaveProperty('assignment');
  });

  it('leaves open a request made before the assignment was taken, and another connection’s: the agent is then told at its next call', async () => {
    const served = await serveLoop();
    const before = await openAsk(served, 1);
    const elsewhere = await openAsk(served, 1, { token: OTHER_TOKEN });
    const { id } = await holdAssignment(served, 2);

    served.server.cancel(id);

    expect(served.server.pending()).toEqual([before.opened, elsewhere.opened]);
    await served.server.respond(before.opened.id, { answer: 'a' });
    await served.server.respond(elsewhere.opened.id, { answer: 'b' });
    expect(await before.events.rest()).toEqual([resultEvent(1, textResult('{"answer":"a"}')), END]);
    expect(await callTool(served, 3, 'say', { text: 'next' })).toEqual(
      toolError(LOOP_TEXT.cancelled(id)),
    );
  });

  it('while its result’s check is awaited: the result is answered with the cancellation and dropped, settled once', async () => {
    const held = gate();
    const served = await serveLoop({
      declaration: defineChannel({
        check: assignment({
          description: 'Check a piece of code.',
          input: QUEST.check.input,
          output: z.object({ passed: z.boolean() }).refine(async () => {
            await held.wait();
            return true;
          }),
        }),
      }),
    });
    const { id } = await holdAssignment(served, 1);

    const returning = await rpc(served.base, toolCall(2, 'return_check', checkResult(id)));
    await held.entered;
    served.server.cancel(id);
    held.release();

    expect(await readEvents(returning).rest()).toEqual([
      resultEvent(2, toolError(LOOP_TEXT.cancelled(id))),
      END,
    ]);
    expect(settledTold(served.told)).toEqual([expect.objectContaining({ id, state: 'cancelled' })]);
  });

  it('whose open request’s stream went before Node told its close: nothing written, the request settled once, and the agent not counted as told', async () => {
    // Through HTTP the close usually wins the race, so the runtime is called
    // in memory, where the close is told only after the step, as Node tells it.
    vi.useFakeTimers();
    const settle = async () => {
      for (let turn = 0; turn < 5; turn += 1) await vi.advanceTimersByTimeAsync(0);
    };
    const told: Told[] = [];
    const failures: unknown[] = [];
    const GRACE_MS = 1000;
    const server = createChannelServer({
      declaration: QUEST,
      serverInfo: { name: 'quest', version: '0.0.0' },
      authenticate: () => 'launch-1',
      sinks: recordingSinks(told),
      reportFailure: (cause) => failures.push(cause),
      assignments: { graceMs: GRACE_MS },
    });
    callInMemory(server.handle, { token: TOKEN, message: 'next_assignment', rpcId: 1 });
    await settle();
    const { id } = handed(await server.assign('launch-1', 'check', { code: 'x' }));
    const asking = callInMemory(server.handle, {
      token: TOKEN,
      message: 'ask',
      arguments: { question: 'Which?' },
      rpcId: 2,
    });
    await settle();
    expect(toldOf(told, 'requestOpened')).toHaveLength(1);

    asking.close();
    const outcome = server.cancel(id);
    const settledAtOnce = toldOf<ChannelSettlement>(told, 'requestSettled');
    await settle();

    expect(outcome).toEqual({ cancelled: expect.objectContaining({ id, state: 'cancelled' }) });
    expect(asking.frames).toEqual([]);
    expect(settledAtOnce).toEqual([expect.objectContaining({ by: 'cancelled' })]);
    expect(toldOf(told, 'requestSettled')).toEqual(settledAtOnce);
    expect(failures).toEqual([]);
    // Not told: it still holds the assignment, and no grace began.
    expect(server.presence('launch-1').state).toBe('working');
    const presencesBefore = presencesTold(told).length;
    await vi.advanceTimersByTimeAsync(2 * GRACE_MS);
    expect(presencesTold(told)).toHaveLength(presencesBefore);
    const next = callInMemory(server.handle, {
      token: TOKEN,
      message: 'say',
      arguments: { text: 'next' },
      rpcId: 3,
    });
    await settle();
    expect(resultFrameOf(next)).toEqual(resultEvent(3, toolError(LOOP_TEXT.cancelled(id))));
    server.close();
  });
});

describe('cancelling what is not open', () => {
  it('is refused for an id never given: unknown', async () => {
    const served = await serveLoop();

    expect(served.server.cancel('never-given')).toEqual({ refused: 'unknown-id' });
    expect(served.told).toEqual([]);
  });

  it.each<{ state: string; settle: (served: ServedChannel, id: string) => Promise<unknown> }>([
    { state: 'cancelled', settle: async (served, id) => served.server.cancel(id) },
    { state: 'done', settle: (served, id) => callTool(served, 2, 'return_check', checkResult(id)) },
    {
      state: 'failed',
      settle: (served, id) =>
        callTool(served, 2, 'fail_assignment', { assignment: id, reason: 'No.' }),
    },
    { state: 'lost', settle: async (served) => served.server.closeConnection('launch-1') },
  ])(
    'is refused for one settled $state, with that state, nothing told',
    async ({ state, settle }) => {
      const served = await serveLoop();
      const { id } = await holdAssignment(served, 1);
      await settle(served, id);
      const toldBefore = [...served.told];

      expect(served.server.cancel(id)).toEqual({ refused: 'already-settled', state });
      expect(served.told).toEqual(toldBefore);
    },
  );

  it('is refused for one lost to the silence limit, with that state, nothing told', async () => {
    fakeTimeouts();
    const SILENCE_LIMIT_MS = 5000;
    const served = await serveLoop({ assignments: { silenceLimitMs: SILENCE_LIMIT_MS } });
    const { id } = await holdAssignment(served, 1);
    served.pass(SILENCE_LIMIT_MS);
    expect(settledTold(served.told)).toEqual([expect.objectContaining({ id, state: 'lost' })]);
    const toldBefore = [...served.told];

    expect(served.server.cancel(id)).toEqual({ refused: 'already-settled', state: 'lost' });
    expect(served.told).toEqual(toldBefore);
  });

  it('remembers the last 1,000 settled: the one before them is unknown again', async () => {
    const served = await serveLoop();
    await holdAssignment(served, 1);
    const ids: string[] = [];
    for (let index = 0; index < 1001; index += 1) {
      const { id } = await queueCheck(served, `q${index}`);
      served.server.cancel(id);
      ids.push(id);
    }

    expect(served.server.cancel(ids[0] ?? '')).toEqual({ refused: 'unknown-id' });
    expect(served.server.cancel(ids[1] ?? '')).toEqual({
      refused: 'already-settled',
      state: 'cancelled',
    });
  });

  it('remembers the last 200 of each owner given owners, forgets an owner’s, and those older than a time', async () => {
    const served = await serveLoop({
      authenticate: (token) => token,
      ownerOf: (connection) => connection.split('/')[0] as string,
    });
    const connections = ['u1/a', 'u1/b', 'u2/a'] as const;
    for (const token of connections) await holdAssignment(served, 1, { token });
    /** Cancels an assignment queued on a connection; gives its id. */
    async function cancelled(connection: (typeof connections)[number]): Promise<string> {
      const { id } = await queueCheck(served, 'x', connection);
      served.server.cancel(id);
      return id;
    }
    const KNOWN = { refused: 'already-settled', state: 'cancelled' };
    const UNKNOWN = { refused: 'unknown-id' };

    const others = await cancelled('u2/a');
    const first = await cancelled('u1/a');
    const second = await cancelled('u1/b');
    for (let count = 2; count < HOSTED.perOwnerKept; count += 1) await cancelled('u1/b');
    expect(served.server.cancel(first)).toEqual(KNOWN);
    await cancelled('u1/a');
    expect([first, second, others].map((id) => served.server.cancel(id))).toEqual([
      UNKNOWN,
      KNOWN,
      KNOWN,
    ]);

    served.server.forget('u1');
    expect([second, others].map((id) => served.server.cancel(id))).toEqual([UNKNOWN, KNOWN]);

    served.setTime(999);
    const older = await cancelled('u1/a');
    served.setTime(1000);
    const newer = await cancelled('u1/a');
    served.server.forgetBefore(new Date(at(1000)));
    expect([others, older, newer].map((id) => served.server.cancel(id))).toEqual([
      UNKNOWN,
      UNKNOWN,
      KNOWN,
    ]);
  });

  it('throws once the runtime is closed, saying what was closed before', async () => {
    const served = await serveLoop();
    const { id } = await holdAssignment(served, 1);
    served.server.close();

    const cancelling = () => served.server.cancel(id);

    expect(cancelling).toThrow(ChannelClosedError);
    expect(cancelling).toThrow(new ChannelClosedError(`the assignment ${id} was cancelled`));
    expect(new ChannelClosedError(`the assignment ${id} was cancelled`).message).toBe(
      `The channel was closed before the assignment ${id} was cancelled.`,
    );
  });
});

describe('cancelling for an owner', () => {
  const owners = { ann: 'ann/a', bob: 'bob/a' } as const;

  /** One taken and two in line of Ann's; one taken of Bob's. */
  async function owned() {
    const served = await serveLoop({
      authenticate: (token) => token,
      ownerOf: (connection) => connection.split('/')[0] as string,
    });
    const taken = await holdAssignment(served, 1, { token: owners.ann });
    await holdAssignment(served, 1, { token: owners.bob });
    const queued = await queueCheck(served, 'b', owners.ann);
    const behind = await queueCheck(served, 'c', owners.ann);
    return { served, taken, queued, behind };
  }

  it.each<{ what: string; of: (made: Awaited<ReturnType<typeof owned>>) => string }>([
    { what: 'taken', of: ({ taken }) => taken.id },
    { what: 'in line', of: ({ queued }) => queued.id },
    {
      what: 'settled',
      of: ({ served, queued }) => {
        served.server.cancel(queued.id);
        return queued.id;
      },
    },
  ])(
    'refuses another owner’s as an id never given, nothing told and the line as it was: $what',
    async ({ of }) => {
      const made = await owned();
      const { served } = made;
      const id = of(made);
      const told = served.told.length;
      const open = served.server.assignments();

      expect(served.server.cancel(id, 'bob')).toEqual({ refused: 'unknown-id' });

      expect(served.told).toHaveLength(told);
      expect(served.server.assignments()).toEqual(open);
    },
  );

  it('does as today for the owner’s own: in line, taken, and settled before', async () => {
    const { served, taken, queued, behind } = await owned();

    expect(served.server.cancel(queued.id, 'ann')).toMatchObject({
      cancelled: { id: queued.id, state: 'cancelled' },
    });
    expect(served.told.at(-1)).toEqual(['assignmentQueued', { ...behind, place: 1 }]);
    expect(served.server.cancel(taken.id, 'ann')).toMatchObject({
      cancelled: { id: taken.id, state: 'cancelled' },
    });
    expect(served.server.cancel(taken.id, 'ann')).toEqual({
      refused: 'already-settled',
      state: 'cancelled',
    });
  });
});
