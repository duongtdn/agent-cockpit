import type { InputBox, ScreenReading, ScreenStateSigns } from '../server/driver.js';
import type { StartupDialog } from '../shared/session.js';

/**
 * What names a start-up dialog, from the words of its choice rows alone
 * (see {@link choiceOf}), in this order: the first whose test holds names
 * it, and none holding leaves it a dialog with no name, never a guess. The
 * header and the question are not read: they were reworded between
 * 2.1.332 and 2.1.353 (`Accessing workspace:` became `Trust this folder?`),
 * while the option the person must pick is what the dialog is for. Each
 * test runs on one row at a time, whatever its case, but for the theme
 * picker's, which needs two. Seen on: trust, Claude Code 2.1.332, 2.1.341
 * and 2.1.353; bypass, login and the theme picker, 2.1.332 (the contract
 * rows name bypass and the theme picker on the newest agent every night).
 */
const DIALOG_NAMES: readonly {
  readonly dialog: StartupDialog;
  readonly holds: (rows: readonly string[]) => boolean;
}[] = [
  { dialog: 'trust-folder', holds: (rows) => rows.some(offersToTrustAFolder) },
  { dialog: 'bypass-permissions', holds: (rows) => rows.some(offersToAccept) },
  { dialog: 'login', holds: (rows) => rows.some((row) => ACCOUNT_WORD.test(row)) },
  // The first run's theme picker: a choice of dark and light modes.
  {
    dialog: 'onboarding',
    holds: (rows) =>
      rows.some((row) => DARK_WORD.test(row)) && rows.some((row) => LIGHT_WORD.test(row)),
  },
];

/** An option of a dialog that answers it: `Yes, …` or `No, …`, what it says after. */
const YES_OR_NO = /^(?:yes|no)\b(.*)$/iu;
const TRUST_WORD = /\btrust/iu;
const FOLDER_WORD = /\b(?:folder|workspace|directory|project)\b/iu;
const ACCEPT_WORD = /\baccept\b/iu;
const ACCOUNT_WORD = /\baccount\b/iu;
const DARK_WORD = /\bdark\b/iu;
const LIGHT_WORD = /\blight\b/iu;

/** Tells an option that trusts a folder. */
function offersToTrustAFolder(option: string): boolean {
  const said = YES_OR_NO.exec(option)?.[1];
  return said !== undefined && TRUST_WORD.test(said) && FOLDER_WORD.test(said);
}

/** Tells an option that accepts the bypass warning. */
function offersToAccept(option: string): boolean {
  const said = YES_OR_NO.exec(option)?.[1];
  return said !== undefined && ACCEPT_WORD.test(said);
}

/**
 * What keeps a start-up dialog recognized when no choice list is drawn as
 * {@link choiceOf} reads it: words that all show together. A dialog they
 * recognize has no name, but for the security notes, the one dialog with
 * no choice row to name it by. Matched as {@link matchedForm} gives them,
 * so a narrower terminal, where the agent wraps its sentences, reads the
 * same.
 *
 * The last two are the key hints of a dialog or a panel that only a key in
 * the terminal closes (the custom API-key question, among the dialogs with
 * no name), each enough alone.
 */
const DIALOG_ANCHORS: readonly {
  readonly words: readonly string[];
  readonly dialog?: StartupDialog;
}[] = [
  { words: ['running in Bypass Permissions mode', 'Yes, I accept'] },
  { words: ['Select login method:'] },
  { words: ['Choose the text style that looks best with your terminal'] },
  { words: ['Security notes:', 'Press Enter to continue'], dialog: 'onboarding' },
  { words: ['Enter to confirm · Esc to cancel'] },
  { words: ['Esc to close'] },
];

/** The choice's marker row: the selected option, `❯` indented and followed by a word. */
const MARKER_ROW = /^( +)❯[\u00a0 ](\S.*)$/u;

