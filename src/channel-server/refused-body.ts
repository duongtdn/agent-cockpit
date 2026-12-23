import type { IncomingMessage, ServerResponse } from 'node:http';
import { onceOver } from './response-over.js';

/** How long a client still sending the body it was refused has to read the answer, its connection open. */
const READ_REFUSAL_MS = 1000;

/**
 * Ends a refusal made before the end of its request's body. The client is
 * left a second to read it: a connection closed under what it still sends
 * is reset, and the answer lost with it. Where no more of a body is to come,
 * there is nothing to wait for.
 *
 * @param response - The response, its head written: with `connection: close` where more of a body is to come.
 * @param body - The answer's body; nothing for one with none.
 * @param request - The request refused.
 */
export function closeAfter(
  response: ServerResponse,
  body: string | undefined,
  request: IncomingMessage,
): void {
  if (!isBodyToCome(request)) {
    response.end(body);
    return;
  }
  if (body === undefined) response.flushHeaders();
  else response.write(body);
  const closing = setTimeout(() => {
    response.end();
    request.destroy();
  }, READ_REFUSAL_MS);
  // The client left first.
  onceOver(response, () => clearTimeout(closing));
}

/**
 * Tells whether more of a request's body is to come: not of one that
 * announced none, whose body was read whole, or whose client is gone.
 *
 * @param request - The request.
 */
export function isBodyToCome(request: IncomingMessage): boolean {
  return announcesBody(request) && !request.readableEnded && !request.destroyed;
}

/** Whether a request says that a body follows its head. */
function announcesBody({ headers }: IncomingMessage): boolean {
  return headers['transfer-encoding'] !== undefined || Number(headers['content-length'] ?? 0) > 0;
}
