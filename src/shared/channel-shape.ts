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
  readonly kind: 'notice' | 'request' | 'assignment';
  readonly description: string;
  /** The schema of what the agent sends; an assignment's, of what the app sends. */
  readonly input: SchemaShape;
  /** A request's: the schema of the app's answer. An assignment's: of the agent's result. */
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

/** The names of a declaration's assignments: the messages `assign` and `followAssignments` take. */
export type AssignmentNames<C> = {
  [M in MessageNames<C>]: C extends ChannelShape
    ? C[M]['kind'] extends 'assignment'
      ? M
      : never
    : never;
}[MessageNames<C>];

/** What `assign` takes for an assignment: its input schema's input. */
export type AssignInput<C, M extends string> = C extends ChannelShape
  ? M extends keyof C
    ? C[M]['input']['_zod']['input']
    : never
  : never;

/** What an assignment returns: its output schema's output. */
export type AssignmentResult<C, M extends string> = C extends ChannelShape
  ? M extends keyof C
    ? C[M] extends { readonly output: SchemaShape }
      ? C[M]['output']['_zod']['output']
      : never
    : never
  : never;

/**
 * What a call of a message carries as its input, and an assignment's record
 * as what the agent was sent: the input schema's output.
 */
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
): MessageShape['kind'] | undefined {
  if (channel === undefined || !Object.hasOwn(channel, name)) return undefined;
  return channel[name]?.kind;
}

/**
 * Checks a message name as `on` and `follow` take it, against the
 * declaration: one it does not hold, an assignment's (the agent makes no
 * call of it), or a notice given to `follow`, is a programming error.
 *
 * @param channel - The declaration; none when the app gave none.
 * @param name - The message's name.
 * @param requestsOnly - Whether only a request is taken (`follow`).
 * @throws `TypeError` for a name the declaration does not hold, every name
 * when there is none, an assignment's, and a notice when only a request is
 * taken.
 */
export function checkMessageName(
  channel: ChannelShape | undefined,
  name: string,
  requestsOnly: boolean,
): void {
  const kind = declaredKind(channel, name);
  if (kind === 'assignment') {
    throw new TypeError(
      requestsOnly
        ? `The message ${JSON.stringify(name)} is an assignment: only a request is followed.`
        : `The message ${JSON.stringify(name)} is an assignment: the agent makes no call of it.`,
    );
  }
  if (requestsOnly && kind !== 'request') {
    throw new TypeError(
      `The message ${JSON.stringify(name)} is a notice: only a request is followed.`,
    );
  }
}

/**
 * Checks a message name as `assign` and `followAssignments` take it,
 * against the declaration: only an assignment is handed.
 *
 * @param channel - The declaration; none when the app gave none.
 * @param name - The message's name.
 * @throws `TypeError` for a name the declaration does not hold, every name
 * when there is none, a notice and a request.
 */
export function checkAssignmentName(channel: ChannelShape | undefined, name: string): void {
  const kind = declaredKind(channel, name);
  if (kind === 'assignment') return;
  throw new TypeError(
    `The message ${JSON.stringify(name)} is a ${kind}: only an assignment is handed.`,
  );
}

/** A declared message's kind; a name the declaration does not hold is a programming error. */
function declaredKind(channel: ChannelShape | undefined, name: string): MessageShape['kind'] {
  const kind = messageKind(channel, name);
  if (kind !== undefined) return kind;
  throw new TypeError(
    channel === undefined
      ? `The cockpit has no channel: no message ${JSON.stringify(name)}.`
      : `The channel declares no message ${JSON.stringify(name)}.`,
  );
}

/** The tool an agent waits for an assignment on. */
export const NEXT_ASSIGNMENT = 'next_assignment';

/** The tool an agent says an assignment cannot be done with. */
export const FAIL_ASSIGNMENT = 'fail_assignment';

/** What begins the name of the tool that returns an assignment. */
const RESULT_TOOL_PREFIX = 'return_';

/**
 * Names the tool that returns an assignment.
 *
 * @param name - The assignment's name in the declaration.
 * @returns `return_<name>`.
 */
export function resultToolOf(name: string): string {
  return `${RESULT_TOOL_PREFIX}${name}`;
}

/** A tool of the assignment loop, beside a declaration's messages. */
export type LoopTool =
  | { readonly tool: 'next' }
  | { readonly tool: 'fail' }
  | { readonly tool: 'return'; readonly message: string };

/**
 * Tells what a tool of a declaration's server is, beside its messages: the
 * one place the loop's tools are told from a message's.
 *
 * @param channel - The declaration; none when there is none.
 * @param tool - The tool's name, as the server lists it.
 * @returns The loop's tool, a result tool with its assignment's name;
 * `undefined` for a message's tool, an unknown name, and every name when the
 * declaration holds no assignment (there the name may be a message's own).
 */
export function loopToolOf(channel: ChannelShape | undefined, tool: string): LoopTool | undefined {
  if (channel === undefined || assignmentNamesOf(channel).length === 0) return undefined;
  if (tool === NEXT_ASSIGNMENT) return { tool: 'next' };
  if (tool === FAIL_ASSIGNMENT) return { tool: 'fail' };
  if (!tool.startsWith(RESULT_TOOL_PREFIX)) return undefined;
  const message = tool.slice(RESULT_TOOL_PREFIX.length);
  return messageKind(channel, message) === 'assignment' ? { tool: 'return', message } : undefined;
}

/**
 * Tells what a call of a tool of a declaration's server is, as the activity
 * names it.
 *
 * @param channel - The declaration; none when there is none.
 * @param tool - The tool's name, as the agent called it.
 * @returns `notice` or `request` for a message's tool; `assignment` for a
 * tool of the assignment loop; `undefined` for an assignment's own name
 * (the agent makes no call of it) and any other name.
 */
export function callKindOf(
  channel: ChannelShape | undefined,
  tool: string,
): 'notice' | 'request' | 'assignment' | undefined {
  if (loopToolOf(channel, tool) !== undefined) return 'assignment';
  const kind = messageKind(channel, tool);
  return kind === 'assignment' ? undefined : kind;
}

/**
 * Names every tool a declaration is served as, in the order of `tools/list`:
 * its notices and requests in the declaration's order, then, when it holds
 * an assignment, the tool to wait on, each assignment's result tool in the
 * declaration's order, and the tool that says one cannot be done.
 *
 * @param channel - The declaration.
 * @returns The tools' names.
 */
export function toolNamesOf(channel: ChannelShape): string[] {
  const assignments = assignmentNamesOf(channel);
  const messages = Object.keys(channel).filter((name) => !assignments.includes(name));
  if (assignments.length === 0) return messages;
  return [...messages, NEXT_ASSIGNMENT, ...assignments.map(resultToolOf), FAIL_ASSIGNMENT];
}

/** The names of a declaration's assignments, in its order. */
function assignmentNamesOf(channel: ChannelShape): string[] {
  return Object.keys(channel).filter((name) => channel[name]?.kind === 'assignment');
}
