import type { AgentSession } from '../support/agent-session.ts';
import { form, pressOnDialog, type ScreenSignal, shows } from './dialog-keys.ts';

/**
 * Keys on a form an MCP server asks for in the agent's terminal (the test
 * server's roof form), as a person presses them. What the form draws as the
 * keys move through it is held here as signals of the same kind as the
 * module's: the roof form is the test server's, its layout the agent's.
 */

/** The roof form's choice `flat`, once the person's key reached it. */
const flatChosen: ScreenSignal = {
  kind: 'screen',
  name: 'roof-flat-chosen',
  what: "the roof form's choice flat marked",
  words: ['◯ flat'],
};

/** The roof form with `flat` as its answer, ready to be accepted. */
const flatAnswered: ScreenSignal = {
  kind: 'screen',
  name: 'roof-flat-answered',
  what: 'the roof form holding flat as its answer',
  words: ['Roof*: flat'],
};

/** The roof form's Accept button, selected. */
const acceptSelected: ScreenSignal = {
  kind: 'screen',
  name: 'roof-accept-selected',
  what: "the roof form's Accept selected",
  words: ['❯ Accept'],
};

/** The roof form's Decline button, selected. */
const declineSelected: ScreenSignal = {
  kind: 'screen',
  name: 'roof-decline-selected',
  what: "the roof form's Decline selected",
  words: ['❯ Decline'],
};

/** Accepts the roof form shown in the terminal with `flat`, as a person does. */
export async function acceptFlat(session: AgentSession): Promise<void> {
  await pressOnDialog(session, 'Right', (screen) => shows(screen ?? '', flatChosen));
  await pressOnDialog(session, 'Enter', (screen) => shows(screen ?? '', flatAnswered));
  await pressOnDialog(session, 'Enter', (screen) => !shows(screen ?? '', form));
}

/** Declines the roof form shown in the terminal, as a person does. */
export async function decline(session: AgentSession): Promise<void> {
  await pressOnDialog(session, 'Down', (screen) => shows(screen ?? '', acceptSelected));
  await pressOnDialog(session, 'Right', (screen) => shows(screen ?? '', declineSelected));
  await pressOnDialog(session, 'Enter', (screen) => !shows(screen ?? '', form));
}

/** Cancels a form shown in the terminal with Esc, as a person does. */
export async function cancelByEsc(
  session: AgentSession,
  shown: ScreenSignal = form,
): Promise<void> {
  await pressOnDialog(session, 'Escape', (screen) => !shows(screen ?? '', shown));
}
