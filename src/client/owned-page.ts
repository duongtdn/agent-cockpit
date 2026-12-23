import { CockpitError } from '../shared/cockpit-error.js';
import { type ChannelServerMessage, followChannelPathOf } from '../shared/wire.js';
import { type AnswerBound, boundAnswer } from './answer-bound.js';
import type { Connection, Pause } from './connection.js';
import type { ChannelStream } from './follow-channel.js';
import { followStream, type Stream, type StreamReader } from './follow-stream.js';
import { isShown, watchLooks } from './page-looks.js';
import { nobody, type Whose, whoseOf } from './whose.js';

/** The first wait before a question no answer told is asked again; it doubles each time. */
const FIRST_WAIT_MS = 1000;
/** The longest: a limiter that refuses is not pressed. */
const LONGEST_WAIT_MS = 30_000;

/** A hosted cockpit's page: what it is followed by and what it sends by, both for its one user alone. */
export interface OwnedPage {
  /** The channel's stream. */
  readonly stream: ChannelStream;
  /** Sends a request of the page's, while nothing says that its user may be gone. */
  readonly request: Connection['request'];
}

/** What a page tells its app. */
export interface OwnedPageEvents {
  /** Told why a connection could not be made, and that the page is its user's no more (`no-user`). */
  report(error: CockpitError): void;
  /** Told at each connection, once every follower had all of its first message. */
  connected(): void;
}

/** The page while anyone follows it. */
interface Following {
  readonly stream: Stream;
  readonly stopWatching: () => void;
  /** Whether the first message of the socket there is now was taken. */
  isConnected: boolean;
  /** How many first messages were taken. */
  connections: number;
  /** Whether the page was looked at, and not hidden, since the last question was asked: one is asked as soon as may be. */
  isDue: boolean;
  /** The question on its way: whose the page is by now. A `401` ends it once its words were read. */
  question: Question | undefined;
  /** What is left of the time to say why a socket did not open. */
  explanation: AnswerBound | undefined;
  /** The wait before it is asked again, once its answer did not tell. */
  wait: ReturnType<typeof setTimeout> | undefined;
  /** How many such waits there were, one after the other. */
  waits: number;
}

/** Whose the page is by now, asked of its socket's path with the browser's cookie of that moment. */
interface Question {
  /** The connection it was asked beside. */
  readonly connection: number;
  /** The time it has. */
  readonly bound: AnswerBound;
}

/**
 * Keeps whose a hosted cockpit's page is. A browser has one cookie for all its
 * tabs, so a page opened by one person may connect again as another: it stays
 * the user's it first connected as, by the mark that connection's first
 * message carried, and is given nothing and sends nothing of anyone else's.
 * An open socket is judged by the cookie it came with, so a page looked at
 * again asks: never two questions at once, and none but while it is connected.
 *
 * All of it is in three things: `owner`, `access` and `following`.
 *
 * | The page is        | `owner` | `access`  | `following`          |
 * | ------------------ | ------- | --------- | -------------------- |
 * | idle               | none    | any       | none                 |
 * | connecting         | none    | `open`    | there, not connected |
 * | following          | known   | `open`    | there, connected     |
 * | down               | known   | `open`    | there, not connected |
 * | refused            | any     | `refused` | there, not connected |
 * | another's, for good | known   | `ended`   | none                 |
 * | stopped            | known   | any       | none                 |
 *
 * `refused` is from a `401` until the next first message, whoever follows
 * meanwhile: somebody else may have signed in by now. The question whose the
 * page is belongs to one `following`, and ends with it.
 *
 * @param connection - How the page reaches the cockpit.
 * @param events - See {@link OwnedPageEvents}.
 */
