import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Activity, createActivity } from '../../src/server/activity/activity.ts';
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
