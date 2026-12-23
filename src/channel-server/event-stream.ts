import type { ServerResponse } from 'node:http';
import { isClientGone, onceOver } from './response-over.js';

/**
 * A call's answer as an event stream (server-sent events), each event one
 * JSON-RPC message. Begun at once, so that the agent's limit on the first
 * byte never applies however long the call takes.
 */
export interface EventStream {
  /** Writes one message as an event; nothing once the connection is gone. */
  send(message: unknown): void;
  /**
   * Ends the stream.
   *
   * @param cut - Destroys its connection instead, with nothing more written:
   * for one nobody is there to read.
   */
  end(cut?: 'cut'): void;
  /**
   * Whether the stream can no longer carry an event: ended, its response
   * destroyed or closed, or its socket no longer writable though Node has
   * not yet told its close.
   */
  readonly gone: boolean;
  /** Calls a listener once when the response is over: ended, or its connection broken, in line behind another's too. */
  onClose(listener: () => void): void;
}

/**
 * Begins an event stream on a response: its headers sent at once.
 *
 * @param response - The response, nothing written yet.
 * @param headers - Any header of its own.
 * @returns The stream.
 */
export function openEventStream(
  response: ServerResponse,
  headers: Record<string, string> = {},
): EventStream {
  let closed = false;
  onceOver(response, () => {
    closed = true;
  });
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    ...headers,
  });
  response.flushHeaders();
  const stream: EventStream = {
    send(message) {
      if (stream.gone) return;
      response.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
    },
    end(cut) {
      if (cut !== undefined) response.destroy();
      else if (!response.writableEnded) response.end();
    },
    get gone() {
      return closed || response.writableEnded || isClientGone(response);
    },
    onClose(listener) {
      if (!closed) onceOver(response, listener);
    },
  };
  return stream;
}