/** What a choice row says: without its blanks, its `❯`, its tick and its number. */
const OPTION_WORDS = /^\s*(?:❯\s*)?(?:✔\s*)?(?:\d+[.)]\s*)?/u;

/**
 * Reads the words of a screen's choice list: the rows of a choice the
 * person is asked to make, one selected (`❯`) and the others unselected
 * under it, no conversation above. The marker is the first indented `❯`
 * row, at column `m`, that a word follows. Its block is the rows
 * contiguous with it, none blank, that start at column `m` or after. The
 * options are its rows that start at the options' text column, `m + 2` or
 * after (the unselected options' text sits under the selected one's), and
 * the list needs one. A row at column 0 that starts with `❯` or `!` is the
 * person's prompt echoed above a conversation, which has no choice list
 * (a permission dialog the agent draws in it is a dialog without one).
 *
 * @param rows - The screen, row by row.
 * @returns The words of the marker's row and of each option's, or
 * `undefined` when the screen has no choice list.
 */
function choiceOf(rows: readonly string[]): readonly string[] | undefined {
  const shown = rows.map((row) => row.trimEnd());
  if (shown.some((row) => SIGNED_ROW.test(row))) return undefined;
  const marker = shown.findIndex((row) => MARKER_ROW.test(row));
  const column = MARKER_ROW.exec(shown[marker] ?? '')?.[1]?.length;
  if (column === undefined) return undefined;
  const inBlock = (row: string | undefined) => row !== undefined && startsAt(row) >= column;
  let first = marker;
  while (inBlock(shown[first - 1])) first -= 1;
  let last = marker;
  while (inBlock(shown[last + 1])) last += 1;
  const options = shown
    .slice(first, last + 1)
    .filter((row, at) => at + first !== marker && startsAt(row) >= column + 2);
  if (options.length === 0) return undefined;
  return [shown[marker] ?? '', ...options].map((row) => row.replace(OPTION_WORDS, ''));
}

/** The column a row's text starts at, or `-1` for a blank row. */
function startsAt(row: string): number {
  return row.search(/\S/u);
}

/** Gives the name of the dialog whose choice has these words, none when no name's test holds. */
function nameOf(words: readonly string[]): StartupDialog | undefined {
  return DIALOG_NAMES.find((known) => known.holds(words))?.dialog;
}

/**
 * Each panel Claude Code (2.1.332) draws in place of its input box when a
 * local command opens it, by words that all show while it waits for a key:
 * its tabs or its title, and what it shows or its hint. `/cost`, `/status`
 * and `/config` open the same tabbed panel, each on its own tab, named here
 * by the tab shown.
 */
const PANELS: readonly { readonly panel: string; readonly words: readonly string[] }[] = [
  { panel: 'help', words: ['Help General Commands Custom commands', 'Esc to close'] },
  { panel: 'cost', words: ['Settings Status Config Usage Stats', 'Estimated cost:'] },
  { panel: 'status', words: ['Settings Status Config Usage Stats', 'Session ID:'] },
  { panel: 'config', words: ['Settings Status Config Usage Stats', '⌕'] },
  { panel: 'model', words: ['Select model', 'Enter to save · Esc to cancel'] },
];

/**
 * The footer's hint while the agent works on a turn or a compaction: drawn
 * over an empty box only; over a draft the footer is the mode's hint
 * alone, as when the agent is idle.
 */
const WORKING_HINT = 'esc to interrupt';

/**
 * The spinner's row, which Claude Code draws above the input box while it
 * works on a turn or a compaction, a draft in the box or none: a sign, a
 * verb that ends in `…`, then what it waits for in brackets
 * (`✶ Wrangling… (running Stop hook · 2s)`, `* Compacting conversation…`).
 * It is the last row of the conversation above the box: the rows between
 * them are indented (a tip, the effort's level). The conversation's own
 * rows start with signs of their own (`●` an answer, `❯` a prompt, `!` a
 * shell command), which may end in `…` too; a turn's last row, once it is
 * done, has no `…` (`✻ Worked for 4s · done 9:55 AM`). Any other sign
 * reads as the spinner's: a busy agent is never taken for a ready one.
 */
