import type { AskingTask } from '../shared/ask.js';
import type {
  CancelResult,
  ChannelCall,
  ChannelRequest,
  ChannelSettled,
} from '../shared/channel.js';
import { CockpitError, type CockpitErrorFields } from '../shared/cockpit-error.js';
import { deepFrozen } from '../shared/deep-frozen.js';
import type { ConnectionPlace } from './connection-place.js';
import { type OwnerOf, RecentSettlements } from './recent-settlements.js';
import type {
  AssignOutcome,
  CancelOutcome,
  ChannelSinks,
  ChannelAssignment as RuntimeAssignment,
  ChannelCall as RuntimeCall,
  ChannelSettlement as RuntimeSettlement,
} from './records.js';
import type { Recipient, Tellings } from './tellings.js';

/** What a request's public record says of where it came from: its connection's place, and the background task that called. */
export type RequestPlace = ConnectionPlace & { readonly task?: AskingTask };

/** What the following of a channel's notices and requests is made of. */
export interface ChannelFollowingOptions {
  /** What a connection's records name it by; `undefined` for a connection of no place. */
  readonly placeOf: (connection: string) => ConnectionPlace | undefined;
  /** Whose memory of settlements a connection's is; one for all by default. */
  readonly ownerOf?: OwnerOf | undefined;
  /** The open requests, in the order they opened. */
  readonly pending: () => readonly RuntimeCall[];
  /** Tells the followers, in one order with what else the channel tells. */
  readonly tellings: Tellings;
  /**
   * Run as a request opens, once those it is told to are known: one who
   * begins to follow meanwhile is given the request by what stands, once.
   * It gives where the request came from, or `undefined` for one that is
   * not to be told, nor listed. By default its connection's place.
   */
  readonly opening?: (call: RuntimeCall) => RequestPlace | undefined;
  /** Given each fact once a snapshot holds it, before any follower is told: for a record of one's own. */
  readonly recorded?: {
    call(call: RuntimeCall, told: ChannelCall): void;
    settled(settlement: RuntimeSettlement, told: ChannelSettled, task?: AskingTask): void;
  };
}

/** What an app follows of a channel's notices and requests, and the settlements a snapshot tells. */
export interface ChannelFollowing {
  /** The runtime's sinks this following takes. */
  readonly sinks: Pick<ChannelSinks, 'notice' | 'requestOpened' | 'requestSettled'>;
  /**
   * Tells a settlement of a request this following never saw open, pending
   * in an earlier process of the app.
   *
   * @param settlement - The runtime's record of it.
   * @param place - What it names its connection by.
   */
  tellLost(settlement: RuntimeSettlement, place: ConnectionPlace): void;
  /**
   * Follows the calls of a message.
   *
   * @param message - The message's name in the declaration.
   * @param handler - Receives each call; what it throws goes to the console.
   * @returns A function that stops following.
   */
  on(message: string, handler: (call: ChannelCall) => void): () => void;
  /**
   * Follows the requests of a message: each one pending, before this
   * returns, then each new one, and each settlement.
   *
   * @param message - The request's name in the declaration.
   * @param handler - Receives each request; what it throws goes to the console.
   * @param settled - Receives each settlement.
   * @returns A function that stops following.
   */
  follow(
    message: string,
    handler: (request: ChannelRequest) => void,
    settled?: (settled: ChannelSettled) => void,
  ): () => void;
  /**
   * Watches every call and every settlement, whatever the message: the wire's.
   *
   * @param onCall - Receives each call told.
   * @param onSettled - Receives each settlement told.
   * @returns A function that stops watching.
   */
  watch(
    onCall: (call: ChannelCall) => void,
    onSettled: (settled: ChannelSettled) => void,
  ): () => void;
  /**
   * Tells where the requests stand.
   *
   * @param owner - Whose settlements alone, as `ownerOf` gives it; everybody's without it.
   * @returns Everybody's requests pending, in the order they opened, and those settled, oldest first.
   */
  snapshot(owner?: string): {
    readonly pending: readonly ChannelRequest[];
    readonly settled: readonly ChannelSettled[];
  };
  /**
   * Forgets one owner's settlements.
   *
   * @param owner - The owner, as `ownerOf` gives it.
   */
  forget(owner: string): void;
  /**
   * Forgets the settlements older than a time.
   *
   * @param time - The time.
   */
  forgetBefore(time: Date): void;
}

