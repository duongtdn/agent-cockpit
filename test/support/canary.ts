import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { screenReading, transcriptReading } from './corpus-readings.ts';

/** A saved screen or transcript of the corpus: `v<version>-<case>`, the version of the agent that drew it. */
interface Saved<Content> {
  readonly name: string;
  readonly version: string;
  readonly content: Content;
}

/** A case a run recorded again, its name without `v<version>-`. */
interface Recorded<Content> {
  readonly case: string;
  readonly content: Content;
}

/** What the canary found for one case the agent now shows or writes differently. */
export interface Finding {
  readonly kind: 'screen' | 'transcript';
  readonly case: string;
  /** What the driver's reader concluded of the corpus's saved screen or transcript. */
  readonly was: unknown;
  /** What it concludes of the one recorded again. */
  readonly is: unknown;
  readonly oldVersion: string;
  readonly newVersion: string;
  /** A screen's text, as saved and as recorded again; a transcript's entries are in the artifact's recording, not here. */
  readonly oldText?: string;
  readonly newText?: string;
}

/** A case the canary does not compare, with why. */
export interface NotCompared {
  readonly case: string;
  readonly reason: string;
}

/**
 * The cases left out of the comparison, each with its reason. They are
 * reported on every run, never skipped quietly; an entry goes when its row
 * records what the corpus holds of the case.
 */
export const NOT_COMPARED: readonly NotCompared[] = [
  {
    case: 'dialog-over-draft-0',
    reason:
      'its row records the dialog after the driver cleared the draft, not the dialog over the draft the saved screen shows',
  },
  {
    case: 'interrupts',
    reason: 'its row records one interrupted turn; the saved transcript holds several scenarios',
  },
  {
    case: 'local-commands',
    reason:
      'its row records a cancelled /compact and no unknown command; the saved transcript holds a completed one and an unknown command',
  },
];

/** The result of comparing one version's recordings with the corpus. */
export interface Comparison {
  /** How many cases were read on both sides. */
  readonly compared: number;
  readonly changed: Finding[];
  /** Cases recorded with no saved screen or transcript of that version or an earlier one. */
  readonly noReference: string[];
  /** Cases the corpus holds for that version or an earlier one that the run did not record. */
  readonly notRecorded: string[];
  /** The cases left out of this comparison, each with its reason, whether recorded or not. */
  readonly notCompared: NotCompared[];
}

