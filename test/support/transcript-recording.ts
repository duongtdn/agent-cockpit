import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentSession } from './agent-session.ts';
import { pinnedAgentVersion } from './real-agent/binary.ts';
import { recordingFolder } from './screen-recording.ts';
import { TRANSCRIPTS } from './transcript-corpus.ts';

/** The variable that turns the recording on, in a run of the contract suite: `1`. */
export const RECORDING_VARIABLE = 'RECORD_TRANSCRIPTS';

/** What the readers read of a transcript: the rest is the agent's bookkeeping of its requests and files. */
const KEPT = new Set(['user', 'assistant', 'system', 'queue-operation']);

/** The run's root as the fixtures write it, so that they name no machine's path. */
const SAMPLE_ROOT = '/tmp/cockpit-real-agent-SAMPLE';

/**
 * Keeps a session's transcript as a fixture of the corpus, when the run
 * records (`RECORD_TRANSCRIPTS=1`); does nothing else. The file is
 * `v<version>-<name>.jsonl`: the entries of the types the readers read, one
 * a line, the run's root replaced as the saved screens' are. The corpus test
 * then fails until a person has said what the transcript holds. With
 * `RECORD_INTO` set the file goes into that folder instead of the corpus.
 *
 * @param name - The case, such as `interrupts`.
 * @param session - The session whose transcript is kept.
 * @param root - The run's root folder, which the paths in the transcript start with.
 * @param where - Another folder or version than the corpus's and the pinned agent's (a test's).
 * @throws Error naming the case when the transcript holds no entry to keep.
 */
export function recordTranscript(
  name: string,
  session: AgentSession,
  root: string,
  where: { readonly folder?: string; readonly version?: string } = {},
): void {
  if (process.env[RECORDING_VARIABLE] !== '1') return;
  const lines = session
    .transcript()
    .filter((entry) => KEPT.has(String(entry.type)))
    .map((entry) => JSON.stringify(entry).replaceAll(root, SAMPLE_ROOT));
  if (lines.length === 0) throw new Error(`The transcript of ${name} holds no entry to keep`);
  const folder = where.folder ?? recordingFolder(TRANSCRIPTS);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, `v${where.version ?? pinnedAgentVersion()}-${name}.jsonl`),
    `${lines.join('\n')}\n`,
  );
}
