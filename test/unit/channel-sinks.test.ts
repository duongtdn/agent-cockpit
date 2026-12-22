import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { assignment, defineChannel } from '../../src/channel/index.ts';
import type { ChannelSinks } from '../../src/channel-server/index.ts';
import {
  closeServedChannels,
  END,
  gate,
  QUEST,
  readEvents,
  recordingSinks,
  resultEvent,
  rpc,
  type ServedChannel,
  serveChannel,
  type Told,
  textResult,
  toldOf,
  toolCall,
  toolError,
} from '../support/channel-client.ts';
import {
  assignmentIn,
  at,
  callTool,
  checkResult,
  handed,
  holdAssignment,
  isDeeplyFrozen,
  LOOP_TEXT,
  serveLoop,
  waitForWork,
} from '../support/channel-loop.ts';
import { eventually } from '../support/eventually.ts';

/**
 * The sinks and the failures: what a sink throws is reported and changes
 * nothing the agent reads; a failure after the stream began ends it.
 */

afterEach(closeServedChannels);

const failure = new Error('the sink broke');
const quiet: ChannelSinks = {
  notice: () => {},
  requestOpened: () => {},
  requestSettled: () => {},
  callRefused: () => {},
  assignmentQueued: () => {},
  assignmentTaken: () => {},
  assignmentSettled: () => {},
  presenceChanged: () => {},
  loopCalled: () => {},
};

/** Sinks that throw from the one named and record the requests opened. */
function sinksThrowingFrom(name: keyof ChannelSinks, opened: string[]): ChannelSinks {
  return {
    ...quiet,
    requestOpened: (call) => opened.push(call.id),
    [name]: (record: { id?: string }) => {
      if (name === 'requestOpened' && record.id !== undefined) opened.push(record.id);
      throw failure;
    },
  };
}

describe('a sink that throws', () => {
  it('when told a notice: reported, the notice still delivered', async () => {
    const { base, failures } = await serveChannel({ sinks: sinksThrowingFrom('notice', []) });

    const response = await rpc(base, toolCall(1, 'publishModel', { rooms: [] }));

    expect(await readEvents(response).rest()).toEqual([
      resultEvent(1, textResult('Delivered to the app.')),
      END,
    ]);
    expect(failures).toEqual([failure]);
  });

  it('when told a refusal: reported, the tool error unchanged', async () => {
    const { base, failures } = await serveChannel({ sinks: sinksThrowingFrom('callRefused', []) });

    const response = await rpc(base, toolCall(1, 'publishModel', { rooms: 'none' }));
    const [event] = await readEvents(response).rest();

    expect(event).toEqual(
      resultEvent(1, {
        isError: true,
        content: [
          { type: 'text', text: expect.stringMatching(/^The input does not fit:\n- rooms: /) },
        ],
      }),
    );
    expect(failures).toEqual([failure]);
  });

  it.each(['requestOpened', 'requestSettled'] as const)(
    'when told %s: reported, the request open and answered',
    async (name) => {
      const opened: string[] = [];
      const { base, failures, server } = await serveChannel({
        sinks: sinksThrowingFrom(name, opened),
      });
      const response = await rpc(base, toolCall(3, 'awaitReview', { summary: 's' }));
      await eventually(() => expect(opened).toHaveLength(1));

      await server.respond(opened[0] ?? '', { approved: true });

      expect(await readEvents(response).rest()).toEqual([
        resultEvent(3, textResult('{"approved":true,"note":""}')),
        END,
      ]);
      expect(failures).toEqual([failure]);
    },
  );
});

describe('a failure after the stream began', () => {
  it('ends the stream and is reported', async () => {
    const broken = new Error('no time today');
    const { base, failures } = await serveChannel({
      clock: () => {
        throw broken;
      },
    });

    const response = await rpc(base, toolCall(1, 'publishModel', { rooms: [] }));

    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(await readEvents(response).rest()).toEqual([END]);
    expect(failures).toEqual([broken]);
  });
});

describe('a sink of the assignment loop that throws', () => {
  it.each([
    'presenceChanged',
    'assignmentTaken',
    'assignmentQueued',
    'assignmentSettled',
    'loopCalled',
  ] as const)('when told %s: reported, and the loop goes on unchanged', async (name) => {
    const told: Told[] = [];
    const recording = recordingSinks(told);
    const throwing = {
      ...recording,
      [name]: (record: never) => {
        recording[name](record);
        throw failure;
      },
    };
    // What the helpers read as told is what these sinks recorded before they threw.
    const served = { ...(await serveLoop({ sinks: throwing })), told };

    const waiting = await waitForWork(served, 1);
    const taken = handed(await served.server.assign('launch-1', 'check', { code: 'a' }));
    const queued = handed(await served.server.assign('launch-1', 'check', { code: 'b' }));
    const [handedOver] = await waiting.events.rest();
    const returned = await callTool(served, 2, 'return_check', checkResult(taken.id));

    expect(assignmentIn((handedOver as { result: unknown }).result).id).toBe(taken.id);
    expect([taken.state, queued.state]).toEqual(['taken', 'queued']);
    expect(returned).toEqual(textResult(LOOP_TEXT.returned(taken.id)));
    expect(served.failures.length).toBeGreaterThan(0);
    expect(served.failures.every((cause) => cause === failure)).toBe(true);
    expect(told.filter(([sink]) => sink === name).length).toBe(served.failures.length);
  });
});

