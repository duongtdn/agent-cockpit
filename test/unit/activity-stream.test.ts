import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ACTIVITY_BUFFER_BYTES,
  type ActivityPresent,
  type ActivityStream,
  createActivityStream,
} from '../../src/server/activity/stream.ts';
import type {
  ActivityEvent,
  ActivitySnapshot,
  LiveActivityEvent,
} from '../../src/shared/activity.ts';
import type { ActivityServerMessage } from '../../src/shared/wire.ts';

/** The buffer of each key's live activity, its cursor, and what a follow or a connection is given. */

const BOUND = ACTIVITY_BUFFER_BYTES;
const AT = '2026-12-03T10:00:00.000Z';

let stream: ActivityStream;
let thrown: unknown[];

beforeEach(() => {
  thrown = [];
  stream = createActivityStream({ handlerThrew: (error) => thrown.push(error) });
});

afterEach(() => stream.close());

/** A message of the key's, of a text. */
function message(text: string, key = 'k'): ActivityEvent {
  return { type: 'message', key, conversation: 'c1', at: AT, text };
}

/** Appends a message, giving the event as held. */
function append(text: string, key = 'k'): LiveActivityEvent {
  const live = stream.append(message(text, key));
  if (live === undefined) throw new Error('The stream held nothing.');
  return live;
}

/** The place a cursor names in its stream. */
function placeOf(cursor: string): number {
  return Number(cursor.slice(cursor.lastIndexOf('.') + 1));
}

function texts(events: readonly LiveActivityEvent[]): string[] {
  return events.map((event) => (event.type === 'message' ? event.text : event.type));
}

function snapshotOf(key: string): ActivityPresent {
  return { key, at: AT, asks: [], requests: [] };
}

/** The snapshot a connection opens with: where the key stands, and the place its events follow. */
function snapshotAt(key: string, cursor: string): ActivitySnapshot {
  return { ...snapshotOf(key), cursor };
}

/** Connects to a key's stream as the wire does, the messages kept in order. */
function connect(
  key: string,
  after?: string,
): { messages: ActivityServerMessage[]; stop: () => void } {
  const messages: ActivityServerMessage[] = [];
  const stop = stream.connect(
    key,
    after,
    () => snapshotOf(key),
    (sent) => messages.push(sent),
  );
  return { messages, stop };
}

describe('the cursor', () => {
  it("counts one place per event across every key, in this process's own stream", () => {
    const cursors = [append('a', 'j'), append('b', 'k'), append('c', 'j'), append('d', 'k')].map(
      (event) => event.cursor,
    );
    const other = createActivityStream({ handlerThrew: () => {} });

    expect(cursors.map(placeOf)).toEqual([1, 2, 3, 4]);
    expect(new Set(cursors.map((cursor) => cursor.slice(0, cursor.lastIndexOf('.'))))).toEqual(
      new Set([stream.epoch]),
    );
    expect(other.epoch).not.toBe(stream.epoch);
    other.close();
  });
});

describe('the bound of a key’s buffer', () => {
  it('counts the bytes of each event as the wire sends it, not its characters', () => {
    const emoji = '😀'.repeat(Math.floor((BOUND * 0.6) / 4));
    append(`1${emoji}`);
    append(`2${emoji}`);
    expect(texts(stream.held('k')).map((text) => text[0])).toEqual(['2']);

    const ascii = 'a'.repeat(Math.floor(BOUND * 0.3));
    append(`3${ascii}`, 'j');
    append(`4${ascii}`, 'j');
    expect(texts(stream.held('j')).map((text) => text[0])).toEqual(['3', '4']);
  });

  it('lets the oldest go until the newest fits, and says up to where', () => {
    const third = 'a'.repeat(Math.floor(BOUND * 0.3));
    const [first, , third_] = [append(`1${third}`), append(`2${third}`), append(`3${third}`)];
    append(`4${third}`);

    expect(texts(stream.held('k')).map((text) => text[0])).toEqual(['2', '3', '4']);
    expect(stream.droppedUpTo('k')).toBe(placeOf(first.cursor));

    append(`5${'a'.repeat(Math.floor(BOUND * 0.65))}`);

    expect(texts(stream.held('k')).map((text) => text[0])).toEqual(['4', '5']);
    expect(stream.droppedUpTo('k')).toBe(placeOf(third_.cursor));
  });

  it('always holds the newest event, alone when it is over the bound', () => {
    append('small');
    append('small too');
    append(`big${'a'.repeat(Math.floor(BOUND * 1.5))}`);

    expect(texts(stream.held('k')).map((text) => text.slice(0, 3))).toEqual(['big']);
  });

  it("is each key's own: one key's events let none of another's go", () => {
    append('of j', 'j');
    for (let index = 0; index < 4; index += 1) append('a'.repeat(Math.floor(BOUND * 0.4)));

    expect(texts(stream.held('j'))).toEqual(['of j']);
    expect(stream.droppedUpTo('j')).toBe(0);
  });
});

