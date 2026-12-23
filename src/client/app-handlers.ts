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

/** The handlers an app gave for one event. */
export interface AppHandlers<T> {
  /**
   * Adds a handler. One given twice is two subscriptions, each removed by its
   * own function.
   *
   * @returns A function that removes it.
   */
  add(handler: (value: T) => void): () => void;
  /** Gives each handler a value, as {@link callEach} does. */
  tell(value: T): void;
}

/**
 * Creates the handlers of an event.
 *
 * @returns The handlers, none given yet.
 */
export function createAppHandlers<T>(): AppHandlers<T> {
  const handlers = new Set<(value: T) => void>();
  return {
    add(handler) {
      const subscription = (value: T): void => handler(value);
      handlers.add(subscription);
      return () => {
        handlers.delete(subscription);
      };
    },
    tell: (value) => callEach(handlers, value),
  };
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
  const { add, tell } = createAppHandlers<CockpitError>();
  return { on: (_event, handler) => add(handler), report: tell };
}
