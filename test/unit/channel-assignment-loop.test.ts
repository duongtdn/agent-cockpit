import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { assignment, defineChannel } from '../../src/channel/index.ts';
import { type ChannelCall, createChannelServer } from '../../src/channel-server/index.ts';
import {
  cancellation,
  closeServedChannels,
  END,
  gate,
  OTHER_TOKEN,
  progressEvent,
  QUEST,
  readEvents,
  recordingSinks,
  resultEvent,
  rpc,
  TOKEN,
  type Told,
  textResult,
  toldOf,
  toolCall,
  toolError,
} from '../support/channel-client.ts';
import { callInMemory } from '../support/channel-in-memory.ts';
import {
  assignmentIn,
  at,
  besidesLoopCalls,
  callTool,
  checkResult,
  handed,
  holdAssignment,
  isDeeplyFrozen,
  LOOP_TEXT,
  presencesTold,
  queueCheck,
  serveLoop,
  settledTold,
  waitForWork,
} from '../support/channel-loop.ts';
import { eventually } from '../support/eventually.ts';

/**
 * The agent's side of the assignment loop: the waiting call, the result
 * tools, the tool that says an assignment cannot be done, and the calls
 * made within an assignment. Each call is decided in one step on what its
 * connection holds then, and each refusal says what to do next.
 */

afterEach(async () => {
  vi.useRealTimers();
  await closeServedChannels();
});

const WAITING = { connection: 'launch-1', state: 'waiting', since: at(0), meta: {} };

