import type { AgentSession, TranscriptEntry } from '../support/agent-session.ts';
import { cameTrue, eventually } from '../support/eventually.ts';
import { PATIENCE, POLL } from '../support/patience.ts';
import { pinnedAgentVersion } from '../support/real-agent/binary.ts';

/**
 * The agent's details a row depends on, in one place: the words its dialogs
 * and its transcript show (the signals), the options of a dialog by role, and
 * the keys on a dialog, as a person presses them, for the driver's rows. A
 * row names a signal and a role; it holds no wording, no option number and no
 * direction of its own. When the agent words something otherwise, this is the
 * one file to change.
 */

/** What an agent's words are compared in: case folded, every run of white space one space. */
function matched(text: string): string {
  return text.toLowerCase().replace(/\s+/gu, ' ').trim();
}

/** The arguments of a parameterized signal, by name. */
export type SignalArgs = Readonly<Record<string, string | number>>;

/** Which row of a dialog a role is: the nth row (the first by default) whose text starts with a word. */
export interface OptionRule {
  /** The word an option row's text starts with. */
  readonly lead: string;
  /** Which of the rows led by it, from 1. */
  readonly nth?: number;
}

/** Something the agent draws on its screen, by name, with the words it is drawn with. */
export interface ScreenSignal {
  readonly kind: 'screen';
  readonly name: string;
  /** What a row needs it for, in one phrase: it is said to the person when the signal does not show. */
  readonly what: string;
  /**
   * The words, any one of which is enough; or, for a parameterized signal,
   * a function from its named arguments to them.
   */
  readonly words: readonly string[] | ((args: SignalArgs) => readonly string[]);
  /** The names of the arguments of a parameterized signal. */
  readonly params?: readonly string[];
  /** The words of a parameterized signal that do not depend on its arguments, which no row may write. */
  readonly fixed?: readonly string[];
  /** The options of a dialog, by role. */
  readonly options?: Readonly<Record<string, OptionRule>>;
}

/** Something the agent writes in its transcript, by name, with the text it is written as. */
export interface RecordSignal {
  readonly kind: 'record';
  readonly name: string;
  /** What a row needs it for, in one phrase. */
  readonly what: string;
  /** The texts, any one of which is enough. */
  readonly words: readonly string[];
  /** `exact`: the whole text is one of the words; `stem`: the text starts with one of them. */
  readonly match: 'exact' | 'stem';
  /** The entries read, by their type: `user` by default. */
  readonly sides?: readonly ('user' | 'system')[];
}

/**
 * A tool's permission dialog: a command's asks to proceed, a file tool's
 * asks to create or to make an edit.
 */
export const permission: ScreenSignal = {
  kind: 'screen',
  name: 'permission',
  what: "a tool's permission dialog",
  words: ['Do you want to proceed?', 'Do you want to create', 'Do you want to make this edit'],
  options: {
    yes: { lead: 'Yes' },
    'yes-remember': { lead: 'Yes', nth: 2 },
    'yes-and-switch-mode': { lead: 'Yes', nth: 3 },
    no: { lead: 'No' },
  },
};

/** The dialog that asks whether to trust the folder the agent was started in. */
export const trustFolder: ScreenSignal = {
  kind: 'screen',
  name: 'trust-folder',
  what: "the start-up dialog that asks to trust the session's folder",
  words: ['Yes, I trust this folder'],
  options: { yes: { lead: 'Yes' }, no: { lead: 'No' } },
};

/** The warning the agent shows, before anything, when it starts in a mode that asks for nothing and the person has not accepted it. */
export const bypassWarning: ScreenSignal = {
  kind: 'screen',
  name: 'bypass-warning',
  what: 'the start-up warning of the mode that asks for no approval',
  words: ['WARNING: Claude Code running in Bypass Permissions mode'],
  options: { yes: { lead: 'Yes' }, no: { lead: 'No' } },
};

/** The question the agent asks, at start-up, about an API key it found in the environment. */
export const apiKeyQuestion: ScreenSignal = {
  kind: 'screen',
  name: 'api-key-question',
  what: 'the start-up question about a custom API key',
  words: ['Do you want to use this API key?'],
  options: { yes: { lead: 'Yes' }, no: { lead: 'No' } },
};

/** The first screen of a first run: which colors the terminal gets. */
export const themePicker: ScreenSignal = {
  kind: 'screen',
  name: 'theme-picker',
  what: "the first run's choice of a theme",
  words: ['Choose the text style that looks best with your terminal'],
};

