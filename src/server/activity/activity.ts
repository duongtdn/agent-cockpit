import type { ActivitySnapshot, LiveActivityEvent, PromptSource } from '../../shared/activity.js';
import type { ChannelRequest } from '../../shared/channel.js';
import type { Session } from '../../shared/session.js';
import type { ActivityServerMessage } from '../../shared/wire.js';
import type { Asks } from '../asks/asks.js';
import type { DriverEvent } from '../driver.js';
import type { ChannelRecord } from '../sessions/session-channels.js';
import { type ActivityFact, type ActivityMapping, createActivityMapping } from './mapping.js';
import { createActivityOrder, type HeardFact } from './order.js';
import { createActivityStream } from './stream.js';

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

/** The cockpit's activity: what the sessions feed, and what the app and the wire follow. */
export interface Activity extends SessionsActivity {
  /** `cockpit.activity.follow`: the key's events held, then each new one; never a gap. */
  follow(key: string, handler: (event: LiveActivityEvent) => void): () => void;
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
  snapshot(key: string): ActivitySnapshot;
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
}: ActivityOptions): Activity {
  const stream = createActivityStream({ handlerThrew, clock });
  const mappings = new Map<string, ActivityMapping>();
  const notes = new Map<string, string>();
  /**
   * The sources of each key's prompts heard and not yet mapped, in the
   * order heard: a prompt is matched against the note when it is heard,
   * since the order may hold it while the app sends the next one.
   */
  const sources = new Map<string, Exclude<PromptSource, 'agent'>[]>();

  const hearSource = (key: string, prompt: string | undefined): void => {
    const matched = prompt !== undefined && notes.get(key) === prompt;
    if (matched) notes.delete(key);
    const heard = sources.get(key) ?? [];
    heard.push(matched ? 'app' : 'terminal');
    sources.set(key, heard);
  };

  const mappingOf = (key: string): ActivityMapping => {
    const found = mappings.get(key);
    if (found !== undefined) return found;
    const made = createActivityMapping({
      key,
      conversation: conversationOf(key) ?? '',
      sourceOf: () => sources.get(key)?.shift() ?? 'terminal',
    });
    mappings.set(key, made);
    return made;
  };

  const map = (key: string, heard: readonly HeardFact[]): void => {
    const mapping = mappingOf(key);
    for (const { fact, at } of heard) {
      for (const event of mapping(fact, at)) stream.append(event);
    }
  };
  const order = createActivityOrder({ release: map, clock });

  const feed = (key: string, facts: readonly ActivityFact[]): void => {
    for (const fact of facts) {
      if (fact.type === 'prompt-taken' && fact.byAgent !== true) hearSource(key, fact.prompt);
      order.hear(key, fact);
    }
  };

  const snapshot = (key: string): ActivitySnapshot => {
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
    told: (key, facts) => feed(key, facts),
    withdrawn: (key) => feed(key, [{ type: 'prompt-withdrawn' }]),
    gone(key) {
      notes.delete(key);
      order.gone(key);
    },
    forget(key) {
      order.forget(key);
      sources.delete(key);
      mappings.delete(key);
      notes.delete(key);
      stream.remove(key);
    },
    follow: (key, handler) => stream.follow(key, handler),
    connect: (key, after, send) => stream.connect(key, after, () => snapshot(key), send),
    snapshot,
    cursor: () => stream.cursor(),
    close() {
      for (const stop of stops) stop?.();
      order.close();
      stream.close();
    },
  };
}
