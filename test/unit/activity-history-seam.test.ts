import fc from 'fast-check';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type Activity, createActivity } from '../../src/server/activity/activity.ts';
import { createActivityHistory } from '../../src/server/activity/history.ts';
import { ACTIVITY_RECORD_WAIT_MS } from '../../src/server/activity/order.ts';
import { ACTIVITY_BUFFER_BYTES } from '../../src/server/activity/stream.ts';
import type { Asks } from '../../src/server/asks/asks.ts';
import type { AskContent, DriverEvent, RecordEntry } from '../../src/server/driver.ts';
import type { ChannelRecord } from '../../src/server/sessions/session-channels.ts';
import type { LiveActivityEvent } from '../../src/shared/activity.ts';
import { callKindOf } from '../../src/shared/channel-shape.ts';
import type { HistoryEntry } from '../../src/shared/session.ts';
import type { ActivityServerMessage } from '../../src/shared/wire.ts';
import { boundReleased, historyThrough, sameAsLive } from '../support/activity-events.ts';
import { QUEST } from '../support/channel-client.ts';
import { checkGenerated, GENERATED_TESTS, timeoutOf } from '../support/generated-tests.ts';
import { recordOf, recordsOf } from '../support/record-readings.ts';
import { createTestAsks } from '../support/sessions-doubles.ts';

/**
 * The seam between history and the live stream, generated: a key's entries
 * told live as the driver tells them (the hooks' facts before their entry,
 * the record's at it, some let out by the bound, asks and withdrawals
 * among them, events large enough to turn the buffer over, calls of the
 * app's channel told live by the channel's own record), and the same
 * entries read as history. For every cursor the stream gave that history
 * takes, history through it then the live events after it are the key's
 * whole line, each event once. A cursor of an event the bound let out is
 * the documented seam, and is not checked.
 *
 * What it tries is said in `test/support/generated-tests.ts`: a fixed seed,
 * unless its variables name another. A failure prints the shrunk case and
 * the command that replays it.
 */

const KEY = 'chapter-1';
const C = 'c1';
const TASK_TYPE = 'general-purpose';
/** The name of the channel's MCP server, as the agent's tools carry it. */
const SERVER = 'house';
/** The launch's connection to the channel. */
const CONNECTION = 'conn-1';
/** The tools of the assignment loop the generated agent calls, each with what it sends. */
const LOOP_CALLS = {
  next_assignment: {},
  return_check: { assignment: 'a-1', result: { passed: true } },
  fail_assignment: { assignment: 'a-1', reason: 'The file is missing.' },
} as const;
/** The messages a call answered with the loop's news was a call of, each with what it sent. */
const MESSAGE_CALLS = {
  say: { kind: 'notice', sent: { text: 'Checked.' } },
  ask: { kind: 'request', sent: { question: 'Which file?' } },
} as const;
const LIST: AskContent = {
  kind: 'permission',
  tool: 'Bash',
  input: { command: 'ls', description: 'List the folder' },
  description: 'List the folder',
};

/** One thing the generated agent does. */
type Step =
  | { readonly do: 'prompt' }
  | { readonly do: 'text'; readonly big: boolean }
  | { readonly do: 'call' }
  | { readonly do: 'loop-call'; readonly tool: keyof typeof LOOP_CALLS }
  | {
      readonly do: 'call-answered-with-news';
      readonly message: keyof typeof MESSAGE_CALLS;
      readonly ended: 'cancelled' | 'lost';
    }
  | { readonly do: 'call-ends'; readonly how: 'done' | 'agent' | 'denied' }
  | { readonly do: 'turn-ends' }
  | { readonly do: 'compaction' }
  | { readonly do: 'ask' }
  | { readonly do: 'withdrawal' }
  | { readonly do: 'move'; readonly by: 'launch' | 'clear' };

