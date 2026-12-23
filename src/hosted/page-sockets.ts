import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { type FollowedChannel, followChannel } from '../channel-server/page-channel.js';
import { createWritableCalls } from '../channel-server/writable-calls.js';
import { WIRE_SUBPROTOCOL } from '../shared/wire.js';
import { OpenPage } from './open-page.js';
import { pageMarkOf } from './page-mark.js';
import type { Judged } from './user-lookup.js';

/** How many sockets one user's pages may have open. */
const SOCKETS_PER_USER = 32;

/** The largest amount waiting for all of a user's pages to which one record, or one page, more is added. */
const WAITING_BYTES_PER_USER = 64 * 1024 * 1024;

/** The largest message taken from a page, which is asked for none. */
const MAX_MESSAGE_BYTES = 1024;

/** How often an open page is asked about: whose it is, of the app; whether it is there, of its browser. */
const ASK_EVERY_MS = 40_000;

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
  /** Asks the app whose a page is, by its handshake. */
  readonly userOf: (request: IncomingMessage) => Promise<Judged>;
  /** Told what failed, and where: on a page's socket, which is then closed; or in the app's own function. */
  readonly reportFailure: (where: 'handler' | 'browserUser', cause: unknown) => void;
}

/** The open sockets of every user's pages, each following its own user's channel. */
export class PageSockets {
  readonly #options: PageSocketsOptions;
  /** By user, until each is closed. No user without one is kept. */
  readonly #pages = new Map<string, Set<OpenPage>>();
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
   * Tells whether a user may open no page more: as many are open as may be,
   * or too much waits for them to be read.
   *
   * @param user - The user.
   */
  isFull(user: string): boolean {
    return (this.#pages.get(user)?.size ?? 0) >= SOCKETS_PER_USER || this.#tooMuchWaits(user);
  }

  /**
   * Opens a page's socket: its handshake answered, the first message sent,
   * which says whose the page is, and its channel followed, all in this step.
   * A handshake that `ws` finds no handshake is refused by `ws` itself, and
   * nothing is opened.
   *
   * @param user - Whose page it is.
   * @param upgrade - The handshake.
   * @throws What `ws` failed with before it answered the handshake.
   */
  open(user: string, { request, socket, head }: Upgrade): void {
    this.#server.handleUpgrade(request, socket, head, (webSocket) => {
      const page = new OpenPage(webSocket, {
        tooMuchWaits: () => this.#tooMuchWaits(user),
        reportFailure: (cause) => this.#options.reportFailure('handler', cause),
      });
      this.#join(user, page, request);
      try {
        const view = this.#options.viewOf(user);
        const viewer = pageMarkOf(user, request.url ?? '');
        const channel: FollowedChannel =
          viewer === undefined
            ? view
            : { watch: view.watch, snapshot: () => ({ ...view.snapshot(), viewer }) };
        followChannel(page, channel, this.#isWritable, (cause) => page.fail(cause));
      } catch (error) {
        page.fail(error);
      }
    });
  }

  /**
   * Tells whether a user has a page open.
   *
   * @param user - The user.
   */
  has(user: string): boolean {
    return [...(this.#pages.get(user) ?? [])].some(({ open }) => open);
  }

  /**
   * Closes every page a user has open, once what waits for it was read.
   *
   * @param user - The user.
   */
  revoke(user: string): void {
    for (const page of this.#pages.get(user) ?? []) page.close('The app ended what this user had.');
  }

  /** Cuts every socket. */
  close(): void {
    // Their `close` comes after this step: none leaves its place meanwhile.
    for (const pages of this.#pages.values()) for (const page of pages) page.cut();
  }

  /** Counts a page among its user's, and asks about it, until its socket is closed. */
  #join(user: string, page: OpenPage, request: IncomingMessage): void {
    const theirs = this.#pages.get(user) ?? new Set<OpenPage>();
    theirs.add(page);
    this.#pages.set(user, theirs);
    const asking = setInterval(() => {
      page.ask();
      if (page.open) void this.#askWhose(user, page, request);
    }, ASK_EVERY_MS);
    page.once('close', () => {
      clearInterval(asking);
      theirs.delete(page);
      if (theirs.size === 0) this.#pages.delete(user);
    });
  }

  /** Asks the app whose a page is by now: it stays open only for the same user, or when the app could not tell. */
  async #askWhose(user: string, page: OpenPage, request: IncomingMessage): Promise<void> {
    const judged = await this.#options.userOf(request);
    if (judged.is === 'failed') this.#options.reportFailure('browserUser', judged.cause);
    // A user revoked meanwhile may be another than the page's: it is this one's no more.
    else if (judged.is !== 'user' || judged.user !== user) {
      page.close('The app knows this page as another person’s by now, or as nobody’s.');
    }
  }

  #tooMuchWaits(user: string): boolean {
    let waiting = 0;
    for (const page of this.#pages.get(user) ?? []) waiting += page.waiting;
    return waiting > WAITING_BYTES_PER_USER;
  }
}
