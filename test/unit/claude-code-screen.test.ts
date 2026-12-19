import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { claudeCode } from '../../src/claude-code/index.ts';
import type { ScreenReading } from '../../src/server/driver.ts';
import { corpus, SCREENS } from '../support/screen-corpus.ts';

/**
 * The saved screens (`test/fixtures/screens/`): what Claude Code drew in a
 * 120×40 pane, as `tmux capture-pane` gave it, trailing blanks removed,
 * named `<case>-<step>` (`-0` after the launch, `-1` after the first keys,
 * and so on); the temporary paths in them differ per capture. The version
 * of the agent that drew each is in `versions.json`, and the corpus loader
 * gives it with the screen.
 */

const TRUST: ScreenReading = { shows: 'dialog', dialog: 'trust-folder' };
const BYPASS: ScreenReading = { shows: 'dialog', dialog: 'bypass-permissions' };
const ONBOARDING: ScreenReading = { shows: 'dialog', dialog: 'onboarding' };
const LOGIN: ScreenReading = { shows: 'dialog', dialog: 'login' };
const UNNAMED: ScreenReading = { shows: 'dialog' };
const INPUT_BOX: ScreenReading = { shows: 'input-box' };
const UNKNOWN: ScreenReading = { shows: 'unknown' };
const panel = (name: string): ScreenReading => ({ shows: 'panel', panel: name });
const NOTHING: ScreenReading = { shows: 'nothing' };

