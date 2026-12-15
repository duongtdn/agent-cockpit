import type { ActivitySnapshot, LiveActivityEvent, PromptSource } from '../../shared/activity.js';
import type { ChannelRequest } from '../../shared/channel.js';
import type { Session } from '../../shared/session.js';
import type { ActivityServerMessage } from '../../shared/wire.js';
import type { Asks } from '../asks/asks.js';
import type { DriverEvent, RecordSpan } from '../driver.js';
import type { ChannelRecord } from '../sessions/session-channels.js';
import {
  type ActivityFact,
  type ActivityMapping,
  type ConversationBeginning,
  createActivityMapping,
  type PromptTakenFact,
} from './mapping.js';
import { createActivityOrder, type HeardFact } from './order.js';
import {
  type ActivityPresent,
  CONVERSATION_HEAD,
  createActivityStream,
  type KeptPlace,
  type RecordPlace,
} from './stream.js';

/**
 * What the sessions hand the activity: the facts they heard of each key,
 * the prompts they send, their withdrawals and their removals.
 */
export interface SessionsActivity {
  /**
   * Notes a prompt the cockpit is about to give a key's agent, as the agent
   * will report it taken: the next prompt taken with that text is the
   * app's. Made before the agent can take it.
   */
  noted(key: string, prompt: string): void;
  /** Drops the key's note: its prompt was not taken (typing failed, the launch failed, the session ended). */
  dropNote(key: string): void;
  /**
   * Notes, before a launch's agent runs, the conversation it works in and,
   * for a new one, what began it: the fact naming that conversation tells
   * the move with its reason. A note is kept until the fact naming its
   * conversation comes, the key is forgotten, or a resume of another
   * conversation drops it; a resume of a noted conversation (its launch
   * ended before the agent named it) keeps it, as a later launch's note does.
   */
  beginning(key: string, conversation: string, began: ConversationBeginning | undefined): void;
  /**
   * A launch of the key begins: every fact of the key is held from now
   * until the host confirms its start, since a start may fail after its
   * agent ran and spoke, and nothing of a session never listed is told.
   */
  launching(key: string): void;
  /** The host started the key's launch: the facts held are told, in the order heard. */
  launched(key: string): void;
  /**
   * The key's launch failed: the facts held are dropped, with the launch's
   * note of its prompt and of the conversation it began, so that its
   * context never reaches the key's mapping.
   *
   * @param began - The new conversation the launch was to begin; `undefined`
   * for a resume, which noted none: a note of the conversation it resumed is
   * an earlier launch's, and stays.
   */
  launchFailed(key: string, began: string | undefined): void;
  /** Tells the facts a key's session heard, once the session took them. */
  told(key: string, facts: readonly DriverEvent[]): void;
  /** Tells that the key's typed prompt was seen withdrawn: its turn was interrupted. */
  withdrawn(key: string): void;
  /**
   * Tells that the key's session is gone: its note dropped, and every fact
   * held for the agent's record told, the record having no more to say.
   */
  gone(key: string): void;
  /** Lets every event of a removed key go, with all the unit knows of it. */
  forget(key: string): void;
}

/**
 * Where a key's session reads the agent's record: the end of the last
 * entry heard, or where its reading began; no `offset` once the session is
 * gone (the record's end).
 */
export interface ReadPlace {
  readonly conversation: string;
  readonly offset?: number;
}

/**
 * The key's cut, watched for one call of history: where the next session
 * of the key that reads the conversation began its reading, once one did.
 */
export interface CutWatch {
  /** The offset its reading began at; `undefined` until one began. */
  readonly from: () => number | undefined;
  /** Stops watching. */
  stop(): void;
}

/** What history reads of the live activity: places kept, the read place, the cut. */
export interface ActivityPlaces {
  /** The place in the record the key's event at a cursor keeps; `undefined` when none is held there. */
  placeBefore(key: string, cursor: string): KeptPlace | undefined;
  /** See `ActivityStream.through`. */
  through(key: string, cursor: string): { readonly place?: KeptPlace } | undefined;
  /** Where the key's session reads the record now; `undefined` when none of this process ever did. */
  readPlace(key: string): ReadPlace | undefined;
  /** The conversation the key's last live `conversation-began` named; `undefined` when none was told. */
  lastBegun(key: string): string | undefined;
  /** Watches the key's cut in a conversation, from now. */
  watchCut(key: string, conversation: string): CutWatch;
}

