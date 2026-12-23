import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WORDING } from '../../src/claude-code/agent-wording.ts';
import { claudeCode } from '../../src/claude-code/index.ts';
import { historyEntriesIn } from '../../src/claude-code/record-reading.ts';
import {
  commandEntryOf,
  createTranscriptReading,
  isInterruption,
} from '../../src/claude-code/transcript-watch.ts';
import { knownVersions, VERSION_LINES } from '../support/agent-versions.ts';
import { corpus } from '../support/screen-corpus.ts';
import { transcripts } from '../support/transcript-corpus.ts';

/**
 * The one module that holds the agent's words (`src/claude-code/agent-wording.ts`):
 * each reading in it says what it decides and the versions of the agent it was
 * seen on, and a version it lists is one the repository holds a fixture of.
 */

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
const MODULE = 'claude-code/agent-wording.ts';

/** The readings the module holds, by name. */
const KEYS = [
  'inputBox',
  'spinnerRow',
  'workingHint',
  'waitsForTheBox',
  'panelFrame',
  'panels',
  'trustChoice',
  'otherDialogChoices',
  'dialogAnchors',
  'interruption',
  'localCommand',
  'agentsOwnPrompt',
  'errorPrefix',
  'versionToken',
  'notLoggedIn',
];

/** The reading of a key, or `undefined` when the module holds none. */
const entryOf = (key: string) =>
  (
    WORDING as unknown as Record<
      string,
      { decides: string; seen: readonly string[]; words: unknown }
    >
  )[key];

/** Compares two versions number by number. */
function byNumber(left: string, right: string): number {
  const [a, b] = [left, right].map((version) => version.split('.').map(Number));
  for (let at = 0; at < 3; at += 1) {
    const difference = (a?.[at] ?? 0) - (b?.[at] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Every function inside a value, with the path to it. */
function functionsIn(value: unknown, path = 'words'): string[] {
  if (typeof value === 'function') return [path];
  if (typeof value !== 'object' || value === null || value instanceof RegExp) return [];
  return Object.entries(value).flatMap(([key, inner]) => functionsIn(inner, `${path}.${key}`));
}

describe("the module of the agent's words", () => {
  it('holds exactly the fifteen readings, each as { decides, seen, words }', () => {
    expect(Object.keys(WORDING).sort()).toEqual([...KEYS].sort());
    for (const key of KEYS) {
      expect(Object.keys(entryOf(key) ?? {}).sort(), key).toEqual(['decides', 'seen', 'words']);
    }
  });

  it.each(KEYS)('names what %s decides, with its tier, and holds words and no function', (key) => {
    const entry = entryOf(key);

    expect(entry, key).toBeDefined();
    expect(entry?.decides).toMatch(/^tier [12]: \S/);
    expect(['object', 'string']).toContain(typeof entry?.words);
    expect(entry?.words).toBeTruthy();
    expect(functionsIn(entry?.words)).toEqual([]);
  });

  it.each(KEYS)(
    'lists the versions %s was seen on, oldest first, each one the repository holds a fixture of',
    (key) => {
      const { seen } = entryOf(key) ?? { seen: [] };
      const held = knownVersions();

      expect(seen.length, `${key} lists no version`).toBeGreaterThan(0);
      expect(
        [...seen].sort(byNumber).filter((version, at, sorted) => sorted[at - 1] !== version),
        key,
      ).toEqual([...seen]);
      expect(
        seen
          .filter((version) => !held.includes(version))
          .map((version) => `${key} claims ${version}`),
      ).toEqual([]);
    },
  );

  it('lists, for the readings whose fixtures show them, exactly the versions that show them', () => {
    const versionsWhere = (
      shows: (entries: Record<string, unknown>[], version: string) => boolean,
    ) =>
      [
        ...new Set(
          transcripts()
            .filter(({ entries, version }) => shows(entries, version))
            .map((one) => one.version),
        ),
      ].sort(byNumber);
    const ownPrompts = (entries: Record<string, unknown>[]) => {
      const bytes = Buffer.from(`${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
      const { entries: read } = historyEntriesIn(bytes, createTranscriptReading('c1'));
      return read.some(({ facts }) =>
        facts.some((fact) => fact.type === 'prompt-taken' && fact.byAgent === true),
      );
    };
    const panelVersions = [
      ...new Set(
        corpus()
          .filter(({ text }) => claudeCode().readScreen(text).shows === 'panel')
          .map(({ version }) => version),
      ),
    ].sort(byNumber);

    expect(entryOf('interruption')?.seen).toEqual(
      versionsWhere((entries) => entries.some(isInterruption)),
    );
    expect(entryOf('localCommand')?.seen).toEqual(
      versionsWhere((entries) => entries.some((entry) => commandEntryOf(entry) !== undefined)),
    );
    expect(entryOf('agentsOwnPrompt')?.seen).toEqual(versionsWhere(ownPrompts));
    expect(entryOf('panelFrame')?.seen).toEqual(panelVersions);
    expect(entryOf('panels')?.seen).toEqual(panelVersions);
    expect(entryOf('versionToken')?.seen).toEqual(Object.keys(VERSION_LINES).sort(byNumber));
  });

  it('keeps the words of the readings moved into it in this module and nowhere else under src/', () => {
    const literals = [
      '[Request interrupted by user',
      '<local-command-caveat>',
      '<local-command-stdout>',
      '<local-command-stderr>',
      'Unknown command',
      '<task-notification',
      '<agent-message',
      'Another Claude session',
      'task-id',
      'Help General Commands Custom commands',
      'Settings Status Config Usage Stats',
      'Estimated cost:',
      'Session ID:',
      'Select model',
      'Enter to save · Esc to cancel',
      '▔',
      'esc to interrupt',
      'send or clear your message to answer',
      'it shows once you send or clear what you',
      'Select login method:',
      'Choose the text style that looks best with your terminal',
      'Security notes:',
      'Press Enter to continue',
      'Enter to confirm · Esc to cancel',
      'Not logged in',
    ];
    const code = Object.fromEntries(
      (readdirSync(SRC, { recursive: true }) as string[])
        .filter((file) => file.endsWith('.ts'))
        .map((file) => [
          relative(SRC, join(SRC, file)),
          readFileSync(join(SRC, file), 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .split('\n')
            .filter((row) => !row.trim().startsWith('//'))
            .join('\n'),
        ]),
    );

    const found = Object.fromEntries(
      literals.map((literal) => [
        literal,
        Object.keys(code)
          .filter((file) => (code[file] ?? '').includes(literal))
          .sort(),
      ]),
    );
    expect(found).toEqual(Object.fromEntries(literals.map((literal) => [literal, [MODULE]])));
  });

  it('gives the sorted union of the versions the repository holds a fixture of', () => {
    expect(knownVersions()).toEqual([
      '2.1.332',
      '2.1.341',
      '2.1.346',
      '2.1.351',
      '2.1.352',
      '2.1.353',
      '2.1.355',
    ]);
  });
});