/** What each saved screen shows, by its file's name. */
const EXPECTED: Readonly<Record<string, ScreenReading>> = {
  // The trust dialog: before and after Down, and as the agent exits on "No, exit".
  's1-trust-0': TRUST,
  's1-trust-1': TRUST,
  's1-trust-esc-0': TRUST,
  's1-trust-esc-1': TRUST,
  's1-trust-yes-0': TRUST,
  's1-trust-yes-1': TRUST,
  's1-trust-yes-2': INPUT_BOX,
  // Trust, then the bypass warning, then the session.
  's1-trust-bypass-0': TRUST,
  's1-trust-bypass-1': TRUST,
  's1-trust-bypass-2': BYPASS,
  's1-trust-bypass-3': BYPASS,
  's1-trust-bypass-4': INPUT_BOX,
  's1-bypass-0': BYPASS,
  's1-bypass-1': BYPASS,
  's1-bypass-esc-0': BYPASS,
  's1-bypass-esc-1': BYPASS,
  's1-bypass-yes-0': BYPASS,
  's1-bypass-yes-1': BYPASS,
  's1-bypass-yes-2': INPUT_BOX,
  // The first run: the theme picker and the security notes, then the session.
  's1-onboarding-0': ONBOARDING,
  's1-onboarding-1': ONBOARDING,
  's1-onboarding-2': INPUT_BOX,
  's1-onboarding-3': INPUT_BOX,
  's1-onboarding-4': INPUT_BOX,
  's1-onboarding-5': INPUT_BOX,
  // No key: the theme picker, then the choice of a login method.
  's1-login-nokey-0': ONBOARDING,
  's1-login-nokey-1': LOGIN,
  's1-login-noconfig-0': ONBOARDING,
  's1-login-noconfig-1': LOGIN,
  // No key and no network: the agent says so and exits; nothing to answer, and no screen the driver knows.
  's1-offline-nokey-0': UNKNOWN,
  // The custom API-key question: a dialog with no name.
  's1-apikey-0': UNNAMED,
  's1-apikey-1': INPUT_BOX,
  // The ready input box: with no prompt, after one, with hooks off.
  's1-ready-noprompt-final': INPUT_BOX,
  's1-ready-prompt-final': INPUT_BOX,
  's1-hooksoff-0': INPUT_BOX,
  's1-slowmcp-noprompt-ready-at-452ms': INPUT_BOX,
  's1-slowmcp-noprompt-final': INPUT_BOX,
  's1-slowmcp-prompt-final': INPUT_BOX,
  // The box drawn while the agent works: not ready for a prompt.
  's1-slowmcp-prompt-ready-at-439ms': NOTHING,
  // Local commands as the launch prompt: the box back, but for /help's panel.
  's2-clear-launch': INPUT_BOX,
  's2-clear-typed': INPUT_BOX,
  's2-compact-launch': INPUT_BOX,
  's2-compact-typed': INPUT_BOX,
  's2-context-launch': INPUT_BOX,
  's2-context-typed': INPUT_BOX,
  's2-help-launch': panel('help'),
  's2-help-typed': panel('help'),
  's2-help-esc-launch': panel('help'),
  's2-help-esc-after-Escape': INPUT_BOX,
  's2-help-esc-typed': INPUT_BOX,
  // Sessions after a turn, with the sandbox and the person's settings.
  's3-fake-fail-tui': INPUT_BOX,
  's3-fake-nofail-tui': INPUT_BOX,
  's3-missing-nofail-tui': INPUT_BOX,
  's3-missing-unset-tui': INPUT_BOX,
  's5-control-inherited': INPUT_BOX,
  's5-settings-base-url': INPUT_BOX,
  's5-settings-quiet-only': INPUT_BOX,
  // The agent retrying the API: working, not ready.
  's5-settings-bedrock': NOTHING,
  // A turn and a compaction in each mode the driver runs, a draft in the box or none: busy
  // shows the spinner's row above the box, whatever the footer says; idle, none.
  ...byMode({
    'busy-empty': NOTHING,
    'busy-draft': NOTHING,
    'idle-empty': INPUT_BOX,
    'idle-draft': INPUT_BOX,
    'compacting-empty': NOTHING,
    'compacting-draft': NOTHING,
    'after-compact': INPUT_BOX,
  }),
  // A hook of the turn awaited, a tool running, an answer streaming: busy, a draft or none.
  ...Object.fromEntries(
    ['hook-UserPromptSubmit', 'hook-PreToolUse', 'hook-PostToolUse', 'hook-Stop']
      .concat(['tool-running', 'streaming'])
      .flatMap((name) => [
        [`s6-${name}-empty`, NOTHING],
        [`s6-${name}-draft`, NOTHING],
      ]),
  ),
  // Idle with a background shell: the turn's last row says the shell runs on.
  's6-idle-background-shell-empty': INPUT_BOX,
  's6-idle-background-shell-draft': INPUT_BOX,
  // Panels a launch prompt opens, each by its name (`/config`'s with a search typed, and its list after an Esc), and the box
  // once one closed (Esc on `/cost`'s, a choice on `/model`'s); the box drawn while the agent's
  // SessionStart hook runs, before it takes the prompt: working, nothing to type into.
  's7-cost-launch': panel('cost'),
  's7-status-launch': panel('status'),
  's7-config-launch': panel('config'),
  's7-config-search': panel('config'),
  's7-config-list': panel('config'),
  's7-model-launch': panel('model'),
  's7-cost-closed': INPUT_BOX,
  's7-model-chosen': INPUT_BOX,
  's7-start-hook-running': NOTHING,
  // An early Esc over an empty box withdraws the prompt into it (one line, five lines, one line
  // wrapped over four rows); over a draft it interrupts, the draft alone left in the box. Before
  // the Esc, the spinner's row above the box, empty or holding a draft. The prompt and a draft
  // glued in the box, and a permission dialog the agent draws over it, which no hint names.
  's8-withdrawn-one-line': INPUT_BOX,
  's8-withdrawn-five-lines': INPUT_BOX,
  's8-withdrawn-wrapped-line': INPUT_BOX,
  // A prompt taller than the box withdrawn (20 lines, 40 lines, one line wrapped over 20 rows):
  // the box scrolled to its end, its rule saying how many rows are hidden above.
  's8-withdrawn-20-lines-scrolled': INPUT_BOX,
  's8-withdrawn-40-lines-scrolled': INPUT_BOX,
  's8-withdrawn-wrapped-20-rows-scrolled': INPUT_BOX,
  's8-interrupted-over-a-draft': INPUT_BOX,
  's8-busy-prompt-above-an-empty-box': NOTHING,
  's8-busy-a-draft-in-the-box': NOTHING,
  's8-prompt-glued-to-a-draft': INPUT_BOX,
  's8-permission-dialog': UNKNOWN,
  // Claude Code 2.1.341, which writes its key hints in lower case (`esc to close`, `enter to
  // confirm · esc to cancel`): the API key's question and the folder's trust, the panels a launch
  // prompt opens, and the box once `/help`'s closed.
  's9-apikey-0': UNNAMED,
  's9-trust-0': TRUST,
  's11-trust-0': TRUST,
  's9-help-launch': panel('help'),
  's9-help-closed': INPUT_BOX,
  's9-model-launch': panel('model'),
  's9-config-launch': panel('config'),
  's9-cost-launch': panel('cost'),
  's9-status-launch': panel('status'),
  // A permission dialog drawn while the box held text: the box stays under it, keeping the keys
  // until it is sent or cleared (`Send or clear your message to answer`): a dialog, not a box
  // free to type into.
  's9-permission-dialog-over-a-prompt': UNNAMED,
  // The same dialog over a box that draws nothing: it holds the typing's sentinel, which the
  // agent never draws, put back after a prompt was taken as the dialog came.
  's9-permission-dialog-over-an-undrawn-sentinel': UNNAMED,
  // A plan, the same way: not drawn at all until the box is sent or cleared (`Claude has a question
  // for you. It shows once you send or clear what you're typing.`).
  's9-plan-hidden-over-an-undrawn-sentinel': UNNAMED,
  // Claude Code 2.1.346: a `/compact` running, then interrupted by an Esc, which puts the command
  // back into an empty box (the agent's own hint after it, or the instructions given), and leaves
  // a draft as it was.
  's10-compacting-plain': NOTHING,
  's10-compacting-instructions': NOTHING,
  's10-compacting-draft': NOTHING,
  's10-compact-interrupted-plain': INPUT_BOX,
  's10-compact-interrupted-instructions': INPUT_BOX,
  's10-compact-interrupted-draft': INPUT_BOX,
  // Claude Code 2.1.346: the panels the local commands open (`/model` opens the config panel, its search
  // filled), a reply streaming, a permission dialog drawn over a draft, a permission dialog.
  'v2.1.346-panel-help-0': panel('help'),
  'v2.1.346-panel-status-0': panel('status'),
  'v2.1.346-panel-cost-0': panel('cost'),
  'v2.1.346-panel-config-0': panel('config'),
  'v2.1.346-panel-model-0': panel('config'),
  'v2.1.346-panel-config-open-0': panel('config'),
  'v2.1.346-working-turn-0': NOTHING,
  'v2.1.346-working-draft-0': NOTHING,
  'v2.1.346-dialog-over-draft-0': UNNAMED,
  'v2.1.346-permission-dialog-0': UNKNOWN,
  // The input box, as the agent draws it: a draft taller than the box, an entry recalled from the history, a shell draft, an empty box, a plain draft.
  'v2.1.346-box-tall-0': INPUT_BOX,
  'v2.1.346-box-recalled-0': INPUT_BOX,
  'v2.1.346-box-shell-0': INPUT_BOX,
  'v2.1.346-box-empty-0': INPUT_BOX,
  'v2.1.346-box-draft-0': INPUT_BOX,
  // Claude Code 2.1.351: the panels the local commands open (`/model` opens the config panel, its search
  // filled), a reply streaming, a permission dialog drawn over a draft, a permission dialog.
  'v2.1.351-panel-help-0': panel('help'),
  'v2.1.351-panel-status-0': panel('status'),
  'v2.1.351-panel-cost-0': panel('cost'),
  'v2.1.351-panel-config-0': panel('config'),
  'v2.1.351-panel-model-0': panel('config'),
  'v2.1.351-panel-config-open-0': panel('config'),
  'v2.1.351-working-turn-0': NOTHING,
  'v2.1.351-working-draft-0': NOTHING,
  'v2.1.351-dialog-over-draft-0': UNNAMED,
  'v2.1.351-permission-dialog-0': UNKNOWN,
  // Claude Code 2.1.352: the panels the local commands open (`/model` opens the config panel, its search
  // filled), a reply streaming, a permission dialog drawn over a draft, a permission dialog.
  'v2.1.352-panel-help-0': panel('help'),
  'v2.1.352-panel-status-0': panel('status'),
  'v2.1.352-panel-cost-0': panel('cost'),
  'v2.1.352-panel-config-0': panel('config'),
  'v2.1.352-panel-model-0': panel('config'),
  'v2.1.352-panel-config-open-0': panel('config'),
  'v2.1.352-working-turn-0': NOTHING,
  'v2.1.352-working-draft-0': NOTHING,
  'v2.1.352-dialog-over-draft-0': UNNAMED,
  'v2.1.352-permission-dialog-0': UNKNOWN,
  // Claude Code 2.1.353: the panels the local commands open (`/model` opens the config panel, its search
  // filled), a reply streaming, a permission dialog drawn over a draft, a permission dialog.
  'v2.1.353-panel-help-0': panel('help'),
  'v2.1.353-panel-status-0': panel('status'),
  'v2.1.353-panel-cost-0': panel('cost'),
  'v2.1.353-panel-config-0': panel('config'),
  'v2.1.353-panel-model-0': panel('config'),
  'v2.1.353-panel-config-open-0': panel('config'),
  'v2.1.353-working-turn-0': NOTHING,
  'v2.1.353-working-draft-0': NOTHING,
  'v2.1.353-dialog-over-draft-0': UNNAMED,
  'v2.1.353-permission-dialog-0': UNKNOWN,
  // The input box, as the agent draws it: a draft taller than the box, an entry recalled from the history, a shell draft, an empty box, a plain draft.
  'v2.1.353-box-tall-0': INPUT_BOX,
  'v2.1.353-box-recalled-0': INPUT_BOX,
  'v2.1.353-box-shell-0': INPUT_BOX,
  'v2.1.353-box-empty-0': INPUT_BOX,
  'v2.1.353-box-draft-0': INPUT_BOX,
};

