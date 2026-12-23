import { createHmac, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Caller, RefusedCaller, ServedCaller } from '../channel-server/index.js';
import { isSessionKey } from '../shared/session.js';
import { type AgentSession, type HostedTarget, isUserId } from './places.js';

/** How long the app's `authenticate` may take. */
const LOOKUP_MS = 10_000;

const UNJUDGED =
  'The app could not check your token just now, and nothing was done. Make the same call again in a minute.';

/**
 * What a user is told who has as many calls held open as they may, or as
 * many requests being received.
 */
export const TOO_MANY_CALLS = 'Too many calls of yours are open: end one, then call again.';

/** What the admission of requests is made of. */
export interface AdmissionOptions {
  /** How many requests of one user's may be received at once. */
  readonly requestsPerUser: number;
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
  /** The calls opened with it that are held. */
  readonly calls: Set<HeldCall>;
  /** When a lookup of it last failed, and with what. */
  failed?: { readonly at: number; readonly cause: unknown };
}

/** A call held, as who may end it is told. */
interface HeldCall {
  readonly caller: ServedCaller;
  readonly user: string;
  /** Its client; a call is of one always. */
  readonly session: AgentSession | undefined;
}

/** A request being served. */
interface Arrival {
  /** Fulfilled once it is answered, or its call held. */
  readonly over: Promise<void>;
  /** Whose it is, once known. */
  user?: string;
  /** Whether its user was revoked since it came. */
  revoked: boolean;
  /** Once its user is known: counts it as received no more, or does nothing when it is not. */
  received?: (() => void) | undefined;
}

/** What a user has of the server: kept while there is any. */
interface UserLoad {
  /** How many requests of theirs are being received. */
  receiving: number;
  /** How many calls of theirs are held. */
  held: number;
}

/** Who sent a request, once its token was judged. */
interface Sender {
  readonly token: string;
  readonly mark: string;
  readonly user: string;
  readonly arrival: Arrival;
  /** Its client; none for one that names none. */
  readonly session?: AgentSession;
}