/** The screen of a first run that tells what the agent can get wrong, after the theme. */
export const securityNotes: ScreenSignal = {
  kind: 'screen',
  name: 'security-notes',
  what: "the first run's security notes",
  words: ['Security notes:'],
};

/** What the agent says when its server-side check of a command cannot run, in the mode that depends on it. */
export const autoModeCheck: ScreenSignal = {
  kind: 'screen',
  name: 'auto-mode-check',
  what: "the notice that the auto mode's server-side check cannot run",
  words: ['enter to stay in auto mode'],
};

/** The ask the agent shows when a sandboxed command reaches for a host the sandbox does not allow. */
export const networkAsk: ScreenSignal = {
  kind: 'screen',
  name: 'network-ask',
  what: "the ask about a sandboxed command's request to a host",
  words: ['Network request outside of sandbox'],
  options: { yes: { lead: 'Yes' }, no: { lead: 'No' } },
};

/** The question the agent asks the person (`AskUserQuestion`), by what it offers below its options. */
export const question: ScreenSignal = {
  kind: 'screen',
  name: 'question',
  what: "the agent's question to the person",
  words: ['Type something else'],
};

/** The option of a question's dialog that leaves the question to talk about it. */
export const chatAboutThis: ScreenSignal = {
  kind: 'screen',
  name: 'chat-about-this',
  what: "the option of a question's dialog that turns to a talk",
  words: ['Chat about this'],
};

/** The plan the agent asks to have approved, with the mode each approval leads to. */
export const plan: ScreenSignal = {
  kind: 'screen',
  name: 'plan',
  what: "the dialog that asks to approve the agent's plan",
  words: ['Would you like to proceed?'],
  options: {
    'yes-auto': { lead: 'Yes' },
    'yes-default': { lead: 'Yes', nth: 2 },
    amend: { lead: 'Tell Claude' },
  },
};

/** What the agent asks to leave plan mode when it wrote no plan. */
export const exitPlan: ScreenSignal = {
  kind: 'screen',
  name: 'exit-plan',
  what: 'the dialog that asks to leave plan mode, no plan written',
  words: ['Exit plan mode?'],
  options: { yes: { lead: 'Yes' }, no: { lead: 'No' } },
};

/** What the agent draws when an MCP server asks the person to fill a form. */
export const form: ScreenSignal = {
  kind: 'screen',
  name: 'form',
  what: "an MCP server's request for the person's input",
  words: ['requests your input'],
};

/** What the agent draws when an MCP server asks the person to open a URL. */
export const url: ScreenSignal = {
  kind: 'screen',
  name: 'url',
  what: "an MCP server's request to open a URL",
  words: ['wants to open a URL'],
};

/** What a "No" in a permission dialog turns to when Tab is pressed on it: the place to say what to do differently. */
export const amendPrompt: ScreenSignal = {
  kind: 'screen',
  name: 'amend-prompt',
  what: 'the "No" of a permission dialog turned to a text to type',
  words: ['No, and tell Claude what to do differently'],
};

/** What the agent draws, over a draft, after one Esc: a second would clear it. */
export const clearHint: ScreenSignal = {
  kind: 'screen',
  name: 'clear-hint',
  what: 'the hint that a second Esc would clear the draft',
  words: ['esc again to clear'],
};

/** The menu two Esc on an idle, empty box open: the way back to an earlier message. */
export const rewindMenu: ScreenSignal = {
  kind: 'screen',
  name: 'rewind-menu',
  what: 'the menu that goes back to an earlier message',
  words: ['Rewind'],
};

/** The menu the agent draws once a slash is typed into an empty box. */
export const commandMenu: ScreenSignal = {
  kind: 'screen',
  name: 'command-menu',
  what: 'the menu of slash commands',
  words: ['/help Show help and available commands'],
};

/** The line the agent draws while a hook of an event runs. */
export const hookRunning: ScreenSignal = {
  kind: 'screen',
  name: 'hook-running',
  what: 'the line that says a hook is running',
  params: ['event'],
  words: ({ event }) => [`running ${event} hook`],
};

/**
 * The hints of a dialog that does not take keys yet (from 2.1.341): drawn
 * while the input box holds something, it waits for the box to be sent or
 * cleared; drawn just after a key reached the box, it waits a moment.
 */
