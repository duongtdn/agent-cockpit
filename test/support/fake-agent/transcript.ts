import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PROJECTS_FOLDER } from '../transcript-files.ts';

/**
 * Names the transcript of a conversation, where Claude Code keeps it and
 * the driver looks for it.
 *
 * @param configFolder - The agent's configuration folder.
 * @param cwd - The folder the conversation first ran in.
 * @param sessionId - The conversation's id.
 * @returns The file's path: in the project folder named after `cwd`, every
 * character but a letter or a digit a dash.
 */
export function transcriptPathFor(configFolder: string, cwd: string, sessionId: string): string {
  return join(
    configFolder,
    PROJECTS_FOLDER,
    cwd.replace(/[^a-zA-Z0-9]/g, '-'),
    `${sessionId}.jsonl`,
  );
}

/** The file a conversation is written to, an entry a line, in the shapes Claude Code writes. */
export interface Transcript {
  /** Records a prompt that was taken, with the id of the turn it opens. */
  recordPrompt(prompt: string, promptId: unknown): void;
  /** Records a call the agent made: its `tool_use`. */
  recordCall(id: unknown, tool: string, input: unknown): void;
  /** Records a call's result, as its turn's: what it gave, or the error it ended in. */
  recordResult(id: unknown, promptId: unknown, result: { content: string; isError: boolean }): void;
  /** Records a text the agent wrote. */
  recordText(text: string): void;
  /** Records the turn's end, as the agent does once its `Stop` hooks ran. */
  recordTurnEnd(): void;
  /** Records that the person interrupted the turn while a call was open, as no hook tells. */
  recordInterruption(promptId: unknown): void;
}

/** What Claude Code writes when a person interrupts a turn while a tool call is open. */
const INTERRUPTED_FOR_TOOL_USE = '[Request interrupted by user for tool use]';

/**
 * Opens a conversation's transcript for writing. The file appears with its
 * first entry, as Claude Code's does with the first prompt: a conversation
 * that took one is kept, and can be resumed. Each entry has the fields the
 * kept transcripts of the pinned agent show that the driver reads.
 *
 * @param path - The file's path.
 * @param sessionId - The conversation's id, which each entry carries.
 */
export function openTranscript(path: string, sessionId: string): Transcript {
  function record(entry: Record<string, unknown>): void {
    mkdirSync(dirname(path), { recursive: true });
    const written = {
      ...entry,
      uuid: randomUUID(),
      sessionId,
      timestamp: new Date().toISOString(),
    };
    appendFileSync(path, `${JSON.stringify(written)}\n`);
  }
  const ofTheUser = (content: unknown, more: Record<string, unknown>) =>
    record({ type: 'user', ...more, message: { role: 'user', content } });
  const ofTheAgent = (block: Record<string, unknown>) =>
    record({ type: 'assistant', message: { role: 'assistant', content: [block] } });

  return {
    recordPrompt: (prompt, promptId) =>
      ofTheUser(prompt, { promptId, promptSource: 'typed', origin: { kind: 'human' } }),
    recordCall: (id, name, input) => ofTheAgent({ type: 'tool_use', id, name, input }),
    recordResult: (id, promptId, { content, isError }) =>
      ofTheUser([{ tool_use_id: id, type: 'tool_result', content, is_error: isError }], {
        promptId,
      }),
    recordText: (text) => ofTheAgent({ type: 'text', text }),
    recordTurnEnd: () =>
      record({ type: 'system', subtype: 'stop_hook_summary', hookCount: 1, hookErrors: [] }),
    recordInterruption: (promptId) =>
      ofTheUser([{ type: 'text', text: INTERRUPTED_FOR_TOOL_USE }], { promptId }),
  };
}