/** A lookup of a token under way. */
interface Lookup {
  /** The token's mark. */
  readonly mark: string;
  /** Fulfilled once it ended, and the request it let in was read. */
  readonly over: Promise<unknown>;
  /** The users revoked since it began: it lets in none of them. */
  readonly revoked: Set<string>;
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
  readonly #arrivals = new Map<IncomingMessage, Arrival>();
  readonly #users = new Map<string, UserLoad>();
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
    const arrival: Arrival = {
      over: new Promise((resolve) => {
        over = resolve;
      }),
      revoked: false,
    };
    this.#arrivals.set(request, arrival);
    try {
      await serve();
    } finally {
      this.#arrivals.delete(request);
      arrival.received?.();
      over();
    }
  }

  /**
   * Counts the calls of a user's that are held.
   *
   * @param user - The user.
   */
  heldBy(user: string): number {
    return this.#users.get(user)?.held ?? 0;
  }

  /**
   * Tells the runtime who a request is from.
   *
   * @param token - Its bearer token.
   * @param request - The request, nothing of its body read.
   * @returns Its caller; or why it is refused. It never rejects.
   */
  async authenticate(token: string, request: IncomingMessage): Promise<Caller> {
    const arrival = this.#arrivals.get(request) as Arrival;
    const mark = this.#markOf(token);
    const judged = await this.#lookUp(token, mark, arrival);
    if (this.#closed) return { refused: 503 };
    if (judged.is === 'nobody') return { refused: 401 };
    if (judged.is === 'failed') {
      this.#options.reportFailure(judged.cause);
      const mayCancel = this.#mayCancel(mark, request, arrival);
      return { refused: 503, text: UNJUDGED, ...(mayCancel && { mayCancel }) };
    }
    const { user } = judged;
    if (this.#isFull(user)) return { refused: 403, text: TOO_MANY_CALLS };
    const key = keyOf(request.url);
    if (key === undefined) return { refused: 400 };
    // Before the session's id: one that is wrong says so at a method the endpoint has.
    if (request.method !== 'POST') return { refused: 405 };
    const target = { user, key };
    const id = request.headers['mcp-session-id'];
    if (id === undefined) {
      this.#receive(arrival, user);
      return this.#callerOf(
        { token, mark, user, arrival },
        {
          begin: () => {
            if (this.#closed) return { refused: 503 };
            const begun = this.#options.begin(target);
            return 'refused' in begun ? begun : { session: begun.id };
          },
        },
      );
    }
    const session = this.#options.sessionOf(target, String(id));
    if (session === undefined) return { refused: 404 };
    this.#receive(arrival, user, session);
    const { connection } = session;
    return this.#callerOf({ token, mark, user, arrival, session }, { connection });
  }

  /**
   * Refuses what a user has on its way: each request of theirs being
   * served, and each lookup under way that would let one in. A request that
   * comes after is judged as any other.
   *
   * @param user - The user.
   */
  revoke(user: string): void {
    for (const arrival of this.#arrivals.values()) {
      if (arrival.user === user) arrival.revoked = true;
    }
    for (const { revoked } of this.#lookups) revoked.add(user);
  }

  /** Ends every wait: a request still looked up is refused, nobody told. */
  close(): void {
    this.#closed = true;
    for (const cut of [...this.#waits]) cut();
  }

  /** The caller the runtime serves, with what tells it its client. */
  #callerOf<Client extends object>(sender: Sender, client: Client): ServedCaller & Client {
    const { token, mark, user, arrival, session } = sender;
    const caller: ServedCaller & Client = {
      ...client,
      valid: () => !arrival.revoked,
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
      held: () => this.#held(sender, caller),
    };
    return caller;
  }

  /**
   * The callers whose calls a request may still end though its token could
   * not be judged: of calls held that were opened with that very token, on
   * the session it names. It is counted as their user's; none when there is
   * no such call, or no room for its body.
   */
  #mayCancel(
    mark: string,
    request: IncomingMessage,
    arrival: Arrival,
  ): readonly ServedCaller[] | undefined {
    const id = request.headers['mcp-session-id'];
    const calls = [...(this.#tokens.get(mark)?.calls ?? [])].filter(
      ({ session }) => session !== undefined && session.id === id,
    );
    const [first] = calls;
    if (first === undefined || this.#isFull(first.user)) return undefined;
    this.#receive(arrival, first.user, first.session);
    return calls.map(({ caller }) => caller);
  }

  /** Whether a user has as many requests being received as they may. */
  #isFull(user: string): boolean {
    return (this.#users.get(user)?.receiving ?? 0) >= this.#options.requestsPerUser;
  }

  /** A request is received from now on, until it is answered or its call held. */
  #receive(arrival: Arrival, user: string, session?: AgentSession): void {
    arrival.user = user;
    const counted = this.#count(user, 'receiving');
    const idle = session?.busy();
    arrival.received = () => {
      arrival.received = undefined;
      counted();
      idle?.();
    };
  }

  /** The call a request made is held: gives what is told once it is no more. */
  #held({ mark, user, arrival, session }: Sender, caller: ServedCaller): () => void {
    const token: HeldToken = this.#tokens.get(mark) ?? { calls: new Set() };
    const call: HeldCall = { caller, user, session };
    token.calls.add(call);
    this.#tokens.set(mark, token);
    const counted = this.#count(user, 'held');
    const idle = session?.busy();
    arrival.received?.();
    return () => {
      token.calls.delete(call);
      if (token.calls.size === 0) this.#tokens.delete(mark);
      counted();
      idle?.();
    };
  }

  /** One more of what a user has; gives what makes it one less. */
  #count(user: string, of: keyof UserLoad): () => void {
    const load = this.#users.get(user) ?? { receiving: 0, held: 0 };
    load[of] += 1;
    this.#users.set(user, load);
    return () => {
      load[of] -= 1;
      if (load.receiving === 0 && load.held === 0) this.#users.delete(user);
    };
  }

  /** Asks the app whose a token is, and notes a failure while a call opened with it is held. */
  async #lookUp(token: string, mark: string, arrival?: Arrival): Promise<Judged> {
    const asked = this.#ask(token);
    const lookup: Lookup = { mark, over: asked.then(() => arrival?.over), revoked: new Set() };
    this.#lookups.add(lookup);
    const judged = await asked;
    this.#lookups.delete(lookup);
    if (judged.is === 'failed') {
      const held = this.#tokens.get(mark);
      if (held !== undefined) held.failed = { at: Date.now(), cause: judged.cause };
    }
    if (judged.is === 'user' && lookup.revoked.has(judged.user)) return { is: 'nobody' };
    // In the step that ends the lookup: a revocation right after it finds the request.
    if (judged.is === 'user' && arrival !== undefined) arrival.user = judged.user;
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
