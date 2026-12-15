import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Activity, createActivity } from '../../src/server/activity/activity.ts';
import { ACTIVITY_BUFFER_BYTES } from '../../src/server/activity/stream.ts';
import type { AnswerHandOff, Asks } from '../../src/server/asks/asks.ts';
import type { AskContent } from '../../src/server/driver.ts';
import type { ChannelRecord } from '../../src/server/sessions/session-channels.ts';
import type { LiveActivityEvent } from '../../src/shared/activity.ts';
import type { ChannelRequest } from '../../src/shared/channel.ts';
import type { Session } from '../../src/shared/session.ts';
import type { ActivityServerMessage } from '../../src/shared/wire.ts';
import { createTestAsks } from '../support/sessions-doubles.ts';

/** The activity unit: the snapshot it gives, the asks and channel calls it tells, and its close. */

const KEY = 'chapter-1';
const OTHER = 'chapter-2';
const CONVERSATION = '6f1c2f0e-3b1a-4c66-9d57-0a4b8a3e5c11';
const SINCE = '2026-12-03T10:00:00.000Z';

const LIST: AskContent = {
  kind: 'permission',
  tool: 'Bash',
  input: { command: 'ls', description: 'List the folder' },
  description: 'List the folder',
};

const handOff: AnswerHandOff = () => 'written';

