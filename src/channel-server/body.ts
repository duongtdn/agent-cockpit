import type { IncomingMessage } from 'node:http';

/** How much of a body is taken, and for how long. */
export interface BodyLimits {
  readonly maxBytes: number;
  /** From the moment it is read, whatever trickles in. */
  readonly withinMs: number;
}

/** A body as it was read: its text, or why there is none. */
export type ReadBody =
  | { readonly text: string }
  | {
      /**
       * `lost`: its connection broke before it was read whole;
       * `already-read`: something before the endpoint read it to its end.
       */
      readonly failed: 'too-large' | 'too-late' | 'lost' | 'already-read';
    };

/** A request came with its body read already: the fault of how the app mounted the handler. */
export class BodyAlreadyReadError extends Error {
  override readonly name = 'BodyAlreadyReadError';

  constructor() {
    super(
      "The body of a request was read before it reached the cockpit: mount the cockpit's handlers ahead of any body parser.",
    );
  }
}

/**
 * Reads a request's body whole, as UTF-8 text, up to a size: a larger body
 * is read to its end and dropped rather than held in memory. The core has a
 * reader of its own: the runtime imports nothing of the core's, so that it
 * stays separable from it.
 *
 * @param request - The request.
 * @param maxBytes - The most bytes taken.
 * @returns The body.
 */
export async function readBodyWhole(request: IncomingMessage, maxBytes: number): Promise<ReadBody> {
  if (request.readableEnded) return { failed: 'already-read' };
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    for await (const chunk of request as AsyncIterable<Buffer>) {
      length += chunk.length;
      if (length <= maxBytes) chunks.push(chunk);
    }
  } catch {
    return { failed: 'lost' };
  }
  return length <= maxBytes ? { text: textOf(chunks) } : { failed: 'too-large' };
}

/**
 * Reads a request's body within limits, for a client that may be hostile: a
 * body declared larger is not read at all, one that passes the size is read
 * no further, and one not whole in time is given up. What is left of it
 * stays unread: the connection is the caller's to end.
 *
 * @param request - The request, nothing of its body read.
 * @param limits - See {@link BodyLimits}.
 * @returns The body.
 */
export function readBodyWithin(
  request: IncomingMessage,
  { maxBytes, withinMs }: BodyLimits,
): Promise<ReadBody> {
  // First: Node destroys a request read to its end too, its client still there.
  if (request.readableEnded) return Promise.resolve({ failed: 'already-read' });
  // Gone before it is read: its close was told already, and would be waited for in vain.
  if (request.destroyed) return Promise.resolve({ failed: 'lost' });
  if (Number(request.headers['content-length'] ?? 0) > maxBytes) {
    return Promise.resolve({ failed: 'too-large' });
  }
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let length = 0;
    const end = (body: ReadBody): void => {
      clearTimeout(timer);
      request.off('data', take).off('end', whole).off('error', broken).off('close', broken);
      request.pause();
      resolve(body);
    };
    const take = (chunk: Buffer): void => {
      length += chunk.length;
      if (length <= maxBytes) chunks.push(chunk);
      else end({ failed: 'too-large' });
    };
    const whole = (): void => end({ text: textOf(chunks) });
    const broken = (): void => end({ failed: 'lost' });
    const timer = setTimeout(() => end({ failed: 'too-late' }), withinMs);
    request.on('data', take).on('end', whole).on('error', broken).on('close', broken);
  });
}

const textOf = (chunks: readonly Buffer[]): string => Buffer.concat(chunks).toString('utf8');
