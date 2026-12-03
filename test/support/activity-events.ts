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