describe('a first connection, with no cursor', () => {
  it("opens with the place before the key's oldest event held, and the snapshot at that place, then gives the held events oldest first, then each new one; no gap", () => {
    append('a', 'j');
    append('b', 'k');
    append('c', 'j');
    const { messages } = connect('k');
    const later = append('d', 'k');

    expect(messages).toEqual([
      {
        type: 'activity-opened',
        cursor: `${stream.epoch}.0`,
        snapshot: snapshotAt('k', `${stream.epoch}.0`),
      },
      { type: 'activity', event: stream.held('k')[0] },
      { type: 'activity', event: later },
    ]);
  });

  it('opens with the newest cursor for a key with no event; once its oldest were let go, with the place of the last let go, and no gap', () => {
    append('a', 'j');
    const { messages: quiet } = connect('k');
    for (let index = 0; index < 5; index += 1) append('a'.repeat(Math.floor(BOUND * 0.4)));
    append('last');
    const { messages } = connect('k');

    expect(quiet[0]).toEqual({
      type: 'activity-opened',
      cursor: `${stream.epoch}.1`,
      snapshot: snapshotAt('k', `${stream.epoch}.1`),
    });
    expect(stream.droppedUpTo('k')).toBeGreaterThan(0);
    const from = `${stream.epoch}.${stream.droppedUpTo('k')}`;
    expect(messages[0]).toEqual({
      type: 'activity-opened',
      cursor: from,
      snapshot: snapshotAt('k', from),
    });
    expect(
      messages.slice(1).map((sent) => sent.type === 'activity' && sent.event.type),
    ).not.toContain('gap');
  });
});

describe('a reconnection, with the last cursor received', () => {
  /** Five events of k, the first two let go by the bound, and one of j between them. */
  function turnedOver(): LiveActivityEvent[] {
    const big = 'a'.repeat(Math.floor(BOUND * 0.3));
    const events = [append(`1${big}`), append(`2${big}`), append('j', 'j'), append(`3${big}`)];
    events.push(append(`4${big}`), append(`5${big}`));
    expect(texts(stream.held('k')).map((text) => text[0])).toEqual(['3', '4', '5']);
    return events;
  }

  /**
   * What a connection after a cursor is given once opened: `gap`, or the
   * texts replayed. It opens with the cursor it resumes after, or the newest
   * with a gap.
   */
  function resumed(after: string): string[] | 'gap' {
    const newest = stream.cursor();
    const { messages } = connect('k', after);
    const [opened, ...rest] = messages;
    const events = rest.map((sent) => (sent.type === 'activity' ? sent.event : undefined));
    const gap = events[0]?.type === 'gap';
    expect(opened).toEqual({
      type: 'activity-opened',
      cursor: after,
      snapshot: snapshotAt('k', gap ? newest : after),
    });
    if (gap) {
      expect(events[0]?.cursor).toBe(newest);
      return 'gap';
    }
    return events.map((event) => (event?.type === 'message' ? (event.text[0] ?? '') : '?'));
  }

  it('replays the held events after a held cursor', () => {
    const events = turnedOver();

    expect(resumed(events[4]?.cursor ?? '')).toEqual(['5']);
  });

  it('replays every held event from the cursor of the last let go: nothing after it was lost', () => {
    turnedOver();

    expect(resumed(`${stream.epoch}.${stream.droppedUpTo('k')}`)).toEqual(['3', '4', '5']);
  });

  it('tells a gap one place before it: an event after the cursor was let go', () => {
    turnedOver();

    expect(resumed(`${stream.epoch}.${stream.droppedUpTo('k') - 1}`)).toBe('gap');
  });

  it('replays nothing after the newest', () => {
    const events = turnedOver();

    expect(resumed(events[5]?.cursor ?? '')).toEqual([]);
  });

  it("replays nothing, and tells no gap, after the last cursor a quiet key's connection received while another key's events came", () => {
    append('of k');
    const { messages } = connect('k');
    const last = messages.at(-1);
    const opening = last?.type === 'activity' ? last.event.cursor : '';
    append('of j', 'j');
    append('of j again', 'j');

    const again = connect('k', opening).messages;

    expect(again.slice(1)).toEqual([]);
  });

  it.each([
    ['of another process', (epoch: string) => `${epoch}0.1`],
    ['empty', () => ''],
    ['no cursor', () => 'x'],
    ['an epoch alone', (epoch: string) => epoch],
    ['a place below zero', (epoch: string) => `${epoch}.-1`],
    ['two places', (epoch: string) => `${epoch}.1.2`],
    ['a place in another notation', (epoch: string) => `${epoch}.1e3`],
    ['ahead of the newest', (epoch: string) => `${epoch}.99`],
  ])('tells a gap for a cursor %s', (_, cursor) => {
    turnedOver();

    expect(resumed(cursor(stream.epoch))).toBe('gap');
  });

  it('sends the gap with the newest cursor and the snapshot, then each new event, nothing older', () => {
    turnedOver();
    const { messages } = connect('k', `${stream.epoch}.0`);
    const later = append('later');

    expect(messages.slice(1)).toEqual([
      {
        type: 'activity',
        event: {
          type: 'gap',
          key: 'k',
          at: expect.any(String),
          cursor: `${stream.epoch}.6`,
          snapshot: snapshotAt('k', `${stream.epoch}.6`),
        },
      },
      { type: 'activity', event: later },
    ]);
  });
});

