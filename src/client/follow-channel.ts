import type { ChannelCall, ChannelRequest, ChannelSettled } from '../shared/channel.js';
import { type ChannelShape, checkMessageName } from '../shared/channel-shape.js';
import type { CockpitError } from '../shared/cockpit-error.js';
import {
  CHANNEL_RESPOND_PATH,
  type ChannelRespondRequest,
  type ChannelServerMessage,
  FOLLOW_CHANNEL_PATH,
} from '../shared/wire.js';
import { callEach } from './app-handlers.js';
import type { Connection } from './connection.js';
import { followStream, typedMessageOf } from './follow-stream.js';

/** The client's channel: `on`, `follow` and `respond`, as the server's, over the wire. */
export interface ChannelFollowing {
  /** Gives each call of a message: see `ChannelMembers.on`. */
  on(message: string, handler: (call: ChannelCall) => void): () => void;
  /** Gives a request message's pending requests, then each new one: see `ChannelMembers.follow`. */
  follow(
    message: string,
    handler: (request: ChannelRequest) => void,
    settled?: (settled: ChannelSettled) => void,
  ): () => void;
  /** Posts an answer to a request: see `ChannelMembers.respond`. */
  respond(id: string, output: unknown): Promise<void>;
}

/** One `on` or `follow` of a message, and the requests it gave while they are pending. */
interface Subscriber {
  readonly message: string;
  /** Whether notices are given too: an `on`'s. */
  readonly notices: boolean;
  readonly handler: (call: ChannelCall) => void;
  readonly settled: ((settled: ChannelSettled) => void) | undefined;
  /** The ids of the requests it was given, still pending as far as it knows. */
  readonly given: Set<string>;
}

/**
 * Creates the client's channel: one stream for every `on` and `follow` of
 * the client, opened by the first and closed with the last stop,
 * reconnecting as the other streams do. Each request is given to a
 * subscriber once: as it comes, or from the snapshot of the connection
 * after a gap, which holds every request pending (a notice of a gap is
 * lost to the page: the cockpit stores none). A follow is told the
 * settlement of a request it gave, as it comes or from the snapshot.
 *
 * @param channel - The app's declaration, which names are checked against;
 * none when the client was given none.
 * @param report - Told why the stream's connection could not be made.
 */
export function createChannelFollowing(
  connection: Connection,
  channel: ChannelShape | undefined,
  report: (error: CockpitError) => void,
): ChannelFollowing {
  const subscribers = new Set<Subscriber>();
  let stopStream: (() => void) | undefined;
  /**
   * The requests pending as the stream last told, in the order they opened;
   * none before its first snapshot. A subscriber that joins a stream
   * already told them is given them as it joins: the snapshot it would have
   * been sent was sent before it.
   */
  let pending: Map<string, ChannelRequest> | undefined;

  const receive = (message: ChannelServerMessage): void => {
    pending = pendingAfter(pending, message);
    for (const subscriber of [...subscribers]) {
      if (message.type === 'channel') takeSnapshot(subscriber, message.pending, message.settled);
      else if (message.type === 'channel-call') takeCall(subscriber, message.call);
      else takeSettled(subscriber, message);
    }
  };

  const subscribe = (subscriber: Subscriber): (() => void) => {
    subscribers.add(subscriber);
    stopStream ??= followStream(
      connection,
      FOLLOW_CHANNEL_PATH,
      { read: channelMessageOf, deliver: receive },
      report,
    );
    if (pending !== undefined) takeSnapshot(subscriber, [...pending.values()], []);
    return () => {
      if (!subscribers.delete(subscriber) || subscribers.size > 0) return;
      stopStream?.();
      stopStream = undefined;
      pending = undefined;
    };
  };

  return {
    on(message, handler) {
      checkMessageName(channel, message, false);
      return subscribe({ message, notices: true, handler, settled: undefined, given: new Set() });
    },
    follow(message, handler, settled) {
      checkMessageName(channel, message, true);
      return subscribe({
        message,
        notices: false,
        handler: handler as (call: ChannelCall) => void,
        settled,
        given: new Set(),
      });
    },
    async respond(id, output) {
      const body: ChannelRespondRequest = { id, output };
      await connection.request(CHANNEL_RESPOND_PATH, { method: 'POST', body });
    },
  };
}

/**
 * Takes where the channel stands, at each connection: each pending request
 * of the subscriber's message it was not given, in order; the settlement
 * of each it was given; and forgets each it was given that is no longer
 * pending (settled while the stream was down, its settlement remembered no
 * longer).
 */
function takeSnapshot(
  subscriber: Subscriber,
  pending: readonly ChannelRequest[],
  settled: readonly ChannelSettled[],
): void {
  for (const request of pending) takeCall(subscriber, request);
  for (const each of settled) takeSettled(subscriber, each);
  const open = new Set(pending.map(({ id }) => id));
  for (const id of subscriber.given) if (!open.has(id)) subscriber.given.delete(id);
}

/** The requests pending once a message of the stream is taken. */
function pendingAfter(
  before: Map<string, ChannelRequest> | undefined,
  message: ChannelServerMessage,
): Map<string, ChannelRequest> | undefined {
  if (message.type === 'channel') return new Map(message.pending.map((each) => [each.id, each]));
  if (before === undefined) return undefined;
  if (message.type === 'channel-settled') before.delete(message.id);
  else if (message.call.kind === 'request')
    before.set(message.call.id, message.call as ChannelRequest);
  return before;
}

/** A call: a request of the message given once, a notice given to an `on`. */
function takeCall(subscriber: Subscriber, call: ChannelCall): void {
  if (call.message !== subscriber.message) return;
  if (call.kind === 'notice') {
    if (subscriber.notices) callEach([subscriber.handler], call);
    return;
  }
  if (subscriber.given.has(call.id)) return;
  subscriber.given.add(call.id);
  callEach([subscriber.handler], call);
}

/** A settlement: told to a follow that gave its request, once. */
function takeSettled(subscriber: Subscriber, settled: ChannelSettled): void {
  if (!subscriber.given.delete(settled.id)) return;
  const { id, message, by, at, connection, session } = settled;
  const told: ChannelSettled = {
    id,
    message,
    by,
    at,
    connection,
    ...(session === undefined ? {} : { session }),
  };
  if (subscriber.settled !== undefined) callEach([subscriber.settled], told);
}

/** A message of the channel's socket; `undefined` for anything else, which is skipped. */
function channelMessageOf(data: unknown): ChannelServerMessage | undefined {
  const message = typedMessageOf(data);
  switch (message?.type) {
    case 'channel':
      return Array.isArray(message.pending) && Array.isArray(message.settled)
        ? (message as unknown as ChannelServerMessage)
        : undefined;
    case 'channel-call':
      return typeof message.call === 'object' && message.call !== null
        ? (message as unknown as ChannelServerMessage)
        : undefined;
    case 'channel-settled':
      return typeof message.id === 'string'
        ? (message as unknown as ChannelServerMessage)
        : undefined;
    default:
      return undefined;
  }
}