const step: fc.Arbitrary<Step> = fc.oneof(
  { arbitrary: fc.constant({ do: 'prompt' } as const), weight: 2 },
  { arbitrary: fc.boolean().map((big) => ({ do: 'text', big }) as const), weight: 4 },
  { arbitrary: fc.constant({ do: 'call' } as const), weight: 3 },
  {
    arbitrary: fc
      .constantFrom(...(Object.keys(LOOP_CALLS) as (keyof typeof LOOP_CALLS)[]))
      .map((tool) => ({ do: 'loop-call', tool }) as const),
    weight: 2,
  },
  {
    arbitrary: fc
      .record({
        message: fc.constantFrom(...(Object.keys(MESSAGE_CALLS) as (keyof typeof MESSAGE_CALLS)[])),
        ended: fc.constantFrom('cancelled', 'lost'),
      })
      .map((drawn) => ({ do: 'call-answered-with-news', ...drawn }) as const),
    weight: 1,
  },
  {
    arbitrary: fc
      .constantFrom('done', 'agent', 'denied')
      .map((how) => ({ do: 'call-ends', how }) as const),
    weight: 3,
  },
  { arbitrary: fc.constant({ do: 'turn-ends' } as const), weight: 2 },
  { arbitrary: fc.constant({ do: 'compaction' } as const), weight: 1 },
  { arbitrary: fc.constant({ do: 'ask' } as const), weight: 1 },
  { arbitrary: fc.constant({ do: 'withdrawal' } as const), weight: 1 },
  {
    arbitrary: fc.constantFrom('launch', 'clear').map((by) => ({ do: 'move', by }) as const),
    weight: 1,
  },
);

let asks: Asks;
let activity: Activity;

beforeEach(() => {
  vi.useFakeTimers({
    now: Date.parse('2026-12-03T10:00:00.000Z'),
    toFake: ['setTimeout', 'clearTimeout', 'Date'],
  });
});

afterEach(() => {
  activity?.close();
  asks?.close();
  vi.useRealTimers();
});

