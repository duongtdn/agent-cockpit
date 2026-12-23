import { afterEach, beforeEach, expect, vi } from 'vitest';
import {
  type ChannelAssignment,
  type ChannelCall,
  type ChannelPresence,
  type ChannelRequest,
  CockpitError,
  createHostedCockpitClient,
  type HostedCockpitClient,
} from '../../src/client/index.ts';
import type { ChannelServerMessage } from '../../src/shared/wire.ts';
import { CLOCK_START, QUEST } from './channel-client.ts';
import { FakeWebSocket } from './fake-web-socket.ts';
import { unendingBody } from './hanging-fetch.ts';
import { ANN, BOB } from './hosted-users.ts';
import { openShownPage, type ShownPage } from './shown-page.ts';

/**
 * A hosted cockpit's page in a browser two people use, one after the other:
 * the real client, its sockets and its requests answered by hand. All the
 * page is told is one ordered list. After each test the second person's name,
 * which is in every record of theirs, is looked for in all that was told, sent
 * and asked, by a page that is not theirs.
 */

const SITE = 'https://quest.example';
const SOCKET = 'wss://quest.example/cockpit/follow/channel';
/** The path of the channel's socket, asked over HTTP. */
export const ASKED = `${SITE}/cockpit/follow/channel`;

/** The first waits before the stream is tried again, one failure after another. */
export const DELAYS_MS = [500, 1000, 2000] as const;
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
/** How long a question may go unanswered. */
export const QUESTION_MS = 15 * SECOND;

/** What a request is answered: a status, a body and headers; or nothing, the network being away. */
export type Reply =
  | {
      readonly status: number;
      readonly body?: string;
      /** Whether its body never ends, unless the page gives it up. */
      readonly hangs?: boolean;
      readonly headers?: Readonly<Record<string, string>>;
    }
  | 'no network';

const failed = (status: number, error: Record<string, unknown>): Reply => ({
  status,
  body: JSON.stringify({ error: { name: 'CockpitError', ...error } }),
  headers: { 'content-type': 'application/json' },
});

/** The mark of a person's page; `undefined`, a server that gives none. */
export const markOf = (user: string | undefined): string | undefined =>
  user === undefined ? undefined : `the-mark-of-${user}`;

/** The answer to a page that asks its socket's path: whose it is. */
export const whose = (user: string | undefined): Reply => {
  const mark = markOf(user);
  return {
    status: 426,
    headers: { upgrade: 'websocket', ...(mark === undefined ? {} : { 'cockpit-viewer': mark }) },
  };
};

/** The refusal of a page whose person has as many open as may be: whose it is, too. */
export const limitOf = (user: string): Reply => ({
  status: 403,
  body: JSON.stringify({
    error: { name: 'CockpitError', code: 'refused', message: 'Too many.', cause: 'limit' },
  }),
  headers: { 'content-type': 'application/json', 'cockpit-viewer': markOf(user) as string },
});

export const NOBODY_SAID = 'The app knows no user here.';
/** Nobody is signed in: as the cockpit says it, and as others do. */
export const NOBODY = failed(401, { code: 'no-user', message: NOBODY_SAID });
export const NOBODY_BY_A_PROXY: Reply = {
  status: 401,
  body: '<!doctype html><title>Sign in</title>',
  headers: { 'content-type': 'text/html' },
};
export const NOBODY_BY_ANOTHER: Reply = {
  status: 401,
  body: '{"message":"Unauthorized","error":"no session"}',
  headers: { 'content-type': 'application/json' },
};
export const NOBODIES: [string, Reply][] = [
  ['the cockpit’s own 401', NOBODY],
  ['a proxy’s 401, a page', NOBODY_BY_A_PROXY],
  ['another server’s 401, JSON of another form', NOBODY_BY_ANOTHER],
];