/** A channel's records and pending requests, as a test feeds them. */
function channelDouble() {
  const listeners = new Set<(record: ChannelRecord) => void>();
  const pending: ChannelRequest[] = [];
  return {
    pending,
    record(record: ChannelRecord) {
      for (const listener of listeners) listener(record);
    },
    get listening() {
      return listeners.size;
    },
    records(listener: (record: ChannelRecord) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    snapshot: () => ({ pending: [...pending], settled: [] }),
  };
}

const request = (id: string, key: string): ChannelRequest => ({
  id,
  message: 'awaitReview',
  kind: 'request',
  input: { summary: 'Two floors.' },
  since: SINCE,
  connection: `conn-${key}`,
  session: { key },
});

let asks: Asks;
let channel: ReturnType<typeof channelDouble>;
let sessions: Map<string, Session>;
let onRead: () => void;
let activity: Activity;

beforeEach(() => {
  asks = createTestAsks();
  channel = channelDouble();
  sessions = new Map();
  onRead = () => {};
  activity = createActivity({
    session: (key) => {
      onRead();
      return sessions.get(key);
    },
    conversationOf: () => CONVERSATION,
    asks,
    channel,
  });
});

afterEach(() => {
  activity.close();
  asks.close();
});

function followed(key = KEY): LiveActivityEvent[] {
  const events: LiveActivityEvent[] = [];
  activity.follow(key, (event) => events.push(event));
  return events;
}

describe("a key's snapshot", () => {
  it("holds its session, its pending asks and its pending channel requests, no other key's", () => {
    sessions.set(KEY, { key: KEY, state: 'busy', since: SINCE });
    const ask = asks.open(KEY, LIST, { answerable: 'app', handOff });
    asks.open(OTHER, LIST, { answerable: 'app', handOff });
    channel.pending.push(request('r1', KEY), request('r2', OTHER));

    expect(activity.snapshot(KEY)).toEqual({
      key: KEY,
      at: expect.any(String),
      session: { key: KEY, state: 'busy', since: SINCE },
      asks: [ask],
      requests: [request('r1', KEY)],
    });
  });

  it('holds no session for a key with none', () => {
    const snapshot = activity.snapshot(OTHER);

    expect(snapshot).toEqual({ key: OTHER, at: expect.any(String), asks: [], requests: [] });
    expect(snapshot).not.toHaveProperty('session');
  });
});

describe('the asks, from the real asks', () => {
  it('tells an ask opened once, though who may answer it changed; its settlement; a new ask after it', () => {
    const events = followed();
    activity.told(KEY, [
      { type: 'prompt-taken', prompt: 'Go', turn: 'p1' },
      { type: 'recorded', anchor: { prompt: 'p1' } },
    ]);

    const ask = asks.open(KEY, LIST, { answerable: 'app', handOff });
    asks.changeAnswering(ask.id, { answerable: 'terminal' });
    asks.settle(ask.id, 'terminal');
    const next = asks.open(KEY, LIST, { answerable: 'app', handOff });

    expect(events.slice(1)).toEqual([
      expect.objectContaining({ type: 'ask-opened', ask, turn: 'p1' }),
      expect.objectContaining({ type: 'ask-settled', id: ask.id, by: 'terminal', turn: 'p1' }),
      expect.objectContaining({ type: 'ask-opened', ask: next }),
    ]);
  });
});

describe('the channel', () => {
  it("tells the records of the key's calls, accepted and refused; a settlement nothing", () => {
    const events = followed();
    const call: ChannelRecord = {
      type: 'call',
      key: KEY,
      ref: 'toolu_1',
      id: 'call-1',
      connection: 'conn-1',
      message: 'awaitReview',
      kind: 'request',
      input: { summary: 'Two floors.', version: 1 },
      arguments: { summary: 'Two floors.' },
      since: SINCE,
      meta: {},
    };
    const refused: ChannelRecord = {
      type: 'refused',
      key: KEY,
      connection: 'conn-1',
      message: 'publishModel',
      kind: 'notice',
      arguments: { rooms: 'none' },
      issues: [{ path: ['rooms'], message: 'Expected an array.' }],
      at: SINCE,
      meta: {},
    };

    // The call's entry recorded first: a record of a call is held until its entry, as its start is.
    activity.told(KEY, [{ type: 'recorded', anchor: { call: 'toolu_1' } }]);
    channel.record(call);
    channel.record(refused);
    channel.record({
      type: 'settled',
      key: KEY,
      id: 'call-1',
      connection: 'conn-1',
      message: 'awaitReview',
      by: 'app',
      at: SINCE,
    });
    channel.record({ ...call, key: OTHER, id: 'call-2' });

    expect(events).toEqual([
      expect.objectContaining({
        type: 'channel-call',
        id: 'call-1',
        call: 'toolu_1',
        input: { summary: 'Two floors.' },
      }),
      expect.objectContaining({
        type: 'channel-call',
        message: 'publishModel',
        input: { rooms: 'none' },
      }),
    ]);
    expect(events[1]).not.toHaveProperty('id');
  });
});

describe('a follow', () => {
  it('of a key never launched is allowed: its events come when its facts do', () => {
    const events = followed('never-launched');

    activity.told('never-launched', [{ type: 'message', text: 'Hello.' }]);

    expect(events).toEqual([
      expect.objectContaining({ type: 'message', key: 'never-launched', text: 'Hello.' }),
    ]);
  });

  it('on the wire: an event told while the snapshot is read is given once, after the opening; one told in a microtask of that read, once, live', async () => {
    activity.told(KEY, [{ type: 'message', text: 'held' }]);
    const opening = activity.cursor();
    onRead = () => {
      onRead = () => {};
      activity.told(KEY, [{ type: 'message', text: 'while read' }]);
      queueMicrotask(() => activity.told(KEY, [{ type: 'message', text: 'in a microtask' }]));
    };
    const sent: ActivityServerMessage[] = [];

    activity.connect(KEY, opening, (message) => sent.push(message));
    await Promise.resolve();

    expect(
      sent.map((message) =>
        message.type === 'activity-opened'
          ? 'opened'
          : message.event.type === 'message'
            ? message.event.text
            : message.event.type,
      ),
    ).toEqual(['opened', 'while read', 'in a microtask']);
  });
});

describe('a connection while the order holds a fact', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens on the present: the snapshot holds an ask whose ask-opened follows once the call's start before it is let out, the same ask, the start stamped when it was heard", () => {
    vi.useFakeTimers({ now: Date.parse(SINCE) });
    activity.told(KEY, [{ type: 'prompt-taken', prompt: 'Go' }]);
    const opening = activity.cursor();
    activity.told(KEY, [{ type: 'call-started', ref: 't1', tool: 'Bash', summary: 'List' }]);
    vi.advanceTimersByTime(200);
    const ask = asks.open(KEY, LIST, { answerable: 'app', handOff });
    const sent: ActivityServerMessage[] = [];

    activity.connect(KEY, opening, (message) => sent.push(message));
    const [opened] = sent;
    expect(opened?.type === 'activity-opened' && opened.snapshot?.asks).toEqual([ask]);
    expect(sent.slice(1)).toEqual([]);

    vi.advanceTimersByTime(100);
    activity.told(KEY, [{ type: 'recorded', anchor: { call: 't1' } }]);

    const events = sent.flatMap((message) => (message.type === 'activity' ? [message.event] : []));
    expect(events.map((event) => event.type)).toEqual(['tool-started', 'ask-opened']);
    expect(events[0]?.at).toBe(SINCE);
    expect(events[1]?.type === 'ask-opened' && events[1].ask.id).toBe(ask.id);
  });
});

