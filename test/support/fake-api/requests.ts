/** A message of a request's conversation. */
export type RequestMessage = {
  readonly role: string;
  readonly content: string | readonly Readonly<Record<string, unknown>>[];
};

/**
 * The JSON body of a request to the Messages API, as far as a test reads it.
 * It is what the client sent, parsed and not validated.
 */
export type MessagesRequestBody = {
  readonly model?: string;
  readonly stream?: boolean;
  readonly max_tokens?: number;
  readonly system?: unknown;
  readonly messages?: readonly RequestMessage[];
  readonly tools?: readonly { readonly name?: string }[];
  readonly [field: string]: unknown;
};

/**
 * What a request is to the double: a turn of the conversation, which takes
 * the next scripted answer; a side request or a token count, which get a
 * harmless answer; or a path the double does not know.
 */
export type RequestKind = 'conversation' | 'side' | 'count-tokens' | 'unknown';

/**
 * A request as the double logs it. It never holds a header: a key the
 * client sends must not reach a log or a failure message.
 */
export type LoggedRequest = {
  /** Its number among all the requests of the double, counting from 1. */
  readonly number: number;
  readonly kind: RequestKind;
  readonly method: string;
  /** The path as sent, with its query. */
  readonly path: string;
  /** The parsed JSON body; `undefined` when there is none or it is not a JSON object. */
  readonly body: MessagesRequestBody | undefined;
};

/** Tells the side requests among the requests to `/v1/messages`. */
export type SideRequestRule = (body: MessagesRequestBody) => boolean;

/**
 * The default rule for side requests: a request that offers no tools. The
 * agent's turns, its sub-agents' included, always offer its tools; the short
 * calls it makes on the side (a title, a quota check) offer none.
 *
 * @param body - The request's body.
 * @returns Whether the request is a side request.
 */
export const offersNoTools: SideRequestRule = (body) =>
  !Array.isArray(body.tools) || body.tools.length === 0;

/**
 * Says what a request is to the double.
 *
 * @param method - The HTTP method.
 * @param path - The path as sent; its query does not count.
 * @param body - The parsed body, if any.
 * @param isSideRequest - The rule for side requests.
 * @returns The request's kind.
 */
export function requestKind(
  method: string,
  path: string,
  body: MessagesRequestBody | undefined,
  isSideRequest: SideRequestRule,
): RequestKind {
  const { pathname } = new URL(path, 'http://fake-api.invalid');
  if (method !== 'POST') return 'unknown';
  if (pathname === '/v1/messages/count_tokens') return 'count-tokens';
  if (pathname !== '/v1/messages') return 'unknown';
  return isSideRequest(body ?? {}) ? 'side' : 'conversation';
}

/**
 * Parses a request's body.
 *
 * @param text - The body as received.
 * @returns The JSON object it holds, or `undefined` when it holds none.
 */
export function parseBody(text: string): MessagesRequestBody | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as MessagesRequestBody)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Every text of a message, its blocks' joined by a line break: what a test
 * can name a conversation or a prompt by.
 *
 * @param message - A message of a request; none gives an empty text.
 * @returns The text.
 */
export function messageText(message: RequestMessage | undefined): string {
  if (message === undefined) return '';
  if (typeof message.content === 'string') return message.content;
  return message.content
    .map((block) => (typeof block.text === 'string' ? block.text : ''))
    .join('\n');
}

/** A tool's result, as a message's block gives it: its text, whether it is a refusal or a failure, and its call's id. */
export type ToolResult = {
  readonly text: string;
  readonly isError: boolean;
  readonly callId: unknown;
};

/**
 * The tool's result a message holds, its first: what a scripted answer to
 * a tool's result reads.
 *
 * @param message - A message of a request; none holds no result.
 * @returns The result; `undefined` when the message holds none.
 */
export function toolResultIn(message: RequestMessage | undefined): ToolResult | undefined {
  if (message === undefined || typeof message.content === 'string') return undefined;
  const block = message.content.find(({ type }) => type === 'tool_result');
  if (block === undefined) return undefined;
  const { content } = block;
  const text =
    typeof content === 'string' || Array.isArray(content)
      ? messageText({ role: 'user', content })
      : '';
  return { text, isError: block.is_error === true, callId: block.tool_use_id };
}

/**
 * The call of a conversation's a result answers: its `tool_use` block.
 *
 * @param messages - The conversation's messages.
 * @param callId - The call's id, as its result names it.
 * @returns The block (its `name`, its `input`); `undefined` when no message holds it.
 */
export function toolCallIn(
  messages: readonly RequestMessage[],
  callId: unknown,
): Readonly<Record<string, unknown>> | undefined {
  for (const { content } of messages) {
    if (typeof content === 'string') continue;
    const call = content.find(({ type, id }) => type === 'tool_use' && id === callId);
    if (call !== undefined) return call;
  }
  return undefined;
}