const SPINNER_ROW = /^[^\s●❯!] \S[^…]*…/u;

/**
 * Reads Claude Code's screen for where to type and what waits for a person:
 * the input box free to type into, a start-up dialog by its name, a panel
 * by its name, a dialog or panel with no name, a screen it does not know, or
 * nothing it can tell.
 *
 * The order is the screen's own: a dialog that waits for the box, drawn
 * over it, is read first; then the input box (a dialog is drawn in its
 * place, and the conversation above it may quote any dialog's or panel's
 * words); then a panel, by its words, which the choice list of a panel
 * would otherwise pass for a dialog's; then a start-up dialog by the
 * structure of its choice ({@link choiceOf}), named by the words of its
 * rows alone; then the words that keep a dialog recognized where no choice
 * is drawn as expected ({@link DIALOG_ANCHORS}). The box is free unless the
 * agent works: the spinner's row above it, or the footer's hint below it,
 * shows that.
 *
 * @param text - The screen, row by row.
 * @returns What it shows.
 */
export function readScreen(text: string): ScreenReading {
  if (dialogWaitsForTheBox(text)) return { shows: 'dialog' };
  const rows = text.split('\n');
  const box = readBoxRows(rows);
  if (box !== undefined) return isWorking(rows, box) ? NOTHING : { shows: 'input-box' };
  const words = matchedForm(text);
  const shows = (word: string) => words.includes(matchedForm(word));
  const panel = PANELS.find((known) => known.words.every(shows));
  if (panel) return { shows: 'panel', panel: panel.panel };
  const choice = choiceOf(rows);
  if (choice) return dialogNamed(nameOf(choice));
  const anchor = DIALOG_ANCHORS.find((known) => known.words.every(shows));
  if (anchor) return dialogNamed(anchor.dialog);
  return words.trim() === '' ? NOTHING : { shows: 'unknown' };
}

function dialogNamed(dialog: StartupDialog | undefined): ScreenReading {
  return dialog === undefined ? { shows: 'dialog' } : { shows: 'dialog', dialog };
}

/**
 * Gives a text as the dialogs' and panels' words are matched: every run of
 * blanks one space, and in lower case, since the agent changes the case of
 * its key hints between versions (`Esc to close` up to 2.1.337, `esc to
 * close` from 2.1.341).
 */
function matchedForm(text: string): string {
  return text.replace(/\s+/g, ' ').toLowerCase();
}

const NOTHING: ScreenReading = { shows: 'nothing' };

/**
 * The command of a compaction, at the start of what the input box holds:
 * alone, before the agent's own hint (`/compact  <optional custom
 * summarization instructions>`), or before the instructions given.
 */
const COMPACT_COMMAND = /^\/compact(?:\s|$)/u;

/**
 * The places Claude Code's screen tells its state where nothing else does,
 * each read from the spinner's row alone (never the footer's hint, which a
 * draft in the box changes).
 */
export const SCREEN_STATE_SIGNS: ScreenStateSigns = {
  launchPanelClosed: showsAnIdleBox,
  promptWithdrawn(text, prompt) {
    const box = readBoxPutBack(text);
    return box !== undefined && showsWholeOrEnd(box, prompt);
  },
  compactionWithdrawn(text) {
    const box = readBoxPutBack(text);
    return box !== undefined && box.hiddenAbove === 0 && COMPACT_COMMAND.test(box.text);
  },
  readyForAPrompt: showsAnIdleBox,
};

/**
 * The hints of a dialog that comes while the input box holds text (2.1.341):
 * the box keeps the keys until it is sent or cleared, the dialog drawn over
 * it (a permission), or not drawn at all until then (a question or a plan,
 * a suggestion).
 */
const WAITS_FOR_THE_BOX = [
  'send or clear your message to answer',
  'it shows once you send or clear what you',
] as const;

