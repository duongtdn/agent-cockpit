import type { CockpitError } from '../shared/cockpit-error.js';
import type { Connection } from './connection.js';
import { reconnectDelay } from './reconnect-delay.js';

/** How a stream reads the server's messages and gives them to the page. */
export interface StreamReader<Message> {
  /** Reads a message as the stream's; `undefined` for anything else, which is skipped. */
  read(data: unknown): Message | undefined;
  /** Gives a message read to the page. */
  deliver(message: Message): void;
  /** Told that the connection dropped; another is made. */
  dropped?(): void;
}

/** A WebSocket of the wire, followed. */
export interface Stream {
  /** Stops following, and closes the socket. */
  stop(): void;
  /**
   * Closes the connection there is, of which nothing more is delivered, for a
   * page that learned otherwise that it is refused. None is made until
   * {@link Stream.reconnectLater}.
   */
  disconnect(): void;
  /** Makes another after {@link Stream.disconnect}, once the wait of a first failure has passed. */
  reconnectLater(): void;
}

/**
 * Follows a WebSocket of the wire: delivers each message of the stream's,
 * and reconnects after a drop, a refusal or an unreachable server, waiting
 * longer after each failure. A link that gives the page a new token
 * reconnects it at once, with it.
 *
 * @param path - The socket's path, relative to the mount, its query included;
 * or a function that gives it anew for each connection, for a stream whose
 * reconnection carries what it received (the activity's cursor).
 * @param report - Told why a connection could not be made, once per failed
 * attempt, after the next attempt is set; a drop that only needs a
 * reconnection is not reported, nor a handshake the server asked to be
 * made again (a renewal of the app's token overlapped it).
 * @returns The stream, connecting.
 */
export function followStream<Message>(
  connection: Connection,
  path: string | (() => string),
  reader: StreamReader<Message>,
  report: (error: CockpitError) => void,
): Stream {
  let stopped = false;
  let failures = 0;
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const reconnectLater = (): void => {
    retry = setTimeout(connect, reconnectDelay(failures));
    failures += 1;
  };

  const pathNow = typeof path === 'string' ? () => path : path;

  const explainThenReconnect = async (failed: WebSocket, failedPath: string): Promise<void> => {
    const error = await connection.explainFailedSocket(failedPath);
    // Stopped, or replaced by a socket with a new token: this failure is no longer the page's.
    if (stopped || socket !== failed) return;
    reconnectLater();
    // A handshake the server asked to be made again failed nothing: a drop.
    if (error !== undefined) report(error);
  };

  function connect(): void {
    const currentPath = pathNow();
    const current = connection.openSocket(currentPath);
    socket = current;
    const isCurrent = (): boolean => !stopped && socket === current;
    let opened = false;
    current.addEventListener('open', () => {
      opened = true;
    });
    current.addEventListener('message', ({ data }: MessageEvent) => {
      const message = isCurrent() ? reader.read(data) : undefined;
      if (message === undefined) return;
      failures = 0;
      reader.deliver(message);
    });
    current.addEventListener('close', () => {
      if (!isCurrent()) return;
      if (opened) {
        reconnectLater();
        reader.dropped?.();
      } else void explainThenReconnect(current, currentPath);
    });
  }

  const reconnectWithNewToken = (): void => {
    clearTimeout(retry);
    failures = 0;
    const replaced = socket;
    connect();
    replaced?.close();
  };

  const stopWatchingLinks = connection.onLinkedToken(reconnectWithNewToken);
  connect();
  return {
    stop() {
      stopped = true;
      stopWatchingLinks();
      clearTimeout(retry);
      socket?.close();
    },
    disconnect() {
      const closed = socket;
      // No longer the stream's before it closes: its close, however late, sets no attempt.
      socket = undefined;
      closed?.close();
    },
    reconnectLater,
  };
}

/**
 * A text message's JSON object, with its `type`; `undefined` for anything
 * else (binary, no JSON, no object).
 *
 * @param data - A message event's data.
 */
export function typedMessageOf(
  data: unknown,
): ({ readonly type?: unknown } & Readonly<Record<string, unknown>>) | undefined {
  if (typeof data !== 'string') return undefined;
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return undefined;
  }
  return typeof message === 'object' && message !== null
    ? (message as Readonly<Record<string, unknown>>)
    : undefined;
}
