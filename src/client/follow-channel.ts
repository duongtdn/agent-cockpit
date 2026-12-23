import type {
  CancelResult,
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelRequest,
  ChannelSettled,
} from '../shared/channel.js';
import {
  type ChannelShape,
  checkAssignmentName,
  checkMessageName,
} from '../shared/channel-shape.js';
import {
  CHANNEL_CANCEL_PATH,
  CHANNEL_RESPOND_PATH,
  type ChannelCancelRequest,
  type ChannelMessage,
  type ChannelRespondRequest,
  type ChannelServerMessage,
} from '../shared/wire.js';
import { callEach } from './app-handlers.js';
import type { Connection } from './connection.js';
import { type StreamReader, typedMessageOf } from './follow-stream.js';
import type { ServerClock } from './server-clock.js';

/**
 * The client's channel: the members of the server's that a page has, over
 * the wire. A page hands no assignment: there is no `assign`.
 */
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
  /** Gives an assignment message's open assignments, then each change: see `ChannelMembers.followAssignments`. */
  followAssignments(message: string, handler: (assignment: ChannelAssignment) => void): () => void;
  /** Gives each agent in the assignment loop, then each change: see `ChannelMembers.followPresence`. */
  followPresence(handler: (presence: ChannelPresence) => void): () => void;
  /** Posts the cancel of an assignment: see `ChannelMembers.cancel`. */
  cancel(id: string): Promise<CancelResult>;
}

/** Who is told of the stream: of a message's calls, of a message's assignments, or of the presence. */
type Subscriber = CallSubscriber | AssignmentSubscriber | PresenceSubscriber;

/** One `on` or `follow` of a message, and the requests it gave while they are pending. */
interface CallSubscriber {
  readonly follows: 'calls';
  readonly message: string;
  /** Whether notices are given too: an `on`'s. */
  readonly notices: boolean;
  readonly handler: (call: ChannelCall) => void;
  readonly settled: ((settled: ChannelSettled) => void) | undefined;
  /** The requests it was given, by id, still pending as far as it knows. */
  readonly given: Map<string, ChannelRequest>;
}

/** One `followAssignments` of a message, and the assignments it gave while they are open. */
interface AssignmentSubscriber {
  readonly follows: 'assignments';
  readonly message: string;
  readonly handler: (assignment: ChannelAssignment) => void;
  /** The open assignments it was given, by id, each as last given. */
  readonly held: Map<string, ChannelAssignment>;
}

/** One `followPresence`, and the agents it was told in the loop. */
interface PresenceSubscriber {
  readonly follows: 'presence';
  readonly handler: (presence: ChannelPresence) => void;
  /** The presence it was last given of each connection in the loop. */
  readonly told: Map<string, ChannelPresence>;
}

/** Where the channel stands as the stream last told: what a subscriber that joins late is given. */
interface Standing {
  /** The requests pending, in the order they opened. */
  readonly pending: Map<string, ChannelRequest>;
  /** The open assignments, by id. */
  readonly assignments: Map<string, ChannelAssignment>;
  /** The presence of each agent in the loop, by connection. */
  readonly presence: Map<string, ChannelPresence>;
}

/** The first message of a connection, as a client reads it: which process of the server's sent it is nothing to it. */
type FirstMessage = Omit<ChannelMessage, 'epoch'>;

/** What the stream tells. */
export type ChannelStreamMessage = Exclude<ChannelServerMessage, ChannelMessage> | FirstMessage;

/** The stream the client's channel is followed by. */
export interface ChannelStream {
  /**
   * Opens it.
   *
   * @param reader - Given each of its messages.
   * @returns A function that closes it.
   */
  follow(reader: StreamReader<ChannelStreamMessage>): () => void;
  /**
   * Told of each subscriber that joins, the stream open.
   *
   * @returns Whether it may be given where the channel last stood.
   */
  joined(): boolean;
}

