import type { Issue } from '../shared/cockpit-error.js';

/**
 * A call of the agent's whose input fits its message: a notice delivered,
 * or a request opened. Frozen to its deepest field before any sink sees it.
 */
export interface ChannelCall {
  /** Its id, as the runtime's `idOf` gave it (a random UUID by default): a request's is the id `respond` takes. */
  readonly id: string;
  /** The connection it came on, as `authenticate` gave it. */
  readonly connection: string;
  /** The message's name in the declaration: the tool called. */
  readonly message: string;
  readonly kind: 'notice' | 'request';
  /** The input as the message's schema gives it: defaults filled, transforms applied. */
  readonly input: unknown;
  /** The arguments as received, before the schema: what the agent's own record of the call holds. */
  readonly arguments: unknown;
  /** When its input was found to fit, ISO 8601. */
  readonly since: string;
  /** The call's `_meta` as received (the agent's own id of the call among it); `{}` when none. */
  readonly meta: Readonly<Record<string, unknown>>;
  /**
   * The id of the assignment its connection held when the call was taken;
   * none when it held none. The call names no assignment itself: this is the
   * runtime's reading, by the moment of arrival.
   */
  readonly assignment?: string;
}

/**
 * A call of a declared message answered as a tool error, nothing delivered
 * and no request opened: its input does not fit, or the assignment its
 * connection held ended without it and this call is the one that tells the
 * agent.
 */
export interface ChannelRefusal {
  readonly connection: string;
  readonly message: string;
  readonly kind: 'notice' | 'request';
  /** The arguments as received, frozen. */
  readonly arguments: unknown;
  /**
   * Each way they do not fit; none when the input was never judged: `ended`
   * is there, or the connection's place was given to another and this call
   * is the one that tells its agent.
   */
  readonly issues: readonly Issue[];
  /**
   * The assignment the connection held, cancelled or lost meanwhile: the
   * call was answered with that news in place of anything it asked for.
   */
  readonly ended?: { readonly assignment: string; readonly state: 'cancelled' | 'lost' };
  /** When it was refused, ISO 8601. */
  readonly at: string;
  readonly meta: Readonly<Record<string, unknown>>;
}

/**
 * A call of a tool of the assignment loop (the waiting tool, a result tool,
 * the failure tool) that reached its step, whatever came of it. Frozen to
 * its deepest field.
 */
export interface ChannelLoopCall {
  readonly connection: string;
  /** The tool, as called. */
  readonly tool: string;
  /** The arguments as received: what the agent's own record of the call holds. */
  readonly arguments: unknown;
  /** When it reached its step, ISO 8601. */
  readonly at: string;
  /** The call's `_meta` as received; `{}` when none. */
  readonly meta: Readonly<Record<string, unknown>>;
}

/** A request that left the open ones: answered by the app, cancelled, or lost with an earlier process. */
export interface ChannelSettlement {
  readonly id: string;
  readonly connection: string;
  readonly message: string;
  /**
   * `app` when answered; `cancelled` when the agent cancelled it, its
   * connection closed, an answer found the connection gone, or the app
   * cancelled the assignment it was made within; `lost` when
   * it was pending in an earlier process of the app, whose stream to the
   * agent went with it.
   */
  readonly by: 'app' | 'cancelled' | 'lost';
  /** When it was settled, ISO 8601. */
  readonly at: string;
  /** For `app`: the answer written to the agent, as the output schema gave it. */
  readonly output?: unknown;
}

/**
 * An assignment, as the runtime tells it: frozen to its deepest field, a new
 * record at each change of state.
 */
