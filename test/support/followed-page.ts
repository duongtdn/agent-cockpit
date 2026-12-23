import { afterEach, beforeEach, expect, vi } from 'vitest';
import {
  CockpitError,
  createHostedCockpitClient,
  type HostedCockpitClient,
} from '../../src/client/index.ts';
import { CLOCK_START, QUEST } from './channel-client.ts';
import { FakeWebSocket } from './fake-web-socket.ts';
import { unendingBody } from './hanging-fetch.ts';
import { ANN, BOB } from './hosted-users.ts';
import type { Reply } from './page-answers.ts';
import {
  all,
  allLost,
  CONNECTED,
  type FirstMessage,
  firstMessage,
  RECORDS,
  type TheirRecords,
  type Told,
} from './page-records.ts';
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
