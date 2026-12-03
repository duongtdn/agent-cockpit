import type { ActivityGap, ActivitySnapshot, LiveActivityEvent } from '../shared/activity.js';
import type { CockpitError } from '../shared/cockpit-error.js';
import { type ActivityServerMessage, followActivityPath } from '../shared/wire.js';
import { callEach } from './app-handlers.js';
import type { Connection } from './connection.js';
import { followStream, typedMessageOf } from './follow-stream.js';

/** The client's follow of a key's activity. */
export interface ActivityFollowing {
  /**
   * Follows one key's activity over the wire's WebSocket: each event the
   * cockpit holds of the key, then each new one. Across a drop it
   * reconnects after the last cursor it received: the cockpit replays what
   * the page missed, or, when it no longer holds it, gives a `gap` with
   * where the key stands. On every reconnection the snapshot handler is
   * given where the key stands before any of that connection's events.
   *
   * @param key - The key followed: one with no session yet is followed too.
   * @param handler - Given each event, and each `gap`.
   * @param snapshot - Given where the key stands, at each reconnection.
   * @returns A function that stops following and closes the socket.
   * @throws `TypeError` for a text that is no session key.
   */
  follow(
    key: string,
    handler: (event: LiveActivityEvent | ActivityGap) => void,
    snapshot?: (snapshot: ActivitySnapshot) => void,
  ): () => void;
}

/**
 * Creates the client's follow of the activity.
 *
 * @param report - Told why a follow's connection could not be made.
 */
export function createActivityFollowing(
  connection: Connection,
  report: (error: CockpitError) => void,
): ActivityFollowing {
  return {
    follow(key, handler, snapshot) {
      // Checked at the call: a bad key opens no socket.
      followActivityPath(key);
      let cursor: string | undefined;
      const receive = (message: ActivityServerMessage): void => {
        cursor = message.type === 'activity-opened' ? message.cursor : message.event.cursor;
        if (message.type === 'activity') callEach([handler], message.event);
        else if (message.snapshot !== undefined && snapshot !== undefined) {
          callEach([snapshot], message.snapshot);
        }
      };
      return followStream(
        connection,
        () => followActivityPath(key, cursor),
        { read: activityMessageOf, deliver: receive },
        report,
      );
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
    case 'activity-opened':
      return typeof message.cursor === 'string'
        ? (message as unknown as ActivityServerMessage)
        : undefined;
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