/** Someone told what a message's calls bring: an `on`, a `follow`, or for a watcher, of every message. */
interface Follower<Fact> extends Recipient<Fact> {
  readonly message?: string;
}

/**
 * Creates what an app follows of a channel's notices and requests. It knows
 * no session and no user: it is given what a connection's records name it by.
 *
 * @param options - See {@link ChannelFollowingOptions}.
 * @returns The following.
 */
export function createChannelFollowing({
  placeOf,
  ownerOf,
  pending,
  tellings,
  opening = (call) => placeOf(call.connection) ?? {},
  recorded,
}: ChannelFollowingOptions): ChannelFollowing {
  /** The public request of each request told opened and not yet settled. */
  const requests = new Map<string, ChannelRequest>();
  /** The settlements remembered for the snapshot, oldest first. */
  const settlements = new RecentSettlements<ChannelSettled>(ownerOf);
  /** Told each call: the `on` handlers and the watchers. */
  const callFollowers = new Set<Follower<ChannelCall>>();
  /** Told each request: the `follow` handlers. */
  const requestFollowers = new Set<Follower<ChannelRequest>>();
  /** Told each settlement: the `follow`s given a handler of them, and the watchers. */
  const settlementFollowers = new Set<Follower<ChannelSettled>>();

  function noticed(call: RuntimeCall): void {
    const told = publicCall(call, placeOf(call.connection));
    recorded?.call(call, told);
    tellings.tell(followersOf(callFollowers, told), told);
  }

  function opened(call: RuntimeCall): void {
    const followers = followersOf(requestFollowers, call);
    const place = opening(call);
    if (place === undefined) return;
    const told = publicCall(call, place) as ChannelRequest;
    requests.set(call.id, told);
    recorded?.call(call, told);
    // One telling: a handler that settles it has that told once all were told it opened.
    tellings.tell([...followersOf(callFollowers, told), ...followers], told);
  }

  function settledBy(settlement: RuntimeSettlement): void {
    const request = requests.get(settlement.id);
    requests.delete(settlement.id);
    tellSettled(settlement, request);
  }

  /** A settlement remembered for the snapshot, recorded, then told to its followers and the watchers. */
  function tellSettled(settlement: RuntimeSettlement, place: RequestPlace = {}): void {
    const { id, message, by, at, connection } = settlement;
    const told: ChannelSettled = deepFrozen({ id, message, by, at, connection, ...named(place) });
    settlements.remember(id, told, { connection, at: new Date(at) });
    recorded?.settled(settlement, told, place.task);
    tellings.tell(followersOf(settlementFollowers, told), told);
  }

  /** The requests pending, as the app is given them, in the order they opened. */
  const pendingNow = (): ChannelRequest[] =>
    // Read live: a request is pending before it is told, while it opens.
    pending().map(
      (call) =>
        requests.get(call.id) ?? (publicCall(call, placeOf(call.connection)) as ChannelRequest),
    );

  return {
    sinks: { notice: noticed, requestOpened: opened, requestSettled: settledBy },
    tellLost: tellSettled,
    on: (message, handler) => added(callFollowers, { message, handler, stopped: false }),
    follow(message, handler, settled) {
      const standing = pendingNow().filter((request) => request.message === message);
      const follower: Follower<ChannelRequest> = { message, handler, stopped: false };
      const stops = [added(requestFollowers, follower)];
      if (settled !== undefined) {
        stops.push(added(settlementFollowers, { message, handler: settled, stopped: false }));
      }
      tellings.giveStanding(follower, standing);
      return () => {
        for (const stop of stops) stop();
      };
    },
    watch(onCall, onSettled) {
      const stops = [
        added(callFollowers, { handler: onCall, stopped: false }),
        added(settlementFollowers, { handler: onSettled, stopped: false }),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    snapshot: (owner) => ({ pending: pendingNow(), settled: settlements.all(owner) }),
    forget: (owner) => settlements.forget(owner),
    forgetBefore: (time) => settlements.forgetBefore(time),
  };
}

/** A call as the public events carry it. */
function publicCall(call: RuntimeCall, place: RequestPlace = {}): ChannelCall {
  const { id, message, kind, input, since, connection, assignment } = call;
  return deepFrozen({
    id,
    message,
    kind,
    input,
    since,
    connection,
    ...named(place),
    ...(place.task === undefined ? {} : { task: place.task }),
    ...(assignment === undefined ? {} : { assignment }),
  });
}

/** The members a record names its connection by, those it has. */
function named({ session, target }: ConnectionPlace): ConnectionPlace {
  return {
    ...(session === undefined ? {} : { session }),
    ...(target === undefined ? {} : { target }),
  };
}

/** Adds a follower, and gives the function that stops it: one per call, a handler given twice being two followers. */
function added<Fact>(followers: Set<Follower<Fact>>, follower: Follower<Fact>): () => void {
  followers.add(follower);
  return () => {
    follower.stopped = true;
    followers.delete(follower);
  };
}

/** Those told what happens to a call of a message, now, in the order they began. */
function followersOf<Fact>(
  followers: Iterable<Follower<Fact>>,
  { message }: { readonly message: string },
): Follower<Fact>[] {
  return [...followers].filter((each) => each.message === undefined || each.message === message);
}

/**
 * Gives the assignment an `assign` handed, or throws why it was refused.
 *
 * @param outcome - What the runtime answered.
 * @param target - The target, as the app gave it.
 * @param message - The assignment's name, checked against the declaration already.
 * @returns The runtime's record of it.
 * @throws `CockpitError` `invalid-input`, `agent-absent` or `line-full`.
 */
export function assignedOf(
  outcome: AssignOutcome,
  target: CockpitErrorFields['agent-absent']['target'],
  message: string,
): RuntimeAssignment {
  if ('assignment' in outcome) return outcome.assignment;
  const quoted = JSON.stringify(target.key);
  switch (outcome.refused) {
    case 'invalid-input':
      throw new CockpitError(
        'invalid-input',
        `The input does not fit the assignment ${JSON.stringify(message)}.`,
        { issues: outcome.issues },
      );
    case 'no-agent':
      throw new CockpitError(
        'agent-absent',
        `No agent is in the assignment loop for the key ${quoted}.`,
        { target },
      );
    case 'line-full':
      throw new CockpitError(
        'line-full',
        `The line of the key ${quoted} holds ${outcome.limit} assignments already.`,
        { target, limit: outcome.limit },
      );
    case 'unknown-kind':
      // The name was checked against the same declaration: the runtime cannot disagree.
      throw new Error(`The runtime knows no assignment ${JSON.stringify(message)}.`);
  }
}

/**
 * Gives what a `cancel` did.
 *
 * @param outcome - What the runtime answered.
 * @param id - The id given.
 * @returns The action.
 * @throws `CockpitError` `unknown-id`.
 */
export function cancelledOf(outcome: CancelOutcome, id: string): CancelResult {
  if ('cancelled' in outcome) return { action: 'cancelled', state: 'cancelled' };
  if (outcome.refused === 'already-settled') {
    return { action: 'nothing-to-cancel', state: outcome.state };
  }
  throw unknownAssignment(id);
}

/**
 * The refusal of an id no assignment has.
 *
 * @param id - The id given.
 */
export function unknownAssignment(id: string): CockpitError<'unknown-id'> {
  return new CockpitError('unknown-id', `No assignment has the id ${JSON.stringify(id)}.`, { id });
}
