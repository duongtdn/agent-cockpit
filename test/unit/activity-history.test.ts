import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Activity, createActivity } from '../../src/server/activity/activity.ts';
import {
  ACTIVITY_PAGE_BYTES,
  type ActivityHistory,
  createActivityHistory,
  type HistoryRecord,
} from '../../src/server/activity/history.ts';
import { ACTIVITY_BUFFER_BYTES } from '../../src/server/activity/stream.ts';
import type { Asks } from '../../src/server/asks/asks.ts';
import type { DriverEvent, RecordEntry, RecordSpan } from '../../src/server/driver.ts';
import type { ActivityPage, HistoryItem, LiveActivityEvent } from '../../src/shared/activity.ts';
import type { HistoryEntry } from '../../src/shared/session.ts';
import type { ActivityServerMessage } from '../../src/shared/wire.ts';
import { historyThrough, sameAsLive } from '../support/activity-events.ts';
import { type RecordDouble, recordOf, recordsOf } from '../support/record-readings.ts';
import { createTestAsks } from '../support/sessions-doubles.ts';

/**
 * A key's history, read in pages of the agent's record through the same
 * mapping as the live stream: its conversations in order with a marker
 * between them, a gone one in its place, each page within the bound and
 * of whole entries, ending where a place of the live stream stands.
 */

const KEY = 'chapter-1';
const T0 = Date.parse('2026-12-03T10:00:00.000Z');
const at = (seconds: number): string => new Date(T0 + seconds * 1000).toISOString();

let asks: Asks;
let activity: Activity;
let records: Map<string, HistoryRecord>;
let live: Set<string>;
let moved: Map<string, string>;
let appTurns: Set<string>;
let doubles: Record<string, RecordDouble>;
let reads: ReturnType<typeof recordsOf>;
let history: ActivityHistory;

beforeEach(() => {
  asks = createTestAsks();
  records = new Map();
  live = new Set();
  moved = new Map();
  appTurns = new Set();
  doubles = {};
  activity = createActivity({
    session: () => undefined,
    conversationOf: (key) => moved.get(key) ?? records.get(key)?.conversationId,
    asks,
  });
  reads = recordsOf(
    new Proxy(doubles, {
      get: (target, name) => target[name as string],
    }),
  );
  history = createActivityHistory({
    records: { get: (key) => records.get(key) },
    sessions: {
      session: (key) => (live.has(key) ? { key } : undefined),
      conversationOf: (key) =>
        live.has(key) ? (moved.get(key) ?? records.get(key)?.conversationId) : undefined,
    },
    appTurnsOf: () => appTurns,
    activity,
    readRecord: reads.readRecord,
  });
});

afterEach(() => {
  activity.close();
  asks.close();
});

/** A record of the key: its conversations, oldest first, and its history. */
function record(conversations: readonly string[], entries: readonly HistoryEntry[] = []): void {
  records.set(KEY, {
    conversationId: conversations.at(-1) as string,
    earlierConversations: conversations.slice(0, -1),
    history: entries,
    directory: '.',
  });
}

const started = (
  conversationId: string,
  when: string,
  reason?: HistoryEntry['reason'],
): HistoryEntry => ({
  operation: 'run',
  jobId: 'say',
  args: {},
  at: when,
  action: 'started',
  ...(reason === undefined ? {} : { reason }),
  conversationId,
});
const resumed = (
  conversationId: string,
  when: string,
  action: 'resumed' | 'sent' = 'resumed',
): HistoryEntry => ({
  ...started(conversationId, when),
  action,
});

/** A turn's entries: its prompt, its text, its end, a hundred bytes each from an offset. */
function turnEntries(from: number, turn: string, text: string, when = at(0)): RecordEntry[] {
  return [
    {
      from,
      to: from + 100,
      at: when,
      facts: [{ type: 'prompt-taken', prompt: `ask ${text}`, turn }],
    },
    {
      from: from + 100,
      to: from + 200,
      at: when,
      facts: [{ type: 'message', text, recordedAt: when, turn }],
    },
    { from: from + 200, to: from + 300, at: when, facts: [{ type: 'turn-ended' }] },
  ];
}

/** Gives a conversation a record. */
function keep(conversation: string, entries: readonly RecordEntry[]): RecordDouble {
  const made = recordOf(entries);
  doubles[conversation] = made;
  return made;
}

/** An item, told by what tells it apart. */
function shortly(item: HistoryItem): string {
  switch (item.type) {
    case 'conversation-began':
      return `began ${item.conversation} ${item.reason}`;
    case 'conversation-gone':
      return `gone ${item.conversation}`;
    case 'message':
      return `message ${item.text}`;
    case 'prompt':
      return `prompt ${item.text ?? item.source}`;
    case 'tool-started':
    case 'tool-finished':
      return `${item.type} ${item.call}`;
    case 'task-started':
    case 'task-finished':
      return `${item.type} ${item.task.id}`;
    default:
      return item.type;
  }
}

/** Every page from a place, following `before`, joined oldest first. */
async function allPages(before?: string): Promise<HistoryItem[]> {
  const pages: ActivityPage[] = [];
  let place = before;
  do {
    const page = await history(KEY, place === undefined ? {} : { before: place });
    pages.unshift(page);
    place = page.before;
  } while (place !== undefined);
  return pages.flatMap((page) => page.items);
}

