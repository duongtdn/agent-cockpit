import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { BodyAlreadyReadError, readBodyWithin } from '../channel-server/body.js';
import { cancelledOf } from '../channel-server/channel-following.js';
import type { FailureSite } from '../channel-server/failures.js';
import { ChannelClosedError } from '../channel-server/held-calls.js';
import type { ChannelServer } from '../channel-server/index.js';
import { CHANNEL_CANCEL_BODY, CHANNEL_RESPOND_BODY } from '../channel-server/page-channel.js';
import { announcesBody, closeAfter } from '../channel-server/refused-body.js';
import { type Handshake, takeHandshake } from '../http/handshake.js';
import { isListedHost, isListedOrigin } from '../http/origins.js';
import {
  answerOfFailure,
  bodyOf,
  CLOSED,
  COME_AGAIN,
  errorAnswer,
  headersOf,
  json,
  NO_CONTENT,
  UPGRADE_REQUIRED,
  type WireAnswer,
  writeAnswer,
} from '../http/wire-answers.js';
import { CockpitError, isCockpitError } from '../shared/cockpit-error.js';
import { CHANNEL_CANCEL_PATH, CHANNEL_RESPOND_PATH, FOLLOW_CHANNEL_PATH } from '../shared/wire.js';
import type { PageSockets, Upgrade } from './page-sockets.js';
import { type Judged, UserLookup } from './user-lookup.js';

/** How many requests of one user's pages are served at once. */
const REQUESTS_PER_USER = 32;

/** What is taken of a request's body, and for how long. */
const BODY = { maxBytes: 1024 * 1024, withinMs: 30_000 } as const;

/** What the serving of browsers is made of. */
export interface BrowserRequestsOptions {
  /** The app's function, its answer unchecked. */
  readonly browserUser: (request: IncomingMessage) => unknown;
  /** The app's own origins. */
  readonly origins: readonly string[];
  /** The channel's runtime, asked by the page's user. */
  readonly runtime: Pick<ChannelServer, 'respond' | 'cancel'>;
  /** Opens a page's socket. */
  readonly sockets: Pick<PageSockets, 'open'>;
  /** Told what failed, and where. */
  readonly reportFailure: (where: FailureSite, cause: unknown) => void;
}

/** A request being served, its user known. */
interface Served {
  readonly user: string;
  /** Whether its user was revoked since. */
  revoked: boolean;
}

/** What a path serves: its one method, and what it does with the body of a user's request. */
interface Route {
  readonly method: 'GET' | 'POST';
  /** None for a socket's path, asked as a plain request. */
  readonly serve?: (body: string, user: string) => Promise<WireAnswer>;
}

/**
 * The requests and the handshakes of the browsers of an app's users: who is
 * served, checked in one order, and what each of the three paths does.
 */
export class BrowserRequests {
  readonly #options: BrowserRequestsOptions;
  readonly #lookup = new UserLookup('browserUser');
  readonly #routes: ReadonlyMap<string, Route>;
  /** By user. No user without one is kept. */
  readonly #served = new Map<string, Set<Served>>();
  /** What is told once a connection is lost, by one listener for all of its requests in line. */
  readonly #lost = new WeakMap<Duplex, Set<() => void>>();
  #closed = false;

