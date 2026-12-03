import type { RecordAnchor } from '../driver.js';
import type { ActivityFact } from './mapping.js';

/**
 * How long a fact the hooks told waits for the agent's record to reach
 * it, at most: more than five times the slowest entry seen under load
 * (364 ms behind its hook), with one read of the record (250 ms). An entry
 * that never comes (a record unreadable, a crash) costs no more.
 */
export const ACTIVITY_RECORD_WAIT_MS = 2_000;

/** A fact, with the time it was heard: the time its event carries, however long it was held. */
export interface HeardFact {
  readonly fact: ActivityFact;
  /** When the fact was heard, an ISO 8601 time. */
  readonly at: string;
}

/** What an order of the activity is made with. */
export interface ActivityOrderOptions {
  /** Receives a key's facts as they are let out, in the order to tell them. */
  readonly release: (key: string, facts: readonly HeardFact[]) => void;
  /** The time a fact is heard at; the system's by default. */
  readonly clock?: () => Date;
}

/**
 * Puts each key's facts in the agent's own order, its record's: a fact a
 * hook told before the agent recorded it (a prompt taken, a call started,
 * a turn's end) is held until the record reaches its entry, and every
 * later fact that is not the record's waits behind it. The record's own
 * facts (a text, an interruption, an entry reached) pass at once: they
 * were recorded before the held fact's entry.
 */
export interface ActivityOrder {
  /** Hears a fact of the key now. */
  hear(key: string, fact: ActivityFact): void;
  /** The key's session is gone: lets out every fact of the key held or waiting. */
  gone(key: string): void;
  /** Drops what is held and waiting of a removed key, and what it knows of it. */
  forget(key: string): void;
  /** Drops everything, and stops every wait. */
  close(): void;
}

/** A fact heard, held until its entry while `awaits` names it. */
interface Queued extends HeardFact {
  /** The entry it waits on; none once let go, or for a fact that waits only behind another. */
  awaits: string | undefined;
  timer: NodeJS.Timeout | undefined;
}

/** A key's facts held and waiting, and the entries recorded before any fact named them. */
interface KeyOrder {
  readonly queue: Queued[];
  readonly recorded: Set<string>;
}

/** The facts the record writes itself: never held, never behind a held one. */
const OF_THE_RECORD: ReadonlySet<ActivityFact['type']> = new Set([
  'message',
  'interrupted',
  'recorded',
]);

/**
 * Creates the order of the activity: one per cockpit, each key's facts
 * apart.
 *
 * A held fact is let out once: by its entry recorded (an end's entry lets
 * out the oldest end held), by its entry recorded before it was heard (kept
 * until the turn's end is let out), by the prompt's withdrawal (a
 * withdrawn prompt is never recorded), by the session's end, or once
 * {@link ACTIVITY_RECORD_WAIT_MS} passed. Each lets out the held fact and
 * the facts behind it up to the next one held, in the order heard.
 *
 * @returns The order.
 */
export function createActivityOrder({
  release,
  clock = () => new Date(),
}: ActivityOrderOptions): ActivityOrder {
  const keys = new Map<string, KeyOrder>();

  const orderOf = (key: string): KeyOrder => {
    const found = keys.get(key);
    if (found !== undefined) return found;
    const made: KeyOrder = { queue: [], recorded: new Set() };
    keys.set(key, made);
    return made;
  };

  /** Lets out the facts at the front of the key's queue up to the first one held. */
  const letOut = (key: string, order: KeyOrder): void => {
    const free = order.queue.findIndex((queued) => queued.awaits !== undefined);
    const out = order.queue.splice(0, free === -1 ? order.queue.length : free);
    if (out.some(({ fact }) => isTurnEnd(fact))) order.recorded.clear();
    if (out.length > 0)
      release(
        key,
        out.map(({ fact, at }) => ({ fact, at })),
      );
  };

  const letGo = (queued: Queued): void => {
    clearTimeout(queued.timer);
    queued.awaits = undefined;
    queued.timer = undefined;
  };

  const reached = (order: KeyOrder, entry: string): void => {
    const held = order.queue.find((queued) => queued.awaits === entry);
    if (held === undefined) order.recorded.add(entry);
    else letGo(held);
  };

  const hold = (key: string, order: KeyOrder, queued: Queued): void => {
    queued.timer = setTimeout(() => {
      letGo(queued);
      letOut(key, order);
    }, ACTIVITY_RECORD_WAIT_MS);
    // A wait for the record keeps no process alive.
    queued.timer.unref?.();
  };

  const letEverythingGo = (order: KeyOrder): void => {
    for (const queued of order.queue) letGo(queued);
  };

  return {
    hear(key, fact) {
      const order = orderOf(key);
      const at = clock().toISOString();
      if (OF_THE_RECORD.has(fact.type)) {
        if (fact.type === 'recorded') {
          reached(order, entryOf(fact.anchor));
          letOut(key, order);
        }
        release(key, [{ fact, at }]);
        return;
      }
      if (fact.type === 'prompt-withdrawn') {
        for (const queued of order.queue) {
          if (queued.fact.type === 'prompt-taken') letGo(queued);
        }
      }
      if (fact.type === 'ending') letEverythingGo(order);
      const queued: Queued = { fact, at, awaits: undefined, timer: undefined };
      const entry = entryAwaited(fact);
      if (entry !== undefined && !order.recorded.delete(entry)) {
        queued.awaits = entry;
        hold(key, order, queued);
      }
      order.queue.push(queued);
      letOut(key, order);
    },
    gone(key) {
      const order = keys.get(key);
      if (order === undefined) return;
      letEverythingGo(order);
      letOut(key, order);
    },
    forget(key) {
      const order = keys.get(key);
      if (order !== undefined) letEverythingGo(order);
      keys.delete(key);
    },
    close() {
      for (const order of keys.values()) letEverythingGo(order);
      keys.clear();
    },
  };
}

/** The entry of the record a fact a hook told names, if it is held for one. */
function entryAwaited(fact: ActivityFact): string | undefined {
  switch (fact.type) {
    case 'prompt-taken':
      return fact.turn === undefined ? undefined : entryOf({ prompt: fact.turn });
    case 'call-started':
      // A background task's call is recorded in the task's own record, which is not read live.
      return fact.task === undefined ? entryOf({ call: fact.ref }) : undefined;
    case 'turn-ended':
    case 'turn-failed':
      return entryOf({ turnEnd: true });
    default:
      return undefined;
  }
}

/** An entry's name, the same for the fact that names it and the record that reaches it. */
function entryOf(anchor: RecordAnchor): string {
  if ('prompt' in anchor) return `prompt ${anchor.prompt}`;
  if ('call' in anchor) return `call ${anchor.call}`;
  return 'turn end';
}

function isTurnEnd(fact: ActivityFact): boolean {
  return fact.type === 'turn-ended' || fact.type === 'turn-failed';
}