describe("the assignment loop's sinks, over a whole course", () => {
  it('are told each fact once, in order: a call of a tool of the loop first, then an assignment before the presence it changes, presence once per step and only when it changed, a new frozen record at each state', async () => {
    const served = await serveLoop();
    const working = (silentSince: number) => ({
      connection: 'launch-1',
      state: 'working',
      since: at(1000),
      silentSince: at(silentSince),
    });
    const waitingSince = (since: number) => ({
      connection: 'launch-1',
      state: 'waiting',
      since: at(since),
      meta: {},
    });

    await waitForWork(served, 1);
    served.setTime(1000);
    const a = handed(await served.server.assign('launch-1', 'check', { code: 'a' }));
    served.setTime(2000);
    const b = handed(await served.server.assign('launch-1', 'grade', { answer: 'b' }));
    served.setTime(3000);
    await callTool(served, 2, 'return_check', checkResult(a.id));
    served.setTime(4000);
    await callTool(served, 3, 'next_assignment');
    served.setTime(5000);
    await callTool(served, 4, 'fail_assignment', { assignment: b.id, reason: 'No answer.' });
    served.setTime(6000);
    await waitForWork(served, 5);

    const loopCalled = (tool: string, args: unknown, calledAt: number) => [
      'loopCalled',
      { connection: 'launch-1', tool, arguments: args, at: at(calledAt), meta: {} },
    ];
    const aBase = {
      id: a.id,
      connection: 'launch-1',
      message: 'check',
      input: { code: 'a', strict: false },
      since: at(1000),
      takenAt: at(1000),
    };
    const bBase = {
      id: b.id,
      connection: 'launch-1',
      message: 'grade',
      input: { answer: 'b' },
      since: at(2000),
    };
    expect(served.told).toEqual([
      loopCalled('next_assignment', {}, 0),
      ['presenceChanged', waitingSince(0)],
      ['assignmentTaken', { ...aBase, state: 'taken' }],
      ['presenceChanged', working(1000)],
      ['assignmentQueued', { ...bBase, state: 'queued', place: 1 }],
      loopCalled('return_check', checkResult(a.id), 3000),
      [
        'assignmentSettled',
        { ...aBase, state: 'done', settledAt: at(3000), output: { passed: true, notes: '' } },
      ],
      ['presenceChanged', working(3000)],
      loopCalled('next_assignment', {}, 4000),
      ['assignmentTaken', { ...bBase, state: 'taken', takenAt: at(4000) }],
      ['presenceChanged', working(4000)],
      loopCalled('fail_assignment', { assignment: b.id, reason: 'No answer.' }, 5000),
      [
        'assignmentSettled',
        {
          ...bBase,
          state: 'failed',
          takenAt: at(4000),
          settledAt: at(5000),
          reason: 'No answer.',
        },
      ],
      ['presenceChanged', working(5000)],
      loopCalled('next_assignment', {}, 6000),
      ['presenceChanged', waitingSince(6000)],
    ]);
    // Each state is a record of its own: what was told queued still says queued.
    expect(b).toEqual({ ...bBase, state: 'queued', place: 1 });
    expect(Object.isFrozen(b)).toBe(true);
  });
});

