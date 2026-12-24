/**
 * A hosted cockpit, whatever the order of what happens to it: a generated
 * test of the real endpoint with its users, tokens and sessions, its
 * requests made in memory, on fake timers. Two users, one of them with two
 * tokens, two keys, five sessions at most, small bounds, a line of two, a
 * grace of a second, a silence limit over three of the times an assignment
 * is held before it is given again. Two browsers of the one user and one of
 * the other, each signed in as either, as nobody, or as its lookup finds,
 * open five pages at most.
 *
 * After every command it holds, from what the followers were told, what each
 * call was answered and the clock, never from a second copy of the ranks or
 * of the machine:
 *
 * - (H1) the open assignments of a place are those of the connection its
 *   last presence names, and a waiting call is held there for it alone: one,
 *   or two while one stands by;
 * - (H2) an assignment is told queued, then taken, then settled once; taken
 *   again only with another connection of the same agent; told and given no
 *   more once settled;
 * - (H3) no assignment is given to two agents; the same one is given it
 *   again only with the note, 2 s at the soonest after the call that began
 *   to wait for it, and 90 s each later time;
 * - (H4) at a place, assignments are taken in the order they were assigned,
 *   and those in line have the places 1 to n;
 * - (H5) nothing of the app's is written to a call open before it was due but
 *   after its token was asked about and its agent answered, both since then;
 * - (H6) an agent loses its place for a reason of its own, or to one that
 *   began to wait later;
 * - (H7) every held call that ended has its reason in what the test did;
 * - (H8) one whose agent, known to answer, did not is over in its time;
 * - (H9) a cancellation whose token could not be judged ends the call it was
 *   made for, and no other;
 * - (H10) nothing begun before `revoke` resolved is told, written or served
 *   after, and a 401 goes to nobody else;
 * - (H11) `assign` answers by the presence read just before, and no bound is
 *   passed, or said to be reached when it is not: a request of a page's is
 *   among its user's until what it asked for is over, its browser gone or not;
 * - (H12) once the bounds have passed nothing is left open but what waits,
 *   once the agents let go and the pages are gone nothing at all, and no
 *   timer but the one that looks each hour for what is past its time; every
 *   promise has settled, no failure was reported but the test's own, and no
 *   secret shows;
 * - (H13) a page is sent what was told of the user its handshake was looked
 *   up as, each with its key alone for a target, and no user's id;
 * - (H14) what it was sent live is what was told of that user since, once
 *   each and in the order told: all of it while it is open or when the
 *   cockpit closed it, a first part of it when its connection was cut;
 * - (H15) those messages taken one after another make what a page that comes
 *   now is told first;
 * - (H16) a page ends for a reason, and in its time: in the step a lookup of
 *   it finds nobody or another, 80 s after it was last heard; it is asked
 *   about every 40 s;
 * - (H17) once `revoke` resolved, nothing of that user's begun before it is
 *   open or done, and "come again" goes to nobody else;
 * - (H18) an answer or a cancel of a page's settles a thing of its own user's
 *   or nothing: another's is unknown to it, whatever its state.
 *
 * Which of two requests let go by one command comes first is left to the
 * code. What it tries is said in `test/support/generated-tests.ts`: a fixed
 * seed, unless its variables name another. A failure prints the shrunk
 * sequence and the command that replays it.
 */

import { isDeepStrictEqual } from 'node:util';
import fc from 'fast-check';
import { afterEach, describe, it, vi } from 'vitest';
import { z } from 'zod';
import { notice } from '../../src/channel/index.ts';
import {
  type ChannelAssignment,
  type ChannelPresence,
  type HostedPlace,
  isCockpitError,
} from '../../src/hosted/index.ts';
import {
  CHANNEL_CANCEL_PATH,
  CHANNEL_RESPOND_PATH,
  type ChannelMessage,
} from '../../src/shared/wire.ts';
import { cancellation, type Gate, gate, QUEST, toolCall } from '../support/channel-client.ts';
import type { InMemoryExchange } from '../support/channel-in-memory.ts';
import { checkGenerated, GENERATED_TESTS, runOf, timeoutOf } from '../support/generated-tests.ts';
import { type HostedPage, pass as passByTimer } from '../support/hosted-pages.ts';
import { firstOf, type Lists, pageMessageOf, standingAfter } from '../support/hosted-users.ts';
import {
  beginHostedWorlds,
  endHostedWorlds,
  HOSTED,
  HOSTED_TEXT,
  type HostedAgent,
  type HostedExchange,
  type HostedWorld,
  hostedWorld,
  INITIALIZE,
  isHeld,
  PAGES,
  settle as settleIn,
  UNJUDGED_STATUS,
} from '../support/hosted-world.ts';

const LINE_LIMIT = 2;
const KEYS_PER_USER = 1;
const CALLS_PER_USER = 4;
const GRACE_MS = 1000;
const SILENCE_LIMIT_MS = 300_000;
const MOST_SESSIONS = 5;
/** How long after a ping an agent that answers late does. */
const LATE_MS = 20_000;
const SETTLED = ['done', 'failed', 'cancelled', 'lost'];
const MARK = 'claudecode/toolUseId';
const MOST_PAGES = 5;
/** Enough turns for any message to cross a page's connection, and no more: most of a sequence's time is theirs. */
const TURNS = 4;

const settle = (): Promise<void> => settleIn(TURNS);

const USERS = ['ann', 'bob'] as const;
type User = (typeof USERS)[number];
/** The tokens, each named by its user and its number. */
const TOKENS = ['ann-1', 'ann-2', 'bob-1'] as const;
type TokenName = (typeof TOKENS)[number];
const KEYS = ['k1', 'k2'] as const;
type Key = (typeof KEYS)[number];
const userOf = (token: TokenName): User => (token.startsWith('ann') ? 'ann' : 'bob');

/** The browsers, each named by who first signed in there. */
const BROWSERS = ['ann-a', 'ann-b', 'bob-a'] as const;
type BrowserName = (typeof BROWSERS)[number];
/** Who a lookup of a browser finds: a user, nobody, or a failure in place of either. */
type Found = User | 'nobody' | 'failed';

/** A moment: its place in the one order of all that was seen, and its time. */
interface Moment {
  readonly seq: number;
  readonly at: number;
  readonly step: number;
}

/** What `authenticate` does with a token from now on. */
type Judging = 'well' | 'fails' | 'slow' | 'nobody';

/** One call of the app's `authenticate`. */
interface Judged {
  readonly token: TokenName;
  readonly began: Moment;
  outcome: 'yes' | 'no' | 'failed' | undefined;
  ended: Moment | undefined;
  /** Whether the server asked by itself, for no request. */
  readonly own: boolean;
  /** Ends a slow one. */
  end: ((outcome: 'yes' | 'failed') => void) | undefined;
}

/** One call of the app's `browserUser`, for a request or a page. */
interface Looked {
  readonly began: Moment;
  found: Found | undefined;
  ended: Moment | undefined;
  /** Ends a slow one. */
  end: ((found: Found) => void) | undefined;
}

/** What a page of a browser's asks for, or the page itself. */
interface OfBrowser {
  readonly browser: BrowserName;
  readonly came: Moment;
  /** The lookups made for it: the first says whose it is. */
  readonly looked: Looked[];
  /** Whether its client let go of it. */
  left: boolean;
}

/** A page, from its handshake on. */
interface Page extends OfBrowser {
  readonly page: HostedPage;
  /** How many records its user's pages were to be told before it was joined. */
  joined: number;
  /** How many of its messages were looked at. */
  seen: number;
  /** Whether its end was looked at: nothing comes after. */
  over: boolean;
}

/** An answer or a cancel a page sends. */
interface Asked extends OfBrowser {
  readonly what: 'respond' | 'cancel';
  readonly thing: Thing;
  readonly exchange: InMemoryExchange;
  released: boolean;
  /** When its body was whole. */
  whole: Moment;
  /** Whether it was noted that the thing may be answered now. */
  noted: boolean;
  /** Whether its answer was looked at. */
  over: boolean;
}

/** A request of an agent's or an assignment, as a page may name it. */
interface Thing {
  readonly id: string;
  readonly user: User;
  readonly began: Moment;
  readonly settled: () => Moment | undefined;
}

/** A user revoked: when the app called, and when that was over. */
interface Revoked {
  readonly user: User;
  readonly called: Moment;
  readonly when: Moment;
}

/** A request that reached the server. */
interface Sent {
  readonly session: Session | undefined;
  readonly token: TokenName;
  readonly came: Moment;
  readonly exchange: HostedExchange;
  readonly bodyHeld: boolean;
  released: boolean;
  /** When its body was whole. */
  whole: Moment;
  judged: Judged | undefined;
  /** Whether its user was revoked while it was on its way or open. */
  revoked: Moment | undefined;
}

/**
 * Whether a request's body was given up on, and its connection is still there
 * to read so: a 408, or the 503 of one that might have brought a cancellation.
 * Any other refusal is over as it is given.
 */
const isGivenUpOn = ({ status, ended, destroyed }: HostedExchange): boolean =>
  (status === 408 || status === UNJUDGED_STATUS) && !ended && !destroyed;

/** A ping written on a call's stream, and the answers that reached the server. */
interface Pinged {
  readonly id: string | number;
  readonly sent: Moment;
  readonly answers: Sent[];
}

type Tool = 'next_assignment' | 'return_check' | 'fail_assignment' | 'say' | 'ask';

/** A call of an agent's that reached the server. */
interface Call {
  readonly session: Session;
  readonly tool: Tool;
  readonly rpcId: number;
  readonly mark: string;
  readonly sent: Sent;
  readonly pings: Pinged[];
  /** What the check of its input waits for. */
  readonly check: Gate | undefined;
  /** What its agent did to let it go. */
  letGo: boolean;
  /** When it was first seen served: its status 200. */
  served: Moment | undefined;
  answer:
    | { readonly written: Moment; readonly text: string; readonly isError: boolean }
    | undefined;
  /** When it was seen over. */
  over: Moment | undefined;
}

/** An agent: the sessions the server can know as one, and when its first waiting call was let past the bounds. */
interface Agent {
  readonly ranked: number;
}

/** A session begun. */
interface Session {
  readonly name: string;
  readonly token: TokenName;
  readonly user: User;
  readonly key: Key;
  readonly client: HostedAgent;
  /** Its connection, as the records name it. */
  readonly connection: string;
  readonly calls: Call[];
  habit: 'at-once' | 'late' | 'never';
  /** What waits for its line to be back; `undefined` while it is not cut. */
  outbox: (() => void)[] | undefined;
  agent: Agent | undefined;
  /** Whether the server ended it, as far as the test made it so. */
  ended: boolean;
}

/** An assignment, as the followers were told it. */
interface Work {
  readonly id: string;
  readonly place: string;
  readonly user: User;
  readonly assigned: Moment;
  readonly told: { readonly when: Moment; readonly record: ChannelAssignment & HostedPlace }[];
  readonly given: {
    readonly call: Call;
    readonly when: Moment;
    readonly note: string | undefined;
  }[];
}

/** A call as a command draws it. */
interface Drawn {
  readonly tool: Tool;
  readonly how?: 'whole' | 'bodyHeld' | 'checkHeld';
  /** Which assignment a result or a failure names. */
  readonly naming?: { readonly at: number; readonly last: boolean };
  /** The agent's own mark of the call; a new one when left out. */
  readonly mark?: string;
}

/** Who has each place, what each user has open and what each session is known by, before a step. */
interface Standing {
  readonly seq: number;
  readonly holders: ReadonlyMap<string, ChannelPresence>;
  readonly heldBy: ReadonlyMap<User, number>;
  readonly receivedOf: ReadonlyMap<User, number>;
  readonly marks: ReadonlyMap<Session, readonly string[]>;
}

/** Why a sequence broke one of the rules. */
class Breach extends Error {
  override readonly name = 'Breach';
}

