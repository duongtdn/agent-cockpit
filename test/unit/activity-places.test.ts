import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Activity, createActivity } from '../../src/server/activity/activity.ts';
import type { ActivityFact } from '../../src/server/activity/mapping.ts';
import { ACTIVITY_RECORD_WAIT_MS } from '../../src/server/activity/order.ts';
import { CONVERSATION_HEAD } from '../../src/server/activity/stream.ts';
import type { Asks } from '../../src/server/asks/asks.ts';
import type { AskContent, RecordSpan } from '../../src/server/driver.ts';
import type { LiveActivityEvent } from '../../src/shared/activity.ts';
import { createTestAsks } from '../support/sessions-doubles.ts';

/**
 * The place in the agent's record each live event keeps: what history
 * gives before it. An event read from an entry, or let out by one, is placed
 * at that entry, counted among the entry's events; any other at the key's
 * read place, the end of the last entry heard.
 */

const KEY = 'chapter-1';
const C2 = 'c2';
const LIST: AskContent = {
  kind: 'permission',
  tool: 'Bash',
  input: { command: 'ls', description: 'List the folder' },
  description: 'List the folder',
};

/** The entries of the design's picture, ten bytes each from byte 390. */
const E = { e39: 390, e40: 400, e41: 410, e42: 420, e43: 430 } as const;
const span = (from: number, conversation = C2): RecordSpan => ({
  conversation,
  from,
  to: from + 10,
});

let asks: Asks;
let activity: Activity;
let events: LiveActivityEvent[];

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-03T10:00:00.000Z') });
  asks = createTestAsks();
  activity = createActivity({ session: () => undefined, conversationOf: () => C2, asks });
  events = [];
  activity.follow(KEY, (event) => events.push(event));
});

afterEach(() => {
  activity.close();
  asks.close();
  vi.useRealTimers();
});

const tell = (...facts: ActivityFact[]): void => activity.told(KEY, facts as never);

/** The place each event of these types keeps, in order. */
function placesOf(...types: LiveActivityEvent['type'][]) {
  return events
    .filter((event) => types.length === 0 || types.includes(event.type))
    .map((event) => {
      const kept = activity.placeBefore(KEY, event.cursor);
      return kept === undefined
        ? undefined
        : { conversation: kept.conversation, offset: kept.offset, k: kept.k };
    });
}

/** A turn's prompt, read at e39. */
function prompt(): void {
  tell(
    { type: 'record-begun', conversation: C2, from: 0 },
    { type: 'prompt-taken', prompt: 'Go', turn: 'p1' },
    { type: 'recorded', anchor: { prompt: 'p1' }, span: span(E.e39) },
  );
}

/** The picture: a text, a call, an `Agent` call's result, the stop. */
function picture(between?: () => void): void {
  prompt();
  tell({ type: 'message', text: 'A', turn: 'p1', span: span(E.e40) });
  tell(
    { type: 'call-started', ref: 't1', tool: 'Agent', summary: 'Count' },
    { type: 'recorded', anchor: { call: 't1' }, span: span(E.e41) },
  );
  between?.();
  tell(
    { type: 'task-started', task: { id: 'a1', type: 'general-purpose' }, ref: 't1' },
    { type: 'call-ended', ref: 't1', outcome: 'done' },
    { type: 'recorded', anchor: { result: 't1' }, span: span(E.e42) },
    { type: 'turn-ended' },
    { type: 'recorded', anchor: { turnEnd: true }, span: span(E.e43) },
  );
}

const at = (offset: number | undefined, k = 0, conversation = C2) => ({ conversation, offset, k });

