import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityFact } from '../../src/server/activity/mapping.ts';
import { createActivityMapping } from '../../src/server/activity/mapping.ts';
import {
  ACTIVITY_RECORD_WAIT_MS,
  type ActivityOrder,
  createActivityOrder,
  type HeardFact,
} from '../../src/server/activity/order.ts';
import type { RecordAnchor, RecordSpan } from '../../src/server/driver.ts';

/**
 * The order an app sees a key's activity in: the facts the hooks tell held
 * until the agent's record reaches them, every fact let out with the time
 * it was heard.
 */

const T0 = Date.parse('2026-12-03T10:00:00.000Z');
const KEY = 'chapter-1';
const OTHER = 'chapter-2';

/** The time so many milliseconds after the first. */
function at(milliseconds: number): string {
  return new Date(T0 + milliseconds).toISOString();
}

let order: ActivityOrder;
let out: { key: string; heard: HeardFact }[];

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  out = [];
  order = createActivityOrder({
    clock: () => new Date(),
    release: (key, heard) => {
      for (const each of heard) out.push({ key, heard: each });
    },
  });
});

afterEach(() => {
  order.close();
  vi.useRealTimers();
});

/** The facts of the key let out since the last look, each as it was heard. */
function letOut(key = KEY): ActivityFact[] {
  const facts = out.filter((each) => each.key === key).map((each) => each.heard.fact);
  out = out.filter((each) => each.key !== key);
  return facts;
}

/** Hears a fact of the key now, and gives what that let out. */
function hear(fact: ActivityFact, key = KEY): ActivityFact[] {
  order.hear(key, fact);
  return letOut(key);
}

const promptTaken = (turn?: string): ActivityFact => ({
  type: 'prompt-taken',
  prompt: 'Go',
  ...(turn === undefined ? {} : { turn }),
});
const started = (ref: string): ActivityFact => ({
  type: 'call-started',
  ref,
  tool: 'Bash',
  summary: `Run ${ref}`,
});
const message = (text: string): ActivityFact => ({
  type: 'message',
  text,
  recordedAt: at(0),
  turn: 'p1',
});
const recorded = (anchor: RecordAnchor, span?: RecordSpan): ActivityFact => ({
  type: 'recorded',
  anchor,
  ...(span === undefined ? {} : { span }),
});
const ask: ActivityFact = {
  type: 'ask-opened',
  ask: {
    id: 'ask-1',
    key: KEY,
    at: at(0),
    by: 'agent',
    answeredIn: 'app',
    content: { kind: 'plan', plan: 'Plan.' },
  } as never,
};
const channelRecord: ActivityFact = {
  type: 'channel-record',
  record: {
    type: 'refused',
    key: KEY,
    message: 'publishModel',
    kind: 'notice',
    arguments: {},
    reason: 'no',
  } as never,
};