function breach(rule: string, detail: unknown): never {
  throw new Breach(`${rule}: ${JSON.stringify(detail)}`);
}

const placeOf = (user: string, key: string): string => `${user}/${key}`;
const isTaken = ({ told }: Work): boolean => told.at(-1)?.record.state === 'taken';
const isQueued = ({ told }: Work): boolean => told.at(-1)?.record.state === 'queued';
const isSettled = ({ told }: Work): boolean => SETTLED.includes(told.at(-1)?.record.state ?? '');
const pick = <T>(of: readonly T[], at: number): T | undefined => of[at % Math.max(of.length, 1)];

/** Whether an earlier waiting call of the same session was over so, by the steps in which each was. */
const servedBeside = (call: Call, isSo: (step: number, its: number) => boolean): boolean =>
  call.session.calls.some(
    (other) =>
      other.tool === 'next_assignment' &&
      other.served !== undefined &&
      !wasRefused(other) &&
      other.sent.came.seq < call.sent.came.seq &&
      isSo(other.over?.step ?? Number.POSITIVE_INFINITY, call.over?.step ?? 0),
  );

/** Whether an answer to a ping reached the server while the ping was out, and was let in. */
const inTime = (ping: Pinged): boolean =>
  ping.answers.some(
    ({ came, exchange }) =>
      came.at <= ping.sent.at + HOSTED.pingWithinMs && exchange.status === 202,
  );
/**
 * Whether one was by a moment, beyond doubt: before its time was over, and to a
 * call still held. An answer to a ping of a call that is over may count, or not.
 */
const surelyInTime = (
  { over }: Call,
  ping: Pinged,
  isBefore: (letIn: Moment) => boolean,
): boolean =>
  ping.answers.some(
    ({ came, judged, exchange }) =>
      came.at < ping.sent.at + HOSTED.pingWithinMs &&
      exchange.status === 202 &&
      judged?.ended !== undefined &&
      isBefore(judged.ended) &&
      (over === undefined || judged.ended.step < over.step),
  );
/** Whether one may still be let in, or was. */
const maybeInTime = (ping: Pinged): boolean =>
  inTime(ping) ||
  ping.answers.some(
    ({ came, exchange }) =>
      came.at <= ping.sent.at + HOSTED.pingWithinMs && exchange.status === undefined,
  );

/** When a call was there to be served: its token judged, its body whole. */
const openedAt = ({ whole, judged }: Sent): number =>
  Math.max(whole.seq, judged?.ended?.seq ?? whole.seq);

