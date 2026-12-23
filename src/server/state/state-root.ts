import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/** The folder under the user's state root that holds every app's state folder. */
const COCKPIT_FOLDER = 'agent-cockpit';

/**
 * Gives the cockpit's default state root, which holds every app's state
 * folder: `agent-cockpit` under `$XDG_STATE_HOME`, by default and when it is
 * not an absolute path `~/.local/state`.
 *
 * @param environment - The server's environment.
 * @returns Its absolute path.
 */
export function cockpitStateRoot(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return join(stateRoot(environment), COCKPIT_FOLDER);
}

function stateRoot(environment: Readonly<Record<string, string | undefined>>): string {
  const xdg = environment.XDG_STATE_HOME;
  return xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'state');
}
