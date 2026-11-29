/**
 * What both sides of the cockpit read of a channel declaration, typed by
 * its shape: a schema is read structurally, by zod 4's own phantom types
 * (`_zod.input`, `_zod.output`), so that this module imports no package
 * and the browser's client can name a declaration's types with it.
 *
 * @packageDocumentation
 */

/** A schema as zod 4 types one: the value it takes and the value it gives. */
export interface SchemaShape {
  readonly _zod: { readonly input: unknown; readonly output: unknown };
}

/** A message of a declaration, as both sides read it. */
export interface MessageShape {
  readonly kind: 'notice' | 'request';
  readonly description: string;
  /** The schema of what the agent sends. */
  readonly input: SchemaShape;
  /** A request's: the schema of the app's answer. */
  readonly output?: SchemaShape;
}

/** A channel declaration: its messages by name. `defineChannel` gives one. */
export type ChannelShape = Readonly<Record<string, MessageShape>>;

/** The names of a declaration's messages; none with no declaration. */
export type MessageNames<C> = C extends ChannelShape ? Extract<keyof C, string> : never;

/** The names of a declaration's requests: the messages `follow` takes. */
export type RequestNames<C> = {
  [M in MessageNames<C>]: C extends ChannelShape
    ? C[M]['kind'] extends 'request'
      ? M
      : never
    : never;
}[MessageNames<C>];

/** What a call of a message carries as its input: the input schema's output. */
export type CallInput<C, M extends string> = C extends ChannelShape
  ? M extends keyof C
    ? C[M]['input']['_zod']['output']
    : never
  : never;

/** What an answer to a request takes: its output schema's input. */
export type AnswerInput<C, M extends string> = C extends ChannelShape
  ? M extends keyof C
    ? C[M] extends { readonly output: SchemaShape }
      ? C[M]['output']['_zod']['input']
      : never
    : never
  : never;

/** What an answer to any request of a declaration takes: `respond` knows only the request's id. */
export type AnyAnswer<C> = { [M in RequestNames<C>]: AnswerInput<C, M> }[RequestNames<C>];

/**
 * Tells a message's kind, from the declaration: what the client checks a
 * name with before it follows it.
 *
 * @param channel - The declaration; none for a client given none.
 * @param name - The message's name.
 * @returns Its kind; `undefined` for a name the declaration does not hold.
 */
export function messageKind(
  channel: ChannelShape | undefined,
  name: string,
): 'notice' | 'request' | undefined {
  if (channel === undefined || !Object.hasOwn(channel, name)) return undefined;
  return channel[name]?.kind;
}

/**
 * Checks a message name as `on` and `follow` take it, against the
 * declaration: one it does not hold, or a notice given to `follow`, is a
 * programming error.
 *
 * @param channel - The declaration; none when the app gave none.
 * @param name - The message's name.
 * @param requestsOnly - Whether only a request is taken (`follow`).
 * @throws `TypeError` for a name the declaration does not hold, every name
 * when there is none, and a notice when only a request is taken.
 */
export function checkMessageName(
  channel: ChannelShape | undefined,
  name: string,
  requestsOnly: boolean,
): void {
  const kind = messageKind(channel, name);
  if (kind === undefined) {
    throw new TypeError(
      channel === undefined
        ? `The cockpit has no channel: no message ${JSON.stringify(name)}.`
        : `The channel declares no message ${JSON.stringify(name)}.`,
    );
  }
  if (requestsOnly && kind !== 'request') {
    throw new TypeError(
      `The message ${JSON.stringify(name)} is a notice: only a request is followed.`,
    );
  }
}