/** The cockpit, its users' agents and all the test saw of them. */
class World {
  readonly hosted: HostedWorld;
  readonly sessions: Session[] = [];
  readonly #tokens = new Map<TokenName, string>();
  readonly #judging = new Map<TokenName, Judging>();
  readonly #judged: Judged[] = [];
  readonly #sent: Sent[] = [];
  readonly #works = new Map<string, Work>();
  readonly #presences = new Map<string, ChannelPresence & HostedPlace>();
  /** Each `ask` told opened and not settled, by its id, with its connection. */
  readonly #asked: {
    readonly id: string;
    readonly connection: string;
    readonly user: User;
    readonly began: Moment;
    settled: Moment | undefined;
  }[] = [];
  /** Each answer the app gave, by the connection whose request it is for. */
  readonly #responses: { readonly connection: string; readonly when: Moment }[] = [];
  readonly #promises: { readonly of: string; settled: boolean }[] = [];
  readonly #revocations: Revoked[] = [];
  readonly #cookies = new Map<BrowserName, string>();
  /** Who is signed in at each browser, and how a lookup of it goes. */
  readonly #signedIn = new Map<BrowserName, Found>();
  readonly #slowly = new Set<BrowserName>();
  /** All that came from a browser, in order: its place here is what its header names it by. */
  readonly #ofBrowsers: (Page | Asked)[] = [];
  readonly #pages: Page[] = [];
  readonly #pageAsked: Asked[] = [];
  /** What each user's pages are to be told, in the order the followers were. */
  readonly #toPages = new Map<User, { readonly when: Moment; readonly message: object }[]>(
    USERS.map((user) => [user, []]),
  );
  readonly #checks: Gate[] = [];
  /** Those a call is at. */
  readonly #checking = new Set<Gate>();
  /** What was seen wrong inside a sink or a stream, where a throw would be the cockpit's to catch. */
  readonly #breaches: Breach[] = [];
  #posting: Sent | undefined;
  /** The next lookup fails, whatever its token's state. */
  #failsOnce = false;
  #seq = 0;
  #step = 0;
  #count = 0;
  #armed: 'cancelAnother' | 'revoke' | undefined;
  /** Whether the app acted from inside a follower, or revoked a user, in this step. */
  #appActed = false;
  /** The assignments told taken again in this step, with the connections of both. */
  #passes: { readonly id: string; readonly from: string; readonly to: string }[] = [];

  constructor() {
    const checked = async ({ text }: { text: string }) => {
      const at = /^slow (\d+)$/.exec(text)?.[1];
      const held = this.#checks[Number(at)];
      if (held === undefined) return true;
      this.#checking.add(held);
      await held.wait();
      this.#checking.delete(held);
      return true;
    };
    this.hosted = hostedWorld({
      channel: {
        ...QUEST,
        say: notice({
          description: 'Say something to the person.',
          input: z.object({ text: z.string() }).refine(checked),
        }),
      } as unknown as typeof QUEST,
      assignments: { lineLimit: LINE_LIMIT, grace: '1s', silenceLimit: '300s' },
      limits: { keysPerUser: KEYS_PER_USER, callsPerUser: CALLS_PER_USER },
    });
    for (const token of TOKENS) {
      const text = this.hosted.token(userOf(token));
      this.#tokens.set(token, text);
      this.#judging.set(token, 'well');
      this.hosted.lookups(text, () => this.#judge(token));
    }
    for (const browser of BROWSERS) {
      const cookie = this.hosted.cookie();
      this.#cookies.set(browser, cookie);
      this.#signedIn.set(browser, browser.startsWith('ann') ? 'ann' : 'bob');
      this.hosted.signs(cookie, () => this.#look(browser));
    }
    this.hosted.onTold = (line, record) => {
      const user = record.target.user as User;
      const message = JSON.parse(JSON.stringify(pageMessageOf({ line, record }))) as object;
      this.#toPages.get(user)?.push({ when: this.#now(), message });
      this.#hear(record);
    };
  }

  #now(): Moment {
    this.#seq += 1;
    return { seq: this.#seq, at: Date.now(), step: this.#step };
  }

  // --- steps

  /** Runs one command to rest, then checks every rule. */
  async step(run: () => void | Promise<void>): Promise<void> {
    this.#step += 1;
    this.#appActed = false;
    this.#passes = [];
    const before = this.#standing();
    await run();
    await settle();
    this.#check(before);
  }

  /** Who has each place, and how much each user has open: read before a step. */
  #standing(): Standing {
    return {
      holders: new Map(this.#presences),
      heldBy: new Map(USERS.map((user) => [user, this.#heldOf(user).length])),
      receivedOf: new Map(USERS.map((user) => [user, this.#receiving(user)])),
      marks: new Map(this.sessions.map((session) => [session, this.#marksOf(session)])),
      seq: this.#seq,
    };
  }

  // --- the app's side

  #judge(token: TokenName): unknown {
    const judged: Judged = {
      token,
      began: this.#now(),
      own: this.#posting === undefined,
      outcome: undefined,
      ended: undefined,
      end: undefined,
    };
    this.#judged.push(judged);
    if (this.#posting !== undefined) this.#posting.judged = judged;
    const ends = (outcome: 'yes' | 'no' | 'failed') => {
      if (judged.outcome !== undefined) return;
      judged.outcome = outcome;
      judged.ended = this.#now();
      judged.end = undefined;
    };
    const failure = () => new Error('The database is away.');
    const judging = this.#failsOnce ? 'fails' : this.#judging.get(token);
    this.#failsOnce = false;
    if (judging === 'nobody') {
      ends('no');
      return undefined;
    }
    if (judging === 'fails') {
      ends('failed');
      throw failure();
    }
    if (judging === 'well') {
      ends('yes');
      return userOf(token);
    }
    return new Promise((resolve, reject) => {
      judged.end = (outcome) => {
        ends(outcome);
        if (outcome === 'yes') resolve(userOf(token));
        else reject(failure());
      };
      // The server waits no longer: from then on it failed, whatever comes.
      setTimeout(() => ends('failed'), HOSTED.lookupMs);
    });
  }

  lookups(token: TokenName, judging: Judging) {
    this.#judging.set(token, judging);
  }

  settleLookup(at: number, outcome: 'yes' | 'failed') {
    pick(
      this.#judged.filter(({ end }) => end !== undefined),
      at,
    )?.end?.(outcome);
  }

  async assign(user: User, key: Key) {
    const { channel } = this.hosted.cockpit;
    const place = placeOf(user, key);
    const { state } = channel.presence({ user, key });
    const queued = this.#lineOf(place).length;
    // The one on its way to a waiting call is not one behind another.
    const behind = state === 'waiting' ? Math.max(queued - 1, 0) : queued;
    this.#count += 1;
    const outcome = await this.hosted.assign(user, key, `w${this.#count}`).then(
      () => 'assigned',
      (error: unknown) => (isCockpitError(error) ? error.code : String(error)),
    );
    const expected =
      state === 'absent' ? 'agent-absent' : behind >= LINE_LIMIT ? 'line-full' : 'assigned';
    if (outcome !== expected) breach('H11 assign', { place, state, queued, outcome, expected });
  }

  cancel(at: number) {
    const work = pick([...this.#works.values()], at);
    if (work !== undefined) this.#promise('cancel', this.hosted.cockpit.channel.cancel(work.id));
  }

  respond(at: number) {
    const request = pick(this.#asked, at);
    if (request === undefined) return;
    if (request.settled === undefined) {
      this.#responses.push({ connection: request.connection, when: this.#now() });
    }
    this.#promise(
      'respond',
      this.hosted.cockpit.channel.respond(request.id, { answer: 'This one.' }),
    );
  }

  /** Notes a promise of the cockpit's: it settles in the end, whichever way. */
  #promise(of: string, promise: Promise<unknown>): void {
    const noted = { of, settled: false };
    this.#promises.push(noted);
    const settled = () => {
      noted.settled = true;
    };
    promise.then(settled, settled);
  }

  async revoke(user: User) {
    this.#appActed = true;
    const called = this.#now();
    // One on its way may be refused before the revocation is over.
    const open = this.#sent.filter(
      ({ token, exchange }) => userOf(token) === user && !exchange.ended && !exchange.destroyed,
    );
    await this.hosted.cockpit.revoke(user);
    const when = this.#now();
    this.#revocations.push({ user, called, when });
    for (const sent of open) sent.revoked = when;
    // Those ended by it were open when it began.
    for (const call of this.#calls()) {
      if (call.session.user === user && call.over === undefined) call.sent.revoked ??= when;
    }
    for (const session of this.sessions) if (session.user === user) session.ended = true;
  }

  arm(reentry: 'cancelAnother' | 'revoke') {
    this.#armed = reentry;
  }

  /** The app's follower, told of a settlement while the step that made it still runs. */
  #reenter(settled: Work): void {
    const armed = this.#armed;
    this.#armed = undefined;
    if (armed === undefined) return;
    this.#appActed = true;
    if (armed === 'revoke') {
      this.#promise('revoke', this.revoke(settled.user));
      return;
    }
    const other = [...this.#works.values()].find((work) => work !== settled && !isSettled(work));
    if (other !== undefined) {
      this.#promise('cancel', this.hosted.cockpit.channel.cancel(other.id));
    }
  }

  // --- what the followers are told

  #hear(record: HostedPlace): void {
    const when = this.#now();
    const { user, key } = record.target;
    const place = placeOf(user, key);
    const { connection } = record as unknown as { connection?: string };
    const revoked = this.#revocations.find((each) => each.user === user);
    const known = this.sessions.find((session) => session.connection === connection);
    if (revoked !== undefined && known?.ended === true && known.user === user) {
      this.#breaches.push(new Breach(`H10 told of a session revoked: ${JSON.stringify(record)}`));
    }
    if ('by' in record) {
      const { id } = record as unknown as { id: string };
      const asked = this.#asked.find((request) => request.id === id);
      if (asked !== undefined) asked.settled = when;
      return;
    }
    if (!('state' in record)) {
      const { id, kind } = record as unknown as { id: string; kind: string };
      if (kind === 'request') {
        this.#asked.push({
          id,
          connection: connection ?? '',
          user: user as User,
          began: when,
          settled: undefined,
        });
      }
      return;
    }
    if (!('id' in record)) {
      this.#presences.set(place, record as unknown as ChannelPresence & HostedPlace);
      return;
    }
    const told = record as unknown as ChannelAssignment & HostedPlace;
    const work: Work = this.#works.get(told.id) ?? {
      id: told.id,
      place,
      user: user as User,
      assigned: when,
      told: [],
      given: [],
    };
    this.#works.set(told.id, work);
    this.#followLife(work, told);
    work.told.push({ when, record: told });
    if (SETTLED.includes(told.state)) this.#reenter(work);
  }

  /** H2 and H4, for one record of an assignment. */
  #followLife(work: Work, now: ChannelAssignment & HostedPlace): void {
    const last = work.told.at(-1)?.record;
    const fits =
      last === undefined
        ? now.state === 'queued'
        : last.state === 'queued'
          ? now.state === 'queued' || now.state === 'taken' || isEnd(now.state, 'queued')
          : last.state === 'taken' && (now.state === 'taken' || isEnd(now.state, 'taken'));
    if (!fits) {
      this.#breaches.push(
        new Breach(`H2 told out of order: ${JSON.stringify({ last, now: now.state })}`),
      );
    }
    if (now.state === 'taken' && last?.state === 'taken') {
      // Whose connection it is now is known once the step is over.
      this.#passes.push({ id: now.id, from: last.connection, to: now.connection });
    }
    if (now.state === 'taken' && last?.state !== 'taken') {
      const earlier = [...this.#works.values()].filter(
        (other) =>
          other !== work && other.place === work.place && other.assigned.seq < work.assigned.seq,
      );
      if (earlier.some(isQueued)) {
        this.#breaches.push(
          new Breach(
            `H4 taken before one assigned earlier: ${JSON.stringify({ taken: now.id, earlier: earlier.filter(isQueued).map(({ id }) => id) })}`,
          ),
        );
      }
    }
  }

  // --- the agents' side

  /** Begins a session: `initialize`, then a notice, by which the test learns its connection. */
  async connect(token: TokenName, key: Key): Promise<Session | undefined> {
    if (this.sessions.length >= MOST_SESSIONS) return undefined;
    const user = userOf(token);
    const client = this.hosted.agent(user, key, this.#tokens.get(token));
    client.pings = 'never';
    const full = this.#receiving(user) >= CALLS_PER_USER;
    /** Whether a request may have been refused: over the bound, or its token not judged good. */
    const mayFail = ({ judged }: Sent) =>
      full || (judged !== undefined && judged.outcome !== 'yes');
    const begins = this.#post(token, undefined, () => client.post(INITIALIZE), false);
    await settle();
    const begun = begins.exchange;
    const id = begun.status === 200 ? begun.headers['mcp-session-id'] : undefined;
    if (id === undefined) {
      if (!mayFail(begins)) breach('H11 a session refused', { token, key, status: begun.status });
      return undefined;
    }
    client.session = id;
    this.hosted.secrets.session(id);
    const from = this.hosted.told.length;
    const greets = this.#post(
      token,
      undefined,
      () => client.post(toolCall('hello', 'say', { text: 'Hello.' })),
      false,
    );
    await settle();
    const hello = this.hosted.told
      .slice(from)
      .map(({ record }) => record as unknown as { kind?: string; connection: string })
      .find(({ kind }) => kind === 'notice');
    if (hello === undefined) {
      if (!mayFail(greets)) breach('H11 a notice refused', { token, key });
      return undefined;
    }
    const session: Session = {
      name: `s${this.sessions.length + 1}`,
      token,
      user,
      key,
      client,
      connection: hello.connection,
      calls: [],
      habit: 'at-once',
      outbox: undefined,
      agent: undefined,
      ended: false,
    };
    this.sessions.push(session);
    return session;
  }

  /** The same agent on a new connection: with a mark by which the server knows the one it left, or a new one. */
  async reconnect(at: number, sameMark: boolean) {
    const left = pick(
      this.sessions.filter((session) => !session.ended && this.#marksOf(session).length > 0),
      at,
    );
    if (left === undefined) return;
    const mark = this.#marksOf(left)[0];
    const session = await this.connect(left.token, left.key);
    if (session === undefined) return;
    this.#call(session, { tool: 'next_assignment', ...(sameMark && mark ? { mark } : {}) });
  }

  /** The marks a session is known by: of its waiting calls held open, or with none the last one served. */
  #marksOf(session: Session): string[] {
    const served = session.calls.filter(
      (call) => call.tool === 'next_assignment' && call.served !== undefined && !wasRefused(call),
    );
    const held = served.filter(({ sent }) => isHeld(sent.exchange));
    if (held.length > 0) return held.map(({ mark }) => mark);
    // One that stood by, and was over before the call it stood by for, never had the place.
    const hadThePlace = served.filter((call) => !servedBeside(call, (step, its) => step > its));
    const last = hadThePlace.at(-1);
    // Of two over in one step, which was the last to have it is the code's.
    if (last === undefined || servedBeside(last, (step, its) => step === its)) return [];
    // One answered at once with the end of its agent's work is not said to leave a mark, or not to.
    return last.answer?.isError === true ? [] : [last.mark];
  }

  session(at: number): Session | undefined {
    return pick(this.sessions, at);
  }

  /** A session that has a waiting call open, or work. */
  busySession(at: number): Session | undefined {
    const busy = this.sessions.filter(
      (session) =>
        this.#presences.get(placeOf(session.user, session.key))?.connection === session.connection,
    );
    return pick(busy, at);
  }

  call(
    session: Session,
    tool: Tool,
    how: 'whole' | 'bodyHeld' | 'checkHeld',
    naming: { readonly at: number; readonly last: boolean },
  ) {
    this.#call(session, { tool, how, naming });
  }

  #call(session: Session, drawn: Drawn): void {
    this.#count += 1;
    const rpcId = this.#count;
    const mark = drawn.mark ?? `use-${rpcId}`;
    const args = this.#argumentsOf(session, drawn);
    const message = {
      jsonrpc: '2.0',
      id: rpcId,
      method: 'tools/call',
      params: { name: drawn.tool, arguments: args, _meta: { [MARK]: mark } },
    };
    const bodyHeld = drawn.how === 'bodyHeld';
    const check =
      drawn.tool === 'say' && drawn.how === 'checkHeld' ? this.#checks.at(-1) : undefined;
    this.#fromAgent(session, () => {
      const pings: Pinged[] = [];
      const written: Pick<Call, 'answer'>[] = [];
      let call: Call | undefined;
      const sent = this.#post(
        session.token,
        session,
        () =>
          session.client.post(message, {
            rpcId,
            bodyHeld,
            onEvent: (event) =>
              this.#written(session, event, pings, (answer) => {
                if (call !== undefined) call.answer = answer;
                else written.push({ answer });
              }),
          }),
        bodyHeld,
      );
      call = {
        session,
        tool: drawn.tool,
        rpcId,
        mark,
        sent,
        pings,
        check,
        letGo: false,
        served: undefined,
        answer: written[0]?.answer,
        over: undefined,
      };
      session.calls.push(call);
    });
  }

  #argumentsOf(session: Session, { tool, how, naming }: Drawn): Record<string, unknown> {
    if (tool === 'say') {
      if (how !== 'checkHeld') return { text: 'Hello.' };
      this.#checks.push(gate());
      return { text: `slow ${this.#checks.length - 1}` };
    }
    if (tool === 'ask') return { question: 'Which?' };
    if (tool === 'next_assignment') return {};
    const given = [...this.#works.values()].filter((work) => work.given.length > 0);
    const own = given.filter((work) => work.given.at(-1)?.call.session === session);
    const work = naming?.last === true ? own.at(-1) : pick(given, naming?.at ?? 0);
    const assignment = work?.id ?? 'an-id-never-given';
    return tool === 'return_check'
      ? { assignment, result: { passed: true } }
      : { assignment, reason: 'It cannot be done.' };
  }

  /** Sends for an agent: now, or once its line is back. */
  #fromAgent(session: Session, send: () => void): void {
    if (session.outbox === undefined) send();
    else session.outbox.push(send);
  }

  /** Hands a request to the server, its lookup noted with it. */
  #post(
    token: TokenName,
    session: Session | undefined,
    post: () => HostedExchange,
    bodyHeld: boolean,
  ): Sent {
    const came = this.#now();
    const sent = {
      session,
      token,
      came,
      bodyHeld,
      released: !bodyHeld,
      whole: came,
      judged: undefined as Judged | undefined,
      revoked: undefined as Moment | undefined,
    };
    this.#posting = sent as unknown as Sent;
    const exchange = post();
    this.#posting = undefined;
    const whole: Sent = Object.assign(sent, { exchange });
    this.#sent.push(whole);
    return whole;
  }

  /** Reads what is written on a call's stream, inside the server's step. */
  #written(
    session: Session,
    event: unknown,
    pings: Pinged[],
    answered: (answer: NonNullable<Call['answer']>) => void,
  ): void {
    const { method, id, result } = event as {
      method?: string;
      id?: string | number;
      result?: { isError?: boolean; content: [{ text: string }] };
    };
    const when = this.#now();
    if (result !== undefined) {
      answered({ written: when, text: result.content[0].text, isError: result.isError === true });
      return;
    }
    if (method !== 'ping' || id === undefined) return;
    const ping: Pinged = { id, sent: when, answers: [] };
    pings.push(ping);
    const answer = () => this.#answer(session, ping);
    if (session.habit === 'at-once') process.nextTick(answer);
    if (session.habit === 'late') setTimeout(answer, LATE_MS);
  }

  #answer(session: Session, ping: Pinged): void {
    this.#fromAgent(session, () => {
      ping.answers.push(
        this.#post(
          session.token,
          session,
          () => session.client.post({ jsonrpc: '2.0', id: ping.id, result: {} }),
          false,
        ),
      );
    });
  }

  /** Answers a ping that is out, by hand. */
  answer(at: number) {
    const out = this.#calls().flatMap((call) =>
      isHeld(call.sent.exchange)
        ? call.pings.filter(({ answers }) => answers.length === 0).map((ping) => ({ call, ping }))
        : [],
    );
    const one = pick(out, at);
    if (one !== undefined) this.#answer(one.call.session, one.ping);
  }

  /**
   * An agent that answers a ping of a call just after its 30 s, while a
   * lookup of its token begun before their end is still under way.
   */
  async answerLate(at: number) {
    const session = this.busySession(at);
    if (session === undefined || session.outbox !== undefined) return;
    session.habit = 'never';
    const outOn = () =>
      session.calls
        .filter(isOpen)
        .flatMap(({ pings }) => pings)
        .find(({ answers }) => answers.length === 0);
    if (outOn() === undefined) await this.pass(HOSTED.askEveryMs);
    const ping = outOn();
    if (ping === undefined) return;
    const left = ping.sent.at + HOSTED.pingWithinMs - Date.now();
    if (left < 1) return;
    await this.pass(left - 1);
    const judging = this.#judging.get(session.token) ?? 'well';
    this.lookups(session.token, 'slow');
    const beside = this.#post(
      session.token,
      session,
      () => session.client.post({ jsonrpc: '2.0', id: 'beside', method: 'ping' }),
      false,
    );
    await this.pass(2);
    this.lookups(session.token, 'well');
    this.#answer(session, ping);
    await settle();
    beside.judged?.end?.('yes');
    this.lookups(session.token, judging);
  }

  cut(session: Session) {
    session.outbox ??= [];
  }

  back(session: Session) {
    const held = session.outbox ?? [];
    session.outbox = undefined;
    for (const send of held) send();
  }

  release(at: number) {
    const sent = pick(
      [...this.#sent, ...this.#pageAsked].filter(({ released }) => !released),
      at,
    );
    if (sent === undefined) return;
    if ('thing' in sent) this.#releaseOfPage(sent);
    else this.#release(sent);
  }

  #release(sent: Sent) {
    sent.released = true;
    sent.whole = this.#now();
    sent.exchange.release();
  }

  releaseCheck(at: number) {
    pick(this.#checks, at)?.release();
  }

  agentCancels(at: number) {
    const call = pick(this.#calls().filter(isOpen), at);
    if (call !== undefined) this.#cancelCall(call);
  }

  #cancelCall(call: Call): void {
    this.#fromAgent(call.session, () => {
      call.letGo = true;
      this.#post(
        call.session.token,
        call.session,
        () => call.session.client.post(cancellation(call.rpcId)),
        false,
      );
    });
  }

  streamCloses(at: number) {
    const call = pick(this.#calls().filter(isOpen), at);
    if (call === undefined) return;
    call.letGo = true;
    call.sent.exchange.close();
  }

  /** H9: a cancellation sent with a token whose lookup fails, for a call that may be another's. */
  async cancelUnjudged(token: TokenName, sessionAt: number, callAt: number) {
    const held = this.#calls().filter(isOpen);
    const call = pick(held, callAt);
    const session = pick(
      sessionAt === 0 && call !== undefined ? [call.session] : this.sessions,
      sessionAt,
    );
    if (call === undefined || session === undefined) return;
    const its = call.session === session && call.session.token === token;
    const hears = its && this.#receiving(session.user) < CALLS_PER_USER;
    const told = this.hosted.told.length;
    if (hears) call.letGo = true;
    this.#failsOnce = true;
    const sent = this.#post(
      token,
      undefined,
      () =>
        this.hosted
          .agent(userOf(token), session.key, this.#tokens.get(token))
          .post(cancellation(call.rpcId), { sessionId: String(session.client.session) }),
      false,
    );
    this.#failsOnce = false;
    await settle();
    const seen = { token, session: session.name, of: call.session.name, hears };
    if (sent.exchange.status !== UNJUDGED_STATUS) {
      breach('H9 answered otherwise', { ...seen, status: sent.exchange.status });
    }
    if (isHeld(call.sent.exchange) === hears) breach('H9 the call it names', seen);
    if (hears) return;
    const others = held.filter((each) => !isHeld(each.sent.exchange)).map(({ rpcId }) => rpcId);
    if (others.length > 0) breach('H9 ended a call not its own', { ...seen, others });
    if (this.hosted.told.length > told) breach('H9 told something', seen);
  }

  async pass(ms: number) {
    // What a page answers is to cross its connection before the next is due.
    if (this.#pages.some(({ over }) => !over)) await passByTimer(ms, TURNS);
    else await vi.advanceTimersByTimeAsync(ms);
  }

  // --- the browsers' side

  signs(browser: BrowserName, found: Found | 'slow') {
    if (found === 'slow') {
      this.#slowly.add(browser);
      return;
    }
    this.#slowly.delete(browser);
    this.#signedIn.set(browser, found);
  }

  /** The app's `browserUser`, asked for the request or the page its header names. */
  #look(browser: BrowserName): unknown {
    const of = this.hosted.browserAsked.at(-1)?.request.headers['x-of'];
    const asking = this.#ofBrowsers[Number(of)];
    if (asking === undefined) return breach('H16 a lookup for nothing that came', { browser, of });
    const looked: Looked = {
      began: this.#now(),
      found: undefined,
      ended: undefined,
      end: undefined,
    };
    asking.looked.push(looked);
    const ends = (found: Found) => {
      if (looked.found !== undefined) return;
      looked.found = found;
      looked.ended = this.#now();
      looked.end = undefined;
      if ('thing' in asking) this.#noteAnswer(asking);
      else if (asking.looked[0] === looked) asking.joined = this.#tellingsOf(found).length;
    };
    const failure = () => new Error('The sessions are away.');
    const given = (found: Found) => (found === 'nobody' ? undefined : found);
    const found = this.#signedIn.get(browser) ?? 'nobody';
    if (!this.#slowly.has(browser)) {
      ends(found);
      if (found === 'failed') throw failure();
      return given(found);
    }
    return new Promise((resolve, reject) => {
      looked.end = (found) => {
        ends(found);
        if (found === 'failed') reject(failure());
        else resolve(given(found));
      };
      // The server waits no longer: from then on it failed, whatever comes.
      setTimeout(() => ends('failed'), PAGES.lookupMs);
    });
  }

  settleBrowserLookup(at: number, found: Found | 'as signed in') {
    const of = pick(
      this.#ofBrowsers.filter(({ looked }) => looked.some(({ end }) => end !== undefined)),
      at,
    );
    if (of === undefined) return;
    const its = found === 'as signed in' ? this.#signedIn.get(of.browser) : found;
    of.looked.find(({ end }) => end !== undefined)?.end?.(its ?? 'nobody');
  }

  /** What is told of a user to the pages; to nobody's, nothing. */
  #tellingsOf(found: Found | undefined) {
    return this.#toPages.get(found as User) ?? [];
  }

  /** Notes what comes from a browser, before it is sent: its lookup may be made at once. */
  #comes<T extends object>(browser: BrowserName, more: T) {
    const came: OfBrowser & T = { browser, came: this.#now(), looked: [], left: false, ...more };
    this.#ofBrowsers.push(came as unknown as Page | Asked);
    const headers = { 'x-of': String(this.#ofBrowsers.length - 1) };
    return { came, given: { cookie: this.#cookies.get(browser) ?? null, headers } };
  }

  pageOpens(browser: BrowserName) {
    if (this.#pages.length >= MOST_PAGES) return;
    const { came, given } = this.#comes(browser, { joined: 0, seen: 0, over: false });
    this.#pages.push(Object.assign(came, { page: this.hosted.opens(null, given) }));
  }

  /** A page whose socket is open. */
  #openPage(at: number): Page | undefined {
    return pick(
      this.#pages.filter(({ page }) => page.open),
      at,
    );
  }

  pageLeaves(at: number, how: 'closed' | 'reset') {
    const one = pick(
      this.#pages.filter(({ over }) => !over),
      at,
    );
    if (one !== undefined) this.#leaves(one, how);
  }

  #leaves(one: Page, how: 'closed' | 'reset') {
    one.left = true;
    one.page.leaves(how);
  }

  pagePongs(at: number, pongs: boolean) {
    this.#openPage(at)?.page.pongs(pongs);
  }

  /**
   * A page whose browser is found to be another's at a beat, that other
   * revoked while the app looked.
   */
  async anotherRevokedAtABeat(at: number) {
    const one = this.#openPage(at);
    const [first, ...beats] = one?.looked ?? [];
    if (one === undefined || first?.ended === undefined) return;
    const other = first.found === 'ann' ? 'bob' : 'ann';
    const slowly = this.#slowly.has(one.browser);
    this.#slowly.add(one.browser);
    await this.pass((beats.length + 1) * PAGES.beatMs - (Date.now() - first.ended.at));
    if (!slowly) this.#slowly.delete(one.browser);
    if (!one.page.open) return;
    await this.revoke(other);
    one.looked.at(-1)?.end?.(other);
  }

  /** A page whose user is revoked so many turns after its handshake's lookup ended: before it is joined, or after. */
  async revokedAsItOpens(browser: BrowserName, turns: number) {
    const before = this.#pages.length;
    const slowly = this.#slowly.has(browser);
    this.#slowly.add(browser);
    this.pageOpens(browser);
    await settle();
    if (!slowly) this.#slowly.delete(browser);
    const found = this.#signedIn.get(browser) ?? 'nobody';
    this.#pages[before]?.looked[0]?.end?.(found);
    if (found !== 'ann' && found !== 'bob') return;
    for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
    await this.revoke(found);
  }

  pageSends(at: number) {
    const one = this.#openPage(at);
    if (one === undefined) return;
    one.left = true;
    one.page.sends('Hello.');
  }

  /** A page's answer to a request, or its cancel of an assignment, of whoever's it is. */
  pageAsks(browser: BrowserName, what: Asked['what'], at: number, bodyHeld: boolean) {
    const thing = pick(what === 'respond' ? this.#requestsNamed() : this.#worksNamed(), at);
    if (thing !== undefined) this.#pageAsksFor(browser, what, thing, bodyHeld);
  }

  #pageAsksFor(browser: BrowserName, what: Asked['what'], thing: Thing, bodyHeld: boolean): Asked {
    const { came, given } = this.#comes(browser, {
      what,
      thing,
      released: !bodyHeld,
      whole: this.#now(),
      noted: false,
      over: false,
    });
    const [path, body] =
      what === 'respond'
        ? [CHANNEL_RESPOND_PATH, { id: thing.id, output: { answer: 'This one.' } }]
        : [CHANNEL_CANCEL_PATH, { id: thing.id }];
    const exchange = this.hosted.post(null, path, body, { ...given, bodyHeld });
    const asked = Object.assign(came, { exchange });
    this.#pageAsked.push(asked);
    return asked;
  }

  #requestsNamed(): Thing[] {
    return this.#asked.map((asked) => ({
      id: asked.id,
      user: asked.user,
      began: asked.began,
      settled: () => asked.settled,
    }));
  }

  #worksNamed(): Thing[] {
    return [...this.#works.values()].map(({ id, user, assigned, told }) => ({
      id,
      user,
      began: assigned,
      settled: () => told.find(({ record }) => SETTLED.includes(record.state))?.when,
    }));
  }

  #releaseOfPage(asked: Asked) {
    asked.released = true;
    asked.whole = this.#now();
    this.#noteAnswer(asked);
    asked.exchange.release();
  }

  leavesRequest(at: number) {
    const asked = pick(
      this.#pageAsked.filter(({ over, left }) => !over && !left),
      at,
    );
    if (asked === undefined) return;
    asked.left = true;
    asked.exchange.close();
  }

  /** A page that answers an agent of its user's and leaves, that agent not heard yet; then as many requests as may come. */
  async pageLeavesItsAnswer(browser: BrowserName, at: number) {
    const user = this.#signedIn.get(browser);
    const open = this.#requestsNamed().filter(
      (each) => each.user === user && each.settled() === undefined,
    );
    const thing = pick(open, at);
    const connection = this.#asked.find(({ id }) => id === thing?.id)?.connection;
    const session = this.sessions.find((each) => each.connection === connection);
    if (thing === undefined || session === undefined) return;
    const { habit } = session;
    session.habit = 'never';
    const asked = this.#pageAsksFor(browser, 'respond', thing, false);
    await settle();
    session.habit = habit;
    asked.left = true;
    asked.exchange.close();
    await settle();
    await this.pagesFlood(browser);
  }

  /** H11, for the pages: one request more than a user may have comes at once, each with its body on its way; then they leave. */
  async pagesFlood(browser: BrowserName) {
    const user = this.#signedIn.get(browser);
    if (this.#slowly.has(browser) || (user !== 'ann' && user !== 'bob')) return;
    const [least, most] = this.#servedOf(user);
    const all = Array.from({ length: PAGES.requests + 1 }, () => {
      const { given } = this.#comes(browser, { joined: 0, seen: 0, over: true });
      return this.hosted.post(
        null,
        CHANNEL_CANCEL_PATH,
        { id: 'none' },
        { ...given, bodyHeld: true },
      );
    });
    await settle();
    const refused = all.filter(({ status }) => status === 403).length;
    const served = all.filter(({ status }) => status === undefined).length;
    for (const each of all) each.close();
    const seen = { user, least, most, served, refused };
    if (served + refused !== all.length) breach('H11 a request of a page answered otherwise', seen);
    if (served > PAGES.requests - least) breach('H11 too many requests of pages served', seen);
    if (served < PAGES.requests - most) breach('H11 a page refused under the bound', seen);
  }

  /** How many requests of a user's pages are served: at least, and at most where the code alone knows. */
  #servedOf(user: User): readonly [number, number] {
    const theirs = this.#pageAsked.filter(({ looked }) => looked[0]?.found === user);
    const surely = theirs.filter((asked) =>
      asked.left ? this.#isAwaited(asked) : asked.exchange.status === undefined,
    );
    const now = Date.now();
    const maybe = theirs.filter(({ looked, whole, left, noted, exchange }) => {
      const begun = Math.max(whole.at, looked[0]?.ended?.at ?? 0);
      if (exchange.status !== undefined)
        return !left && now - begun <= PAGES.bodyMs + PAGES.refusedBodyMs;
      return !left || (noted && now - begun <= HOSTED.pingWithinMs + 2 * HOSTED.lookupMs);
    });
    return [surely.length, Math.max(surely.length, maybe.length)];
  }

  /** Whether an answer whose browser left waits for its agent beyond doubt: nothing settled it, and no lookup of the agent's token failed. */
  #isAwaited(asked: Asked): boolean {
    return asked.noted && asked.thing.settled() === undefined && !this.#mayBeUnjudged(asked);
  }

  /**
   * Whether an answer's agent may have been past judging: a lookup of its
   * token failed since the answer was whole, or since the ping sent before
   * it that the answer waits on.
   */
  #mayBeUnjudged({ thing, whole }: Asked): boolean {
    const connection = this.#asked.find(({ id }) => id === thing.id)?.connection;
    const session = this.sessions.find((each) => each.connection === connection);
    const since = whole.at - HOSTED.pingWithinMs - HOSTED.lookupMs;
    return session === undefined || this.#failedSince(session.token, ({ at }) => at >= since);
  }

  /** Notes that the app's answer to a request comes now by a page, once that is whole and known as its user's. */
  #noteAnswer(asked: Asked): void {
    const { what, thing, looked, released, noted, left } = asked;
    if (what !== 'respond' || noted || !released || left) return;
    if (looked[0]?.found !== thing.user || thing.settled() !== undefined) return;
    asked.noted = true;
    const connection = this.#asked.find(({ id }) => id === thing.id)?.connection ?? '';
    this.#responses.push({ connection, when: this.#now() });
  }

  // --- the end

  /** Lets every bound pass with all well, then has the agents let go what is still open. */
  async drain(): Promise<void> {
    this.#armed = undefined;
    // One by one: which of several comes first is the code's.
    for (const token of TOKENS) this.lookups(token, 'well');
    for (const judged of this.#judged.filter(({ end }) => end !== undefined))
      await this.step(() => judged.end?.('yes'));
    for (const check of this.#checks) await this.step(() => check.release());
    for (const { browser, looked } of this.#ofBrowsers) {
      for (const each of looked) {
        const found = this.#signedIn.get(browser) ?? 'nobody';
        if (each.end !== undefined) await this.step(() => each.end?.(found));
      }
    }
    await this.#checkStandings();
    for (const one of this.#pages.filter(({ over }) => !over)) {
      await this.step(() => this.#leaves(one, 'closed'));
    }
    for (const asked of this.#pageAsked.filter(({ released }) => !released)) {
      await this.step(() => this.#releaseOfPage(asked));
    }
    for (const session of this.sessions) {
      session.habit = 'at-once';
      await this.step(() => this.back(session));
    }
    for (const sent of this.#sent.filter(({ released }) => !released)) {
      await this.step(() => this.#release(sent));
    }
    // The longest bound, then a round of questions with its answer and a lookup's 10 s, twice.
    await this.step(() => this.pass(SILENCE_LIMIT_MS + 2 * 80_000));
    const open = this.#calls().filter(isOpen);
    const waiting = new Map<string, number>();
    for (const { tool, session, rpcId } of open) {
      const place = placeOf(session.user, session.key);
      if (tool === 'next_assignment') waiting.set(place, (waiting.get(place) ?? 0) + 1);
      const pending = this.#asked.some(
        (request) => request.connection === session.connection && request.settled === undefined,
      );
      if (tool === 'next_assignment' ? waiting.get(place) !== 1 : !(tool === 'ask' && pending)) {
        breach('H12 a call left open', { tool, rpcId, place });
      }
    }
    await this.step(() => {
      for (const call of open) this.#cancelCall(call);
    });
    const left = this.#sent.filter(({ exchange }) => !exchange.ended && !exchange.destroyed);
    if (left.length > 0) {
      breach(
        'H12 a request that never ended',
        left.map(({ session, exchange }) => [session?.name, exchange.status]),
      );
    }
    const unanswered = this.#pageAsked.filter(({ exchange, left }) => !exchange.ended && !left);
    if (unanswered.length > 0) {
      breach(
        'H12 a request of a page that never ended',
        unanswered.map(({ browser, what, thing }) => ({ browser, what, of: thing.user })),
      );
    }
    const unsettled = this.#promises.filter(({ settled }) => !settled).map(({ of }) => of);
    if (unsettled.length > 0) breach('H12 a promise that never settled', unsettled);
    // The last grace, and the longest silence.
    await this.step(() => this.pass(SILENCE_LIMIT_MS));
    const timers = vi.getTimerCount();
    if (timers !== 1) breach('H12 timers left', { timers });
  }

  // --- the rules

  #calls(): Call[] {
    return this.sessions.flatMap(({ calls }) => calls);
  }

  #heldOf(user: User): Call[] {
    return this.#calls().filter((call) => call.session.user === user && isOpen(call));
  }

  /**
   * How many requests of a user's are being received: the app asked about
   * their token, their body not whole or its check held, though its answer
   * was ended meanwhile. One whose token could not be judged is among them
   * while its body is read: it may cancel. So is one whose body did not come
   * in its time, until its refusal is over: its agent has a second to read it.
   */
  #receiving(user: User): number {
    const checked = new Set(
      this.#calls()
        .filter(({ check }) => check !== undefined && this.#checking.has(check))
        .map(({ sent }) => sent),
    );
    return this.#sent.filter(
      (sent) =>
        userOf(sent.token) === user &&
        sent.judged?.outcome !== undefined &&
        (checked.has(sent) ||
          (!sent.released && sent.exchange.status === undefined) ||
          (sent.bodyHeld && isGivenUpOn(sent.exchange))),
    ).length;
  }

  /** The assignments in a place's line, in the order they were assigned. */
  #lineOf(place: string): Work[] {
    return [...this.#works.values()].filter((work) => work.place === place && isQueued(work));
  }

  /** The lookups of a token that failed since a moment. */
  #failedSince(token: TokenName, isSince: (ended: Moment) => boolean): boolean {
    return this.#judged.some(
      (judged) =>
        judged.token === token &&
        judged.outcome === 'failed' &&
        judged.ended !== undefined &&
        isSince(judged.ended),
    );
  }

  #check(before: Standing): void {
    for (const one of this.#pages) if (!one.over) this.#checkPage(one);
    for (const asked of this.#pageAsked) if (!asked.over) this.#checkOfPage(asked);
    this.#seeCalls(before);
    if (this.#breaches[0] !== undefined) throw this.#breaches[0];
    this.#checkPasses();
    this.#checkFailures();
    this.#checkPlaces();
    this.#checkHolders(before);
    this.#checkEndings();
    this.#checkRevoked();
    this.#checkBounds(before);
  }

  /** Notes which calls were served, answered and ended, and whose agent each session is. */
  #seeCalls(before: Standing): void {
    for (const call of this.#calls()) {
      const { exchange } = call.sent;
      if (exchange.status === 200 && call.served === undefined) call.served = this.#now();
      if (call.tool === 'next_assignment' && call.served !== undefined) {
        this.#rank(call.session, before.marks);
      }
      if (call.over !== undefined || !(exchange.ended || exchange.destroyed)) continue;
      call.over = this.#now();
      const { answer } = call;
      if (answer === undefined || answer.written.seq <= before.seq) continue;
      if (call.tool === 'next_assignment' && !answer.isError) this.#checkGiven(call, answer);
      if (call.tool === 'ask' && !answer.isError) this.#checkAnswered(call, answer.written);
    }
  }

  /**
   * Whose agent a session is, found at its first waiting call let past the
   * bounds: another session's, by a mark that one was known by; or its own.
   */
  #rank(session: Session, marks: Standing['marks']): void {
    if (session.agent !== undefined) return;
    const first = session.calls.find(
      (call) =>
        call.tool === 'next_assignment' && call.sent.exchange.status === 200 && !isOverABound(call),
    );
    if (first === undefined) return;
    const known = this.sessions.find(
      (other) =>
        other !== session &&
        !other.ended &&
        other.user === session.user &&
        other.key === session.key &&
        other.agent !== undefined &&
        marks.get(other)?.includes(first.mark),
    );
    session.agent = known?.agent ?? { ranked: this.#step };
  }

  /** H2, H3 and H5, for an assignment a waiting call was just given. */
  #checkGiven(call: Call, { written, text }: NonNullable<Call['answer']>): void {
    const { id, note } = JSON.parse(text) as { id: string; note?: string };
    const work = this.#works.get(id);
    if (work === undefined) breach('H2 given one never told', { id });
    const settled = work.told.find(({ record }) => SETTLED.includes(record.state));
    if (settled !== undefined && settled.when.seq < written.seq) {
      breach('H2 given after it was settled', { id, state: settled.record.state });
    }
    const already = work.given.length;
    const stranger = work.given.find((each) => each.call.session.agent !== call.session.agent);
    if (stranger !== undefined) {
      breach('H3 given to two agents', { id, to: [stranger.call.session.name, call.session.name] });
    }
    if (note !== (already === 0 ? undefined : HOSTED_TEXT.note)) {
      breach('H3 the note', { id, already, note });
    }
    work.given.push({ call, when: written, note });
    if (already === 0) {
      const due = work.assigned;
      if (openedAt(call.sent) < due.seq) this.#checkAsked(call, written, (at) => at.seq > due.seq);
      return;
    }
    const wait = already === 1 ? HOSTED.giveAgainFirstMs : HOSTED.giveAgainMs;
    const began = this.#holdBegan(call);
    if (written.at - began < wait) {
      breach('H3 given again too soon', { id, already, afterMs: written.at - began });
    }
    this.#checkAsked(call, written, (at) => at.at >= began + wait);
  }

  /** When the wait of a call began: its own, or that of the call of its agent whose place it took. */
  #holdBegan(call: Call): number {
    const came = call.served?.at ?? call.sent.came.at;
    const before = this.#calls().filter(
      (other) =>
        other !== call &&
        other.tool === 'next_assignment' &&
        other.session.agent === call.session.agent &&
        other.served !== undefined &&
        other.sent.came.seq < call.sent.came.seq &&
        (other.over === undefined || other.over.step >= call.sent.came.step) &&
        !wasRefused(other),
    );
    return Math.min(call.sent.came.at, came, ...before.map((other) => this.#holdBegan(other)));
  }

  /** H5, for an answer of the app's a request was just given. */
  #checkAnswered(call: Call, written: Moment): void {
    const due = this.#responses.find(
      ({ connection, when }) =>
        connection === call.session.connection && when.seq > call.sent.came.seq,
    );
    if (due === undefined) breach('H5 answered with nothing the app gave', { rpcId: call.rpcId });
    this.#checkAsked(call, written, (at) => at.seq > due.when.seq);
  }

  /** H5: since it was due, the call's token was judged good, and its agent answered, or never does. */
  #checkAsked(call: Call, written: Moment, isSince: (at: Moment) => boolean): void {
    const { session, pings } = call;
    const seen = { session: session.name, tool: call.tool, at: written.at };
    const good = this.#judged.some(
      ({ token, began, ended, outcome }) =>
        token === session.token &&
        outcome === 'yes' &&
        isSince(began) &&
        ended !== undefined &&
        ended.seq < written.seq,
    );
    if (!good) breach('H5 written with its token not asked about since', seen);
    const answered = pings.some((ping) =>
      ping.answers.some(
        ({ came, judged, exchange }) =>
          came.at <= ping.sent.at + HOSTED.pingWithinMs &&
          exchange.status === 202 &&
          judged?.ended !== undefined &&
          isSince(judged.ended) &&
          judged.ended.seq < written.seq,
      ),
    );
    if (answered) return;
    const everAnswers = session.calls.some((each) =>
      each.pings.some(
        (ping) =>
          ping.sent.seq < written.seq && surelyInTime(each, ping, ({ seq }) => seq < written.seq),
      ),
    );
    const waited = pings.some(({ sent }) => written.at >= sent.at + HOSTED.pingWithinMs);
    if (everAnswers || !waited) breach('H5 written with its agent not heard since', seen);
  }

  /** H2: taken again is a pass, to another connection of the same agent. */
  #checkPasses(): void {
    for (const { id, from, to } of this.#passes) {
      const [left, has] = [from, to].map((each) =>
        this.sessions.find(({ connection }) => connection === each),
      );
      const same = left?.agent !== undefined && left.agent === has?.agent;
      if (from === to || !same)
        breach('H2 told taken again', { id, from: left?.name, to: has?.name });
    }
  }

  /** H1 and H4, place by place. */
  #checkPlaces(): void {
    for (const user of USERS) {
      for (const key of KEYS) {
        const place = placeOf(user, key);
        const told = this.#presences.get(place);
        const read = this.hosted.cockpit.channel.presence({ user, key });
        if (read?.state !== (told?.state ?? 'absent')) {
          breach('H1 presence read otherwise than told', { place, read, told });
        }
        const holder = told?.state === 'absent' ? undefined : told?.connection;
        const open = [...this.#works.values()].filter(
          (work) => work.place === place && !isSettled(work),
        );
        const astray = open.filter(({ told: of }) => of.at(-1)?.record.connection !== holder);
        if (astray.length > 0) {
          breach('H1 work open for another than has the place', {
            place,
            holder,
            astray: astray.map(({ id, told: of }) => [id, of.at(-1)?.record.connection]),
          });
        }
        const waiting = this.#calls().filter(
          ({ tool, session, sent }) =>
            tool === 'next_assignment' &&
            placeOf(session.user, session.key) === place &&
            isHeld(sent.exchange),
        );
        if (waiting.length > 2 || waiting.some(({ session }) => session.connection !== holder)) {
          breach('H1 waiting calls held', {
            place,
            holder,
            waiting: waiting.map(({ session, rpcId }) => [session.name, rpcId]),
          });
        }
        if (open.filter(isTaken).length > 1) breach('H1 two assignments taken', { place });
        const places = this.#lineOf(place).map(
          ({ told: of }) => (of.at(-1)?.record as { place?: number } | undefined)?.place,
        );
        if (places.some((at, index) => at !== index + 1)) {
          breach('H4 the places last told are not 1 to n', { place, places });
        }
      }
    }
  }

  /** H6: whoever had a place and has it no more lost it for a reason of its own, or to one that began later. */
  #checkHolders(before: Standing): void {
    for (const [place, had] of before.holders) {
      const has = this.#presences.get(place);
      if (had.state === 'absent') continue;
      const same = has?.connection === had.connection && has?.state !== 'absent';
      if (same) continue;
      const older = this.sessions.find(({ connection }) => connection === had.connection);
      const newer =
        has?.state === 'absent'
          ? undefined
          : this.sessions.find(({ connection }) => connection === has?.connection);
      if (older === undefined || this.#hadAReason(older, had, before)) continue;
      const seen = { place, from: older.name, to: newer?.name };
      if (newer === undefined) breach('H6 a place lost for no reason', seen);
      const [from, to] = [older.agent, newer.agent];
      if (from === undefined || to === undefined) breach('H6 a place with an agent unranked', seen);
      // Of two let go by one command, neither is the later.
      if (from !== to && to.ranked < from.ranked) breach('H6 lost to an older agent', seen);
    }
  }

  /** Whether an agent may have left its place in this step by itself, by the clock or by its app. */
  #hadAReason(session: Session, had: ChannelPresence, before: Standing): boolean {
    if (this.#appActed || session.ended) return true;
    const letGo = session.calls.some(
      ({ tool, over, answer, letGo: did }) =>
        tool === 'next_assignment' && over?.step === this.#step && (answer === undefined || did),
    );
    // One ended with no answer has its reason, or H7 says so.
    if (letGo) return true;
    const now = Date.now();
    const waited = had.state === 'waiting';
    // One work of an agent's may have ended on the connection it left, and be told it on this one.
    const agents = this.sessions
      .filter((each) => each === session || (each.agent && each.agent === session.agent))
      .map(({ connection }) => connection);
    // What an agent that waited took in this very step, it may have left in it too.
    const its = [...this.#works.values()]
      .flatMap(({ told }) => told)
      .filter(
        ({ record, when }) =>
          agents.includes(record.connection) &&
          'takenAt' in record &&
          (!waited || when.seq > before.seq),
      );
    const ended = its.filter(({ record }) => SETTLED.includes(record.state));
    if (ended.some(({ when }) => now - when.at >= GRACE_MS)) return true;
    if (waited) return its.some(({ when }) => now - when.at >= SILENCE_LIMIT_MS);
    const silentSince = Date.parse(String(had.silentSince ?? had.since));
    return now - silentSince >= SILENCE_LIMIT_MS || this.#judgedNobodys(session.token, had);
  }

  #judgedNobodys(token: TokenName, had?: { readonly since: string }): boolean {
    return this.#judged.some(
      (judged) =>
        judged.token === token &&
        judged.outcome === 'no' &&
        (had === undefined || (judged.ended?.at ?? 0) >= Date.parse(had.since)),
    );
  }

  /** H7 and H8, call by call. */
  #checkEndings(): void {
    const now = Date.now();
    for (const call of this.#calls()) {
      const { session, sent, over, answer, pings, served } = call;
      if (served === undefined) continue;
      const seen = { session: session.name, tool: call.tool, rpcId: call.rpcId };
      if (over?.step === this.#step && answer === undefined && !hasBody(call)) {
        const ever = session.calls.some((each) =>
          each.pings.some(({ answers }) => answers.some(({ exchange }) => exchange.status === 202)),
        );
        const missed = pings.filter((ping) => {
          const { seq, at } = ping.sent;
          const ends = at + HOSTED.pingWithinMs;
          const answered = ping.answers.some(
            ({ came, exchange }) => came.at < ends && exchange.status === 202,
          );
          const voided = this.#failedSince(
            session.token,
            (ended) => ended.seq > seq && ended.at < ends,
          );
          return now >= ends && !answered && !voided;
        });
        const nobodys = this.#judged.some(
          ({ token, outcome, ended }) =>
            token === session.token &&
            outcome === 'no' &&
            ended !== undefined &&
            ended.seq > sent.came.seq,
        );
        if (!call.letGo && sent.revoked === undefined && !nobodys && !(ever && missed.length > 0)) {
          breach('H7 a held call ended for no reason', { ...seen, ever, missed: missed.length });
        }
        // The server's own question was answered with nobody: it ended the whole session, unless
        // the call was over for its ping before, and the question another call's.
        const overAt = ever ? Math.min(...missed.map(({ sent }) => sent.at)) : Infinity;
        session.ended ||= this.#judged.some(
          ({ token, own, outcome, ended }) =>
            own &&
            token === session.token &&
            outcome === 'no' &&
            ended?.step === this.#step &&
            ended.at < overAt + HOSTED.pingWithinMs &&
            this.#mayBeAbout(call, ended.at),
        );
      }
      if (over !== undefined || !isHeld(sent.exchange)) continue;
      const overdue = pings.find((ping) => {
        const ends = ping.sent.at + HOSTED.pingWithinMs;
        const known = session.calls.some((each) =>
          each.pings.some(
            (other) =>
              other.sent.seq < ping.sent.seq && surelyInTime(each, other, ({ at }) => at < ends),
          ),
        );
        const underWay = this.#judged.some(
          ({ token, began, ended }) =>
            token === session.token &&
            began.at <= ends &&
            (ended === undefined || ended.at >= ends),
        );
        const by = underWay ? ends + HOSTED.lookupMs : ends;
        return (
          known &&
          now >= by &&
          !maybeInTime(ping) &&
          !this.#failedSince(session.token, (ended) => ended.at >= ping.sent.at && ended.at <= by)
        );
      });
      if (overdue !== undefined) breach('H8 a call held past a missed ping', seen);
    }
  }

  /**
   * Whether a question of the server's own at a time may be about a call:
   * at a round of its, or, for something to be written, when more were asked
   * of its token than the rounds of others make.
   */
  #mayBeAbout(call: Call, at: number): boolean {
    const isRoundOf = ({ sent }: Call) => {
      const since = at - Math.max(sent.whole.at, sent.judged?.ended?.at ?? 0);
      return since > 0 && since % HOSTED.askEveryMs === 0;
    };
    if (isRoundOf(call)) return true;
    const isItsTokens = ({ token }: { readonly token: TokenName }) => token === call.session.token;
    const rounds = this.#calls().filter(
      (other) =>
        isItsTokens(other.session) &&
        (isOpen(other) || other.over?.step === this.#step) &&
        isRoundOf(other),
    );
    const asked = this.#judged.filter(
      (judged) => judged.own && isItsTokens(judged) && judged.began.at === at,
    );
    return asked.length > rounds.length;
  }

  /** H10: nothing begun before a revocation goes on after, and a 401 has its reason. */
  #checkRevoked(): void {
    for (const { session, token, judged, revoked, exchange } of this.#sent) {
      const seen = { session: session?.name, token, status: exchange.status };
      if (exchange.status === 401 && revoked === undefined && judged?.outcome !== 'no') {
        breach('H10 a 401 with no reason', seen);
      }
      if (revoked === undefined) continue;
      if (exchange.events.some(({ at }) => at > revoked.at)) {
        breach('H10 written after the revocation', seen);
      }
      if (isHeld(exchange)) breach('H10 held after the revocation', seen);
    }
    for (const { session, answer, sent } of this.#calls()) {
      if (
        sent.revoked !== undefined &&
        answer !== undefined &&
        answer.written.seq > sent.revoked.seq
      ) {
        breach('H10 answered after the revocation', { session: session.name });
      }
    }
  }

  /** H11, for the bounds on what one user holds. */
  #checkBounds(before: Standing): void {
    for (const user of USERS) {
      const held = this.#heldOf(user).length;
      if (held > CALLS_PER_USER) breach('H11 too many calls held', { user, held });
      const inLoop = [...this.#presences].filter(
        ([place, { state }]) => place.startsWith(`${user}/`) && state !== 'absent',
      );
      if (inLoop.length > KEYS_PER_USER) {
        breach('H11 too many keys in the loop', { user, places: inLoop.map(([place]) => place) });
      }
      const here = this.#calls().filter(
        (call) => call.session.user === user && call.answer?.written.step === this.#step,
      );
      const servedHere = this.#calls().filter(
        (call) => call.session.user === user && call.served?.step === this.#step,
      ).length;
      for (const { answer, session, tool } of here) {
        const seen = { session: session.name, tool };
        if (answer?.text === HOSTED_TEXT.tooManyCalls) {
          const most = (before.heldBy.get(user) ?? 0) + servedHere - 1;
          if (most < CALLS_PER_USER) breach('H11 refused under the bound on calls', seen);
        }
        if (answer?.text === HOSTED_TEXT.tooManyKeys(KEYS_PER_USER)) {
          const another = (places: ReadonlyMap<string, ChannelPresence>) =>
            [...places].some(
              ([place, { state }]) =>
                place.startsWith(`${user}/`) &&
                place !== placeOf(user, session.key) &&
                state !== 'absent',
            );
          if (!another(before.holders) && !another(this.#presences)) {
            breach('H11 refused under the bound on keys', seen);
          }
        }
      }
    }
    for (const { came, token, exchange } of this.#sent) {
      if (came.step !== this.#step || exchange.status !== 429) continue;
      const user = userOf(token);
      const most = (before.receivedOf.get(user) ?? 0) + this.#receivedInStep(user);
      if (most < CALLS_PER_USER) breach('H11 refused unread under the bound', { token });
    }
  }

  /**
   * How many requests of a user's, one refused left out, may have begun to
   * be received in this step: those that came in it, and those that came
   * before, nobody's until then, whose lookup ended in it.
   */
  #receivedInStep(user: User): number {
    return (
      this.#sent.filter(
        ({ token, came, judged }) =>
          userOf(token) === user &&
          (came.step === this.#step ||
            (judged?.ended?.step === this.#step && judged.outcome !== 'no')),
      ).length - 1
    );
  }

  /** Whether a user was revoked since a moment, the app's call of it before another when one is given. */
  #revokedSince(user: Found | undefined, since: Moment, until?: Moment): Revoked | undefined {
    return this.#revocations.find(
      (each) =>
        each.user === user &&
        each.called.seq > since.seq &&
        (until === undefined || each.called.seq < until.seq),
    );
  }

  /** H17 and the reasons of a refusal, for what was answered before its operation. */
  #checkRefusal(of: Page | Asked, status: number, headers: Readonly<Record<string, string>>): void {
    const [first] = of.looked;
    const seen = { browser: of.browser, status, found: first?.found };
    if (status === 401 && first?.found !== 'nobody') breach('H18 a 401 with no reason', seen);
    if (status !== 503) return;
    if (headers['retry-after'] !== undefined) {
      if (this.#revokedSince(first?.found, of.came) === undefined) {
        breach('H17 told to come again, its user not revoked', seen);
      }
      return;
    }
    const unjudged = 'thing' in of && of.what === 'respond' && this.#mayBeUnjudged(of);
    if (first?.found !== 'failed' && !unjudged) breach('H18 a 503 with no reason', seen);
  }

  /** H13, H14, H16 and H17, for a page not yet seen over. */
  #checkPage(one: Page): void {
    const { page, looked } = one;
    const seen = { browser: one.browser, page: this.#pages.indexOf(one) };
    const [first, ...beats] = looked;
    const user = first?.found;
    const { refused } = page;
    if (refused !== undefined) {
      one.over = true;
      if (page.messages.length > 0) breach('H14 a page refused was told something', seen);
      this.#checkRefusal(one, refused.status, refused.headers);
      return;
    }
    const ended = first?.ended;
    if (ended === undefined) {
      if (page.messages.length > 0) breach('H13 told something before it is known whose', seen);
    } else {
      const barred = this.#revokedSince(user, one.came, ended) !== undefined;
      const isUsers = user === 'ann' || user === 'bob';
      if (page.messages.length > 0 && (barred || !isUsers)) {
        breach(barred ? 'H17 opened though its user was revoked' : 'H13 opened for nobody', seen);
      }
      if (page.messages.length === 0 && !one.left) {
        breach('H14 neither opened nor refused', { ...seen, user, closed: page.closed });
      }
      this.#checkTold(one, user, seen);
    }
    if (page.closed !== undefined) {
      one.over = true;
      this.#checkEnd(one, page.closedAt ?? 0, seen);
      return;
    }
    if (one.left || ended === undefined) return;
    const now = Date.now();
    const stranger = beats.find(
      ({ found }) => found !== undefined && found !== 'failed' && found !== user,
    );
    if (stranger !== undefined) breach('H16 open though its browser is another’s', seen);
    if (now - Math.max(ended.at, page.pongedAt ?? 0) >= 2 * PAGES.beatMs) {
      breach('H16 open though it answers no ping', seen);
    }
    const due = Math.floor((now - ended.at) / PAGES.beatMs);
    if (beats.length !== due)
      breach('H16 not asked about at each beat', { ...seen, due, asked: beats.length });
    if (this.#revokedSince(user, one.came) !== undefined) {
      breach('H17 open though its user was revoked', seen);
    }
  }

  /** H13 and H14: what a page was sent, by what the followers were told of its user. */
  #checkTold(one: Page, user: Found | undefined, seen: object): void {
    const { page } = one;
    if (page.messages.length === 0) return;
    if (one.seen === 0) {
      one.seen = 1;
      this.#checkFirst(page.first, user as User, seen);
    }
    const due = this.#tellingsOf(user).slice(one.joined);
    for (; one.seen < page.messages.length; one.seen += 1) {
      const message = page.messages[one.seen];
      const told = due[one.seen - 1]?.message;
      if (isDeepStrictEqual(message, told)) continue;
      const others = USERS.some(
        (other) =>
          other !== user &&
          this.#tellingsOf(other).some((each) => isDeepStrictEqual(message, each.message)),
      );
      breach(others ? 'H13 sent what is another’s' : 'H14 sent otherwise than told', {
        ...seen,
        message,
        told,
      });
    }
    // One cut, or gone by itself, may have missed what was on its way.
    const whole = page.closed === undefined ? !one.left : page.closed === 1008;
    if (!whole) return;
    const revoked = this.#revokedSince(user, one.came);
    const closedAt = page.closedAt ?? Number.POSITIVE_INFINITY;
    const least = due.filter(
      ({ when }) =>
        when.at < closedAt ||
        (revoked?.when.at === closedAt && when.seq < revoked.when.seq && !this.#endedFor(one)),
    ).length;
    if (page.messages.length - 1 < least) {
      breach('H14 not sent all that was told', { ...seen, sent: page.messages.length - 1, least });
    }
  }

  /** Whether a page was closed for what it sent, or for what a lookup of it found. */
  #endedFor({ left, looked }: Page): boolean {
    const [first, ...beats] = looked;
    return (
      left ||
      beats.some(({ found }) => found !== undefined && found !== 'failed' && found !== first?.found)
    );
  }

  /** H13, for where the channel stands as a page comes. */
  #checkFirst(first: ChannelMessage, user: User, seen: object): void {
    const its = new Set(
      this.#tellingsOf(user).flatMap(({ message }) => Object.values(message).flatMap(namesIn)),
    );
    const { pending, settled, assignments, assignmentsSettled, presence } = first;
    for (const record of [
      ...pending,
      ...settled,
      ...assignments,
      ...assignmentsSettled,
      ...presence,
    ]) {
      const names = namesIn(record);
      if (!names.every((name) => its.has(name)))
        breach('H13 told first what is another’s', { ...seen, record });
      if (Object.keys(record.target ?? {}).join() !== 'key')
        breach('H13 a target of more than its key', { ...seen, record });
    }
  }

  /** H16: the reason a page's socket was closed for. */
  #checkEnd(one: Page, closedAt: number, seen: object): void {
    const [first] = one.looked;
    if (this.#endedFor(one) || first?.ended === undefined) return;
    if (this.#revokedSince(first.found, one.came) !== undefined) return;
    const heard = Math.max(first.ended.at, one.page.pongedAt ?? 0);
    if (closedAt - heard === 2 * PAGES.beatMs) return;
    breach('H16 a page ended for no reason', {
      ...seen,
      code: one.page.closed,
      heardMsAgo: closedAt - heard,
    });
  }

  /** H17 and H18, for an answer or a cancel of a page's. */
  #checkOfPage(asked: Asked): void {
    const { exchange, looked, thing, what, came } = asked;
    const { status } = exchange;
    if (status === undefined) {
      asked.over = asked.left;
      return;
    }
    asked.over = true;
    const found = looked[0]?.found;
    const seen = { browser: asked.browser, what, of: thing.user, found, status };
    this.#checkRefusal(asked, status, exchange.headers);
    const late = Date.now() - (looked[0]?.ended?.at ?? 0) >= PAGES.bodyMs;
    if (status === 408 && !late) breach('H18 a 408 with no reason', seen);
    const refusedBefore = [401, 408, 503].includes(status);
    const revoked = this.#revokedSince(found, came);
    const begun = Math.max(asked.whole.seq, looked[0]?.ended?.seq ?? 0);
    if (revoked !== undefined && revoked.called.seq < begun && !refusedBefore) {
      breach('H17 begun though its user was revoked', seen);
    }
    const forgotten = this.#revocations.some(
      ({ user, called, when }) =>
        user === thing.user && called.seq > thing.began.seq && when.seq < came.seq,
    );
    if (found !== thing.user || forgotten) {
      if (status !== 404 && !refusedBefore)
        breach('H18 another’s, or one forgotten, is not unknown', seen);
      return;
    }
    if (revoked === undefined) {
      if (status === 404) breach('H18 its user’s own is unknown', seen);
      if (![200, 204, 409].includes(status) && !refusedBefore)
        breach('H18 answered otherwise', seen);
      return;
    }
    const settled = thing.settled();
    if (
      (status === 200 || status === 204) &&
      !(settled !== undefined && settled.seq < revoked.called.seq)
    ) {
      breach('H17 done though its user was revoked', seen);
    }
  }

  /** H15: each open page has what one that comes now is told first. */
  async #checkStandings(): Promise<void> {
    for (const user of USERS) {
      const open = this.#pages.filter(({ page, looked }) => page.open && looked[0]?.found === user);
      if (open.length === 0) continue;
      const fresh = standingOf(await firstOf(this.hosted, user));
      for (const { browser, page } of open) {
        const has = standingOf(standingAfter(page.live, page.first));
        if (!isDeepStrictEqual(has, fresh))
          breach('H15 stands otherwise than a page that comes now', { browser, has, fresh });
      }
    }
  }

  /** H12: what was reported is what the test had fail, and nothing else. */
  #checkFailures(): void {
    const made = this.#judged.filter(({ outcome }) => outcome === 'failed').length;
    const { errors } = this.hosted;
    const unfound = this.#ofBrowsers
      .flatMap(({ looked }) => looked)
      .filter(({ found }) => found === 'failed').length;
    const others = errors.filter(
      ({ where }) => where !== 'authenticate' && where !== 'browserUser',
    );
    const ofPages = errors.filter(({ where }) => where === 'browserUser').length;
    if (others.length > 0 || ofPages > unfound || errors.length - ofPages > made) {
      breach('H12 reported', {
        made,
        unfound,
        errors: errors.map(({ where, cause }) => [where, `${cause}`]),
      });
    }
  }
}

