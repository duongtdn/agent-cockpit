import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** An entry of a transcript: one line of its file, parsed. Its format is the agent's own. */
export type TranscriptEntry = Readonly<Record<string, unknown>>;

/** The folder of an agent's configuration folder that holds the conversations, a folder a project. */
export const PROJECTS_FOLDER = 'projects';

/**
 * Finds the transcript of a conversation, whatever folder it ran in: an
 * agent, real or fake, keeps it in the project folder named after the folder
 * the conversation first ran in.
 *
 * @param configFolder - The agent's configuration folder.
 * @param sessionId - The conversation's id.
 * @returns The file's path, or `undefined` when the conversation recorded nothing.
 */
export function findTranscript(configFolder: string, sessionId: string): string | undefined {
  const projects = join(configFolder, PROJECTS_FOLDER);
  if (!existsSync(projects)) return undefined;
  return readdirSync(projects)
    .map((project) => join(projects, project, `${sessionId}.jsonl`))
    .find((path) => existsSync(path));
}

/**
 * Reads the entries of a transcript an agent may be writing: a line with no
 * end yet is one it has not written whole, and is left for the next reading.
 *
 * @param path - The transcript's file.
 * @returns The entries of its whole lines, in order.
 */
export function readEntries(path: string): TranscriptEntry[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .slice(0, -1)
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as TranscriptEntry);
}
