/**
 * The pages of a hosted cockpit, whatever the order of what happens to them: a
 * generated test of the real client over the real cockpit, in memory, on fake
 * timers. Two users with an agent each; two browsers, each signed in as
 * either, or as nobody; three tabs, two of them in one browser. A tab's
 * requests and its sockets are the client's own, each with its browser's
 * cookie of that moment, as a browser sends it.
 *
 * A tab's owner is the user of its first first message. After every command
 * it holds:
 *
 * - (I1) every record given to a tab's followers is its owner's, and nothing
 *   it was told names what is the other user's: no id, no input, no key;
 * - (I2) a tab told that it is another's is told nothing more and sends
 *   nothing, for ever; one told that nobody is signed in is given nothing and
 *   sends no answer and no cancel until its next first message, whoever
 *   follows meanwhile; and neither is told without a reason;
 * - (I3) one follower is told no request twice, no settlement twice, none of
 *   what it was not given, and no assignment twice in a row as it was;
 * - (I4) nothing is told lost that the cockpit has open at that moment;
 * - (I5) at rest, what each follower of a connected tab holds open is what the
 *   cockpit has open for its owner, and a tab is connected while its browser
 *   is its owner's;
 * - (I6) at rest, a tab one of whose own requests left since its browser's
 *   last change, and was told who is signed in, is as that says: ended by
 *   another, with no socket and told so when it is nobody; and a tab shown or
 *   given the focus since then, and not hidden after, made such a request;
 * - (I7) a tab never has two questions on their way, the request that asks
 *   why a socket failed not counted; and once nobody follows, or it is
 *   another's, it has no listener left and no timer but a call's own.
 *
 * At rest is once every lookup was answered and 31 s passed with nothing
 * done. What it tries is said in `test/support/generated-tests.ts`. A failure
 * prints the shrunk sequence and the command that replays it.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import fc from 'fast-check';
import { afterEach, describe, it, vi } from 'vitest';
import type { ChannelAssignment, ChannelRequest, ChannelSettled } from '../../src/client/index.ts';
import { createHostedCockpitClient, isCockpitError } from '../../src/client/index.ts';
import { WIRE_SUBPROTOCOL } from '../../src/shared/wire.ts';
import { QUEST } from '../support/channel-client.ts';
import type { InMemoryExchange } from '../support/channel-in-memory.ts';
import { checkGenerated, GENERATED_TESTS, runOf, timeoutOf } from '../support/generated-tests.ts';
import { type HostedPage, SITE } from '../support/hosted-pages.ts';
import { ANN, BOB } from '../support/hosted-users.ts';
import {
  beginHostedWorlds,
  endHostedWorlds,
  failing,
  type HostedAgent,
  type HostedExchange,
  type HostedWorld,
  hostedWorld,
  isHeld,
  settle as settleIn,
} from '../support/hosted-world.ts';
import { type ShownTargets, shownTargets } from '../support/shown-page.ts';

/** Enough turns for any message to cross a page's connection, and no more. */
const TURNS = 4;
const settle = (): Promise<void> => settleIn(TURNS);

const USERS = [ANN, BOB] as const;
type User = (typeof USERS)[number];
/** Who a browser's lookup finds. */
type Who = User | 'nobody';
/** What names a user's things, in their keys and their inputs: found in no other text. */
const TAGS: Readonly<Record<User, string>> = { [ANN]: 'anns-', [BOB]: 'bobs-' };
const keyOf = (user: User): string => `${TAGS[user]}agent`;

/** The browser each tab is in. */
const BROWSER_OF_TAB = [0, 0, 1] as const;
const MOST_FOLLOWERS = 3;
/** How long nothing is done before a tab is as it stays: over every wait of the client's. */
const REST_MS = 31_000;
/** How long a sequence may be: enough for each break it was tried on, in half the time of the default. */
const MOST_COMMANDS = 50;

/** When a tab whose connection dropped tries again. */
const FIRST_RETRY_MS = 500;

/** What a browser's lookups do. */
type Lookups = 'fine' | 'slow' | 'failing';

/** A browser: one cookie for all its tabs, of whoever signed in last. */
class Browser {
  readonly #world: HostedWorld;
  #cookie: string;
  who: Who;
  lookups: Lookups = 'fine';
  /** How often who is signed in changed. */
  changes = 0;
  readonly #held: (() => void)[] = [];

  constructor(world: HostedWorld, who: Who) {
    this.#world = world;
    this.who = who;
    this.#cookie = this.#newCookie();
  }

