import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';

/** What Node publishes on `http.server.request.start` for each request a server of this process takes. */
interface RequestStart {
  readonly request: IncomingMessage;
  readonly socket: Socket;
}

/** Node's channel for a request's start, before any handler of the server's runs. */
const REQUEST_START = 'http.server.request.start';

/** A record of the hook requests a listener of this process received. */
export interface HooksReceived {
  /** Each request's body, parsed, in the order the requests arrived; one not JSON is left out. */
  readonly bodies: readonly unknown[];
  /** Ends the record. */
  stop(): void;
}

/**
 * Records every request to a path on the listening ports of this process,
 * as it arrives, before the listener reads it: the agent's own sends. The
 * cockpit's core reads a hook only while its session is listened, so a
 * hook that comes once the session ended (a command hook's report, slower
 * than the `SessionEnd` the agent sends after it) reaches this record and
 * never the driver. The body is read as Node hands it to the request,
 * without consuming it: the listener reads it as it would.
 *
 * @param path - The requests' path: the hooks' own.
 * @param isListener - Whether a local port is a listener whose requests are recorded.
 */
export function recordHooksReceived(
  path: string,
  isListener: (port: number) => boolean,
): HooksReceived {
  const bodies: unknown[] = [];
  const onStart = (message: unknown) => {
    const { request, socket } = message as RequestStart;
    if (!isListener(socket.localPort ?? 0)) return;
    if (new URL(request.url ?? '/', 'http://listener').pathname !== path) return;
    const chunks: Buffer[] = [];
    // Node's parser hands the body to the request through its `push`: seen here, read there unchanged.
    const push = request.push.bind(request);
    request.push = (chunk: unknown, encoding?: BufferEncoding) => {
      if (chunk === null) {
        try {
          bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          // Not a hook's payload: the listener answers it, and the record keeps nothing.
        }
      } else if (Buffer.isBuffer(chunk)) {
        chunks.push(chunk);
      }
      return push(chunk, encoding);
    };
  };
  subscribe(REQUEST_START, onStart);
  return { bodies, stop: () => unsubscribe(REQUEST_START, onStart) };
}