/**
 * Tells a dialog that waits for Claude Code's input box, drawn over it or
 * hidden until the box is sent or cleared: its hint, and below it the box. Once the box is empty the dialog takes the
 * keys, and the hint goes; while it shows, the box holds something, though
 * it may draw nothing of it: the typing's sentinel, which the agent never
 * draws, put back after a prompt was taken as the dialog came.
 *
 * @param text - The screen, row by row.
 * @returns `true` while the dialog waits for the box.
 */
export function dialogWaitsForTheBox(text: string): boolean {
  const words = matchedForm(text);
  if (!WAITS_FOR_THE_BOX.some((hint) => words.includes(hint))) return false;
  return readBoxRows(text.split('\n')) !== undefined;
}

/**
 * Reads the input box where an Esc may have put a text back: the agent
 * waits for a prompt, no spinner's row above the box. `undefined` under a
 * dialog, for an entry the person recalled from the history, and in shell
 * mode, in which nothing is ever put back (the driver types a leading `!`
 * after a space).
 */
function readBoxPutBack(text: string): InputBoxView | undefined {
  if (dialogWaitsForTheBox(text)) return undefined;
  const rows = text.split('\n');
  const box = readBoxRows(rows);
  if (box === undefined || box.recalled || box.sign === '!') return undefined;
  return showsSpinner(rows, box) ? undefined : box;
}

/**
 * Tells the input box drawn with no spinner's row above it: the agent waits
 * for a prompt, a draft in the box or none. Both the close of a panel a
 * launch prompt opened and a live session found ready are read by it.
 */
function showsAnIdleBox(text: string): boolean {
  if (dialogWaitsForTheBox(text)) return false;
  const rows = text.split('\n');
  const box = readBoxRows(rows);
  return box !== undefined && !showsSpinner(rows, box);
}

/**
 * Tells whether the box shows a text, every run of whitespace left out:
 * the whole of it, or its end. A text taller than the box shows scrolled
 * to its end, the cursor there, its rule telling the rows hidden above
 * (`─── ↑ 5 more ───`): the rows shown are then the text's end, and the
 * text is longer than they are.
 */
function showsWholeOrEnd(box: InputBoxView, text: string): boolean {
  const shown = withoutWhitespace(box.text);
  const whole = withoutWhitespace(text);
  if (shown === '' || box.hiddenBelow > 0) return false;
  if (box.hiddenAbove === 0) return shown === whole;
  return whole.length > shown.length && whole.endsWith(shown);
}

/**
 * Gives a text with every run of whitespace left out: what the box shows
 * of a text compares so, since the box wraps a line onto rows where a
 * space was.
 *
 * @param text - The text.
 */
export function withoutWhitespace(text: string): string {
  return text.replace(/\s+/g, '');
}

/** Tells whether the agent works on a turn or a compaction: either sign of it shows. */
function isWorking(rows: readonly string[], box: InputBoxView): boolean {
  const footer = rows.slice(box.lastRow + 2).join('\n');
  return footer.includes(WORKING_HINT) || showsSpinner(rows, box);
}

function showsSpinner(rows: readonly string[], box: InputBoxView): boolean {
  return SPINNER_ROW.test(lastRowAbove(rows, box));
}

/** The last row of the conversation above the input box: the first unindented one above its rule. */
function lastRowAbove(rows: readonly string[], box: InputBoxView): string {
  const above = rows.slice(0, box.firstRow - 1);
  return above.findLast((row) => row.trim() !== '' && !row.startsWith(' ')) ?? '';
}

/**
 * The input box as the driver reads it while it types a prompt: what it
 * holds, where it is on the screen, and how it is drawn.
 */