describe('the waiting call', () => {
  it('is held: a stream at once and no result, its connection told waiting, and never a request', async () => {
    const idOf = vi.fn(() => 'an-id');
    const served = await serveLoop({ idOf });
    const meta = { 'claudecode/toolUseId': 'toolu_w', progressToken: 9 };

    const { response, events } = await waitForWork(served, 4, { meta });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(await events.next()).toEqual(progressEvent(9, 1));
    expect(besidesLoopCalls(served.told)).toEqual([['presenceChanged', { ...WAITING, meta }]]);
    expect(served.server.presence('launch-1')).toEqual({ ...WAITING, meta });
    expect(served.server.pending()).toEqual([]);
    expect(idOf).not.toHaveBeenCalled();
  });

  it('sends progress with its own token while held, then its result ends the stream', async () => {
    const served = await serveLoop();
    const { events } = await waitForWork(served, 4, { meta: { progressToken: 'tok' } });

    expect([await events.next(), await events.next()]).toEqual([
      progressEvent('tok', 1),
      progressEvent('tok', 2),
    ]);
    const { id } = handed(await served.server.assign('launch-1', 'grade', { answer: 'a' }));
    const rest = (await events.rest()).filter(
      (event) => (event as { method?: string }).method !== 'notifications/progress',
    );

    expect(rest).toEqual([
      resultEvent(4, textResult(`{"id":"${id}","kind":"grade","input":{"answer":"a"}}`)),
      END,
    ]);
  });

  it('is refused while another is open: the first stays held and is the one handed the next assignment', async () => {
    const served = await serveLoop();
    const first = await waitForWork(served, 1);

    const second = await callTool(served, 2, 'next_assignment');
    const { id } = handed(await served.server.assign('launch-1', 'check', { code: 'x' }));

    expect(second).toEqual(toolError(LOOP_TEXT.oneAtATime));
    expect(assignmentIn(((await first.events.rest())[0] as { result: unknown }).result).id).toBe(
      id,
    );
    expect(presencesTold(served.told).filter(({ state }) => state === 'waiting')).toHaveLength(1);
  });

  it('is refused while an assignment is held, naming it and its result tool; then the result is taken and the next call held', async () => {
    const served = await serveLoop();
    const { id, assignment } = await holdAssignment(served, 1);
    const toldBefore = besidesLoopCalls(served.told);

    const refused = await callTool(served, 2, 'next_assignment');

    expect(refused).toEqual(toolError(LOOP_TEXT.holds(id, 'check')));
    expect(besidesLoopCalls(served.told)).toEqual(toldBefore);
    expect(served.server.assignments()).toEqual([assignment]);
    expect(await callTool(served, 3, 'return_check', checkResult(id))).toEqual(
      textResult(LOOP_TEXT.returned(id)),
    );
    await waitForWork(served, 4);
    expect(served.server.presence('launch-1').state).toBe('waiting');
  });

  it('cancelled by the agent: the runtime ends its stream with no result, the connection absent, no work handed', async () => {
    const served = await serveLoop();
    const { events } = await waitForWork(served, 5);

    await rpc(served.base, cancellation(5));

    expect(await events.rest()).toEqual([END]);
    expect(besidesLoopCalls(served.told)).toEqual([
      ['presenceChanged', WAITING],
      ['presenceChanged', { connection: 'launch-1', state: 'absent', since: at(0) }],
    ]);
    expect(await served.server.assign('launch-1', 'check', { code: 'x' })).toEqual({
      refused: 'no-agent',
    });
  });

  it('whose connection the agent closed: absent told once, nothing reported, no work handed', async () => {
    const served = await serveLoop();
    const leaving = new AbortController();
    await waitForWork(served, 5, { signal: leaving.signal });

    leaving.abort();
    await eventually(() => expect(presencesTold(served.told)).toHaveLength(2));

    expect(besidesLoopCalls(served.told)).toEqual([
      ['presenceChanged', WAITING],
      ['presenceChanged', { connection: 'launch-1', state: 'absent', since: at(0) }],
    ]);
    expect(served.failures).toEqual([]);
    expect(await served.server.assign('launch-1', 'check', { code: 'x' })).toEqual({
      refused: 'no-agent',
    });
  });

  it('whose stream went before Node told its close is handed nothing: no agent, the connection absent', async () => {
    // Through HTTP the close usually wins the race, so the runtime is called
    // in memory, where the close is told only after the step, as Node tells it.
    vi.useFakeTimers();
    const told: Told[] = [];
    const failures: unknown[] = [];
    const server = createChannelServer({
      declaration: QUEST,
      serverInfo: { name: 'quest', version: '0.0.0' },
      authenticate: () => 'launch-1',
      sinks: recordingSinks(told),
      reportFailure: (cause) => failures.push(cause),
    });
    const waiting = callInMemory(server.handle, { token: TOKEN, message: 'next_assignment' });
    for (let turn = 0; turn < 5; turn += 1) await vi.advanceTimersByTimeAsync(0);
    expect(presencesTold(told).map(({ state }) => state)).toEqual(['waiting']);

    waiting.close();
    const outcome = await server.assign('launch-1', 'check', { code: 'x' });
    const toldAtOnce = presencesTold(told).map(({ state }) => state);
    for (let turn = 0; turn < 5; turn += 1) await vi.advanceTimersByTimeAsync(0);

    expect(outcome).toEqual({ refused: 'no-agent' });
    expect(toldAtOnce).toEqual(['waiting', 'absent']);
    expect(besidesLoopCalls(told).map(([sink]) => sink)).toEqual([
      'presenceChanged',
      'presenceChanged',
    ]);
    expect(waiting.frames).toEqual([]);
    expect(failures).toEqual([]);
    server.close();
  });
});