export const waitsForTheBox: ScreenSignal = {
  kind: 'screen',
  name: 'waits-for-the-box',
  what: 'the hint that a dialog waits for the input box',
  words: ['send or clear your message to answer', 'you can answer in a moment'],
};

/** How the terminal names a background task's dialog: from the task's type. */
export const taskOwner: ScreenSignal = {
  kind: 'screen',
  name: 'task-owner',
  what: "the dialog of a background task, named by the task's type",
  words: ['from the general-purpose agent'],
};

/**
 * The place of a background task's dialog in the terminal's queue: its
 * owner's words, then its position of the dialogs waiting.
 */
export const taskQueued: ScreenSignal = {
  kind: 'screen',
  name: 'task-queued',
  what: "the place of a background task's dialog in the terminal's queue: the agent's queue changed when it does not show",
  params: ['position', 'total'],
  fixed: ['from the general-purpose agent'],
  words: ({ position, total }) => [`from the general-purpose agent ${position} of ${total}`],
};

/** The place of the session's own dialog in the terminal's queue, behind or before a task's. */
export const ownQueued: ScreenSignal = {
  kind: 'screen',
  name: 'own-queued',
  what: "the place of the session's own dialog in the terminal's queue: the agent's queue changed when it does not show",
  params: ['position', 'total'],
  fixed: ['Bash command'],
  words: ({ position, total }) => [`Bash command ${position} of ${total}`],
};

/** What the main view says while a background task runs and the session has nothing else to do. */
export const waitingForTask: ScreenSignal = {
  kind: 'screen',
  name: 'waiting-for-task',
  what: 'the main view waiting for one background task',
  words: ['Waiting for 1 background agent'],
};

/** What the agent says after the first press of the keys that stop background agents: a second stops them. */
export const stopAgentsHint: ScreenSignal = {
  kind: 'screen',
  name: 'stop-agents-hint',
  what: 'the hint that the keys that stop background agents are to be pressed again',
  words: ['again to stop background agents'],
};

/** What the agent records in the user's name when a turn is interrupted while it writes. */
export const interruption: RecordSignal = {
  kind: 'record',
  name: 'interruption',
  what: 'the record of an interruption while a text is written',
  words: ['[Request interrupted by user]'],
  match: 'exact',
};

/** What the agent records in the user's name when a turn is interrupted while a tool call is open. */
export const interruptionForToolUse: RecordSignal = {
  kind: 'record',
  name: 'interruption-for-tool-use',
  what: 'the record of an interruption while a tool call is open',
  words: ['[Request interrupted by user for tool use]'],
  match: 'exact',
};

/**
 * Either record, for an Esc whose moment the test does not set: pressed as
 * a tool call ends, it lands while the call is still open or after its
 * result was taken, as the agent's own timing decides.
 */
export const anyInterruption: RecordSignal = {
  kind: 'record',
  name: 'any-interruption',
  what: 'the record of an interruption, of either kind',
  words: ['[Request interrupted'],
  match: 'stem',
};

/** The record a local command opens with, written for an interrupted command too. */
export const localCommandCaveat: RecordSignal = {
  kind: 'record',
  name: 'local-command-caveat',
  what: 'the note a local command’s record opens with',
  words: ['<local-command-caveat>'],
  match: 'stem',
  sides: ['user', 'system'],
};

/** The record of a local command's own entry: the command as the agent took it. */
export const localCommandName: RecordSignal = {
  kind: 'record',
  name: 'local-command-name',
  what: 'the record of the command a person typed, as the agent took it',
  words: ['<command-name>'],
  match: 'stem',
  sides: ['user', 'system'],
};

/** The record of what a local command printed. */
export const localCommandOutput: RecordSignal = {
  kind: 'record',
  name: 'local-command-output',
  what: 'the record of what a local command printed',
  words: ['<local-command-stdout>'],
  match: 'stem',
  sides: ['user', 'system'],
};

/** The record of the error a local command ended with. */
export const localCommandError: RecordSignal = {
  kind: 'record',
  name: 'local-command-error',
  what: 'the record of the error a local command ended with',
  words: ['<local-command-stderr>'],
  match: 'stem',
  sides: ['user', 'system'],
};

/** What the agent writes when a local command (a slash command it runs itself) ends: its output, its error, its caveat, an unknown name's. */
export const localCommandTags: RecordSignal = {
  kind: 'record',
  name: 'local-command-tags',
  what: 'the record a local command leaves',
  words: [
    ...localCommandCaveat.words,
    ...localCommandOutput.words,
    ...localCommandError.words,
    'Unknown command: ',
  ],
  match: 'stem',
  sides: ['user', 'system'],
};