describe("a key's conversations", () => {
  it('one conversation: its events oldest first, no marker, nothing older', async () => {
    record(['c1'], [started('c1', at(0))]);
    keep('c1', turnEntries(0, 'p1', 'Hello.', at(1)));

    const page = await history(KEY);

    const of = { key: KEY, conversation: 'c1', at: at(1), turn: 'p1' };
    expect(page).toEqual({
      items: [
        { type: 'prompt', ...of, source: 'terminal', text: 'ask Hello.' },
        { type: 'message', ...of, text: 'Hello.' },
        { type: 'turn-ended', ...of, durationMs: 0 },
      ],
    });
  });

  it('three conversations: each one’s events, a marker before each newer one, across pages', async () => {
    record(
      ['c1', 'c2', 'c3'],
      [started('c1', at(0)), started('c2', at(5), 'fresh'), started('c3', at(9), 'fresh')],
    );
    keep('c1', turnEntries(0, 'p1', 'One.'));
    keep('c2', turnEntries(0, 'p2', 'Two.'));
    keep('c3', turnEntries(0, 'p3', 'Three.'));

    expect((await allPages()).map(shortly)).toEqual([
      'prompt ask One.',
      'message One.',
      'turn-ended',
      'began c2 fresh',
      'prompt ask Two.',
      'message Two.',
      'turn-ended',
      'began c3 fresh',
      'prompt ask Three.',
      'message Three.',
      'turn-ended',
    ]);
  });

  it.each<[string, HistoryEntry[], { reason: string; at?: string }]>([
    ['a fresh start', [started('c2', at(5), 'fresh')], { reason: 'fresh', at: at(5) }],
    [
      'a fresh start asked for',
      [started('c2', at(5), 'fresh-on-request')],
      { reason: 'fresh-on-request', at: at(5) },
    ],
    [
      'a conversation the agent no longer kept',
      [started('c2', at(5), 'conversation-gone')],
      { reason: 'conversation-gone', at: at(5) },
    ],
    ['no entry in it: the agent moved to it', [], { reason: 'cleared', at: at(7) }],
    ['a first entry that resumed it', [resumed('c2', at(8))], { reason: 'cleared', at: at(7) }],
    [
      'a first entry that sent to it',
      [resumed('c2', at(8), 'sent')],
      { reason: 'cleared', at: at(7) },
    ],
  ])("the marker's reason and time, from the key's record: %s", async (_, entries, marker) => {
    record(['c1', 'c2'], [started('c1', at(0)), ...entries]);
    keep('c1', turnEntries(0, 'p1', 'One.'));
    keep('c2', turnEntries(0, 'p2', 'Two.', at(7)));

    const items = await allPages();

    expect(items.find((item) => item.type === 'conversation-began')).toEqual({
      type: 'conversation-began',
      key: KEY,
      conversation: 'c2',
      ...marker,
    });
  });

  it('a conversation moved to, whose record is gone: cleared, with no time', async () => {
    record(['c1', 'c2', 'c3'], [started('c1', at(0)), started('c3', at(9), 'fresh')]);
    keep('c1', turnEntries(0, 'p1', 'One.'));
    keep('c3', turnEntries(0, 'p3', 'Three.'));

    const markers = (await allPages()).filter((item) => item.type === 'conversation-began');

    expect(markers[0]).toEqual({
      type: 'conversation-began',
      key: KEY,
      conversation: 'c2',
      reason: 'cleared',
    });
    expect(markers[0]).not.toHaveProperty('at');
  });

  it('a conversation the agent no longer keeps: gone, in its place, with the times of its first and last history entries; with none, none', async () => {
    record(
      ['c1', 'c2', 'c3'],
      [
        started('c1', at(0)),
        resumed('c1', at(2)),
        resumed('c1', at(3), 'sent'),
        started('c3', at(9), 'fresh'),
      ],
    );
    keep('c3', turnEntries(0, 'p3', 'Three.'));

    const items = await allPages();

    expect(items.map(shortly)).toEqual([
      'gone c1',
      'began c2 cleared',
      'gone c2',
      'began c3 fresh',
      'prompt ask Three.',
      'message Three.',
      'turn-ended',
    ]);
    expect(items[0]).toEqual({
      type: 'conversation-gone',
      key: KEY,
      conversation: 'c1',
      from: at(0),
      to: at(3),
    });
    expect(items[2]).toEqual({ type: 'conversation-gone', key: KEY, conversation: 'c2' });
  });

  it("the live session's conversation before its first entry gives its marker alone, no gone item; one it moved to, not yet recorded, is read last after a marker", async () => {
    record(['c1', 'c2'], [started('c1', at(0)), started('c2', at(5), 'fresh')]);
    keep('c1', turnEntries(0, 'p1', 'One.'));
    live.add(KEY);

    expect((await allPages()).map(shortly)).toEqual([
      'prompt ask One.',
      'message One.',
      'turn-ended',
      'began c2 fresh',
    ]);
    expect((await allPages()).at(-1)).toEqual({
      type: 'conversation-began',
      key: KEY,
      conversation: 'c2',
      reason: 'fresh',
      at: at(5),
    });

    keep('c2', turnEntries(0, 'p2', 'Two.'));
    keep('c3', turnEntries(0, 'p3', 'Three.', at(11)));
    moved.set(KEY, 'c3');
    expect((await allPages()).map(shortly).slice(-4)).toEqual([
      'began c3 cleared',
      'prompt ask Three.',
      'message Three.',
      'turn-ended',
    ]);
  });

  it('one conversation asked: its items alone, no marker; ended by a place in it, whole after it, empty before it', async () => {
    record(
      ['c1', 'c2', 'c3'],
      [started('c1', at(0)), started('c2', at(5), 'fresh'), started('c3', at(9), 'fresh')],
    );
    keep('c1', turnEntries(0, 'p1', 'One.'));
    keep('c2', turnEntries(0, 'p2', 'Two.'));
    keep('c3', turnEntries(0, 'p3', 'Three.'));

    const items = async (before?: string) =>
      (
        await history(KEY, { conversation: 'c2', ...(before === undefined ? {} : { before }) })
      ).items.map(shortly);

    expect(await items()).toEqual(['prompt ask Two.', 'message Two.', 'turn-ended']);
    expect(await items('h1:c2:200')).toEqual(['prompt ask Two.', 'message Two.']);
    expect(await items('h1:c3:100')).toEqual(['prompt ask Two.', 'message Two.', 'turn-ended']);
    expect(await items('h1:c1:100')).toEqual([]);
  });
});

