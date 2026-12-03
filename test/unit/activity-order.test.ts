import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityFact } from '../../src/server/activity/mapping.ts';
import { createActivityMapping } from '../../src/server/activity/mapping.ts';
import {
  ACTIVITY_RECORD_WAIT_MS,
  type ActivityOrder,
  createActivityOrder,
  type HeardFact,
} from '../../src/server/activity/order.ts';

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
const ended = (ref: string): ActivityFact => ({ type: 'call-ended', ref, outcome: 'done' });
const message = (text: string): ActivityFact => ({
  type: 'message',
  text,
  recordedAt: at(0),
  turn: 'p1',
});
const recorded = (
  anchor: { prompt: string } | { call: string } | { turnEnd: true },
): ActivityFact => ({ type: 'recorded', anchor });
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

    expect(hear(started('t1'))).toEqual([]);
    expect(hear(ended('t0'))).toEqual([]);
    expect(hear(ask)).toEqual([]);
    expect(hear(message('A'))).toEqual([message('A')]);
    expect(hear(channelRecord)).toEqual([]);
    expect(hear(interrupted)).toEqual([interrupted]);
    expect(hear(recorded({ call: 't9' }))).toEqual([recorded({ call: 't9' })]);
    expect(hear(started('t2'))).toEqual([]);
    expect(hear(withdrawn)).toEqual([]);
    expect(hear(recorded({ call: 't1' }))).toEqual([
      started('t1'),
      ended('t0'),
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

  it('the session ending: every held fact and every one waiting, in the order heard', () => {
    hear(promptTaken('p1'));
    hear(started('t1'));
    hear(ask);
    hear({ type: 'turn-ended' });

    expect(hear({ type: 'ending', reason: 'agent-exit' })).toEqual([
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
