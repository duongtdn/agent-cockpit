/**
 * What a hosted cockpit, or what stands before it, answers a request of a
 * page's: whose the page is, that it is nobody's, or nothing that tells.
 */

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