/** The screens of each case in each mode the driver runs, named `s6-<mode>-<case>`. */
function byMode(cases: Readonly<Record<string, ScreenReading>>): Record<string, ScreenReading> {
  return Object.fromEntries(
    ['default', 'acceptEdits', 'plan', 'bypassPermissions'].flatMap((mode) =>
      Object.entries(cases).map(([name, reading]) => [`s6-${mode}-${name}`, reading]),
    ),
  );
}

function screen(name: string): string {
  return readFileSync(`${SCREENS}${name}.txt`, 'utf8');
}

/** A screen of the input box's own fixtures: a draft scrolled, an entry recalled from the history. */
function inputBoxScreen(name: string): string {
  return readFileSync(new URL(`../fixtures/input-box/${name}.txt`, import.meta.url), 'utf8');
}

const readScreen = (text: string) => claudeCode().readScreen(text);

/** Wraps every row longer than the width at its last space before it, as the agent's own layout does in a narrower terminal. */
function narrowed(text: string, width: number): string {
  return text
    .split('\n')
    .flatMap((row) => wrap(row, width))
    .join('\n');
}

function wrap(row: string, width: number): string[] {
  if (row.length <= width || !row.trim().includes(' ')) return [row.slice(0, width)];
  const cut = row.lastIndexOf(' ', width);
  if (cut <= row.search(/\S/)) return [row.slice(0, width)];
  return [row.slice(0, cut), ...wrap(` ${row.slice(cut + 1)}`, width)];
}

/** The 25 screens of dialogs by the choice list's rule, that the corpus holds. */
const DIALOGS_BY_CHOICE = [
  's1-apikey-0',
  's9-apikey-0',
  's1-bypass-0',
  's1-bypass-1',
  's1-bypass-esc-0',
  's1-bypass-esc-1',
  's1-bypass-yes-0',
  's1-bypass-yes-1',
  's1-login-noconfig-0',
  's1-login-noconfig-1',
  's1-login-nokey-0',
  's1-login-nokey-1',
  's1-onboarding-0',
  's1-trust-0',
  's1-trust-1',
  's1-trust-bypass-0',
  's1-trust-bypass-1',
  's1-trust-bypass-2',
  's1-trust-bypass-3',
  's1-trust-esc-0',
  's1-trust-esc-1',
  's1-trust-yes-0',
  's1-trust-yes-1',
  's9-trust-0',
  's11-trust-0',
];

/** The screens of dialogs with no choice list drawn: the security notes, and those that wait for the box. */
const DIALOGS_BY_OTHER_MEANS = [
  ...['2.1.346', '2.1.351', '2.1.352', '2.1.353'].map(
    (version) => `v${version}-dialog-over-draft-0`,
  ),
  's1-onboarding-1',
  's9-permission-dialog-over-a-prompt',
  's9-permission-dialog-over-an-undrawn-sentinel',
  's9-plan-hidden-over-an-undrawn-sentinel',
];