/** The cockpit's activity: what the sessions feed, and what the app and the wire follow. */
export interface Activity extends SessionsActivity, ActivityPlaces {
  /**
   * `cockpit.activity.follow`: the key's events held, then each new one;
   * never a gap. The snapshot handler, when given, is handed the snapshot
   * in the call, before the held events, at the place they follow.
   */
  follow(
    key: string,
    handler: (event: LiveActivityEvent) => void,
    snapshot?: (snapshot: ActivitySnapshot) => void,
  ): () => void;
  /**
   * Opens a connection of the wire to the key's activity: see
   * `ActivityStream.connect`, the snapshot read from the sessions, the asks
   * and the channel.
   */
  connect(
    key: string,
    after: string | undefined,
    send: (message: ActivityServerMessage) => void,
  ): () => void;
  /** Where the key stands: its session, its pending asks and its pending channel requests. */
  snapshot(key: string): ActivityPresent;
  /** The newest cursor of the stream. */
  cursor(): string;
  /** Stops following the asks and the channel, and drops every follower. */
  close(): void;
}

/** The channel as the activity reads it: its records, and its pending requests. */
export interface ActivityChannel {
  records(listener: (record: ChannelRecord) => void): () => void;
  snapshot(): { readonly pending: readonly ChannelRequest[] };
}

/** What the activity reads. */
export interface ActivityOptions {
  /** The key's session, as the sessions list it. */
  readonly session: (key: string) => Session | undefined;
  /** The conversation the key's session works in now. */
  readonly conversationOf: (key: string) => string | undefined;
  /** The asks: each opened and settled is the activity of its key. */
  readonly asks: Pick<Asks, 'follow' | 'on' | 'pending'>;
  /** The app's channel, when it declared one. */
  readonly channel?: ActivityChannel;
  /** Told what a follower's handler threw; `console.error` by default. */
  readonly handlerThrew?: (thrown: unknown) => void;
  /** The time a fact is heard at; the system's by default. */
  readonly clock?: () => Date;
  /** Told each turn the app began, by the agent's id of it, as its prompt is heard taken. */
  readonly appTurnTaken?: (key: string, turn: string) => void;
}

/**
 * Creates the cockpit's activity: each key's facts put in the agent's
 * order, then mapped, one mapping per key, its events kept in one stream.
 *
 * @returns The activity.
 */
