import { CockpitError } from '../shared/cockpit-error.js';
import { VIEWER_HEADER } from '../shared/wire.js';
import { failureOfAnswer } from './wire-error.js';

/** What the cockpit answers a plain GET on a WebSocket's path whose checks pass. */
export const UPGRADE_REQUIRED = 426;

/** What says that nobody is signed in, whoever wrote it. */
const UNAUTHORIZED = 401;

/** Whose a hosted cockpit's page is by now, as an answer to its socket's path tells it. */
export type Whose =
  /** A user's, by the mark of this page for them; no mark from a server that gives none. */
  | { readonly is: 'told'; readonly mark: string | undefined }
  /** Nobody's: nobody is signed in. */
  | { readonly is: 'nobody'; readonly error: CockpitError<'no-user'> }
  /** It does not tell: a limit, a failure, a server of another kind. */
  | { readonly is: 'untold' };

/**
 * Reads whose a page is by now from an answer to its socket's own path. Any
 * `401` says that nobody is signed in: many sites keep their sign-in in a
 * proxy before the app, whose answer is not the cockpit's.
 *
 * @param answer - The answer, its body unread; it is read for a `401` alone.
 */
export async function whoseOf(answer: Response): Promise<Whose> {
  if (answer.status === UPGRADE_REQUIRED) {
    return { is: 'told', mark: answer.headers.get(VIEWER_HEADER) ?? undefined };
  }
  if (answer.status !== UNAUTHORIZED) return { is: 'untold' };
  const failure = await failureOfAnswer(answer);
  const said = 'error' in failure && failure.error.code === 'no-user' ? failure.error : undefined;
  return { is: 'nobody', error: (said as CockpitError<'no-user'> | undefined) ?? nobody() };
}

/** Nobody is signed in. */
export function nobody(): CockpitError<'no-user'> {
  return new CockpitError(
    'no-user',
    'The app knows no user of this browser: the person must sign in.',
  );
}
