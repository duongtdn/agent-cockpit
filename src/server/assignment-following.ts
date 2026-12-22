import { randomBytes } from 'node:crypto';
import type {
  ChannelSinks,
  ChannelAssignment as RuntimeAssignment,
  ChannelPresence as RuntimePresence,
} from '../channel-server/index.js';
import type { ChannelAssignment, ChannelPresence } from '../shared/channel.js';
import type { ChannelMessage } from '../shared/wire.js';

/** How many settled assignments are remembered for the first message. */
const SETTLED_KEPT = 1000;

/** How many bytes of JSON the settled assignments remembered may hold together. */
const SETTLED_BYTES_KEPT = 1024 * 1024;

/** The session of a connection, as an assignment and a presence name it. */
interface SessionNamed {
  readonly key: string;
}

/**
 * What an app follows of the assignment loop: the public records made of
 * the runtime's, the followers, the presence of each agent in the loop,
 * the settlements remembered, and its part of the first message a page is
 * sent. It knows no session: it is given the one of a connection.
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
   * the runtime's order, before this returns; then each record as told.
   *
   * @param message - The assignment's name in the declaration.
   * @param handler - Receives each record; what it throws goes to the console.
   * @returns A function that stops following.
   */
  followAssignments(message: string, handler: (assignment: ChannelAssignment) => void): () => void;
  /**
   * Follows the agents in the loop: each one waiting or working now,
   * before this returns; then each change, `absent` among them.
   *
   * @param handler - Receives each presence; what it throws goes to the console.
   * @returns A function that stops following.
   */
  followPresence(handler: (presence: ChannelPresence) => void): () => void;
  /**
   * Gives its part of the first message of the wire.
   *
   * @returns This following's epoch, the time, the open assignments in the
   * runtime's order, the settlements remembered oldest first, and the
   * presence of each agent in the loop.
   */
  snapshot(): Pick<
    ChannelMessage,
    'epoch' | 'at' | 'assignments' | 'assignmentsSettled' | 'presence'
  >;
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
}

/** What a following is made of. */
export interface AssignmentFollowingOptions {
  /** The session of a connection; `undefined` for a connection no session owns. */
  readonly sessionOf: (connection: string) => SessionNamed | undefined;
  /** The open assignments, in the runtime's order: each connection's taken one, then its line. */
  readonly open: () => readonly RuntimeAssignment[];
  /** The clock the first message's time is read from. */
  readonly clock?: () => Date;
}

/** Someone told the facts of one kind: a follower of a message, of the presence, or a watcher. */
interface Told<Fact> {
  /** For a follower of assignments: the one message it is told of. */
  readonly message?: string;
  readonly handler: (fact: Fact) => void;
  stopped: boolean;
}

/**
 * Creates what an app follows of the assignment loop.
 *
 * @param options - The session of a connection, the runtime's open assignments, a clock.
 * @returns The following.
 */
