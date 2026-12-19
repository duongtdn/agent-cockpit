import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { historyEntriesIn } from '../../src/claude-code/record-reading.ts';
import {
  commandEntryOf,
  createTranscriptReading,
  isInterruption,
} from '../../src/claude-code/transcript-watch.ts';
import type { AgentSession } from '../support/agent-session.ts';
import { buildTranscripts, transcripts } from '../support/transcript-corpus.ts';
import { RECORDING_VARIABLE, recordTranscript } from '../support/transcript-recording.ts';

/**
 * The saved transcripts (`test/fixtures/transcripts/`): what Claude Code
 * wrote into a conversation, each file's version the one its entries carry.
 * Every transcript has a row here that a person wrote from reading it, and
 * every entry of each is read by each of the readings' anchors alone as it
 * is read by both.
 */

interface Row {
  readonly version: string;
  readonly interruptions: number;
  readonly caveats: number;
  readonly results: number;
  readonly commandNames: number;
  readonly ownPrompts: number;
}

const NONE = { interruptions: 0, caveats: 0, results: 0, commandNames: 0, ownPrompts: 0 };
const at = (version: string, counts: Partial<Row>): Row => ({ ...NONE, ...counts, version });
const OLD = '2.1.332';
const COMMAND = { caveats: 1, results: 1, commandNames: 1 };

/** What each saved transcript holds, by its file's name. */
const EXPECTED: Readonly<Record<string, Row>> = {
  'compact-completes': at(OLD, COMMAND),
  'compact-fails': at(OLD, COMMAND),
  'launch-clear': at(OLD, COMMAND),
  'launch-compact': at(OLD, COMMAND),
  'compact-interrupted': at(OLD, { caveats: 1 }),
  'launch-context': at(OLD, { results: 1, commandNames: 1 }),
  'launch-nosuchcommand': at(OLD, { results: 1 }),
  'interrupted-mid-stream': at(OLD, { interruptions: 1 }),
  'standing-e2': at(OLD, { interruptions: 1 }),
  'shell-task': at(OLD, { ownPrompts: 1 }),
  'task-launched': at(OLD, { ownPrompts: 1 }),
  'call-denied': at(OLD, {}),
  'channel-calls': at(OLD, {}),
  'launch-turn': at(OLD, {}),
  'standing-b': at(OLD, {}),
  'standing-c': at(OLD, {}),
  'standing-d': at(OLD, {}),
  'standing-e': at(OLD, {}),
  'standing-f': at(OLD, {}),
  'turn-failed': at(OLD, {}),
  'turn-with-calls': at(OLD, {}),
  ...Object.fromEntries(
    ['2.1.346', '2.1.351', '2.1.352', '2.1.353'].flatMap((version) => [
      [`v${version}-interrupts`, at(version, { interruptions: 2 })],
      [`v${version}-local-commands`, at(version, { caveats: 1, results: 3, commandNames: 2 })],
      [`v${version}-task-notification-shell`, at(version, { ownPrompts: 1 })],
    ]),
  ),
};

type Entry = Record<string, unknown>;

/** Tells a local command's name row: the entry that names the command, whichever kind it is. */
function isCommandName(entry: Entry): boolean {
  const content =
    entry.type === 'system' ? entry.content : (entry.message as Entry | undefined)?.content;
  return typeof content === 'string' && content.startsWith('<command-name>');
}

/** Whether the agent began the turn this prompt's entry opens, as history reads it. */
function beganByTheAgent(entry: Entry): boolean {
  const bytes = Buffer.from(`${JSON.stringify(entry)}\n`);
  const { entries } = historyEntriesIn(bytes, createTranscriptReading('c1'));
  return entries.some(({ facts }) =>
    facts.some((fact) => fact.type === 'prompt-taken' && fact.byAgent === true),
  );
}

/** What an entry is read as: the one thing each of the readings tells it, or nothing. */
function kindOf(entry: Entry): string {
  if (isInterruption(entry)) return 'interrupted';
  const command = commandEntryOf(entry);
  if (command !== undefined) return command;
  return beganByTheAgent(entry) ? 'own' : 'none';
}

/** The entry with every text it holds replaced by `x`: only its fields tell what it is. */
function withoutWords(entry: Entry): Entry {
  const message = entry.message as Entry | undefined;
  const content = message?.content;
  const masked = Array.isArray(content)
    ? content.map((block: Entry) => (block.type === 'text' ? { ...block, text: 'x' } : block))
    : typeof content === 'string'
      ? 'x'
      : content;
  return {
    ...entry,
    ...(typeof entry.content === 'string' ? { content: 'x' } : {}),
    ...(message === undefined ? {} : { message: { ...message, content: masked } }),
  };
}

/** The entry with the fields the agent gives left out: only its words tell what it is. */
function withoutFields(entry: Entry): Entry {
  const { rowSource: _a, isMeta: _b, origin: _c, turnOrigin: _d, ...kept } = entry;
  return kept;
}

/** An informational entry of an unknown command has no field to read it by. */
const hasNoFields = (entry: Entry) => entry.type === 'system' && entry.subtype === 'informational';

const saved = transcripts();

