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

/**
 * Holds every request to a path on the listening ports of this process
 * until a moment the test names: the body is kept from the listener, which
 * waits for it, then handed over unchanged, as a slow network would. A
 * case of the agent's own timing (its MCP server listed late) is so set up
 * rather than waited for.
 *
 * @param path - The requests' path.
 * @param isListener - Whether a local port is a listener whose requests are held.
 * @param until - Settles once the requests may go on; those that arrive after it go at once.
 * @returns Ends the hold: requests that arrive after it are not held.
 */
export function holdRequests(
  path: string,
  isListener: (port: number) => boolean,
  until: Promise<unknown>,
): () => void {
  let released = false;
  void until.finally(() => {
    released = true;
  });
  const onStart = (message: unknown) => {
    const { request, socket } = message as RequestStart;
    if (released || !isListener(socket.localPort ?? 0)) return;
    if (new URL(request.url ?? '/', 'http://listener').pathname !== path) return;
    // Node's parser hands the body to the request through its `push`: kept here, handed on later.
    const push = request.push.bind(request);
    const kept: [unknown, BufferEncoding | undefined][] = [];
    request.push = (chunk: unknown, encoding?: BufferEncoding) => {
      kept.push([chunk, encoding]);
      return true;
    };
    void until.finally(() => {
      request.push = push;
      for (const [chunk, encoding] of kept) push(chunk, encoding);
    });
  };
  subscribe(REQUEST_START, onStart);
  return () => unsubscribe(REQUEST_START, onStart);
}
