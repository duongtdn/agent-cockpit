/**
 * The channel's public shapes, the same on the server and in the browser:
 * a call of the agent's, a request, a settlement, a denial of the channel,
 * and the members `channel.on`, `follow` and `respond` both sides give.
 *
 * @packageDocumentation
 */

import type {
  AnyAnswer,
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
  /** The background task that called; absent for the session's own call. */
  readonly task?: ChannelTask;
}

/** A call of a request message: pending until settled. */
export interface ChannelRequest<Message extends string = string, Input = unknown>
  extends ChannelCall<Message, Input> {
  readonly kind: 'request';
}

/**
 * A request that left the pending ones: answered by the app (`app`),
 * cancelled by the agent, its turn interrupted, its connection closed or
 * its session ended (`cancelled`), or pending across a restart of the
 * app's server (`lost`: its stream to the agent went with the stopped
 * process; told by the new one, by the id the app was given).
 */
export interface ChannelSettled<Message extends string = string> {
  /** The request's id. */
  readonly id: string;
  /** The request's message. */
  readonly message: Message;
  /** What settled it: the app's answer, a cancellation, or a restart. */
  readonly by: 'app' | 'cancelled' | 'lost';
  /** When it was settled, ISO 8601. */
  readonly at: string;
  /** The agent's MCP client the request came from, as its call carried it. */
  readonly connection: string;
  /** The session the request came from; absent only for a connection no session owns. */
  readonly session?: { readonly key: string };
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
  /** The messages it hides: every one, or these. */
  readonly messages: 'all' | readonly string[];
}

/**
 * The channel's members, as `cockpit.channel` and `client.channel` give
 * them, typed by the declaration. A message is typed `M & MessageNames<C>`,
 * not `M extends MessageNames<C>`, so that a cockpit of any declaration
 * passes where one of another is taken (an app's helper of `Cockpit`).
 */
export interface ChannelMembers<C> {
  /**
   * Tells every accepted call of a message as it arrives, notice or request.
   *
   * @param message - A message the declaration holds.
   * @param handler - Receives each call; what it throws goes to the console.
   * @returns A function that stops telling it.
   * @throws `TypeError` for a name the declaration does not hold, or any
   * name with no declaration.
   */
  on<M extends string>(
    message: M & MessageNames<C>,
    handler: (call: ChannelCall<M, CallInput<C, M>>) => void,
  ): () => void;
  /**
   * Follows a request message: its pending requests first, in the order
   * they opened, then each new one.
   *
   * @param message - A request message of the declaration.
   * @param handler - Receives each request; what it throws goes to the console.
   * @param settled - Told each settlement of a request of the message.
   * @returns A function that stops following.
   * @throws `TypeError` for a name the declaration does not hold, a notice,
   * or any name with no declaration.
   */
  follow<M extends string>(
    message: M & RequestNames<C>,
    handler: (request: ChannelRequest<M, CallInput<C, M>>) => void,
    settled?: (settled: ChannelSettled<M>) => void,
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
}

/**
 * The channel's members of a cockpit, or a client, with no declaration:
 * no message name is taken. Any cockpit's members pass for them, so that
 * an app's helper of `Cockpit` takes a cockpit of any declaration.
 */
export interface NoChannelMembers {
  on(message: never, handler: never): () => void;
  follow(message: never, handler: never, settled?: never): () => void;
  respond(id: string, output: never): Promise<void>;
}

/** The channel's members as a declaration, or none, types them. */
export type ChannelMembersOf<C> = C extends ChannelShape ? ChannelMembers<C> : NoChannelMembers;