export interface InputBoxView {
  /**
   * The text of its visible rows, joined by `\n`, the sign's column left
   * out: a line wider than the box shows on several rows.
   */
  readonly text: string;
  /**
   * The sign before its first line: `❯`, or `!` in shell mode; `undefined`
   * when the first line is scrolled out of the box.
   */
  readonly sign: '❯' | '!' | undefined;
  /** The screen rows of its first and its last visible row, counted from 0. */
  readonly firstRow: number;
  /** See {@link InputBoxView.firstRow}. */
  readonly lastRow: number;
  /** The rows scrolled out of the box above its window (`↑ N more`). */
  readonly hiddenAbove: number;
  /** The rows scrolled out of the box below its window (`↓ N more`). */
  readonly hiddenBelow: number;
  /** Whether it shows an entry recalled from the prompt history (`History n/m`). */
  readonly recalled: boolean;
}

/**
 * A rule above or below the input box: a line, with a label in it when the
 * box scrolls (`─── ↑ 7 more ───`) or shows the history (`─── History 2/2 ───`).
 */
const RULE = /^─{3,}(?: [^─]+ ─+)*$/;

/**
 * The sign the first line starts with, then the no-break space Claude Code
 * draws after it (a plain space, or nothing, where a copy of the screen
 * dropped or replaced it).
 */
const SIGNED_ROW = /^([❯!])(?:[\u00a0 ]|$)/;

/** What starts every other row: the sign's column, blank. */
const SIGN_COLUMN = '  ';

/**
 * Reads Claude Code's input box from its screen: the rows between the last
 * two rules, each in the box's own shape — the first with its sign (unless
 * scrolled out), the others indented by the sign's column. A dialog drawn
 * between two rules has neither, so it reads as no box.
 *
 * @param text - The screen, row by row.
 * @returns The box; `undefined` when the screen shows none.
 */
export function readInputBoxView(text: string): InputBoxView | undefined {
  return readBoxRows(text.split('\n'));
}

function readBoxRows(rows: readonly string[]): InputBoxView | undefined {
  const rules = rows.flatMap((row, index) => (RULE.test(row.trimEnd()) ? [index] : []));
  const [opening, closing] = rules.slice(-2);
  if (opening === undefined || closing === undefined || closing === opening + 1) return undefined;
  const top = rows[opening] ?? '';
  const bottom = rows[closing] ?? '';
  const hiddenAbove = hiddenIn(top, '↑');
  const body = rows.slice(opening + 1, closing);
  const [first = '', ...others] = body;
  const sign = SIGNED_ROW.exec(first)?.[1] as '❯' | '!' | undefined;
  if (sign === undefined && !(hiddenAbove > 0 && isIndented(first))) return undefined;
  if (!others.every(isIndented)) return undefined;
  return {
    text: body.map((row) => row.slice(SIGN_COLUMN.length)).join('\n'),
    sign,
    firstRow: opening + 1,
    lastRow: closing - 1,
    hiddenAbove,
    hiddenBelow: hiddenIn(bottom, '↓'),
    recalled: /─ History \d+\/\d+ ─/.test(top),
  };
}

function isIndented(row: string): boolean {
  return row === '' || row.startsWith(SIGN_COLUMN);
}

function hiddenIn(rule: string, arrow: '↑' | '↓'): number {
  const count = new RegExp(`─ ${arrow} (\\d+) more ─`).exec(rule)?.[1];
  return count === undefined ? 0 : Number(count);
}

/**
 * Tells whether an input box holds nothing, scrolled out of it either.
 *
 * @param box - The box.
 */
export function isEmptyBox(box: InputBoxView): boolean {
  return box.text === '' && box.hiddenAbove === 0 && box.hiddenBelow === 0;
}

/**
 * Reads Claude Code's input box from its screen, while a prompt is typed:
 * the core checks it before every write. An entry the person recalled from
 * the history is no box to type into: typed over, an edit they made to it
 * would be lost.
 *
 * @param text - The screen, row by row.
 * @returns The box and its visible text; `undefined` when the screen shows
 * none, or a recalled entry in it.
 */
export function readInputBox(text: string): InputBox | undefined {
  const box = readInputBoxView(text);
  return box === undefined || box.recalled ? undefined : { text: box.text };
}
