import type { TimerHandle, Timers } from './idle-timeout.js';

/**
 * How often a watched session's attached terminals are counted, in
 * milliseconds: the longest a person who attaches a terminal of their own
 * waits for a background task's ask held for the app.
 */
export const ATTACH_INTERVAL_MS = 1000;

/** What an attach watch counts with, and whom it tells. */
export interface AttachWatchOptions {
  /** Counts the terminals attached to a session: the host's count. */
  readonly count: (key: string) => Promise<number>;
  /** Called each time a count of a watched session is above none. */
  readonly onAttached: (key: string) => void;
  /** How long between two counts of a session, in milliseconds. */
  readonly intervalMs: number;
  /** The timers: the process's, by default. */
  readonly timers?: Timers;
}

/**
 * Tells when a terminal attaches to a watched session, by counting its
 * terminals now and then: the session host tells of no attach.
 */
export interface AttachWatch {
  /** Counts the session every interval from now on; nothing for one watched already. */
  watch(key: string): void;
  /** Stops counting the session; a count out when it is unwatched is ignored when it settles. */
  unwatch(key: string): void;
  /** Counts a watched session now, its next count a whole interval after; nothing for one unwatched. */
  checkNow(key: string): void;
  /** Stops every count; nothing is watched afterwards. */
  close(): void;
}

/** A watched session: its next count's timer, or whether a count of it is out. */
interface Watch {
  timer?: TimerHandle;
  counting: boolean;
}

const PROCESS_TIMERS: Timers = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Makes an attach watch: one count of a session at a time, the next one an
 * interval after the last settled; a count that fails decides nothing.
 * Its timers keep no process alive.
 *
 * @param options - See {@link AttachWatchOptions}.
 * @returns The watch.
 */
export function createAttachWatch(options: AttachWatchOptions): AttachWatch {
  const { count, onAttached, intervalMs } = options;
  const timers = options.timers ?? PROCESS_TIMERS;
  const watches = new Map<string, Watch>();
  let closed = false;

  const arm = (key: string, watch: Watch) => {
    watch.timer = timers.setTimeout(() => void countNow(key, watch), intervalMs);
    watch.timer.unref?.();
  };

  const countNow = async (key: string, watch: Watch) => {
    delete watch.timer;
    watch.counting = true;
    const attached = await count(key).catch(() => 0);
    watch.counting = false;
    // Unwatched, or watched anew, while it was out: the count speaks for no watch.
    if (watches.get(key) !== watch) return;
    arm(key, watch);
    if (attached > 0) onAttached(key);
  };

  return {
    watch(key) {
      if (closed || watches.has(key)) return;
      const watch: Watch = { counting: false };
      watches.set(key, watch);
      arm(key, watch);
    },
    unwatch(key) {
      const watch = watches.get(key);
      if (watch?.timer !== undefined) timers.clearTimeout(watch.timer);
      watches.delete(key);
    },
    checkNow(key) {
      const watch = watches.get(key);
      if (watch === undefined || watch.counting) return;
      if (watch.timer !== undefined) timers.clearTimeout(watch.timer);
      void countNow(key, watch);
    },
    close() {
      closed = true;
      for (const key of [...watches.keys()]) this.unwatch(key);
    },
  };
}
