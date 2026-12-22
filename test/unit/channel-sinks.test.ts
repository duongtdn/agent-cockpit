import { afterEach, describe, expect, it } from 'vitest';
import type { ChannelSinks } from '../../src/channel-server/index.ts';
import {
  closeServedChannels,
  END,
  readEvents,
  recordingSinks,
  resultEvent,
  rpc,
  serveChannel,
  type Told,
  textResult,
  toolCall,
} from '../support/channel-client.ts';
import {
  assignmentIn,
  at,
  callTool,
  checkResult,
  handed,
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
  it.each(['presenceChanged', 'assignmentTaken', 'assignmentQueued', 'assignmentSettled'] as const)(
    'when told %s: reported, and the loop goes on unchanged',
    async (name) => {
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
    },
  );
});

describe("the assignment loop's sinks, over a whole course", () => {
  it('are told each fact once, in order: an assignment before the presence it changes, presence once per step and only when it changed, a new frozen record at each state', async () => {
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
      ['presenceChanged', waitingSince(0)],
      ['assignmentTaken', { ...aBase, state: 'taken' }],
      ['presenceChanged', working(1000)],
      ['assignmentQueued', { ...bBase, state: 'queued' }],
      [
        'assignmentSettled',
        { ...aBase, state: 'done', settledAt: at(3000), output: { passed: true, notes: '' } },
      ],
      ['presenceChanged', working(3000)],
      ['assignmentTaken', { ...bBase, state: 'taken', takenAt: at(4000) }],
      ['presenceChanged', working(4000)],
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
      ['presenceChanged', waitingSince(6000)],
    ]);
    // Each state is a record of its own: what was told queued still says queued.
    expect(b).toEqual({ ...bBase, state: 'queued' });
    expect(Object.isFrozen(b)).toBe(true);
  });
});
