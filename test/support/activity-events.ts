import type {
  ActivityGap,
  ActivitySnapshot,
  LiveActivityEvent,
} from '../../src/shared/activity.ts';
import { eventually } from './eventually.ts';
import { PATIENCE } from './patience.ts';

/** What a follow's handler is given: an event, or (a page's follow only) the gap. */
export type FollowedEvent = LiveActivityEvent | ActivityGap;

/** One thing a follow of a key's activity gave, in the order it gave them. */
export type FollowedEntry =
  | readonly ['snapshot', ActivitySnapshot]
  | readonly ['event', FollowedEvent];

/** What a follow of a key's activity gave, and a wait on it. */
export interface FollowedActivity {
  /** Everything given, in order. */
  readonly entries: FollowedEntry[];
  /** The events alone, in order. */
  readonly events: FollowedEvent[];
  /** The handler to pass a follow. */
  readonly onEvent: (event: FollowedEvent) => void;
  /** The snapshot handler to pass a client's follow. */
  readonly onSnapshot: (snapshot: ActivitySnapshot) => void;
  /** Waits until an entry passes the test; gives it. */
  until(test: (entry: FollowedEntry) => boolean, timeout?: number): Promise<FollowedEntry>;
  /** Waits until an event passes the test; gives it. */
  untilEvent(test: (event: FollowedEvent) => boolean, timeout?: number): Promise<FollowedEvent>;
}

/** Collects what a follow of a key's activity gives, in one ordered list. */
export function followedActivity(): FollowedActivity {
  const entries: FollowedEntry[] = [];
  const events: FollowedEvent[] = [];
  const until = async (test: (entry: FollowedEntry) => boolean, timeout = PATIENCE.condition) => {
    let found: FollowedEntry | undefined;
    await eventually(
      () => {
        found = entries.find(test);
        if (found === undefined) throw new Error('The follow gave no such entry yet.');
      },
      () => {},
      timeout,
    );
    return found as FollowedEntry;
  };
  return {
    entries,
    events,
    onEvent: (event) => {
      entries.push(['event', event]);
      events.push(event);
    },
    onSnapshot: (snapshot) => void entries.push(['snapshot', snapshot]),
    until,
    async untilEvent(test, timeout) {
      const [, event] = await until(
        ([kind, value]) => kind === 'event' && test(value as FollowedEvent),
        timeout,
      );
      return event as FollowedEvent;
    },
  };
}

/** An event or a page's item, as compared across live and history: what both must give alike. */
export type ComparedItem = Readonly<Record<string, unknown>>;

/**
 * Puts the live stream's events and history's items side by side, as the
 * two must agree for the same turns: the events only the live stream tells
 * left out (an ask's, a withdrawn prompt's `prompt` and `interrupted` — a
 * turn the record never names —, a background task's `channel-call` in the
 * key's line), the item only history gives left out (`conversation-gone`),
 * the fields only the live stream carries left out (`cursor`, a channel
 * call's `id`, a tool's `durationMs`), and the times (`at`, a turn's
 * `durationMs`) compared by their presence alone. A `conversation-began` is
 * compared as any event, its `conversation` and `reason` equal, but for its
 * `at`: history has one only where the agent wrote in the conversation.
 *
 * @param live - The events a follow gave, in order.
 * @param items - The items history gave, in order.
 * @returns Both, made comparable, to assert `toEqual`.
 */
export function sameAsLive(
  live: readonly (FollowedEvent | Readonly<Record<string, unknown>>)[],
  items: readonly object[],
): [ComparedItem[], ComparedItem[]] {
  const told = live as readonly Readonly<Record<string, unknown>>[];
  const read = items as readonly Readonly<Record<string, unknown>>[];
  const recordedTurns = new Set(
    read.filter((item) => item.type === 'prompt').map((item) => item.turn),
  );
  const withdrawn = (event: Readonly<Record<string, unknown>>) =>
    (event.type === 'prompt' || event.type === 'interrupted') &&
    event.turn !== undefined &&
    !recordedTurns.has(event.turn) &&
    told.some((each) => each.type === 'prompt' && each.turn === event.turn);
  const kept = told.filter(
    (event) =>
      event.type !== 'ask-opened' &&
      event.type !== 'ask-settled' &&
      event.type !== 'gap' &&
      !(event.type === 'channel-call' && 'task' in event) &&
      !withdrawn(event),
  );
  const ofBoth = read.filter((item) => item.type !== 'conversation-gone');
  return [kept.map(comparable), ofBoth.map(comparable)];
}

function comparable(event: Readonly<Record<string, unknown>>): ComparedItem {
  const { cursor: _cursor, at, ...rest } = event as Record<string, unknown>;
  const compared: Record<string, unknown> = { ...rest, at: at !== undefined };
  if (event.type === 'channel-call') delete compared.id;
  if (event.type === 'tool-finished') delete compared.durationMs;
  if (event.type === 'turn-ended') compared.durationMs = 'durationMs' in event;
  // A conversation's time is recorded only once the agent writes in it: the rows assert it apart.
  if (event.type === 'conversation-began') delete compared.at;
  return compared;
}

/** What reads a key's history: the server's `cockpit.activity` or the client's. */
export interface HistoryReader {
  history(
    key: string,
    options?: { before?: string; conversation?: string; task?: string },
  ): Promise<{ readonly items: readonly object[]; readonly before?: string }>;
}

/**
 * Reads a key's history from a place (from its newest when none), page
 * after page, following each page's `before` until none is left.
 *
 * @returns The items, oldest first.
 */
export async function historyThrough(
  reader: HistoryReader,
  key: string,
  before?: string,
  options: { conversation?: string; task?: string } = {},
): Promise<Readonly<Record<string, unknown>>[]> {
  const pages: (readonly Readonly<Record<string, unknown>>[])[] = [];
  let place = before;
  do {
    const page = await reader.history(key, {
      ...options,
      ...(place === undefined ? {} : { before: place }),
    });
    pages.unshift(page.items as readonly Readonly<Record<string, unknown>>[]);
    place = page.before;
  } while (place !== undefined);
  return pages.flat();
}

/** Where an event the stream still holds was placed in the agent's record: by its entry, or at the read place. */
export type PlaceKind = 'entry' | 'read-place';

/**
 * The cursors of the events history also gives that the stream placed at
 * the key's read place rather than at an entry: only a fact the bound let
 * out before its entry came is placed so, the seam history's places may
 * tell one event twice or none at.
 *
 * @param events - What a follow gave.
 * @param placeOf - Reads how the stream placed the event at a cursor.
 */
export function boundReleased(
  events: readonly FollowedEvent[],
  placeOf: (cursor: string) => PlaceKind | undefined,
): Set<string> {
  return new Set(
    events
      .filter(
        (event) =>
          event.type !== 'gap' &&
          event.type !== 'ask-opened' &&
          event.type !== 'ask-settled' &&
          !(event.type === 'channel-call' && event.task !== undefined) &&
          placeOf(event.cursor) === 'read-place',
      )
      .map((event) => event.cursor),
  );
}