/** How many times a key is pressed on a dialog that shows nothing of it. */
const DIALOG_KEY_PRESSES = 3;

/**
 * Gives what a session shows.
 *
 * @returns The screen, or `undefined` once the session is gone.
 */
export async function screenOrNothing(session: AgentSession): Promise<string | undefined> {
  if (!(await session.isLive())) return undefined;
  return session.screen().catch(() => undefined);
}

/**
 * Presses a key on a start-up dialog until it is taken, as the screen
 * tells: the real agent's dialog was seen to drop the keys pressed in the
 * moment after it showed, as its input box drops an early Enter.
 *
 * @param taken - Tells from the screen, or from its absence once the session is gone, that the key was taken.
 * @throws Error when the key was not taken after a few presses.
 */
export function pressOnDialog(
  session: AgentSession,
  key: string,
  taken: (screen: string | undefined) => boolean,
): Promise<void> {
  return untilTaken(session, key, () => session.press(key), taken);
}

/**
 * Types a character on a dialog until it is taken, as {@link pressOnDialog}
 * presses a key: a digit that chooses an option, which no key name stands
 * for. It is typed again only once a whole `PATIENCE.dialogKey` passed with
 * the dialog still not showing it taken. Unlike a second Enter, a second
 * digit is not harmless: should the dialog take the first one late, the
 * second lands in the input box. The caller waits for the option to show
 * before typing, which leaves only the drop as the dialog draws itself.
 *
 * @param character - What is typed.
 * @param taken - Tells from the screen, or from its absence once the session is gone, that it was taken.
 * @throws Error when it was not taken after a few tries.
 */
export function typeOnDialog(
  session: AgentSession,
  character: string,
  taken: (screen: string | undefined) => boolean,
): Promise<void> {
  return untilTaken(session, character, () => session.type(character), taken);
}

/**
 * Waits, as a person reads the dialog, until it takes keys: none of its
 * hints that it waits shows ({@link waitsForTheBox}).
 *
 * @throws Error when one still shows past the bound, saying which.
 */
async function untilAnswerable(session: AgentSession): Promise<void> {
  const waiting = async () =>
    shownWords((await screenOrNothing(session)) ?? '', waitsForTheBox, undefined);
  if (
    await cameTrue(async () => (await waiting()) === undefined, PATIENCE.agentStep, POLL.screen)
  ) {
    return;
  }
  throw new Error(`The dialog still waits, its hint: ${await waiting()}.`);
}

/** Sends a key until the screen shows it taken, a few times at most. */
async function untilTaken(
  session: AgentSession,
  key: string,
  send: () => Promise<void>,
  taken: (screen: string | undefined) => boolean,
): Promise<void> {
  for (let presses = 1; presses <= DIALOG_KEY_PRESSES; presses++) {
    await untilAnswerable(session);
    if (await sentOrGone(session, send, taken)) return;
    const shown = async () => taken(await screenOrNothing(session));
    if (await cameTrue(shown, PATIENCE.dialogKey, POLL.screen)) return;
  }
  throw new Error(`The dialog did not take ${key} in ${DIALOG_KEY_PRESSES} presses.`);
}

/**
 * Sends a key, and tells whether the session went with the keys before:
 * an agent that took a key may act on it slower than a press is repeated,
 * and leave as that press reaches its terminal.
 *
 * @returns Whether the session is gone, as `taken` asked.
 * @throws The press's error when the session lives, or when its going is not what was asked.
 */
async function sentOrGone(
  session: AgentSession,
  send: () => Promise<void>,
  taken: (screen: string | undefined) => boolean,
): Promise<boolean> {
  try {
    await send();
    return false;
  } catch (error) {
    if (!(await session.isLive()) && taken(undefined)) return true;
    throw error;
  }
}

/**
 * Tells whether a selection stays on screen through the dialog's redraw, or
 * stops as soon as it is gone: seen of 2.1.332, a dialog draws itself again
 * about 150 ms after it showed, its selection back on its first option. No
 * sign tells the redraw came, so the selection is watched for the time it
 * may take.
 */
