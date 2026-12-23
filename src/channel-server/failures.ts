import { CockpitError, type CockpitErrorFields } from '../shared/cockpit-error.js';
import { BodyAlreadyReadError } from './body.js';

/** Where an internal failure happened. */
export type FailureSite = CockpitErrorFields['internal-failure']['where'];

/** What an internal failure gives the app: an `internal-failure` error. */
export type InternalFailure = CockpitError<'internal-failure'>;

/** The cockpit's report of internal failures to the app's `error` handlers. */
export interface FailureReport {
  /**
   * Reports a failure: every handler receives it as `internal-failure`; with
   * none, the fallback does. A handler that throws does not stop the others:
   * what it threw goes to the fallback.
   *
   * @param where - Where it happened.
   * @param cause - What was thrown.
   */
  report(where: FailureSite, cause: unknown): void;
  /**
   * Adds a handler.
   *
   * @returns A function that removes it.
   */
  on(handler: (error: InternalFailure) => void): () => void;
}

const MESSAGES: Readonly<Record<FailureSite, string>> = {
  handler:
    "The cockpit's handler failed while serving a browser: it answered 500, or closed the socket.",
  authorize: "The app's authorize threw or rejected: the request was refused.",
  'agent-listener': 'The agent-facing listener failed while serving a hook: it answered 500.',
  'agent-endpoint':
    'The channel failed while serving an agent: the call it made was refused, or the record it made did not reach the app.',
  authenticate:
    "The app's authenticate failed for an agent's token: whether it stands is not known.",
  browserUser: "The app's browserUser failed for a page's request: whose it is, is not known.",
};

/**
 * Creates the report of internal failures: they reach the app, never the
 * wire, where they would show the server's inside.
 *
 * @param fallback - Receives each failure while the app has no handler
 * (the console, by default), and what a handler throws.
 */
export function createFailureReport(
  fallback: (error: unknown) => void = (error) => console.error(error),
): FailureReport {
  const handlers = new Set<(error: InternalFailure) => void>();
  return {
    report(where, cause) {
      // The app's to mend, by what it says: told in the message itself.
      const message = cause instanceof BodyAlreadyReadError ? cause.message : MESSAGES[where];
      const error = new CockpitError('internal-failure', message, { where, cause });
      if (handlers.size === 0) return fallback(error);
      for (const handler of handlers) {
        try {
          handler(error);
        } catch (thrown) {
          fallback(thrown);
        }
      }
    },
    on(handler) {
      // A handler given twice is two subscriptions, each removed by its own function.
      const subscription = (error: InternalFailure): void => handler(error);
      handlers.add(subscription);
      return () => {
        handlers.delete(subscription);
      };
    },
  };
}