  get cookie(): string {
    return this.#cookie;
  }

  /** Someone signs in, or out: with a new cookie, or by what the app knows of the one it has. */
  signs(who: Who, withANewCookie: boolean): void {
    if (who === this.who) return;
    this.who = who;
    this.changes += 1;
    if (withANewCookie) this.#cookie = this.#newCookie();
  }

  /** Answers every lookup that waits. */
  answers(): void {
    for (const answer of this.#held.splice(0)) answer();
  }

  #newCookie(): string {
    const cookie = this.#world.cookie();
    // One the browser has no more still says who it was of.
    let last = this.who;
    this.#world.signs(cookie, () => {
      if (this.#cookie === cookie) last = this.who;
      const found = last === 'nobody' ? undefined : last;
      if (this.lookups === 'failing') return failing()();
      if (this.lookups === 'fine') return found;
      return new Promise((resolve) => this.#held.push(() => resolve(found)));
    });
    return cookie;
  }
}

/** A request of a tab's, or a handshake: who it left as, and when. */
interface Left {
  readonly who: Who;
  readonly change: number;
  readonly following: number;
}

/** A `fetch` of a tab's, on its way. */
interface Fetched extends Left {
  readonly kind: 'question' | 'explaining' | 'call';
  readonly exchange: InMemoryExchange;
  readonly resolve: (response: Response) => void;
  over: boolean;
}

/** What a follower of a tab's was told, as far as it is held to. */
interface Follower {
  readonly requests: Map<string, 'open' | 'settled'>;
  readonly assignments: Map<string, ChannelAssignment>;
  readonly stop: () => void;
}

const isOver = ({ state }: ChannelAssignment): boolean => state !== 'queued' && state !== 'taken';

/** The tab whose code runs. */
const running = new AsyncLocalStorage<Tab>();

function here(): Tab {
  const tab = running.getStore();
  if (tab === undefined) throw new Error('No page runs here.');
  return tab;
}

/** One tab: a page of its own, its client, and all that came of it. */
class Tab {
  readonly name: string;
  readonly #world: World;
  readonly browser: Browser;
  readonly targets: ShownTargets = shownTargets();
  readonly #client: ReturnType<typeof createHostedCockpitClient<typeof QUEST>>;
  readonly followers: Follower[] = [];
  readonly fetches: Fetched[] = [];
  readonly sockets: TabSocket[] = [];
  readonly timers = new Set<unknown>();
  /** Counts the times it began to follow. */
  following = 0;
  owner: User | undefined;
  state: 'fine' | 'refused' | 'ended' = 'fine';
  /** What is given to the page at this moment, when it says who is signed in. */
  #giving: Who | undefined;
  #joins = false;
  /** Sockets that failed, whose reason was not asked for yet. */
  #toExplain = 0;
  /** The calls of the page's not settled. */
  calls = 0;
  /** The last of its requests that was told who is signed in. */
  #told: Left | undefined;
  /** The change of its browser's after which it was last told `no-user`. */
  #refusedAt: number | undefined;
  /** The change of its browser's at which it was last shown or focused, unless it was hidden or left since. */
  #lookedAt: number | undefined;
  /** The ids its followers were given, to answer and to cancel. */
  readonly #known: string[] = [];

  constructor(world: World, browser: Browser, name: string) {
    this.#world = world;
    this.browser = browser;
    this.name = name;
    this.#client = this.run(() => createHostedCockpitClient({ baseUrl: '/', channel: QUEST }));
    this.#client.on('error', (error) => this.#hears(error));
  }

  run<Result>(does: () => Result): Result {
    return running.run(this, does);
  }

  broke(what: string): void {
    this.#world.broken.push(`${this.name}: ${what}`);
  }

  /** The socket of now, when the page follows by it. */
  get connected(): TabSocket | undefined {
    return this.sockets.find(({ isFollowed }) => isFollowed);
  }