  /** @param options - See {@link BrowserRequestsOptions}. */
  constructor(options: BrowserRequestsOptions) {
    const { runtime } = options;
    this.#options = options;
    this.#routes = new Map<string, Route>([
      [FOLLOW_CHANNEL_PATH, { method: 'GET' }],
      [
        CHANNEL_RESPOND_PATH,
        {
          method: 'POST',
          serve: async (body, user) => {
            const { id, output } = bodyOf(body, CHANNEL_RESPOND_BODY);
            await runtime.respond(id, output, user);
            return NO_CONTENT;
          },
        },
      ],
      [
        CHANNEL_CANCEL_PATH,
        {
          method: 'POST',
          serve: async (body, user) => {
            const { id } = bodyOf(body, CHANNEL_CANCEL_BODY);
            return json(cancelledOf(runtime.cancel(id, user), id));
          },
        },
      ],
    ]);
  }

  /**
   * Serves an HTTP request of a page's.
   *
   * @param request - The request, the app's mount taken off its URL.
   * @param response - Its response.
   */
  handle(request: IncomingMessage, response: ServerResponse): void {
    void this.#answerTo(request, response)
      .catch((error: unknown) => this.#answerOfThrown(error))
      .then((answer) => {
        if (answer !== undefined && !isGone(request, response)) write(request, response, answer);
      })
      // Something of the app's answered it already.
      .catch((error: unknown) => this.#options.reportFailure('handler', error));
  }

  /**
   * Serves a WebSocket handshake of a page's.
   *
   * @param request - The request, the app's mount taken off its URL.
   * @param socket - Its connection's socket.
   * @param head - The first bytes read after its head.
   */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const handshake = takeHandshake(socket);
    const refusal = this.#refusalOf(request, { originNeeded: true });
    if (refusal !== undefined) {
      handshake.refuse(refusal);
      return;
    }
    void this.#lookup
      .ask(
        () => this.#options.browserUser(request),
        // In this very step: a revocation comes before it, and is known to the lookup, or finds the socket.
        (user) => this.#open(user, { request, socket, head }, handshake),
      )
      .then((judged) => {
        if (judged.is !== 'user') handshake.refuse(this.#answerWithNoUser(judged));
      });
  }

  /**
   * Has what a user's pages have on its way asked for again: each request
   * being served, and each lookup under way that would let one in.
   *
   * @param user - The user.
   */
  revoke(user: string): void {
    this.#lookup.revoke(user);
    for (const served of this.#served.get(user) ?? []) served.revoked = true;
  }

  /** Refuses what comes, and ends every lookup under way. A body that is arriving is left to come. */
  close(): void {
    this.#closed = true;
    this.#lookup.close();
  }

  /** The answer to a request; nothing for one whose browser is gone. */
  async #answerTo(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<WireAnswer | undefined> {
    // Browsers send no `Origin` with a GET of the page's own; a GET is served nothing of a user's.
    const refusal = this.#refusalOf(request, { originNeeded: request.method !== 'GET' });
    if (refusal !== undefined) return refusal;
    let served: Served | undefined;
    const judged = await this.#lookup.ask(
      () => this.#options.browserUser(request),
      (user) => {
        served = this.#received(user, request, response);
      },
    );
    if (judged.is !== 'user') return this.#answerWithNoUser(judged);
    if (isGone(request, response)) return undefined;
    if (this.#closed) return CLOSED;
    if (served === undefined) return errorAnswer(tooManyRequests());
    const route = this.#routes.get(pathOf(request));
    if (route === undefined) return { status: 404 };
    if (request.method !== route.method) return { status: 405, headers: { allow: route.method } };
    if (route.serve === undefined) return UPGRADE_REQUIRED;
    return await this.#answerToBody(request, served, route.serve);
  }

  /** Reads a request's body, then does what it asks in the step that found its user still admitted. */
  async #answerToBody(
    request: IncomingMessage,
    served: Served,
    serve: NonNullable<Route['serve']>,
  ): Promise<WireAnswer | undefined> {
    const body = await readBodyWithin(request, BODY);
    if ('failed' in body) {
      switch (body.failed) {
        case 'too-large':
          return { status: 413 };
        case 'too-late':
          return { status: 408 };
        case 'already-read':
          throw new BodyAlreadyReadError();
        case 'lost':
          return undefined;
      }
    }
    if (this.#closed) return CLOSED;
    if (served.revoked) return COME_AGAIN;
    return await serve(body.text, served.user);
  }

  /** What refuses a request before anybody is asked whose it is. */
  #refusalOf(
    { headers: { host, origin } }: IncomingMessage,
    { originNeeded }: { readonly originNeeded: boolean },
  ): WireAnswer | undefined {
    if (this.#closed) return CLOSED;
    const { origins } = this.#options;
    if (host === undefined || !isListedHost(host, origins)) return errorAnswer(refusedHost());
    const mayPass = origin === undefined ? !originNeeded : isListedOrigin(origin, origins);
    return mayPass ? undefined : errorAnswer(refusedOrigin());
  }

  /** The answer where no user is known; a failure of the app's is told. */
  #answerWithNoUser(judged: Exclude<Judged, { readonly is: 'user' }>): WireAnswer {
    switch (judged.is) {
      case 'nobody':
        return errorAnswer(noUser());
      case 'failed':
        this.#options.reportFailure('browserUser', judged.cause);
        return { status: 503 };
      case 'revoked':
        return COME_AGAIN;
      case 'closed':
        return CLOSED;
    }
  }

  /** The answer to a request that failed; what is the server's own fault is told the app. */
  #answerOfThrown(error: unknown): WireAnswer {
    if (error instanceof ChannelClosedError) return CLOSED;
    // Whether the agent's token stands was not known: told as the failure of the app's it is.
    if (isCockpitError(error, 'internal-failure')) return { status: 503 };
    if (!isCockpitError(error)) this.#options.reportFailure('handler', error);
    return answerOfFailure(error);
  }

  /** Opens an admitted handshake's socket. It throws nothing. */
  #open(user: string, upgrade: Upgrade, handshake: Handshake): void {
    if (handshake.gone) return;
    if (pathOf(upgrade.request) !== FOLLOW_CHANNEL_PATH) {
      handshake.refuse({ status: 404 });
      return;
    }
    try {
      this.#options.sockets.open(user, upgrade);
    } catch (error) {
      this.#options.reportFailure('handler', error);
      handshake.refuse({ status: 500 });
    }
  }

  /**
   * Counts a request as served, until its response is over or its
   * connection lost.
   *
   * @returns Its entry; nothing for one whose browser is gone, or whose
   * user has as many as they may.
   */
  #received(user: string, request: IncomingMessage, response: ServerResponse): Served | undefined {
    if (isGone(request, response)) return undefined;
    const theirs = this.#served.get(user) ?? new Set<Served>();
    if (theirs.size >= REQUESTS_PER_USER) return undefined;
    const served: Served = { user, revoked: false };
    theirs.add(served);
    this.#served.set(user, theirs);
    const lost = this.#lostWith(request.socket);
    const over = (): void => {
      response.off('close', over);
      lost.delete(over);
      theirs.delete(served);
      if (theirs.size === 0) this.#served.delete(user);
    };
    response.once('close', over);
    // A response in line behind another's on its connection is told no close when that is lost.
    lost.add(over);
    return served;
  }

  /** What is told once a connection is lost. */
  #lostWith(socket: Duplex): Set<() => void> {
    const known = this.#lost.get(socket);
    if (known !== undefined) return known;
    const told = new Set<() => void>();
    this.#lost.set(socket, told);
    socket.once('close', () => {
      for (const each of [...told]) each();
    });
    return told;
  }
}