/** The ids of what a record is, and of its connection. */
function namesIn(record: unknown): string[] {
  const { id, connection } = (record ?? {}) as { id?: unknown; connection?: unknown };
  return [id, connection].filter((each) => typeof each === 'string');
}

/** Where a channel stands: what is open, in order, and who is there, in any. */
const standingOf = ({ pending, assignments, presence }: Lists) => ({
  pending,
  assignments,
  presence: presence.toSorted((one, other) => one.since.localeCompare(other.since)),
});

/** Whether a call is one the server holds for its agent: a waiting call or a request, open. */
const isOpen = ({ tool, sent }: Call): boolean =>
  (tool === 'next_assignment' || tool === 'ask') && isHeld(sent.exchange);

/** Whether an assignment last told so may be told settled as this. */
const isEnd = (state: string, from: 'queued' | 'taken'): boolean =>
  (from === 'taken' ? SETTLED : ['cancelled', 'lost']).includes(state);

const isOverABound = ({ answer }: Call): boolean =>
  answer?.text === HOSTED_TEXT.tooManyCalls ||
  answer?.text === HOSTED_TEXT.tooManyKeys(KEYS_PER_USER);

/** Whether a waiting call was refused: it leaves no mark. */
const wasRefused = (call: Call): boolean =>
  isOverABound(call) ||
  call.answer?.text === HOSTED_TEXT.alreadyOpen ||
  // Told to stop at once, not after it was held.
  (call.answer?.text === HOSTED_TEXT.stop &&
    call.answer.written.step === (call.served?.step ?? call.answer.written.step));

