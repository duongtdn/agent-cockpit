import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The folder of the saved transcripts, each `<name>.jsonl`; its sub-folders hold the records of tasks and are not part of the corpus. */
export const TRANSCRIPTS = fileURLToPath(new URL('../fixtures/transcripts/', import.meta.url));

/** A saved transcript, with the version of the agent that wrote it. */
export interface CorpusTranscript {
  /** The file's name, without `.jsonl`. */
  readonly name: string;
  /** The agent's version, the one every entry of the file carries. */
  readonly version: string;
  readonly entries: Record<string, unknown>[];
}

/**
 * Gives every saved transcript with its version, sorted by file name.
 *
 * @returns The transcripts.
 * @throws Error naming the file when it holds a line that is no JSON, or none or two versions.
 */
export function transcripts(): CorpusTranscript[] {
  return buildTranscripts(
    Object.fromEntries(
      readdirSync(TRANSCRIPTS)
        .filter((file) => file.endsWith('.jsonl'))
        .map((file) => [file, readFileSync(join(TRANSCRIPTS, file), 'utf8')]),
    ),
  );
}

/**
 * Reads transcripts from their files' text.
 *
 * @param files - Each file's name, with `.jsonl`, to its text.
 * @returns The transcripts, sorted by file name.
 * @throws Error naming the file when it holds a line that is no JSON, or none or two versions.
 */
export function buildTranscripts(files: Readonly<Record<string, string>>): CorpusTranscript[] {
  return Object.keys(files)
    .sort()
    .map((file) => {
      const entries = (files[file] as string)
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => {
          try {
            return JSON.parse(line) as Record<string, unknown>;
          } catch {
            throw new Error(`The saved transcript ${file} holds a line that is no JSON`);
          }
        });
      const versions = [
        ...new Set(
          entries.flatMap(({ version }) => (typeof version === 'string' ? [version] : [])),
        ),
      ];
      if (versions.length !== 1) {
        throw new Error(
          `The saved transcript ${file} must carry one version, it carries ${versions.length === 0 ? 'none' : versions.join(' and ')}`,
        );
      }
      return { name: file.slice(0, -'.jsonl'.length), version: versions[0] as string, entries };
    });
}
