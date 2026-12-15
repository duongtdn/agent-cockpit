import type { RecordAnchor, RecordSpan } from '../driver.js';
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
  /**
   * The entry of the record that let it out, or that it found recorded
   * before it was heard, when read live with its span; none for a fact let
   * out by anything else (the bound, a withdrawal, the session's end), or
   * never held.
   */
  readonly entry?: RecordSpan;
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
interface Queued {
  readonly fact: ActivityFact;
  readonly at: string;
  /** The entry that let it go, or that it found kept. */
  entry: RecordSpan | undefined;
  /** The entry it waits on; none once let go, or for a fact that waits only behind another. */
  awaits: string | undefined;
  timer: NodeJS.Timeout | undefined;
  /** A move to a new conversation: the new one's record facts wait behind it. */
  readonly move?: true;
}

/**
 * A key's facts held and waiting, and the entries recorded that a fact may
 * still find, with their spans when read live: an entry no fact awaited,
 * or one that let a fact go (another fact naming it passes at once).
 */
interface KeyOrder {
  readonly queue: Queued[];
  readonly recorded: Map<string, RecordSpan | undefined>;
  /**
   * The entries of one per fact still owed to facts let out before them
   * (by the bound): each is taken when it comes, never kept for a later fact.
   */
  readonly owed: Map<string, number>;
  /**
   * The conversation the agent last named; before it named one, the one its
   * record was read in (a session taken back after a restart); none before either.
   */
  conversation?: string;
}

/**
 * The entries of which there is one per fact, in order, with no name of
 * their own: each lets out the oldest fact held for it, and is taken by
 * the fact it lets out or that finds it kept.
 */
const COUNTED = new Set(['turn end', 'compaction']);

/**
 * The facts the record writes itself: never held, never behind a held one
 * but a move to a new conversation that waits for the left one's facts,
 * when they are the new one's (told after its boundary). One of the
 * conversation left, read after the move, passes at once: it was recorded
 * before the move, and before the left one's facts held.
 */
const OF_THE_RECORD: ReadonlySet<ActivityFact['type']> = new Set([
  'message',
  'interrupted',
  'recorded',
]);

