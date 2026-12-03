import type { BackgroundTask } from '../shared/session.js';

/** What begins the prompt of a turn the agent began itself: a background task's notification. */
export const AGENTS_OWN_PROMPT = '<task-notification>';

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
  if (typeof text !== 'string' || !text.startsWith(AGENTS_OWN_PROMPT)) return undefined;
  const id = tagged(text, 'task-id');
  if (id === undefined || id === '') return undefined;
  const lastMessage = tagged(text, 'result');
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