  #left(): Left {
    const { who, changes } = this.browser;
    return { who, change: changes, following: this.following };
  }

  /** Something that says who is signed in is given to the page: until it is read, that is why it is told what it is. */
  #gives(left: Left, gives: () => void | Promise<void>): void | Promise<void> {
    const before = this.#giving;
    this.#giving = left.who;
    if (left.following === this.following) this.#told = left;
    const over = () => {
      this.#giving = before;
    };
    const given = gives();
    if (given !== undefined) return given.then(over);
    over();
  }

  #hears(error: unknown): void {
    this.#checkText(error instanceof Error ? error.message : String(error));
    if (!isCockpitError(error, 'no-user')) {
      if (this.state === 'ended') this.broke('I2: told of a failure once it was another’s');
      return;
    }
    this.#refusedAt = this.browser.changes;
    if (this.state === 'ended') {
      if (!this.#joins) this.broke('I2: told once more that it is another’s');
      return;
    }
    const giving = this.#giving;
    if (giving === 'nobody') this.state = 'refused';
    else if (giving !== undefined && this.owner !== undefined && giving !== this.owner) {
      this.state = 'ended';
    } else this.broke('I2: told `no-user` with no reason');
  }

  // The followers.

  joins(): void {
    if (this.followers.length >= MOST_FOLLOWERS) return;
    if (this.followers.length === 0) this.following += 1;
    const stops: (() => void)[] = [];
    const follower: Follower = {
      requests: new Map(),
      assignments: new Map(),
      stop: () => {
        for (const stop of stops) stop();
      },
    };
    this.followers.push(follower);
    this.#joins = true;
    this.run(() => {
      const { channel } = this.#client;
      stops.push(
        channel.follow(
          'ask',
          (request) => this.#isAsked(follower, request),
          (settled) => this.#isSettled(follower, settled),
        ),
        channel.followAssignments('check', (work) => this.#isAssigned(follower, work)),
        channel.followPresence((presence) => this.#checkRecord(presence)),
      );
    });
    this.#joins = false;
  }

  leaves(at: number): void {
    const [follower] = this.followers.splice(at % Math.max(1, this.followers.length), 1);
    if (this.followers.length === 0) this.#lookedAt = undefined;
    if (follower !== undefined) this.run(follower.stop);
  }

  #isAsked(follower: Follower, request: ChannelRequest): void {
    this.#checkRecord(request);
    this.#known.push(request.id);
    if (follower.requests.has(request.id)) this.broke(`I3: ${request.id} was told twice`);
    follower.requests.set(request.id, 'open');
  }

  #isSettled(follower: Follower, settled: ChannelSettled): void {
    this.#checkRecord(settled);
    const was = follower.requests.get(settled.id);
    if (was !== 'open') this.broke(`I3: ${settled.id}, settled, was ${was ?? 'not given'}`);
    follower.requests.set(settled.id, 'settled');
    if (settled.by === 'lost') this.#checkLost(settled.id);
  }

  #isAssigned(follower: Follower, work: ChannelAssignment): void {
    this.#checkRecord(work);
    this.#known.push(work.id);
    const was = follower.assignments.get(work.id);
    if (was === undefined && isOver(work)) this.broke(`I3: ${work.id}, over, was not given`);
    if (was !== undefined && isOver(was)) this.broke(`I3: ${work.id} was told once it was over`);
    if (isDeepStrictEqual(was, work)) this.broke(`I3: ${work.id} was told twice as it was`);
    follower.assignments.set(work.id, work);
    if (work.state === 'lost') this.#checkLost(work.id);
  }

  #checkLost(id: string): void {
    const { requests, assignments } = this.#world.openOf(this.owner as User);
    if (requests.includes(id) || assignments.some((open) => open.id === id)) {
      this.broke(`I4: ${id} was told lost, and is open`);
    }
  }

  #checkRecord(record: { readonly id?: string; readonly connection?: string }): void {
    if (this.state !== 'fine') this.broke(`I2: given a record once ${this.state}`);
    this.#checkText(JSON.stringify(record));
    const { id, connection } = record;
    this.#world.toldTo.push({
      tab: this,
      ids: [id, connection].filter((each) => each !== undefined),
    });
  }

  #checkText(text: string): void {
    const [isAnns, isBobs] = USERS.map((user) => text.includes(TAGS[user]));
    if (isAnns ? isBobs || this.owner !== ANN : isBobs && this.owner !== BOB) {
      this.broke(`I1: told of another's: ${text}`);
    }
  }

  // The page's window, and what the person does.

  shows(): void {
    this.#lookedAt = this.browser.changes;
    this.run(this.targets.page.shows);
  }

  hides(): void {
    this.#lookedAt = undefined;
    this.run(this.targets.page.hides);
  }

  /** A hidden tab has no focus to get. */
  focuses(): void {
    if (!this.targets.page.isShown) return;
    this.#lookedAt = this.browser.changes;
    this.run(this.targets.page.focuses);
  }

  cut(): void {
    this.sockets.at(-1)?.cut();
  }

  /** The person answers or cancels one of what the page was given. */
  sends(what: 'respond' | 'cancel', at: number): void {
    const id = this.#known[at % Math.max(1, this.#known.length)];
    if (id === undefined) return;
    this.calls += 1;
    const over = () => {
      this.calls -= 1;
    };
    const { channel } = this.#client;
    this.run(() =>
      what === 'respond' ? channel.respond(id, { answer: 'Green.' }) : channel.cancel(id),
    ).then(over, (error: unknown) => {
      over();
      this.#checkText(String(error));
      if (!isCockpitError(error)) this.broke(`a call rejected with ${String(error)}`);
    });
  }

  // The network, as the client meets it.

  requests(url: string | URL, init: RequestInit = {}): Promise<Response> {
    const { pathname, search } = new URL(url, SITE);
    const method = init.method ?? 'GET';
    const isExplaining = method === 'GET' && this.#toExplain > 0;
    if (isExplaining) this.#toExplain -= 1;
    const kind = method === 'POST' ? 'call' : isExplaining ? 'explaining' : 'question';
    if (this.state === 'ended') this.broke(`I2: sent a ${kind} once it was another’s`);
    if (this.state === 'refused' && kind === 'call') this.broke('I2: sent a call once refused');
    if (kind === 'question' && this.fetches.some((other) => other.kind === 'question')) {
      this.broke('I7: asked while a question was on its way');
    }
    const body = init.body === undefined ? undefined : (JSON.parse(String(init.body)) as unknown);
    const { cookie } = this.browser;
    const exchange = running.exit(() =>
      this.#world.hosted.post(null, `${pathname}${search}`, body, { method, cookie }),
    );
    return new Promise((resolve, reject) => {
      const fetched: Fetched = { ...this.#left(), kind, exchange, resolve, over: false };
      this.fetches.push(fetched);
      init.signal?.addEventListener('abort', () => {
        if (fetched.over) return;
        this.#isOver(fetched);
        running.exit(() => exchange.close());
        reject(init.signal?.reason);
      });
    });
  }

  #isOver(fetched: Fetched): void {
    fetched.over = true;
    this.fetches.splice(this.fetches.indexOf(fetched), 1);
  }

  opensASocket(path: string): HostedPage {
    if (this.state === 'ended') this.broke('I2: opened a socket once it was another’s');
    const { cookie } = this.browser;
    return running.exit(() => this.#world.hosted.opens(null, { cookie, path }));
  }

  /** Gives the page what came for it, one thing after another. @returns Whether anything had. */
  async arrives(): Promise<boolean> {
    let some = false;
    for (const fetched of [...this.fetches]) {
      const { exchange, resolve } = fetched;
      if (fetched.over || !exchange.ended) continue;
      some = true;
      this.#isOver(fetched);
      const { status = 0, headers, body } = exchange;
      const text = body === undefined ? null : JSON.stringify(body);
      const answers = () => this.run(() => resolve(new Response(text, { status, headers })));
      const tells = fetched.kind !== 'call' && (status === 426 || status === 401);
      if (!tells) answers();
      else
        await this.#gives(fetched, () => {
          answers();
          // The page reads it in the turns of its own promises.
          return settle();
        });
    }
    for (const socket of this.sockets) some = socket.arrives() || some;
    return some;
  }

  /** A first message comes on a socket that left as its request says. */
  takesFirst(left: Left, gives: () => void): void {
    const { who } = left;
    if (who === 'nobody') {
      this.broke('I6: a socket opened for nobody');
      return;
    }
    this.owner ??= who;
    if (this.state === 'refused' && who === this.owner) this.state = 'fine';
    this.#gives(left, gives);
  }

  leavesAs(): Left {
    return this.#left();
  }

  failedToOpen(): void {
    if (this.followers.length > 0 && this.state !== 'ended') this.#toExplain += 1;
  }

  // What always holds.

  check(): void {
    if (this.followers.length > 0 && this.state !== 'ended') return;
    const { listeners } = this.targets.page;
    if (listeners > 0) this.broke(`I7: ${listeners} listeners are left`);
    // One that waits to be made again waits by a timer of its own.
    const calls = this.state === 'fine' ? this.calls : 0;
    if (this.timers.size > calls) this.broke(`I7: ${this.timers.size} timers are left`);
    if (this.sockets.some(({ isFollowed }) => isFollowed)) this.broke('I7: a socket is left open');
  }

  checkAtRest(): void {
    if (this.followers.length === 0 || this.state === 'ended') return;
    const { who, changes } = this.browser;
    const { connected } = this;
    if (this.owner !== undefined && this.#told?.change === changes) {
      if (who === 'nobody') {
        if (this.#refusedAt !== changes) this.broke('I6: not told that nobody is signed in');
        if (connected !== undefined) this.broke('I6: connected, with nobody signed in');
      } else if (who !== this.owner) this.broke('I6: not ended, its browser another’s');
    }
    if (this.owner !== undefined && this.#lookedAt === changes && this.#told?.change !== changes) {
      this.broke('I6: looked at since its browser changed, and nothing was asked');
    }
    if (connected === undefined) {
      if (who !== 'nobody') this.broke('I5: not connected, someone signed in');
      return;
    }
    if (this.state === 'refused') this.broke('I6: connected, and refused');
    const { requests, assignments } = this.#world.openOf(this.owner as User);
    for (const follower of this.followers) {
      const held = [...follower.requests].filter(([, is]) => is === 'open').map(([id]) => id);
      if (!isDeepStrictEqual(held.sort(), [...requests].sort())) {
        this.broke(`I5: holds the requests ${held}, open are ${requests}`);
      }
      const works = [...follower.assignments.values()].filter((work) => !isOver(work));
      if (!isDeepStrictEqual(works.sort(byId), [...assignments].sort(byId))) {
        this.broke(`I5: holds ${JSON.stringify(works)}, open are ${JSON.stringify(assignments)}`);
      }
    }
  }

  isSettled(): boolean {
    return this.followers.length === 0 || this.state !== 'fine' || this.connected !== undefined;
  }
}

