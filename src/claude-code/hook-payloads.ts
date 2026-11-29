import {
  type DriverEvent,
  HOOKS_PATH,
  type HookOutcome,
  type HookRequest,
} from '../server/driver.js';
import type { AskingTask } from '../shared/ask.js';
import type { BackgroundTask, TurnError } from '../shared/session.js';
import { createAskReader } from './ask-reading.js';
import { CLEARED, endsTheProcess, LAUNCH_SOURCES, startsAProcess } from './process-hooks.js';

/** The events posted to the cockpit as HTTP hooks: every one the driver reads but `SessionStart`. */
export const HTTP_HOOK_EVENTS: readonly string[] = [
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Stop',
  'StopFailure',
  'PreCompact',
  'PostCompact',
  'SubagentStart',
  'SubagentStop',
  'SessionEnd',
  'PermissionRequest',
  'PostToolUseFailure',
  'PostToolBatch',
  'Notification',
  'Elicitation',
  'ElicitationResult',
];

/**
 * The timeout, in seconds, of the hooks that do not keep the agent's
 * default. A permission's hook, a question's or a plan's, is held until a
 * person answers it, and the agent never closes a held hook before its
 * timeout: 30 days. So is a question's `PreToolUse` in `dontAsk`: at the
 * default the agent would give up on it, and the mode deny the question.
 * Every other `PreToolUse` is answered at once. So is an MCP server's
 * input request, held for the app.
 */
export const HOOK_TIMEOUTS: Readonly<Record<string, number>> = {
  PermissionRequest: 2_592_000,
  PreToolUse: 2_592_000,
  Elicitation: 2_592_000,
};

/** What tells nothing. */
const NOTHING: HookOutcome = { events: [] };

/** The `SessionEnd` reason of an agent that exited by itself (`/exit`). */
const EXIT_BY_ITSELF = 'prompt_input_exit';

/**
 * The kinds of the agent's error types that apps act on apart; any other
 * type, or one added later, is `other`. `overloaded` is the provider's side,
 * as a 529 is.
 */
const ERROR_KINDS: ReadonlyMap<unknown, TurnError['kind']> = new Map([
  ['server_error', 'server'],
  ['overloaded', 'server'],
  ['rate_limit', 'rate-limit'],
]);

/** Reads a hook request of one of a driver's sessions as the core's events. */
export type HookReader = (request: HookRequest) => HookOutcome;

/**
 * Makes a reader of a driver's hooks, which keeps, for each session, the
 * background tasks its hooks told of: their `agent_id`s, from their
 * `SubagentStart`, until the session's process ends.
 *
 * A background task's hooks carry its `agent_id`, and never move the
 * session's state: they are read for the task's asks alone, in a turn of
 * the task's own (a permission it asks, its call's end, its batch's), and
 * its `SubagentStop` tells that it finished. The session's own `Agent`
 * call that launches a subagent in the background tells that the task
 * started. A compaction's own agent carries one too,
 * and starts with no `SubagentStart`: a `StopFailure` with an `agent_id` no
 * task of the session's has is the compaction's, which failed, and ended.
 *
 * The session's own hooks are read for its asks too (`createAskReader`):
 * a permission, a question or a plan it asks opens an ask, held until
 * settled; an MCP server's input request opens one the core holds or
 * lets go.
 *
 * @returns The reader: for a request, the events it tells and the ask it
 * opens; no event for a path that is not the hooks', a body that is no
 * payload, or a hook the driver does not configure; for a background
 * task's hook, only what settles or opens its asks.
 */
export function createHookReader(): HookReader {
  const tasksBySession = new Map<string, Set<string>>();
  const readAsks = createAskReader();
  const tasksOf = (key: string) => tasksBySession.get(key) ?? new Set<string>();

  return ({ key, path, body }) => {
    if (path !== HOOKS_PATH || !isRecord(body)) return NOTHING;
    const { hook_event_name: name, agent_id: agentId } = body;
    if (name === 'SubagentStart' && isText(agentId)) {
      tasksBySession.set(key, tasksOf(key).add(agentId));
      return NOTHING;
    }
    if (agentId !== undefined) {
      const compactionFailed = name === 'StopFailure' && !tasksOf(key).has(agentId as string);
      if (compactionFailed) return { events: [{ type: 'compaction-ended' }] };
      if (!isText(agentId))
        return name === 'SubagentStop' ? { events: taskFinished(agentId) } : NOTHING;
      const task = taskOf(agentId, body);
      // Read for its asks first, a SubagentStop too: the reader forgets the task's turn then.
      const read = readAsks(key, body, task);
      if (name === 'SubagentStop') return { events: taskFinished(agentId) };
      // A task's call started: what a channel request of it is told apart from the session's own by.
      const started = name === 'PreToolUse' ? callStarted(body.tool_use_id, task) : [];
      return { ...read, events: [...started, ...read.events] };
    }
    if (startsAProcess(body) || endsTheProcess(body)) tasksBySession.delete(key);
    const { events, ask } = readAsks(key, body);
    const outcome = { events: [...eventsOf(body), ...events] };
    return ask === undefined ? outcome : { ...outcome, ask };
  };
}