describe('a result', () => {
  it('is taken: the agent told so, the assignment settled done once with the result as its schema gave it', async () => {
    const served = await serveLoop();
    const { id } = await holdAssignment(served, 1);
    served.setTime(5000);

    const answer = await callTool(served, 2, 'return_check', checkResult(id));

    expect(answer).toEqual(textResult(LOOP_TEXT.returned(id)));
    const settled = settledTold(served.told);
    expect(settled).toEqual([
      {
        id,
        connection: 'launch-1',
        message: 'check',
        input: { code: 'x', strict: false },
        state: 'done',
        since: at(0),
        takenAt: at(0),
        settledAt: at(5000),
        output: { passed: true, notes: '' },
      },
    ]);
    expect(isDeeplyFrozen(settled[0])).toBe(true);
    expect(served.server.assignments()).toEqual([]);
  });

  it('of an output that is no object is taken as it is, and checked as it is', async () => {
    const served = await serveLoop();
    const grade = { kind: 'grade', input: { answer: 'a' } };
    const { id } = await holdAssignment(served, 1, {}, grade);

    const tooBig = await callTool(served, 2, 'return_grade', { assignment: id, result: 11 });
    const taken = await callTool(served, 3, 'return_grade', { assignment: id, result: 7 });

    expect(tooBig).toEqual(
      toolError(LOOP_TEXT.misfit('- result: Too big: expected number to be <=10')),
    );
    expect(taken).toEqual(textResult(LOOP_TEXT.returned(id)));
    expect(settledTold(served.told)).toEqual([
      expect.objectContaining({ id, state: 'done', output: 7 }),
    ]);
  });

  it('that does not fit is a tool error with each path under result: nothing told, still taken, then corrected', async () => {
    const served = await serveLoop();
    const { id, assignment } = await holdAssignment(served, 1);
    const toldBefore = besidesLoopCalls(served.told);

    const misfit = await callTool(served, 2, 'return_check', checkResult(id, 'yes'));

    expect(misfit).toEqual(
      toolError(
        LOOP_TEXT.misfit('- result.passed: Invalid input: expected boolean, received string'),
      ),
    );
    expect(besidesLoopCalls(served.told)).toEqual(toldBefore);
    expect(served.server.assignments()).toEqual([assignment]);
    expect(await callTool(served, 3, 'return_check', checkResult(id, false))).toEqual(
      textResult(LOOP_TEXT.returned(id)),
    );
    expect(settledTold(served.told)).toEqual([
      expect.objectContaining({ id, state: 'done', output: { passed: false, notes: '' } }),
    ]);
  });

  it('that fits, and that its schema turns into what JSON cannot write, is a tool error that says so and the way out: nothing told, still taken, then another one taken', async () => {
    const served = await serveLoop({
      declaration: defineChannel({
        count: assignment({
          description: 'Count the lines.',
          input: z.object({ file: z.string() }),
          output: z.object({
            lines: z
              .string()
              .transform((digits) => (digits.length < 16 ? Number(digits) : BigInt(digits))),
          }),
        }),
      }),
    });
    const count = { kind: 'count', input: { file: 'a.txt' } };
    const { id, assignment: taken } = await holdAssignment(served, 1, {}, count);
    const toldBefore = besidesLoopCalls(served.told);

    const unwritable = await callTool(served, 2, 'return_count', {
      assignment: id,
      result: { lines: '9007199254740993' },
    });

    expect(unwritable).toEqual(
      toolError(LOOP_TEXT.unwritable(id, 'count', 'Do not know how to serialize a BigInt')),
    );
    expect(besidesLoopCalls(served.told)).toEqual(toldBefore);
    expect(served.server.assignments()).toEqual([taken]);
    expect(
      await callTool(served, 3, 'return_count', { assignment: id, result: { lines: '12' } }),
    ).toEqual(textResult(LOOP_TEXT.returned(id)));
    expect(settledTold(served.told)).toEqual([
      expect.objectContaining({ id, state: 'done', output: { lines: 12 } }),
    ]);
  });

  const NO_TEXT = '- assignment: Invalid input: expected string, received';

  it.each<{
    title: string;
    held: boolean;
    tool: string;
    args: (id: string) => unknown;
    said: (id: string) => string;
  }>([
    {
      title: 'nothing held, an id given',
      held: false,
      tool: 'return_check',
      args: () => checkResult('gone-1'),
      said: () => LOOP_TEXT.notYoursHoldingNone('gone-1'),
    },
    {
      title: 'nothing held, no id that reads',
      held: false,
      tool: 'return_check',
      args: () => checkResult(7),
      said: () => LOOP_TEXT.holdNone,
    },
    {
      title: 'an assignment held, `assignment` no text',
      held: true,
      tool: 'return_check',
      args: () => checkResult(7),
      said: () => LOOP_TEXT.misfit(`${NO_TEXT} number`),
    },
    {
      title: 'an assignment held, another id',
      held: true,
      tool: 'return_check',
      args: () => checkResult('gone-1'),
      said: (id) => LOOP_TEXT.notYours('gone-1', id, 'check'),
    },
    {
      title: "an assignment held, the other kind's tool",
      held: true,
      tool: 'return_grade',
      args: (id) => ({ assignment: id, result: 5 }),
      said: (id) => LOOP_TEXT.otherTool(id, 'check'),
    },
    {
      title: 'nothing held and a result that does not fit: the id is answered',
      held: false,
      tool: 'return_check',
      args: () => checkResult('gone-1', 'yes'),
      said: () => LOOP_TEXT.notYoursHoldingNone('gone-1'),
    },
    {
      title: 'another id and a result that does not fit: the id is answered',
      held: true,
      tool: 'return_check',
      args: () => checkResult('gone-1', 'yes'),
      said: (id) => LOOP_TEXT.notYours('gone-1', id, 'check'),
    },
    {
      title: "another id and the other kind's tool: the id is answered",
      held: true,
      tool: 'return_grade',
      args: () => ({ assignment: 'gone-1', result: 5 }),
      said: (id) => LOOP_TEXT.notYours('gone-1', id, 'check'),
    },
    {
      title: "the other kind's tool and a result that does not fit: the kind is answered",
      held: true,
      tool: 'return_grade',
      args: (id) => ({ assignment: id, result: 11 }),
      said: (id) => LOOP_TEXT.otherTool(id, 'check'),
    },
    {
      title: '`assignment` no text and a result that does not fit: the `assignment` line alone',
      held: true,
      tool: 'return_check',
      args: () => ({ result: { passed: 'yes' } }),
      said: () => LOOP_TEXT.misfit(`${NO_TEXT} undefined`),
    },
  ])('is refused, its checks in their order: $title', async ({ held, tool, args, said }) => {
    const served = await serveLoop();
    const id = held ? (await holdAssignment(served, 1)).id : 'none';
    const toldBefore = besidesLoopCalls(served.told);
    const openBefore = served.server.assignments();

    const answer = await callTool(served, 2, tool, args(id));

    expect(answer).toEqual(toolError(said(id)));
    expect(besidesLoopCalls(served.told)).toEqual(toldBefore);
    expect(served.server.assignments()).toEqual(openBefore);
  });

  /** A declaration whose `check` output is checked by what a test gives. */
  function questChecking(checked: () => Promise<boolean>) {
    return defineChannel({
      say: QUEST.say,
      check: assignment({
        description: 'Check a piece of code.',
        input: QUEST.check.input,
        output: z.object({ passed: z.boolean() }).refine(checked),
      }),
    });
  }

  it('given twice, both at their check when released: one is taken, the other finds nothing held', async () => {
    const held = gate();
    let entered = 0;
    const served = await serveLoop({
      declaration: questChecking(async () => {
        entered += 1;
        await held.wait();
        return true;
      }),
    });
    const { id } = await holdAssignment(served, 1);

    const calls = [2, 3].map((rpcId) =>
      rpc(served.base, toolCall(rpcId, 'return_check', checkResult(id))),
    );
    await eventually(() => expect(entered).toBe(2));
    held.release();
    const answers = await Promise.all(
      calls.map(async (call) => {
        const [event] = await readEvents(await call).rest();
        return (event as { result: unknown }).result;
      }),
    );

    expect(answers).toHaveLength(2);
    expect(answers).toContainEqual(textResult(LOOP_TEXT.returned(id)));
    expect(answers).toContainEqual(toolError(LOOP_TEXT.notYoursHoldingNone(id)));
    expect(settledTold(served.told)).toEqual([expect.objectContaining({ id, state: 'done' })]);
  });

  it('whose check throws: reported, the call answered an internal error, the assignment still taken', async () => {
    const broken = new Error('the schema broke');
    const served = await serveLoop({
      declaration: questChecking(async () => {
        throw broken;
      }),
    });
    const { assignment, id } = await holdAssignment(served, 1);

    const response = await rpc(served.base, toolCall(2, 'return_check', checkResult(id)));

    expect(await readEvents(response).rest()).toEqual([
      { jsonrpc: '2.0', id: 2, error: { code: -32603, message: 'Internal error' } },
      END,
    ]);
    expect(served.failures).toEqual([broken]);
    expect(served.server.assignments()).toEqual([assignment]);
    expect(settledTold(served.told)).toEqual([]);
  });

  describe('written for an assignment that ended, arriving after the connection moved on', () => {
    const forEnded = {
      return_check: (id: string) => checkResult(id),
      fail_assignment: (id: string) => ({ assignment: id, reason: 'It cannot be done.' }),
    };

    /** A is held and cancelled, B waits in line; the first call after, a notice, is told of the cancellation. */
    async function movedOn() {
      const served = await serveLoop();
      const a = await holdAssignment(served, 1);
      const b = await queueCheck(served, 'b');
      served.server.cancel(a.id);
      const notice = await callTool(served, 2, 'say', { text: 'working on a' });
      expect(notice).toEqual(toolError(LOOP_TEXT.cancelled(a.id)));
      expect(toldOf(served.told, 'notice')).toEqual([]);
      return { served, a: a.id, b };
    }

    it.each(['return_check', 'fail_assignment'] as const)(
      'before the next is taken, by %s: nothing is held, nothing settled by it',
      async (tool) => {
        const { served, a, b } = await movedOn();

        const late = await callTool(served, 3, tool, forEnded[tool](a));
        const next = await callTool(served, 4, 'next_assignment');

        expect(late).toEqual(toolError(LOOP_TEXT.notYoursHoldingNone(a)));
        expect(assignmentIn(next).id).toBe(b.id);
        expect(settledTold(served.told)).toEqual([
          expect.objectContaining({ id: a, state: 'cancelled' }),
        ]);
      },
    );

    it.each(['return_check', 'fail_assignment'] as const)(
      'after the next is taken, by %s: the next stays taken, nothing settled by it, and a notice then carries the next one’s id',
      async (tool) => {
        const { served, a, b } = await movedOn();

        const next = await callTool(served, 3, 'next_assignment');
        const late = await callTool(served, 4, tool, forEnded[tool](a));
        await callTool(served, 5, 'say', { text: 'still on a' });

        expect(assignmentIn(next).id).toBe(b.id);
        expect(late).toEqual(toolError(LOOP_TEXT.notYours(a, b.id, 'check')));
        expect(served.server.assignments()).toEqual([
          expect.objectContaining({ id: b.id, state: 'taken' }),
        ]);
        expect(settledTold(served.told)).toEqual([
          expect.objectContaining({ id: a, state: 'cancelled' }),
        ]);
        expect(toldOf<ChannelCall>(served.told, 'notice')).toEqual([
          expect.objectContaining({ message: 'say', assignment: b.id }),
        ]);
      },
    );
  });
});