describe('the close', () => {
  it('tells nothing after it, and ends its following of the asks and the channel', () => {
    const events = followed();

    activity.close();
    activity.told(KEY, [{ type: 'message', text: 'after' }]);
    asks.open(KEY, LIST, { answerable: 'app', handOff });

    expect(events).toEqual([]);
    expect(channel.listening).toBe(0);
  });
});

describe("a session's end closes what it left open (its next session's events carry nothing of it)", () => {
  const TASK = { id: 'a1', type: 'general-purpose', description: 'Count files' };
  /** Session 1: a prompt, a call and a task, each let out by its entry. */
  function firstSession(): void {
    activity.told(KEY, [
      { type: 'prompt-taken', prompt: 'Go', turn: 'p1' },
      { type: 'recorded', anchor: { prompt: 'p1' } },
      { type: 'call-started', ref: 't1', tool: 'Bash', summary: 'Run' },
      { type: 'recorded', anchor: { call: 't1' } },
      { type: 'task-started', task: TASK, ref: 't0' },
      { type: 'recorded', anchor: { result: 't0' } },
    ]);
  }

  it("tells no stale turn and no finish of the last session's task in the next", () => {
    const events = followed();
    firstSession();
    const told = events.length;

    activity.gone(KEY);
    activity.told(KEY, [
      { type: 'conversation', conversationId: 'c-next' },
      { type: 'compaction-ended', done: { trigger: 'manual' } },
      { type: 'recorded', anchor: { compaction: true } },
      { type: 'tasks', running: [] },
      { type: 'call-ended', ref: 't1', outcome: 'done' },
      { type: 'recorded', anchor: { result: 't1' } },
    ]);

    expect(events.slice(told)).toEqual([
      {
        type: 'conversation-began',
        key: KEY,
        conversation: 'c-next',
        reason: 'cleared',
        at: expect.any(String),
        cursor: expect.any(String),
      },
      {
        type: 'compacted',
        key: KEY,
        conversation: 'c-next',
        at: expect.any(String),
        cursor: expect.any(String),
        trigger: 'manual',
      },
    ]);
  });

  it('lets out what was held first, under its turn, and tells nothing for what it closes', () => {
    const events = followed();
    firstSession();
    activity.told(KEY, [{ type: 'call-started', ref: 't2', tool: 'Bash', summary: 'Run t2' }]);
    const told = events.length;

    activity.gone(KEY);

    expect(events.slice(told)).toEqual([
      expect.objectContaining({ type: 'tool-started', call: 't2', turn: 'p1' }),
    ]);
  });

  it('keeps the asks told: one settled after it is still told settled', () => {
    const events = followed();
    firstSession();
    const ask = asks.open(KEY, LIST, { answerable: 'app', handOff });

    activity.gone(KEY);
    asks.settle(ask.id, 'cancelled');

    expect(events.map((event) => event.type).slice(-2)).toEqual(['ask-opened', 'ask-settled']);
    expect(events.at(-1)).toMatchObject({ type: 'ask-settled', id: ask.id, by: 'cancelled' });
  });

  it("keeps the conversation: an event before the next session names its own is of the last one's", () => {
    const events = followed();
    firstSession();

    activity.gone(KEY);
    activity.told(KEY, [
      { type: 'compaction-ended', done: { trigger: 'manual' } },
      { type: 'recorded', anchor: { compaction: true } },
    ]);

    expect(events.at(-1)).toMatchObject({ type: 'compacted', conversation: CONVERSATION });
  });
});

