import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { type WebSocket, WebSocketServer } from 'ws';
import { type FollowedChannel, followChannel } from '../channel-server/page-channel.js';
import { createWritableCalls } from '../channel-server/writable-calls.js';
import { WIRE_SUBPROTOCOL } from '../shared/wire.js';

/** The largest message taken from a page, which is asked for none. */
const MAX_MESSAGE_BYTES = 1024;

/** The WebSocket close code of a failure inside the server. */
const SERVER_ERROR = 1011;

/** A handshake admitted, as Node gave it. */
export interface Upgrade {
  readonly request: IncomingMessage;
  readonly socket: Duplex;
  readonly head: Buffer;
}

/** What the sockets are made of. */
export interface PageSocketsOptions {
  /** The channel as a user's pages follow it. */
  readonly viewOf: (user: string) => FollowedChannel;
  /** Told what failed on a page's open socket, which is then closed. */
  readonly reportFailure: (cause: unknown) => void;
}

/** The open sockets of every user's pages, each following its own user's channel. */
export class PageSockets {
  readonly #options: PageSocketsOptions;
  readonly #open = new Set<WebSocket>();
  /** One for all, so that a call left out is said once, whatever the pages. */
  readonly #isWritable = createWritableCalls();
  readonly #server = new WebSocketServer({
    noServer: true,
    // Those open are known here.
    clientTracking: false,
    maxPayload: MAX_MESSAGE_BYTES,
    handleProtocols: () => WIRE_SUBPROTOCOL,
  });

  /** @param options - See {@link PageSocketsOptions}. */
  constructor(options: PageSocketsOptions) {
    this.#options = options;
  }

  /**
   * Opens a page's socket: its handshake answered, the first message sent
   * and its channel followed, all in this step. A handshake that `ws` finds
   * no handshake is refused by `ws` itself, and nothing is opened.
   *
   * @param user - Whose page it is.
   * @param upgrade - The handshake.
   * @throws What `ws` failed with before it answered the handshake.
   */
  open(user: string, { request, socket, head }: Upgrade): void {
    this.#server.handleUpgrade(request, socket, head, (page) => {
      // A message over the limit is told as an error, which would crash the
      // server with no listener: `ws` closes that socket itself, 1009.
      page.on('error', () => {});
      this.#open.add(page);
      page.once('close', () => this.#open.delete(page));
      const failed = (cause: unknown): void => {
        this.#options.reportFailure(cause);
        page.close(SERVER_ERROR, 'The cockpit failed to serve this socket.');
      };
      try {
        followChannel(page, this.#options.viewOf(user), this.#isWritable, failed);
      } catch (error) {
        failed(error);
      }
    });
  }

  /** Cuts every socket. */
  close(): void {
    for (const page of [...this.#open]) page.terminate();
  }
}
