import type { BackgroundTask } from '../shared/session.js';
import { WORDING } from './agent-wording.js';

const { opening, taskId, result } = WORDING.agentsOwnPrompt.words;
const openings: readonly string[] = [opening, ...WORDING.agentsOwnPrompt.words.reportOpenings];
const originKinds: readonly unknown[] = WORDING.agentsOwnPrompt.words.originKinds;
const turnOrigins: readonly unknown[] = WORDING.agentsOwnPrompt.words.turnOrigins;

/**
 * Tells the prompt of a turn the agent began itself, a background task's
 * notification or a message from another agent (a subagent's report handed
 * to its session), by its text alone: it opens with the tag of either,
 * whatever attribute the tag carries. The hook's payload holds nothing else
 * of the prompt to read.
 *
 * @param text - A prompt's text.
 */
export function opensAsAgentsOwnPrompt(text: string): boolean {
  return openings.some((one) => text.startsWith(one));
}

/**
 * Tells a prompt's entry in a record that the agent began its turn
 * itself: the entry says where the turn came from (`origin.kind`, or
 * `turnOrigin`), and the text that opens as such a prompt is the other
 * sign. The entry's `promptSource` alone is not read: it may name other
 * prompts the agent starts.
 *
 * @param entry - The record's entry.
 * @param text - The prompt's text, when it has one.
 */
export function beganByTheAgent(entry: Record<string, unknown>, text: string | undefined): boolean {
  const kind = isRecord(entry.origin) ? entry.origin.kind : undefined;
  return (
    originKinds.includes(kind) ||
    turnOrigins.includes(entry.turnOrigin) ||
    (text !== undefined && opensAsAgentsOwnPrompt(text))
  );
}

/** The task a notification names, and its result: the task's last message. */
export interface NotifiedTask {
  readonly id: string;
  readonly lastMessage?: string;
}

/**
 * Reads the task a notification of Claude Code's names: the text it
 * queues (and, once dequeued, takes as the agent's own prompt) when a
 * background task stops, its `<task-id>`, and its `<result>` when it gave
 * one (a subagent does, a shell does not).
 *
 * @param text - A queued text, or a prompt.
 * @returns The task; `undefined` for a text that is no notification, or names no task.
 */
export function notifiedTask(text: unknown): NotifiedTask | undefined {
  if (typeof text !== 'string' || !text.startsWith(opening)) return undefined;
  const id = tagged(text, taskId);
  if (id === undefined || id === '') return undefined;
  const lastMessage = tagged(text, result);
  return lastMessage === undefined || lastMessage === '' ? { id } : { id, lastMessage };
}

/**
 * The background task a call started, as its response tells it: a
 * subagent an `Agent` call launched in the background (by its id, its
 * type and its description), or a shell a `Bash` call ran in the
 * background (by the shell's id, with the command's description). A call
 * run in the foreground started none.
 *
 * @param tool - The call's tool.
 * @param input - The call's input.
 * @param response - The call's response, as its `PostToolUse` or its result's entry carries it.
 * @returns The task, or `undefined`.
 */
export function taskStartedBy(
  tool: unknown,
  input: unknown,
  response: unknown,
): BackgroundTask | undefined {
  if (!isRecord(response)) return undefined;
  const given = isRecord(input) ? input : {};
  if (tool === 'Agent' && response.isAsync === true && isText(response.agentId)) {
    const type = isText(given.subagent_type) ? given.subagent_type : '';
    const description = isText(response.description) ? response.description : given.description;
    return described({ id: response.agentId, type }, description);
  }
  if (tool === 'Bash' && isText(response.backgroundTaskId)) {
    return described({ id: response.backgroundTaskId, type: 'shell' }, given.description);
  }
  return undefined;
}

function described(task: BackgroundTask, description: unknown): BackgroundTask {
  return isText(description) ? { ...task, description } : task;
}

/** The text between a tag's opening and its closing, when both are there. */
function tagged(text: string, tag: string): string | undefined {
  const open = `<${tag}>`;
  const start = text.indexOf(open);
  if (start === -1) return undefined;
  const end = text.indexOf(`</${tag}>`, start + open.length);
  return end === -1 ? undefined : text.slice(start + open.length, end).trim();
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