describe('a key removed', () => {
  it('lets its events go: a follower kept is given a relaunch’s; a cursor of before the removal gets a gap, after the relaunch too', () => {
    const first = append('first');
    append('second');
    const kept: LiveActivityEvent[] = [];
    stream.follow('k', (event) => kept.push(event));
    kept.length = 0;

    stream.remove('k');

    expect(stream.held('k')).toEqual([]);
    expect(stream.droppedUpTo('k')).toBe(2);
    expect(connect('k', first.cursor).messages[1]).toMatchObject({ event: { type: 'gap' } });
    const relaunched = append('relaunched');
    expect(kept).toEqual([relaunched]);
    expect(connect('k', first.cursor).messages[1]).toMatchObject({ event: { type: 'gap' } });
  });
});

describe("the server's follow", () => {
  it('gives the held events then each new one in one step: an event its handler appends while given them comes once, after them', () => {
    append('a');
    append('b');
    const given: string[] = [];
    let appended = false;
    stream.follow('k', (event) => {
      given.push(texts([event])[0] ?? '');
      if (!appended) {
        appended = true;
        append('by the handler');
      }
    });

    expect(given).toEqual(['a', 'b', 'by the handler']);
  });

  it('a follower added while an event is told is given the held ones, that one included, and is not told it again', () => {
    const late: string[] = [];
    stream.follow('k', (event) => {
      if (late.length === 0 && texts([event])[0] === 'x') {
        stream.follow('k', (each) => late.push(texts([each])[0] ?? ''));
      }
    });

    append('x');
    append('y');

    expect(late).toEqual(['x', 'y']);
  });

  it("a follower stopped by another's handler is told nothing after", () => {
    const told: string[] = [];
    let stopSecond = () => {};
    stream.follow('k', () => stopSecond());
    stopSecond = stream.follow('k', (event) => told.push(texts([event])[0] ?? ''));

    append('x');

    expect(told).toEqual([]);
  });

  it('a handler that throws goes to the sink and stays; the others are told', () => {
    const others: string[] = [];
    const failure = new Error('The page broke.');
    const kept: string[] = [];
    stream.follow('k', (event) => {
      kept.push(texts([event])[0] ?? '');
      throw failure;
    });
    stream.follow('k', (event) => others.push(texts([event])[0] ?? ''));

    append('x');
    append('y');

    expect(thrown).toEqual([failure, failure]);
    expect(kept).toEqual(['x', 'y']);
    expect(others).toEqual(['x', 'y']);
  });

  it('tells nothing after its stop, nor after the close, and an append then throws nothing', () => {
    const told: string[] = [];
    const stop = stream.follow('k', (event) => told.push(texts([event])[0] ?? ''));
    const kept: string[] = [];
    stream.follow('k', (event) => kept.push(texts([event])[0] ?? ''));
    append('x');
    stop();
    append('y');
    stream.close();

    expect(stream.append(message('z'))).toBeUndefined();
    expect(told).toEqual(['x']);
    expect(kept).toEqual(['x', 'y']);
  });

  it('throws TypeError for a key that is no key, and follows nothing', () => {
    const told: unknown[] = [];

    expect(() => stream.follow('Chapter 1', (event) => told.push(event))).toThrow(TypeError);
    stream.append(message('x', 'Chapter 1'));
    append('y');
    expect(told).toEqual([]);
  });
});

describe('a connection dropped right after its opening', () => {
  /** The cursor of the last message a connection received: what the client resumes after. */
  function lastCursor(messages: readonly ActivityServerMessage[]): string {
    const last = messages.at(-1);
    if (last === undefined) return '';
    return last.type === 'activity-opened' ? last.cursor : last.event.cursor;
  }

  it('on a first connection: a reconnection after the opening alone is given the held events', () => {
    append('a');
    append('b');
    const { messages } = connect('k');

    const again = connect('k', lastCursor(messages.slice(0, 1))).messages;

    expect(
      texts(
        again
          .slice(1)
          .flatMap((sent) =>
            sent.type === 'activity' && sent.event.type !== 'gap' ? [sent.event] : [],
          ),
      ),
    ).toEqual(['a', 'b']);
  });

  it('on a resumption: a reconnection after the opening alone is given the same replay', () => {
    const first = append('a');
    append('b');
    append('c');
    const { messages } = connect('k', first.cursor);

    const again = connect('k', lastCursor(messages.slice(0, 1))).messages;

    expect(
      texts(
        again
          .slice(1)
          .flatMap((sent) =>
            sent.type === 'activity' && sent.event.type !== 'gap' ? [sent.event] : [],
          ),
      ),
    ).toEqual(['b', 'c']);
  });

  it('on a gap: a reconnection after the opening alone is told the gap again', () => {
    const first = append('a');
    stream.remove('k');
    append('b');
    const { messages } = connect('k', first.cursor);

    const again = connect('k', lastCursor(messages.slice(0, 1))).messages;

    expect(again[1]).toEqual({ type: 'activity', event: expect.objectContaining({ type: 'gap' }) });
  });
});