describe('the tool that says an assignment cannot be done', () => {
  it('is taken: the agent told so, the assignment settled failed with the reason and no output', async () => {
    const served = await serveLoop();
    const { id } = await holdAssignment(served, 1);
    served.setTime(5000);

    const answer = await callTool(served, 2, 'fail_assignment', {
      assignment: id,
      reason: 'The code is not there.',
    });

    expect(answer).toEqual(textResult(LOOP_TEXT.failed(id)));
    const settled = settledTold(served.told);
    expect(settled).toEqual([
      {
        id,
        connection: 'launch-1',
        message: 'check',
        input: { code: 'x', strict: false },
        state: 'failed',
        since: at(0),
        takenAt: at(0),
        settledAt: at(5000),
        reason: 'The code is not there.',
      },
    ]);
    expect(settled[0]).not.toHaveProperty('output');
    expect(isDeeplyFrozen(settled[0])).toBe(true);
    expect(served.server.assignments()).toEqual([]);
  });

  const NO_TEXT = '- assignment: Invalid input: expected string, received';

  it.each<{
    title: string;
    held: boolean;
    args: (id: string) => unknown;
    said: (id: string) => string;
  }>([
    {
      title: 'nothing held, an id given',
      held: false,
      args: () => ({ assignment: 'gone-1', reason: 'No.' }),
      said: () => LOOP_TEXT.notYoursHoldingNone('gone-1'),
    },
    {
      title: 'nothing held, no id',
      held: false,
      args: () => ({ reason: 'No.' }),
      said: () => LOOP_TEXT.holdNone,
    },
    {
      title: 'an assignment held, `assignment` no text',
      held: true,
      args: () => ({ assignment: 7, reason: 'No.' }),
      said: () => LOOP_TEXT.misfit(`${NO_TEXT} number`),
    },
    {
      title: 'an assignment held, another id',
      held: true,
      args: () => ({ assignment: 'gone-1', reason: 'No.' }),
      said: (id) => LOOP_TEXT.notYours('gone-1', id, 'check'),
    },
    {
      title: 'an empty reason',
      held: true,
      args: (id) => ({ assignment: id, reason: '' }),
      said: () => LOOP_TEXT.misfit('- reason: Too small: expected string to have >=1 characters'),
    },
    {
      title: 'no reason',
      held: true,
      args: (id) => ({ assignment: id }),
      said: () => LOOP_TEXT.misfit('- reason: Invalid input: expected string, received undefined'),
    },
    {
      title: 'a reason that is no text',
      held: true,
      args: (id) => ({ assignment: id, reason: 3 }),
      said: () => LOOP_TEXT.misfit('- reason: Invalid input: expected string, received number'),
    },
    {
      title: 'another id and an empty reason: the id is answered',
      held: true,
      args: () => ({ assignment: 'gone-1', reason: '' }),
      said: (id) => LOOP_TEXT.notYours('gone-1', id, 'check'),
    },
  ])('is refused, its checks in their order: $title', async ({ held, args, said }) => {
    const served = await serveLoop();
    const id = held ? (await holdAssignment(served, 1)).id : 'none';
    const toldBefore = besidesLoopCalls(served.told);
    const openBefore = served.server.assignments();

    const answer = await callTool(served, 2, 'fail_assignment', args(id));

    expect(answer).toEqual(toolError(said(id)));
    expect(besidesLoopCalls(served.told)).toEqual(toldBefore);
    expect(served.server.assignments()).toEqual(openBefore);
  });
});

