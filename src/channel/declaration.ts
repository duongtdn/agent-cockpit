import type { $ZodObject, $ZodType } from 'zod/v4/core';

/**
 * A notice: the agent tells the app something and goes on at once. The
 * agent sees it as a tool whose input is `input`.
 */
export interface Notice<Input extends $ZodObject = $ZodObject> {
  readonly kind: 'notice';
  /** What the notice is for, as the agent reads it in its tool list. */
  readonly description: string;
  /** The schema of what the agent sends: a zod object schema. */
  readonly input: Input;
}

/**
 * A request: the agent asks the app and waits in its turn until the app
 * answers. The agent sees it as a tool whose input is `input` and whose
 * result is the answer, which fits `output`.
 */
export interface Request<
  Input extends $ZodObject = $ZodObject,
  Output extends $ZodType = $ZodType,
> {
  readonly kind: 'request';
  /** What the request is for, as the agent reads it in its tool list. */
  readonly description: string;
  /** The schema of what the agent sends: a zod object schema. */
  readonly input: Input;
  /** The schema of the app's answer: any zod schema. */
  readonly output: Output;
}

/** A message of a channel: a {@link Notice} or a {@link Request}. */
export type ChannelMessage = Notice | Request;

/**
 * A channel: its messages by name, each name the tool the agent calls. Its
 * type keeps each message's own schemas.
 */
export type Channel<
  Messages extends Record<string, ChannelMessage> = Record<string, ChannelMessage>,
> = Readonly<Messages>;

/**
 * Declares a notice. Nothing is checked here: the cockpit checks the whole
 * declaration when it starts, so that a page importing it never throws.
 *
 * @param message - `description`, what the notice is for; `input`, a zod
 * object schema of what the agent sends.
 * @returns The notice, frozen, holding the very schema given.
 */
export function notice<Input extends $ZodObject>(message: {
  readonly description: string;
  readonly input: Input;
}): Notice<Input> {
  return Object.freeze({ kind: 'notice', description: message.description, input: message.input });
}

/**
 * Declares a request. Nothing is checked here: the cockpit checks the whole
 * declaration when it starts, so that a page importing it never throws.
 *
 * @param message - `description`, what the request is for; `input`, a zod
 * object schema of what the agent sends; `output`, a zod schema of the
 * app's answer.
 * @returns The request, frozen, holding the very schemas given.
 */
export function request<Input extends $ZodObject, Output extends $ZodType>(message: {
  readonly description: string;
  readonly input: Input;
  readonly output: Output;
}): Request<Input, Output> {
  return Object.freeze({
    kind: 'request',
    description: message.description,
    input: message.input,
    output: message.output,
  });
}

/**
 * Declares a channel: the messages an agent and the app exchange, each by
 * the name of its tool. The app imports the declaration from its server and
 * its pages alike. Nothing is checked here: the cockpit checks it when it
 * starts.
 *
 * @param messages - Each message by name, built by {@link notice} or
 * {@link request}.
 * @returns The channel: a frozen copy of `messages`, so that a later change
 * to the object given changes no tool served.
 */
export function defineChannel<Messages extends Record<string, ChannelMessage>>(
  messages: Messages,
): Channel<Messages> {
  return Object.freeze({ ...messages });
}
