// Starts a cockpit from the installed package, as an app's server does: with
// the terminal off, then on. Prints one JSON line: what each start did.
import { createCockpit } from '@duongtdn/agent-cockpit';
import { claudeCode } from '@duongtdn/agent-cockpit/claude-code';

/** Starts a cockpit with the terminal's switch given, and closes it. */
async function start(terminal) {
  try {
    const cockpit = await createCockpit({
      name: `install-${terminal}`,
      directory: process.cwd(),
      driver: claudeCode(),
      jobs: [],
      terminal,
    });
    await cockpit.close();
    return { started: true };
  } catch (error) {
    return { code: error.code, message: error.message };
  }
}

console.log(JSON.stringify({ off: await start('off'), on: await start('on') }));