async function stays(
  session: AgentSession,
  selected: RegExp | ((screen: string) => boolean),
): Promise<boolean> {
  const isSelected = (screen: string) =>
    typeof selected === 'function' ? selected(screen) : selected.test(screen);
  const gone = async () => !isSelected((await screenOrNothing(session)) ?? '');
  return !(await cameTrue(gone, PATIENCE.dialogRedraw, POLL.screen));
}

/**
 * The failure that says the agent changed: a signal did not show, or the
 * agent's option for a role is not there. Its message states, in this order,
 * what did not show; the words waited for and the agent's version; the
 * screen's last rows (or the transcript's last texts); and what to do.
 */
export class AgentSignalError extends Error {
  /** The signal's name. */
  readonly signal: string;
  /** The words that were waited for, with the arguments put in. */
  readonly words: readonly string[];
  /** The version of the agent under test. */
  readonly version: string;

  /**
   * @param found.signal - The signal.
   * @param found.args - The arguments of a parameterized signal.
   * @param found.screen - What the terminal showed last, for a screen signal.
   * @param found.texts - What the transcript held, for a record signal: the last ones are told.
   * @param found.problem - What was wrong: the signal not showing by default.
   * @param found.seen - Something else the reader saw, told with the words.
   */
  constructor(found: {
    signal: ScreenSignal | RecordSignal;
    args?: SignalArgs | undefined;
    screen?: string;
    texts?: readonly string[];
    problem?: string;
    seen?: string;
  }) {
    const { signal } = found;
    const words = signal.kind === 'screen' ? wordsOf(signal, found.args) : signal.words;
    const version = agentVersion();
    const argumentsTold =
      found.args === undefined ? '' : ` (${Object.values(found.args).join(', ')})`;
    const waitedFor = words.map((text) => `"${text}"`).join(' or ');
    const mode = signal.kind === 'record' ? `, as ${signal.match}` : '';
    const evidence =
      signal.kind === 'record'
        ? `The transcript's last ${RECORD_TEXTS} texts:\n${(found.texts ?? []).slice(-RECORD_TEXTS).join('\n')}`
        : `The screen's last ${SCREEN_ROWS} rows:\n${lastRows(found.screen ?? '')}`;
    super(
      [
        `The agent's "${signal.name}"${argumentsTold} (${signal.what}) ${found.problem ?? 'did not show, so the agent has changed it or the run never reached it'}.`,
        `Words waited for${mode}: ${waitedFor}. Agent version under test: ${version}.${found.seen === undefined ? '' : ` ${found.seen}`}`,
        evidence,
        'If it shows the same thing worded otherwise, change this signal in contract/dialog-keys.ts and nowhere else; if it shows another state, the cockpit or the row is at fault.',
      ].join('\n\n'),
    );
    this.name = 'AgentSignalError';
    this.signal = signal.name;
    this.words = words;
    this.version = version;
  }
}

/** How many rows of the screen an {@link AgentSignalError} tells. */
const SCREEN_ROWS = 25;

/** How many texts of the transcript an {@link AgentSignalError} tells. */
const RECORD_TEXTS = 10;

/** The last rows of a screen, its empty rows at the bottom left out. */
function lastRows(screen: string): string {
  return screen.replace(/\s+$/u, '').split('\n').slice(-SCREEN_ROWS).join('\n');
}

let versionSource: () => string = pinnedAgentVersion;
let agentVersionKept: string | undefined;

/**
 * Takes the agent's version, which a failure tells, from another source
 * than the pinned agent's binary: a unit test starts no process. The
 * version is asked once, when a failure is first built, and kept.
 *
 * @param source - Gives the version.
 */
export function useAgentVersionFrom(source: () => string): void {
  versionSource = source;
  agentVersionKept = undefined;
}

function agentVersion(): string {
  if (agentVersionKept !== undefined) return agentVersionKept;
  try {
    agentVersionKept = versionSource();
    return agentVersionKept;
  } catch (error) {
    return `unknown (${error instanceof Error ? error.message : String(error)})`;
  }
}

/**
 * The words of a screen signal.
 *
 * @throws Error when the arguments do not fit the signal: given to one that takes none, none given to one that takes some, a name missing or unknown.
 */