describe('a fact the hooks tell, held until the record reaches it', () => {
  it('a prompt is held until its entry is recorded, and let out with the time it was heard', () => {
    expect(hear(promptTaken('p1'))).toEqual([]);
    vi.advanceTimersByTime(300);
    order.hear(KEY, recorded({ prompt: 'p1' }));

    const heard = out.map((each) => each.heard);
    expect(letOut()).toEqual([promptTaken('p1'), recorded({ prompt: 'p1' })]);
    expect(heard[0]?.at).toBe(at(0));
    const mapping = createActivityMapping({
      key: KEY,
      conversation: 'c1',
      sourceOf: () => 'terminal',
    });
    expect(mapping(heard[0]?.fact as ActivityFact, heard[0]?.at as string)[0]?.at).toBe(at(0));
  });

  it("a call's start is held; the reply's text read before its entry passes at once; the entry lets the start out", () => {
    expect(hear(started('t1'))).toEqual([]);
    expect(hear(message('A'))).toEqual([message('A')]);
    expect(hear(recorded({ call: 't1' }))).toEqual([started('t1'), recorded({ call: 't1' })]);
  });

  it.each<ActivityFact>([
    { type: 'turn-ended' },
    { type: 'turn-failed', error: { kind: 'server', message: 'Down.' } },
  ])("the turn's end %j is held; the last text passes; the end's entry lets it out", (end) => {
    expect(hear(end)).toEqual([]);
    expect(hear(message('Last.'))).toEqual([message('Last.')]);
    expect(hear(recorded({ turnEnd: true }))).toEqual([end, recorded({ turnEnd: true })]);
  });

  it("one end's entry lets out the oldest turn end held, only", () => {
    expect(hear({ type: 'turn-ended' })).toEqual([]);
    expect(hear({ type: 'turn-ended', lastMessage: 'Second.' })).toEqual([]);
    expect(hear(recorded({ turnEnd: true }))).toEqual([
      { type: 'turn-ended' },
      recorded({ turnEnd: true }),
    ]);
    expect(hear(recorded({ turnEnd: true }))).toEqual([
      { type: 'turn-ended', lastMessage: 'Second.' },
      recorded({ turnEnd: true }),
    ]);
  });

  it('an entry recorded before its fact is heard: the fact passes at once; the turn let out, the entry is forgotten', () => {
    expect(hear(recorded({ call: 't1' }))).toEqual([recorded({ call: 't1' })]);
    expect(hear(started('t1'))).toEqual([started('t1')]);
    expect(hear(recorded({ call: 't2' }))).toEqual([recorded({ call: 't2' })]);
    expect(hear(recorded({ turnEnd: true }))).toEqual([recorded({ turnEnd: true })]);
    expect(hear({ type: 'turn-ended' })).toEqual([{ type: 'turn-ended' }]);
    expect(hear(started('t2'))).toEqual([]);
  });

  it("what is not the record's waits behind a held fact, in the order heard; the record's passes; the release lets out up to the next held one", () => {
    const withdrawn: ActivityFact = { type: 'prompt-withdrawn' };
    const interrupted: ActivityFact = { type: 'interrupted', at: at(0), turn: 'p1' };
    // A fact no entry is awaited for: a call's end now waits for its result.
    const listed: ActivityFact = { type: 'tasks', running: [] };

    expect(hear(started('t1'))).toEqual([]);
    expect(hear(listed)).toEqual([]);
    expect(hear(ask)).toEqual([]);
    expect(hear(message('A'))).toEqual([message('A')]);
    expect(hear(channelRecord)).toEqual([]);
    expect(hear(interrupted)).toEqual([interrupted]);
    expect(hear(recorded({ call: 't9' }))).toEqual([recorded({ call: 't9' })]);
    expect(hear(started('t2'))).toEqual([]);
    expect(hear(withdrawn)).toEqual([]);
    expect(hear(recorded({ call: 't1' }))).toEqual([
      started('t1'),
      listed,
      ask,
      channelRecord,
      recorded({ call: 't1' }),
    ]);
    expect(hear(recorded({ call: 't2' }))).toEqual([
      started('t2'),
      withdrawn,
      recorded({ call: 't2' }),
    ]);
  });

  it('two calls of one reply: each held until its own entry, the second behind the first', () => {
    expect(hear(started('a'))).toEqual([]);
    expect(hear(started('b'))).toEqual([]);
    expect(hear(recorded({ call: 'a' }))).toEqual([started('a'), recorded({ call: 'a' })]);
    expect(hear(recorded({ call: 'b' }))).toEqual([started('b'), recorded({ call: 'b' })]);
  });

  it('the second call recorded first waits for the first, then passes with it', () => {
    expect(hear(started('a'))).toEqual([]);
    expect(hear(started('b'))).toEqual([]);
    expect(hear(recorded({ call: 'b' }))).toEqual([recorded({ call: 'b' })]);
    expect(hear(recorded({ call: 'a' }))).toEqual([
      started('a'),
      started('b'),
      recorded({ call: 'a' }),
    ]);
  });
});