export function createActivity({
  session,
  conversationOf,
  asks,
  channel,
  handlerThrew = (thrown) => console.error(thrown),
  clock = () => new Date(),
  appTurnTaken = () => {},
}: ActivityOptions): Activity {
  const stream = createActivityStream({ handlerThrew, clock });
  const mappings = new Map<string, ActivityMapping>();
  const notes = new Map<string, string>();
  /** Each key's note of the conversation its last launch began, until the fact naming it comes. */
  const beginnings = new Map<string, Map<string, ConversationBeginning>>();
  /** The conversation each key's last live marker named. */
  const begun = new Map<string, string>();
  /** The conversation each key's events are told in now: its mapping's. */
  const toldIn = new Map<string, string>();
  /**
   * Where each key's session began reading a conversation its events are
   * not told in yet: the read place moves there once the move is told.
   */
  const readsAhead = new Map<string, ReadPlace>();
  /**
   * The sources of each key's prompts heard and not yet mapped, in the
   * order heard: a prompt is matched against the note when it is heard,
   * since the order may hold it while the app sends the next one.
   */
  const sources = new Map<string, Exclude<PromptSource, 'agent'>[]>();

  /** Where each key's session reads the record. */
  const reading = new Map<string, ReadPlace>();
  /** The place each key's last event keeps, and how many of its entry's events it is. */
  const lastPlaces = new Map<string, KeptPlace>();
  const cutWatches = new Map<string, Set<{ conversation: string; from?: number }>>();

  const hearSource = (key: string, { prompt, turn }: PromptTakenFact): void => {
    const matched = prompt !== undefined && notes.get(key) === prompt;
    if (matched) notes.delete(key);
    if (matched && turn !== undefined) appTurnTaken(key, turn);
    const heard = sources.get(key) ?? [];
    heard.push(matched ? 'app' : 'terminal');
    sources.set(key, heard);
  };

  /**
   * The conversation a key's events are told in before its mapping is
   * made: the one its launch left, while the move is still to tell (a
   * process that never told the key's earlier conversation, as after a
   * restart), else its session's.
   */
  const firstToldIn = (key: string): string => {
    const conversation = conversationOf(key) ?? '';
    return beginnings.get(key)?.get(conversation)?.left ?? conversation;
  };

  const mappingOf = (key: string): ActivityMapping => {
    const found = mappings.get(key);
    if (found !== undefined) return found;
    const conversation = firstToldIn(key);
    toldIn.set(key, conversation);
    const made = createActivityMapping({
      key,
      conversation,
      sourceOf: () => sources.get(key)?.shift() ?? 'terminal',
    });
    mappings.set(key, made);
    return made;
  };

  /**
   * The place an event keeps: its entry's, counted among the entry's
   * events told so far, or the read place; never before the last event's.
   */
  const placeFor = (key: string, entry: RecordSpan | undefined): KeptPlace => {
    const last = lastPlaces.get(key);
    const read = reading.get(key);
    const place: KeptPlace =
      entry === undefined
        ? {
            // With no conversation known (a session that never named one), where the last event was.
            conversation: read?.conversation ?? conversationOf(key) ?? last?.conversation ?? '',
            ...(read?.offset === undefined ? {} : { offset: read.offset }),
            k: 0,
            by: 'read-place',
          }
        : {
            conversation: entry.conversation,
            offset: entry.from,
            k: last?.by === 'entry' && sameEntry(last, entry) ? last.k + 1 : 0,
            by: 'entry',
          };
    const kept = last !== undefined && isAfter(last, place) ? { ...last, by: place.by } : place;
    lastPlaces.set(key, kept);
    return kept;
  };

  /**
   * The marker's place: before its conversation's head. What follows it is
   * at the conversation's start, the head included.
   */
  const placeOfMarker = (key: string, conversation: string): KeptPlace => {
    const place: KeptPlace = { conversation, offset: CONVERSATION_HEAD, k: 0, by: 'entry' };
    lastPlaces.set(key, place);
    begun.set(key, conversation);
    if (reading.get(key)?.conversation !== conversation)
      reading.set(key, { conversation, offset: 0 });
    return place;
  };

  /** The fact naming the conversation a launch noted, with its note, taken. */
  const withNote = (key: string, fact: ActivityFact): ActivityFact => {
    if (fact.type !== 'conversation') return fact;
    const notes = beginnings.get(key);
    const began = notes?.get(fact.conversationId);
    if (began === undefined) return fact;
    notes?.delete(fact.conversationId);
    return { ...fact, began };
  };

  const map = (key: string, heard: readonly HeardFact[]): void => {
    const mapping = mappingOf(key);
    for (const { fact, at, entry } of heard) {
      const span = entry ?? spanOf(fact);
      for (const event of mapping(withNote(key, fact), at)) {
        const place =
          event.type === 'conversation-began'
            ? placeOfMarker(key, event.conversation)
            : placeFor(key, span);
        stream.append(event, place);
      }
      if (fact.type === 'conversation') movedTo(key, fact.conversationId);
    }
  };

  /** The key's events are told in a conversation from now: a reading of it begun ahead counts. */
  const movedTo = (key: string, conversation: string): void => {
    toldIn.set(key, conversation);
    const ahead = readsAhead.get(key);
    if (ahead === undefined || ahead.conversation !== conversation) return;
    readsAhead.delete(key);
    reading.set(key, ahead);
  };
  const order = createActivityOrder({ release: map, clock });

  /** Moves the key's read place by a fact of the record's, before it is ordered. */
  const read = (key: string, fact: ActivityFact): void => {
    if (fact.type === 'record-begun') {
      readTo(key, { conversation: fact.conversation, offset: fact.from });
      for (const watch of cutWatches.get(key) ?? []) {
        if (watch.from === undefined && watch.conversation === fact.conversation) {
          watch.from = fact.from;
        }
      }
      return;
    }
    const span = spanOf(fact);
    if (span !== undefined) readTo(key, { conversation: span.conversation, offset: span.to });
  };

  /**
   * Sets the key's read place; in a conversation its events are not told
   * in yet (the move to it still to tell), only once the move is told.
   */
  const readTo = (key: string, place: ReadPlace & { offset: number }): void => {
    const current = toldIn.get(key) ?? firstToldIn(key);
    if (current !== '' && current !== place.conversation) {
      readsAhead.set(key, place);
    } else reading.set(key, place);
  };

  /** The facts of each key whose launch is under way, held until the host confirms its start. */
  const launching = new Map<string, ActivityFact[]>();

  const feed = (key: string, facts: readonly ActivityFact[]): void => {
    const held = launching.get(key);
    if (held !== undefined) {
      held.push(...facts);
      return;
    }
    // The mapping begins in the conversation the key is in as its first fact is heard: the order
    // may hold that fact past a move of the agent's (a turn's end, as after a restart), which the
    // mapping, begun later, would take for where the key was already.
    if (facts.length > 0) mappingOf(key);
    for (const fact of facts) {
      if (fact.type === 'prompt-taken' && fact.byAgent !== true) hearSource(key, fact);
      read(key, fact);
      order.hear(key, fact);
    }
  };

  const snapshot = (key: string): ActivityPresent => {
    const now = session(key);
    return {
      key,
      at: clock().toISOString(),
      ...(now === undefined ? {} : { session: now }),
      asks: asks.pending(key),
      requests: (channel?.snapshot().pending ?? []).filter(
        (request) => request.session?.key === key,
      ),
    };
  };

  const stops = [
    asks.follow('*', (ask) => feed(ask.key, [{ type: 'ask-opened', ask }])),
    asks.on('settled', (settled) => feed(settled.key, [{ type: 'ask-closed', settled }])),
    channel?.records((record) => {
      if (record.key !== undefined) feed(record.key, [{ type: 'channel-record', record }]);
    }),
  ];

  return {
    noted: (key, prompt) => void notes.set(key, prompt),
    dropNote: (key) => void notes.delete(key),
    beginning(key, conversation, began) {
      const notes = beginnings.get(key) ?? new Map<string, ConversationBeginning>();
      beginnings.set(key, notes);
      if (began !== undefined) {
        notes.set(conversation, began);
        return;
      }
      // A resume: the notes of other conversations are of launches that never reached their agent.
      for (const noted of notes.keys()) if (noted !== conversation) notes.delete(noted);
    },
    launching: (key) => void launching.set(key, []),
    launched(key) {
      const held = launching.get(key);
      launching.delete(key);
      if (held !== undefined) feed(key, held);
    },
    launchFailed(key, began) {
      launching.delete(key);
      notes.delete(key);
      if (began !== undefined) beginnings.get(key)?.delete(began);
    },
    told: (key, facts) => feed(key, facts),
    withdrawn: (key) => feed(key, [{ type: 'prompt-withdrawn' }]),
    gone(key) {
      notes.delete(key);
      order.gone(key);
      mappings.get(key)?.({ type: 'session-ended' }, clock().toISOString());
      sources.delete(key);
      const conversation = reading.get(key)?.conversation ?? conversationOf(key);
      if (conversation !== undefined) reading.set(key, { conversation });
    },
    forget(key) {
      launching.delete(key);
      order.forget(key);
      sources.delete(key);
      mappings.delete(key);
      notes.delete(key);
      beginnings.delete(key);
      begun.delete(key);
      toldIn.delete(key);
      readsAhead.delete(key);
      reading.delete(key);
      lastPlaces.delete(key);
      stream.remove(key);
    },
    follow(key, handler, onSnapshot) {
      if (onSnapshot !== undefined) {
        onSnapshot({ ...snapshot(key), cursor: stream.opening(key) });
      }
      return stream.follow(key, handler);
    },
    connect: (key, after, send) => stream.connect(key, after, () => snapshot(key), send),
    snapshot,
    placeBefore: (key, cursor) => stream.placeKept(key, cursor),
    through: (key, cursor) => stream.through(key, cursor),
    readPlace: (key) => reading.get(key),
    lastBegun: (key) => begun.get(key),
    watchCut(key, conversation) {
      const watch: { conversation: string; from?: number } = { conversation };
      const watches = cutWatches.get(key) ?? new Set();
      watches.add(watch);
      cutWatches.set(key, watches);
      return {
        from: () => watch.from,
        stop() {
          watches.delete(watch);
          if (watches.size === 0) cutWatches.delete(key);
        },
      };
    },
    cursor: () => stream.cursor(),
    close() {
      for (const stop of stops) stop?.();
      order.close();
      stream.close();
    },
  };
}

/** The entry a fact of the record was read from, when read live. */
function spanOf(fact: ActivityFact): RecordSpan | undefined {
  switch (fact.type) {
    case 'message':
    case 'interrupted':
    case 'recorded':
    case 'command-done':
      return fact.span;
    default:
      return undefined;
  }
}

function sameEntry(place: RecordPlace, entry: RecordSpan): boolean {
  return place.conversation === entry.conversation && place.offset === entry.from;
}

/**
 * Whether a place is past another: in a later conversation (a key's
 * conversations only move forward), or further into the same record.
 */
function isAfter(place: RecordPlace, other: RecordPlace): boolean {
  if (place.conversation !== other.conversation) return false;
  const offset = place.offset ?? Number.POSITIVE_INFINITY;
  const otherOffset = other.offset ?? Number.POSITIVE_INFINITY;
  return offset > otherOffset || (offset === otherOffset && place.k > other.k);
}