/**
 * Creates the client's channel: one stream for every `on`, `follow`,
 * `followAssignments` and `followPresence` of the client, opened by the
 * first and closed with the last stop, reconnecting as the other streams
 * do. Each request is given to a subscriber once: as it comes, or from the
 * snapshot of the connection after a gap, which holds every request
 * pending (a notice of a gap is lost to the page: the cockpit stores
 * none). A follow is told the settlement of a request it gave, as it comes
 * or from the snapshot. An assignment is given at each change, and after a
 * gap only when it stands otherwise than last given. A request or an
 * assignment a subscriber holds open that the server knows nothing of any
 * more is told `lost`: it was started anew, or remembers its settlement no
 * longer.
 *
 * @param calls - What its answers and its cancels are sent by.
 * @param stream - What it is followed by.
 * @param channel - The app's declaration, which names are checked against;
 * none when the client was given none.
 * @param clock - The server's clock: told the time of each first message received.
 */
export function createChannelFollowing(
  calls: Pick<Connection, 'request'>,
  stream: ChannelStream,
  channel: ChannelShape | undefined,
  clock: ServerClock,
): ChannelFollowing {
  const subscribers = new Set<Subscriber>();
  let stopStream: (() => void) | undefined;
  /**
   * Where the channel stands as the stream last told; nothing before its
   * first message. A subscriber that joins a stream already told is given
   * it as it joins: the first message it would have been sent was sent
   * before it.
   */
  let standing: Standing | undefined;

  const receive = (message: ChannelStreamMessage): void => {
    if (message.type === 'channel') clock.heard(message.at);
    standing = standingAfter(standing, message);
    for (const subscriber of [...subscribers]) take(subscriber, message);
  };

  const subscribe = (subscriber: Subscriber): (() => void) => {
    subscribers.add(subscriber);
    stopStream ??= stream.follow({
      read: (data) => channelMessageOf(data, clock),
      deliver: receive,
    });
    if (stream.joined() && standing !== undefined)
      take(subscriber, firstMessageOf(standing, clock.now()));
    return () => {
      if (!subscribers.delete(subscriber) || subscribers.size > 0) return;
      stopStream?.();
      stopStream = undefined;
      standing = undefined;
    };
  };

  return {
    on(message, handler) {
      checkMessageName(channel, message, false);
      return subscribe({
        follows: 'calls',
        message,
        notices: true,
        handler,
        settled: undefined,
        given: new Map(),
      });
    },
    follow(message, handler, settled) {
      checkMessageName(channel, message, true);
      return subscribe({
        follows: 'calls',
        message,
        notices: false,
        handler: handler as (call: ChannelCall) => void,
        settled,
        given: new Map(),
      });
    },
    async respond(id, output) {
      const body: ChannelRespondRequest = { id, output };
      await calls.request(CHANNEL_RESPOND_PATH, { method: 'POST', body });
    },
    followAssignments(message, handler) {
      checkAssignmentName(channel, message);
      return subscribe({ follows: 'assignments', message, handler, held: new Map() });
    },
    followPresence(handler) {
      return subscribe({ follows: 'presence', handler, told: new Map() });
    },
    async cancel(id) {
      const body: ChannelCancelRequest = { id };
      return (await calls.request(CHANNEL_CANCEL_PATH, {
        method: 'POST',
        body,
      })) as CancelResult;
    },
  };
}

/** Gives a subscriber what a message of the stream holds for it. */
function take(subscriber: Subscriber, message: ChannelStreamMessage): void {
  switch (subscriber.follows) {
    case 'calls':
      if (message.type === 'channel') takeSnapshot(subscriber, message);
      else if (message.type === 'channel-call') takeCall(subscriber, message.call);
      else if (message.type === 'channel-settled') takeSettled(subscriber, message);
      return;
    case 'assignments':
      if (message.type === 'channel') takeAssignments(subscriber, message);
      else if (message.type === 'channel-assignment')
        takeAssignment(subscriber, message.assignment);
      return;
    case 'presence':
      if (message.type === 'channel') takePresences(subscriber, message);
      else if (message.type === 'channel-presence') takePresence(subscriber, message.presence);
  }
}

/** Where the channel stands, as the first message a subscriber that joins now would have been sent. */
function firstMessageOf(standing: Standing, now: Date): FirstMessage {
  return {
    type: 'channel',
    pending: [...standing.pending.values()],
    settled: [],
    at: now.toISOString(),
    assignments: [...standing.assignments.values()],
    assignmentsSettled: [],
    presence: [...standing.presence.values()],
  };
}

/**
 * Takes where the channel stands, at each connection: each pending request
 * of the subscriber's message it was not given, in order; the settlement
 * of each it was given; and `lost` for each it was given that is listed
 * neither way.
 */
