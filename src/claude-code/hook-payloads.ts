import {
  type DriverEvent,
  HOOKS_PATH,
  type HookOutcome,
  type HookRequest,
} from '../server/driver.js';
import type { AskingTask } from '../shared/ask.js';
import type { BackgroundTask, TurnError } from '../shared/session.js';
import { createAskReader } from './ask-reading.js';
import { AGENTS_OWN_PROMPT, notifiedTask, taskStartedBy } from './background-tasks.js';
import { CLEARED, endsTheProcess, LAUNCH_SOURCES, startsAProcess } from './process-hooks.js';
import { toolSummary } from './tool-summary.js';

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

/** The triggers of a compaction the agent names. */
const COMPACTION_TRIGGERS: readonly unknown[] = ['manual', 'auto'];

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
      const known = tasksOf(key).has(agentId as string);
      const compactionFailed = name === 'StopFailure' && !known;
      if (compactionFailed) return { events: [{ type: 'compaction-ended' }] };
      if (!isText(agentId))
        return name === 'SubagentStop' ? { events: taskFinished(agentId, body) } : NOTHING;
      const task = taskOf(agentId, body);
      // Read for its asks first, a SubagentStop too: the reader forgets the task's turn then.
      const read = readAsks(key, body, task);
      if (name === 'SubagentStop') {
        // The agent's own helpers (a compaction's) start with no SubagentStart and name no type.
        const helper = !known && task.type === '';
        return { events: helper ? [] : taskFinished(agentId, body) };
      }
      // A task's call started and ended: what a channel request of it is told apart from the
      // session's own by, and what its activity leaves out.
      return { ...read, events: [...callOfATask(body, task), ...read.events] };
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
      return [...notifiedFinish(payload.prompt), promptTaken(payload.prompt, payload.prompt_id)];
    case 'PreToolUse':
      return [{ type: 'working' }, ...callStarted(payload)];
    case 'PostToolUse':
      return [{ type: 'working' }, ...backgroundTaskStarted(payload), ...callEnded(payload)];
    case 'PostToolUseFailure':
      return callEnded(payload);
    case 'Stop':
      return [turnEnded(payload.last_assistant_message), ...tasks(payload.background_tasks)];
    case 'StopFailure':
      return [{ type: 'turn-failed', error: turnError(payload) }];
    case 'PreCompact':
      return compactionBegan(payload.trigger);
    case 'PostCompact':
      return [compactionEnded(payload.trigger)];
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

/**
 * A prompt taken, with its text when the payload carries it (what confirms
 * a typed prompt), the agent's id of the turn it opens, and whether the
 * agent began it itself.
 */
function promptTaken(prompt: unknown, turn: unknown): DriverEvent {
  const ofTurn = isText(turn) ? { turn } : {};
  if (typeof prompt !== 'string') return { type: 'prompt-taken', ...ofTurn };
  const byAgent = prompt.startsWith(AGENTS_OWN_PROMPT) ? { byAgent: true as const } : {};
  return { type: 'prompt-taken', prompt, ...ofTurn, ...byAgent };
}

/**
 * A compaction began, as a `/compact` begins one. An automatic one begins
 * nothing: Claude Code may write its summary beside a turn, after it or
 * while idle, and apply it at a later request, when its `PostCompact`
 * comes; one it runs at once runs inside a turn, already `busy`.
 */
function compactionBegan(trigger: unknown): DriverEvent[] {
  return trigger === 'auto' ? [] : [{ type: 'compaction-began' }];
}

/** The compaction ended: done, with its trigger, when `PostCompact` names one. */
function compactionEnded(trigger: unknown): DriverEvent {
  return COMPACTION_TRIGGERS.includes(trigger)
    ? { type: 'compaction-ended', done: { trigger: trigger as 'manual' | 'auto' } }
    : { type: 'compaction-ended' };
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

/**
 * The kind of an error the agent names: one apps act on apart, else
 * `other`. The record's error entries carry the same names.
 *
 * @param error - The agent's name of the error.
 * @returns Its kind.
 */
export function turnErrorKind(error: unknown): TurnError['kind'] {
  return ERROR_KINDS.get(error) ?? 'other';
}

function turnError(payload: Record<string, unknown>): TurnError {
  const { error, last_assistant_message: text } = payload;
  const kind = turnErrorKind(error);
  const message = isText(text) ? text : typeof error === 'string' ? error : '';
  return { kind, message };
}

/**
 * The background task a call started, by its call's end: a subagent an
 * `Agent` call launched in the background, by the id `background_tasks`
 * gives it, or a shell a `Bash` call ran in the background; with the
 * call's id, whose result is the start's entry in the record. A call run in
 * the foreground started none. A `SubagentStart` is not read so: it starts
 * the agent's own helpers too, and carries no description.
 */
function backgroundTaskStarted(payload: Record<string, unknown>): DriverEvent[] {
  const { tool_name: tool, tool_input: input, tool_response: response, tool_use_id: ref } = payload;
  const task = taskStartedBy(tool, input, response);
  if (task === undefined) return [];
  return [{ type: 'task-started', task, ...(isText(ref) ? { ref } : {}) }];
}

/**
 * The task a notification's prompt says stopped, before the prompt the
 * agent takes for it: the record queues the notification before its
 * prompt's entry.
 */
function notifiedFinish(prompt: unknown): DriverEvent[] {
  const task = notifiedTask(prompt);
  return task === undefined ? [] : [{ type: 'task-finished', ...task }];
}

/** A background task's call started or ended, as the session's would be told, with its task. */
function callOfATask(payload: Record<string, unknown>, task: AskingTask): DriverEvent[] {
  switch (payload.hook_event_name) {
    case 'PreToolUse':
      return callStarted(payload, task);
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return callEnded(payload, task);
    default:
      return [];
  }
}

/**
 * A call started, by the agent's own id of it, its tool and one line on
 * what it does, of a background task's or the session's own; none without
 * an id.
 */
function callStarted(payload: Record<string, unknown>, task?: AskingTask): DriverEvent[] {
  const { tool_use_id: ref, tool_name: tool, tool_input: input } = payload;
  if (!isText(ref)) return [];
  const name = isText(tool) ? tool : '';
  const summary = toolSummary(name, isRecord(input) ? input : {});
  return [
    { type: 'call-started', ref, tool: name, summary, ...(task === undefined ? {} : { task }) },
  ];
}

/**
 * A call ended, run (`PostToolUse`) or failed (`PostToolUseFailure`, with
 * the agent's error), with how long it ran when the agent says; none
 * without an id.
 */
function callEnded(payload: Record<string, unknown>, task?: AskingTask): DriverEvent[] {
  const { tool_use_id: ref, duration_ms: duration, error } = payload;
  if (!isText(ref)) return [];
  const failed = payload.hook_event_name === 'PostToolUseFailure';
  return [
    {
      type: 'call-ended',
      ref,
      outcome: failed ? 'failed' : 'done',
      ...(failed && typeof error === 'string' ? { error } : {}),
      ...(typeof duration === 'number' && Number.isFinite(duration)
        ? { durationMs: duration }
        : {}),
      ...(task === undefined ? {} : { task }),
    },
  ];
}

/** A task finished, with its last message when the agent gave one. */
function taskFinished(id: unknown, payload: Record<string, unknown>): DriverEvent[] {
  if (!isText(id)) return [];
  const { last_assistant_message: lastMessage } = payload;
  return [{ type: 'task-finished', id, ...(isText(lastMessage) ? { lastMessage } : {}) }];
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