export function createOwnedPage(connection: Connection, events: OwnedPageEvents): OwnedPage {
  const path = followChannelPathOf(randomText());
  /** Whom the page is of, once a first message told: a mark, or none from a server that gives none. */
  let owner: { readonly mark: string | undefined } | undefined;
  let access: 'open' | 'refused' | 'ended' = 'open';
  let following: Following | undefined;
  /** What rejects each request that waits to be made again. */
  const pauses = new Set<() => void>();

  /** The page sends nothing from now on: what waits to is not sent. */
  const close = (to: 'refused' | 'ended'): void => {
    access = to;
    for (const cut of [...pauses]) cut();
  };

  /** Nobody follows any more: nothing waits, and what is still on its way tells nothing. */
  const stops = (now: Following): void => {
    following = undefined;
    now.stream.stop();
    now.stopWatching();
    clearTimeout(now.wait);
    now.explanation?.giveUp();
    if (now.question !== undefined) isOver(now, now.question);
  };

  const isOver = (now: Following, question: Question): void => {
    question.bound.giveUp();
    now.question = undefined;
  };

  const ends = (): void => {
    close('ended');
    if (following !== undefined) stops(following);
    events.report(anotherUser());
  };

  /** Whether an answer names another than the page's owner. One that names nobody tells nothing. */
  const isAnothers = (whose: Whose): boolean =>
    whose.is === 'told' &&
    whose.mark !== undefined &&
    owner?.mark !== undefined &&
    whose.mark !== owner.mark;

  const takesFirst = (now: Following, mark: string | undefined, give: () => void): void => {
    if (owner !== undefined && owner.mark !== mark) {
      ends();
      return;
    }
    owner = { mark };
    access = 'open';
    now.isConnected = true;
    now.connections += 1;
    give();
    // A follower may have stopped the last, itself, within that message; so may one that is told it is connected.
    if (following === now) events.connected();
    if (following === now) asksIfDue(now);
  };

  const wentDown = (now: Following): void => {
    now.isConnected = false;
    clearTimeout(now.wait);
  };

  const looked = (now: Following): void => {
    now.isDue = true;
    asksIfDue(now);
  };

  /** While the page is down, or a question is on its way, one that is due waits for the end of it. */
  const asksIfDue = (now: Following): void => {
    if (now.isDue && now.isConnected && now.question === undefined) asks(now);
  };

  const asks = (now: Following): void => {
    clearTimeout(now.wait);
    now.isDue = false;
    const question: Question = { connection: now.connections, bound: boundAnswer() };
    now.question = question;
    connection
      .ask(path, question.bound.signal)
      .then(whoseOf, (): Whose => ({ is: 'untold' }))
      .then((whose) => answered(now, question, whose));
  };

  const answered = (now: Following, question: Question, whose: Whose): void => {
    // Given up, or of before the last follower stopped.
    if (now.question !== question) return;
    const isOfThisConnection = now.isConnected && question.connection === now.connections;
    if (whose.is !== 'untold') now.waits = 0;
    if (whose.is === 'nobody' && isOfThisConnection) {
      void refuses(now, question, whose.said);
      return;
    }
    isOver(now, question);
    if (isAnothers(whose)) {
      ends();
      return;
    }
    // The stream tells what is so of a page that is down.
    if (!now.isConnected) return;
    // Nobody was signed in before this connection, which somebody was let in by: asked anew.
    if (whose.is === 'nobody') now.isDue = true;
    if (now.isDue) asks(now);
    else if (whose.is === 'untold' && isOfThisConnection && isShown()) waits(now);
  };

  const waits = (now: Following): void => {
    const ms = Math.min(FIRST_WAIT_MS * 2 ** now.waits, LONGEST_WAIT_MS);
    now.waits += 1;
    now.wait = setTimeout(() => asks(now), ms);
  };

  /**
   * Nobody is signed in, though the socket is open: the page is as after a
   * socket refused, from the answer's head on. The stream is tried again
   * once that was told, so that it is never told of a later connection.
   */
  const refuses = async (
    now: Following,
    question: Question,
    said: () => Promise<CockpitError>,
  ): Promise<void> => {
    close('refused');
    wentDown(now);
    now.stream.disconnect();
    const error = await said();
    if (now.question !== question) return;
    isOver(now, question);
    now.stream.reconnectLater();
    events.report(error);
  };

  /** Why a socket did not open: its answer may say that the page's user is gone. */
  const explainFailedSocket: Connection['explainFailedSocket'] = async (asked) => {
    const now = following;
    const bound = boundAnswer();
    if (now !== undefined) now.explanation = bound;
    try {
      const answer = await connection.ask(asked, bound.signal);
      const whose = whoseOf(answer);
      if (following !== now) return undefined;
      if (isAnothers(whose)) {
        ends();
        return undefined;
      }
      if (whose.is !== 'nobody') return await connection.explain(asked, answer);
      close('refused');
      return await whose.said();
    } catch (error) {
      return error as CockpitError;
    } finally {
      bound.over();
    }
  };

  const follow = (reader: StreamReader<ChannelServerMessage>): (() => void) => {
    if (access === 'ended') return () => {};
    const now: Following = {
      isConnected: false,
      connections: 0,
      isDue: false,
      question: undefined,
      explanation: undefined,
      wait: undefined,
      waits: 0,
      stream: followStream(
        { ...connection, explainFailedSocket },
        path,
        {
          read: reader.read,
          deliver: (message) => {
            const give = (): void => reader.deliver(message);
            if (message.type === 'channel') takesFirst(now, markOf(message.viewer), give);
            else give();
          },
          dropped: () => wentDown(now),
        },
        events.report,
      ),
      stopWatching: watchLooks({
        looked: () => looked(now),
        left: () => {
          now.isDue = false;
          clearTimeout(now.wait);
        },
      }),
    };
    following = now;
    return () => {
      if (following === now) stops(now);
    };
  };

  const pause: Pause = (ms) =>
    new Promise((resolve, reject) => {
      if (access !== 'open') return reject(refusalBy(access));
      const cut = (): void => {
        clearTimeout(timer);
        pauses.delete(cut);
        reject(refusalBy(access));
      };
      const timer = setTimeout(() => {
        pauses.delete(cut);
        resolve();
      }, ms);
      pauses.add(cut);
    });

  return {
    stream: {
      follow,
      joined() {
        if (access === 'ended') events.report(anotherUser());
        return access === 'open';
      },
    },
    async request(to, init) {
      if (access !== 'open') throw refusalBy(access);
      return await connection.request(to, init, pause);
    },
  };
}

/** The text a page is told by whose it is: 128 random bits, in hex. */
function randomText(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A first message's mark, as the wire gave it. */
function markOf(viewer: unknown): string | undefined {
  return typeof viewer === 'string' ? viewer : undefined;
}

const refusalBy = (access: 'open' | 'refused' | 'ended'): CockpitError<'no-user'> =>
  access === 'ended' ? anotherUser() : nobody();

function anotherUser(): CockpitError<'no-user'> {
  return new CockpitError(
    'no-user',
    'The browser is signed in as another user than the one this page was opened by: reload the page.',
  );
}
