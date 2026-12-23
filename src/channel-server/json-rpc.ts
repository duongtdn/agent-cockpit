/** A JSON-RPC id: a string or a number, compared by value and type. */
export type JsonRpcId = string | number;

/** The longest text taken for an id, in characters: each is kept, and no agent's comes near it. */
const MAX_ID_LENGTH = 256;

/** What a parsed body is to the endpoint. */
export type JsonRpcMessage =
  | {
      readonly kind: 'request';
      readonly id: JsonRpcId;
      readonly method: string;
      readonly params: unknown;
    }
  | { readonly kind: 'notification'; readonly method: string; readonly params: unknown }
  /** An answer to a message of the runtime's own: a ping. */
  | { readonly kind: 'response'; readonly id: JsonRpcId }
  | { readonly kind: 'invalid' };

/** The JSON-RPC errors the runtime answers with. */
export const RPC_ERROR = {
  parse: { code: -32700, message: 'Parse error' },
  invalidRequest: { code: -32600, message: 'Invalid Request' },
  methodNotFound: { code: -32601, message: 'Method not found' },
  invalidParams: { code: -32602, message: 'Invalid params' },
  internal: { code: -32603, message: 'Internal error' },
} as const;

/**
 * Tells what a parsed body is: a request (a method and an id, see
 * {@link isJsonRpcId}), a notification (a method and no id member), a
 * response of the client's (no method; a result or an error), or invalid —
 * a batch among them, since MCP 2025-11-25 has none.
 *
 * @param value - The body, parsed from JSON.
 * @returns Its kind, with its id, method and params where it has them.
 */
export function classify(value: unknown): JsonRpcMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return INVALID;
  const message = value as Record<string, unknown>;
  if (message.jsonrpc !== '2.0') return INVALID;
  const { id, method, params } = message;
  if (method === undefined) {
    const answers = 'result' in message || 'error' in message;
    return answers && isJsonRpcId(id) ? { kind: 'response', id } : INVALID;
  }
  if (typeof method !== 'string') return INVALID;
  if (!('id' in message)) return { kind: 'notification', method, params };
  return isJsonRpcId(id) ? { kind: 'request', id, method, params } : INVALID;
}

/**
 * A result, as a JSON-RPC message.
 *
 * @param id - The request's id, as it came.
 * @param result - The result.
 */
export function rpcResult(id: JsonRpcId, result: unknown): object {
  return { jsonrpc: '2.0', id, result };
}

/**
 * An error, as a JSON-RPC message.
 *
 * @param id - The request's id, as it came; `null` when it could not be read.
 * @param error - Its code and message.
 */
export function rpcError(
  id: JsonRpcId | null,
  error: { readonly code: number; readonly message: string },
): object {
  return { jsonrpc: '2.0', id, error: { code: error.code, message: error.message } };
}

/**
 * A request's progress, as a JSON-RPC notification.
 *
 * @param progressToken - The token the call carried, as it came.
 * @param progress - How many notifications so far, from 1.
 */
export function rpcProgress(progressToken: JsonRpcId, progress: number): object {
  return { jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken, progress } };
}

/**
 * A ping, as a JSON-RPC request: its agent answers it at once, busy or not.
 *
 * @param id - Its id, which the answer carries.
 */
export function rpcPing(id: JsonRpcId): object {
  return { jsonrpc: '2.0', id, method: 'ping' };
}

const INVALID: JsonRpcMessage = { kind: 'invalid' };

/**
 * Whether a value can be a JSON-RPC id: a number, or a string of 256
 * characters at most.
 *
 * @param id - The value, as it came.
 */
export function isJsonRpcId(id: unknown): id is JsonRpcId {
  return typeof id === 'string' ? id.length <= MAX_ID_LENGTH : typeof id === 'number';
}