const byId = (one: { readonly id: string }, two: { readonly id: string }): number =>
  one.id < two.id ? -1 : 1;

/** The browser's `WebSocket`, over a page of the hosted world's. */
class TabSocket extends EventTarget {
  readonly #tab = here();
  readonly #page: HostedPage;
  readonly #left = this.#tab.leavesAs();
  #isOpen = false;
  #isClosed = false;
  #closedByPage = false;
  #hadFirst = false;

  constructor(url: string | URL, protocols: string | string[] = []) {
    super();
    const { protocol, pathname, search } = new URL(url);
    if (protocol !== 'wss:' || ![protocols].flat().includes(WIRE_SUBPROTOCOL)) {
      throw new Error(`No socket of the cockpit's: ${String(url)}`);
    }
    this.#page = this.#tab.opensASocket(`${pathname}${search}`);
    this.#page.onMessage = (message) => {
      this.#opens();
      // A browser gives a page nothing of a socket it is closing.
      if (this.#closedByPage || this.#isClosed) return;
      const data = JSON.stringify(message);
      const gives = () => void this.dispatchEvent(new MessageEvent('message', { data }));
      this.#tab.run(() => {
        if (message.type !== 'channel') return gives();
        this.#hadFirst = true;
        this.#tab.takesFirst(this.#left, gives);
      });
    };
    this.#tab.sockets.push(this);
  }

  /** Whether the page is given its messages: open, its first one read, and not closed by it. */
  get isFollowed(): boolean {
    return this.#hadFirst && !this.#closedByPage && !this.#isClosed;
  }

  get readyState(): number {
    if (this.#isClosed) return WebSocket.CLOSED;
    if (this.#closedByPage) return WebSocket.CLOSING;
    return this.#isOpen ? WebSocket.OPEN : WebSocket.CONNECTING;
  }

  close(): void {
    if (this.#closedByPage || this.#isClosed) return;
    this.#closedByPage = true;
    running.exit(() => this.#page.leaves('closed'));
  }

  cut(): void {
    if (!this.#isClosed) this.#page.leaves('reset');
  }

  #opens(): void {
    if (this.#isOpen || this.#closedByPage) return;
    this.#isOpen = true;
    this.#tab.run(() => this.dispatchEvent(new Event('open')));
  }

  /** Tells the page that it is closed, once it is. @returns Whether it did. */
  arrives(): boolean {
    const { closed } = this.#page;
    if (closed === undefined || this.#isClosed) return false;
    this.#isClosed = true;
    if (!this.#isOpen && !this.#closedByPage) this.#tab.failedToOpen();
    this.#tab.run(() => {
      if (!this.#isOpen) this.dispatchEvent(new Event('error'));
      this.dispatchEvent(Object.assign(new Event('close'), { code: closed }));
    });
    return true;
  }
}

/** The globals of a page, each the one of the tab whose code runs. */
function stubPages(): void {
  const { setTimeout: later, clearTimeout: never } = globalThis;
  const listens = (of: 'document' | 'window') => ({
    addEventListener: (...given: Parameters<EventTarget['addEventListener']>) =>
      here().targets[of].addEventListener(...given),
    removeEventListener: (...given: Parameters<EventTarget['removeEventListener']>) =>
      here().targets[of].removeEventListener(...given),
  });
  const document = Object.defineProperties(listens('document'), {
    visibilityState: { get: () => here().targets.document.visibilityState },
    hidden: { get: () => !here().targets.page.isShown },
  });
  const stubs = {
    location: { href: `${SITE}/` },
    window: listens('window'),
    ...listens('window'),
    document,
    fetch: (url: string | URL, init?: RequestInit) => here().requests(url, init),
    WebSocket: TabSocket,
    setTimeout(does: (...given: unknown[]) => void, ms?: number, ...given: unknown[]) {
      const tab = running.getStore();
      if (tab === undefined) return later(does, ms, ...given);
      const timer = later(() => {
        tab.timers.delete(timer);
        tab.run(() => does(...given));
      }, ms);
      tab.timers.add(timer);
      return timer;
    },
    clearTimeout(timer: ReturnType<typeof setTimeout>) {
      running.getStore()?.timers.delete(timer);
      never(timer);
    },
  };
  for (const [name, stub] of Object.entries(stubs)) vi.stubGlobal(name, stub);
}
Object.assign(TabSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });

/** The cockpit, its users' agents, the browsers and their tabs. */
class World {
  readonly hosted = hostedWorld();
  readonly broken: string[] = [];
  /** What the tabs were told, by its ids, until whose they are is looked at. */
  readonly toldTo: { readonly tab: Tab; readonly ids: readonly string[] }[] = [];
  readonly #browsers: readonly Browser[];
  readonly #tabs: readonly Tab[];
  readonly #agents = new Map<User, HostedAgent>();
  readonly #asks = new Map<User, HostedExchange[]>();
  #texts = 0;

  constructor() {
    this.#browsers = USERS.map((user) => new Browser(this.hosted, user));
    this.#tabs = BROWSER_OF_TAB.map(
      (browser, at) => new Tab(this, this.#browsers[browser] as Browser, `tab ${at}`),
    );
  }

  tab(at: number): Tab {
    return this.#tabs[at] as Tab;
  }

  browser(at: number): Browser {
    return this.#browsers[at] as Browser;
  }

  /** What the cockpit has open for a user: a follower that joins is given just that. */
  openOf(user: User): { requests: string[]; assignments: ChannelAssignment[] } {
    const requests: string[] = [];
    const assignments: ChannelAssignment[] = [];
    const isTheirs = ({ target }: { readonly target?: unknown }) =>
      (target as { readonly user: string }).user === user;
    const { channel } = this.hosted.cockpit;
    running.exit(() => {
      const stops = [
        channel.follow('ask', (each) => void (isTheirs(each) && requests.push(each.id))),
        channel.followAssignments('check', (each) => {
          const { key } = each.target;
          if (isTheirs(each)) assignments.push({ ...each, target: { key } } as ChannelAssignment);
        }),
      ];
      for (const stop of stops) stop();
    });
    return { requests, assignments };
  }

  // What happens.

  async step(does: () => unknown): Promise<void> {
    await does();
    await this.#flows();
    this.#check();
  }

  async pass(ms: number): Promise<void> {
    let isOver = false;
    setTimeout(() => {
      isOver = true;
    }, ms);
    while (!isOver) {
      await vi.advanceTimersToNextTimerAsync();
      await this.#flows();
    }
  }

  async rests(): Promise<void> {
    for (const browser of this.#browsers) {
      browser.lookups = 'fine';
      browser.answers();
    }
    await this.#flows();
    await this.pass(REST_MS);
    // A socket closed by a beat of just now is on its way back.
    if (!this.#tabs.every((tab) => tab.isSettled())) await this.pass(REST_MS);
    this.#check();
    for (const tab of this.#tabs) tab.checkAtRest();
    this.#check();
  }

  async ends(): Promise<void> {
    await this.step(() => this.rests());
    await this.step(() => {
      for (const tab of this.#tabs) while (tab.followers.length > 0) tab.leaves(0);
    });
  }

  /** Lets all that waits on no time happen. */
  async #flows(): Promise<void> {
    let arrived = true;
    while (arrived) {
      await settle();
      arrived = false;
      for (const tab of this.#tabs) arrived = (await tab.arrives()) || arrived;
    }
  }

  #check(): void {
    const owners = new Map<string, string>();
    for (const { record } of this.hosted.told) {
      const { id, connection, target } = record as typeof record & {
        readonly id?: string;
        readonly connection?: string;
      };
      for (const each of [id, connection]) if (each !== undefined) owners.set(each, target.user);
    }
    for (const { tab, ids } of this.toldTo.splice(0)) {
      for (const id of ids) {
        const user = owners.get(id);
        if (user !== tab.owner) tab.broke(`I1: told of ${id}, which is ${user ?? 'nobody'}’s`);
      }
    }
    for (const tab of this.#tabs) tab.check();
    if (this.broken.length > 0) throw new Error(this.broken.join('\n'));
  }

  /**
   * Someone else signs in, and a tab of that browser is given the focus, all
   * while the tab connects again: whom its handshake left as is no more.
   */
  async crosses(at: number, who: Who): Promise<void> {
    const tab = this.tab(at);
    const { browser } = tab;
    const { lookups } = browser;
    tab.cut();
    await this.#flows();
    browser.lookups = 'slow';
    await this.pass(FIRST_RETRY_MS);
    browser.signs(who, true);
    tab.focuses();
    await this.#flows();
    browser.lookups = lookups;
    browser.answers();
  }

  // The agents, and the app.

  async #agent(user: User): Promise<HostedAgent> {
    const known = this.#agents.get(user);
    if (known !== undefined) return known;
    const agent = await this.hosted.connected(user, keyOf(user));
    this.#agents.set(user, agent);
    return agent;
  }

  /** A text of a user's, never the same. */
  #text(user: User): string {
    this.#texts += 1;
    return `${TAGS[user]}text ${this.#texts}`;
  }

  async asks(user: User): Promise<void> {
    const agent = await this.#agent(user);
    const call = await agent.call('ask', { question: this.#text(user) });
    this.#asks.set(user, [...(this.#asks.get(user) ?? []), call]);
  }

  /** The agent cancels one of its questions. */
  async cancels(user: User, at: number): Promise<void> {
    const open = (this.#asks.get(user) ?? []).filter(isHeld);
    const call = open[at % Math.max(1, open.length)];
    if (call !== undefined) await (await this.#agent(user)).cancel(call.rpcId);
  }

  async waits(user: User): Promise<void> {
    await (await this.#agent(user)).wait();
  }

  async returns(user: User): Promise<void> {
    const work = this.openOf(user).assignments.find(({ state }) => state === 'taken');
    if (work !== undefined) await (await this.#agent(user)).returns(work.id);
  }

  /** The agent begins anew, as one restarted: what it held is another connection's. */
  async restarts(user: User): Promise<void> {
    await (await this.#agent(user)).initialize();
  }

  async assigns(user: User): Promise<void> {
    await this.hosted.assign(user, keyOf(user), this.#text(user)).catch((error: unknown) => {
      if (!isCockpitError(error)) throw error;
    });
  }

  async revokes(user: User): Promise<void> {
    await this.hosted.cockpit.revoke(user);
    this.#agents.delete(user);
  }
}

type Command = fc.AsyncCommand<object, World>;

/** A command: what it does to the world, and how a shrunk sequence prints it. */
const command = (title: string, does: (world: World) => unknown): Command => ({
  check: () => true,
  run: (_model, world) => world.step(() => does(world)),
  toString: () => title,
});

const at = fc.nat({ max: 5 });
const tab = fc.constantFrom(0, 1, 2);
const user = fc.constantFrom(...USERS);
const browser = fc.constantFrom(0, 1);

const weighted = (weight: number, arbitrary: fc.Arbitrary<Command>) => ({ weight, arbitrary });

/** A command of one tab's. */
const ofTab = (weight: number, title: string, does: (tab: Tab) => unknown) =>
  weighted(
    weight,
    tab.map((at) => command(`${title}(tab ${at})`, (world) => does(world.tab(at)))),
  );

/** A command of one user's agent, or of the app for it. */
const ofUser = (
  weight: number,
  title: 'asks' | 'waits' | 'returns' | 'restarts' | 'assigns' | 'revokes',
) =>
  weighted(
    weight,
    user.map((user) => command(`${title}(${user})`, (world) => world[title](user))),
  );

const TIMES = [500, 1000, 1000, 10_000, 15_000, 40_000];

/** Every command: a feature that adds an event of a hosted page's adds its command here. */
const COMMANDS: readonly fc.WeightedArbitrary<Command>[] = [
  weighted(
    5,
    fc
      .record({
        browser,
        who: fc.constantFrom<Who>(ANN, BOB, ANN, BOB, 'nobody'),
        withANewCookie: fc.boolean(),
      })
      .map(({ browser, who, withANewCookie }) =>
        command(`signs(browser ${browser}, ${who}, ${withANewCookie})`, (world) =>
          world.browser(browser).signs(who, withANewCookie),
        ),
      ),
  ),
  weighted(
    2,
    fc
      .record({ browser, lookups: fc.constantFrom<Lookups>('fine', 'slow', 'failing') })
      .map(({ browser, lookups }) =>
        command(`lookups(browser ${browser}, ${lookups})`, (world) => {
          world.browser(browser).lookups = lookups;
        }),
      ),
  ),
  weighted(
    2,
    browser.map((browser) =>
      command(`answers(browser ${browser})`, (world) => world.browser(browser).answers()),
    ),
  ),
  weighted(
    2,
    fc
      .record({ tab, who: fc.constantFrom<Who>(ANN, BOB, 'nobody') })
      .map(({ tab, who }) =>
        command(`crosses(tab ${tab}, ${who})`, (world) => world.crosses(tab, who)),
      ),
  ),
  ofTab(3, 'joins', (tab) => tab.joins()),
  weighted(
    2,
    fc
      .record({ tab, at })
      .map(({ tab, at }) =>
        command(`leaves(tab ${tab}, ${at})`, (world) => world.tab(tab).leaves(at)),
      ),
  ),
  ofTab(2, 'shows', (tab) => tab.shows()),
  ofTab(1, 'hides', (tab) => tab.hides()),
  ofTab(4, 'focuses', (tab) => tab.focuses()),
  ofTab(4, 'cut', (tab) => tab.cut()),
  weighted(
    3,
    fc
      .record({ tab, what: fc.constantFrom<'respond' | 'cancel'>('respond', 'cancel'), at })
      .map(({ tab, what, at }) =>
        command(`sends(tab ${tab}, ${what}, ${at})`, (world) => world.tab(tab).sends(what, at)),
      ),
  ),
  ofUser(4, 'asks'),
  weighted(
    2,
    fc
      .record({ user, at })
      .map(({ user, at }) =>
        command(`cancels(${user}, ${at})`, (world) => world.cancels(user, at)),
      ),
  ),
  ofUser(3, 'waits'),
  ofUser(2, 'returns'),
  ofUser(1, 'restarts'),
  ofUser(3, 'assigns'),
  ofUser(1, 'revokes'),
  weighted(
    6,
    fc.constantFrom(...TIMES).map((ms) => command(`pass(${ms})`, (world) => world.pass(ms))),
  ),
  weighted(1, fc.constant(command('rests()', (world) => world.rests()))),
];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the pages of a hosted cockpit, whatever the order of what happens to them', () => {
  it(
    'are given their owner’s records alone (I1), say nothing once refused or another’s (I2), are told each thing once (I3), nothing lost that is open (I4), and hold in the end what is open (I5), whoever signed in (I6), leaving nothing behind (I7)',
    async () => {
      const { replayPath } = runOf(GENERATED_TESTS.hostedPages);
      await checkGenerated(
        GENERATED_TESTS.hostedPages,
        fc.asyncProperty(
          fc.commands([fc.oneof(...COMMANDS)], {
            maxCommands: MOST_COMMANDS,
            size: 'medium',
            ...(replayPath === undefined ? {} : { replayPath }),
          }),
          async (commands) => {
            beginHostedWorlds();
            stubPages();
            let failure: unknown;
            try {
              const world = new World();
              await world.step(() => {
                for (const at of [0, 1, 2]) world.tab(at).joins();
              });
              await fc.asyncModelRun(() => ({ model: {}, real: world }), commands);
              await world.ends();
            } catch (error) {
              failure = error;
            }
            vi.unstubAllGlobals();
            // The rule broken says more than what the search at the end then finds too.
            await endHostedWorlds().catch((error: unknown) => {
              failure ??= error;
            });
            if (failure !== undefined) throw failure;
          },
        ),
      );
    },
    timeoutOf(GENERATED_TESTS.hostedPages),
  );
});