describe('the place each live event keeps', () => {
  it("is its entry's, counted among the entry's events: the design's picture", () => {
    picture();

    expect(
      placesOf('message', 'tool-started', 'task-started', 'tool-finished', 'turn-ended'),
    ).toEqual([at(E.e40), at(E.e41), at(E.e42, 0), at(E.e42, 1), at(E.e43)]);
  });

  it("is the read place for an ask told between two entries, not counted in the next entry's events", () => {
    picture(() => {
      asks.open(KEY, LIST, { answerable: 'app', handOff: () => 'written' });
    });

    expect(placesOf('ask-opened')).toEqual([at(E.e42)]);
    expect(placesOf('task-started', 'tool-finished')).toEqual([at(E.e42, 0), at(E.e42, 1)]);
  });

  it('is the read place for a fact the bound let out, and for a withdrawn prompt’s interruption', () => {
    prompt();
    tell({ type: 'message', text: 'A', turn: 'p1', span: span(E.e40) });
    tell({ type: 'call-started', ref: 't1', tool: 'Bash', summary: 'Run' });
    vi.advanceTimersByTime(ACTIVITY_RECORD_WAIT_MS);
    tell({ type: 'prompt-taken', prompt: 'Next', turn: 'p2' }, { type: 'prompt-withdrawn' });

    expect(placesOf('tool-started', 'interrupted')).toEqual([at(E.e41), at(E.e41)]);
    expect(
      events
        .filter((event) => event.type === 'tool-started')
        .map((event) => activity.placeBefore(KEY, event.cursor)?.by),
    ).toEqual(['read-place']);
    expect(
      events
        .filter((event) => event.type === 'message')
        .map((event) => activity.placeBefore(KEY, event.cursor)?.by),
    ).toEqual(['entry']);
  });

  it("is never before the last event's: a call's start let out by an entry read before a later text takes the text's place", () => {
    prompt();
    tell({ type: 'recorded', anchor: { call: 't1' }, span: span(E.e41) });
    tell({ type: 'message', text: 'B', turn: 'p1', span: span(E.e42) });
    tell({ type: 'call-started', ref: 't1', tool: 'Bash', summary: 'Run' });

    expect(placesOf('message', 'tool-started')).toEqual([at(E.e42), at(E.e42)]);
  });

  it("is where the session's reading of the record began, before any entry was read: a resumed conversation's size", () => {
    tell({ type: 'record-begun', conversation: C2, from: 1000 });
    asks.open(KEY, LIST, { answerable: 'app', handOff: () => 'written' });

    expect(placesOf('ask-opened')).toEqual([at(1000)]);
  });

  it("is the record's end once the session is gone: an event told after it takes it", () => {
    picture();
    const ask = asks.open(KEY, LIST, { answerable: 'app', handOff: () => 'written' });
    activity.gone(KEY);
    asks.settle(ask.id, 'cancelled');

    expect(placesOf('ask-opened', 'ask-settled')).toEqual([at(E.e43 + 10), at(undefined)]);
  });

  it("of two calls denied in one batch: both at the last call's result, one after the other", () => {
    prompt();
    tell(
      { type: 'call-started', ref: 'a', tool: 'Bash', summary: 'Run a' },
      { type: 'recorded', anchor: { call: 'a' }, span: span(E.e40) },
      { type: 'call-started', ref: 'b', tool: 'Bash', summary: 'Run b' },
      { type: 'recorded', anchor: { call: 'b' }, span: span(E.e41) },
      {
        type: 'batch-ended',
        calls: [
          { ref: 'a', response: 'No.' },
          { ref: 'b', response: 'No.' },
        ],
      },
      { type: 'recorded', anchor: { result: 'a' }, span: span(E.e42) },
      { type: 'recorded', anchor: { result: 'b' }, span: span(E.e43) },
    );

    expect(placesOf('tool-finished')).toEqual([at(E.e43, 0), at(E.e43, 1)]);
  });

  it("of a move to a new conversation: the marker before the new one's head; what follows, at its start, the head included", () => {
    picture();
    activity.beginning(KEY, 'c3', { left: C2, reason: 'fresh', at: '2026-12-03T09:59:00.000Z' });
    tell({ type: 'conversation', conversationId: 'c3' });
    asks.open(KEY, LIST, { answerable: 'app', handOff: () => 'written' });
    tell({ type: 'record-begun', conversation: 'c3', from: 0 });
    asks.open(KEY, LIST, { answerable: 'app', handOff: () => 'written' });

    expect(placesOf('conversation-began', 'ask-opened')).toEqual([
      { conversation: 'c3', offset: CONVERSATION_HEAD, k: 0 },
      { conversation: 'c3', offset: 0, k: 0 },
      { conversation: 'c3', offset: 0, k: 0 },
    ]);
  });

  it('of a launch that left a conversation this process never told, read before the move is: never back, the move told before anything of the new one', () => {
    // A process started after the key's last session ended: it launches anew, its first facts the record's.
    activity.close();
    activity = createActivity({ session: () => undefined, conversationOf: () => 'c3', asks });
    events = [];
    activity.follow(KEY, (event) => events.push(event));
    activity.beginning(KEY, 'c3', { left: C2, reason: 'fresh', at: '2026-12-03T09:59:00.000Z' });

    tell({ type: 'record-begun', conversation: 'c3', from: 0 });
    tell({ type: 'interrupted' });
    tell({ type: 'conversation', conversationId: 'c3' });
    asks.open(KEY, LIST, { answerable: 'app', handOff: () => 'written' });

    expect(events.map(({ type, conversation }) => [type, conversation])).toEqual([
      ['interrupted', C2],
      ['conversation-began', 'c3'],
      ['ask-opened', 'c3'],
    ]);
    expect(placesOf('conversation-began', 'ask-opened')).toEqual([
      { conversation: 'c3', offset: CONVERSATION_HEAD, k: 0 },
      { conversation: 'c3', offset: 0, k: 0 },
    ]);
  });
});
