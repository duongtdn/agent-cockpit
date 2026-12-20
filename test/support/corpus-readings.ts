import { claudeCode } from '../../src/claude-code/index.ts';
import { historyEntriesIn } from '../../src/claude-code/record-reading.ts';
import {
  commandEntryOf,
  createTranscriptReading,
  isInterruption,
} from '../../src/claude-code/transcript-watch.ts';
import { isRecordOf, localCommandName } from '../contract/dialog-keys.ts';

/** An entry of a saved transcript. */
type Entry = Record<string, unknown>;

/** What the driver's reader concludes of a transcript: the counts of what it finds. */
export interface TranscriptReading {
  readonly interruptions: number;
  readonly caveats: number;
  readonly results: number;
  readonly commandNames: number;
  readonly ownPrompts: number;
}

/** Tells a local command's name row: the entry that names the command, whichever kind it is. */
export function isCommandName(entry: Entry): boolean {
  const content =
    entry.type === 'system' ? entry.content : (entry.message as Entry | undefined)?.content;
  return typeof content === 'string' && isRecordOf(content, localCommandName);
}

/** Whether the agent began the turn this prompt's entry opens, as history reads it. */
export function beganByTheAgent(entry: Entry): boolean {
  const bytes = Buffer.from(`${JSON.stringify(entry)}\n`);
  const { entries } = historyEntriesIn(bytes, createTranscriptReading('c1'));
  return entries.some(({ facts }) =>
    facts.some((fact) => fact.type === 'prompt-taken' && fact.byAgent === true),
  );
}

/**
 * What the driver's reader concludes of a saved screen: never its characters.
 *
 * @param text - The screen, row by row.
 * @returns What the screen shows, as the driver reads it.
 */
export function screenReading(text: string): unknown {
  return claudeCode().readScreen(text);
}

/**
 * What the driver's readers conclude of a saved transcript: the counts of the
 * entries each of them finds, never the entries' text.
 *
 * @param entries - The transcript's entries.
 * @returns The counts.
 */
export function transcriptReading(entries: readonly Entry[]): TranscriptReading {
  return {
    interruptions: entries.filter(isInterruption).length,
    caveats: entries.filter((entry) => commandEntryOf(entry) === 'caveat').length,
    results: entries.filter((entry) => commandEntryOf(entry) === 'result').length,
    commandNames: entries.filter(isCommandName).length,
    ownPrompts: entries.filter(beganByTheAgent).length,
  };
}