/** The background task a hook carrying its `agent_id` is of: its id, and its type, `''` when it names none. */
function taskOf(id: string, payload: Record<string, unknown>): AskingTask {
  return { id, type: isText(payload.agent_type) ? payload.agent_type : '' };
}

function eventsOf(payload: Record<string, unknown>): DriverEvent[] {
  switch (payload.hook_event_name) {
    case 'SessionStart':
      return [
        ...(LAUNCH_SOURCES.includes(payload.source) ? [{ type: 'ready' } as const] : []),
        ...conversation(payload.session_id),
      ];
    case 'UserPromptSubmit':
      return [promptTaken(payload.prompt)];
    case 'PreToolUse':
      return [{ type: 'working' }, ...callStarted(payload.tool_use_id)];
    case 'PostToolUse':
      return [{ type: 'working' }, ...backgroundAgentStarted(payload)];
    case 'Stop':
      return [turnEnded(payload.last_assistant_message), ...tasks(payload.background_tasks)];
    case 'StopFailure':
      return [{ type: 'turn-failed', error: turnError(payload) }];
    case 'PreCompact':
      return [{ type: 'compaction-began' }];
    case 'PostCompact':
      return [{ type: 'compaction-ended' }];
    case 'SessionEnd':
      return ending(payload.reason);
    default:
      return [];
  }
}

/**
 * The conversation a `SessionStart` names: after a `/clear` a new one, its
 * id the only place the agent tells it (its `SessionEnd` names the old).
 */
function conversation(id: unknown): DriverEvent[] {
  return isText(id) ? [{ type: 'conversation', conversationId: id }] : [];
}

/** A prompt taken, with its text when the payload carries it: what confirms a typed prompt. */
function promptTaken(prompt: unknown): DriverEvent {
  return typeof prompt === 'string' ? { type: 'prompt-taken', prompt } : { type: 'prompt-taken' };
}

function turnEnded(lastMessage: unknown): DriverEvent {
  return typeof lastMessage === 'string' && lastMessage !== ''
    ? { type: 'turn-ended', lastMessage }
    : { type: 'turn-ended' };
}

/**
 * The tasks `Stop` lists as in flight: none told when it lists none at all,
 * since then the agent says nothing of them.
 */
function tasks(listed: unknown): DriverEvent[] {
  if (!Array.isArray(listed)) return [];
  return [{ type: 'tasks', running: listed.flatMap(backgroundTask) }];
}

/**
 * A task as `Stop` lists it: a subagent named by its own type
 * (`general-purpose`), any other task by the agent's label for its kind
 * (`shell`, `monitor`, `workflow`). One without an id is left out: nothing
 * could name it again.
 */
function backgroundTask(entry: unknown): BackgroundTask[] {
  if (!isRecord(entry) || !isText(entry.id)) return [];
  const type = isText(entry.agent_type) ? entry.agent_type : isText(entry.type) ? entry.type : '';
  const task = { id: entry.id, type };
  return [isText(entry.description) ? { ...task, description: entry.description } : task];
}

function turnError(payload: Record<string, unknown>): TurnError {
  const { error, last_assistant_message: text } = payload;
  const kind = ERROR_KINDS.get(error) ?? 'other';
  const message = isText(text) ? text : typeof error === 'string' ? error : '';
  return { kind, message };
}

/**
 * The subagent an `Agent` call launched in the background, as `Stop` will
 * list it: by the id `background_tasks` gives it, its type and its
 * description. One the call ran in the foreground is no background task.
 * A `SubagentStart` is not read so: it starts the agent's own helpers too,
 * and carries no description.
 */
function backgroundAgentStarted(payload: Record<string, unknown>): DriverEvent[] {
  const { tool_name: tool, tool_input: input, tool_response: response } = payload;
  if (tool !== 'Agent' || !isRecord(response) || response.isAsync !== true) return [];
  const type = isRecord(input) ? input.subagent_type : undefined;
  return backgroundTask({ ...response, id: response.agentId, agent_type: type }).map((task) => ({
    type: 'task-started',
    task,
  }));
}

/** A call started, by the agent's own id of it, of a background task's or the session's own; none without an id. */
function callStarted(ref: unknown, task?: AskingTask): DriverEvent[] {
  if (!isText(ref)) return [];
  return [task === undefined ? { type: 'call-started', ref } : { type: 'call-started', ref, task }];
}

function taskFinished(id: unknown): DriverEvent[] {
  return isText(id) ? [{ type: 'task-finished', id }] : [];
}

function ending(reason: unknown): DriverEvent[] {
  if (reason === CLEARED) return [];
  return [{ type: 'ending', reason: reason === EXIT_BY_ITSELF ? 'agent-exit' : 'lost' }];
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
