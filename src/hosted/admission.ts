import { createHmac, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Caller, RefusedCaller, ServedCaller } from '../channel-server/index.js';
import { isSessionKey } from '../shared/session.js';
import { type AgentSession, type HostedTarget, isUserId } from './places.js';

/** How long the app's `authenticate` may take. */
const LOOKUP_MS = 10_000;

const UNJUDGED =
  'The app could not check your token just now, and nothing was done. Make the same call again in a minute.';

/** What the admission of requests is made of. */
export interface AdmissionOptions {
  /** The app's function, its answer unchecked. */
  readonly authenticate: (token: string) => unknown;
  /** Told what the app's function failed with, for a request. */
  readonly reportFailure: (cause: unknown) => void;
  /** Finds the session of an id, of this user and this key alone. */
  readonly sessionOf: (target: HostedTarget, id: string) => AgentSession | undefined;
  /** Begins a session, or says why none may begin. */
  readonly begin: (target: HostedTarget) => AgentSession | RefusedCaller;
  /** Ends a session whose token is its user's no more. */
  readonly end: (session: AgentSession) => void;
}

/** What the app said of a token. */
type Judged =
  | { readonly is: 'user'; readonly user: string }
  | { readonly is: 'nobody' }
  /** The app's function failed: whose the token is, is not known. */
  | { readonly is: 'failed'; readonly cause: unknown };

/** A token some held call was opened with. */
interface HeldToken {
  /** How many calls opened with it are held. */
  calls: number;
  /** When a lookup of it last failed, and with what. */
  failed?: { readonly at: number; readonly cause: unknown };
}

/** A lookup of a token under way. */
interface Lookup {
  /** The token's mark. */
  readonly mark: string;
  /** Fulfilled once it ended, and the request it let in was read. */
  readonly over: Promise<unknown>;
}

/**
 * Who a request is from: what is asked of the app about its token, the
 * checks made before its body is read, and what is remembered of a token
 * while a call opened with it is held.
 */
export class Admission {
  readonly #options: AdmissionOptions;
  /** The key of the tokens' marks: another at each start, so that a mark says nothing outside this process. */
  readonly #markKey = randomBytes(32);
  /** Each request being served, with what is fulfilled once it is. */
  readonly #arrived = new Map<IncomingMessage, Promise<void>>();
  /** By the token's mark: never by the token. */
  readonly #tokens = new Map<string, HeldToken>();
  readonly #lookups = new Set<Lookup>();
  /** What cuts each wait short. */
  readonly #waits = new Set<() => void>();
  #closed = false;

  /** @param options - See {@link AdmissionOptions}. */
  constructor(options: AdmissionOptions) {
    this.#options = options;
  }