export function createAssignmentFollowing({
  sessionOf,
  open,
  clock = () => new Date(),
}: AssignmentFollowingOptions): AssignmentFollowing {
  const epoch = randomBytes(6).toString('hex');
  /** The public record of each record the runtime told, for as long as the runtime's is held. */
  const told = new WeakMap<RuntimeAssignment, ChannelAssignment>();
  /** The session of each connection in the loop, read once: `undefined` kept too. */
  const sessions = new Map<string, SessionNamed | undefined>();
  /** How many assignments each connection has open. */
  const openCount = new Map<string, number>();
  /** The ids open. */
  const openIds = new Set<string>();
  /** The presence of each agent in the loop, waiting or working, by connection. */
  const presences = new Map<string, ChannelPresence>();
  const settled: { readonly record: ChannelAssignment; readonly bytes: number }[] = [];
  let settledBytes = 0;
  const assignmentFollowers = new Set<Told<ChannelAssignment>>();
  const presenceFollowers = new Set<Told<ChannelPresence>>();
  /** The tellings still to make, in the order of the facts. */
  const tellings: (() => void)[] = [];
  let telling = false;

  /** The session a connection's records name: read at its first record, kept while it is in the loop. */
  function sessionKept(connection: string): SessionNamed | undefined {
    if (!sessions.has(connection)) sessions.set(connection, sessionOf(connection));
    return sessions.get(connection);
  }

  /** The session of a connection for a record nobody is told: the one kept, else read and not kept. */
  function sessionRead(connection: string): SessionNamed | undefined {
    return sessions.has(connection) ? sessions.get(connection) : sessionOf(connection);
  }

  function assignmentOf(
    record: RuntimeAssignment,
    session: SessionNamed | undefined,
  ): ChannelAssignment {
    const made = {
      id: record.id,
      message: record.message,
      input: record.input,
      since: record.since,
      connection: record.connection,
      ...(session === undefined ? {} : { session: Object.freeze({ key: session.key }) }),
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

  function presenceOf(record: RuntimePresence, session: SessionNamed | undefined): ChannelPresence {
    return Object.freeze({
      state: record.state,
      since: record.since,
      ...(record.silentSince === undefined ? {} : { silentSince: record.silentSince }),
      connection: record.connection,
      ...(session === undefined ? {} : { session: Object.freeze({ key: session.key }) }),
    });
  }

  function publicAssignment(record: RuntimeAssignment): ChannelAssignment {
    return told.get(record) ?? assignmentOf(record, sessionRead(record.connection));
  }

  /**
   * Tells a fact to those who followed it when it happened, after every
   * fact before it: a handler that makes another fact (a cancel, an assign)
   * has it told once this one reached everyone, so all are told in one order.
   */
  function tell<Fact>(recipients: readonly Told<Fact>[], fact: Fact): void {
    tellings.push(() => {
      for (const recipient of recipients) {
        if (!recipient.stopped) tellHandler(recipient.handler, fact);
      }
    });
    if (telling) return;
    telling = true;
    try {
      for (let next = tellings.shift(); next !== undefined; next = tellings.shift()) next();
    } finally {
      telling = false;
    }
  }

  function tellAssignment(record: RuntimeAssignment): ChannelAssignment {
    const made = assignmentOf(record, sessionKept(record.connection));
    told.set(record, made);
    return made;
  }

  function toldOf(assignment: ChannelAssignment): Told<ChannelAssignment>[] {
    return [...assignmentFollowers].filter(
      ({ message }) => message === undefined || message === assignment.message,
    );
  }

  function opened(record: RuntimeAssignment): void {
    if (!openIds.has(record.id)) {
      openIds.add(record.id);
      openCount.set(record.connection, (openCount.get(record.connection) ?? 0) + 1);
    }
    const made = tellAssignment(record);
    tell(toldOf(made), made);
  }

  function remember(record: ChannelAssignment): void {
    const bytes = Buffer.byteLength(JSON.stringify(record));
    // One that alone passes the bound would push every other out, and still not fit.
    if (bytes > SETTLED_BYTES_KEPT) return;
    settled.push({ record, bytes });
    settledBytes += bytes;
    while (settled.length > SETTLED_KEPT || settledBytes > SETTLED_BYTES_KEPT) {
      settledBytes -= settled.shift()?.bytes ?? 0;
    }
  }

  function assignmentSettled(record: RuntimeAssignment): void {
    const made = tellAssignment(record);
    if (openIds.delete(record.id)) {
      const left = (openCount.get(record.connection) ?? 1) - 1;
      if (left > 0) openCount.set(record.connection, left);
      else openCount.delete(record.connection);
    }
    remember(made);
    tell(toldOf(made), made);
  }

  function presenceChanged(record: RuntimePresence): void {
    const made = presenceOf(record, sessionKept(record.connection));
    if (record.state === 'absent') {
      presences.delete(record.connection);
      // Out of the loop with nothing open: the connection's next record reads its session again.
      if (!openCount.has(record.connection)) sessions.delete(record.connection);
    } else presences.set(record.connection, made);
    tell([...presenceFollowers], made);
  }

  function follow<Fact>(
    followers: Set<Told<Fact>>,
    follower: Told<Fact>,
    standing: readonly Fact[],
  ): () => void {
    followers.add(follower);
    for (const fact of standing) {
      if (!follower.stopped) tellHandler(follower.handler, fact);
    }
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
    publicPresence: (record) => presenceOf(record, sessionRead(record.connection)),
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
    snapshot() {
      return {
        epoch,
        at: clock().toISOString(),
        assignments: openNow(),
        assignmentsSettled: settled.map(({ record }) => record),
        presence: [...presences.values()],
      };
    },
    watch(onAssignment, onPresence) {
      const assignments: Told<ChannelAssignment> = { handler: onAssignment, stopped: false };
      const presence: Told<ChannelPresence> = { handler: onPresence, stopped: false };
      assignmentFollowers.add(assignments);
      presenceFollowers.add(presence);
      return () => {
        assignments.stopped = true;
        presence.stopped = true;
        assignmentFollowers.delete(assignments);
        presenceFollowers.delete(presence);
      };
    },
  };
}

/**
 * Gives a fact to a handler of the app's: what it throws goes to
 * `console.error`, and the handlers after it are still told.
 *
 * @param handler - The app's handler.
 * @param fact - What it is told.
 */
export function tellHandler<Fact>(handler: (fact: Fact) => void, fact: Fact): void {
  try {
    handler(fact);
  } catch (error) {
    console.error(error);
  }
}