/** The screens a person calls panels: the 14 of the older corpus and the 24 of the four newest agents'. */
const PANEL_SCREENS = [
  's2-help-launch',
  's2-help-typed',
  's2-help-esc-launch',
  's7-cost-launch',
  's7-status-launch',
  's7-config-launch',
  's7-config-search',
  's7-config-list',
  's7-model-launch',
  's9-help-launch',
  's9-model-launch',
  's9-config-launch',
  's9-cost-launch',
  's9-status-launch',
  ...['2.1.346', '2.1.351', '2.1.352', '2.1.353'].flatMap((version) =>
    ['help', 'status', 'cost', 'config', 'model', 'config-open'].map(
      (name) => `v${version}-panel-${name}-0`,
    ),
  ),
];

/** The screen with every letter and digit of every row replaced by `x`, but the rows `keep` names. */
function withoutWords(text: string, keep: (row: string) => boolean = isFrame): string {
  return text
    .split('\n')
    .map((row) => (keep(row) ? row : row.replace(/[\p{L}\p{N}]/gu, 'x')))
    .join('\n');
}

/** The row a panel is drawn under: only `▔`, ten or more, at column 0. */
const isFrame = (row: string) => /^▔{10,}\s*$/u.test(row);

/** The rows of a screen that hold any of the words, in the order the screen draws them; each word is on a row. */
function rowsWith(name: string, ...words: string[]): string {
  const rows = screen(name).split('\n');
  for (const word of words) expect(rows.some((row) => row.includes(word))).toBe(true);
  return rows.filter((row) => words.some((word) => row.includes(word))).join('\n');
}

/** A screen of the choice rows alone: a marker row and its options, under a neutral line. */
function choice(...options: string[]): string {
  const [selected, ...others] = options;
  return [' Choose', ` ❯ ${selected}`, ...others.map((option) => `   ${option}`)].join('\n');
}

describe('a panel, read by the frame the agent draws it in', () => {
  it.each(PANEL_SCREENS)('reads a panel by its frame when no word of it shows: %s', (name) => {
    expect(readScreen(withoutWords(screen(name)))).toEqual(panel('unnamed'));
  });

  it.each([
    [
      'indented by one column',
      (rows: string[]) => rows.map((row) => (isFrame(row) ? ` ${row}` : row)),
      UNKNOWN,
    ],
    [
      'nine of its sign',
      (rows: string[]) => rows.map((row) => (isFrame(row) ? '▔'.repeat(9) : row)),
      UNKNOWN,
    ],
    [
      'followed by a letter',
      (rows: string[]) => rows.map((row) => (isFrame(row) ? `${'▔'.repeat(10)}a` : row)),
      UNKNOWN,
    ],
    [
      'ten of its sign',
      (rows: string[]) => rows.map((row) => (isFrame(row) ? '▔'.repeat(10) : row)),
      panel('unnamed'),
    ],
    [
      'forty of its sign and trailing blanks',
      (rows: string[]) => rows.map((row) => (isFrame(row) ? `${'▔'.repeat(40)}   ` : row)),
      panel('unnamed'),
    ],
  ])('takes a frame that is %s as the reading says', (_, framed, reading) => {
    const text = withoutWords(screen('s2-help-launch'));

    expect(readScreen(framed(text.split('\n')).join('\n'))).toEqual(reading);
  });

  it('reads the box, or a dialog that waits for it, before a frame row', () => {
    const frame = `${'▔'.repeat(30)}\n`;

    expect(readScreen(frame + screen('s6-default-idle-draft'))).toEqual(INPUT_BOX);
    expect(readScreen(frame + screen('s9-permission-dialog-over-a-prompt'))).toEqual(UNNAMED);
  });

  it('reads as a panel exactly the screens listed here, and none else', () => {
    const panels = corpus()
      .filter(({ text }) => readScreen(text).shows === 'panel')
      .map(({ name }) => name);

    expect({
      extra: panels.filter((name) => !PANEL_SCREENS.includes(name)),
      missing: PANEL_SCREENS.filter((name) => !panels.includes(name)),
    }).toEqual({ extra: [], missing: [] });
  });
});

