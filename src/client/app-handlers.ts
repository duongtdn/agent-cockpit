import type { CockpitError } from '../shared/cockpit-error.js';

/**
 * Calls each of the app's handlers of an event with a value, each on its
 * own: one that throws stops neither the others nor what the cockpit does
 * next (a reconnection among them). What it threw goes to the console, as
 * the browser reports an event listener's throw.
 *
 * @param handlers - The app's handlers, called in order.
 * @param value - What each receives.
 */
export function callEach<T>(handlers: Iterable<(value: T) => void>, value: T): void {
  for (const handler of handlers) {
    try {
      handler(value);
    } catch (failure) {
      console.error('agent-cockpit: a handler of the app threw:', failure);
    }
  }
}

/** The handlers an app gave a client's `on('error')`. */
export interface ErrorHandlers {
  /** The client's `on`. */
  on(event: 'error', handler: (error: CockpitError) => void): () => void;
  /** Gives each handler an error. */
  report(error: CockpitError): void;
}

/**
 * Creates the handlers of a client's errors.
 *
 * @returns The handlers, none given yet.
 */
export function createErrorHandlers(): ErrorHandlers {
  const handlers = new Set<(error: CockpitError) => void>();
  return {
    on: (_event, handler) => {
      // A handler given twice is two subscriptions, each removed by its own function.
      const subscription = (error: CockpitError): void => handler(error);
      handlers.add(subscription);
      return () => {
        handlers.delete(subscription);
      };
    },
    report: (error) => callEach(handlers, error),
  };
}
