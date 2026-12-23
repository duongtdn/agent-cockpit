import type {
  ActivityGap,
  ActivityHistoryOptions,
  ActivityPage,
  ActivitySnapshot,
  LiveActivityEvent,
} from '../shared/activity.js';
import type { CockpitError } from '../shared/cockpit-error.js';
import { isSessionKey } from '../shared/session.js';
import {
  ACTIVITY_HISTORY_PATH,
  type ActivityServerMessage,
  followActivityPath,
  type HistoryBody,
} from '../shared/wire.js';
import { callEach } from './app-handlers.js';
import type { Connection } from './connection.js';
import { followStream, typedMessageOf } from './follow-stream.js';

/** The client's reading of the activity: a key's followed live, and its history. */
export interface ClientActivity {
  /**
   * Follows one key's activity over the wire's WebSocket: each event the
   * cockpit holds of the key, then each new one. Across a drop it
   * reconnects after the last cursor it received: the cockpit replays what
   * the page missed, or, when it no longer holds it, gives a `gap` with
   * where the key stands. On every connection, the first included, the
   * snapshot handler is given where the key stands before any of that
   * connection's events, its `cursor` the place they follow: what
   * `history(key, { before: snapshot.cursor })` ends through.
   *
   * @param key - The key followed: one with no session yet is followed too.
   * @param handler - Given each event, and each `gap`.
   * @param snapshot - Given where the key stands, at each connection.
   * @returns A function that stops following and closes the socket.
   * @throws `TypeError` for a text that is no session key.
   */
  follow(
    key: string,
    handler: (event: LiveActivityEvent | ActivityGap) => void,
    snapshot?: (snapshot: ActivitySnapshot) => void,
  ): () => void;
  /**
   * Reads a page of a key's history, as the server's
   * `cockpit.activity.history` does.
   *
   * @param key - The unit of work's key.
   * @param options - Where the page ends (a page's `before`, or a live
   * cursor: an event's, a snapshot's, a gap's); one conversation; a task.
   * @returns The page, oldest first; its `before` while older history remains.
   * @throws `TypeError` (rejected, no request made) for a text that is no session key.
   * @throws `CockpitError` as the server's throws it (`unknown-key`,
   * `unknown-id`), and as every request's (`no-token`, `unreachable`,
   * `refused`).
   */
  history(key: string, options?: ActivityHistoryOptions): Promise<ActivityPage>;
}

/**
 * Creates the client's reading of the activity.
 *
 * @param report - Told why a follow's connection could not be made.
 */
export function createClientActivity(
  connection: Connection,
  report: (error: CockpitError) => void,
): ClientActivity {
  return {
    async history(key, options = {}) {
      if (!isSessionKey(key)) throw new TypeError(`${JSON.stringify(key)} is no session key.`);
      const body: HistoryBody = { key, ...options };
      return (await connection.request(ACTIVITY_HISTORY_PATH, {
        method: 'POST',
        body,
      })) as ActivityPage;
    },
    follow(key, handler, snapshot) {
      // Checked at the call: a bad key opens no socket.
      followActivityPath(key);
      let cursor: string | undefined;
      const receive = (message: ActivityServerMessage): void => {
        cursor = message.type === 'activity-opened' ? message.cursor : message.event.cursor;
        if (message.type === 'activity') callEach([handler], message.event);
        else if (snapshot !== undefined) callEach([snapshot], message.snapshot);
      };
      return followStream(
        connection,
        () => followActivityPath(key, cursor),
        { read: activityMessageOf, deliver: receive },
        report,
      ).stop;
    },
  };
}

/**
 * A message of the activity's socket; `undefined` for anything else, which
 * is skipped: a message that carries no cursor of the server's moves none.
 *
 * @param data - A message event's data.
 */
export function activityMessageOf(data: unknown): ActivityServerMessage | undefined {
  const message = typedMessageOf(data);
  switch (message?.type) {
    case 'activity-opened': {
      const snapshot = message.snapshot as Readonly<Record<string, unknown>> | null | undefined;
      return typeof message.cursor === 'string' &&
        typeof snapshot === 'object' &&
        snapshot !== null &&
        typeof snapshot.cursor === 'string'
        ? (message as unknown as ActivityServerMessage)
        : undefined;
    }
    case 'activity': {
      const event = message.event as Readonly<Record<string, unknown>> | null | undefined;
      return typeof event === 'object' && event !== null && typeof event.cursor === 'string'
        ? (message as unknown as ActivityServerMessage)
        : undefined;
    }
    default:
      return undefined;
  }
}
