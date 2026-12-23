import { randomBytes } from 'node:crypto';
import type { ChannelAssignment, ChannelPresence } from '../shared/channel.js';
import { deepFrozen } from '../shared/deep-frozen.js';
import type { ChannelMessage } from '../shared/wire.js';
import type { ConnectionPlace } from './connection-place.js';
import { type OwnerOf, RecentSettlements } from './recent-settlements.js';
import type {
  ChannelSinks,
  ChannelAssignment as RuntimeAssignment,
  ChannelPresence as RuntimePresence,
} from './records.js';
import type { Recipient, Tellings } from './tellings.js';

/**
 * What an app follows of the assignment loop: the public records made of
 * the runtime's, the followers, the presence of each agent in the loop,
 * the settlements remembered, and its part of the first message a page is
 * sent. It knows no session: it is given what a connection's records name it by.
 */
export interface AssignmentFollowing {
  /** The runtime's sinks of the loop's assignments and presence, as this following takes them. */
  readonly sinks: Pick<
    ChannelSinks,
    'assignmentQueued' | 'assignmentTaken' | 'assignmentSettled' | 'presenceChanged'
  >;
  /**
   * Gives the public record of an assignment: the very one its followers
   * were told for a record the runtime told, else one made of it.
   *
   * @param record - The runtime's record.
   * @returns The record an app reads, frozen: the fields of its state and no other.
   */
  publicAssignment(record: RuntimeAssignment): ChannelAssignment;
  /**
   * Gives the public record of a presence.
   *
   * @param record - The runtime's record.
   * @returns The record an app reads, frozen, with nothing of the waiting call's own.
   */
  publicPresence(record: RuntimePresence): ChannelPresence;
  /**
   * Follows the assignments of a message: each open one as it stands, in
   * the runtime's order, before this returns; then each record as told,
   * one the handler itself makes meanwhile among them.
   *
   * @param message - The assignment's name in the declaration.
   * @param handler - Receives each record; what it throws goes to the console.
   * @returns A function that stops following.
   */
  followAssignments(message: string, handler: (assignment: ChannelAssignment) => void): () => void;
  /**
   * Follows the agents in the loop: each one waiting or working now,
   * before this returns; then each change, `absent` among them, one the
   * handler itself makes meanwhile too.
   *
   * @param handler - Receives each presence; what it throws goes to the console.
   * @returns A function that stops following.
   */
  followPresence(handler: (presence: ChannelPresence) => void): () => void;
  /**
   * Gives its part of the first message of the wire.
   *
   * @param owner - Whose settlements alone, as `ownerOf` gives it;
   * everybody's without it. What is open and present is everybody's.
   * @returns This following's epoch, the time, the open assignments in the
   * runtime's order, the settlements remembered oldest first, and the
   * presence of each agent in the loop.
   */
  snapshot(
    owner?: string,
  ): Pick<ChannelMessage, 'epoch' | 'at' | 'assignments' | 'assignmentsSettled' | 'presence'>;
  /**
   * Watches every record and every presence the followers are told,
   * whatever the message, in the same order: the wire's.
   *
   * @param onAssignment - Receives each assignment told.
   * @param onPresence - Receives each presence told.
   * @returns A function that stops watching.
   */
  watch(
    onAssignment: (assignment: ChannelAssignment) => void,
    onPresence: (presence: ChannelPresence) => void,
  ): () => void;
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

/** What a following is made of. */
export interface AssignmentFollowingOptions {
  /** What a connection's records name it by; `undefined` for a connection of no place. */
  readonly placeOf: (connection: string) => ConnectionPlace | undefined;
  /** Whose memory of settlements a connection's is; one for all by default. */
  readonly ownerOf?: OwnerOf | undefined;
  /** The open assignments, in the runtime's order: each connection's taken one, then its line. */
  readonly open: () => readonly RuntimeAssignment[];
  /** Tells the followers, in one order with what else the channel tells. */
  readonly tellings: Tellings;
  /** The clock the first message's time is read from. */
  readonly clock?: () => Date;
}

/** A follower of assignments: of one message, or for a watcher of them all. */
interface AssignmentFollower extends Recipient<ChannelAssignment> {
  readonly message?: string;
}

/**
 * Creates what an app follows of the assignment loop.
 *
 * @param options - The place of a connection, the runtime's open assignments, the channel's tellings, a clock.
 * @returns The following.
 */
export function createAssignmentFollowing({
  placeOf,
  ownerOf,
  open,
  tellings,
  clock = () => new Date(),
}: AssignmentFollowingOptions): AssignmentFollowing {
  const epoch = randomBytes(6).toString('hex');
  /** The public record of each record the runtime told, for as long as the runtime's is held. */
  const told = new WeakMap<RuntimeAssignment, ChannelAssignment>();
  /** The place of each connection in the loop, read once: `undefined` kept too. */
  const places = new Map<string, ConnectionPlace | undefined>();
  /** How many assignments each connection has open. */
  const openCount = new Map<string, number>();
  /** The connection of each open one, by its id: it changes when the connection's place is given to another. */
  const openIds = new Map<string, string>();
  /** The presence of each agent in the loop, waiting or working, by connection. */
  const presences = new Map<string, ChannelPresence>();
  const settled = new RecentSettlements<ChannelAssignment>(ownerOf);
  const assignmentFollowers = new Set<AssignmentFollower>();
  const presenceFollowers = new Set<Recipient<ChannelPresence>>();

  /** What a connection's records name it by: read at its first record, kept while it is in the loop. */
  function placeKept(connection: string): ConnectionPlace | undefined {
    if (!places.has(connection)) places.set(connection, deepFrozen(placeOf(connection)));
    return places.get(connection);
  }

  /**
   * Lets a connection's place go once it has neither an open assignment nor
   * a presence, whichever went last: its next record reads it again.
   */
  function letPlaceGo(connection: string): void {
    if (!openCount.has(connection) && !presences.has(connection)) places.delete(connection);
  }

  /** The place of a connection for a record nobody is told: the one kept, else read and not kept. */
  function placeRead(connection: string): ConnectionPlace | undefined {
    return places.has(connection) ? places.get(connection) : deepFrozen(placeOf(connection));
  }

  function assignmentOf(
    record: RuntimeAssignment,
    place: ConnectionPlace | undefined,
  ): ChannelAssignment {
    const made = {
      id: record.id,
      message: record.message,
      input: record.input,
      since: record.since,
      connection: record.connection,
      ...place,
      state: record.state,
      ...(record.place === undefined ? {} : { place: record.place }),
      ...(record.takenAt === undefined ? {} : { takenAt: record.takenAt }),
      ...(record.settledAt === undefined ? {} : { settledAt: record.settledAt }),
      ...(record.state === 'done' ? { output: record.output } : {}),
      ...(record.reason === undefined ? {} : { reason: record.reason }),
    };
    // The runtime's record is frozen to its deepest field: its input and output are shared as they are.
    return Object.freeze(made) as ChannelAssignment;
  }

  function presenceOf(
    record: RuntimePresence,
    place: ConnectionPlace | undefined,
  ): ChannelPresence {
    return Object.freeze({
      state: record.state,
      since: record.since,
      ...(record.silentSince === undefined ? {} : { silentSince: record.silentSince }),
      connection: record.connection,
      ...place,
    });
  }

  function publicAssignment(record: RuntimeAssignment): ChannelAssignment {
    return told.get(record) ?? assignmentOf(record, placeRead(record.connection));
  }

  function tellAssignment(record: RuntimeAssignment): ChannelAssignment {
    const made = assignmentOf(record, placeKept(record.connection));
    told.set(record, made);
    return made;
  }

  function toldOf(assignment: ChannelAssignment): AssignmentFollower[] {
    return [...assignmentFollowers].filter(
      ({ message }) => message === undefined || message === assignment.message,
    );
  }

  function opened(record: RuntimeAssignment): void {
    const { id, connection } = record;
    const before = openIds.get(id);
    if (before !== connection) {
      openIds.set(id, connection);
      openCount.set(connection, (openCount.get(connection) ?? 0) + 1);
      if (before !== undefined) countDown(before);
    }
    const made = tellAssignment(record);
    tellings.tell(toldOf(made), made);
  }

  /** One less open on a connection, which may have been told absent before. */
  function countDown(connection: string): void {
    const left = (openCount.get(connection) ?? 1) - 1;
    if (left > 0) openCount.set(connection, left);
    else openCount.delete(connection);
    letPlaceGo(connection);
  }

  function remember(record: ChannelAssignment, settledAt = record.since): void {
    settled.remember(record.id, record, {
      connection: record.connection,
      at: new Date(settledAt),
      bytes: Buffer.byteLength(JSON.stringify(record)),
    });
  }

  function assignmentSettled(record: RuntimeAssignment): void {
    const made = tellAssignment(record);
    const held = openIds.get(record.id);
    if (held !== undefined) {
      openIds.delete(record.id);
      countDown(held);
    }
    // Another's by now, when it is settled before it was told passed on.
    letPlaceGo(record.connection);
    try {
      // Before it is told: a handler that reads the first message finds it there.
      remember(made, record.settledAt);
    } finally {
      tellings.tell(toldOf(made), made);
    }
  }

  function presenceChanged(record: RuntimePresence): void {
    const made = presenceOf(record, placeKept(record.connection));
    if (record.state === 'absent') {
      presences.delete(record.connection);
      letPlaceGo(record.connection);
    } else presences.set(record.connection, made);
    tellings.tell([...presenceFollowers], made);
  }

  /** Starts a follower: given what stands, then each fact made from here on. */
  function follow<Fact, Follower extends Recipient<Fact>>(
    followers: Set<Follower>,
    follower: Follower,
    standing: readonly Fact[],
  ): () => void {
    followers.add(follower);
    tellings.giveStanding(follower, standing);
    return () => {
      follower.stopped = true;
      followers.delete(follower);
    };
  }

  const openNow = (): ChannelAssignment[] => open().map(publicAssignment);

  return {
    sinks: {
      assignmentQueued: opened,
      assignmentTaken: opened,
      assignmentSettled,
      presenceChanged,
    },
    publicAssignment,
    publicPresence: (record) => presenceOf(record, placeRead(record.connection)),
    followAssignments(message, handler) {
      return follow(
        assignmentFollowers,
        { message, handler, stopped: false },
        openNow().filter((each) => each.message === message),
      );
    },
    followPresence(handler) {
      return follow(presenceFollowers, { handler, stopped: false }, [...presences.values()]);
    },
    snapshot(owner) {
      return {
        epoch,
        at: clock().toISOString(),
        assignments: openNow(),
        assignmentsSettled: settled.all(owner),
        presence: [...presences.values()],
      };
    },
    watch(onAssignment, onPresence) {
      const assignments: AssignmentFollower = { handler: onAssignment, stopped: false };
      const presence: Recipient<ChannelPresence> = { handler: onPresence, stopped: false };
      assignmentFollowers.add(assignments);
      presenceFollowers.add(presence);
      return () => {
        assignments.stopped = true;
        presence.stopped = true;
        assignmentFollowers.delete(assignments);
        presenceFollowers.delete(presence);
      };
    },
    forget: (owner) => settled.forget(owner),
    forgetBefore: (time) => settled.forgetBefore(time),
  };
}