describe('a call made within an assignment', () => {
  it('of a notice carries the id of the assignment held, and none once nothing is held', async () => {
    const served = await serveLoop();
    const { id } = await holdAssignment(served, 1);

    await callTool(served, 2, 'say', { text: 'within' });
    await callTool(served, 3, 'return_check', checkResult(id));
    await callTool(served, 4, 'say', { text: 'after' });
    await callTool(served, 5, 'say', { text: 'elsewhere' }, { token: OTHER_TOKEN });
    const [within, after, elsewhere] = toldOf<ChannelCall>(served.told, 'notice');

    expect(within).toEqual(expect.objectContaining({ input: { text: 'within' }, assignment: id }));
    expect(after).toEqual(expect.objectContaining({ input: { text: 'after' } }));
    expect(after).not.toHaveProperty('assignment');
    expect(elsewhere).not.toHaveProperty('assignment');
  });

  it('of a request carries it too, in the record told and in the pending list', async () => {
    const served = await serveLoop();
    const { id } = await holdAssignment(served, 1);

    await rpc(served.base, toolCall(2, 'ask', { question: 'Which file?' }));
    await eventually(() => expect(toldOf(served.told, 'requestOpened')).toHaveLength(1));
    const [opened] = toldOf<ChannelCall>(served.told, 'requestOpened');

    expect(opened).toEqual(expect.objectContaining({ message: 'ask', assignment: id }));
    expect(served.server.pending()).toEqual([opened]);
    expect(isDeeplyFrozen(opened)).toBe(true);
  });
});