export interface ChannelAssignment {
  /** Its id, a random UUID: what the agent names when it returns it, and `cancel` takes. */
  readonly id: string;
  /** The connection it was handed to, as `authenticate` gave it. */
  readonly connection: string;
  /** Its name in the declaration; the agent reads it as the assignment's `kind`. */
  readonly message: string;
  /** The input as the assignment's schema gave it: what the agent is sent. */
  readonly input: unknown;
  /**
   * `queued` in line behind the work its connection is on; `taken` by the
   * agent; then `done` (its result returned), `failed` (the agent said it
   * cannot be done), `cancelled` (by the app) or `lost` (its connection
   * closed, left the loop, or was silent past the limit).
   */
  readonly state: 'queued' | 'taken' | 'done' | 'failed' | 'cancelled' | 'lost';
  /** When it was handed, ISO 8601. */
  readonly since: string;
  /** While `queued`: its place in its connection's line, 1 the next to be taken. */
  readonly place?: number;
  /** When the agent took it; none for one that never was. */
  readonly takenAt?: string;
  /** When it was settled. */
  readonly settledAt?: string;
  /** For `done`: the result, as the output schema gave it. */
  readonly output?: unknown;
  /** For `failed`: the agent's reason. */
  readonly reason?: string;
}

/** A connection's place in the assignment loop, read from its calls alone. */
export interface ChannelPresence {
  readonly connection: string;
  /**
   * `waiting` while its waiting call is open; `working` while it holds an
   * assignment (one cancelled that its agent was not told of yet included)
   * or the grace after one runs; else `absent`.
   */
  readonly state: 'waiting' | 'working' | 'absent';
  /** When this state began, ISO 8601. */
  readonly since: string;
  /** While `working`: when its last call came; none while a request of its is open. */
  readonly silentSince?: string;
  /** While `waiting`: the waiting call's `_meta` as received, `{}` when none. */
  readonly meta?: Readonly<Record<string, unknown>>;
}

/** What came of handing an assignment: it, `taken` or `queued`, or why it was refused. */
export type AssignOutcome =
  | { readonly assignment: ChannelAssignment }
  | { readonly refused: 'unknown-kind' }
  | { readonly refused: 'invalid-input'; readonly issues: readonly Issue[] }
  | { readonly refused: 'no-agent' }
  | { readonly refused: 'line-full'; readonly limit: number };

/** What came of cancelling an assignment: it, `cancelled`, or why it was refused. */
export type CancelOutcome =
  | { readonly cancelled: ChannelAssignment }
  | { readonly refused: 'unknown-id' }
  | {
      readonly refused: 'already-settled';
      readonly state: 'done' | 'failed' | 'cancelled' | 'lost';
    };

/**
 * What the runtime tells of what it learns, each fact once, synchronously,
 * in the step that makes it. What a sink throws goes to `reportFailure` and
 * changes nothing the agent reads.
 */
export interface ChannelSinks {
  /** A notice delivered. */
  notice(call: ChannelCall): void;
  /** A request opened: pending until settled. */
  requestOpened(call: ChannelCall): void;
  /** A request settled; always after its `requestOpened`. */
  requestSettled(settlement: ChannelSettlement): void;
  /**
   * A call of a declared message refused: for an input that does not fit,
   * or answered with the news that the assignment its connection held has
   * ended (`ended`).
   */
  callRefused(refusal: ChannelRefusal): void;
  /**
   * An assignment in line: told when it joins the line, handed while its
   * connection is on other work, and again at each change of its place,
   * after what moved it was told.
   */
  assignmentQueued(assignment: ChannelAssignment): void;
  /** An assignment taken by the agent: written as its waiting call's result. */
  assignmentTaken(assignment: ChannelAssignment): void;
  /** An assignment settled; always after its `assignmentQueued` or `assignmentTaken`. */
  assignmentSettled(assignment: ChannelAssignment): void;
  /**
   * A connection's presence changed: its state, since when it is silent, or
   * its waiting call's `_meta`. Told once per step, after the assignment
   * that changed it.
   */
  presenceChanged(presence: ChannelPresence): void;
  /**
   * A call of a tool of the loop that reached its step, whatever came of
   * it: told first in that step, before the assignment and the presence the
   * call changes. Not for a call dropped before its step, nor one whose
   * check threw.
   */
  loopCalled(call: ChannelLoopCall): void;
}
