import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { vi } from 'vitest';
import { WebSocket } from 'ws';
import type { HostedCockpit } from '../../src/hosted/index.ts';
import {
  type ChannelMessage,
  type ChannelServerMessage,
  FOLLOW_CHANNEL_PATH,
  WIRE_SUBPROTOCOL,
} from '../../src/shared/wire.ts';
import { type InMemoryExchange, type InMemoryRequest, sendInMemory } from './channel-in-memory.ts';
import { settle } from './channel-remote.ts';
import { answerIn, HANDSHAKE, type HandshakeAnswer, handshakeText } from './handshake-text.ts';
import { memoryServer, type WireEnd } from './memory-wire.ts';
import type { Secrets, SentToPage } from './secrets.ts';

/**
 * The browsers of a hosted cockpit's users, in memory: a cookie each, the
 * requests a page makes, its handshake and its socket, by `ws`'s own client
 * over a connection of `memory-wire.ts`. All a page is sent is kept, for the
 * search every test ends with.
 */

/** The site's origins, and the host of the first. */
export const SITE = 'https://quest.example';
export const OTHER_SITE = 'https://other.example';
export const SITE_HOST = 'quest.example';

/** A text a page drew for itself. */
export const PAGE_TEXT = '0123456789abcdef0123456789abcdef';
/** The mark of that page when it is Ann's, made by OpenSSL as `hosted-page-mark.test.ts` says. */
export const ANNS_MARK = 'vEHS2H1I_qODxX8MAflo1cl-qOl_0n1sBh278ocbyfU';

/** What the app's `browserUser` does for a cookie: gives an id or nothing, throws, or takes its time. */
export type BrowserLookup = () => unknown;

/** How a request of a page's differs from the plain one. */
export interface PageRequest extends InMemoryRequest {
  /** Another cookie than the user's own; none for `null`. */
  readonly cookie?: string | null;
  readonly bodyHeld?: boolean;
}

/** How a handshake differs from a browser's own. */
export interface PageHandshake {
  readonly cookie?: string | null;
  readonly path?: string;
  /** More headers, or others; one given `undefined` is left out. */
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly method?: string;
  /** Whether the page reads what it is sent beyond the answer to its handshake: `true` when left out. */
  readonly reads?: boolean;
  /** Has the app's end fail its next step, as its handshake is served. */
  readonly failsNext?: { readonly at: 'cork' | 'write'; readonly cause: unknown };
}

/** A handshake written by hand. */
export interface RawHandshake {
  /** The answer, once it came whole. */
  readonly answer: HandshakeAnswer | undefined;
  /** Whether the app's end of the connection is gone. */
  readonly over: boolean;
  /** The browser lets go: ends the connection, destroys it, or resets it. */
  leaves(how: 'ended' | 'destroyed' | 'reset'): void;
}

/** A page: one socket of the channel, by a real client. */
export interface HostedPage {
  /** Every message it was sent, in order. */
  readonly messages: readonly ChannelServerMessage[];
  /** The first of them. */
  readonly first: ChannelMessage;
  /** All that came after the first. */
  readonly live: readonly Exclude<ChannelServerMessage, ChannelMessage>[];
  /** Whether its socket is open. */
  readonly open: boolean;
  /** How it was closed: the code, 1006 for a connection that was cut. */
  readonly closed: number | undefined;
  /** When it was closed, by the clock. */
  readonly closedAt: number | undefined;
  /** What its handshake was refused with; nothing when it was not. */
  readonly refused: HandshakeAnswer | undefined;
  /** Whether it reads what it is sent. */
  reads(reads: boolean): void;
  /** Reads the first of what waits for it, and no more. */
  readsOne(): void;
  /** Reads so many bytes of what waits for it, in the middle of a message or not, and no more. */
  readsSome(bytes: number): void;
  /** Whether it answers a ping, or how long after it came. */
  pongs(pongs: boolean | number): void;
  /** How many pings it was sent. */
  readonly pinged: number;
  /** When it last answered one, by the clock. */
  readonly pongedAt: number | undefined;
  /** Goes: with the closing of its socket, or by a reset of its connection. */
  leaves(how: 'closed' | 'reset'): void;
  /** Never answers the closing of its socket: the browser froze. */
  freezes(): void;
  sends(message: string | Buffer): void;
  /** Has the app's end fail its next frame that carries something, or, at its `write`, the very next one. */
  failsNext(cause: unknown, at?: 'cork' | 'write'): void;
  /** Told each message as it comes. */
  onMessage: ((message: ChannelServerMessage) => void) | undefined;
}