/** Whether a call was answered with a body of its own, not on a stream. */
const hasBody = ({ sent }: Call): boolean => sent.exchange.body !== undefined;

type Command = fc.AsyncCommand<object, World>;

/** A command: what it does to the world, and how a shrunk sequence prints it. */
function command(title: string, run: (world: World) => void | Promise<void>): Command {
  return {
    check: () => true,
    run: (_model, world) => world.step(() => run(world)),
    toString: () => title,
  };
}

/** A command of one session, which does nothing while there is none. */
const ofSession = (title: string, at: number, run: (world: World, session: Session) => void) =>
  command(`${title}(session ${at})`, (world) => {
    const session = world.session(at);
    if (session !== undefined) run(world, session);
  });

const at = fc.nat({ max: 7 });
const browser = fc.constantFrom(...BROWSERS);
const user = fc.constantFrom(...USERS);
const token = fc.constantFrom(...TOKENS);
// Mostly one place: what the agents do to each other they do there.
const key = fc.constantFrom<Key>('k1', 'k1', 'k1', 'k2');
const mostly = fc.oneof(
  { weight: 4, arbitrary: fc.constant(true) },
  { weight: 1, arbitrary: fc.constant(false) },
);
const TIMES = [GRACE_MS, 2000, 10_000, 30_000, 40_000, 90_000, SILENCE_LIMIT_MS];