describe('the bound of a page, and its units', () => {
  const text = (bytes: number) => 'a'.repeat(bytes);

  it('holds the newest whole entries that fit, counted in bytes; following `before` gives the rest, each once', async () => {
    const fifth = Math.floor(ACTIVITY_PAGE_BYTES / 10);
    // Half the bound in bytes, a quarter in UTF-16 units.
    const wide = '😀'.repeat(Math.floor(ACTIVITY_PAGE_BYTES / 8));
    record(['c1'], [started('c1', at(0))]);
    keep('c1', [
      { from: 0, to: 100, facts: [{ type: 'prompt-taken', prompt: 'go', turn: 'p1' }] },
      { from: 100, to: 200, facts: [{ type: 'message', text: text(fifth * 3), turn: 'p1' }] },
      { from: 200, to: 300, facts: [{ type: 'message', text: wide, turn: 'p1' }] },
      { from: 300, to: 400, facts: [{ type: 'message', text: text(fifth * 3), turn: 'p1' }] },
      { from: 400, to: 500, facts: [{ type: 'turn-ended' }] },
    ]);

    const first = await history(KEY);
    const second = await history(KEY, { before: first.before as string });

    const sizes = (page: ActivityPage) =>
      page.items.map((item) => (item.type === 'message' ? item.text.length : item.type));
    expect(sizes(first)).toEqual([wide.length, fifth * 3, 'turn-ended']);
    expect(sizes(second)).toEqual(['prompt', fifth * 3]);
    expect(second).not.toHaveProperty('before');
    const bytes = first.items.reduce(
      (sum, item) => sum + Buffer.byteLength(JSON.stringify(item)),
      0,
    );
    expect(bytes).toBeLessThanOrEqual(ACTIVITY_PAGE_BYTES);
  });

  it('gives an entry whose items pass the bound alone on its page', async () => {
    record(['c1'], [started('c1', at(0))]);
    keep('c1', [
      {
        from: 0,
        to: 100,
        facts: [{ type: 'prompt-taken', prompt: text(ACTIVITY_PAGE_BYTES + 10), turn: 'p1' }],
      },
      { from: 100, to: 200, facts: [{ type: 'turn-ended' }] },
    ]);

    const first = await history(KEY);
    const second = await history(KEY, { before: first.before as string });

    expect(first.items.map((item) => item.type)).toEqual(['turn-ended']);
    expect(second.items.map((item) => item.type)).toEqual(['prompt']);
    expect(second).not.toHaveProperty('before');
  });

  it("keeps a conversation's marker with its oldest entry: never alone at the start of a newer page", async () => {
    const third = Math.floor(ACTIVITY_PAGE_BYTES / 3);
    record(['c1', 'c2'], [started('c1', at(0)), started('c2', at(5), 'fresh')]);
    keep('c1', turnEntries(0, 'p1', 'One.'));
    keep('c2', [
      { from: 0, to: 100, facts: [{ type: 'prompt-taken', prompt: text(third), turn: 'p2' }] },
      { from: 100, to: 200, facts: [{ type: 'message', text: text(third), turn: 'p2' }] },
      { from: 200, to: 300, facts: [{ type: 'message', text: text(third), turn: 'p2' }] },
    ]);

    const first = await history(KEY);
    const second = await history(KEY, { before: first.before as string });

    expect(first.items.map((item) => item.type)).toEqual(['message', 'message']);
    expect(second.items.map((item) => item.type)).toEqual([
      'prompt',
      'message',
      'turn-ended',
      'conversation-began',
      'prompt',
    ]);
  });

  it('names the place of its oldest unit while an older one remains; none on the last page', async () => {
    record(['c1'], [started('c1', at(0))]);
    keep('c1', turnEntries(0, 'p1', 'One.'));

    expect(await history(KEY)).not.toHaveProperty('before');
    expect(await history(KEY, { before: 'h1:c1:200' })).toEqual({
      items: [
        expect.objectContaining({ type: 'prompt' }),
        expect.objectContaining({ type: 'message' }),
      ],
    });
  });

  it('stops reading older conversations once the page is full', async () => {
    const half = Math.floor(ACTIVITY_PAGE_BYTES / 2);
    record(
      ['c1', 'c2', 'c3'],
      [started('c1', at(0)), started('c2', at(5), 'fresh'), started('c3', at(9), 'fresh')],
    );
    keep('c1', turnEntries(0, 'p1', 'One.'));
    keep('c2', turnEntries(0, 'p2', 'Two.'));
    keep('c3', [
      { from: 0, to: 100, facts: [{ type: 'prompt-taken', prompt: text(half), turn: 'p3' }] },
      { from: 100, to: 200, facts: [{ type: 'message', text: text(half), turn: 'p3' }] },
      { from: 200, to: 300, facts: [{ type: 'message', text: text(half), turn: 'p3' }] },
    ]);

    const page = await history(KEY);

    expect(page.items.map((item) => item.type)).toEqual(['message']);
    expect(page.before).toEqual(expect.any(String));
    expect(reads.requests.map((request) => request.conversation)).toEqual(['c3']);
  });
});

/**
 * The design's picture, live and in the record: a prompt (e39), a text
 * (e40), an `Agent` call (e41), its result (e42: the task's start, the
 * call's end), the stop (e43); ten bytes an entry, from byte 390.
 */
