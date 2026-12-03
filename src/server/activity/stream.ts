import { randomBytes } from 'node:crypto';
import type {
  ActivityEvent,
  ActivityGap,
  ActivitySnapshot,
  LiveActivityEvent,
} from '../../shared/activity.js';
import { isSessionKey } from '../../shared/session.js';
import type { ActivityServerMessage } from '../../shared/wire.js';

/**
 * How much of a key's activity the cockpit holds, in bytes of the events'
 * JSON as the wire sends it: the oldest are let go until the newest fits.
 */
export const ACTIVITY_BUFFER_BYTES = 1_048_576;

/** Where a key stands, as a connection reads it: a snapshot with no place yet. */
export type ActivityPresent = Omit<ActivitySnapshot, 'cursor'>;

/**
 * The offset of the place before a conversation's head (its marker, its
 * gone item): every older conversation, nothing of this one. Any other
 * offset includes the head.
 */
export const CONVERSATION_HEAD = -1;

/**
 * A place in the agent's record: every entry of the conversation's record
 * that begins before `offset`, the first `k` events of the entry that
 * begins at it, the conversation's head, and every older conversation.
 * With no `offset`, the record's end; with {@link CONVERSATION_HEAD},
 * before the head.
 */
export interface RecordPlace {
  readonly conversation: string;
  readonly offset?: number;
  readonly k: number;
}

/**
 * The place in the record a live event keeps: what history gives before
 * it; `by` whether its entry placed it (read from it, or let out by it) or
 * the key's read place when it was told.
 */
export interface KeptPlace extends RecordPlace {
  readonly by: 'entry' | 'read-place';
}

/** What a stream of activity takes. */
export interface ActivityStreamOptions {
  /** Told what a follower's handler threw: the follower stays, the others are told. */
  readonly handlerThrew: (thrown: unknown) => void;
  /** The time a gap is told at; the system's by default. */
  readonly clock?: () => Date;
}

/**
 * The cockpit's stream of activity: every key's events, each with its place
 * (`<epoch>.<n>`: the epoch this stream's own, `n` one count across every
 * key), held per key within {@link ACTIVITY_BUFFER_BYTES} until the key is
 * removed, and given to its followers.
 */
export interface ActivityStream {
  /** This stream's own part of every cursor: another process's cursor is not of it. */
  readonly epoch: string;
  /**
   * Appends an event: holds it, letting the key's oldest go until it fits,
   * and tells the key's followers.
   *
   * @param place - The place in the record it keeps, when known.
   * @returns The event with its cursor; `undefined` once closed.
   */
  append(event: ActivityEvent, place?: KeptPlace): LiveActivityEvent | undefined;
  /** The key's events held, oldest first. */
  held(key: string): readonly LiveActivityEvent[];
  /** The place of the newest event of the key let go (by the bound or a removal); 0 when none. */
  droppedUpTo(key: string): number;
  /** The newest cursor of the stream, across every key. */
  cursor(): string;
  /**
   * The cursor a first connection of the key opens at: the place before
   * its oldest event held, the newest when it holds none.
   */
  opening(key: string): string;
  /** The place in the record the key's event at a cursor keeps; `undefined` when none is held there. */
  placeKept(key: string, cursor: string): KeptPlace | undefined;
  /**
   * What a page ending through a cursor ends at: the place kept by the
   * key's first event held after it (`place`), or, when none is, the key's
   * read place now (no `place`).
   *
   * @returns `undefined` for a cursor of no place this stream can end at:
   * of another stream, malformed, ahead of the newest, or with an event of
   * the key after it let go.
   */
  through(key: string, cursor: string): { readonly place?: KeptPlace } | undefined;
  /**
   * Gives the key's events held, then each new one, in one step: none is
   * missed or given twice. Never a gap.
   *
   * @returns A function that stops it.
   * @throws `TypeError` for a text that is no session key.
   */
  follow(key: string, handler: (event: LiveActivityEvent) => void): () => void;
  /**
   * Opens a connection of the wire to the key's activity, in one step: the
   * opening, then the events after the cursor given (every event held, on a
   * first connection), or a gap when one of them was let go, the key was
   * removed since, or the cursor is no place of this stream's; then each
   * new event. The opening carries the snapshot, its cursor the place the
   * key's events on the connection follow (the gap's, after a gap). The
   * opening's cursor is where the connection resumes from, so that a page
   * dropped before what follows it is given it again: the cursor given, on
   * a resumption; the place before the key's oldest event held, on a first
   * connection; with a gap, the cursor given too, as it came (still not
   * replayable: a drop before the gap is told one again), the gap carrying
   * the newest.
   *
   * @param after - The cursor of the last message the page received; none on a first connection.
   * @param present - Reads where the key stands.
   * @param send - Sends a message on the connection.
   * @returns A function that stops it.
   */
  connect(
    key: string,
    after: string | undefined,
    present: () => ActivityPresent,
    send: (message: ActivityServerMessage) => void,
  ): () => void;
  /**
   * Lets every event of the key go, and takes a place of the stream for the
   * removal: a cursor of before it gets a gap. A follow keeps on, given the
   * events of a later session of the key.
   */
  remove(key: string): void;
  /** Drops every follower; an append after it holds and tells nothing. */
  close(): void;
}