describe('the saved transcripts', () => {
  it('has a row for every transcript of the corpus, each with its version', () => {
    expect(saved.map(({ name }) => name).sort()).toEqual(Object.keys(EXPECTED).sort());
    const wrong = saved.flatMap(({ name, version }) => {
      const named = /^v(\d+\.\d+\.\d+)-/.exec(name)?.[1];
      const failures = [];
      if (EXPECTED[name]?.version !== version) {
        failures.push(`${name}: its entries say ${version}, its row ${EXPECTED[name]?.version}`);
      }
      if (named !== undefined && named !== version) {
        failures.push(`${name}: named for ${named}, its entries say ${version}`);
      }
      return failures;
    });
    expect(wrong).toEqual([]);
  });

  it.each([
    ['two versions', { 'a.jsonl': '{"version":"2.1.1"}\n{"version":"2.1.2"}\n' }, /a\.jsonl/],
    ['none', { 'b.jsonl': '{"type":"user"}\n' }, /b\.jsonl/],
    ['a line that is no JSON', { 'c.jsonl': '{"version":"2.1.1"}\nnot json\n' }, /c\.jsonl/],
  ])('refuses a transcript with %s, naming the file', (_what, files, named) => {
    expect(() => buildTranscripts(files)).toThrow(named);
  });

  it.each(Object.entries(EXPECTED))('reads %s (Claude Code %s) as the row says', (name, row) => {
    const { entries } = saved.find((one) => one.name === name) ?? { entries: [] as Entry[] };

    const read = {
      version: row.version,
      interruptions: entries.filter(isInterruption).length,
      caveats: entries.filter((entry) => commandEntryOf(entry) === 'caveat').length,
      results: entries.filter((entry) => commandEntryOf(entry) === 'result').length,
      commandNames: entries.filter(isCommandName).length,
      ownPrompts: entries.filter(beganByTheAgent).length,
    };
    expect(read, `${name} of Claude Code ${row.version}`).toEqual(row);
  });

  it.each(Object.keys(EXPECTED))(
    'reads every entry by each anchor alone as it reads it by both: %s',
    (name) => {
      const { entries, version } = saved.find((one) => one.name === name) ?? {
        entries: [],
        version: '',
      };

      const failures = entries.flatMap((entry, index) => {
        const both = kindOf(entry);
        const byFields = isCommandName(entry) ? both : kindOf(withoutWords(entry));
        const expectedByFields = hasNoFields(entry) && both === 'result' ? 'none' : both;
        const byWords = kindOf(withoutFields(entry));
        return [
          ...(byFields === expectedByFields
            ? []
            : [`by fields, line ${index}: ${byFields}, not ${expectedByFields}`]),
          ...(byWords === both ? [] : [`by words, line ${index}: ${byWords}, not ${both}`]),
        ];
      });
      expect(failures, `${name} of Claude Code ${version}`).toEqual([]);
    },
  );

  it.each(saved.filter(({ entries }) => entries.some(isCommandName)).map(({ name }) => [name]))(
    'reads the name row of a command as no end: %s',
    (name) => {
      const { entries } = saved.find((one) => one.name === name) ?? { entries: [] as Entry[] };

      const names = entries.filter(isCommandName);
      expect(names.length).toBeGreaterThan(0);
      expect(names.map((entry) => commandEntryOf(entry))).toEqual(names.map(() => undefined));
    },
  );
});

describe('recording a transcript into the corpus', () => {
  const folders: string[] = [];
  const folder = () => {
    const made = mkdtempSync(join(tmpdir(), 'transcripts-'));
    folders.push(made);
    return made;
  };
  const sessionOf = (entries: readonly Entry[]) =>
    ({ transcript: () => entries }) as unknown as AgentSession;
  const ROOT = '/tmp/cockpit-real-agent-AbC123';

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
  });

  it.each([undefined, '0', 'true'])('writes nothing unless the variable is 1: %j', (value) => {
    vi.stubEnv(RECORDING_VARIABLE, value);
    const into = folder();

    recordTranscript('a-case', sessionOf([{ type: 'user' }]), ROOT, {
      folder: into,
      version: '2.1.360',
    });

    expect(readdirSync(into)).toEqual([]);
  });

  it('writes v<version>-<case>.jsonl with the entries of the four types, in order', () => {
    vi.stubEnv(RECORDING_VARIABLE, '1');
    const into = folder();
    const entries = [
      'mode',
      'user',
      'api-request',
      'assistant',
      'file-history-snapshot',
      'system',
      'attachment',
      'queue-operation',
    ].map((type, order) => ({ type, order, version: '2.1.360' }));

    recordTranscript('a-case', sessionOf(entries), ROOT, { folder: into, version: '2.1.360' });

    const text = readFileSync(join(into, 'v2.1.360-a-case.jsonl'), 'utf8');
    expect(text.endsWith('\n')).toBe(true);
    expect(
      text
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line).type),
    ).toEqual(['user', 'assistant', 'system', 'queue-operation']);
  });

  it('replaces the run’s root by /tmp/cockpit-real-agent-SAMPLE', () => {
    vi.stubEnv(RECORDING_VARIABLE, '1');
    const into = folder();
    const entry = { type: 'user', cwd: `${ROOT}/work`, message: { content: `see ${ROOT}/x` } };

    recordTranscript('a-case', sessionOf([entry]), ROOT, { folder: into, version: '2.1.360' });

    const text = readFileSync(join(into, 'v2.1.360-a-case.jsonl'), 'utf8');
    expect(text).not.toContain('AbC123');
    expect(text).toContain('/tmp/cockpit-real-agent-SAMPLE/work');
    expect(text).toContain('/tmp/cockpit-real-agent-SAMPLE/x');
  });

  it('refuses a transcript with no entry to keep, naming the case', () => {
    vi.stubEnv(RECORDING_VARIABLE, '1');
    const into = folder();
    mkdirSync(into, { recursive: true });

    expect(() =>
      recordTranscript('an-empty-case', sessionOf([{ type: 'mode' }]), ROOT, {
        folder: into,
        version: '2.1.360',
      }),
    ).toThrow(/an-empty-case/);
    expect(existsSync(join(into, 'v2.1.360-an-empty-case.jsonl'))).toBe(false);
  });
});
