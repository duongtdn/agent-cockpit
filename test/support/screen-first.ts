import { fileURLToPath } from 'node:url';
import type { Driver } from '../../src/server/driver.ts';

/**
 * What the session's command does once the kept screen is drawn: waits for
 * a line, with no agent and no hook (what the real agent does at a start-up
 * dialog); or runs the agent the given driver launches, which draws
 * nothing over the screen (the fake agent).
 */
export type AfterTheScreen = 'wait' | 'agent';

/**
 * Gives a driver that is the given one in every member but its launch's
 * command, which first draws a screen of Claude Code kept as a fixture
 * (`test/fixtures/screens/<screen>.txt`), then does what `then` says. The
 * driver's own launch still runs (its settings, its hooks' address), so
 * that the session is the given driver's in all but what its terminal
 * shows first; the screen is read as the given driver reads it.
 *
 * @param driver - The driver whose sessions these are.
 * @param screen - The kept screen's name, without `.txt`.
 * @param then - See {@link AfterTheScreen}.
 * @returns The driver.
 */
export function screenFirst(driver: Driver, screen: string, then: AfterTheScreen): Driver {
  const drawn = fileURLToPath(new URL(`../fixtures/screens/${screen}.txt`, import.meta.url));
  return {
    ...driver,
    async launch(launch) {
      const command = await driver.launch(launch);
      const args =
        then === 'wait'
          ? ['-c', 'cat "$0"; read answer', drawn]
          : ['-c', 'cat "$0"; exec "$@"', drawn, command.command, ...command.args];
      return { ...command, command: 'sh', args };
    },
  };
}