const C = 'c1';
const span = (from: number): RecordSpan => ({ conversation: C, from, to: from + 10 });
const TASK = { id: 'a1', type: 'general-purpose', description: 'Count files' };

/** Each entry: what the hooks and the record tell live, and what history reads of it. */
const PICTURE: readonly { readonly live: DriverEvent[]; readonly history: DriverEvent[] }[] = [
  {
    live: [
      { type: 'prompt-taken', prompt: 'Go', turn: 'p1' },
      { type: 'recorded', anchor: { prompt: 'p1' }, span: span(390) },
    ],
    history: [{ type: 'prompt-taken', prompt: 'Go', turn: 'p1' }],
  },
  {
    live: [{ type: 'message', text: 'A', turn: 'p1', recordedAt: at(1), span: span(400) }],
    history: [{ type: 'message', text: 'A', turn: 'p1', recordedAt: at(1) }],
  },
  {
    live: [
      { type: 'call-started', ref: 't1', tool: 'Agent', summary: 'Count files' },
      { type: 'recorded', anchor: { call: 't1' }, span: span(410) },
    ],
    history: [{ type: 'call-started', ref: 't1', tool: 'Agent', summary: 'Count files' }],
  },
  {
    live: [
      { type: 'task-started', task: TASK, ref: 't1' },
      { type: 'call-ended', ref: 't1', outcome: 'done' },
      { type: 'recorded', anchor: { result: 't1' }, span: span(420) },
    ],
    history: [
      { type: 'task-started', task: TASK, ref: 't1' },
      { type: 'call-ended', ref: 't1', outcome: 'done' },
    ],
  },
  {
    live: [
      { type: 'turn-ended' },
      { type: 'recorded', anchor: { turnEnd: true }, span: span(430) },
    ],
    history: [{ type: 'turn-ended' }],
  },
];

/** A live session of the key, its conversation's record begun at 390 (what was before it, read). */
function liveSession(): RecordDouble {
  record([C], [started(C, at(0))]);
  live.add(KEY);
  activity.told(KEY, [
    { type: 'conversation', conversationId: C },
    { type: 'record-begun', conversation: C, from: 390 },
  ]);
  return keep(C, []);
}

/** Tells the picture's entries live, from one index to another, and writes them in the record. */
function tellPicture(double: RecordDouble, from = 0, to = PICTURE.length): void {
  for (let index = from; index < to; index += 1) {
    const entry = PICTURE[index] as (typeof PICTURE)[number];
    double.append({
      from: 390 + index * 10,
      to: 400 + index * 10,
      at: at(1),
      facts: entry.history,
    });
    activity.told(KEY, entry.live);
  }
}

function followed(): LiveActivityEvent[] {
  const events: LiveActivityEvent[] = [];
  activity.follow(KEY, (event) => events.push(event));
  return events;
}

