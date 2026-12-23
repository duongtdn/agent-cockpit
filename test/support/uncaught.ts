/**
 * What would have ended the process: the test runner listens to it too, and
 * goes on, so that a server that crashed would pass for one that is up.
 */

const EVENTS = ['uncaughtException', 'unhandledRejection'] as const;

/**
 * Runs a step with the runner's own listeners put aside.
 *
 * @param run - The step: it waits for all it caused.
 * @returns What reached `uncaughtException` and `unhandledRejection` meanwhile, by its message.
 */
export async function uncaughtIn(run: () => Promise<void>): Promise<string[]> {
  const found: string[] = [];
  const note = (error: unknown): void => {
    found.push(error instanceof Error ? error.message : String(error));
  };
  const aside = EVENTS.map((event) => [event, process.rawListeners(event)] as const);
  for (const event of EVENTS) {
    process.removeAllListeners(event);
    process.on(event, note);
  }
  try {
    await run();
    // A rejection nobody hears is told once the step that made it is over.
    await new Promise((resolve) => process.nextTick(resolve));
    await new Promise((resolve) => realImmediate(resolve));
  } finally {
    for (const [event, listeners] of aside) {
      process.removeAllListeners(event);
      for (const listener of listeners) process.on(event, listener as (error: unknown) => void);
    }
  }
  return found;
}

/** Taken as the module loads: a test may fake the timers. */
const realImmediate = setImmediate;