/** What is no answer to whose a page is. */
export const TELLS_NOTHING: [string, Reply][] = [
  ['429', { status: 429 }],
  ['a 403 by a limit', failed(403, { code: 'refused', message: 'Too many.', cause: 'limit' })],
  ['404', { status: 404 }],
  ['500', { status: 500, body: '<h1>Oops</h1>' }],
  [
    '503 with a Retry-After',
    { status: 503, body: '{"retry":true}', headers: { 'retry-after': '1' } },
  ],
  ['no network', 'no network'],
];

/** The server asks for a request to be made again. */
export const AGAIN: Reply = {
  status: 503,
  body: '{"retry":true}',
  headers: { 'retry-after': '1' },
};

/** One request of the page's. */
export interface PageRequest {
  readonly url: string;
  readonly method: string;
  readonly body: string | undefined;
  /** Whether the page gave it up. */
  readonly aborted: boolean;
  /** Answers it, when it was held; and waits for what follows at once. */
  answers(reply: Reply): Promise<void>;
}

/** Lets what waits on no time happen. */
export async function settled(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) await vi.advanceTimersByTimeAsync(0);
}

export const pass = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await settled();
};

/** When the records below were made. */
const at = (second: number): string => new Date(CLOCK_START + second * SECOND).toISOString();

/** What each person's agents have under way: every kind of record, the person's name in each. */
export interface TheirRecords {
  readonly request: ChannelRequest;
  /** Another, that comes live. */
  readonly later: ChannelRequest;
  readonly notice: ChannelCall;
  readonly work: ChannelAssignment;
  readonly presence: ChannelPresence;
}

function recordsOf(user: string): TheirRecords {
  const key = `key-of-${user}`;
  const place = { connection: `connection-of-${user}`, target: { key } };
  const request: ChannelRequest = {
    id: `request-of-${user}`,
    message: 'ask',
    kind: 'request',
    input: { question: `What does ${user} ask?` },
    since: at(1),
    ...place,
  };
  return {
    request,
    later: { ...request, id: `later-request-of-${user}`, since: at(5) },
    notice: {
      ...request,
      id: `notice-of-${user}`,
      message: 'say',
      kind: 'notice',
      input: { text: `${user} says.` },
    },
    work: {
      id: `work-of-${user}`,
      message: 'check',
      input: { code: `code of ${user}`, strict: false },
      since: at(2),
      ...place,
      state: 'taken',
      takenAt: at(3),
    },
    presence: { state: 'working', since: at(3), silentSince: at(3), ...place },
  };
}

export const OF_ANN = recordsOf(ANN);
export const OF_BOB = recordsOf(BOB);
const RECORDS: Readonly<Record<string, TheirRecords>> = { [ANN]: OF_ANN, [BOB]: OF_BOB };

/** How a first message differs from one of the person's whole channel. */
export interface FirstMessage {
  /** Another mark than the person's; none for `null`. */
  readonly viewer?: string | null;
  /** Whether nothing is left of what was under way: a server started anew. */
  readonly restarted?: boolean;
  /** When it was taken. */
  readonly at?: string;
}

export const FIRST_AT = at(10);

/** The first message of a connection of a person's: all they have under way. */
export function firstMessage(user: string, given: FirstMessage = {}): string {
  const { viewer = markOf(user), restarted = false } = given;
  const { request, work, presence } = RECORDS[user] as TheirRecords;
  return JSON.stringify({
    type: 'channel',
    pending: restarted ? [] : [request],
    settled: [],
    epoch: restarted ? 'bbbbbbbbbbbb' : 'aaaaaaaaaaaa',
    at: given.at ?? FIRST_AT,
    assignments: restarted ? [] : [work],
    assignmentsSettled: [],
    presence: restarted ? [] : [presence],
    ...(viewer === null ? {} : { viewer }),
  });
}

const live = (message: ChannelServerMessage): string => JSON.stringify(message);