describe("the Claude Code driver's reading of the screen", () => {
  it('has an expectation for every screen of the corpus', () => {
    const saved = corpus();
    const unexpected = saved
      .filter(({ name }) => !(name in EXPECTED))
      .map(({ name, version }) => `${name} (Claude Code ${version}) has no expectation`);
    const unsaved = Object.keys(EXPECTED)
      .filter((name) => !saved.some((one) => one.name === name))
      .map((name) => `${name} is expected and not saved`);

    expect([...unexpected, ...unsaved]).toEqual([]);
    expect(saved.map(({ name }) => name).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(corpus().map(({ name, version }) => [name, version] as const))(
    'reads %s (Claude Code %s)',
    (name, version) => {
      expect(readScreen(screen(name)), `${name} of Claude Code ${version}`).toEqual(EXPECTED[name]);
    },
  );

  it('reads as a dialog exactly the screens listed here, and none else', () => {
    const saved = readdirSync(SCREENS)
      .filter((name) => name.endsWith('.txt'))
      .map((name) => name.slice(0, -'.txt'.length));
    const dialogs = saved.filter((name) => readScreen(screen(name)).shows === 'dialog');
    const listed = [...DIALOGS_BY_CHOICE, ...DIALOGS_BY_OTHER_MEANS];

    expect({
      extra: dialogs.filter((name) => !listed.includes(name)),
      missing: listed.filter((name) => !dialogs.includes(name)),
    }).toEqual({ extra: [], missing: [] });
  });

  it.each([
    ['s11-trust-0', ['No, exit', 'Yes, I trust this folder']],
    ['s1-bypass-0', ['No, exit', 'Yes, I accept']],
    [
      's1-login-nokey-1',
      ['Claude account with subscription', 'Anthropic Console account', '3rd-party platform'],
    ],
    ['s1-onboarding-0', ['Auto (match terminal)', 'Dark mode', 'Light mode']],
    ['s1-apikey-0', ['Yes', 'No (recommended)']],
  ] as const)('reads %s by its choice rows alone', (name, words) => {
    expect(readScreen(rowsWith(name, ...words))).toEqual(EXPECTED[name]);
  });

  describe("a dialog's name rests on the words of its choice rows, never on its header or question", () => {
    const rewritten = (name: string, from: string | RegExp, to: string) => {
      expect(screen(name)).toMatch(from);
      return screen(name).replace(from, to);
    };

    it.each([
      ['s1-bypass-0', 'Yes, I accept', 'Yes, go on'],
      ['s1-login-nokey-1', /account/g, 'plan'],
      ['s1-onboarding-0', /(Dark|Light) mode/g, 'Night'],
    ] as const)('names none of %s when its choice is reworded %s → %s', (name, from, to) => {
      expect(readScreen(rewritten(name, from, to))).toEqual(UNNAMED);
    });

    it('names none by a row outside the choice list, nor by a second list', () => {
      const question = rewritten(
        's1-apikey-0',
        'Do you want to use this API key?',
        'Yes, I trust this folder',
      );
      const second = [' ❯ a', '   b', '', ' ❯ Yes, I trust this folder', '   No'].join('\n');

      expect(readScreen(question)).toEqual(UNNAMED);
      expect(readScreen(second)).toEqual(UNNAMED);
    });

    it.each(['s1-bypass-0', 's1-login-nokey-1', 's1-onboarding-0', 's11-trust-0', 's1-apikey-0'])(
      'falls to the anchors, which name nothing, when %s has no marker row',
      (name) => {
        expect(readScreen(rewritten(name, '❯', ' '))).toEqual(UNNAMED);
      },
    );

    it('names the security notes by their own words, which have no choice row to rest on', () => {
      expect(readScreen(screen('s1-onboarding-1'))).toEqual(ONBOARDING);
    });

    it('reads a dialog with no marker row and no anchor as a screen it does not know', () => {
      const bare = rewritten('s11-trust-0', '❯', ' ').replace(/^ enter to confirm.*$/m, '');

      expect(readScreen(bare)).toEqual(UNKNOWN);
    });

    it.each([
      [['No, exit', 'Yes, I accept'], BYPASS],
      [['No, exit', 'Yes, I trust this folder'], TRUST],
      [['1. Claude account with subscription', '2. Anthropic Console account'], LOGIN],
      [['✔ Auto', 'Dark mode', 'Light mode'], ONBOARDING],
      [['Yes', 'No (recommended)'], UNNAMED],
      [['No, exit', 'Yes, I accept the trust of this folder'], TRUST],
      [['Accept the account', 'Decline'], LOGIN],
    ] as const)('gives the choice %j the name %j, the first whose test holds', (options, named) => {
      expect(readScreen(choice(...options))).toEqual(named);
    });

    it('is not named by a header of another dialog', () => {
      const warned = [
        ' WARNING: Claude Code running in Bypass Permissions mode',
        choice('No, exit', 'Yes, I trust this folder'),
      ].join('\n');

      expect(readScreen(warned)).toEqual(TRUST);
    });
  });

  describe('a choice list is read only where the screen has one', () => {
    it.each([
      ['a lone marker', [' Pick', ' ❯ only one']],
      ['a prompt echoed above a list', ['❯ hello', '● ok', '  ❯ Yes', '    No']],
      ['a shell command echoed above a list', ['! ls', '● ok', '  ❯ Yes', '    No']],
      ['an option after a blank row', [' ❯ a', '', '    b']],
      ["the theme picker's code preview", [' ❯ only', '  1  function greet() {', '  2 -  x']],
      ['a marker with nothing after it', [' Pick', ' ❯ ', '   b']],
    ] as const)('reads %s as a screen it does not know', (_what, rows) => {
      expect(readScreen(rows.join('\n'))).toEqual(UNKNOWN);
    });

    it("reads a live input box by the box, not by a list or a panel's words in the conversation", () => {
      const idle = screen('s6-default-idle-draft');
      const listed = idle.replace('● Ready.', '  ❯ Yes\n    No');
      const quoted = idle.replace(
        '● Ready.',
        '  ❯ Yes\n    No\n  Help General Commands Custom commands Esc to close',
      );

      expect(readScreen(listed)).toEqual(INPUT_BOX);
      expect(readScreen(quoted)).toEqual(INPUT_BOX);
    });

    it.each([
      's7-config-launch',
      's7-config-list',
      's7-model-launch',
      's9-config-launch',
      's9-model-launch',
    ])(
      "reads %s's list as a panel with no name once its panel's words are gone: the frame claims it, and with the frame gone too it is a dialog",
      (name) => {
        const withoutPanelWords = screen(name)
          .split('\n')
          .filter((row) => !/Settings\s+Status\s+Config\s+Usage\s+Stats|Select model/.test(row));
        const withoutFrame = withoutPanelWords.filter((row) => !isFrame(row));

        expect(readScreen(withoutPanelWords.join('\n'))).toEqual(panel('unnamed'));
        expect(readScreen(withoutFrame.join('\n'))).toEqual(UNNAMED);
      },
    );

    it('reads a permission dialog whose conversation is scrolled off as a dialog with no name', () => {
      const scrolled = screen('s8-permission-dialog')
        .split('\n')
        .filter((row) => !/^[❯!]/.test(row))
        .join('\n');

      expect(readScreen(scrolled)).toEqual(UNNAMED);
    });

    it.each([
      [[' Do you trust it?', ' ❯ 1. Yes, I trust this', '      folder', '   2. No, exit']],
      [[' Trust this folder?', ' ❯ No, exit', '   Yes, I trust this', '     folder']],
    ])(
      'reads the options of a wrapped choice as one list, and names none whose words are split: %j',
      (rows) => {
        expect(readScreen(rows.join('\n'))).toEqual(UNNAMED);
      },
    );

    it('reads a list between two rules as a dialog, never as an input box', () => {
      const rule = '─'.repeat(120);

      expect(readScreen(`${rule}\n ❯ No, exit\n   Yes\n${rule}`)).toEqual(UNNAMED);
    });
  });

  it.each(
    [
      ...[
        's1-trust-0',
        's1-bypass-0',
        's1-onboarding-0',
        's1-onboarding-1',
        's1-login-nokey-1',
        's1-apikey-0',
        's1-ready-noprompt-final',
        's6-default-busy-draft',
        's6-hook-PreToolUse-draft',
        's6-default-idle-draft',
      ],
      ...DIALOGS_BY_CHOICE,
    ].filter((name, at, names) => names.indexOf(name) === at),
  )('reads %s the same in a terminal 60 columns wide, its sentences wrapped', (name) => {
    expect(readScreen(narrowed(screen(name), 60)), name).toEqual(EXPECTED[name]);
  });

  describe("the folder's trust is named by its choice, not by the agent's header or question", () => {
    const trust = () => screen('s11-trust-0');
    const rewritten = (from: string, to: string) => {
      expect(trust()).toContain(from);
      return trust().replace(from, to);
    };

    it('reads it with the header gone, or the question rewritten', () => {
      expect(readScreen(rewritten('Trust this folder?', ''))).toEqual(TRUST);
      expect(
        readScreen(
          rewritten('Files here can run code without asking.', 'Only go on if you know it.'),
        ),
      ).toEqual(TRUST);
    });

    it.each([
      ['Yes, I trust this folder', 'Yes, trust this workspace'],
      ['Yes, I trust this folder', '1. Yes, I trust the files in this directory'],
    ])('reads it when the choice is worded %s → %s', (from, to) => {
      expect(readScreen(rewritten(from, to))).toEqual(TRUST);
    });

    it('names no dialog, and guesses none, when its choice says nothing of trust', () => {
      expect(
        readScreen(rewritten('Yes, I trust this folder', 'Yes, let Claude work here')),
      ).toEqual(UNNAMED);
    });
  });

  it('tells nothing of a blank screen: the agent has drawn nothing yet', () => {
    expect(readScreen('')).toEqual(NOTHING);
    expect(readScreen('\n\n\n')).toEqual(NOTHING);
  });

  it("takes no dialog's words in the conversation above the input box for the dialog", () => {
    const quoted = screen('s1-hooksoff-0').replace(
      '● scripted answer',
      '● Accessing workspace: Yes, I trust this folder · Select login method: · Enter to confirm · Esc to cancel',
    );

    expect(readScreen(quoted)).toEqual(INPUT_BOX);
  });

  it('takes no input box that a rule does not close for one', () => {
    const open = screen('s1-ready-noprompt-final').trimEnd().split('\n').slice(0, -2).join('\n');

    expect(readScreen(open)).toEqual(UNKNOWN);
  });

  it("takes no answer of the model's that ends in an ellipsis for the spinner", () => {
    const thinking = screen('s6-default-idle-draft').replace('● Ready.', '● Let me think…');

    expect(readScreen(thinking)).toEqual(INPUT_BOX);
  });

  it("takes no prompt of the person's that ends in an ellipsis for the spinner", () => {
    const interrupted = screen('s1-hooksoff-0').replace(
      /^● scripted answer$/m,
      '  ⎿  Interrupted · What should Claude do instead?',
    );

    expect(readScreen(interrupted.replace('❯ hello from launch', '❯ wait…'))).toEqual(INPUT_BOX);
  });

  it("reads a busy box as nothing by the footer's hint alone, the spinner's row out of sight", () => {
    const busy = screen('s6-default-busy-empty').replace(/^\S \S[^…]*….*$/mu, '');

    expect(readScreen(busy)).toEqual(NOTHING);
  });

  it('reads a box with text typed in it as free to type into', () => {
    const typed = screen('s1-ready-noprompt-final').replace(/^❯$/m, '❯ half a prompt');

    expect(readScreen(typed)).toEqual(INPUT_BOX);
  });
});

describe("the Claude Code driver's sign on screen that a panel a launch prompt opened closed", () => {
  const closed = (name: string) => claudeCode().screenStateSigns.launchPanelClosed(screen(name));

  it.each(['s2-help-esc-after-Escape', 's7-cost-closed', 's7-model-chosen'])(
    'reads %s: the box back, no spinner above it',
    (name) => {
      expect(closed(name)).toBe(true);
    },
  );

  it.each([
    's2-help-launch',
    's7-cost-launch',
    's7-status-launch',
    's7-config-launch',
    's7-config-search',
    's7-config-list',
    's7-model-launch',
  ])('reads no close on %s: the panel shows', (name) => {
    expect(closed(name)).toBe(false);
  });

  it.each(
    Object.keys(EXPECTED).filter(
      (name) => name.startsWith('s6-') && EXPECTED[name]?.shows === 'nothing',
    ),
  )('reads no close on %s: the spinner shows above the box, a draft in it or none', (name) => {
    expect(closed(name)).toBe(false);
  });

  it("reads the spinner's row alone, never the footer: its hint, which a draft hides, is no sign", () => {
    const hintOnly = screen('s6-default-busy-empty').replace(/^\S \S[^…]*….*$/mu, '');

    expect(closed('s6-default-busy-draft')).toBe(false);
    expect(claudeCode().screenStateSigns.launchPanelClosed(hintOnly)).toBe(true);
  });

  it('reads no close on a screen with no input box: blank, or one the driver does not know', () => {
    expect(claudeCode().screenStateSigns.launchPanelClosed('')).toBe(false);
    expect(closed('s1-offline-nokey-0')).toBe(false);
  });
});

describe("the Claude Code driver's sign on screen that an early Esc withdrew the turn's prompt", () => {
  const FIVE_LINES = 'p-one first line\np-two\np-three\np-four\np-five last';
  const WRAPPED_LINE = Array.from({ length: 60 }, (_, index) => `word${index}`).join(' ');
  const tallLines = (count: number) =>
    Array.from(
      { length: count },
      (_, index) => `tall line ${String(index + 1).padStart(2, '0')}`,
    ).join('\n');
  const LONG_WRAPPED_LINE = Array.from({ length: 480 }, (_, index) => `w${index}`).join(' ');
  const withdrawn = (name: string, prompt: string) =>
    claudeCode().screenStateSigns.promptWithdrawn(screen(name), prompt);

  it.each([
    ['s8-withdrawn-one-line', 'withdraw me'],
    ['s8-withdrawn-five-lines', FIVE_LINES],
    ['s8-withdrawn-wrapped-line', WRAPPED_LINE],
  ])('reads %s: the box holds the prompt, no spinner above it', (name, prompt) => {
    expect(withdrawn(name, prompt)).toBe(true);
  });

  it.each([
    ['s8-withdrawn-20-lines-scrolled', tallLines(20)],
    ['s8-withdrawn-40-lines-scrolled', tallLines(40)],
    ['s8-withdrawn-wrapped-20-rows-scrolled', LONG_WRAPPED_LINE],
  ])(
    'reads %s: a box scrolled to its end, rows hidden above, shows the end of the prompt',
    (name, prompt) => {
      expect(withdrawn(name, prompt)).toBe(true);
    },
  );

  it('reads no withdrawal from a box scrolled to its end whose text is not the end of the prompt', () => {
    expect(withdrawn('s8-withdrawn-20-lines-scrolled', tallLines(19))).toBe(false);
    expect(withdrawn('s8-withdrawn-20-lines-scrolled', `${tallLines(20)}\none more`)).toBe(false);
    expect(withdrawn('s8-withdrawn-40-lines-scrolled', tallLines(20))).toBe(false);
  });

  it('compares with every run of whitespace left out: the box breaks a wrapped line where a space was', () => {
    expect(withdrawn('s8-withdrawn-wrapped-line', WRAPPED_LINE.replaceAll(' ', '  '))).toBe(true);
    expect(withdrawn('s8-withdrawn-five-lines', FIVE_LINES.replaceAll('\n', ' '))).toBe(true);
  });

  it('reads no withdrawal where the turn was interrupted over a draft: the box holds the draft alone', () => {
    expect(withdrawn('s8-interrupted-over-a-draft', 'the sent prompt')).toBe(false);
  });

  it('reads no withdrawal where the box holds the prompt and more, or another text', () => {
    expect(withdrawn('s8-prompt-glued-to-a-draft', 'the sent prompt')).toBe(false);
    expect(withdrawn('s8-withdrawn-one-line', 'withdraw')).toBe(false);
    expect(withdrawn('s8-withdrawn-one-line', 'withdraw me now')).toBe(false);
  });

  it("reads no withdrawal while the spinner's row shows: the prompt above an empty box, or the text in the box", () => {
    expect(withdrawn('s8-busy-prompt-above-an-empty-box', 'withdraw me')).toBe(false);
    expect(withdrawn('s8-busy-a-draft-in-the-box', 'my one-line draft')).toBe(false);
  });

  it("reads the spinner's row, never the footer: its hint alone does not keep a withdrawal from reading", () => {
    const footerHintOnly = screen('s8-withdrawn-one-line').replace(
      '⏸ manual mode on',
      '⏸ manual mode on · esc to interrupt · ← for agents',
    );

    expect(claudeCode().screenStateSigns.promptWithdrawn(footerHintOnly, 'withdraw me')).toBe(true);
  });

  it('reads no withdrawal from a box in shell mode, its text the prompt', () => {
    const shell = screen('s8-withdrawn-one-line').replace(/^❯(.)withdraw me$/mu, '!$1withdraw me');

    expect(shell).not.toBe(screen('s8-withdrawn-one-line'));

    expect(claudeCode().screenStateSigns.promptWithdrawn(shell, 'withdraw me')).toBe(false);
  });

  it('reads no withdrawal where no input box shows: a dialog over it, a blank screen, one it does not know', () => {
    expect(withdrawn('s8-permission-dialog', 'Make a file')).toBe(false);
    expect(withdrawn('s1-trust-0', 'withdraw me')).toBe(false);
    expect(claudeCode().screenStateSigns.promptWithdrawn('', 'withdraw me')).toBe(false);
    expect(withdrawn('s1-offline-nokey-0', 'withdraw me')).toBe(false);
  });

  it('reads no withdrawal from a box scrolled whose prompt is no longer than what it shows: the box holds more', () => {
    const scrolled = inputBoxScreen('a1-draft-25-lines-cursor-up-1-downs');
    const shown = Array.from(
      { length: 15 },
      (_, index) => `draft line ${String(index + 11).padStart(2, '0')}`,
    ).join('\n');

    expect(claudeCode().screenStateSigns.promptWithdrawn(scrolled, shown)).toBe(false);
  });

  it('reads no withdrawal from a box scrolled off its end, rows hidden below: the cursor is not at the end', () => {
    const scrolled = inputBoxScreen('a1-draft-25-lines-cursor-up-0-setup');
    // The rows it shows end the text compared: only the rows hidden below tell it is not the box's end.
    const draft = Array.from(
      { length: 22 },
      (_, index) => `draft line ${String(index + 1).padStart(2, '0')}`,
    ).join('\n');

    expect(claudeCode().screenStateSigns.promptWithdrawn(scrolled, draft)).toBe(false);
  });

  it('reads no withdrawal of an empty prompt from an empty box: nothing was withdrawn', () => {
    expect(withdrawn('s1-ready-noprompt-final', '')).toBe(false);
  });

  it('reads no withdrawal from an entry the person recalled from the history, the same text in it', () => {
    const recalled = inputBoxScreen('b1-history-empty-box-up-0-setup');

    expect(claudeCode().screenStateSigns.promptWithdrawn(recalled, 'past prompt two')).toBe(false);
  });
});

describe("the Claude Code driver's sign on screen that an Esc interrupted a /compact", () => {
  const withdrawn = (text: string) => claudeCode().screenStateSigns.compactionWithdrawn(text);
  const INTERRUPTED = 's10-compact-interrupted-plain';
  /** The interrupted screen, its box's row holding another text (the last row a `❯` starts). */
  const boxHolding = (row: string) => {
    const rows = screen(INTERRUPTED).split('\n');
    rows[rows.findLastIndex((shown) => shown.startsWith('❯'))] = row;
    return rows.join('\n');
  };

  it.each([INTERRUPTED, 's10-compact-interrupted-instructions'])(
    'reads %s: the command back in the box, no spinner above it',
    (name) => {
      expect(withdrawn(screen(name))).toBe(true);
    },
  );

  it.each([
    's10-compacting-plain',
    's10-compacting-instructions',
    's10-compacting-draft',
    's6-default-after-compact',
  ])('reads no interruption on %s: it runs, or the box holds no command', (name) => {
    expect(withdrawn(screen(name))).toBe(false);
  });

  it('reads no interruption from a draft alone in the box: the transcript tells that one', () => {
    expect(withdrawn(screen('s10-compact-interrupted-draft'))).toBe(false);
  });

  it('reads no interruption while the spinner shows, the command typed again in the box', () => {
    const running = screen('s10-compacting-draft').replace('my draft', '/compact');

    expect(running).not.toBe(screen('s10-compacting-draft'));
    expect(withdrawn(running)).toBe(false);
  });

  it.each(['❯ /compactor', '❯ please /compact', '! /compact', '❯ /context', '❯ '])(
    'reads no interruption from a box holding %j',
    (row) => {
      expect(withdrawn(boxHolding('❯ /compact'))).toBe(true);
      expect(withdrawn(boxHolding(row))).toBe(false);
    },
  );

  it('reads no interruption from the command recalled from the history', () => {
    const rows = boxHolding('❯ /compact').split('\n');
    const top = rows.findLastIndex((row) => row.startsWith('❯')) - 1;
    rows[top] = `${'─'.repeat(100)} History 1/2 ${'─'.repeat(7)}`;

    expect(withdrawn(rows.join('\n'))).toBe(false);
  });

  it('reads no interruption where no input box shows', () => {
    expect(withdrawn('')).toBe(false);
    expect(withdrawn(screen('s9-help-launch'))).toBe(false);
  });
});

describe("the Claude Code driver's sign on screen that the agent waits for a prompt", () => {
  const ready = (name: string) => claudeCode().screenStateSigns.readyForAPrompt(screen(name));
  const MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];

  it.each([
    's1-ready-noprompt-final',
    ...MODES.flatMap((mode) => [`s6-${mode}-idle-empty`, `s6-${mode}-idle-draft`]),
  ])('reads %s: the box, no spinner above it, empty or holding a draft', (name) => {
    expect(ready(name)).toBe(true);
  });

  it.each(
    Object.keys(EXPECTED).filter(
      (name) => name.startsWith('s6-') && EXPECTED[name]?.shows === 'nothing',
    ),
  )('reads no wait on %s: the spinner shows above the box, a draft in it or none', (name) => {
    expect(ready(name)).toBe(false);
  });

  it.each(['s8-permission-dialog', 's1-trust-0', 's2-help-launch'])(
    'reads no wait on %s: no input box, a dialog or a panel in its place',
    (name) => {
      expect(ready(name)).toBe(false);
    },
  );
});

describe("the Claude Code driver's reading of a dialog that waits for the input box", () => {
  const waits = (text: string) => claudeCode().dialogWaitsForTheBox(text);
  const overAPrompt = () => screen('s9-permission-dialog-over-a-prompt');

  it('reads a dialog drawn over a box that holds text: the keys go to the box', () => {
    expect(waits(overAPrompt())).toBe(true);
  });

  it("reads the wait over a box that draws nothing: its hint shows only while the box holds something, the typing's sentinel too, which the agent never draws", () => {
    const undrawn = screen('s9-permission-dialog-over-an-undrawn-sentinel');

    expect(claudeCode().readInputBox(undrawn)?.text.trim()).toBe('');
    expect(waits(undrawn)).toBe(true);
  });

  it('reads the wait of a dialog hidden until the box is sent or cleared: a plan, over a box that draws nothing', () => {
    expect(waits(screen('s9-plan-hidden-over-an-undrawn-sentinel'))).toBe(true);
  });

  it.each(['s8-permission-dialog', 's6-default-idle-draft', 's9-help-closed', 's1-trust-0'])(
    "reads no wait on %s: a dialog in the box's place, or a box with no dialog over it",
    (name) => {
      expect(waits(screen(name))).toBe(false);
    },
  );

  it('reads none of the box signs from the box under the dialog: no panel closed, no prompt withdrawn, no wait for a prompt', () => {
    const signs = claudeCode().screenStateSigns;
    const typed = claudeCode().readInputBox(overAPrompt())?.text ?? '';

    expect(typed).not.toBe('');
    expect(signs.launchPanelClosed(overAPrompt())).toBe(false);
    expect(signs.readyForAPrompt(overAPrompt())).toBe(false);
    expect(signs.promptWithdrawn(overAPrompt(), typed)).toBe(false);
    expect(signs.compactionWithdrawn(overAPrompt().replace(typed, '/compact'))).toBe(false);
  });
});
