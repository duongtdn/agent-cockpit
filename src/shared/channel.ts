/**
 * The channel's public shapes, the same on the server and in the browser:
 * a call of the agent's, a request, a settlement, an assignment, an agent's
 * presence in the assignment loop, a denial of the channel; the members
 * both sides give, and those only the app's server gives (it alone hands an
 * assignment).
 *
 * @packageDocumentation
 */

import type {
  AnyAnswer,
  AssignInput,
  AssignmentNames,
  AssignmentResult,
  CallInput,
  ChannelShape,
  MessageNames,
  RequestNames,
} from './channel-shape.js';

/** The background task that called, as an ask names its task. */
export interface ChannelTask {
  /** The task's id. */
  readonly id: string;
  /** Its type, as the agent names it (`general-purpose`); `''` when it names none. */
  readonly type: string;
}

/** A call of the agent's to the channel whose input fits its message: a notice delivered, or a request opened. */
export interface ChannelCall<Message extends string = string, Input = unknown> {
  /** Its id: a request's is the one `respond` takes. */
  readonly id: string;
  /** The message's name: the tool the agent called. */
  readonly message: Message;
  /** The message's kind: a notice, told and answered at once; a request, pending until settled. */
  readonly kind: 'notice' | 'request';
  /** Its input as the message's input schema gives it: defaults filled, transforms applied. */
  readonly input: Input;
  /** When its input was found to fit, ISO 8601. */
  readonly since: string;
  /** The agent's MCP client it came from, an opaque id: one per launch of a session. */
  readonly connection: string;
  /** The session it came from; absent only for a connection no session owns. */
  readonly session?: { readonly key: string };
  /** The target it belongs to, as `assign` takes one: `{ key }`; of a session's agent, present exactly when `session` is. */
  readonly target?: { readonly key: string };
  /** The background task that called; absent for the session's own call. */
  readonly task?: ChannelTask;
  /**
   * The id of the assignment the agent held when the call was taken; absent
   * when it held none. The call names no assignment itself: this is the
   * cockpit's reading, by the moment of arrival.
   */
  readonly assignment?: string;
}

/** A call of a request message: pending until settled. */
export interface ChannelRequest<Message extends string = string, Input = unknown>
  extends ChannelCall<Message, Input> {
  readonly kind: 'request';
}

/**
 * A request that left the pending ones: answered by the app (`app`),
 * cancelled by the agent, its turn interrupted, its connection closed, its
 * session ended or the assignment it was made within cancelled by the app
 * (`cancelled`), or `lost`. On the server, and as the `by` of an
 * `already-settled`, `lost` says that it was pending across a restart of the
 * app's server: its stream to the agent went with the stopped process, and
 * the new one tells it, by the id the app was given. On a page it says no
 * more than that the cockpit does not know the request any longer: a restart,
 * or a settlement made while the page was not connected and forgotten since.
 * How it ended may be in the app's own store, which is then right.
 */
export interface ChannelSettled<Message extends string = string> {
  /** The request's id. */
  readonly id: string;
  /** The request's message. */
  readonly message: Message;
  /** What settled it: the app's answer, a cancellation, or neither that is known. */
  readonly by: 'app' | 'cancelled' | 'lost';
  /** When it was settled, ISO 8601. */
  readonly at: string;
  /** The agent's MCP client the request came from, as its call carried it. */
  readonly connection: string;
  /** The session the request came from; absent only for a connection no session owns. */
  readonly session?: { readonly key: string };
  /** The target it belongs to, as `assign` takes one: `{ key }`; of a session's agent, present exactly when `session` is. */
  readonly target?: { readonly key: string };
}

/**
 * A rule that hides the channel, or some of its messages, from a session's
 * agent, found as the session was launched.
 */
export interface ChannelDenial {
  /** Where it is: the person's settings, the project's, the local ones, the managed ones, or the app's own (or the job's) permissions. */
  readonly source: 'user' | 'project' | 'local' | 'managed' | 'app';
  /** The settings file, absolute; none for the app's own. */
  readonly file?: string;
  /** The rule, in the agent's words: `permissions.deny "mcp__app"`. */
  readonly rule: string;
  /**
   * The tools it hides, by name: every one, or these, a message's or one of
   * the assignment loop's (`next_assignment`, `return_<name>`,
   * `fail_assignment`: the loop cannot run without them).
   */
  readonly messages: 'all' | readonly string[];
}

/** Whom an assignment is handed to. In a cockpit of sessions: the session of a key. */
export interface ChannelTarget {
  /** The key of the unit of work whose session's agent takes the assignment. */
  readonly key: string;
}

/**
 * An assignment, as it stands: a new record at each change of state, and
 * for a queued one at each change of its place. `queued` in line behind the
 * work its agent is on; `taken` by the agent; then `done` (its result
 * returned), `failed` (the agent said it cannot be done), `cancelled` (by
 * the app) or `lost` (its agent's session ended, its agent left the loop or
 * made no call for too long, or the app's server restarted). On a page
 * `lost` may also say that the cockpit no longer knows how it ended, settled
 * while the page was not connected: the app's own store is then right.
 */
