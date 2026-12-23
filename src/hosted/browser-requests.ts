import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { BodyAlreadyReadError, readBodyWithin } from '../channel-server/body.js';
import { cancelledOf } from '../channel-server/channel-following.js';
import type { FailureSite } from '../channel-server/failures.js';
import { ChannelClosedError } from '../channel-server/held-calls.js';
import type { ChannelServer } from '../channel-server/index.js';
import { CHANNEL_CANCEL_BODY, CHANNEL_RESPOND_BODY } from '../channel-server/page-channel.js';
import { closeAfter, isBodyToCome } from '../channel-server/refused-body.js';
import { isClientGone, onceOver } from '../channel-server/response-over.js';
import { type Handshake, takeHandshake } from '../http/handshake.js';
import { isListedHost, isListedOrigin } from '../http/origins.js';
import { pathOf } from '../http/request-path.js';
import {
  answerOfFailure,
  bodyOf,
  CLOSED,
  COME_AGAIN,
  closingHeadersOf,
  errorAnswer,
  json,
  NO_CONTENT,
  UPGRADE_REQUIRED,
  type WireAnswer,
  writeAnswer,
} from '../http/wire-answers.js';
import { CockpitError, isCockpitError } from '../shared/cockpit-error.js';
import {
  CHANNEL_CANCEL_PATH,
  CHANNEL_RESPOND_PATH,
  FOLLOW_CHANNEL_PATH,
  VIEWER_HEADER,
} from '../shared/wire.js';
import { pageMarkOf } from './page-mark.js';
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
  /** The pages' sockets: whether a user may open one more, and what opens it. */
  readonly sockets: Pick<PageSockets, 'isFull' | 'open'>;
  /** Told what failed, and where. */
  readonly reportFailure: (where: FailureSite, cause: unknown) => void;
}

/** A request being served, its user known. */
interface Served {
  readonly user: string;
  /** Whether its user was revoked since. */
  revoked: boolean;
  /** Told once nothing of what it asked for goes on: its body is needed no more. */
  readonly settled: () => void;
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
        if (answer !== undefined && !isClientGone(response)) write(request, response, answer);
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

  /**
   * Asks the app whose a page is, by its handshake: a lookup as any other,
   * which a revocation meanwhile is known to.
   *
   * @param request - The handshake's request.
   */
  userOf(request: IncomingMessage): Promise<Judged> {
    return this.#lookup.ask(() => this.#options.browserUser(request));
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
    // Browsers send no `Origin` with a GET of the page's own; a GET is served no record of a
    // user's, only the mark of whose the page is, which no other origin can read.
    const refusal = this.#refusalOf(request, { originNeeded: request.method !== 'GET' });
    if (refusal !== undefined) return refusal;
    let served: Served | undefined;
    const judged = await this.#lookup.ask(
      () => this.#options.browserUser(request),
      (user) => {
        served = this.#received(user, response);
      },
    );
    if (judged.is !== 'user') return this.#answerWithNoUser(judged);
    try {
      if (isClientGone(response)) return undefined;
      if (this.#closed) return CLOSED;
      if (served === undefined) {
        return withViewer(errorAnswer(tooManyRequests()), judged.user, request);
      }
      return await this.#answerToServed(request, served);
    } finally {
      served?.settled();
    }
  }

  /** The answer to a request that is one of its user's: what its path does. */
  async #answerToServed(request: IncomingMessage, served: Served): Promise<WireAnswer | undefined> {
    const route = this.#routes.get(pathOf(request.url ?? ''));
    if (route === undefined) return { status: 404 };
    if (request.method !== route.method) return { status: 405, headers: { allow: route.method } };
    if (route.serve === undefined) {
      // A page asks so why its socket did not open, and whose it is by now.
      const answer = this.#options.sockets.isFull(served.user)
        ? errorAnswer(tooManyPages())
        : UPGRADE_REQUIRED;
      return withViewer(answer, served.user, request);
    }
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
    if (this.#options.sockets.isFull(user)) {
      handshake.refuse(errorAnswer(tooManyPages()));
      return;
    }
    if (pathOf(upgrade.request.url ?? '') !== FOLLOW_CHANNEL_PATH) {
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
   * Counts a request as served, until its response is over, or its
   * connection lost, and what it asked for has settled: an answer that waits
   * for its agent keeps its body in memory, whoever is still there to hear.
   *
   * @returns Its entry; nothing for one whose browser is gone, or whose
   * user has as many as they may.
   */
  #received(user: string, response: ServerResponse): Served | undefined {
    if (isClientGone(response)) return undefined;
    const theirs = this.#served.get(user) ?? new Set<Served>();
    if (theirs.size >= REQUESTS_PER_USER) return undefined;
    let goingOn = 2;
    const oneOver = (): void => {
      goingOn -= 1;
      if (goingOn > 0) return;
      theirs.delete(served);
      if (theirs.size === 0) this.#served.delete(user);
    };
    const served: Served = { user, revoked: false, settled: oneOver };
    theirs.add(served);
    this.#served.set(user, theirs);
    onceOver(response, oneOver);
    return served;
  }
}

/** Writes an answer; one given before the end of the request's body ends the connection. */
function write(request: IncomingMessage, response: ServerResponse, answer: WireAnswer): void {
  if (!isBodyToCome(request)) {
    writeAnswer(response, answer);
    return;
  }
  response.writeHead(answer.status, closingHeadersOf(answer));
  closeAfter(response, answer.body, request);
}

/** An answer to a user's request; on the socket's path, with whose the page that asks is where it can be told. */
function withViewer(answer: WireAnswer, user: string, { url = '' }: IncomingMessage): WireAnswer {
  const viewer = pathOf(url) === FOLLOW_CHANNEL_PATH ? pageMarkOf(user, url) : undefined;
  if (viewer === undefined) return answer;
  return { ...answer, headers: { ...answer.headers, [VIEWER_HEADER]: viewer } };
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

function tooManyPages(): CockpitError<'refused'> {
  return new CockpitError(
    'refused',
    'Too many pages of this user are open, or too much waits for them to read: close one, then try again.',
    { cause: 'limit' },
  );
}