function takeSnapshot(subscriber: CallSubscriber, { pending, settled, at }: FirstMessage): void {
  for (const request of pending) takeCall(subscriber, request);
  for (const each of settled) takeSettled(subscriber, each);
  const open = new Set(pending.map(({ id }) => id));
  for (const request of [...subscriber.given.values()]) {
    if (!open.has(request.id)) takeSettled(subscriber, { ...request, by: 'lost', at });
  }
}

/** Where the channel stands once a message of the stream is taken. */
function standingAfter(
  before: Standing | undefined,
  message: ChannelStreamMessage,
): Standing | undefined {
  if (message.type === 'channel') {
    return {
      pending: new Map(message.pending.map((each) => [each.id, each])),
      assignments: new Map(message.assignments.map((each) => [each.id, each])),
      presence: new Map(message.presence.flatMap((each) => inLoop(each))),
    };
  }
  if (before === undefined) return undefined;
  switch (message.type) {
    case 'channel-settled':
      before.pending.delete(message.id);
      break;
    case 'channel-call':
      if (message.call.kind === 'request') {
        before.pending.set(message.call.id, message.call as ChannelRequest);
      }
      break;
    case 'channel-assignment':
      if (isOpen(message.assignment)) {
        before.assignments.set(message.assignment.id, message.assignment);
      } else before.assignments.delete(message.assignment.id);
      break;
    case 'channel-presence': {
      const { presence } = message;
      if (presence.connection === undefined) break;
      if (presence.state === 'absent') before.presence.delete(presence.connection);
      else before.presence.set(presence.connection, presence);
    }
  }
  return before;
}

/** A presence by its connection, when it has one: the wire's always has. */
function inLoop(presence: ChannelPresence): [string, ChannelPresence][] {
  return presence.connection === undefined ? [] : [[presence.connection, presence]];
}

function isOpen(assignment: ChannelAssignment): boolean {
  return assignment.state === 'queued' || assignment.state === 'taken';
}

/**
 * Takes where the assignments stand, at each connection: the settlement of
 * each one the subscriber holds; each open one of its message it does not
 * hold as listed (another state, another place); and `lost` for each it
 * holds that is listed neither way.
 */
function takeAssignments(subscriber: AssignmentSubscriber, message: FirstMessage): void {
  const listed = new Set<string>();
  // The settlements first: what ended while the stream was down is told before what stands now.
  for (const each of message.assignmentsSettled) {
    listed.add(each.id);
    if (subscriber.held.has(each.id)) takeAssignment(subscriber, each);
  }
  for (const each of message.assignments) {
    listed.add(each.id);
    if (!standsAs(subscriber.held.get(each.id), each)) takeAssignment(subscriber, each);
  }
  for (const held of [...subscriber.held.values()]) {
    if (!listed.has(held.id)) takeAssignment(subscriber, lostOf(held, message.at));
  }
}

/** Whether an open assignment stands as the one held: the same state, a queued one at the same place. */
function standsAs(held: ChannelAssignment | undefined, listed: ChannelAssignment): boolean {
  if (held === undefined || held.state !== listed.state) return false;
  return held.state !== 'queued' || listed.state !== 'queued' || held.place === listed.place;
}

/** Where a record is, as it says it: its `session` and its `target`, each left out where it has none. */
function placeOf({
  session,
  target,
}: Pick<ChannelPresence, 'session' | 'target'>): Pick<ChannelPresence, 'session' | 'target'> {
  return {
    ...(session === undefined ? {} : { session }),
    ...(target === undefined ? {} : { target }),
  };
}

/** An open assignment the server knows nothing of, as lost: no place, when it was taken kept. */
function lostOf(held: ChannelAssignment, at: string): ChannelAssignment {
  const { id, message, input, since, connection } = held;
  return {
    id,
    message,
    input,
    since,
    connection,
    ...placeOf(held),
    state: 'lost',
    ...(held.state === 'taken' ? { takenAt: held.takenAt } : {}),
    settledAt: at,
  };
}

/** An assignment of the subscriber's message as it stands: given; held while open, a settled one only if held. */
function takeAssignment(subscriber: AssignmentSubscriber, assignment: ChannelAssignment): void {
  if (assignment.message !== subscriber.message) return;
  if (isOpen(assignment)) subscriber.held.set(assignment.id, assignment);
  else if (!subscriber.held.delete(assignment.id)) return;
  callEach([subscriber.handler], assignment);
}