function wordsOf(signal: ScreenSignal, args: SignalArgs | undefined): readonly string[] {
  if (signal.kind !== 'screen') {
    throw new Error(`The signal "${(signal as { name: string }).name}" is not one of the screen.`);
  }
  if (typeof signal.words !== 'function') {
    if (args !== undefined) throw new Error(`The signal "${signal.name}" takes no arguments.`);
    return signal.words;
  }
  const params = signal.params ?? [];
  if (args === undefined) {
    throw new Error(`The signal "${signal.name}" needs its arguments: ${params.join(', ')}.`);
  }
  const missing = params.filter((name) => !(name in args));
  const unknown = Object.keys(args).filter((name) => !params.includes(name));
  if (missing.length > 0 || unknown.length > 0) {
    throw new Error(
      `The signal "${signal.name}" takes ${params.join(', ')}; missing: ${missing.join(', ') || 'none'}; unknown: ${unknown.join(', ') || 'none'}.`,
    );
  }
  return signal.words(args);
}

/** The first of a signal's words a screen shows, in matched form; `undefined` when it shows none. */
function shownWords(
  screen: string,
  signal: ScreenSignal,
  args: SignalArgs | undefined,
): string | undefined {
  const text = matched(screen);
  return wordsOf(signal, args).find((words) => text.includes(matched(words)));
}

/**
 * Tells whether a screen shows a signal: any one of its words, in matched
 * form (case folded, white space of any run one space, a line break too).
 *
 * @param args - The arguments of a parameterized signal, required for one and refused for another.
 * @throws Error when the arguments do not fit the signal: a wrong use is the row's mistake.
 */
export function shows(screen: string, signal: ScreenSignal, args?: SignalArgs): boolean {
  return shownWords(screen, signal, args) !== undefined;
}

/** What waits for a check to pass, as `agent.eventually` and a cockpit's waits do: a hook-level failure ends it early. */
export type Waiter = <T>(check: () => T | Promise<T>) => Promise<T>;

/** The plain waiter: the agent's next step, nothing else watched. */
const plainWaiter: Waiter = (check) => eventually(check, undefined, PATIENCE.agentStep);

/** What a check throws while its signal is not there yet: the wait's last error when it runs out. */
class NotThereYet extends Error {}

/**
 * Waits until a session's screen shows a signal.
 *
 * @param args - The arguments of a parameterized signal.
 * @param wait - How to wait: the plain bound of the agent's step by default.
 * @returns The screen on which the signal showed.
 * @throws AgentSignalError when it does not show within the wait; what the waiter itself throws, as it is.
 */
export async function untilShows(
  session: AgentSession,
  signal: ScreenSignal,
  args?: SignalArgs,
  wait: Waiter = plainWaiter,
): Promise<string> {
  wordsOf(signal, args);
  let last = '';
  try {
    return await wait(async () => {
      last = (await screenOrNothing(session)) ?? '';
      if (!shows(last, signal, args)) throw new NotThereYet();
      return last;
    });
  } catch (error) {
    if (error instanceof NotThereYet) throw new AgentSignalError({ signal, args, screen: last });
    throw error;
  }
}

/**
 * Waits until a signal is off the screen: the dialog was answered.
 *
 * @throws Error when it still shows past `PATIENCE.dialogAnswered`: the key was not taken, which is not the agent having changed.
 */
export async function untilGoneOf(
  session: AgentSession,
  signal: ScreenSignal,
  args?: SignalArgs,
): Promise<void> {
  wordsOf(signal, args);
  let last = '';
  try {
    await eventually(
      async () => {
        const screen = await screenOrNothing(session);
        last = screen ?? '';
        if (screen !== undefined && shows(screen, signal, args)) throw new NotThereYet();
      },
      undefined,
      PATIENCE.dialogAnswered,
    );
  } catch {
    throw new Error(
      `The agent's "${signal.name}" still shows after it was answered:\n${lastRows(last)}`,
    );
  }
}

/** One numbered option of a dialog, as the screen draws it. */
interface OptionRow {
  /** The number the row is drawn with; `undefined` for a dialog that numbers none of its options. */
  readonly digit: string | undefined;
  readonly text: string;
  readonly selected: boolean;
}

/**
 * The option rows drawn below a signal's words: the conversation above the
 * dialog holds none of them. A dialog that numbers none of its options (the
 * start-up dialogs) is read by the rows around its pointer.
 */