/** A key's events held, and their size. */
interface Held {
  readonly events: {
    readonly event: LiveActivityEvent;
    readonly place: number;
    readonly bytes: number;
    readonly kept: KeptPlace | undefined;
  }[];
  bytes: number;
  droppedUpTo: number;
  /**
   * The place the key's last removal took in the stream, one of its own
   * that no event holds: a cursor before it was given before the removal,
   * even one the page was caught up to; 0 when never removed.
   */
  removedAt: number;
}

/** A follower of a key: its events queued, so that one told while it is told comes after, in order. */
interface Follower {
  readonly key: string;
  readonly tell: (event: LiveActivityEvent) => void;
  readonly queue: LiveActivityEvent[];
  telling: boolean;
}

/** A cursor's place: its digits after this stream's epoch. */
const PLACE = /^(\d+)$/;

/**
 * Creates a stream of activity.
 *
 * @returns The stream.
 */
export function createActivityStream({
  handlerThrew,
  clock = () => new Date(),
}: ActivityStreamOptions): ActivityStream {
  const epoch = randomBytes(6).toString('hex');
  const heldByKey = new Map<string, Held>();
  const followers = new Set<Follower>();
  let newest = 0;
  let closed = false;

  const heldOf = (key: string): Held => {
    const found = heldByKey.get(key);
    if (found !== undefined) return found;
    const made: Held = { events: [], bytes: 0, droppedUpTo: 0, removedAt: 0 };
    heldByKey.set(key, made);
    return made;
  };
  const cursorAt = (place: number): string => `${epoch}.${place}`;

  const tellQueued = (follower: Follower): void => {
    if (follower.telling) return;
    follower.telling = true;
    try {
      for (let next = follower.queue.shift(); next !== undefined; next = follower.queue.shift()) {
        if (!followers.has(follower)) break;
        try {
          follower.tell(next);
        } catch (thrown) {
          handlerThrew(thrown);
        }
      }
    } finally {
      follower.telling = false;
    }
  };

  const register = (
    key: string,
    tell: (event: LiveActivityEvent) => void,
    first: readonly LiveActivityEvent[],
  ): (() => void) => {
    const follower: Follower = { key, tell, queue: [...first], telling: false };
    followers.add(follower);
    tellQueued(follower);
    return () => {
      followers.delete(follower);
      follower.queue.length = 0;
    };
  };

  /** The key's events held past a place, oldest first. */
  const heldAfter = (key: string, place: number): LiveActivityEvent[] =>
    (heldByKey.get(key)?.events ?? [])
      .filter((each) => each.place > place)
      .map(({ event }) => event);

  /**
   * The oldest place of the key a connection can resume after with nothing
   * missed: past every event let go and past its removal.
   */
  const resumableFrom = (key: string): number => {
    const held = heldByKey.get(key);
    return held === undefined ? 0 : Math.max(held.droppedUpTo, held.removedAt);
  };

  /** The place a cursor names in this stream; `undefined` for one of no place of its. */
  const placeOf = (cursor: string): number | undefined => {
    const dot = cursor.lastIndexOf('.');
    if (dot === -1 || cursor.slice(0, dot) !== epoch) return undefined;
    const digits = PLACE.exec(cursor.slice(dot + 1))?.[1];
    return digits === undefined ? undefined : Number(digits);
  };

  return {
    epoch,
    append(event, kept) {
      if (closed) return undefined;
      newest += 1;
      const live = { ...event, cursor: cursorAt(newest) } as LiveActivityEvent;
      const held = heldOf(event.key);
      const bytes = Buffer.byteLength(JSON.stringify(live));
      held.events.push({ event: live, place: newest, bytes, kept });
      held.bytes += bytes;
      while (held.bytes > ACTIVITY_BUFFER_BYTES && held.events.length > 1) {
        const oldest = held.events.shift();
        if (oldest === undefined) break;
        held.bytes -= oldest.bytes;
        held.droppedUpTo = oldest.place;
      }
      // The followers as the event is told: one added by a handler is given it by its own replay.
      for (const follower of [...followers]) {
        if (follower.key !== event.key) continue;
        follower.queue.push(live);
        tellQueued(follower);
      }
      return live;
    },
    held: (key) => (heldByKey.get(key)?.events ?? []).map(({ event }) => event),
    droppedUpTo: (key) => heldByKey.get(key)?.droppedUpTo ?? 0,
    cursor: () => cursorAt(newest),
    opening(key) {
      return cursorAt(this.held(key).length === 0 ? newest : resumableFrom(key));
    },
    placeKept(key, cursor) {
      const place = placeOf(cursor);
      return heldByKey.get(key)?.events.find((each) => each.place === place)?.kept;
    },
    through(key, cursor) {
      const place = placeOf(cursor);
      if (place === undefined || place < resumableFrom(key) || place > newest) return undefined;
      const next = heldByKey.get(key)?.events.find((each) => each.place > place);
      return next?.kept === undefined ? {} : { place: next.kept };
    },
    follow(key, handler) {
      if (!isSessionKey(key)) throw new TypeError(`${JSON.stringify(key)} is no session key.`);
      return register(key, handler, this.held(key));
    },
    connect(key, after, present, send) {
      const tell = (event: LiveActivityEvent | ActivityGap): void =>
        send({ type: 'activity', event });
      // Read first: an event told while it is read is after the cursor, and replayed.
      const now = present();
      if (after === undefined) {
        const cursor = this.opening(key);
        send({ type: 'activity-opened', cursor, snapshot: { ...now, cursor } });
        return register(key, tell, this.held(key));
      }
      const place = placeOf(after);
      if (place !== undefined && place >= resumableFrom(key) && place <= newest) {
        const cursor = cursorAt(place);
        send({ type: 'activity-opened', cursor, snapshot: { ...now, cursor } });
        return register(key, tell, heldAfter(key, place));
      }
      const snapshot: ActivitySnapshot = { ...now, cursor: cursorAt(newest) };
      // The cursor it came with, still not replayable: a drop before the gap is told one again.
      send({ type: 'activity-opened', cursor: after, snapshot });
      const gap: ActivityGap = {
        type: 'gap',
        key,
        at: clock().toISOString(),
        cursor: snapshot.cursor,
        snapshot,
      };
      tell(gap);
      return register(key, tell, []);
    },
    remove(key) {
      // A key never told of has nothing a page could have been given, nor missed.
      const held = heldByKey.get(key);
      if (held === undefined) return;
      held.droppedUpTo = held.events.at(-1)?.place ?? held.droppedUpTo;
      held.events.length = 0;
      held.bytes = 0;
      newest += 1;
      held.removedAt = newest;
    },
    close() {
      closed = true;
      followers.clear();
    },
  };
}
