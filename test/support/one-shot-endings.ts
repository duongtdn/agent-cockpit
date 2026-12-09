import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ProgramEnding } from '../../src/server/driver.ts';
import { pinnedAgentVersion } from './real-agent/binary.ts';

/**
 * How the real agent's one-shot calls end, as the contract suite records
 * them and the tests that read an ending read them back: for each kind of
 * ending, what the agent printed on its standard output, how it exited and
 * the start of its error output. The driver's reading is tested on them,
 * and the integration tests' stand-in agent prints them, so that no ending
 * is written by hand.
 */

/** The variable that turns the recording on, in a run of the contract suite: `1`. */
export const RECORDING_VARIABLE = 'RECORD_ONE_SHOT_ENDINGS';

/** The file the recorded endings are kept in, under version control. */
export const RECORDED_ENDINGS_FILE = new URL(
  '../fixtures/one-shot/claude-code.json',
  import.meta.url,
).pathname;

/** The repository's formatter. */
const BIOME = new URL('../../node_modules/.bin/biome', import.meta.url).pathname;

/** How much of an ending's error output is kept: its first lines say what went wrong. */
const KEPT_ERROR_CHARACTERS = 2_000;

/** The kinds of endings the contract suite records, each by the row that makes it. */
export type EndingKind =
  | 'text'
  | 'structured'
  | 'text-for-a-schema'
  | 'schema-never-met'
  | 'schema-not-an-object'
  | 'status-401'
  | 'status-403'
  | 'status-404'
  | 'status-413'
  | 'status-429'
  | 'status-500'
  | 'status-529'
  | 'stream-cut'
  | 'not-logged-in'
  | 'only-whitespace';

/** A recorded ending: what the driver's reading is given, but the start of its error output only. */
export type RecordedEnding = Omit<ProgramEnding, 'startFailure'>;

/** The recorded endings: the agent's version they were recorded of, and each kind's. */
export interface RecordedEndings {
  readonly version: string;
  readonly endings: Readonly<Partial<Record<EndingKind, RecordedEnding>>>;
}

/** Tells whether this run records the endings it sees. */
export function isRecordingEndings(): boolean {
  return process.env[RECORDING_VARIABLE] === '1';
}

/**
 * Keeps an ending of the real agent under its kind, when the run records:
 * it replaces the one kept before, and all of them when the agent's
 * version changed. Does nothing otherwise.
 *
 * @param kind - What kind of ending it is: the row's to say.
 * @param ending - How the agent's process ended, as the driver read it.
 */
export function keepEnding(kind: EndingKind, ending: ProgramEnding | undefined): void {
  if (!isRecordingEndings()) return;
  if (ending === undefined) throw new Error(`No ending of the kind ${kind} to keep.`);
  const version = pinnedAgentVersion();
  const before = existsSync(RECORDED_ENDINGS_FILE) ? recordedEndings() : undefined;
  const kept = before?.version === version ? before.endings : {};
  const { output, errors, status, signal } = ending;
  const recorded: RecordedEndings = {
    version,
    endings: {
      ...kept,
      [kind]: { output, errors: errors.slice(0, KEPT_ERROR_CHARACTERS), status, signal },
    },
  };
  mkdirSync(dirname(RECORDED_ENDINGS_FILE), { recursive: true });
  writeFileSync(RECORDED_ENDINGS_FILE, `${JSON.stringify(recorded, null, 2)}\n`);
  // Formatted as the repository's other files are, so that the lint passes on what was recorded.
  execFileSync(BIOME, ['format', '--write', RECORDED_ENDINGS_FILE], { stdio: 'ignore' });
}

/**
 * Reads the recorded endings.
 *
 * @returns The file's content.
 * @throws Error when the file is missing: the contract suite records it.
 */
export function recordedEndings(): RecordedEndings {
  return JSON.parse(readFileSync(RECORDED_ENDINGS_FILE, 'utf8')) as RecordedEndings;
}

/**
 * Gives a copy of the recorded ending of a kind, the test's to change.
 *
 * @param kind - The kind of ending.
 * @param changes - Fields of the ending a test changes, each change the test's to name.
 * @returns The ending, as the driver's reading is given one.
 * @throws Error when no ending of the kind was recorded.
 */
export function recordedEnding(
  kind: EndingKind,
  changes: Partial<ProgramEnding> = {},
): ProgramEnding {
  const ending = recordedEndings().endings[kind];
  if (ending === undefined) {
    throw new Error(
      `No ending of the kind ${kind} was recorded: run RECORD_ONE_SHOT_ENDINGS=1 pnpm test:contract test/contract/one-shot.test.ts.`,
    );
  }
  return { ...ending, ...changes };
}

/**
 * Gives the JSON object a recorded ending printed, the test's to change.
 *
 * @param kind - The kind of ending: one that printed its result.
 * @returns The object.
 */
export function recordedResult(kind: EndingKind): Record<string, unknown> {
  return JSON.parse(recordedEnding(kind).output) as Record<string, unknown>;
}
