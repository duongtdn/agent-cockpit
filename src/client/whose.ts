import { CockpitError, isCockpitError } from '../shared/cockpit-error.js';
import { VIEWER_HEADER } from '../shared/wire.js';
import { failureOfAnswer } from './wire-error.js';

/** What the cockpit answers a plain GET on a WebSocket's path whose checks pass. */
export const UPGRADE_REQUIRED = 426;

/** What says that nobody is signed in, whoever wrote it. */
const UNAUTHORIZED = 401;

/** Whose a hosted cockpit's page is by now, as an answer to its socket's path tells it. */
export type Whose =
  /** A user's, by the mark of this page for them; no mark in a `426` of a server that gives none. */
  | { readonly is: 'told'; readonly mark: string | undefined }
  /** Nobody's: nobody is signed in. `said` reads the answer's body for its words; it never rejects. */
  | { readonly is: 'nobody'; said(): Promise<CockpitError<'no-user'>> }
  /** It does not tell: a failure, a limit of a proxy's, a server of another kind. */
  | { readonly is: 'untold' };

/**
 * Reads whose a page is by now from the head of an answer to its socket's
 * own path, whatever it refuses. Any `401` says that nobody is signed in: many
 * sites keep their sign-in in a proxy before the app, whose answer is not the
 * cockpit's.
 *
 * @param answer - The answer, its body unread, and left so.
 */
export function whoseOf(answer: Response): Whose {
  if (answer.status === UNAUTHORIZED) return { is: 'nobody', said: () => wordsOf(answer) };
  const mark = answer.headers.get(VIEWER_HEADER) ?? undefined;
  return mark !== undefined || answer.status === UPGRADE_REQUIRED
    ? { is: 'told', mark }
    : { is: 'untold' };
}

/** What a `401` says: the cockpit's own words, or the client's for anybody else's. */
async function wordsOf(answer: Response): Promise<CockpitError<'no-user'>> {
  const failure = await failureOfAnswer(answer);
  return 'error' in failure && isCockpitError(failure.error, 'no-user') ? failure.error : nobody();
}

/** Nobody is signed in. */
export function nobody(): CockpitError<'no-user'> {
  return new CockpitError(
    'no-user',
    'The app knows no user of this browser: the person must sign in.',
  );
}