/** Every kind of live message of a person's, a settlement of what their first message had among them. */
export function liveMessages(user: string): string[] {
  const { request, later, notice, work, presence } = RECORDS[user] as TheirRecords;
  const { id, message, connection, target } = request;
  return [
    live({ type: 'channel-call', call: notice }),
    live({ type: 'channel-call', call: later }),
    live({
      type: 'channel-settled',
      id,
      message,
      by: 'app',
      at: at(20),
      connection,
      ...(target === undefined ? {} : { target }),
    }),
    live({ type: 'channel-assignment', assignment: { ...work, id: `more-${work.id}` } }),
    live({ type: 'channel-presence', presence: { ...presence, since: at(21) } }),
  ];
}

/** A line of what a page was told: which handler, and what it was given. */
export type Told = readonly [handler: string, ...given: unknown[]];

/** What a page is told of a person's whole channel, in the order it followed. */
export const all = (user: string): Told[] => {
  const { request, work, presence } = RECORDS[user] as TheirRecords;
  return [
    ['ask', request],
    ['check', work],
    ['presence', presence],
  ];
};
export const CONNECTED: Told = ['connected'];

/** What a page that held a person's whole channel is told once a server started anew knows none of it. */
const allLost = (user: string, when = FIRST_AT): Told[] => {
  const { request, work } = RECORDS[user] as TheirRecords;
  const { id, message, connection, target } = request;
  return [
    ['ask settled', { id, message, by: 'lost', at: when, connection, target }],
    ['check', { ...work, state: 'lost', settledAt: when }],
    ['presence', { state: 'absent', since: when, connection, target }],
  ];
};

/** An error as a page is told it: all that can be read of it. */
export interface ToldError {
  readonly code: string;
  readonly message: string;
  readonly [field: string]: unknown;
}

/** Follows with every kind of handler, and keeps what each is given in one list. */
export function recorded(client: HostedCockpitClient<typeof QUEST>): {
  readonly told: Told[];
  /** Adds a follower of each kind of record, the list its own. */
  follows(): { readonly told: Told[]; readonly stops: (() => void)[] };
} {
  const told: Told[] = [];
  const written = (value: unknown): unknown =>
    value instanceof Error
      ? {
          ...(JSON.parse(JSON.stringify(value)) as object),
          message: value.message,
          ...(value.cause === undefined ? {} : { cause: written(value.cause) }),
        }
      : value === undefined
        ? 'undefined'
        : (JSON.parse(JSON.stringify(value)) as unknown);
  const into =
    (list: Told[], handler: string) =>
    (...given: unknown[]) =>
      void list.push([handler, ...given.map(written)]);
  client.on('error', into(told, 'error'));
  client.on('connected', into(told, 'connected'));
  vi.spyOn(console, 'error').mockImplementation(into(told, 'console'));
  return {
    told,
    follows() {
      const list: Told[] = [];
      const { channel } = client;
      const both = (handler: string) => {
        const here = into(list, handler);
        const there = into(told, handler);
        return (given: unknown) => {
          here(given);
          there(given);
        };
      };
      return {
        told: list,
        stops: [
          channel.on('say', both('say')),
          channel.follow('ask', both('ask'), both('ask settled')),
          channel.followAssignments('check', both('check')),
          channel.followPresence(both('presence')),
        ],
      };
    },
  };
}

/** A page of a hosted cockpit, followed by every kind of handler from the start. */
export class FollowedPage {
  readonly client: HostedCockpitClient<typeof QUEST>;
  readonly shown: ShownPage;
  /** All it was told, in one order. */
  readonly told: Told[];
  /** Every request it made, in order. */
  readonly requests: PageRequest[] = [];
  /**
   * What each request is answered as it is made; one that finds nothing here
   * is held, until the test answers it.
   */
  reply: ((request: PageRequest) => Reply | undefined) | undefined;
  /** Whether a request goes on though the page gave it up. */
  goesOn = false;
  /** Whether the page is the second person's: what is theirs is then not looked for. */
  isBobs = false;
  readonly #record: ReturnType<typeof recorded>;
  readonly #stops: (() => void)[] = [];