/** The browsers of a hosted world. */
export interface HostedPages {
  /** Every call of the app's `browserUser`: the request it was given, and when. */
  readonly browserAsked: readonly { readonly request: IncomingMessage; readonly at: number }[];
  /** A new browser's cookie, its user signed in; with none, one the app does not know. */
  cookie(user?: string): string;
  /** The cookie of a user's own browser. */
  cookieOf(user: string): string;
  /** Has the app's `browserUser` do this for a cookie from now on. */
  signs(cookie: string, lookup: BrowserLookup): void;
  /** Sends a request as a page does, and waits for nothing. */
  post(user: string | null, path: string, body?: unknown, given?: PageRequest): InMemoryExchange;
  /** Sends a request as a page does, and waits for what follows at once. */
  posted(
    user: string | null,
    path: string,
    body?: unknown,
    given?: PageRequest,
  ): Promise<InMemoryExchange>;
  /** Writes a handshake, whatever its form, and waits for nothing. */
  handshake(user: string | null, given?: PageHandshake): RawHandshake;
  /** Opens a page, and waits for nothing. */
  opens(user: string | null, given?: PageHandshake): HostedPage;
  /** Opens a page, and waits for what follows at once. */
  page(user: string | null, given?: PageHandshake): Promise<HostedPage>;
}

/** What the browsers of a world are made of, and what the end of a test asks of them. */
export interface MadePages extends HostedPages {
  /** What `createHostedCockpit` is given. */
  readonly browserUser: (request: IncomingMessage) => string | null | undefined;
  /** Every id `browserUser` gave. */
  readonly users: ReadonlySet<string>;
  /** All each page was sent, but the one id a request may read back. */
  shown(): SentToPage[];
  /** What is wrong with the heads of the answers. */
  wrongHeads(): string[];
}

/** The types of the live messages: one more on the wire does not compile until it is here. */
const LIVE_TYPES: Readonly<Record<Exclude<ChannelServerMessage['type'], 'channel'>, true>> = {
  'channel-call': true,
  'channel-settled': true,
  'channel-assignment': true,
  'channel-presence': true,
};

/** The members of the first message: the same. */
const FIRST_MEMBERS: Readonly<Record<keyof ChannelMessage, true>> = {
  type: true,
  epoch: true,
  viewer: true,
  at: true,
  pending: true,
  settled: true,
  assignments: true,
  assignmentsSettled: true,
  presence: true,
};

/**
 * Lets some time pass, from one timer to the next, what waits on none let to
 * happen at each: in one leap over two beats, the answer to a ping still on
 * its way would count as none.
 *
 * @param ms - How long; what is due at its very end has happened too.
 * @param turns - How many turns of the loop each stop is given, as `settle` takes them.
 */
export async function pass(ms: number, turns?: number): Promise<void> {
  let over = false;
  setTimeout(() => {
    over = true;
  }, ms);
  while (!over) {
    await vi.advanceTimersToNextTimerAsync();
    await settle(turns);
  }
  // Those due then that were set after this one.
  await vi.advanceTimersByTimeAsync(0);
  await settle(turns);
}

/** Reads a message, and refuses one no test of these looks at. */
function messageOf(text: string): ChannelServerMessage {
  const message = JSON.parse(text) as ChannelServerMessage;
  if (message.type !== 'channel') {
    if (!Object.hasOwn(LIVE_TYPES, message.type)) {
      throw new Error(`A message no test knows: ${message.type}`);
    }
    return message;
  }
  const unknown = Object.keys(message).filter((name) => !Object.hasOwn(FIRST_MEMBERS, name));
  if (unknown.length > 0) throw new Error(`Members no test knows: ${unknown.join(', ')}`);
  return message;
}