describe('where a page ends', () => {
  it('with no place given and a session reading: at its read place when called; what comes after is not in it, nor read', async () => {
    const double = liveSession();
    tellPicture(double, 0, 2);

    const page = history(KEY);
    tellPicture(double, 2, 3);

    expect((await page).items.map(shortly)).toEqual(['prompt Go', 'message A']);
    expect(double.given).toBe(2);
  });

  it('through a live cursor: every event through it, nothing after; the call’s end in e42 gives e42’s two items', async () => {
    const double = liveSession();
    const events = followed();
    tellPicture(double);

    const through = await Promise.all(
      events.map(async (event) =>
        (await history(KEY, { before: event.cursor })).items.map(shortly),
      ),
    );

    const told = events.map(shortly);
    expect(through).toEqual(told.map((_, index) => told.slice(0, index + 1)));
    expect(through[4]).toEqual([
      'prompt Go',
      'message A',
      'tool-started t1',
      'task-started a1',
      'tool-finished t1',
    ]);
  });

  it("through the last event the buffer let go, of an entry whose later event it kept: that entry's first item, which it no longer holds", async () => {
    const double = liveSession();
    const events = followed();
    const big = (bytes: number) => 'x'.repeat(bytes);
    const summary = big(Math.floor(ACTIVITY_BUFFER_BYTES * 0.45));
    const task = { ...TASK, description: big(Math.floor(ACTIVITY_BUFFER_BYTES * 0.6)) };
    const entries: { live: DriverEvent[]; history: DriverEvent[] }[] = [
      PICTURE[0] as (typeof PICTURE)[number],
      {
        live: [
          { type: 'call-started', ref: 't1', tool: 'Agent', summary },
          { type: 'recorded', anchor: { call: 't1' }, span: span(400) },
        ],
        history: [{ type: 'call-started', ref: 't1', tool: 'Agent', summary }],
      },
      {
        live: [
          { type: 'task-started', task, ref: 't1' },
          { type: 'call-ended', ref: 't1', outcome: 'done' },
          { type: 'recorded', anchor: { result: 't1' }, span: span(410) },
        ],
        history: [
          { type: 'task-started', task, ref: 't1' },
          { type: 'call-ended', ref: 't1', outcome: 'done' },
        ],
      },
    ];
    entries.forEach((entry, index) => {
      double.append({ from: 390 + index * 10, to: 400 + index * 10, facts: entry.history });
      activity.told(KEY, entry.live);
    });
    const startedTask = events.find((event) => event.type === 'task-started') as LiveActivityEvent;

    const page = await history(KEY, { before: startedTask.cursor });

    expect(page.items.map(shortly)).toEqual(['task-started a1']);
    expect(page.before).toEqual(expect.any(String));
  });

  it("through a gap's cursor: what the key told through the newest place; through a first connection's snapshot: up to its oldest event held", async () => {
    const double = liveSession();
    tellPicture(double, 0, 3);
    const opened: ActivityServerMessage[] = [];
    activity.connect(KEY, undefined, (message) => opened.push(message));
    const gapped: ActivityServerMessage[] = [];
    activity.connect(KEY, 'another-process.1', (message) => gapped.push(message));
    tellPicture(double, 3);

    const first = opened[0];
    const gap = gapped[1];
    if (first?.type !== 'activity-opened' || gap?.type !== 'activity' || gap.event.type !== 'gap') {
      throw new Error('No opening, or no gap.');
    }
    expect((await history(KEY, { before: gap.event.cursor })).items.map(shortly)).toEqual([
      'prompt Go',
      'message A',
      'tool-started t1',
    ]);
    expect((await history(KEY, { before: first.snapshot.cursor })).items).toEqual([]);
  });

  it('at a place of history: whole entries before it; a place past a record that shrank reads it to its end', async () => {
    record(['c1'], [started('c1', at(0))]);
    keep('c1', turnEntries(0, 'p1', 'One.'));

    expect((await history(KEY, { before: 'h1:c1:100' })).items.map(shortly)).toEqual([
      'prompt ask One.',
    ]);
    expect((await history(KEY, { before: 'h1:c1:99999' })).items.map(shortly)).toEqual([
      'prompt ask One.',
      'message One.',
      'turn-ended',
    ]);
  });

  it('with no session: at the cut, where a session resuming the conversation while it is read began its reading', async () => {
    record(['c1'], [started('c1', at(0))]);
    const double = keep('c1', turnEntries(0, 'p1', 'One.'));
    const open = double.holdBefore(1);

    const page = history(KEY);
    activity.told(KEY, [
      { type: 'conversation', conversationId: 'c1' },
      { type: 'record-begun', conversation: 'c1', from: 300 },
    ]);
    double.append(...turnEntries(300, 'p2', 'Two.'));
    open();

    expect((await page).items.map(shortly)).toEqual([
      'prompt ask One.',
      'message One.',
      'turn-ended',
    ]);
  });

  it('with no session: what the agent recorded after the watch stopped, never told live, is in it', async () => {
    const double = liveSession();
    tellPicture(double, 0, 2);
    activity.gone(KEY);
    live.delete(KEY);
    tellPicture(double, 2);

    expect((await history(KEY)).items.map(shortly)).toEqual([
      'prompt Go',
      'message A',
      'tool-started t1',
      'task-started a1',
      'tool-finished t1',
      'turn-ended',
    ]);
  });

  it.each([
    ['a quiet key', 0],
    ['a key with events held', 3],
  ])(
    "joins a server's follow through its snapshot's cursor: each event once (%s)",
    async (_, before) => {
      const double = liveSession();
      tellPicture(double, 0, before);
      const given: LiveActivityEvent[] = [];
      let cursor = '';
      activity.follow(
        KEY,
        (event) => given.push(event),
        (snapshot) => {
          cursor = snapshot.cursor;
        },
      );
      tellPicture(double, before);
      await Promise.resolve();

      const page = await history(KEY, { before: cursor });

      expect([...page.items, ...given].map(shortly)).toEqual(
        (await history(KEY)).items.map(shortly),
      );
    },
  );
});

describe('what it refuses', () => {
  it.each(['', 'A', 'a b', 'a'.repeat(101)])(
    'a key that is no key, %j: TypeError at the call, nothing read',
    (key) => {
      expect(() => history(key)).toThrow(TypeError);
      expect(reads.requests).toEqual([]);
    },
  );

  it('a key no unit of work has: unknown-key', async () => {
    await expect(history('never')).rejects.toMatchObject({ code: 'unknown-key', key: 'never' });
  });

  it('a conversation not of the key: unknown-id', async () => {
    record(['c1'], [started('c1', at(0))]);

    await expect(history(KEY, { conversation: 'c9' })).rejects.toMatchObject({
      code: 'unknown-id',
      id: 'c9',
    });
  });

  it.each<[string, (epoch: string, live: LiveActivityEvent[]) => string]>([
    ['empty', () => ''],
    ['a bare prefix', () => 'h1:'],
    ['an offset that is no number', () => 'h1:c1:x'],
    ['an offset below zero', () => 'h1:c1:-1'],
    ['a conversation not of the key', () => 'h1:c9:0'],
    ["a head's place with an offset after it", () => 'h1:c1:head:0'],
    ["the head's place of a conversation not of the key", () => 'h1:c9:head'],
    ["a task's place, with no task asked", () => 'h1:c1:a1:0'],
    ['a live cursor of another process', () => 'another-process.1'],
    ['a live cursor before the oldest still held', (epoch) => `${epoch}.0`],
    ['a live cursor ahead of the newest', (epoch) => `${epoch}.9999`],
  ])('a place that names none (%s): unknown-id', async (_, place) => {
    const double = liveSession();
    const events = followed();
    const big = 'x'.repeat(Math.floor(ACTIVITY_BUFFER_BYTES * 0.6));
    double.append({ from: 390, to: 400, facts: [{ type: 'message', text: big }] });
    activity.told(KEY, [{ type: 'message', text: big, span: span(390) }]);
    activity.told(KEY, [{ type: 'message', text: big, span: span(400) }]);
    const epoch = (events[0] as LiveActivityEvent).cursor.split('.')[0] as string;
    const before = place(epoch, events);

    await expect(history(KEY, { before })).rejects.toMatchObject({
      code: 'unknown-id',
      id: before,
    });
  });

  it("a key's place, with a task asked: unknown-id", async () => {
    record(['c1'], [started('c1', at(0))]);
    keep('c1', turnEntries(0, 'p1', 'One.'));

    await expect(history(KEY, { task: 'a1', before: 'h1:c1:0' })).rejects.toMatchObject({
      code: 'unknown-id',
      id: 'h1:c1:0',
    });
  });

  it.each<[string, unknown]>([
    ['no object', 'h1:c1:0'],
    ['a place that is no text', { before: 3 }],
    ['a conversation that is no text', { conversation: null }],
    ['a task that is no text', { task: {} }],
  ])('options that do not fit (%s): TypeError at the call', (_, options) => {
    record(['c1'], [started('c1', at(0))]);

    expect(() => history(KEY, options as never)).toThrow(TypeError);
  });

  it('a record the file system cannot read: its error', async () => {
    record(['c1'], [started('c1', at(0))]);
    const error = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    reads.failWith(error);

    await expect(history(KEY)).rejects.toBe(error);
  });

  it('a key removed while read: what was read at the call; removed and run anew, an old place names none', async () => {
    record(['c1'], [started('c1', at(0))]);
    const double = keep('c1', turnEntries(0, 'p1', 'One.'));
    const open = double.holdBefore(0);

    const page = history(KEY);
    records.delete(KEY);
    open();
    expect((await page).items.map(shortly)).toEqual([
      'prompt ask One.',
      'message One.',
      'turn-ended',
    ]);

    record(['c2'], [started('c2', at(9))]);
    await expect(history(KEY, { before: 'h1:c1:100' })).rejects.toMatchObject({
      code: 'unknown-id',
    });
  });
});