  constructor(
    without: readonly ('document' | 'window')[] = [],
    { follows = true }: { readonly follows?: boolean } = {},
  ) {
    this.shown = openShownPage(`${SITE}/quest`, without);
    vi.stubGlobal('fetch', (url: string | URL, init: RequestInit = {}) =>
      this.#fetches(String(url), init),
    );
    this.client = createHostedCockpitClient({ baseUrl: '/cockpit', channel: QUEST });
    this.#record = recorded(this.client);
    this.told = this.#record.told;
    if (follows) this.follows();
  }

  /** Follows again, or with more, by a handler of each kind; what those alone are given is returned. */
  follows(): Told[] {
    const { told, stops } = this.#record.follows();
    this.#stops.push(...stops);
    return told;
  }

  /** Every follower stops. */
  stops(): void {
    for (const stop of this.#stops.splice(0)) stop();
  }

  /** The socket the page opened last. */
  get socket(): FakeWebSocket {
    return FakeWebSocket.last();
  }

  /** How many sockets it opened. */
  get opened(): number {
    return FakeWebSocket.created.length;
  }

  /** The page's own text, as its last socket sent it. */
  get text(): string {
    return new URL(this.socket.url).searchParams.get('page') ?? 'the socket has no page';
  }

  /** The requests of the socket's own path. */
  get asked(): PageRequest[] {
    return this.requests.filter(({ url }) => url.startsWith(ASKED));
  }

  /** The answers and the cancels it sent. */
  get posted(): PageRequest[] {
    return this.requests.filter(({ method }) => method === 'POST');
  }

  /** The errors it was told, each by its code. */
  get errors(): string[] {
    return this.told
      .filter(([handler]) => handler === 'error')
      .map(([, error]) => (error as ToldError).code);
  }

  /** How often it was told that it follows. */
  get connections(): number {
    return this.told.filter(([handler]) => handler === 'connected').length;
  }

  /** The socket opens, and its first message comes. */
  async connects(user: string, given?: FirstMessage): Promise<void> {
    this.socket.accept();
    this.socket.deliver(firstMessage(user, given));
    await settled();
  }

  /** The connection drops, and the next one is on its way. */
  async drops(): Promise<void> {
    this.socket.drop();
    await this.retries(DELAYS_MS[0]);
  }

  /** The stream is tried again, at this time and not before. */
  async retries(afterMs: number): Promise<void> {
    const before = this.opened;
    await pass(afterMs - 1);
    expect(this.opened).toBe(before);
    await pass(1);
    expect(this.opened).toBe(before + 1);
  }

  /** It drops, and connects again. */
  async reconnects(user: string, given?: FirstMessage): Promise<void> {
    await this.drops();
    await this.connects(user, given);
  }

  /** The socket on its way does not open; the page asks why, and is answered so; held with no answer. */
  async cannotOpen(why?: Reply): Promise<PageRequest> {
    const before = this.asked.length;
    this.socket.drop();
    await settled();
    expect(this.asked).toHaveLength(before + 1);
    const asked = this.asked.at(-1) as PageRequest;
    if (why !== undefined) await asked.answers(why);
    return asked;
  }

  /** An answer of the page's, or a cancel, and how it ends. */
  sends(what: 'respond' | 'cancel', user = ANN): Sent {
    const { request, work } = RECORDS[user] as TheirRecords;
    const { channel } = this.client;
    return new Sent(
      what === 'respond'
        ? channel.respond(request.id, { answer: 'Green.' })
        : channel.cancel(work.id),
    );
  }

  #fetches(url: string, { method = 'GET', body, signal }: RequestInit): Promise<Response> {
    return new Promise((resolve, reject) => {
      const answer = (reply: Reply): void => {
        if (reply === 'no network') reject(new TypeError('fetch failed'));
        else {
          const { status, body: text = null, hangs = false, headers = {} } = reply;
          const body = hangs ? unendingBody(signal) : status === 204 ? null : text;
          resolve(new Response(body, { status, headers }));
        }
      };
      const request: PageRequest = {
        url,
        method,
        body: typeof body === 'string' ? body : undefined,
        get aborted() {
          return signal?.aborted ?? false;
        },
        answers: (reply) => {
          answer(reply);
          return settled();
        },
      };
      this.requests.push(request);
      signal?.addEventListener('abort', () => {
        if (!this.goesOn) reject(signal.reason);
      });
      const reply = this.reply?.(request);
      if (reply !== undefined) answer(reply);
    });
  }
}