describe('a call of a tool of the loop', () => {
  /** The call's `_meta`, as the agent sends its own id of the call. */
  const META = { 'claudecode/toolUseId': 'toolu_the_call' };
  const NOT_HELD = '11111111-1111-4111-8111-111111111111';

  /** The calls of the loop's tools told, in order. */
  const loopCalls = (served: ServedChannel) => toldOf<unknown>(served.told, 'loopCalled');

  interface LoopCallRow {
    readonly title: string;
    /** Brings the connection to where the call meets it; gives the id of the assignment it holds, if any. */
    readonly before: (served: ServedChannel) => Promise<string>;
    readonly tool: string;
    readonly args: (id: string) => Record<string, unknown>;
    /** What the agent reads; none for a call that is held open. */
    readonly answer?: (id: string) => unknown;
  }

  const holding = async (served: ServedChannel) => (await holdAssignment(served, 1)).id;

  it.each<LoopCallRow>([
    {
      title: 'the waiting call, held',
      before: async () => '',
      tool: 'next_assignment',
      args: () => ({}),
    },
    {
      title: 'the waiting call, refused while an assignment is held',
      before: holding,
      tool: 'next_assignment',
      args: () => ({}),
      answer: (id) => toolError(LOOP_TEXT.holds(id, 'check')),
    },
    {
      title: 'the waiting call, refused while another waits',
      before: async (served) => {
        await waitForWork(served, 1);
        return '';
      },
      tool: 'next_assignment',
      args: () => ({}),
      answer: () => toolError(LOOP_TEXT.oneAtATime),
    },
    {
      title: 'a result taken: the arguments as sent, no default filled',
      before: holding,
      tool: 'return_check',
      args: (id) => checkResult(id),
      answer: (id) => textResult(LOOP_TEXT.returned(id)),
    },
    {
      title: 'a result that does not fit',
      before: holding,
      tool: 'return_check',
      args: (id) => checkResult(id, 'yes'),
      answer: () =>
        toolError(
          LOOP_TEXT.misfit('- result.passed: Invalid input: expected boolean, received string'),
        ),
    },
    {
      title: 'a result that names another id',
      before: holding,
      tool: 'return_check',
      args: () => checkResult(NOT_HELD),
      answer: (id) => toolError(LOOP_TEXT.notYours(NOT_HELD, id, 'check')),
    },
    {
      title: 'a failure taken',
      before: holding,
      tool: 'fail_assignment',
      args: (id) => ({ assignment: id, reason: 'No.' }),
      answer: (id) => textResult(LOOP_TEXT.failed(id)),
    },
    {
      title:
        'a result answered with the news that its assignment was cancelled, which is no refusal',
      before: async (served) => {
        const id = await holding(served);
        served.server.cancel(id);
        return id;
      },
      tool: 'return_check',
      args: (id) => checkResult(id),
      answer: (id) => toolError(LOOP_TEXT.cancelled(id)),
    },
  ])('that reached its step is told once, whatever came of it: $title', async (row) => {
    const served = await serveLoop();
    const id = await row.before(served);
    const callsBefore = loopCalls(served).length;
    const toldBefore = served.told.length;
    served.setTime(7000);

    if (row.answer === undefined) {
      await waitForWork(served, 9, { meta: META });
    } else {
      expect(await callTool(served, 9, row.tool, row.args(id), { meta: META })).toEqual(
        row.answer(id),
      );
    }

    const calls = loopCalls(served).slice(callsBefore);
    expect(calls).toEqual([
      {
        connection: 'launch-1',
        tool: row.tool,
        arguments: row.args(id),
        at: at(7000),
        meta: META,
      },
    ]);
    expect(isDeeplyFrozen(calls[0])).toBe(true);
    // Told at the top of the step: before whatever the same step tells.
    expect(served.told[toldBefore]?.[0]).toBe('loopCalled');
    expect(toldOf<unknown>(served.told, 'callRefused')).toEqual([]);
  });

  /** A declaration whose `check` result is checked by what a test gives. */
  function questCheckingResult(checked: () => Promise<boolean>) {
    return defineChannel({
      check: assignment({
        description: 'Check a piece of code.',
        input: QUEST.check.input,
        output: z.object({ passed: z.boolean() }).refine(checked),
      }),
    });
  }

  it('whose check threw is not told: the agent got no tool result for it', async () => {
    const broken = new Error('the schema broke');
    const served = await serveLoop({
      declaration: questCheckingResult(async () => {
        throw broken;
      }),
    });
    const id = await holding(served);
    const callsBefore = loopCalls(served).length;

    const response = await rpc(served.base, toolCall(2, 'return_check', checkResult(id)));

    expect(await readEvents(response).rest()).toEqual([
      { jsonrpc: '2.0', id: 2, error: { code: -32603, message: expect.any(String) } },
      END,
    ]);
    expect(served.failures).toEqual([broken]);
    expect(loopCalls(served)).toHaveLength(callsBefore);
    // The waiting call before it reached its step: the sink is there to be told.
    expect(callsBefore).toBe(1);
  });

  it.each<{ title: string; close: (served: ServedChannel) => void }>([
    {
      title: 'its connection closed',
      close: (served) => served.server.closeConnection('launch-1'),
    },
    { title: 'the runtime closed', close: (served) => served.server.close() },
  ])('dropped at its step is not told: $title while its check was awaited', async ({ close }) => {
    const held = gate();
    const served = await serveLoop({
      declaration: questCheckingResult(async () => {
        await held.wait();
        return true;
      }),
    });
    const id = await holding(served);
    const callsBefore = loopCalls(served).length;

    const response = await rpc(served.base, toolCall(2, 'return_check', checkResult(id)));
    await held.entered;
    close(served);
    held.release();

    expect(await readEvents(response).rest()).toEqual([END]);
    expect(loopCalls(served)).toHaveLength(callsBefore);
    expect(callsBefore).toBe(1);
  });
});