/** Makes the browsers of a world. */
export function madePages(
  cockpit: () => Pick<HostedCockpit, 'handle' | 'upgrade'>,
  secrets: Secrets,
): MadePages {
  const signed = new Map<string, BrowserLookup>();
  const cookies = new Map<string, string>();
  const users = new Set<string>();
  const browserAsked: { request: IncomingMessage; at: number }[] = [];
  /** Whose each request and each handshake is, by what the first lookup of it gave. */
  const whose = new WeakMap<IncomingMessage, string>();
  const exchanges: {
    readonly request: () => IncomingMessage | undefined;
    readonly exchange: InMemoryExchange;
    readonly sent: unknown;
  }[] = [];
  const connections: {
    readonly request: () => IncomingMessage | undefined;
    readonly browser: WireEnd;
  }[] = [];
  /** What is to be done as the upgrade of a connection reaches the app, by the app's end. */
  const upgrades = new WeakMap<Duplex, (request: IncomingMessage) => void>();

  const connect = memoryServer({
    handle: (request, response) => cockpit().handle(request, response),
    upgrade(request, socket, head) {
      upgrades.get(socket)?.(request);
      cockpit().upgrade(request, socket, head);
    },
  });

  function noteUser(request: IncomingMessage, given: unknown): void {
    if (typeof given !== 'string' || given === '') return;
    if (given.length <= 256) users.add(given);
    if (!whose.has(request)) whose.set(request, given);
  }

  function cookieOf(user: string): string {
    const known = cookies.get(user) ?? pages.cookie(user);
    cookies.set(user, known);
    return known;
  }

  /** The header of a cookie; none for `null`. */
  function cookieHeader(user: string | null, given: string | null | undefined) {
    const value = given === undefined ? (user === null ? null : cookieOf(user)) : given;
    return value === null ? {} : { cookie: `session=${value}` };
  }

  /** Opens a connection: its upgrade is noted, whose it is being known by it. */
  function connected({ reads = true, failsNext }: PageHandshake): readonly [WireEnd, WireEnd] {
    const [browser, app] = connect();
    if (!reads) app.takesTheHeadAlone();
    let request: IncomingMessage | undefined;
    connections.push({ request: () => request, browser });
    upgrades.set(app, (upgraded) => {
      request = upgraded;
      if (failsNext !== undefined) app.failsNext(failsNext.at, failsNext.cause);
    });
    return [browser, app];
  }

  const pages: MadePages = {
    browserAsked,
    users,
    browserUser(request) {
      browserAsked.push({ request, at: Date.now() });
      const cookie = /^session=(.*)$/.exec(request.headers.cookie ?? '')?.[1];
      const given = signed.get(cookie ?? '')?.();
      if (given instanceof Promise) {
        given.then(
          (user) => noteUser(request, user),
          () => {},
        );
      } else noteUser(request, given);
      return given as string | null | undefined;
    },
    cookie(user) {
      const cookie = secrets.cookie();
      signed.set(cookie, () => user);
      return cookie;
    },
    cookieOf,
    signs: (cookie, lookup) => void signed.set(cookie, lookup),
    post(user, path, body, { cookie, bodyHeld, ...given } = {}) {
      let request: IncomingMessage | undefined;
      const exchange = sendInMemory(
        (received: IncomingMessage, response: ServerResponse) => {
          request = received;
          cockpit().handle(received, response);
        },
        null,
        body,
        bodyHeld,
        {
          path,
          ...(body === undefined ? { text: '' } : {}),
          ...given,
          headers: {
            host: SITE_HOST,
            origin: SITE,
            ...cookieHeader(user, cookie),
            'x-marked': secrets.header(),
            ...given.headers,
          },
        },
      );
      exchanges.push({
        request: () => request,
        exchange,
        sent: (body as { id?: unknown } | undefined)?.id,
      });
      return exchange;
    },
    async posted(user, path, body, given) {
      const exchange = pages.post(user, path, body, given);
      await settle();
      return exchange;
    },
    handshake(user, given = {}) {
      const { cookie, path = FOLLOW_CHANNEL_PATH, headers, method } = given;
      const [browser, app] = connected(given);
      browser.on('error', () => {});
      browser.resume();
      browser.write(
        handshakeText(
          path,
          {
            ...HANDSHAKE,
            host: SITE_HOST,
            origin: SITE,
            ...cookieHeader(user, cookie),
            'x-marked': secrets.header(),
            ...headers,
          },
          method,
        ),
      );
      return {
        get answer() {
          return answerIn(browser.arrived);
        },
        get over() {
          return app.destroyed;
        },
        leaves(how) {
          if (how === 'ended') browser.end();
          else if (how === 'destroyed') browser.destroy();
          else browser.reset();
        },
      };
    },
    opens(user, given = {}) {
      const { cookie, path = FOLLOW_CHANNEL_PATH, headers = {} } = given;
      const { host = SITE_HOST, origin = SITE, ...others } = headers;
      const [browser, app] = connected(given);
      const socket = new WebSocket(`ws://${host}${path}`, [WIRE_SUBPROTOCOL], {
        createConnection: () => browser as never,
        autoPong: false,
        perMessageDeflate: false,
        origin,
        headers: { ...cookieHeader(user, cookie), 'x-marked': secrets.header(), ...others },
      });
      const messages: ChannelServerMessage[] = [];
      let pongs: boolean | number = true;
      let pinged = 0;
      let pongedAt: number | undefined;
      const pong = (data: Buffer) => {
        pongedAt = Date.now();
        socket.pong(data);
      };
      let closed: number | undefined;
      let closedAt: number | undefined;
      let refused: HandshakeAnswer | undefined;
      socket.on('error', () => {});
      socket.on('unexpected-response', () => {
        // Read from the bytes, as any answer to a handshake.
        browser.on('close', () => socket.terminate());
      });
      socket.on('ping', (data: Buffer) => {
        pinged += 1;
        if (pongs === true) pong(data);
        else if (pongs !== false) setTimeout(() => pong(data), pongs);
      });
      socket.on('message', (data: Buffer) => {
        const message = messageOf(data.toString('utf8'));
        messages.push(message);
        page.onMessage?.(message);
      });
      socket.on('close', (code: number) => {
        closed = code;
        closedAt = Date.now();
      });
      const page: HostedPage = {
        messages,
        get first() {
          const [first] = messages;
          if (first?.type !== 'channel') throw new Error('The page was given no first message.');
          return first;
        },
        get live() {
          return messages.slice(1) as Exclude<ChannelServerMessage, ChannelMessage>[];
        },
        get open() {
          return socket.readyState === WebSocket.OPEN && !app.destroyed;
        },
        get closed() {
          return closed;
        },
        get closedAt() {
          return closedAt;
        },
        get refused() {
          refused ??= answerIn(browser.arrived);
          return refused?.status === 101 ? undefined : refused;
        },
        get pinged() {
          return pinged;
        },
        get pongedAt() {
          return pongedAt;
        },
        reads: (reads) => app.takes(reads),
        readsOne: () => app.takesOne(),
        readsSome: (bytes) => app.takesSome(bytes),
        pongs(now) {
          pongs = now;
        },
        leaves(how) {
          if (how === 'closed') socket.close();
          else browser.reset();
        },
        freezes() {
          browser.takes(false);
        },
        sends: (message) => socket.send(message),
        failsNext: (cause, at = 'cork') => app.failsNext(at, cause),
        onMessage: undefined,
      };
      return page;
    },
    async page(user, given) {
      const page = pages.opens(user, given);
      await settle();
      return page;
    },
    shown() {
      const ofRequest = (request: IncomingMessage | undefined) =>
        request === undefined ? undefined : whose.get(request);
      return [
        ...exchanges.map(({ request, exchange, sent }) => ({
          user: ofRequest(request()),
          place: 'an answer to a page',
          text: JSON.stringify([exchange.headers, withoutItsOwn(exchange.body, sent)]),
        })),
        ...connections.map(({ request, browser }) => ({
          user: ofRequest(request()),
          place: 'a page’s socket',
          text: Buffer.concat(browser.arrived).toString('utf8'),
        })),
      ];
    },
    wrongHeads() {
      const answers = [
        ...exchanges.map(({ exchange }) => exchange as Pick<HandshakeAnswer, 'headers'>),
        ...connections.flatMap(({ browser }) => answerIn(browser.arrived) ?? []),
      ];
      return answers.flatMap(({ headers }) => {
        const wrong = Object.keys(headers).filter((name) => name.startsWith('access-control-'));
        // What `ws` writes itself, its 101 among it, no cache keeps and nobody can change.
        const byWs = headers.upgrade === 'websocket' && 'sec-websocket-accept' in headers;
        const itsRefusal = headers['content-type'] === 'text/html';
        const answered = Object.keys(headers).length > 0 && !byWs && !itsRefusal;
        if (answered && headers['cache-control'] !== 'no-store') wrong.push('no cache-control');
        return wrong;
      });
    },
  };
  return pages;
}

/** An answer's body without the one id a request may read back: the very one it sent, in its own `unknown-id`. */
function withoutItsOwn(body: unknown, sent: unknown): unknown {
  const { error } = (body ?? {}) as { error?: { code?: string; id?: string; message?: string } };
  if (error?.code !== 'unknown-id' || error.id !== sent || typeof sent !== 'string') return body;
  const message = error.message?.replace(JSON.stringify(sent), '') ?? '';
  return { ...(body as object), error: { ...error, id: '', message } };
}