export type ChannelAssignment<
  Message extends string = string,
  Input = unknown,
  Output = unknown,
> = {
  /** Its id: what `cancel` takes, and the agent names when it returns it. */
  readonly id: string;
  /** Its name in the declaration; the agent reads it as the assignment's `kind`. */
  readonly message: Message;
  /** Its input as the input schema gave it: what the agent was sent. */
  readonly input: Input;
  /** When it was handed, ISO 8601. */
  readonly since: string;
  /** The agent's MCP client it was handed to, an opaque id: one per launch of a session. */
  readonly connection: string;
  /** The session it was handed to; absent only for a connection no session owns. */
  readonly session?: { readonly key: string };
  /** The target it belongs to, as `assign` takes one: `{ key }`; of a session's agent, present exactly when `session` is. */
  readonly target?: { readonly key: string };
} & (
  | {
      readonly state: 'queued';
      /** Its place in its agent's line: 1 is the next to be taken. */
      readonly place: number;
    }
  | {
      readonly state: 'taken';
      /** When the agent took it, ISO 8601. */
      readonly takenAt: string;
    }
  | {
      readonly state: 'done';
      readonly takenAt: string;
      /** When it was settled, ISO 8601. */
      readonly settledAt: string;
      /** The result, as the output schema gave it. */
      readonly output: Output;
    }
  | {
      readonly state: 'failed';
      readonly takenAt: string;
      readonly settledAt: string;
      /** The agent's reason. */
      readonly reason: string;
    }
  | {
      readonly state: 'cancelled' | 'lost';
      /** When the agent took it; absent for one settled from the line. */
      readonly takenAt?: string;
      readonly settledAt: string;
    }
);

/**
 * An agent's place in the assignment loop, read from its calls alone:
 * `waiting` while its call for the next assignment is open; `working` while
 * it holds an assignment, or for a short grace after one ended; `absent`
 * otherwise.
 */
export interface ChannelPresence {
  readonly state: 'waiting' | 'working' | 'absent';
  /** When this state began, ISO 8601. */
  readonly since: string;
  /** While `working`: when its last call came; absent while a request of its is pending. */
  readonly silentSince?: string;
  /** The agent's MCP client; absent only from `presence(target)` of a target with no session. */
  readonly connection?: string;
  /** The session; absent only for a connection no session owns. */
  readonly session?: { readonly key: string };
  /** The target it belongs to, as `assign` takes one: `{ key }`; of a session's agent, present exactly when `session` is. */
  readonly target?: { readonly key: string };
}

/** What a cancel of an assignment did. */
export interface CancelResult {
  /** `cancelled` by this call; `nothing-to-cancel` for one settled before. */
  readonly action: 'cancelled' | 'nothing-to-cancel';
  /** The assignment's state now: `cancelled` by this call, or what settled it before. */
  readonly state: 'done' | 'failed' | 'cancelled' | 'lost';
}

/**
 * The channel's members, as `cockpit.channel` and `client.channel` give
 * them, typed by the declaration. A message is typed `M & MessageNames<C>`,
 * not `M extends MessageNames<C>`, so that a cockpit of any declaration
 * passes where one of another is taken (an app's helper of `Cockpit`), and
 * so that a caller's own type parameter is taken as a name. `M` has a
 * default for the declaration that holds one such name alone: the compiler
 * then takes the literal given for the names' own part, infers no `M`, and
 * falls back on that one name.
 *
 * @typeParam Place - What every record of this entry carries beside its own fields.
 */