describe('what lets a held fact out without its entry', () => {
  it('the withdrawal of the prompt, never recorded: the prompt, then the withdrawal', () => {
    expect(hear(promptTaken('p1'))).toEqual([]);
    expect(hear({ type: 'prompt-withdrawn' })).toEqual([
      promptTaken('p1'),
      { type: 'prompt-withdrawn' },
    ]);
  });

  it("the agent saying it ends lets nothing out: the turn's last text, read after it, comes before the turn's end", () => {
    hear(promptTaken('p1'));
    hear(recorded({ prompt: 'p1' }));
    hear({ type: 'turn-ended' });

    expect(hear({ type: 'ending', reason: 'agent-exit' })).toEqual([]);
    expect(hear(message('Done.'))).toEqual([message('Done.')]);
    expect(hear(recorded({ turnEnd: true }))).toEqual([
      { type: 'turn-ended' },
      { type: 'ending', reason: 'agent-exit' },
      recorded({ turnEnd: true }),
    ]);
  });

  it('the session gone after the agent said it ends: every held fact and every one waiting, in the order heard', () => {
    hear(promptTaken('p1'));
    hear(started('t1'));
    hear(ask);
    hear({ type: 'turn-ended' });
    hear({ type: 'ending', reason: 'agent-exit' });
    order.gone(KEY);

    expect(letOut()).toEqual([
      promptTaken('p1'),
      started('t1'),
      ask,
      { type: 'turn-ended' },
      { type: 'ending', reason: 'agent-exit' },
    ]);
  });

  it('the session gone: every held fact and every one waiting, in the order heard', () => {
    hear(started('t1'));
    hear(ask);
    order.gone(KEY);

    expect(letOut()).toEqual([started('t1'), ask]);
    vi.advanceTimersByTime(ACTIVITY_RECORD_WAIT_MS);
    expect(letOut()).toEqual([]);
  });

  it('the bound: held until it passes, then let out with those waiting, each with the time it was heard', () => {
    hear(started('t1'));
    vi.advanceTimersByTime(100);
    hear(ask);
    vi.advanceTimersByTime(ACTIVITY_RECORD_WAIT_MS - 101);
    expect(letOut()).toEqual([]);

    vi.advanceTimersByTime(1);
    const heard = out.map((each) => each.heard);
    expect(heard).toEqual([
      { fact: started('t1'), at: at(0) },
      { fact: ask, at: at(100) },
    ]);
  });

  it('a fact its entry let out is not let out again when the bound passes', () => {
    hear(started('t1'));
    expect(hear(recorded({ call: 't1' }))).toEqual([started('t1'), recorded({ call: 't1' })]);
    vi.advanceTimersByTime(ACTIVITY_RECORD_WAIT_MS * 2);
    expect(letOut()).toEqual([]);
  });

  it('the entry read after the bound let its fact out lets nothing out again', () => {
    hear(started('t1'));
    vi.advanceTimersByTime(ACTIVITY_RECORD_WAIT_MS);
    expect(letOut()).toEqual([started('t1')]);
    expect(hear(recorded({ call: 't1' }))).toEqual([recorded({ call: 't1' })]);
  });

  it('a fact that names no entry is never held', () => {
    expect(hear(promptTaken())).toEqual([promptTaken()]);
  });

  it("a background task's call is never held: its entry is in the task's own record", () => {
    const tasks: ActivityFact = {
      ...started('t1'),
      task: { id: 'a1', type: 'general-purpose' },
    } as ActivityFact;
    expect(hear(tasks)).toEqual([tasks]);
  });
});

describe('what the order keeps, and for whom', () => {
  it.each([
    ['forgetting the key', () => order.forget(KEY)],
    ['closing', () => order.close()],
  ])(
    '%s drops what is held and waiting, and its timers: nothing let out after, even past the bound',
    (_, drop) => {
      hear(started('t1'));
      hear(ask);
      drop();

      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(ACTIVITY_RECORD_WAIT_MS * 2);
      expect(letOut()).toEqual([]);
    },
  );

  it('a forgotten key starts anew: its entry read later finds nothing held', () => {
    hear(started('t1'));
    order.forget(KEY);

    expect(hear(recorded({ call: 't1' }))).toEqual([recorded({ call: 't1' })]);
  });

  it("a fact held for one key delays nothing of another's", () => {
    expect(hear(started('t1'))).toEqual([]);
    expect(hear(ask, OTHER)).toEqual([ask]);
    expect(hear({ type: 'turn-ended' }, OTHER)).toEqual([]);
    expect(hear(recorded({ turnEnd: true }), OTHER)).toEqual([
      { type: 'turn-ended' },
      recorded({ turnEnd: true }),
    ]);
    expect(letOut()).toEqual([]);
  });
});

