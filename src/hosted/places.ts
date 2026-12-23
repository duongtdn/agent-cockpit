import { randomUUID } from 'node:crypto';
import type { ChannelServer, GatedCall } from '../channel-server/index.js';
import { isSessionKey } from '../shared/session.js';

/** A place in a hosted channel: a user of the app's, and the key of what they work on. */
export interface HostedTarget {
  /** The user's id, as the app's `authenticate` gives it. */
  readonly user: string;
  /** The key: `[a-z0-9-]`, 1 to 100 characters. */
  readonly key: string;
}

/** The longest id of a user's, in characters. */
const USER_MAX_LENGTH = 256;

/**
 * Tells whether a value can be a user's id.
 *
 * @param value - What the app gave.
 * @returns `true` for a text of 1 to 256 characters.
 */
export function isUserId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= USER_MAX_LENGTH;
}

/**
 * Refuses a target of another shape: read as "no agent there", a typo would
 * be one for ever.
 *
 * @param target - What the app gave.
 * @throws `TypeError` for what is no `{ user, key }`.
 */
export function checkTarget(target: unknown): asserts target is HostedTarget {
  const { user, key } = (typeof target === 'object' && target !== null ? target : {}) as {
    user?: unknown;
    key?: unknown;
  };
  if (isUserId(user) && typeof key === 'string' && isSessionKey(key)) return;
  throw new TypeError(
    "A target is { user, key }: a user's id of 1 to 256 characters, and a key [a-z0-9-] of 1 to 100.",
  );
}

/** What an agent is told whose place an agent started later has. */
const STOP =
  'Another agent, started later, now takes the work of this place. Stop: do not call next_assignment again now. Tell the person that this terminal no longer receives work, and how to have it back: close this agent and start it again here, then ask it to wait for work. An agent started again takes the place at once.';

/** What a waiting call is answered whose own agent, connected anew, waits by another. */
const REPLACED = 'Another call of yours waits in place of this one. Nothing is to be done.';

/** One client of an agent's, from its `initialize` until it is ended. */
export class AgentSession {
  /** What the agent names it by, at each request: known to it alone. */
  readonly id = randomUUID();
  /** What the runtime, and every record, name it by. */
  readonly connection = randomUUID();
  readonly target: HostedTarget;
  /**
   * How late its agent came to wait for work, among all of this process:
   * given at its first waiting call and never changed, so that no two
   * agents take a place from each other in turn. None before.
   */
  rank: number | undefined;

  /** @param target - Where its agent works. */
  constructor(target: HostedTarget) {
    this.target = target;
  }
}

/** What the places ask of the channel's runtime. */
export type PlacesRuntime = Pick<
  ChannelServer,
  'presence' | 'closeConnection' | 'marksOf' | 'succeed'
>;

/** Who works where: the sessions of each user's agents, and which of them has the work of each place. */
export class Places {
  readonly #runtime: PlacesRuntime;
  /** By user, then by the session's id, in the order they began. No user without a session is kept. */
  readonly #users = new Map<string, Map<string, AgentSession>>();
  readonly #byConnection = new Map<string, AgentSession>();
  /** The rank given last. */
  #ranks = 0;

  /** @param runtime - The channel's runtime. */
  constructor(runtime: PlacesRuntime) {
    this.#runtime = runtime;
  }

  /**
   * Begins a session of an agent's.
   *
   * @param target - Where it works.
   * @returns The session.
   */
  begin(target: HostedTarget): AgentSession {
    const session = new AgentSession(target);
    const sessions = this.#users.get(target.user) ?? new Map<string, AgentSession>();
    sessions.set(session.id, session);
    this.#users.set(target.user, sessions);
    this.#byConnection.set(session.connection, session);
    return session;
  }

  /**
   * Finds a session by the id an agent sent.
   *
   * @param target - The user its token is of, and the key it called.
   * @param id - The id.
   * @returns The session; nothing for an id that is not of this very user and key.
   */
  find({ user, key }: HostedTarget, id: string): AgentSession | undefined {
    const session = this.#users.get(user)?.get(id);
    return session?.target.key === key ? session : undefined;
  }

  /**
   * Finds a session by its connection.
   *
   * @param connection - The connection, as the records name it.
   * @returns The session, until it is ended.
   */
  of(connection: string): AgentSession | undefined {
    return this.#byConnection.get(connection);
  }

  /**
   * Finds the agent that has the work of a place.
   *
   * @param target - The place.
   * @returns Its session; nothing when none is in the assignment loop there.
   */
  holderOf({ user, key }: HostedTarget): AgentSession | undefined {
    for (const session of this.#users.get(user)?.values() ?? []) {
      if (session.target.key === key && this.#inTheLoop(session)) return session;
    }
    return undefined;
  }

  /**
   * Decides whether a call of the loop's is served, in the step that serves
   * it: the work of a place is of the agent that came to wait there last.
   * One that comes later takes it; the same agent, connected anew, is
   * passed it with all it holds; one that came earlier is refused.
   *
   * @param call - The call.
   * @returns What refuses it; nothing when it is served.
   */
  admit({ connection, tool, ref }: GatedCall): string | undefined {
    const session = this.of(connection);
    if (session === undefined || tool === 'request') return undefined;
    const holder = this.holderOf(session.target);
    if (tool === 'next') session.rank ??= this.#sameAgentAs(session, ref)?.rank ?? ++this.#ranks;
    if (holder === undefined || holder === session) return undefined;
    // One that never waited has no rank and no place to lose: it is told as any other that it holds nothing.
    const [rank, holders] = [session.rank, holder.rank];
    if (rank === undefined || holders === undefined) return undefined;
    if (rank < holders) return STOP;
    if (tool === 'next') {
      this.#runtime.succeed(
        holder.connection,
        connection,
        rank === holders ? { told: REPLACED, held: 'passed' } : { told: STOP, held: 'lost' },
      );
    }
    return undefined;
  }

  /**
   * Ends a session: what it holds is settled, each told, and its id is
   * unknown from then on.
   *
   * @param session - The session; nothing happens to one ended before.
   */
  end(session: AgentSession): void {
    // First: what is told of it names its place.
    this.#runtime.closeConnection(session.connection);
    this.#byConnection.delete(session.connection);
    const { user } = session.target;
    const sessions = this.#users.get(user);
    sessions?.delete(session.id);
    if (sessions?.size === 0) this.#users.delete(user);
  }

  /**
   * Ends every session of a user's.
   *
   * @param user - The user.
   * @returns Whether there was one.
   */
  endAllOf(user: string): boolean {
    const sessions = [...(this.#users.get(user)?.values() ?? [])];
    for (const session of sessions) this.end(session);
    return sessions.length > 0;
  }

  /** Forgets every session, the runtime closed. */
  clear(): void {
    this.#users.clear();
    this.#byConnection.clear();
  }

  /**
   * The session a waiting call shows to be the same agent's: one of the
   * place, known by a call that carried the same mark, which an agent that
   * lost its connection sends again on the next.
   */
  #sameAgentAs({ target, id }: AgentSession, ref: string | undefined): AgentSession | undefined {
    if (ref === undefined) return undefined;
    for (const session of this.#users.get(target.user)?.values() ?? []) {
      if (session.id === id || session.target.key !== target.key) continue;
      if (this.#runtime.marksOf(session.connection).includes(ref)) return session;
    }
    return undefined;
  }

  #inTheLoop({ connection }: AgentSession): boolean {
    return this.#runtime.presence(connection).state !== 'absent';
  }
}