describe("a background task's own activity", () => {
  const CHANNEL_TASK = { id: TASK.id, type: TASK.type };

  it("is read from the task's own record, found by its start, with a fresh context: no turn, the task's conversation, its channel calls with the task", async () => {
    record(['c1', 'c2'], [started('c1', at(0)), started('c2', at(5), 'fresh')]);
    keep('c1', [
      {
        from: 0,
        to: 100,
        at: at(1),
        facts: [{ type: 'prompt-taken', prompt: 'start', turn: 'p1' }],
      },
      {
        from: 100,
        to: 200,
        at: at(1),
        facts: [{ type: 'call-started', ref: 't1', tool: 'Agent', summary: 'Count' }],
      },
      {
        from: 200,
        to: 300,
        at: at(1),
        facts: [
          { type: 'task-started', task: TASK, ref: 't1' },
          { type: 'call-ended', ref: 't1', outcome: 'done' },
        ],
      },
    ]);
    keep('c2', turnEntries(0, 'p2', 'Two.'));
    keep('c1:a1', [
      {
        from: 0,
        to: 100,
        at: at(2),
        facts: [{ type: 'message', text: 'Counting.', recordedAt: at(2) }],
      },
      {
        from: 100,
        to: 200,
        at: at(3),
        facts: [
          { type: 'call-started', ref: 'u1', tool: 'Bash', summary: 'Count' },
          { type: 'channel-called', ref: 'u1', message: 'publishModel', input: {} },
        ],
      },
      {
        from: 200,
        to: 300,
        at: at(4),
        facts: [{ type: 'call-ended', ref: 'u1', outcome: 'done' }],
      },
    ]);
    history = createActivityHistory({
      records: { get: (key) => records.get(key) },
      sessions: { session: () => undefined, conversationOf: () => undefined },
      appTurnsOf: () => appTurns,
      activity,
      readRecord: reads.readRecord,
      channelKind: () => 'notice',
    });

    const page = await history(KEY, { task: 'a1' });

    const of = (seconds: number) => ({ key: KEY, conversation: 'c1', at: at(seconds) });
    expect(page).toEqual({
      items: [
        { type: 'message', ...of(2), text: 'Counting.' },
        { type: 'tool-started', ...of(3), call: 'u1', tool: 'Bash', summary: 'Count' },
        {
          type: 'channel-call',
          ...of(3),
          message: 'publishModel',
          kind: 'notice',
          input: {},
          call: 'u1',
          task: CHANNEL_TASK,
        },
        {
          type: 'tool-finished',
          ...of(4),
          call: 'u1',
          tool: 'Bash',
          summary: 'Count',
          outcome: 'done',
        },
      ],
    });
    expect(reads.requests.at(-1)).toEqual({
      key: KEY,
      conversation: 'c1',
      task: 'a1',
      directory: '.',
    });
  });

  it('is none for a shell task (no record of its own), a task the key never started, a task whose record is gone; a place of another task, or a live cursor, names none', async () => {
    record(['c1'], [started('c1', at(0))]);
    keep('c1', [
      { from: 0, to: 100, facts: [{ type: 'prompt-taken', prompt: 'start', turn: 'p1' }] },
      {
        from: 100,
        to: 200,
        facts: [{ type: 'call-started', ref: 't1', tool: 'Bash', summary: 'Wait' }],
      },
      {
        from: 200,
        to: 300,
        facts: [
          { type: 'task-started', task: { id: 'b1', type: 'shell' }, ref: 't1' },
          { type: 'call-ended', ref: 't1', outcome: 'done' },
        ],
      },
      {
        from: 300,
        to: 400,
        facts: [{ type: 'call-started', ref: 't2', tool: 'Agent', summary: 'Count' }],
      },
      {
        from: 400,
        to: 500,
        facts: [
          { type: 'task-started', task: TASK, ref: 't2' },
          { type: 'call-ended', ref: 't2', outcome: 'done' },
        ],
      },
    ]);

    expect(await history(KEY, { task: 'b1' })).toEqual({ items: [] });
    expect(await history(KEY, { task: 'nobody' })).toEqual({ items: [] });
    expect(await history(KEY, { task: 'a1' })).toEqual({ items: [] });
    await expect(history(KEY, { task: 'a1', before: 'h1:c1:b1:0' })).rejects.toMatchObject({
      code: 'unknown-id',
    });
    await expect(
      history(KEY, { task: 'a1', before: `${activity.cursor()}` }),
    ).rejects.toMatchObject({
      code: 'unknown-id',
    });
  });

  it("tells a task's finish only in the conversation it started in", async () => {
    record(['c1', 'c2'], [started('c1', at(0)), started('c2', at(5), 'fresh')]);
    keep('c1', [
      { from: 0, to: 100, facts: [{ type: 'prompt-taken', prompt: 'start', turn: 'p1' }] },
      {
        from: 100,
        to: 200,
        facts: [{ type: 'call-started', ref: 't1', tool: 'Agent', summary: 'Count' }],
      },
      {
        from: 200,
        to: 300,
        facts: [
          { type: 'task-started', task: TASK, ref: 't1' },
          { type: 'call-ended', ref: 't1', outcome: 'done' },
        ],
      },
    ]);
    keep('c2', [
      { from: 0, to: 100, facts: [{ type: 'task-finished', id: 'a1', lastMessage: 'Counted.' }] },
      { from: 100, to: 200, facts: [{ type: 'prompt-taken', turn: 'p2', byAgent: true }] },
    ]);

    expect((await history(KEY)).items.map(shortly)).toEqual([
      'prompt start',
      'tool-started t1',
      'task-started a1',
      'tool-finished t1',
      'began c2 fresh',
      'prompt agent',
    ]);
  });
});

