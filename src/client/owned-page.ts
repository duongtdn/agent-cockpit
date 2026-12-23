import { CockpitError } from '../shared/cockpit-error.js';
import { followChannelPathOf } from '../shared/wire.js';
import type { Connection, Pause } from './connection.js';
import type { ChannelStream, ChannelStreamMessage } from './follow-channel.js';
import { followStream, type Stream, type StreamReader } from './follow-stream.js';
import { nobody, type Whose, whoseOf } from './whose.js';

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

/** The page's stream while anyone follows it. */
interface Following {
  readonly stream: Stream;
  /** Whether the first message of the socket there is now was taken. */
  isConnected: boolean;
}

/**
 * Keeps whose a hosted cockpit's page is. A browser has one cookie for all its
 * tabs, so a page opened by one person may connect again as another: it stays
 * the user's it first connected as, by the mark that connection's first
 * message carried, and is given nothing and sends nothing of anyone else's.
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
 * meanwhile: somebody else may have signed in by now.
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

  const stops = (): void => {
    following?.stream.stop();
    following = undefined;
  };

  const ends = (): void => {
    close('ended');
    stops();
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
    give();
    // A follower may have stopped the last, itself, within that message.
    if (following === now) events.connected();
  };

  /** Why a socket did not open: its answer may say that the page's user is gone. */
  const explainFailedSocket: Connection['explainFailedSocket'] = async (asked) => {
    const now = following;
    let answer: Response;
    try {
      answer = await connection.ask(asked);
    } catch (error) {
      return error as CockpitError;
    }
    const whose = await whoseOf(answer);
    if (following !== now) return undefined;
    if (isAnothers(whose)) {
      ends();
      return undefined;
    }
    if (whose.is !== 'nobody') return await connection.explain(asked, answer);
    close('refused');
    return whose.error;
  };

  const follow = (reader: StreamReader<ChannelStreamMessage>): (() => void) => {
    if (access === 'ended') return () => {};
    const now: Following = {
      isConnected: false,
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
          dropped: () => {
            now.isConnected = false;
          },
        },
        events.report,
      ),
    };
    following = now;
    return () => {
      if (following === now) stops();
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