/** Plays the steps: live into a fresh activity, and into a record history reads. */
function play(steps: readonly Step[], late: readonly boolean[]) {
  asks = createTestAsks();
  const conversations = [C];
  const current = () => conversations.at(-1) as string;
  const started: HistoryEntry[] = [];
  const channelListeners = new Set<(record: ChannelRecord) => void>();
  activity = createActivity({
    session: () => undefined,
    conversationOf: current,
    asks,
    channel: {
      records(listener) {
        channelListeners.add(listener);
        return () => void channelListeners.delete(listener);
      },
      snapshot: () => ({ pending: [] }),
    },
  });
  const records: Record<string, ReturnType<typeof recordOf>> = { [C]: recordOf([]) };
  let record = records[C] as ReturnType<typeof recordOf>;
  const live: LiveActivityEvent[] = [];
  activity.follow(KEY, (event) => live.push(event));
  activity.told(KEY, [
    { type: 'conversation', conversationId: C },
    { type: 'record-begun', conversation: C, from: 0 },
  ]);
  let offset = 0;
  let turn: string | undefined;
  let count = 0;
  const open: string[] = [];
  const asked: string[] = [];
  let lateAt = 0;

  /** An entry of the record: the hooks' facts heard first (the bound passing when late), then the entry. */
  const entry = (
    hooks: readonly DriverEvent[],
    anchor: DriverEvent | undefined,
    history: readonly DriverEvent[],
    ofRecord: readonly DriverEvent[] = [],
    ofChannel?: ChannelRecord,
  ) => {
    const from = offset;
    const to = offset + 50;
    offset = to;
    const span = { conversation: current(), from, to };
    activity.told(KEY, hooks);
    // The call reaches the channel after its hook and before the agent records it.
    if (ofChannel !== undefined) for (const tell of [...channelListeners]) tell(ofChannel);
    if (hooks.length > 0 && late[lateAt++ % late.length] === true) {
      vi.advanceTimersByTime(ACTIVITY_RECORD_WAIT_MS);
    }
    record.append({
      from,
      to,
      at: new Date().toISOString(),
      facts: [...history, ...ofRecord],
    } as RecordEntry);
    const told = ofRecord.map((fact) => ({ ...fact, span }) as DriverEvent);
    activity.told(KEY, anchor === undefined ? told : [...told, { ...anchor, span } as DriverEvent]);
  };

  /**
   * A call of a tool of the channel's server in a turn: its hook, the
   * channel's record of it (the live event's source), and its entry, which
   * holds what history reads (`channel-called`). It stays open for a later end.
   */
  const channelCall = (
    tool: string,
    sent: unknown,
    recordOfCall: (ref: string) => ChannelRecord,
  ) => {
    if (turn === undefined) return;
    const ref = `t${count}`;
    open.push(ref);
    const startedFact: DriverEvent = {
      type: 'call-started',
      ref,
      tool: `mcp__${SERVER}__${tool}`,
      summary: '',
    };
    entry(
      [startedFact],
      { type: 'recorded', anchor: { call: ref } },
      [startedFact, { type: 'channel-called', ref, message: tool, input: sent }],
      [],
      recordOfCall(ref),
    );
  };

  for (const each of steps) {
    count += 1;
    switch (each.do) {
      case 'loop-call': {
        const sent = LOOP_CALLS[each.tool];
        channelCall(each.tool, sent, (ref) => ({
          type: 'loop',
          key: KEY,
          ref,
          connection: CONNECTION,
          tool: each.tool,
          arguments: sent,
          at: new Date().toISOString(),
          meta: {},
        }));
        break;
      }
      case 'call-answered-with-news': {
        const { kind, sent } = MESSAGE_CALLS[each.message];
        channelCall(each.message, sent, (ref) => ({
          type: 'refused',
          key: KEY,
          ref,
          connection: CONNECTION,
          message: each.message,
          kind,
          arguments: sent,
          issues: [],
          ended: { assignment: 'a-1', state: each.ended },
          at: new Date().toISOString(),
          meta: {},
        }));
        break;
      }
      case 'prompt': {
        turn = `p${count}`;
        open.length = 0;
        const fact: DriverEvent = { type: 'prompt-taken', prompt: `ask ${count}`, turn };
        entry([fact], { type: 'recorded', anchor: { prompt: turn } }, [fact]);
        break;
      }
      case 'text': {
        const text = each.big
          ? `${count}`.padEnd(Math.floor(ACTIVITY_BUFFER_BYTES / 4), 'x')
          : `text ${count}`;
        entry(
          [],
          undefined,
          [],
          [{ type: 'message', text, ...(turn === undefined ? {} : { turn }) }],
        );
        break;
      }
      case 'call': {
        if (turn === undefined) break;
        const ref = `t${count}`;
        open.push(ref);
        const fact: DriverEvent = {
          type: 'call-started',
          ref,
          tool: 'Bash',
          summary: `Run ${ref}`,
        };
        entry([fact], { type: 'recorded', anchor: { call: ref } }, [fact]);
        break;
      }
      case 'call-ends': {
        const ref = open.shift();
        if (ref === undefined) break;
        const ended: DriverEvent = { type: 'call-ended', ref, outcome: 'done' };
        const anchor: DriverEvent = { type: 'recorded', anchor: { result: ref } };
        if (each.how === 'done') entry([ended], anchor, [ended]);
        else if (each.how === 'agent') {
          const task: DriverEvent = {
            type: 'task-started',
            task: { id: `a${count}`, type: TASK_TYPE },
            ref,
          };
          entry([task, ended], anchor, [task, ended]);
        } else {
          entry([{ type: 'batch-ended', calls: [{ ref, response: 'No.' }] }], anchor, [
            { type: 'call-ended', ref, outcome: 'failed', error: 'No.' },
          ]);
        }
        break;
      }
      case 'turn-ends': {
        if (turn === undefined) break;
        turn = undefined;
        open.length = 0;
        entry([{ type: 'turn-ended' }], { type: 'recorded', anchor: { turnEnd: true } }, [
          { type: 'turn-ended' },
        ]);
        break;
      }
      case 'compaction': {
        if (turn !== undefined) break;
        const fact: DriverEvent = { type: 'compaction-ended', done: { trigger: 'manual' } };
        entry([fact], { type: 'recorded', anchor: { compaction: true } }, [fact]);
        break;
      }
      case 'ask': {
        const pending = asked.pop();
        if (pending === undefined)
          asked.push(asks.open(KEY, LIST, { answerable: 'app', handOff: () => 'written' }).id);
        else asks.settle(pending, 'terminal');
        break;
      }
      case 'move': {
        // A launch in a new conversation (its note naming the one left) or the agent's own, between turns.
        if (turn !== undefined) break;
        const left = current();
        const to = `m${count}`;
        conversations.push(to);
        record = recordOf([]);
        records[to] = record;
        offset = 0;
        if (each.by === 'launch') {
          const when = new Date().toISOString();
          activity.gone(KEY);
          started.push({
            operation: 'run',
            jobId: 'say',
            args: {},
            at: when,
            action: 'started',
            reason: 'fresh',
            conversationId: to,
          });
          activity.beginning(KEY, to, { left, reason: 'fresh', at: when });
        }
        activity.told(KEY, [
          { type: 'conversation', conversationId: to },
          { type: 'record-begun', conversation: to, from: 0 },
        ]);
        break;
      }
      case 'withdrawal': {
        // A prompt is withdrawn before the agent records it; between turns only, as a person types one.
        if (turn !== undefined) break;
        activity.told(KEY, [
          { type: 'prompt-taken', prompt: `withdrawn ${count}`, turn: `w${count}` },
        ]);
        activity.withdrawn(KEY);
        break;
      }
    }
  }
  return { records, live, conversations, started };
}

