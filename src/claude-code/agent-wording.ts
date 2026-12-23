import type { StartupDialog } from '../shared/session.js';

/**
 * One reading of the agent's own wording: the words, what the driver
 * decides from them, and the versions of the agent they were seen on.
 */
export interface Wording<Words> {
  /** What the driver decides from the words, with its tier: `tier 1` where a structure of the agent's gives the same decision and the words are the other anchor, `tier 2` where the words are all the agent gives. */
  readonly decides: string;
  /** The versions of the agent the words were seen on, oldest first: only ones the repository holds a fixture of, so that a test can hold the list. */
  readonly seen: readonly string[];
  /** The words, in the shape their reader needs. Data only: the logic stays in the reader. */
  readonly words: Words;
}

const V332 = '2.1.332';
const V341 = '2.1.341';
const V346 = '2.1.346';
const V351 = '2.1.351';
const V352 = '2.1.352';
const V353 = '2.1.353';
const V355 = '2.1.355';
const SINCE_346 = [V346, V351, V352, V353] as const;

/**
 * Every constant of the Claude Code driver that is the agent's words, in one
 * place: a reading of the agent's wording is added here, with what it
 * decides and the versions it was seen on, never as a literal in a reader.
 * A new version joins by saving its fixtures, writing what each shows, and
 * adding the version to the `seen` of each reading its fixtures exercise.
 *
 * Not here: the cockpit's own texts (the typing's sentinel, the `/compact`
 * command), the agent's identifiers (hook, tool and setting names) and the
 * output of the sandbox's program.
 */
export const WORDING = {
  inputBox: {
    decides:
      'tier 1: where the input box is, what it holds and whether it is scrolled or shows a recalled entry',
    seen: [V332, V341, ...SINCE_346],
    words: { above: '↑', below: '↓', hidden: 'more', history: 'History' },
  },
  spinnerRow: {
    decides: 'tier 2: that the agent works on a turn or a compaction (the row above the box)',
    seen: [V332, ...SINCE_346],
    words: { row: /^[^\s●❯!] \S[^…]*…/u },
  },
  workingHint: {
    decides: 'tier 2: that the agent works, over an empty box (the footer’s hint)',
    seen: [V332, ...SINCE_346],
    words: { footer: 'esc to interrupt' },
  },
  waitsForTheBox: {
    decides:
      'tier 2: that a dialog waits for the box to be sent or cleared, and takes no key before',
    seen: [V341, ...SINCE_346],
    words: ['send or clear your message to answer', 'it shows once you send or clear what you'],
  },
  panelFrame: {
    decides: 'tier 1: that a panel a local command opened is on the screen, named or not',
    seen: [V332, V341, ...SINCE_346],
    words: { row: /^▔{10,}\s*$/u },
  },
  panels: {
    decides: 'tier 2: which panel a local command opened, by the words that all show',
    seen: [V332, V341, ...SINCE_346],
    words: [
      { panel: 'help', words: ['Help General Commands Custom commands', 'Esc to close'] },
      { panel: 'cost', words: ['Settings Status Config Usage Stats', 'Estimated cost:'] },
      { panel: 'status', words: ['Settings Status Config Usage Stats', 'Session ID:'] },
      { panel: 'config', words: ['Settings Status Config Usage Stats', '⌕'] },
      { panel: 'model', words: ['Select model', 'Enter to save · Esc to cancel'] },
    ],
  },
  trustChoice: {
    decides: 'tier 2: which start-up dialog is the folder’s trust, by the option that trusts it',
    seen: [V332, V341, V353],
    words: {
      answer: /^(?:yes|no)\b(.*)$/iu,
      trust: /\btrust/iu,
      folder: /\b(?:folder|workspace|directory|project)\b/iu,
    },
  },
  otherDialogChoices: {
    decides: 'tier 2: which start-up dialog is the bypass warning, the login or the theme picker',
    seen: [V332],
    words: {
      accept: /\baccept\b/iu,
      account: /\baccount\b/iu,
      dark: /\bdark\b/iu,
      light: /\blight\b/iu,
    },
  },
  dialogAnchors: {
    decides: 'tier 2: that a start-up dialog is on the screen where no choice list is drawn',
    seen: [V332, V341],
    words: [
      { words: ['running in Bypass Permissions mode', 'Yes, I accept'] },
      { words: ['Select login method:'] },
      { words: ['Choose the text style that looks best with your terminal'] },
      {
        words: ['Security notes:', 'Press Enter to continue'],
        dialog: 'onboarding' as StartupDialog,
      },
      { words: ['Enter to confirm · Esc to cancel'] },
      { words: ['Esc to close'] },
    ],
  },
  interruption: {
    decides: 'tier 1: whether a turn ended by an interruption, which no hook reports',
    seen: [V332, ...SINCE_346],
    words: { stem: '[Request interrupted by user' },
  },
  localCommand: {
    decides:
      'tier 1: whether a local command ended (its caveat, its output), which no hook reports; the unknown command’s entry is read by its words alone',
    seen: [V332, ...SINCE_346],
    words: {
      caveat: '<local-command-caveat>',
      stdout: '<local-command-stdout>',
      stderr: '<local-command-stderr>',
      name: '<command-name>',
      unknown: 'Unknown command',
    },
  },
  agentsOwnPrompt: {
    decides:
      'tier 1: whether a prompt began a turn the agent started itself, for a background task’s notification or a subagent’s report; the hook’s prompt is read by its opening alone',
    seen: [V332, ...SINCE_346, V355],
    words: {
      opening: '<task-notification',
      taskId: 'task-id',
      result: 'result',
      reportOpenings: ['<agent-message', 'Another Claude session sent a message:\n<agent-message'],
      originKinds: ['task-notification', 'peer'],
      turnOrigins: ['task_notification', 'peer'],
    },
  },
  errorPrefix: {
    decides: 'tier 2: the text of a failed call’s error, which the agent opens with its own word',
    seen: [V332],
    words: { prefix: 'Error: ' },
  },
  versionToken: {
    decides:
      'tier 2: the agent’s version, the first token of three numbers on the first line of `--version` (another program’s number first on that line would be read)',
    seen: [V332, ...SINCE_346],
    words: {
      token: /(?<![\w.])v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*[0-9A-Za-z])?)(?=[\s,;)]|$)/,
    },
  },
  notLoggedIn: {
    decides: 'tier 2: that a one-shot call failed for want of a login',
    seen: [V346],
    words: { text: 'Not logged in' },
  },
} as const satisfies Record<string, Wording<unknown>>;