const weighted = (weight: number, arbitrary: fc.Arbitrary<Command>) => ({ weight, arbitrary });

/** Every command: a feature that adds an event of a hosted cockpit adds its command here. */
const COMMANDS: readonly fc.WeightedArbitrary<Command>[] = [
  weighted(
    6,
    fc.record({ token, key, waits: mostly }).map(({ token, key, waits }) =>
      command(`connect(${token}, ${key}${waits ? ', and waits' : ''})`, async (world) => {
        const session = await world.connect(token, key);
        if (session === undefined || !waits) return;
        world.call(session, 'next_assignment', 'whole', { at: 0, last: true });
      }),
    ),
  ),
  weighted(
    4,
    fc
      .record({ at, sameMark: mostly })
      .map(({ at, sameMark }) =>
        command(`reconnect(${at}, ${sameMark ? 'sameMark' : 'noMark'})`, (world) =>
          world.reconnect(at, sameMark),
        ),
      ),
  ),
  weighted(
    8,
    fc
      .record({ user, key })
      .map(({ user, key }) =>
        command(`assign(${user}, ${key})`, (world) => world.assign(user, key)),
      ),
  ),
  weighted(
    12,
    fc
      .record({
        session: at,
        tool: fc.constantFrom<Tool>(
          'next_assignment',
          'next_assignment',
          'next_assignment',
          'return_check',
          'return_check',
          'fail_assignment',
          'say',
          'ask',
        ),
        how: fc.constantFrom<'whole' | 'bodyHeld' | 'checkHeld'>(
          'whole',
          'whole',
          'whole',
          'bodyHeld',
          'checkHeld',
        ),
        naming: fc.record({ at, last: mostly }),
      })
      .map(({ session, tool, how, naming }) =>
        ofSession(`call ${tool} ${how} ${JSON.stringify(naming)} `, session, (world, of) =>
          world.call(of, tool, how, naming),
        ),
      ),
  ),
  weighted(
    5,
    at.map((at) =>
      command(`waitAgain(${at})`, (world) => {
        const session = world.busySession(at);
        if (session === undefined) return;
        world.call(session, 'next_assignment', 'whole', { at: 0, last: true });
      }),
    ),
  ),
  weighted(
    3,
    at.map((at) => command(`releaseBody(${at})`, (world) => world.release(at))),
  ),
  weighted(
    2,
    at.map((at) => command(`releaseCheck(${at})`, (world) => world.releaseCheck(at))),
  ),
  weighted(
    2,
    at.map((at) => command(`cancel(${at})`, (world) => world.cancel(at))),
  ),
  weighted(
    3,
    at.map((at) => command(`respond(${at})`, (world) => world.respond(at))),
  ),
  weighted(
    1,
    at.map((at) => command(`agentCancels(${at})`, (world) => world.agentCancels(at))),
  ),
  weighted(
    1,
    at.map((at) => command(`streamCloses(${at})`, (world) => world.streamCloses(at))),
  ),
  weighted(
    4,
    fc
      .record({ at, habit: fc.constantFrom<Session['habit']>('at-once', 'late', 'never') })
      .map(({ at, habit }) =>
        ofSession(`pings ${habit} `, at, (_world, session) => {
          session.habit = habit;
        }),
      ),
  ),
  weighted(
    3,
    at.map((at) => command(`answer(${at})`, (world) => world.answer(at))),
  ),
  weighted(
    1,
    at.map((at) => command(`answerLate(${at})`, (world) => world.answerLate(at))),
  ),
  weighted(
    2,
    at.map((at) => ofSession('cut', at, (world, session) => world.cut(session))),
  ),
  weighted(
    3,
    at.map((at) => ofSession('back', at, (world, session) => world.back(session))),
  ),
  weighted(
    4,
    fc
      .record({
        token,
        judging: fc.constantFrom<Judging>('well', 'well', 'fails', 'slow', 'nobody'),
      })
      .map(({ token, judging }) =>
        command(`lookups(${token}, ${judging})`, (world) => world.lookups(token, judging)),
      ),
  ),
  weighted(
    3,
    fc
      .record({ at, well: mostly })
      .map(({ at, well }) =>
        command(`settleLookup(${at}, ${well ? 'well' : 'fails'})`, (world) =>
          world.settleLookup(at, well ? 'yes' : 'failed'),
        ),
      ),
  ),
  weighted(
    3,
    fc
      .record({ token, session: fc.constantFrom(0, 0, 1, 2), call: at })
      .map(({ token, session, call }) =>
        command(`cancelUnjudged(${token}, session ${session}, call ${call})`, (world) =>
          world.cancelUnjudged(token, session, call),
        ),
      ),
  ),
  weighted(
    5,
    browser.map((browser) => command(`pageOpens(${browser})`, (world) => world.pageOpens(browser))),
  ),
  weighted(
    1,
    fc
      .record({ at, how: fc.constantFrom<'closed' | 'reset'>('closed', 'reset') })
      .map(({ at, how }) =>
        command(`pageLeaves(${at}, ${how})`, (world) => world.pageLeaves(at, how)),
      ),
  ),
  weighted(
    2,
    fc
      .record({ at, pongs: fc.boolean() })
      .map(({ at, pongs }) =>
        command(`pagePongs(${at}, ${pongs ? 'yes' : 'no'})`, (world) => world.pagePongs(at, pongs)),
      ),
  ),
  weighted(
    1,
    at.map((at) =>
      command(`anotherRevokedAtABeat(${at})`, (world) => world.anotherRevokedAtABeat(at)),
    ),
  ),
  weighted(
    1,
    fc
      .record({ browser, turns: fc.nat({ max: 20 }) })
      .map(({ browser, turns }) =>
        command(`revokedAsItOpens(${browser}, ${turns})`, (world) =>
          world.revokedAsItOpens(browser, turns),
        ),
      ),
  ),
  weighted(
    1,
    at.map((at) => command(`pageSends(${at})`, (world) => world.pageSends(at))),
  ),
  weighted(
    4,
    fc
      .record({
        browser,
        found: fc.constantFrom<Found | 'slow'>('ann', 'bob', 'nobody', 'failed', 'slow', 'slow'),
      })
      .map(({ browser, found }) =>
        command(`signs(${browser}, ${found})`, (world) => world.signs(browser, found)),
      ),
  ),
  weighted(
    3,
    fc
      .record({
        at,
        found: fc.constantFrom<Found | 'as signed in'>(
          'as signed in',
          'as signed in',
          'as signed in',
          'ann',
          'bob',
          'nobody',
          'failed',
        ),
      })
      .map(({ at, found }) =>
        command(`settleBrowserLookup(${at}, ${found})`, (world) =>
          world.settleBrowserLookup(at, found),
        ),
      ),
  ),
  weighted(
    5,
    fc
      .record({
        browser,
        what: fc.constantFrom<Asked['what']>('respond', 'cancel'),
        at,
        bodyHeld: fc.constantFrom(false, false, false, true),
      })
      .map(({ browser, what, at, bodyHeld }) =>
        command(
          `${what === 'respond' ? 'pageAnswers' : 'pageCancels'}(${browser}, ${at}, ${bodyHeld ? 'bodyHeld' : 'whole'})`,
          (world) => world.pageAsks(browser, what, at, bodyHeld),
        ),
      ),
  ),
  weighted(
    1,
    at.map((at) => command(`leavesRequest(${at})`, (world) => world.leavesRequest(at))),
  ),
  weighted(
    2,
    fc
      .record({ browser, at })
      .map(({ browser, at }) =>
        command(`pageLeavesItsAnswer(${browser}, ${at})`, (world) =>
          world.pageLeavesItsAnswer(browser, at),
        ),
      ),
  ),
  weighted(
    1,
    browser.map((browser) =>
      command(`pagesFlood(${browser})`, (world) => world.pagesFlood(browser)),
    ),
  ),
  weighted(
    1,
    user.map((user) => command(`revoke(${user})`, (world) => world.revoke(user))),
  ),
  weighted(
    1,
    fc
      .constantFrom<'cancelAnother' | 'revoke'>('cancelAnother', 'revoke')
      .map((reentry) => command(`atTheNextSettlement(${reentry})`, (world) => world.arm(reentry))),
  ),
  weighted(
    8,
    fc
      .constantFrom(1, ...TIMES, ...TIMES.map((ms) => ms - 1))
      .map((ms) => command(`pass(${ms})`, (world) => world.pass(ms))),
  ),
];