function optionRows(
  screen: string,
  signal: ScreenSignal,
  args: SignalArgs | undefined,
): OptionRow[] {
  const rows = screen.split('\n');
  const words = wordsOf(signal, args).map(matched);
  let start = -1;
  for (let row = rows.length - 1; row >= 0 && start < 0; row--) {
    if (words.some((text) => matched(rows[row] ?? '').includes(text))) start = row;
  }
  if (start < 0) return [];
  const numbered = rows.slice(start + 1).flatMap((row) => {
    const [, pointer, digit, text] =
      /^[ \t]*(❯[ \t]+)?(\d+)\.[ \t]+(\S.*)$/u.exec(row.trimEnd()) ?? [];
    return digit === undefined || text === undefined
      ? []
      : [{ digit, text, selected: pointer !== undefined }];
  });
  return numbered.length > 0 ? numbered : rowsAroundPointer(rows);
}

/** The rows of the block around the last pointer on a screen, for a dialog that numbers no option. */
function rowsAroundPointer(rows: readonly string[]): OptionRow[] {
  const isRow = (row: string | undefined) =>
    row !== undefined && /\S/u.test(row) && !/^\s*─/u.test(row);
  const pointer = rows.findLastIndex((row) => /^[ \t]*❯[ \t]+\S/u.test(row));
  if (pointer < 0) return [];
  let first = pointer;
  while (isRow(rows[first - 1])) first--;
  let last = pointer;
  while (isRow(rows[last + 1])) last++;
  return rows.slice(first, last + 1).map((row, at) => {
    const [, mark, text] = /^[ \t]*(❯[ \t]+)?(\S.*)$/u.exec(row.trimEnd()) ?? [];
    return {
      digit: undefined,
      text: text ?? '',
      selected: mark !== undefined && first + at === pointer,
    };
  });
}

/** The row a role is, among the option rows. */
function rowOfRole(rows: readonly OptionRow[], rule: OptionRule): OptionRow | undefined {
  const lead = new RegExp(
    `^${rule.lead.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\p{L}\\p{N}])`,
    'iu',
  );
  return rows.filter((row) => lead.test(row.text))[(rule.nth ?? 1) - 1];
}

function ruleOf(signal: ScreenSignal, role: string): OptionRule {
  const rule = signal.options?.[role];
  if (rule === undefined) throw new Error(`The signal "${signal.name}" has no role "${role}".`);
  return rule;
}

/**
 * Gives the digit of an option as the screen shows it.
 *
 * @param role - A role of the signal's options.
 * @throws AgentSignalError when no option row of the dialog has the role, listing the rows it saw.
 */
export function optionOf(
  screen: string,
  signal: ScreenSignal,
  role: string,
  args?: SignalArgs,
): string {
  const { digit } = optionRowOf(screen, signal, role, args);
  if (digit === undefined) {
    throw new Error(
      `The role "${role}" of the signal "${signal.name}" has no number on the screen.`,
    );
  }
  return digit;
}

/** The row of a role among the option rows of a dialog, numbered or not. */
function optionRowOf(
  screen: string,
  signal: ScreenSignal,
  role: string,
  args: SignalArgs | undefined,
): OptionRow {
  const rule = ruleOf(signal, role);
  const rows = optionRows(screen, signal, args);
  const row = rowOfRole(rows, rule);
  if (row === undefined) {
    throw new AgentSignalError({
      signal,
      args,
      screen,
      problem: `shows no option for the role "${role}"`,
      seen: `Option rows seen: ${rows.map((seen) => (seen.digit === undefined ? seen.text : `${seen.digit}. ${seen.text}`)).join(' | ') || 'none'}.`,
    });
  }
  return row;
}

/** Tells, from the screen, that a signal is gone: or the session itself. */
export function goneOf(signal: ScreenSignal, args?: SignalArgs) {
  return (screen: string | undefined): boolean =>
    screen === undefined || !shows(screen, signal, args);
}

/**
 * Moves a dialog's selection to the option of a role, a row at a time as
 * the live rows say, until it stays there through the dialog's redraw: a
 * move the dialog dropped is pressed again, and a redraw that puts the
 * selection back on the first row is moved on from.
 *
 * @param role - A role of the signal's options.
 * @throws AgentSignalError when the dialog has no option of the role, before any key is pressed.
 * @throws Error when the role is not kept selected within a few presses of each row.
 */