/** Whether a request's browser is gone. A request read to its end is destroyed too, its browser still there. */
function isGone({ socket }: IncomingMessage, response: ServerResponse): boolean {
  return response.destroyed || socket.destroyed;
}

/** Writes an answer; one given before the end of the request's body ends the connection. */
function write(request: IncomingMessage, response: ServerResponse, answer: WireAnswer): void {
  if (!announcesBody(request) || request.readableEnded) {
    writeAnswer(response, answer);
    return;
  }
  response.writeHead(answer.status, {
    ...headersOf(answer),
    connection: 'close',
    'content-length': String(Buffer.byteLength(answer.body ?? '')),
  });
  closeAfter(response, answer.body, request);
}

/** The path a request names, without its query; read as it is, never decoded. */
function pathOf({ url = '' }: IncomingMessage): string {
  const [path = ''] = url.split('?', 1);
  return path;
}

function refusedHost(): CockpitError<'refused'> {
  return new CockpitError(
    'refused',
    "The request's Host is that of none of the app's origins: list the origin the page is on, and have any proxy before the app pass the Host on as it came.",
    { cause: 'host' },
  );
}

function refusedOrigin(): CockpitError<'refused'> {
  return new CockpitError('refused', "The request comes from no page of the app's origins.", {
    cause: 'origin',
  });
}

function noUser(): CockpitError<'no-user'> {
  return new CockpitError(
    'no-user',
    'The app knows no user of this browser: the person must sign in.',
  );
}

function tooManyRequests(): CockpitError<'refused'> {
  return new CockpitError(
    'refused',
    'Too many requests of this user are being served: wait for one to end, then ask again.',
    { cause: 'limit' },
  );
}