describe('the entries of the record that let out the rest of what the hooks tell', () => {
  const callEnded = (ref: string): ActivityFact => ({ type: 'call-ended', ref, outcome: 'done' });
  const batchOf = (...refs: string[]): ActivityFact => ({
    type: 'batch-ended',
    calls: refs.map((ref) => ({ ref, response: 'No.' })),
  });
  const taskStarted = (id: string, ref?: string, type = 'general-purpose'): ActivityFact => ({
    type: 'task-started',
    task: { id, type },
    ...(ref === undefined ? {} : { ref }),
  });
  const taskFinished = (id: string): ActivityFact => ({ type: 'task-finished', id });
  const compacted: ActivityFact = { type: 'compaction-ended', done: { trigger: 'manual' } };
  const span = (from: number): RecordSpan => ({ conversation: 'c2', from, to: from + 10 });

  it("a call's end is held until its result is recorded", () => {
    expect(hear(callEnded('t1'))).toEqual([]);
    expect(hear(recorded({ result: 't1' }))).toEqual([callEnded('t1'), recorded({ result: 't1' })]);
  });

  it("a batch naming calls waits for its last call's result: the first lets out nothing of it", () => {
    expect(hear(batchOf('a', 'b'))).toEqual([]);
    expect(hear(recorded({ result: 'a' }))).toEqual([recorded({ result: 'a' })]);
    expect(hear(recorded({ result: 'b' }))).toEqual([batchOf('a', 'b'), recorded({ result: 'b' })]);
  });

  it("one hook's facts held for one entry are let out together by it, in the order heard", () => {
    expect(hear(taskStarted('a1', 't'))).toEqual([]);
    expect(hear(callEnded('t'))).toEqual([]);
    expect(hear(recorded({ result: 't' }))).toEqual([
      taskStarted('a1', 't'),
      callEnded('t'),
      recorded({ result: 't' }),
    ]);
  });

  it("a shell task's start is held for its call's result", () => {
    const shell = taskStarted('bdlu3bbn2', 't', 'shell');
    expect(hear(shell)).toEqual([]);
    expect(hear(callEnded('t'))).toEqual([]);
    expect(hear(recorded({ result: 't' }))).toEqual([
      shell,
      callEnded('t'),
      recorded({ result: 't' }),
    ]);
  });

  it("a task's finish is held until its notification is recorded; a second finish heard after that entry passes at once", () => {
    expect(hear(taskFinished('a1'))).toEqual([]);
    expect(hear(recorded({ notification: 'a1' }))).toEqual([
      taskFinished('a1'),
      recorded({ notification: 'a1' }),
    ]);
    expect(hear(taskFinished('a1'))).toEqual([taskFinished('a1')]);
  });

  it('an entry recorded before any fact named it is kept, not taken: a call’s start and the channel’s record of it both pass', () => {
    const channelOfT1: ActivityFact = {
      type: 'channel-record',
      record: { ...(channelRecord as { record: object }).record, ref: 't1' } as never,
    };
    expect(hear(recorded({ call: 't1' }))).toEqual([recorded({ call: 't1' })]);
    expect(hear(started('t1'))).toEqual([started('t1')]);
    expect(hear(channelOfT1)).toEqual([channelOfT1]);
  });

  it("the channel's record of a call heard before its entry is held with the call's start, let out in the order heard", () => {
    const channelOfT1: ActivityFact = {
      type: 'channel-record',
      record: { ...(channelRecord as { record: object }).record, ref: 't1' } as never,
    };
    expect(hear(started('t1'))).toEqual([]);
    expect(hear(channelOfT1)).toEqual([]);
    expect(hear(recorded({ call: 't1' }))).toEqual([
      started('t1'),
      channelOfT1,
      recorded({ call: 't1' }),
    ]);
  });

  it('an entry kept before the agent moves to a new conversation is not a later fact’s; one kept across a fact naming the same is', () => {
    const named: ActivityFact = { type: 'conversation', conversationId: 'c1' };
    const moved: ActivityFact = { type: 'conversation', conversationId: 'c2' };
    // The entries before the move are c1's, the agent's conversation then.
    const inC1 = (from: number): RecordSpan => ({ ...span(from), conversation: 'c1' });
    expect(hear(named)).toEqual([named]);
    expect(hear(recorded({ compaction: true }, inC1(0)))).toEqual([
      recorded({ compaction: true }, inC1(0)),
    ]);
    expect(hear(named)).toEqual([named]);
    expect(hear(compacted)).toEqual([compacted]);

    expect(hear(recorded({ compaction: true }, inC1(10)))).toEqual([
      recorded({ compaction: true }, inC1(10)),
    ]);
    expect(hear(moved)).toEqual([moved]);
    expect(hear(compacted)).toEqual([]);
    expect(hear(recorded({ compaction: true }, span(20)))).toEqual([
      compacted,
      recorded({ compaction: true }, span(20)),
    ]);
  });

  it('an entry read before the agent named any conversation to the order, as after a restart, is of the conversation it was read in: not a later one’s', () => {
    const inC1: RecordSpan = { conversation: 'c1', from: 0, to: 10 };
    const moved: ActivityFact = { type: 'conversation', conversationId: 'c2' };
    // A session taken back by a restarted server: its record is read live, its agent names nothing.
    expect(hear(recorded({ compaction: true }, inC1))).toEqual([
      recorded({ compaction: true }, inC1),
    ]);
    expect(hear(moved)).toEqual([moved]);

    expect(hear(compacted)).toEqual([]);
    order.hear(KEY, recorded({ compaction: true }, span(0)));
    expect(out.map((each) => each.heard)).toEqual([
      expect.objectContaining({ fact: compacted, entry: span(0) }),
      expect.objectContaining({ fact: recorded({ compaction: true }, span(0)) }),
    ]);
  });

  it('the record of a new conversation waits behind its move, which waits for the left one’s facts', () => {
    const named: ActivityFact = { type: 'conversation', conversationId: 'c1' };
    const moved: ActivityFact = { type: 'conversation', conversationId: 'c2' };
    const ofTheNew = message('In c2.');

    expect(hear(named)).toEqual([named]);
    expect(hear(started('t1'))).toEqual([]);
    expect(hear(moved)).toEqual([]);
    expect(hear(ofTheNew)).toEqual([]);
    expect(hear(recorded({ call: 't1' }))).toEqual([
      started('t1'),
      moved,
      ofTheNew,
      recorded({ call: 't1' }),
    ]);
    expect(hear(message('Later.'))).toEqual([message('Later.')]);
  });

  it('the record of the conversation left, read after the move: it passes at once, before the move; its entry lets the left one’s facts out, then the move', () => {
    const named: ActivityFact = { type: 'conversation', conversationId: 'c1' };
    const moved: ActivityFact = { type: 'conversation', conversationId: 'c2' };
    const inLeft = (from: number): RecordSpan => ({ conversation: 'c1', from, to: from + 10 });
    const lastText: ActivityFact = { ...message('Before.'), span: inLeft(0) } as ActivityFact;
    const ofTheNew: ActivityFact = {
      ...message('In c2.'),
      span: { conversation: 'c2', from: 0, to: 10 },
    } as ActivityFact;

    expect(hear(named)).toEqual([named]);
    expect(hear({ type: 'turn-ended' })).toEqual([]);
    expect(hear(moved)).toEqual([]);
    expect(hear(ofTheNew)).toEqual([]);
    expect(hear(lastText)).toEqual([lastText]);
    expect(hear(recorded({ turnEnd: true }, inLeft(10)))).toEqual([
      { type: 'turn-ended' },
      moved,
      ofTheNew,
      recorded({ turnEnd: true }, inLeft(10)),
    ]);
  });

  it("an entry of the conversation left, read late, lets out only what was held for it: never kept, it lets out no turn end of the new one's", () => {
    const named: ActivityFact = { type: 'conversation', conversationId: 'c1' };
    const moved: ActivityFact = { type: 'conversation', conversationId: 'c2' };
    const inLeft: RecordSpan = { conversation: 'c1', from: 0, to: 10 };
    const inNew: RecordSpan = { conversation: 'c2', from: 0, to: 10 };

    expect(hear(named)).toEqual([named]);
    expect(hear({ type: 'turn-ended' })).toEqual([]);
    vi.advanceTimersByTime(ACTIVITY_RECORD_WAIT_MS);
    expect(letOut()).toEqual([{ type: 'turn-ended' }]);
    expect(hear(moved)).toEqual([moved]);
    expect(hear(recorded({ turnEnd: true }, inLeft))).toEqual([
      recorded({ turnEnd: true }, inLeft),
    ]);

    expect(hear({ type: 'turn-ended' })).toEqual([]);
    order.hear(KEY, recorded({ turnEnd: true }, inNew));
    expect(out.map((each) => each.heard)).toEqual([
      expect.objectContaining({ fact: { type: 'turn-ended' }, entry: inNew }),
      expect.objectContaining({ fact: recorded({ turnEnd: true }, inNew) }),
    ]);
  });

  it.each<[string, ActivityFact, ActivityFact]>([
    ['a compaction', compacted, recorded({ compaction: true })],
    ['a turn end', { type: 'turn-ended' }, recorded({ turnEnd: true })],
  ])(
    '%s let out by the bound takes its own entry when it comes late: the next one waits for its own',
    (_, fact, entry) => {
      expect(hear(fact)).toEqual([]);
      vi.advanceTimersByTime(ACTIVITY_RECORD_WAIT_MS);
      expect(letOut()).toEqual([fact]);
      expect(hear(entry)).toEqual([entry]);

      expect(hear(fact)).toEqual([]);
      expect(hear(entry)).toEqual([fact, entry]);
    },
  );

  it('a compaction’s boundary lets out the oldest compaction held only', () => {
    expect(hear(compacted)).toEqual([]);
    expect(hear(compacted)).toEqual([]);
    expect(hear(recorded({ compaction: true }))).toEqual([
      compacted,
      recorded({ compaction: true }),
    ]);
    expect(hear(recorded({ compaction: true }))).toEqual([
      compacted,
      recorded({ compaction: true }),
    ]);
  });

  it.each<[string, ActivityFact]>([
    [
      'a task’s call ended',
      { ...callEnded('t9'), task: { id: 'a1', type: 'general-purpose' } } as ActivityFact,
    ],
    [
      'a channel record of a task',
      {
        type: 'channel-record',
        record: {
          ...(channelRecord as { record: object }).record,
          ref: 't9',
          task: { id: 'a1', type: 'general-purpose' },
        } as never,
      },
    ],
    ['a channel record with no call', channelRecord],
    ['the record begun', { type: 'record-begun', conversation: 'c2', from: 0 }],
    ['the session ended', { type: 'session-ended' }],
    ['the list of tasks', { type: 'tasks', running: [] }],
    ['an ask', ask],
  ])('never held: %s', (_, fact) => {
    expect(hear(fact)).toEqual([fact]);
  });

  it('each fact an entry lets out carries that entry; one let out by the bound, a withdrawal or the session’s end carries none', () => {
    const entries = (): (RecordSpan | undefined)[] => {
      const heard = out.filter((each) => each.key === KEY).map((each) => each.heard);
      out = out.filter((each) => each.key !== KEY);
      return heard.filter(({ fact }) => fact.type !== 'recorded').map(({ entry }) => entry);
    };
    hear(started('t1'));
    order.hear(KEY, recorded({ call: 't1' }, span(40)));
    expect(entries()).toEqual([span(40)]);

    order.hear(KEY, recorded({ result: 't2' }, span(60)));
    order.hear(KEY, callEnded('t2'));
    expect(entries()).toEqual([span(60)]);

    order.hear(KEY, started('t3'));
    vi.advanceTimersByTime(ACTIVITY_RECORD_WAIT_MS);
    expect(entries()).toEqual([undefined]);

    order.hear(KEY, promptTaken('p2'));
    order.hear(KEY, { type: 'prompt-withdrawn' });
    expect(entries()).toEqual([undefined, undefined]);

    order.hear(KEY, started('t4'));
    order.gone(KEY);
    expect(entries()).toEqual([undefined]);
  });

  it("the entries kept are forgotten once a turn's end is let out: a result kept before holds its call's end again", () => {
    hear(recorded({ result: 't1' }));
    hear({ type: 'turn-ended' });
    hear(recorded({ turnEnd: true }));

    expect(hear(callEnded('t1'))).toEqual([]);
  });
});
