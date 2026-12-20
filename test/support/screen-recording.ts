import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pinnedAgentVersion } from './real-agent/binary.ts';
import { SCREENS } from './screen-corpus.ts';

/** The variable that turns the recording on, in a run of the contract suite: `1`. */
export const RECORDING_VARIABLE = 'RECORD_SCREENS';

/** The variable that sends the recordings to a folder of the run's choosing, not into the corpus. */
export const RECORD_INTO_VARIABLE = 'RECORD_INTO';

/** What a version of the agent looks like: `2.1.353`, with a suffix a prerelease has. */
const VERSION = /^\d+\.\d+\.\d+\S*$/;

/** Tells a run that records the screens. */
export function isRecording(): boolean {
  return process.env[RECORDING_VARIABLE] === '1';
}

/**
 * Where a recording goes: the folder `RECORD_INTO` names when it is set (the
 * corpus is then left as it is), else the corpus's own.
 *
 * @param corpus - The corpus's folder.
 * @returns The folder to write into.
 */
export function recordingFolder(corpus: string): string {
  const into = process.env[RECORD_INTO_VARIABLE];
  return into === undefined || into === '' ? corpus : into;
}

/** Tells a run whose recordings go to a folder of its own, so that the manifest is not touched. */
export function isRecordingElsewhere(): boolean {
  return recordingFolder('') !== '';
}

/**
 * Keeps a start-up dialog's screen as a fixture of the corpus, when the
 * run records (`RECORD_SCREENS=1`); does nothing else. The file is
 * `v<version>-<name>.txt`, the text exactly as the session gave it; its
 * family joins the manifest in the run's global setup, and the corpus test
 * then fails until a person has said what the screen shows. With
 * `RECORD_INTO` set the file goes into that folder and the manifest is left
 * alone.
 *
 * @param name - The case, such as `trust-folder-0`.
 * @param text - The screen.
 * @param where - Another folder or version than the corpus's and the pinned agent's (a test's).
 */
export function recordScreen(
  name: string,
  text: string,
  where: { readonly folder?: string; readonly version?: string } = {},
): void {
  if (!isRecording()) return;
  const folder = where.folder ?? recordingFolder(SCREENS);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `v${where.version ?? pinnedAgentVersion()}-${name}.txt`), text);
}

/**
 * Adds a family to the manifest's text.
 *
 * @param manifestText - The manifest, a JSON object of family to version.
 * @param family - The new family, `v<version>`.
 * @param version - The agent's version.
 * @returns The manifest's text with the family last, two-space indented and ending in a newline; as it was when it holds the family with that version already.
 * @throws Error naming the family when the manifest is not an object of strings, the version is not one, or the family is there with another version.
 */
export function registerFamily(manifestText: string, family: string, version: string): string {
  if (!VERSION.test(version)) {
    throw new Error(`The family ${family} cannot take ${JSON.stringify(version)}: not a version`);
  }
  const manifest = parsed(manifestText, family);
  const known = manifest[family];
  if (known === version) return manifestText;
  if (known !== undefined) {
    throw new Error(`The family ${family} is in the manifest with ${known}, not ${version}`);
  }
  return `${JSON.stringify({ ...manifest, [family]: version }, null, 2)}\n`;
}

function parsed(manifestText: string, family: string): Record<string, string> {
  const failure = new Error(
    `The manifest of the saved screens is not an object of strings; ${family} was not added`,
  );
  let manifest: unknown;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    throw failure;
  }
  const isObject = typeof manifest === 'object' && manifest !== null && !Array.isArray(manifest);
  if (!isObject) throw failure;
  const entries = manifest as Record<string, unknown>;
  if (!Object.values(entries).every((one) => typeof one === 'string')) throw failure;
  return entries as Record<string, string>;
}
