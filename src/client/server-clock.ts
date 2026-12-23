/** The server's clock, as a page can read it: its own, set by what the server tells. */
export interface ServerClock {
  /** The time by the server's clock; by the page's own before the server told one. */
  now(): Date;
  /**
   * Takes the time the server told as it wrote a message just received.
   *
   * @param at - The time, ISO 8601; a text that is none changes nothing.
   */
  heard(at: string): void;
}

/**
 * Creates a clock the server has told nothing yet.
 *
 * @returns The clock.
 */
export function createServerClock(): ServerClock {
  /** How far the server's clock is ahead of the page's, in milliseconds. */
  let ahead = 0;
  return {
    now: () => new Date(Date.now() + ahead),
    heard(at) {
      const told = Date.parse(at);
      if (!Number.isNaN(told)) ahead = told - Date.now();
    },
  };
}