/** A call of the page's to the server: how it ended, once it did. */
export class Sent {
  /** `resolved`, a refusal's code, or `under way`. */
  outcome = 'under way';
  error: unknown;

  constructor(call: Promise<unknown>) {
    call.then(
      () => {
        this.outcome = 'resolved';
      },
      (error: unknown) => {
        this.error = error;
        this.outcome = error instanceof CockpitError ? error.code : String(error);
      },
    );
  }
}

let pages: FollowedPage[] = [];

/**
 * Prepares a file's tests of a hosted page: the timers faked before each; after
 * each, every follower stopped, no timer and no listener left, and nothing of
 * the second person's in what a page not theirs was told, sent or asked.
 */
export function useFollowedPages(): void {
  beforeEach(() => {
    vi.useFakeTimers({ now: CLOCK_START });
    FakeWebSocket.install();
    pages = [];
  });

  afterEach(async () => {
    const left = pages.map((page) => {
      page.stops();
      return page.shown.listeners;
    });
    const timers = vi.getTimerCount();
    const strangers = pages.filter((page) => !page.isBobs && holdsBob(page));
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    expect({ strangers: strangers.length, left, timers }).toEqual({
      strangers: 0,
      left: pages.map(() => 0),
      timers: 0,
    });
  });
}

/** Opens a page: see {@link FollowedPage}. */
export function followedPage(...given: ConstructorParameters<typeof FollowedPage>): FollowedPage {
  const page = new FollowedPage(...given);
  pages.push(page);
  return page;
}

/** Opens a page that is connected, by default as the first person's. */
export async function connectedPage(user = ANN): Promise<FollowedPage> {
  const page = followedPage();
  await page.connects(user);
  // Its records alone: that it is told it is connected has tests of its own.
  expect(page.told.slice(0, all(user).length)).toEqual(all(user));
  return page;
}

/** Whether anything a page was told, sent or asked holds the second person's name. */
export function holdsBob(page: FollowedPage): boolean {
  const requests = page.requests.map(({ url, body }) => [url, body]);
  const sockets = FakeWebSocket.created.map(({ url, sent }) => [url, sent]);
  return JSON.stringify([page.told, requests, sockets]).includes(BOB);
}

/** Holds that a page was told what it held and a server started anew does not know, in any order, then that it is connected. */
export function expectAllLost(told: readonly Told[], user = ANN): void {
  const lost = allLost(user);
  expect(told.at(-1)).toEqual(CONNECTED);
  expect(told).toHaveLength(lost.length + 1);
  expect(told).toEqual(expect.arrayContaining(lost));
}

/** Holds that a page was ended, its browser another person's: it is closed, silent, and sends nothing, for good. */
export async function expectEnded(page: FollowedPage): Promise<void> {
  const { told, opened } = page;
  const [before, requested] = [told.length, page.requests.length];
  expect(page.errors.at(-1)).toBe('no-user');
  expect(page.socket.closedByPage).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
  expect(page.shown.listeners).toBe(0);
  for (const what of ['respond', 'cancel'] as const) {
    const sent = page.sends(what);
    await settled();
    expect(sent.outcome).toBe('no-user');
  }
  page.shown.shows();
  page.shown.focuses();
  await pass(MINUTE);
  expect(page.requests).toHaveLength(requested);
  expect(page.opened).toBe(opened);
  expect(told).toHaveLength(before);
}

export { ANN, BOB, SOCKET };