  /**
   * Follows a request while it is served: {@link authenticate} is asked about it meanwhile.
   *
   * @param request - The request.
   * @param serve - Serves it; its promise is fulfilled once the request is answered, or its call held.
   */
  async serve(request: IncomingMessage, serve: () => Promise<void>): Promise<void> {
    let over: () => void = () => {};
    this.#arrived.set(
      request,
      new Promise((resolve) => {
        over = resolve;
      }),
    );
    try {
      await serve();
    } finally {
      this.#arrived.delete(request);
      over();
    }
  }

  /**
   * Tells the runtime who a request is from.
   *
   * @param token - Its bearer token.
   * @param request - The request, nothing of its body read.
   * @returns Its caller; or why it is refused. It never rejects.
   */
  async authenticate(token: string, request: IncomingMessage): Promise<Caller> {
    const mark = this.#markOf(token);
    const judged = await this.#lookUp(token, mark, this.#arrived.get(request));
    if (this.#closed) return { refused: 503 };
    if (judged.is === 'nobody') return { refused: 401 };
    if (judged.is === 'failed') {
      this.#options.reportFailure(judged.cause);
      return { refused: 503, text: UNJUDGED };
    }
    const { user } = judged;
    const key = keyOf(request.url);
    if (key === undefined) return { refused: 400 };
    // Before the session's id: one that is wrong says so at a method the endpoint has.
    if (request.method !== 'POST') return { refused: 405 };
    const target = { user, key };
    const id = request.headers['mcp-session-id'];
    if (id === undefined) {
      return {
        ...this.#callerOf(token, mark, user, undefined),
        begin: () => {
          const begun = this.#options.begin(target);
          return 'refused' in begun ? begun : { session: begun.id };
        },
      };
    }
    const session = this.#options.sessionOf(target, String(id));
    if (session === undefined) return { refused: 404 };
    return { ...this.#callerOf(token, mark, user, session), connection: session.connection };
  }

  /** Ends every wait: a request still looked up is refused, nobody told. */
  close(): void {
    this.#closed = true;
    for (const cut of [...this.#waits]) cut();
  }

  #callerOf(
    token: string,
    mark: string,
    user: string,
    session: AgentSession | undefined,
  ): ServedCaller {
    return {
      valid: () => true,
      stands: async () => {
        const judged = await this.#lookUp(token, mark);
        if (this.#closed) return true;
        if (judged.is === 'failed') throw judged.cause;
        if (judged.is === 'user' && judged.user === user) return true;
        // Not left to the runtime alone: the session's id goes with its connection.
        if (session !== undefined) this.#options.end(session);
        return false;
      },
      unjudgedSince: (time) => this.#failedSince(mark, time.getTime()),
      held: () => this.#held(mark),
    };
  }

  /** A call opened with a token is held: gives what is told once it is no more. */
  #held(mark: string): () => void {
    const held = this.#tokens.get(mark) ?? { calls: 0 };
    held.calls += 1;
    this.#tokens.set(mark, held);
    return () => {
      held.calls -= 1;
      if (held.calls === 0) this.#tokens.delete(mark);
    };
  }

  /** Asks the app whose a token is, and notes a failure while a call opened with it is held. */
  async #lookUp(token: string, mark: string, served?: Promise<void>): Promise<Judged> {
    const asked = this.#ask(token);
    const lookup: Lookup = { mark, over: asked.then(() => served) };
    this.#lookups.add(lookup);
    const judged = await asked;
    this.#lookups.delete(lookup);
    if (judged.is === 'failed') {
      const held = this.#tokens.get(mark);
      if (held !== undefined) held.failed = { at: Date.now(), cause: judged.cause };
    }
    return judged;
  }

  async #ask(token: string): Promise<Judged> {
    try {
      const { authenticate } = this.#options;
      const user = await this.#within(
        LOOKUP_MS,
        // In a function of its own: what it throws at once is a failure as any other.
        (async () => authenticate(token))(),
        () => {
          throw new Error('The function authenticate gave no answer in 10 seconds.');
        },
      );
      if (user === undefined || user === null) return { is: 'nobody' };
      if (isUserId(user)) return { is: 'user', user };
      throw new TypeError(
        "The function authenticate gave neither a user's id, a text of 1 to 256 characters, nor nothing.",
      );
    } catch (cause) {
      return { is: 'failed', cause };
    }
  }

  /** What a token's lookups failed with last since a time, once those under way are over. */
  async #failedSince(mark: string, time: number): Promise<{ readonly cause: unknown } | undefined> {
    const underWay = [...this.#lookups].filter((lookup) => lookup.mark === mark);
    if (underWay.length > 0) {
      const over = Promise.all(underWay.map((lookup) => lookup.over));
      await this.#within<unknown>(LOOKUP_MS, over, () => undefined);
    }
    const failed = this.#tokens.get(mark)?.failed;
    return failed !== undefined && failed.at >= time ? failed : undefined;
  }

  /** Waits for a promise so long and no longer, nor once closed: `late` then stands in for it. */
  #within<T>(ms: number, promise: Promise<T>, late: () => T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const end = (): void => {
        clearTimeout(timer);
        this.#waits.delete(cut);
      };
      const cut = (): void => {
        end();
        try {
          resolve(late());
        } catch (cause) {
          reject(cause);
        }
      };
      const timer = setTimeout(cut, ms);
      this.#waits.add(cut);
      promise.finally(end).then(resolve, reject);
    });
  }

  /** What stands for a token in memory: nobody reads the token from it, nor from two of them that one is the other's. */
  #markOf(token: string): string {
    return createHmac('sha256', this.#markKey).update(token).digest('base64');
  }
}

/** The key an address names: one segment and nothing else, whatever its query. */
function keyOf(url = ''): string | undefined {
  const [path = ''] = url.split('?', 1);
  const key = path.slice(1);
  return path.startsWith('/') && isSessionKey(key) ? key : undefined;
}
