import {
  ACTIVITY_HISTORY_PATH,
  ASKS_ANSWER_PATH,
  CHANNEL_CANCEL_PATH,
  CHANNEL_RESPOND_PATH,
  END_PATH,
  FOLLOW_CHANNEL_PATH,
  FOLLOW_SESSIONS_PATH,
  followedActivityOf,
  INTERRUPT_PATH,
  JOBS_PATH,
  keyOfTerminalPath,
  OPEN_PATH,
  OPTIONS_PATH,
  REMOVE_PATH,
  RUN_PATH,
  SEND_PATH,
  SESSIONS_PATH,
  scopeOfFollowAsks,
} from '../../shared/wire.js';

/** The HTTP routes of the cockpit's operations, each on a path of its own. */
type OperationRoute =
  | 'run'
  | 'send'
  | 'open'
  | 'interrupt'
  | 'end'
  | 'remove'
  | 'jobs'
  | 'options'
  | 'sessions'
  | 'history'
  | 'answer'
  | 'respond'
  | 'cancel';

/** Where an HTTP request under the mount goes. */
export type RequestRoute =
  | { readonly route: OperationRoute }
  /** A known path asked with another method: `allow` is the one it takes. */
  | { readonly route: 'wrong-method'; readonly allow: string }
  /** A WebSocket's path asked as a plain request. */
  | { readonly route: 'upgrade-required' }
  /**
   * A GET on a terminal's path: its probe. A browser cannot read why a
   * handshake was refused, so the terminal asks the same path over HTTP,
   * which the same checks and the terminal's switch refuse the same way.
   */
  | { readonly route: 'terminal-probe'; readonly key: string }
  | { readonly route: 'unknown' };

/** Where a WebSocket upgrade under the mount goes. */
export type SocketRoute =
  | { readonly route: 'follow-sessions' }
  /** `scope`: the session's key, or `'*'` for every session. */
  | { readonly route: 'follow-asks'; readonly scope: string }
  | { readonly route: 'follow-channel' }
  /** `after`: the cursor of the last message the page received, on a reconnection. */
  | { readonly route: 'follow-activity'; readonly key: string; readonly after?: string }
  | { readonly route: 'terminal'; readonly key: string };

/** The HTTP paths, each with the one method it takes. */
const REQUEST_PATHS: Readonly<Record<string, { method: string; route: OperationRoute }>> = {
  [RUN_PATH]: { method: 'POST', route: 'run' },
  [SEND_PATH]: { method: 'POST', route: 'send' },
  [OPEN_PATH]: { method: 'POST', route: 'open' },
  [INTERRUPT_PATH]: { method: 'POST', route: 'interrupt' },
  [END_PATH]: { method: 'POST', route: 'end' },
  [REMOVE_PATH]: { method: 'POST', route: 'remove' },
  [JOBS_PATH]: { method: 'GET', route: 'jobs' },
  [OPTIONS_PATH]: { method: 'POST', route: 'options' },
  [SESSIONS_PATH]: { method: 'GET', route: 'sessions' },
  [ACTIVITY_HISTORY_PATH]: { method: 'POST', route: 'history' },
  [ASKS_ANSWER_PATH]: { method: 'POST', route: 'answer' },
  [CHANNEL_RESPOND_PATH]: { method: 'POST', route: 'respond' },
  [CHANNEL_CANCEL_PATH]: { method: 'POST', route: 'cancel' },
};

/**
 * Routes an HTTP request the app gave the handler: every path under the
 * mount is the cockpit's, so one it does not know is `unknown`, never the
 * app's.
 *
 * @param method - The request's method.
 * @param url - The request's URL under the mount, the mount's prefix removed.
 * @returns The route.
 */
export function requestRouteOf(method: string, url: string): RequestRoute {
  const path = pathOf(url);
  const known = Object.hasOwn(REQUEST_PATHS, path) ? REQUEST_PATHS[path] : undefined;
  if (known !== undefined) {
    return method === known.method
      ? { route: known.route }
      : { route: 'wrong-method', allow: known.method };
  }
  const socket = socketRouteOf(url);
  if (socket === undefined) return { route: 'unknown' };
  if (socket.route !== 'terminal') return { route: 'upgrade-required' };
  return method === 'GET'
    ? { route: 'terminal-probe', key: socket.key }
    : { route: 'wrong-method', allow: 'GET' };
}

/**
 * Routes a WebSocket upgrade the app gave the handler.
 *
 * @param url - The request's URL under the mount, the mount's prefix removed.
 * @returns The route; `undefined` for a path the cockpit does not know.
 */
export function socketRouteOf(url: string): SocketRoute | undefined {
  const path = pathOf(url);
  if (path === FOLLOW_SESSIONS_PATH) return { route: 'follow-sessions' };
  if (path === FOLLOW_CHANNEL_PATH) return { route: 'follow-channel' };
  const scope = scopeOfFollowAsks(url);
  if (scope !== undefined) return { route: 'follow-asks', scope };
  const activity = followedActivityOf(url);
  if (activity !== undefined) return { route: 'follow-activity', ...activity };
  const key = keyOfTerminalPath(path);
  return key === undefined ? undefined : { route: 'terminal', key };
}

/** The URL's path, without its query; read as it is, never decoded. */
function pathOf(url: string): string {
  const query = url.indexOf('?');
  return query === -1 ? url : url.slice(0, query);
}