afterEach(() => {
  vi.useRealTimers();
});

describe('a hosted cockpit, whatever the order of what happens to it', () => {
  it(
    'keeps each place with one agent (H1, H6), tells and gives each assignment as it is (H2 to H4), writes to none unheard (H5), ends a call for a reason and in its time (H7 to H9), leaves nothing to the revoked (H10), holds its bounds (H11), leaves nothing behind (H12), sends a page what was told of its user and that alone (H13 to H15), ends it for a reason and in its time (H16), and has nothing of the revoked or of another’s done for it (H17, H18)',
    async () => {
      const { replayPath } = runOf(GENERATED_TESTS.hostedLoop);
      await checkGenerated(
        GENERATED_TESTS.hostedLoop,
        fc.asyncProperty(
          fc.commands([fc.oneof(...COMMANDS)], {
            size: 'medium',
            ...(replayPath === undefined ? {} : { replayPath }),
          }),
          async (commands) => {
            beginHostedWorlds();
            let failure: unknown;
            try {
              const world = new World();
              await fc.asyncModelRun(() => ({ model: {}, real: world }), commands);
              await world.drain();
            } catch (error) {
              failure = error;
            }
            // The rule broken says more than what the search at the end then finds too.
            await endHostedWorlds().catch((error: unknown) => {
              failure ??= error;
            });
            if (failure !== undefined) throw failure;
          },
        ),
      );
    },
    timeoutOf(GENERATED_TESTS.hostedLoop),
  );
});