describe("the server's follow with a snapshot handler", () => {
  it('is given the snapshot once, in the call, before the held events, at the place before the oldest held', () => {
    activity.told(KEY, [
      { type: 'prompt-taken', prompt: 'Go', turn: 'p1' },
      { type: 'recorded', anchor: { prompt: 'p1' } },
      { type: 'message', text: 'Hello.', turn: 'p1' },
    ]);
    const given: (['snapshot', unknown] | ['event', LiveActivityEvent])[] = [];

    activity.follow(
      KEY,
      (event) => given.push(['event', event]),
      (snapshot) => given.push(['snapshot', snapshot]),
    );

    const [first, ...rest] = given;
    const oldest = rest[0]?.[1] as LiveActivityEvent;
    const place = Number(oldest.cursor.slice(oldest.cursor.lastIndexOf('.') + 1));
    expect(first).toEqual([
      'snapshot',
      {
        key: KEY,
        at: expect.any(String),
        asks: [],
        requests: [],
        cursor: `${oldest.cursor.slice(0, oldest.cursor.lastIndexOf('.'))}.${place - 1}`,
      },
    ]);
    expect(rest.map(([kind]) => kind)).toEqual(['event', 'event']);
  });

  it("of a quiet key: the snapshot at the stream's newest place; with no handler, the events alone", () => {
    activity.told(OTHER, [
      { type: 'compaction-ended', done: { trigger: 'manual' } },
      { type: 'recorded', anchor: { compaction: true } },
    ]);
    const snapshots: unknown[] = [];

    activity.follow(
      KEY,
      () => {},
      (snapshot) => snapshots.push(snapshot),
    );
    const events = followed(OTHER);

    expect(snapshots).toEqual([expect.objectContaining({ key: KEY, cursor: activity.cursor() })]);
    expect(events.map((event) => event.type)).toEqual(['compacted']);
  });
});