it(
  'history through every live cursor, then the live events after it, is the whole line, each event once',
  async () => {
    await checkGenerated(
      GENERATED_TESTS.historySeam,
      fc.asyncProperty(
        fc.array(step, { minLength: 1, maxLength: 30 }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
        async (steps, late) => {
          const { records, live, conversations, started } = play(steps, late);
          const reads = recordsOf(records);
          const history = createActivityHistory({
            records: {
              get: () => ({
                conversationId: conversations.at(-1) as string,
                earlierConversations: conversations.slice(0, -1),
                history: started,
                directory: '.',
              }),
            },
            sessions: { session: () => ({}), conversationOf: () => conversations.at(-1) },
            appTurnsOf: () => new Set(),
            channelKind: (message) => callKindOf(QUEST, message),
            activity,
            readRecord: reads.readRecord,
          });
          const reader = { history };
          const whole = await historyThrough(reader, KEY);
          const [liveAll, historyAll] = sameAsLive(live, whole);
          expect(liveAll).toEqual(historyAll);

          const opened: ActivityServerMessage[] = [];
          activity.connect(KEY, undefined, (message) => opened.push(message));
          activity.connect(KEY, 'another-process.1', (message) => opened.push(message));
          const extra = opened.flatMap((message) =>
            message.type === 'activity-opened'
              ? [message.snapshot.cursor]
              : message.event.type === 'gap'
                ? [message.event.cursor]
                : [],
          );
          const seam = boundReleased(live, (cursor) => activity.placeBefore(KEY, cursor)?.by);
          const placeOf = (cursor: string) => Number(cursor.slice(cursor.lastIndexOf('.') + 1));
          for (const cursor of [...live.map((event) => event.cursor), ...extra]) {
            if (seam.has(cursor)) continue;
            let page: readonly Readonly<Record<string, unknown>>[];
            try {
              page = await historyThrough(reader, KEY, cursor);
            } catch (error) {
              // A cursor of an event the buffer let go names no place a page can end through.
              if ((error as { code?: string }).code === 'unknown-id') continue;
              throw error;
            }
            const after = live.filter((event) => placeOf(event.cursor) > placeOf(cursor));
            const [liveAfter] = sameAsLive(after, whole);
            const [, through] = sameAsLive([], page);
            expect({ cursor, joined: [...through, ...liveAfter] }).toEqual({
              cursor,
              joined: historyAll,
            });
          }
          activity.close();
          asks.close();
        },
      ),
    );
  },
  timeoutOf(GENERATED_TESTS.historySeam),
);