describe("a prompt's source", () => {
  it("is the app's for a turn it recorded as the app's, the agent's for its own, else the terminal's", async () => {
    record(['c1'], [started('c1', at(0))]);
    keep('c1', [
      { from: 0, to: 100, facts: [{ type: 'prompt-taken', prompt: 'sent', turn: 'p1' }] },
      { from: 100, to: 200, facts: [{ type: 'prompt-taken', prompt: 'typed', turn: 'p2' }] },
      {
        from: 200,
        to: 300,
        facts: [{ type: 'prompt-taken', prompt: '<task-notification>', turn: 'p3', byAgent: true }],
      },
    ]);
    appTurns.add('p1');

    expect(
      (await history(KEY)).items.map((item) => (item.type === 'prompt' ? item.source : item.type)),
    ).toEqual(['app', 'terminal', 'agent']);
  });
});

describe('a conversation boundary, live and in history', () => {
  const NOTE_AT = at(5);
  const spanIn = (conversation: string, from: number): RecordSpan => ({
    conversation,
    from,
    to: from + 100,
  });

  /** A live session of the key in its first conversation, its record begun at its start. */
  function liveIn(conversation: string): void {
    record([conversation], [started(conversation, at(0))]);
    live.add(KEY);
    keep(conversation, []);
    activity.told(KEY, [
      { type: 'conversation', conversationId: conversation },
      { type: 'record-begun', conversation, from: 0 },
    ]);
  }

  /** A turn told live in a conversation, and written in its record, from an offset. */
  function tellTurn(conversation: string, from: number, turn: string, text: string): void {
    const double = doubles[conversation] as RecordDouble;
    for (const entry of turnEntries(from, turn, text, at(1))) double.append(entry);
    activity.told(KEY, [
      { type: 'prompt-taken', prompt: `ask ${text}`, turn },
      { type: 'recorded', anchor: { prompt: turn }, span: spanIn(conversation, from) },
      { type: 'message', text, recordedAt: at(1), turn, span: spanIn(conversation, from + 100) },
      { type: 'turn-ended' },
      { type: 'recorded', anchor: { turnEnd: true }, span: spanIn(conversation, from + 200) },
    ]);
  }

  /** A launch's move to a new conversation, as the units of work record and note it, then its start. */
  function freshStart(to: string, reason: 'fresh' | 'fresh-on-request' = 'fresh-on-request'): void {
    const current = records.get(KEY) as HistoryRecord;
    const left = current.conversationId;
    record(
      [...current.earlierConversations, left, to],
      [...current.history, started(to, NOTE_AT, reason)],
    );
    keep(to, []);
    activity.beginning(KEY, to, { left, reason, at: NOTE_AT });
    activity.told(KEY, [
      { type: 'conversation', conversationId: to },
      { type: 'record-begun', conversation: to, from: 0 },
    ]);
  }

  /** The agent's own move (a /clear), the record moved after it. */
  function cleared(to: string): void {
    keep(to, []);
    activity.told(KEY, [{ type: 'conversation', conversationId: to }]);
    moved.set(KEY, to);
    const current = records.get(KEY) as HistoryRecord;
    record([...current.earlierConversations, current.conversationId, to], current.history);
    activity.told(KEY, [{ type: 'record-begun', conversation: to, from: 0 }]);
  }

  const reader = { history: (key: string, options?: { before?: string }) => history(key, options) };

  it("the conversation the key's last live marker named, neither the record nor the session listing it yet: its marker alone, cleared, no time", async () => {
    liveIn('c1');
    tellTurn('c1', 0, 'p1', 'One.');
    activity.told(KEY, [{ type: 'conversation', conversationId: 'c2' }]);

    const items = await allPages();

    expect(items.map(shortly)).toEqual([
      'prompt ask One.',
      'message One.',
      'turn-ended',
      'began c2 cleared',
    ]);
    expect(items.at(-1)).not.toHaveProperty('at');
  });

  it('the live current conversation with no record, the only one: nothing', async () => {
    record(['c2'], [started('c2', at(5))]);
    live.add(KEY);

    expect(await history(KEY)).toEqual({ items: [] });
  });

  it.each<[string, (events: readonly LiveActivityEvent[]) => string]>([
    ["the head's place", () => 'h1:c2:head'],
    [
      "a live cursor whose next held event is the conversation's live marker",
      (events) => {
        const marker = events.findIndex((event) => event.type === 'conversation-began');
        return (events[marker - 1] as LiveActivityEvent).cursor;
      },
    ],
  ])(
    'a page ending before the head of the live current conversation with no record (%s): the older ones alone',
    async (_, before) => {
      liveIn('c1');
      const events = followed();
      tellTurn('c1', 0, 'p1', 'One.');
      freshStart('c2');
      delete doubles.c2;

      expect((await history(KEY, { before: before(events) })).items.map(shortly)).toEqual([
        'prompt ask One.',
        'message One.',
        'turn-ended',
      ]);
    },
  );

  it("names the place before a conversation's head for the unit it begins; a page there holds no marker of it; a page at its start holds it, alone when nothing of it precedes", async () => {
    record(
      ['c1', 'c2', 'c3'],
      [started('c1', at(0)), started('c2', at(5), 'fresh'), started('c3', at(9), 'fresh')],
    );
    // An entry of c1 that does not fit beside the newer conversations: the page stops at c2's head.
    keep('c1', [
      {
        from: 0,
        to: 100,
        at: at(1),
        facts: [{ type: 'message', text: 'b'.repeat(ACTIVITY_PAGE_BYTES - 500), turn: 'p1' }],
      },
    ]);
    keep('c2', turnEntries(0, 'p2', 'Two.'));
    keep('c3', turnEntries(0, 'p3', 'Three.'));

    const first = await history(KEY);

    expect(first.items.map(shortly)).toEqual([
      'began c2 fresh',
      'prompt ask Two.',
      'message Two.',
      'turn-ended',
      'began c3 fresh',
      'prompt ask Three.',
      'message Three.',
      'turn-ended',
    ]);
    expect(first.before).toBe('h1:c2:head');
    const older = await history(KEY, { before: 'h1:c2:head' });
    expect(older.items.map((item) => item.type)).toEqual(['message']);
    expect(older).not.toHaveProperty('before');

    liveIn('c1');
    const events = followed();
    freshStart('c2', 'fresh');
    expect((await history(KEY)).items.map(shortly).slice(-1)).toEqual(['began c2 fresh']);
    tellTurn('c2', 0, 'p2', 'Two.');
    const marker = events.find((event) => event.type === 'conversation-began') as LiveActivityEvent;
    expect((await history(KEY, { before: marker.cursor })).items.map(shortly).slice(-1)).toEqual([
      'began c2 fresh',
    ]);
  });

  it("through a live marker's cursor, the marker in the page; through the cursor before it, not; every cursor through it exactly", async () => {
    liveIn('c1');
    const events = followed();
    tellTurn('c1', 0, 'p1', 'One.');
    freshStart('c2');
    tellTurn('c2', 0, 'p2', 'Two.');

    for (const [index, event] of events.entries()) {
      const page = await historyThrough(reader, KEY, event.cursor);
      const [told, read] = sameAsLive(events.slice(0, index + 1), page);
      expect(read).toEqual(told);
    }
    expect(events.map((event) => event.type)).toContain('conversation-began');
  });

  it.each([
    ['after the history the join read', false],
    ['before it', true],
  ])(
    'the join holds each move once, in place: a fresh start and a /clear %s',
    async (_, movesFirst) => {
      liveIn('c1');
      tellTurn('c1', 0, 'p1', 'One.');
      const moves = () => {
        freshStart('c2');
        tellTurn('c2', 0, 'p2', 'Two.');
        cleared('c3');
        tellTurn('c3', 0, 'p3', 'Three.');
      };
      if (movesFirst) moves();
      const events: LiveActivityEvent[] = [];
      let page: Promise<Readonly<Record<string, unknown>>[]> | undefined;
      activity.follow(
        KEY,
        (event) => events.push(event),
        (snapshot) => {
          page = historyThrough(reader, KEY, snapshot.cursor);
        },
      );
      if (!movesFirst) moves();

      const whole = await historyThrough(reader, KEY);
      const [joined, read] = sameAsLive([...((await page) ?? []), ...events], whole);

      expect(joined).toEqual(read);
      expect(joined.filter((item) => item.type === 'conversation-began')).toEqual([
        expect.objectContaining({ conversation: 'c2', reason: 'fresh-on-request' }),
        expect.objectContaining({ conversation: 'c3', reason: 'cleared' }),
      ]);
      expect(joined.map((item) => item.conversation)).toEqual([
        'c1',
        'c1',
        'c1',
        'c2',
        'c2',
        'c2',
        'c2',
        'c3',
        'c3',
        'c3',
        'c3',
      ]);
    },
  );

  it.each<[HistoryEntry['reason']]>([['fresh'], ['fresh-on-request'], ['conversation-gone']])(
    'one reason, live and in history: a start %s gives the same reason and time',
    async (reason) => {
      const entry = started('c2', at(5), reason);
      record(['c1', 'c2'], [started('c1', at(0)), entry]);
      keep('c1', turnEntries(0, 'p1', 'One.'));
      keep('c2', turnEntries(0, 'p2', 'Two.'));
      const events = followed();

      activity.beginning(KEY, 'c2', {
        left: 'c1',
        reason: reason as 'fresh' | 'fresh-on-request' | 'conversation-gone',
        at: entry.at,
      });
      activity.told(KEY, [{ type: 'conversation', conversationId: 'c2' }]);
      const inHistory = (await allPages()).find((item) => item.type === 'conversation-began');

      const pick = (item: object | undefined) => {
        const { reason: why, at: when } = (item ?? {}) as { reason?: string; at?: string };
        return { reason: why, at: when };
      };
      expect(pick(events[0])).toEqual(pick(inHistory));
      expect(pick(inHistory)).toEqual({ reason, at: at(5) });
    },
  );
});