describe("a key's move to a new conversation, told live", () => {
  const RUN_AT = '2026-12-03T09:59:00.000Z';
  const note = { left: CONVERSATION, reason: 'fresh-on-request' as const, at: RUN_AT };
  const markers = (events: readonly LiveActivityEvent[]) =>
    events.flatMap((event) =>
      event.type === 'conversation-began' ? [[event.conversation, event.reason]] : [],
    );

  it("tells the launch's reason for the conversation its note names", () => {
    const events = followed();
    activity.told(KEY, [{ type: 'message', text: 'Before.' }]);

    activity.beginning(KEY, 'c2', note);
    activity.told(KEY, [{ type: 'conversation', conversationId: 'c2' }]);

    expect(events.at(-1)).toEqual({
      type: 'conversation-began',
      key: KEY,
      conversation: 'c2',
      reason: 'fresh-on-request',
      at: RUN_AT,
      cursor: expect.any(String),
    });
  });

  it("holds a launching session's facts until its start is confirmed; drops them, with the launch's note, when it fails", () => {
    const events = followed();
    activity.told(KEY, [{ type: 'message', text: 'Before.' }]);

    activity.launching(KEY);
    activity.beginning(KEY, 'c2', note);
    activity.told(KEY, [
      { type: 'conversation', conversationId: 'c2' },
      { type: 'prompt-taken', prompt: 'Go' },
    ]);
    expect(events.map((event) => event.type)).toEqual(['message']);
    activity.launchFailed(KEY, 'c2');

    activity.launching(KEY);
    activity.beginning(KEY, CONVERSATION, undefined);
    activity.told(KEY, [{ type: 'conversation', conversationId: CONVERSATION }]);
    activity.launched(KEY);
    activity.told(KEY, [{ type: 'prompt-taken', prompt: 'Again' }]);

    expect(events.map((event) => [event.type, event.conversation])).toEqual([
      ['message', CONVERSATION],
      ['prompt', CONVERSATION],
    ]);
  });

  it('keeps, when a resume fails, the note of the earlier launch that began the conversation: its agent ended before naming it', () => {
    const events = followed();
    activity.launching(KEY);
    activity.beginning(KEY, 'c2', note);
    activity.launched(KEY);
    activity.gone(KEY);

    activity.launching(KEY);
    activity.beginning(KEY, 'c2', undefined);
    activity.launchFailed(KEY, undefined);

    activity.launching(KEY);
    activity.beginning(KEY, 'c2', undefined);
    activity.launched(KEY);
    activity.told(KEY, [{ type: 'conversation', conversationId: 'c2' }]);

    expect(events).toEqual([
      expect.objectContaining({
        type: 'conversation-began',
        conversation: 'c2',
        reason: 'fresh-on-request',
      }),
    ]);
  });

  it("tells a launching session's facts, in order, once its start is confirmed", () => {
    const events = followed();
    activity.launching(KEY);
    activity.beginning(KEY, 'c2', note);
    activity.told(KEY, [{ type: 'conversation', conversationId: 'c2' }]);
    expect(events).toEqual([]);

    activity.launched(KEY);

    expect(markers(events)).toEqual([['c2', 'fresh-on-request']]);
  });

  it("drops a note at the key's next launch and at its removal: a later move is cleared", () => {
    const events = followed();
    activity.told(KEY, [{ type: 'message', text: 'Before.' }]);

    // A launch in c2 that failed before its agent reported; the next launch resumes c1.
    activity.beginning(KEY, 'c2', note);
    activity.beginning(KEY, CONVERSATION, undefined);
    activity.told(KEY, [{ type: 'conversation', conversationId: 'c2' }]);
    activity.told(KEY, [{ type: 'conversation', conversationId: 'c3' }]);

    expect(markers(events)).toEqual([
      ['c2', 'cleared'],
      ['c3', 'cleared'],
    ]);

    activity.beginning(KEY, 'c4', { ...note, left: 'c3' });
    activity.forget(KEY);
    const after = followed();
    activity.told(KEY, [{ type: 'conversation', conversationId: 'c4' }]);

    expect(markers(after)).toEqual([['c4', 'cleared']]);
  });

  it('waits behind a fact held for the record: after every event of the conversation left, before the new one’s', () => {
    const events = followed();
    activity.told(KEY, [
      { type: 'prompt-taken', prompt: 'Go', turn: 'p1' },
      { type: 'recorded', anchor: { prompt: 'p1' } },
      { type: 'call-started', ref: 't1', tool: 'Bash', summary: 'Run' },
    ]);
    activity.beginning(KEY, 'c2', note);
    activity.told(KEY, [{ type: 'conversation', conversationId: 'c2' }]);
    const before = events.length;

    activity.told(KEY, [
      { type: 'recorded', anchor: { call: 't1' } },
      { type: 'message', text: 'In c2.' },
    ]);

    expect(events.slice(before).map((event) => [event.type, event.conversation])).toEqual([
      ['tool-started', CONVERSATION],
      ['conversation-began', 'c2'],
      ['message', 'c2'],
    ]);
  });

  it('is told when the first fact heard of the key, as after a restart, is still held for the record as the agent moves by itself', () => {
    let conversation = CONVERSATION;
    const taken = createActivity({
      session: () => undefined,
      conversationOf: () => conversation,
      asks,
    });
    const events: LiveActivityEvent[] = [];
    taken.follow(KEY, (event) => events.push(event));

    taken.told(KEY, [{ type: 'turn-ended', lastMessage: 'Done.' }]);
    conversation = 'c2';
    taken.told(KEY, [{ type: 'conversation', conversationId: 'c2' }]);
    taken.told(KEY, [{ type: 'recorded', anchor: { turnEnd: true } }]);
    taken.close();

    expect(markers(events)).toEqual([['c2', 'cleared']]);
  });

  it('is told at once when nothing is held', () => {
    const events = followed();
    activity.told(KEY, [{ type: 'message', text: 'Before.' }]);

    activity.told(KEY, [{ type: 'conversation', conversationId: 'c2' }]);

    expect(events.at(-1)).toMatchObject({ type: 'conversation-began', conversation: 'c2' });
  });

  it("is held as any event: replayed after a cursor before it, kept past the session's end, counted in the key's bytes", () => {
    const events = followed();
    activity.told(KEY, [{ type: 'message', text: 'Before.' }]);
    const beforeIt = events.at(-1)?.cursor as string;
    activity.told(KEY, [{ type: 'conversation', conversationId: 'c2' }]);
    activity.gone(KEY);

    const sent: ActivityServerMessage[] = [];
    activity.connect(KEY, beforeIt, (message) => sent.push(message));
    expect(
      sent.flatMap((message) => (message.type === 'activity' ? [message.event.type] : [])),
    ).toEqual(['conversation-began']);

    const big = 'x'.repeat(Math.floor(ACTIVITY_BUFFER_BYTES / 3));
    activity.told(KEY, [
      { type: 'message', text: big },
      { type: 'message', text: big },
      { type: 'message', text: big },
    ]);
    const held: LiveActivityEvent[] = [];
    activity.follow(KEY, (event) => held.push(event));
    expect(held.map((event) => event.type)).toEqual(['message', 'message']);
  });
});