/** A version's numbers, so that `2.1.9` is below `2.1.10`. */
function numbers(version: string): number[] {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (match === null) throw new Error(`${JSON.stringify(version)} is not a version of the agent`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Orders two versions by their numbers. */
function compareVersions(a: string, b: string): number {
  const [x, y] = [numbers(a), numbers(b)];
  return (x[0] ?? 0) - (y[0] ?? 0) || (x[1] ?? 0) - (y[1] ?? 0) || (x[2] ?? 0) - (y[2] ?? 0);
}

/**
 * The saved cases of `v<version>-<case>` that are at or below a version: the
 * families of one version only (`s11-...`, whose names carry no `v`, hold
 * the start-up dialogs, which a night does not record again), the newest of
 * each case.
 */
function referencesAt<Content>(
  saved: readonly Saved<Content>[],
  version: string,
): Map<string, Saved<Content>> {
  const references = new Map<string, Saved<Content>>();
  for (const one of saved) {
    const prefix = `v${one.version}-`;
    if (!one.name.startsWith(prefix)) continue;
    if (compareVersions(one.version, version) > 0) continue;
    const name = one.name.slice(prefix.length);
    const known = references.get(name);
    if (known === undefined || compareVersions(known.version, one.version) < 0) {
      references.set(name, one);
    }
  }
  return references;
}

function compare<Content>(
  kind: Finding['kind'],
  saved: readonly Saved<Content>[],
  recorded: readonly Recorded<Content>[],
  version: string,
  read: (content: Content) => unknown,
  textOf: (content: Content) => string | undefined,
  left: readonly NotCompared[],
): Comparison {
  const skipped = new Set(left.map(({ case: name }) => name));
  const references = referencesAt(saved, version);
  for (const name of skipped) references.delete(name);
  recorded = recorded.filter(({ case: name }) => !skipped.has(name));
  const changed: Finding[] = [];
  const noReference: string[] = [];
  let compared = 0;
  for (const one of [...recorded].sort((a, b) => (a.case < b.case ? -1 : 1))) {
    const reference = references.get(one.case);
    if (reference === undefined) {
      noReference.push(one.case);
      continue;
    }
    compared += 1;
    const was = read(reference.content);
    const is = read(one.content);
    if (isDeepStrictEqual(was, is)) continue;
    const [oldText, newText] = [textOf(reference.content), textOf(one.content)];
    changed.push({
      kind,
      case: one.case,
      was,
      is,
      oldVersion: reference.version,
      newVersion: version,
      ...(oldText === undefined ? {} : { oldText }),
      ...(newText === undefined ? {} : { newText }),
    });
  }
  const recordedCases = new Set(recorded.map(({ case: name }) => name));
  const notRecorded = [...references.keys()].filter((name) => !recordedCases.has(name)).sort();
  return { compared, changed, noReference, notRecorded, notCompared: [...left] };
}

/**
 * Compares the screens a run recorded with the corpus's, by what the driver's
 * reader concludes of each, never by their characters.
 *
 * @param saved - The corpus's screens (`name` is `v<version>-<case>`).
 * @param recorded - The screens the run recorded, by case.
 * @param version - The agent's version the run recorded on.
 * @param read - What the driver concludes of a screen.
 * @param left - The cases left out, each reported with its reason.
 * @returns What was compared and what changed.
 */
export function compareScreens(
  saved: readonly { readonly name: string; readonly version: string; readonly text: string }[],
  recorded: readonly { readonly case: string; readonly text: string }[],
  version: string,
  read: (text: string) => unknown = screenReading,
  left: readonly NotCompared[] = NOT_COMPARED,
): Comparison {
  return compare(
    'screen',
    saved.map(({ name, version: own, text }) => ({ name, version: own, content: text })),
    recorded.map(({ case: name, text }) => ({ case: name, content: text })),
    version,
    read,
    (text) => text,
    left,
  );
}

/**
 * Compares the transcripts a run recorded with the corpus's, by the counts
 * the driver's readers find in each, never by the entries' text.
 *
 * @param saved - The corpus's transcripts (`name` is `v<version>-<case>`).
 * @param recorded - The transcripts the run recorded, by case.
 * @param version - The agent's version the run recorded on.
 * @param read - What the driver's readers conclude of a transcript.
 * @param left - The cases left out, each reported with its reason.
 * @returns What was compared and what changed.
 */
export function compareTranscripts(
  saved: readonly {
    readonly name: string;
    readonly version: string;
    readonly entries: readonly Record<string, unknown>[];
  }[],
  recorded: readonly {
    readonly case: string;
    readonly entries: readonly Record<string, unknown>[];
  }[],
  version: string,
  read: (entries: readonly Record<string, unknown>[]) => unknown = transcriptReading,
  left: readonly NotCompared[] = NOT_COMPARED,
): Comparison {
  return compare(
    'transcript',
    saved.map(({ name, version: own, entries }) => ({ name, version: own, content: entries })),
    recorded.map(({ case: name, entries }) => ({ case: name, content: entries })),
    version,
    read,
    () => undefined,
    left,
  );
}

/**
 * Reads what a run recorded for one version: `v<version>-<case>.txt` and
 * `.jsonl`. The prefix is the one given, never parsed out of a name, and a
 * file of another version in the folder is left alone.
 *
 * @param folder - The folder the run recorded into.
 * @param version - The agent's version.
 * @returns The screens and the transcripts, by case.
 * @throws Error naming the folder when it holds no recording of that version: a canary that recorded nothing is never a pass.
 */
export function readRecorded(
  folder: string,
  version: string,
): {
  screens: { case: string; text: string }[];
  transcripts: { case: string; entries: Record<string, unknown>[] }[];
} {
  const prefix = `v${version}-`;
  const files = existsSync(folder)
    ? readdirSync(folder)
        .filter((file) => file.startsWith(prefix))
        .sort()
    : [];
  const screens = files
    .filter((file) => file.endsWith('.txt'))
    .map((file) => ({
      case: file.slice(prefix.length, -'.txt'.length),
      text: readFileSync(join(folder, file), 'utf8'),
    }));
  const transcripts = files
    .filter((file) => file.endsWith('.jsonl'))
    .map((file) => ({
      case: file.slice(prefix.length, -'.jsonl'.length),
      entries: readFileSync(join(folder, file), 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    }));
  if (screens.length === 0 && transcripts.length === 0) {
    throw new Error(`The folder ${folder} holds no screen or transcript recorded on ${version}`);
  }
  return { screens, transcripts };
}