export interface ChannelMembers<C, Place = unknown> {
  /**
   * Tells every accepted call of a message as it arrives, notice or request.
   *
   * @param message - A message the declaration holds.
   * @param handler - Receives each call; what it throws goes to the console.
   * @returns A function that stops telling it.
   * @throws `TypeError` for a name the declaration does not hold, or any
   * name with no declaration.
   */
  on<M extends string = MessageNames<C>>(
    message: M & MessageNames<C>,
    handler: (call: ChannelCall<M, CallInput<C, M>> & Place) => void,
  ): () => void;
  /**
   * Follows a request message: its pending requests first, in the order
   * they opened, then each new one.
   *
   * @param message - A request message of the declaration.
   * @param handler - Receives each request; what it throws goes to the console.
   * @param settled - Told each settlement of a request of the message; on a
   * page, `lost` for one the cockpit no longer knows.
   * @returns A function that stops following.
   * @throws `TypeError` for a name the declaration does not hold, a notice,
   * or any name with no declaration.
   */
  follow<M extends string = RequestNames<C>>(
    message: M & RequestNames<C>,
    handler: (request: ChannelRequest<M, CallInput<C, M>> & Place) => void,
    settled?: (settled: ChannelSettled<M> & Place) => void,
  ): () => void;
  /**
   * Answers a pending request.
   *
   * @param id - The request's id.
   * @param output - The answer, checked against the request's output schema.
   * @returns A promise fulfilled once the answer is written to the agent.
   * @throws `CockpitError` `already-settled` (with `by`), `unknown-id`,
   * `invalid-answer` (with `issues`), checked in that order.
   */
  respond(id: string, output: AnyAnswer<C>): Promise<void>;
  /**
   * Follows an assignment of the declaration: each open one as it stands
   * first, in line order (the taken one, then those queued), then each at
   * every change of its state, and a queued one at every change of its
   * place. The result of an assignment comes this way, as its `done`
   * record.
   *
   * @param message - An assignment of the declaration.
   * @param handler - Receives each record; what it throws goes to the console.
   * @returns A function that stops following.
   * @throws `TypeError` for a name the declaration does not hold, a notice,
   * a request, or any name with no declaration.
   */
  followAssignments<M extends string = AssignmentNames<C>>(
    message: M & AssignmentNames<C>,
    handler: (
      assignment: ChannelAssignment<M, CallInput<C, M>, AssignmentResult<C, M>> & Place,
    ) => void,
  ): () => void;
  /**
   * Follows the agents in the assignment loop: the presence of each one
   * waiting or working now, then each change, `absent` among them. An agent
   * never told is absent.
   *
   * @param handler - Receives each presence; what it throws goes to the console.
   * @returns A function that stops following.
   */
  followPresence(handler: (presence: ChannelPresence & Place) => void): () => void;
  /**
   * Cancels an assignment. One queued leaves its line. One taken is
   * `cancelled` for the app at once; its agent learns at its next call on
   * the channel, and a request it made within the assignment is settled
   * `cancelled`. One settled before is left as it is: nothing to cancel is
   * an action, not an error.
   *
   * @param id - The assignment's id.
   * @returns What the cancel did, and the assignment's state now.
   * @throws `CockpitError` `unknown-id`: an id never handed, one of an
   * earlier process of the app's server, or one settled longer ago than the
   * cockpit remembers.
   */
  cancel(id: string): Promise<CancelResult>;
}

/**
 * The channel's members the app's server gives, `cockpit.channel`: those of
 * both sides, and the two only a server has. A browser cannot hand an
 * assignment: the app stands between a page and an agent.
 *
 * @typeParam Target - Whom this entry hands work to.
 * @typeParam Place - What every record of this entry carries beside its own fields.
 */
export interface ServerChannelMembers<C, Target = ChannelTarget, Place = unknown>
  extends ChannelMembers<C, Place> {
  /**
   * Hands an assignment to a target's agent: taken at once by an agent that
   * waits for one, queued behind the work of one that is on another. Its
   * state and its result come by `followAssignments`, whose followers are
   * told before the promise resolves.
   *
   * @param target - Whom it is for.
   * @param message - An assignment of the declaration.
   * @param input - What the agent is sent, checked against the assignment's input schema.
   * @returns The assignment as handed, `taken` or `queued`.
   * @throws `TypeError` for a target of another shape, or a message that is
   * no assignment of the declaration. `CockpitError` `invalid-input` (with
   * `issues`), `agent-absent` (with `target`), `line-full` (with `target`
   * and `limit`), checked in that order.
   */
  assign<M extends string = AssignmentNames<C>>(
    target: Target,
    message: M & AssignmentNames<C>,
    input: AssignInput<C, M>,
  ): Promise<ChannelAssignment<M, CallInput<C, M>, AssignmentResult<C, M>> & Place>;
  /**
   * Reads a target's agent's place in the assignment loop, now.
   *
   * @param target - Whose agent.
   * @returns Its presence; `absent` since now for a target with no agent in the loop.
   * @throws `TypeError` for a target of another shape.
   */
  presence(target: Target): ChannelPresence & Place;
}

/**
 * The channel's members of a cockpit, or a client, with no declaration:
 * no message name is taken. Any cockpit's members pass for them, so that
 * an app's helper of `Cockpit` takes a cockpit of any declaration.
 *
 * @typeParam Place - What every record of this entry carries beside its own fields.
 */
export interface NoChannelMembers<Place = unknown> {
  on(message: never, handler: never): () => void;
  follow(message: never, handler: never, settled?: never): () => void;
  respond(id: string, output: never): Promise<void>;
  followAssignments(message: never, handler: never): () => void;
  /** Told nothing, ever: no agent is in a loop that is not declared. */
  followPresence(handler: (presence: ChannelPresence & Place) => void): () => void;
  /** Rejects `unknown-id`: no assignment was ever handed. */
  cancel(id: string): Promise<CancelResult>;
}

/** The server's channel members with no declaration: no assignment to hand, every target absent. */
export interface NoServerChannelMembers<Target = ChannelTarget, Place = unknown>
  extends NoChannelMembers<Place> {
  assign(target: never, message: never, input: never): Promise<unknown>;
  presence(target: Target): ChannelPresence & Place;
}

/** The channel's members as a declaration, or none, types them. */
export type ChannelMembersOf<C> = C extends ChannelShape ? ChannelMembers<C> : NoChannelMembers;

/** The server's channel members as a declaration, or none, types them. */
export type ServerChannelMembersOf<C> = C extends ChannelShape
  ? ServerChannelMembers<C>
  : NoServerChannelMembers;