export async function selectRole(
  session: AgentSession,
  signal: ScreenSignal,
  role: string,
  args?: SignalArgs,
): Promise<void> {
  const rule = ruleOf(signal, role);
  const first = (await screenOrNothing(session)) ?? '';
  optionRowOf(first, signal, role, args);
  const limit = optionRows(first, signal, args).length * DIALOG_KEY_PRESSES;
  for (let presses = 0; presses < limit; presses++) {
    const screen = (await screenOrNothing(session)) ?? '';
    const rows = optionRows(screen, signal, args);
    const target = rowOfRole(rows, rule);
    if (target === undefined) {
      optionRowOf(screen, signal, role, args);
      break;
    }
    const selected = (shown: string) =>
      rowOfRole(optionRows(shown, signal, args), rule)?.selected === true;
    if (selected(screen)) {
      if (await stays(session, selected)) return;
      continue;
    }
    const from = Math.max(
      0,
      rows.findIndex((row) => row.selected),
    );
    const move = rows.indexOf(target) > from ? 'Down' : 'Up';
    await untilAnswerable(session);
    const selectedText = (shown: string | undefined) =>
      optionRows(shown ?? '', signal, args).find((row) => row.selected)?.text;
    const before = selectedText(await screenOrNothing(session));
    await session.press(move);
    const moved = async () => selectedText(await screenOrNothing(session)) !== before;
    await cameTrue(moved, PATIENCE.dialogKey, POLL.screen);
  }
  throw new Error(`The dialog did not keep "${role}" selected.`);
}

/**
 * Types the digit of the option of a role, as the screen shows it, until the
 * dialog's signal is gone ({@link typeOnDialog}).
 *
 * @param role - A role of the signal's options.
 * @throws AgentSignalError when the dialog has no option of the role.
 * @throws Error when the digit was not taken after a few tries.
 */
export async function typeRole(
  session: AgentSession,
  signal: ScreenSignal,
  role: string,
  args?: SignalArgs,
): Promise<void> {
  const digit = optionOf((await screenOrNothing(session)) ?? '', signal, role, args);
  await typeOnDialog(session, digit, goneOf(signal, args));
}

/**
 * Selects the option of a role ({@link selectRole}) and presses Enter until
 * the dialog's signal is gone.
 *
 * @param role - A role of the signal's options.
 * @throws AgentSignalError when the dialog has no option of the role.
 * @throws Error when the role is not kept selected, or the Enter is not taken.
 */
export async function chooseRole(
  session: AgentSession,
  signal: ScreenSignal,
  role: string,
  args?: SignalArgs,
): Promise<void> {
  await selectRole(session, signal, role, args);
  await pressOnDialog(session, 'Enter', goneOf(signal, args));
}

/** The texts of a transcript entry: its content when it is a text, or the text blocks of its content. */
function entryTexts(entry: TranscriptEntry): string[] {
  const message = entry.message as { content?: unknown } | undefined;
  const content = typeof entry.content === 'string' ? entry.content : message?.content;
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((block: { type?: unknown; text?: unknown }) =>
    block.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
  );
}

/** The texts of the entries a record signal reads: those written in the user's name unless it says more. */
function textsToRead(session: AgentSession, signal: RecordSignal): string[] {
  const sides = signal.sides ?? ['user'];
  return session
    .transcript()
    .filter((entry) => sides.includes(entry.type as 'user' | 'system'))
    .flatMap(entryTexts);
}

/**
 * Tells whether a text is what a record signal is: its whole, or what it
 * starts with, as the signal says.
 */
export function isRecordOf(text: string, signal: RecordSignal): boolean {
  return signal.match === 'exact'
    ? signal.words.includes(text)
    : signal.words.some((words) => text.startsWith(words));
}

/**
 * Gives the texts of a session's transcript that a record signal matches,
 * in order, as the transcript is now.
 */
export function recordedIn(session: AgentSession, signal: RecordSignal): string[] {
  return textsToRead(session, signal).filter((text) => isRecordOf(text, signal));
}

/**
 * Waits until a session's transcript holds a record of a signal.
 *
 * @param wait - How to wait: the plain bound of the agent's step by default.
 * @returns The texts that matched, in order.
 * @throws AgentSignalError, telling the transcript's last texts, when none comes within the wait.
 */
export async function untilRecorded(
  session: AgentSession,
  signal: RecordSignal,
  wait: Waiter = plainWaiter,
): Promise<string[]> {
  let texts: string[] = [];
  try {
    return await wait(() => {
      texts = textsToRead(session, signal);
      const found = texts.filter((text) => isRecordOf(text, signal));
      if (found.length === 0) throw new NotThereYet();
      return found;
    });
  } catch (error) {
    if (error instanceof NotThereYet) throw new AgentSignalError({ signal, texts });
    throw error;
  }
}
