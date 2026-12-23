/** How long what a page asks of a socket's path may take: over the 10 seconds a hosted app's lookup has. */
const ANSWERED_WITHIN_MS = 15_000;

/** The time a request has, its answer's body included. */
export interface AnswerBound {
  /** The request's: aborted once its time is up, or it is given up. */
  readonly signal: AbortSignal;
  /** The request is over: no timer is left. */
  over(): void;
  /** Gives up what is left of the request; no timer is left. */
  giveUp(): void;
}

/** Bounds a request about to be made: one that hangs would hold back what waits for it. */
export function boundAnswer(): AnswerBound {
  const aborts = new AbortController();
  const timer = setTimeout(() => {
    aborts.abort(new DOMException('No whole answer came within 15 seconds.', 'TimeoutError'));
  }, ANSWERED_WITHIN_MS);
  return {
    signal: aborts.signal,
    over: () => clearTimeout(timer),
    giveUp() {
      clearTimeout(timer);
      aborts.abort();
    },
  };
}