/**
 * Takes the agents in the loop, at each connection: `absent` for each
 * connection the subscriber was told in the loop that is listed no longer,
 * then each presence that stands otherwise than last given. Those that left
 * come first, as they do live: a session launched anew while the stream was
 * down has another connection, and a page that keeps one presence for each
 * key ends on the agent that is there.
 */
function takePresences(subscriber: PresenceSubscriber, message: FirstMessage): void {
  const listed = new Set(message.presence.map(({ connection }) => connection));
  for (const [connection, told] of [...subscriber.told]) {
    if (listed.has(connection)) continue;
    takePresence(subscriber, {
      state: 'absent',
      since: message.at,
      connection,
      ...placeOf(told),
    });
  }
  for (const each of message.presence) {
    if (each.connection === undefined) continue;
    if (!isSamePresence(subscriber.told.get(each.connection), each)) takePresence(subscriber, each);
  }
}

/** Whether a connection's presence stands as last given: its state, since when, and its silence. */
function isSamePresence(given: ChannelPresence | undefined, listed: ChannelPresence): boolean {
  return (
    given?.state === listed.state &&
    given.since === listed.since &&
    given.silentSince === listed.silentSince
  );
}

/** A presence: given, and kept while its agent is in the loop. */
function takePresence(subscriber: PresenceSubscriber, presence: ChannelPresence): void {
  if (presence.connection !== undefined) {
    if (presence.state === 'absent') subscriber.told.delete(presence.connection);
    else subscriber.told.set(presence.connection, presence);
  }
  callEach([subscriber.handler], presence);
}

/** A call: a request of the message given once, a notice given to an `on`. */
function takeCall(subscriber: CallSubscriber, call: ChannelCall): void {
  if (call.message !== subscriber.message) return;
  if (call.kind === 'notice') {
    if (subscriber.notices) callEach([subscriber.handler], call);
    return;
  }
  if (subscriber.given.has(call.id)) return;
  subscriber.given.set(call.id, call as ChannelRequest);
  callEach([subscriber.handler], call);
}

/** A settlement: told to a follow that gave its request, once. */
function takeSettled(subscriber: CallSubscriber, settled: ChannelSettled): void {
  if (!subscriber.given.delete(settled.id)) return;
  const { id, message, by, at, connection } = settled;
  const told: ChannelSettled = {
    id,
    message,
    by,
    at,
    connection,
    ...placeOf(settled),
  };
  if (subscriber.settled !== undefined) callEach([subscriber.settled], told);
}

/** A message of the channel's socket; `undefined` for anything else, which is skipped. */
function channelMessageOf(data: unknown, clock: ServerClock): ChannelStreamMessage | undefined {
  const message = typedMessageOf(data);
  switch (message?.type) {
    case 'channel':
      return Array.isArray(message.pending) && Array.isArray(message.settled)
        ? firstMessageRead(message, clock)
        : undefined;
    case 'channel-call':
      return typeof message.call === 'object' && message.call !== null
        ? (message as unknown as ChannelStreamMessage)
        : undefined;
    case 'channel-settled':
      return typeof message.id === 'string'
        ? (message as unknown as ChannelStreamMessage)
        : undefined;
    case 'channel-assignment':
      return typeof message.assignment === 'object' && message.assignment !== null
        ? (message as unknown as ChannelStreamMessage)
        : undefined;
    case 'channel-presence':
      return typeof message.presence === 'object' && message.presence !== null
        ? (message as unknown as ChannelStreamMessage)
        : undefined;
    default:
      return undefined;
  }
}

/** The first message, the assignment loop's part read as empty where it carries none. */
function firstMessageRead(message: Record<string, unknown>, clock: ServerClock): FirstMessage {
  const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  return {
    ...(message as unknown as FirstMessage),
    at: typeof message.at === 'string' ? message.at : clock.now().toISOString(),
    assignments: listOf(message.assignments) as ChannelAssignment[],
    assignmentsSettled: listOf(message.assignmentsSettled) as ChannelAssignment[],
    presence: listOf(message.presence) as ChannelPresence[],
  };
}
