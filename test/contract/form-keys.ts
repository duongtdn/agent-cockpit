import type { AgentSession } from '../support/agent-session.ts';
import { FORM_SHOWN } from '../support/elicitations.ts';
import { pressOnDialog } from './dialog-keys.ts';

/**
 * Keys on a form an MCP server asks for in the agent's terminal (the test
 * server's roof form), as a person presses them.
 */

/** Accepts the roof form shown in the terminal with `flat`, as a person does. */
export async function acceptFlat(session: AgentSession): Promise<void> {
  await pressOnDialog(session, 'Right', (screen) => screen?.includes('◯ flat') === true);
  await pressOnDialog(session, 'Enter', (screen) => screen?.includes('Roof: flat') === true);
  await pressOnDialog(session, 'Enter', (screen) => screen?.includes(FORM_SHOWN) === false);
}

/** Declines the roof form shown in the terminal, as a person does. */
export async function decline(session: AgentSession): Promise<void> {
  await pressOnDialog(session, 'Down', (screen) => screen?.includes('❯ Accept') === true);
  await pressOnDialog(session, 'Right', (screen) => screen?.includes('❯ Decline') === true);
  await pressOnDialog(session, 'Enter', (screen) => screen?.includes(FORM_SHOWN) === false);
}

/** Cancels a form shown in the terminal with Esc, as a person does. */
export async function cancelByEsc(session: AgentSession, shown = FORM_SHOWN): Promise<void> {
  await pressOnDialog(session, 'Escape', (screen) => screen?.includes(shown) === false);
}