/**
 * Creates the order of the activity: one per cockpit, each key's facts
 * apart.
 *
 * A held fact is let out once: by its entry recorded (every fact held for
 * a named entry; a turn's end's or a compaction's lets out the oldest one
 * held for it), by its entry recorded before it was heard (kept, not
 * taken, until a turn's end is let out), by the prompt's withdrawal (a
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
    const made: KeyOrder = { queue: [], recorded: new Map(), owed: new Map() };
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
        out.map(({ fact, at, entry }) =>
          entry === undefined ? { fact, at } : { fact, at, entry },
        ),
      );
  };

  const letGo = (queued: Queued, entry?: RecordSpan): void => {
    clearTimeout(queued.timer);
    queued.awaits = undefined;
    queued.timer = undefined;
    queued.entry = entry;
  };

  const reached = (order: KeyOrder, entry: string, span: RecordSpan | undefined): void => {
    // A session taken back by a restarted server names no conversation to this order: its record,
    // read live, does. Without it the agent's next move would not be seen, and this entry would be
    // kept for a fact of the new conversation.
    if (span !== undefined) order.conversation ??= span.conversation;
    if (
      span !== undefined &&
      order.conversation !== undefined &&
      span.conversation !== order.conversation
    ) {
      // An entry of a conversation left, read late: it lets out only what was held for it, before
      // the move, and is never kept nor pays a debt, which are the new conversation's.
      const moved = order.queue.findIndex((queued) => queued.move === true);
      const left = moved === -1 ? [] : order.queue.slice(0, moved);
      const held = left.filter((queued) => queued.awaits === entry);
      for (const each of COUNTED.has(entry) ? held.slice(0, 1) : held) letGo(each, span);
      return;
    }
    if (COUNTED.has(entry)) {
      const held = order.queue.find((queued) => queued.awaits === entry);
      const owed = order.owed.get(entry) ?? 0;
      if (held !== undefined) letGo(held, span);
      else if (owed > 0) order.owed.set(entry, owed - 1);
      else order.recorded.set(entry, span);
      return;
    }
    for (const queued of order.queue) {
      if (queued.awaits === entry) letGo(queued, span);
    }
    order.recorded.set(entry, span);
  };

  /** Whether a fact's entry was recorded already, taking it when one is recorded per fact. */
  const foundRecorded = (order: KeyOrder, entry: string, queued: Queued): boolean => {
    if (!order.recorded.has(entry)) return false;
    queued.entry = order.recorded.get(entry);
    if (COUNTED.has(entry)) order.recorded.delete(entry);
    return true;
  };

  const hold = (key: string, order: KeyOrder, queued: Queued): void => {
    queued.timer = setTimeout(() => {
      const { awaits } = queued;
      // Its entry, when it comes, is this fact's: no later fact takes it.
      if (awaits !== undefined && COUNTED.has(awaits)) {
        order.owed.set(awaits, (order.owed.get(awaits) ?? 0) + 1);
      }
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
          reached(order, entryOf(fact.anchor), fact.span);
          letOut(key, order);
        }
        if (waitsForAMove(order, fact)) {
          order.queue.push({ fact, at, entry: undefined, awaits: undefined, timer: undefined });
        } else release(key, [{ fact, at }]);
        return;
      }
      if (fact.type === 'prompt-withdrawn') {
        for (const queued of order.queue) {
          if (queued.fact.type === 'prompt-taken') letGo(queued);
        }
      }
      const move = fact.type === 'conversation' && namedAnother(order, fact.conversationId);
      if (move) {
        // The entries kept so far are of the conversation the agent left: no later fact's.
        order.recorded.clear();
        order.owed.clear();
      }
      const queued: Queued = {
        fact,
        at,
        entry: undefined,
        awaits: undefined,
        timer: undefined,
        ...(move ? { move } : {}),
      };
      const entry = entryAwaited(fact);
      if (entry !== undefined && !foundRecorded(order, entry, queued)) {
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

/**
 * Whether a fact of the record waits behind a move still waiting: one of
 * the conversation it moves to, or one whose conversation is not known.
 */
function waitsForAMove(order: KeyOrder, fact: ActivityFact): boolean {
  const of = 'span' in fact ? fact.span?.conversation : undefined;
  return order.queue.some(
    ({ fact: queued, move }) =>
      move === true &&
      queued.type === 'conversation' &&
      (of === undefined || queued.conversationId === of),
  );
}

/**
 * Notes the conversation the agent names, and tells whether it is another
 * than the one it named before (a resume's, a compaction's `SessionStart`
 * names the same).
 */
function namedAnother(order: KeyOrder, conversation: string): boolean {
  const before = order.conversation;
  order.conversation = conversation;
  return before !== undefined && before !== conversation;
}

/**
 * The entry of the record a fact a hook told names, if it is held for one.
 * A background task's facts are recorded in the task's own record, which
 * is not read live: never held.
 */
function entryAwaited(fact: ActivityFact): string | undefined {
  switch (fact.type) {
    case 'prompt-taken':
      return fact.turn === undefined ? undefined : entryOf({ prompt: fact.turn });
    case 'call-started':
      return fact.task === undefined ? entryOf({ call: fact.ref }) : undefined;
    case 'call-ended':
      return fact.task === undefined ? entryOf({ result: fact.ref }) : undefined;
    case 'batch-ended': {
      // The results of a batch's calls are recorded in the calls' order: its last is the batch's end.
      const last = fact.task === undefined ? fact.calls?.at(-1) : undefined;
      return last === undefined ? undefined : entryOf({ result: last.ref });
    }
    case 'task-started':
      return fact.ref === undefined ? undefined : entryOf({ result: fact.ref });
    case 'task-finished':
      return entryOf({ notification: fact.id });
    case 'compaction-ended':
      return fact.done === undefined ? undefined : entryOf({ compaction: true });
    case 'channel-record': {
      const { ref, task } = fact.record;
      return ref !== undefined && task === undefined ? entryOf({ call: ref }) : undefined;
    }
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
  if ('result' in anchor) return `result ${anchor.result}`;
  if ('notification' in anchor) return `notification ${anchor.notification}`;
  if ('compaction' in anchor) return 'compaction';
  return 'turn end';
}

function isTurnEnd(fact: ActivityFact): boolean {
  return fact.type === 'turn-ended' || fact.type === 'turn-failed';
}
