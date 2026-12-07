import type {
  AskContent,
  AskOfCall,
  DriverEvent,
  HookOutcome,
  OpenCall,
} from '../server/driver.js';
import type { AskingTask, Question, QuestionOption } from '../shared/ask.js';
import {
  elicitationAnswered,
  elicitationAsked,
  elicitationsGivenUp,
  type OpenElicitation,
} from './elicitation-reading.js';
import { endsTheProcess, startsAProcess } from './process-hooks.js';

/** The tool by which the agent asks a person questions. */
const QUESTION_TOOL = 'AskUserQuestion';

/** The tool by which the agent asks a person to approve its plan. */
const PLAN_TOOL = 'ExitPlanMode';

/** How the agent names an MCP server's tools: `mcp__<server>__<tool>`. */
const MCP_TOOL_PREFIX = 'mcp__';

/**
 * The mode in which no `PermissionRequest` comes for a question: the
 * agent denies it unless its `PreToolUse` answers it, so that hook is held
 * for the app instead.
 */
const QUESTIONS_ON_PRE_TOOL_USE = 'dontAsk';

/**
 * The request the driver holds for the app's answer, as an ask's
 * {@link AskOfCall.held} notes it: the hook that holds it, whose envelope
 * the reply takes, and the tool's input as the agent gave it, which the
 * reply echoes.
 */
export interface HeldRequest {
  readonly hook: 'PermissionRequest' | 'PreToolUse' | 'Elicitation';
  readonly input: Readonly<Record<string, unknown>>;
}

/**
 * The `Notification`s of the agent asking a person in its terminal: the
 * panel of `auto`'s check (`agent_needs_input`), then the dialog
 * (`permission_prompt`).
 */
const ASKING_NOTIFICATIONS: readonly unknown[] = ['agent_needs_input', 'permission_prompt'];

/**
 * The mode in which every permission the agent asks comes through
 * `PermissionRequest`: its calls are never asked in the terminal alone,
 * which the agent does in `auto` and `plan`. Any other mode, one the
 * agent names otherwise included, may be.
 */
const ASKS_THROUGH_ITS_HOOK = 'default';

const NOTHING: HookOutcome = { events: [] };

/**
 * A tool call of the session's own or of a background task's, from its
 * `PreToolUse` until its `PostToolUse` or `PostToolUseFailure`.
 */
interface Call extends ToolCall {
  readonly id: unknown;
  /** When it came among every call and elicitation of the session: what ties an elicitation to the earliest. */
  readonly arrival: number;
  readonly promptId: unknown;
  /** Whether the agent may ask about it in its terminal alone, by the mode it was called in. */
  readonly askableInTerminal: boolean;
  /** Whether an ask was matched to it: by its `PermissionRequest`, or opened from a `Notification`. */
  asked: boolean;
  /** The MCP server whose tool it calls, as its `PreToolUse` names it; none for the agent's own tools. */
  readonly server: unknown;
  /** Whether an elicitation of its server was tied to it. */
  elicited: boolean;
}

/** An ask opened and not yet settled by a call finished. */
interface OpenAsk {
  readonly ref: string;
  readonly identity: string;
  /** The id of the call it was matched to, by its `PreToolUse`; none when the driver read none. */
  readonly callId: unknown;
}

/**
 * The unfinished calls, open asks and open elicitations of a turn, each in
 * arrival order: the session's own turn, or a background task's, named.
 */
interface Turn {
  calls: Call[];
  asks: OpenAsk[];
  elicitations: OpenElicitation[];
  /** The background task whose turn it is; none for the session's own. */
  readonly task?: AskingTask;
}

/** A session's turns: its own, and each background task's, by the task's id. */
interface SessionTurns {
  readonly own: Turn;
  readonly tasks: Map<string, Turn>;
}

/**
 * Reads a hook of a session for its asks: the ask it opens, and the events
 * that settle one or open one in the terminal. A hook of a background
 * task's (it carries the task's `agent_id`) is read in that task's turn,
 * the task given; one of the session's own with none.
 */
export type AskReader = (
  key: string,
  payload: Record<string, unknown>,
  task?: AskingTask,
) => HookOutcome;

/**
 * Makes a reader of a driver's asks, which keeps, for each session, its
 * unfinished calls and its open asks, until its batch, its turn (`Stop`,
 * `StopFailure`, or the next prompt) or its process ends.
 *
 * A `PermissionRequest` carries no `tool_use_id`: its ask is matched to
 * the oldest unmatched `PreToolUse` of the same tool, input and turn
 * (`prompt_id`), which it follows. A call finished settles the open ask
 * matched to its `tool_use_id`; only when none is, the oldest open ask of
 * its tool and input (a twin's, or one whose `PreToolUse` the driver never
 * read). A question's or a plan's call finishes with another input than
 * it was asked with (the answers added, the plan left out): its id alone
 * tells it.
 *
 * An MCP server's input request (`Elicitation`) is tied to the
 * earliest-arrived unfinished call of its server not tied yet, among the
 * session's own calls and every background task's, which its hook does not
 * name (a task's carries no `agent_id`): the ask is that call's turn's, a
 * task's when the call is. A person's answer in the terminal
 * (`ElicitationResult`) settles the earliest open one of its server (in
 * URL mode, the one of its id), its call's end one it is still open on —
 * the server gave up.
 *
 * A background task's hooks are read in a turn of the task's own, until
 * its batch ends (`PostToolBatch`), it stops (`SubagentStop`), the
 * session's own `Stop` lists background tasks without it (stopped in the
 * terminal), or the process ends: its permission opens an ask naming the
 * task, which its terminal shows only once let go; its call's end settles
 * it; its batch's end tells the task's batch ended.
 *
 * @returns The reader: for a hook, the ask it opens (a permission, a
 * question or a plan, on its `PermissionRequest`; a question of the
 * session's own in `dontAsk`, on its `PreToolUse`; an input request, on its
 * `Elicitation`) and the events it tells (`call-finished`, `batch-ended`,
 * `asked-in-terminal`, `ask-settled`); none for any other hook.
 */
export function createAskReader(): AskReader {
  const sessions = new Map<string, SessionTurns>();
  let made = 0;
  const next = () => {
    made += 1;
    return made;
  };
  const numbers: Numbers = { ref: () => `call-${next()}`, arrival: next };

  return (key, payload, task) => {
    const turns = sessions.get(key) ?? { own: emptyTurn(), tasks: new Map<string, Turn>() };
    const outcome =
      task === undefined
        ? readOwn(turns, payload, numbers)
        : readTasks(turns, task, payload, numbers);
    for (const [id, turn] of turns.tasks) if (isEmpty(turn)) turns.tasks.delete(id);
    if (isEmpty(turns.own) && turns.tasks.size === 0) sessions.delete(key);
    else sessions.set(key, turns);
    return outcome;
  };
}

/** Gives what tells a reader's asks and arrivals apart: a reference no ask had, and the next arrival. */
interface Numbers {
  readonly ref: () => string;
  readonly arrival: () => number;
}

function emptyTurn(task?: AskingTask): Turn {
  const turn = { calls: [], asks: [], elicitations: [] };
  return task === undefined ? turn : { ...turn, task };
}

function isEmpty(turn: Turn): boolean {
  return turn.calls.length === 0 && turn.asks.length === 0 && turn.elicitations.length === 0;
}

/** Every turn of a session, its own first: those an elicitation may be tied to. */
function everyTurn(turns: SessionTurns): Turn[] {
  return [turns.own, ...turns.tasks.values()];
}

/** Opens an ask about a call: its identity and id, and the ask as the driver read it, but its reference. */
function openAsk(
  turn: Turn,
  call: Pick<Call, 'identity' | 'id'>,
  how: Omit<AskOfCall, 'ref'>,
  numbers: Numbers,
): AskOfCall {
  const ref = numbers.ref();
  turn.asks.push({ ref, identity: call.identity, callId: call.id });
  return { ref, ...how };
}

/** Reads a hook of the session's own, in its own turn; the turns of a process gone are forgotten. */
function readOwn(
  turns: SessionTurns,
  payload: Record<string, unknown>,
  numbers: Numbers,
): HookOutcome {
  const turn = turns.own;
  switch (payload.hook_event_name) {
    case 'PreToolUse':
      return callStarted(turn, payload, numbers);
    case 'PermissionRequest':
      return permissionAsked(turn, payload, numbers);
    case 'Elicitation':
      return elicitationAsked(everyTurn(turns), payload, numbers.ref(), numbers.arrival());
    case 'ElicitationResult':
      return elicitationAnswered(everyTurn(turns), payload);
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return callFinished(turn, payload);
    case 'Notification':
      return notified(turn, payload, numbers);
    case 'PostToolBatch':
      // The next batch's calls come only after this hook's reply: whatever is open is this batch's.
      forget(turn);
      return { events: [{ type: 'batch-ended', calls: batchCalls(payload.tool_calls) }] };
    case 'Stop':
      forgetTasksNotListed(turns, payload.background_tasks);
      forget(turn);
      return NOTHING;
    case 'StopFailure':
    case 'UserPromptSubmit':
    case 'SessionStart':
    case 'SessionEnd':
      // A plain "No", an Esc or an interruption ends a turn with no hook for its calls; a turn
      // may follow with no UserPromptSubmit, whose identical call an entry left would absorb.
      forget(turn);
      if (startsAProcess(payload) || endsTheProcess(payload)) turns.tasks.clear();
      return NOTHING;
    default:
      return NOTHING;
  }
}

/** Reads a hook of a background task's, in the task's own turn. */
function readTasks(
  turns: SessionTurns,
  task: AskingTask,
  payload: Record<string, unknown>,
  numbers: Numbers,
): HookOutcome {
  const turn = turns.tasks.get(task.id) ?? emptyTurn(task);
  turns.tasks.set(task.id, turn);
  switch (payload.hook_event_name) {
    case 'PreToolUse':
      callStarted(turn, payload, numbers);
      return NOTHING;
    case 'PermissionRequest':
      return permissionAsked(turn, payload, numbers);
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return callFinished(turn, payload);
    case 'PostToolBatch':
      turns.tasks.delete(task.id);
      return {
        events: [{ type: 'batch-ended', calls: batchCalls(payload.tool_calls), task: task.id }],
      };
    case 'SubagentStop':
      turns.tasks.delete(task.id);
      return NOTHING;
    default:
      return NOTHING;
  }
}

/**
 * The calls a `PostToolBatch` lists, each by its `tool_use_id`, with the
 * agent's response when it is a text: a call no other hook ended (denied,
 * refused) failed, its response the reason.
 */
function batchCalls(listed: unknown): { ref: string; response?: string }[] {
  if (!Array.isArray(listed)) return [];
  return listed.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.tool_use_id !== 'string') return [];
    const { tool_use_id: ref, tool_response: response } = entry;
    return [typeof response === 'string' ? { ref, response } : { ref }];
  });
}

/**
 * Forgets the turn of each background task the session's own `Stop` no
 * longer lists: one the person stopped in the terminal tells nothing else.
 * Nothing when it lists none at all.
 */
function forgetTasksNotListed(turns: SessionTurns, listed: unknown): void {
  if (!Array.isArray(listed)) return;
  const running = new Set(listed.map((entry) => (isRecord(entry) ? entry.id : undefined)));
  for (const id of [...turns.tasks.keys()]) if (!running.has(id)) turns.tasks.delete(id);
}

function callStarted(turn: Turn, payload: Record<string, unknown>, numbers: Numbers): HookOutcome {
  const started = toolCall(payload);
  if (started === undefined) return NOTHING;
  const call: Call = {
    ...started,
    id: payload.tool_use_id,
    arrival: numbers.arrival(),
    promptId: payload.prompt_id,
    // No Notification names a task: its calls are never asked about in the terminal alone.
    askableInTerminal: turn.task === undefined && payload.permission_mode !== ASKS_THROUGH_ITS_HOOK,
    asked: false,
    server: isRecord(payload.mcp_server) ? payload.mcp_server.name : undefined,
    elicited: false,
  };
  turn.calls.push(call);
  if (started.tool !== QUESTION_TOOL || payload.permission_mode !== QUESTIONS_ON_PRE_TOOL_USE) {
    return NOTHING;
  }
  const content = askContentOf(started);
  if (content === undefined) return NOTHING;
  // Asked on this hook: its Notification is no permission asked in the terminal.
  call.asked = true;
  const held: HeldRequest = { hook: 'PreToolUse', input: started.input };
  return { events: [], ask: openAsk(turn, call, { content, interrupt: 'keys', held }, numbers) };
}

function permissionAsked(
  turn: Turn,
  payload: Record<string, unknown>,
  numbers: Numbers,
): HookOutcome {
  const asked = toolCall(payload);
  if (asked === undefined) return NOTHING;
  const call = turn.calls.find(
    (each) =>
      !each.asked && each.identity === asked.identity && each.promptId === payload.prompt_id,
  );
  // Matched even when unreadable: its Notification is no permission asked in the terminal.
  if (call !== undefined) call.asked = true;
  const content = askContentOf(asked);
  if (content === undefined) return NOTHING;
  const held: HeldRequest = { hook: 'PermissionRequest', input: asked.input };
  const about = { identity: asked.identity, id: call?.id };
  const how: Omit<AskOfCall, 'ref'> = { content, interrupt: 'reply', held };
  const { task } = turn;
  // A task's ask shows in its terminal only once its request is let go.
  const ofItsTask =
    task === undefined
      ? how
      : { ...how, content: { ...content, task }, letGo: { interrupt: 'keys' } as const };
  return { events: [], ask: openAsk(turn, about, ofItsTask, numbers) };
}

function callFinished(turn: Turn, payload: Record<string, unknown>): HookOutcome {
  const finished = toolCall(payload);
  if (finished === undefined) return NOTHING;
  const id = payload.tool_use_id;
  turn.calls = turn.calls.filter((each) => each.id !== id);
  const events: DriverEvent[] = [];
  const settled =
    turn.asks.find((each) => each.callId !== undefined && each.callId === id) ??
    turn.asks.find((each) => each.identity === finished.identity);
  if (settled !== undefined) {
    turn.asks = turn.asks.filter((each) => each !== settled);
    events.push({ type: 'call-finished', ref: settled.ref });
  }
  return { events: [...events, ...elicitationsGivenUp(turn, id)] };
}

function notified(turn: Turn, payload: Record<string, unknown>, numbers: Numbers): HookOutcome {
  if (!ASKING_NOTIFICATIONS.includes(payload.notification_type)) return NOTHING;
  // A held ask's notice comes as a dialog's would: a call running in default mode is no ask.
  const call = turn.calls.find((each) => !each.asked && each.askableInTerminal);
  if (call === undefined) return NOTHING;
  call.asked = true;
  const content = askContentOf(call);
  if (content === undefined) return NOTHING;
  const event: DriverEvent = {
    type: 'asked-in-terminal',
    ask: openAsk(turn, call, { content, interrupt: 'keys' }, numbers),
  };
  return { events: [event] };
}

function forget(turn: Turn): void {
  turn.calls = [];
  turn.asks = [];
  turn.elicitations = [];
}

/** A tool call as a hook names it: its tool and input, and what tells it from other calls. */
interface ToolCall {
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly identity: string;
}

/** A hook's tool call; none when the hook names no tool or carries no input object. */
function toolCall(payload: Record<string, unknown>): ToolCall | undefined {
  const { tool_name: tool, tool_input: input } = payload;
  if (typeof tool !== 'string' || tool === '' || !isRecord(input)) return undefined;
  return { tool, input, identity: JSON.stringify([tool, sortedKeys(input)]) };
}

/**
 * Describes the ask a call the agent recorded open waits on, as its
 * `PermissionRequest` would have been read, with no reader's state: the
 * hook that ends the call is then read as any call's the driver never saw
 * asked.
 *
 * @param call - The open call, as the agent's record gives it.
 * @returns The ask, stopped by keys, since no request is held for it;
 * `undefined` for an MCP tool's call, which may wait on its server's form
 * as well as on a permission, and the record tells neither, and for a
 * question that cannot be read as one.
 */
export function askOfOpenCall({ ref, tool, input }: OpenCall): AskOfCall | undefined {
  if (tool.startsWith(MCP_TOOL_PREFIX)) return undefined;
  const content = askContentOf({ tool, input });
  return content === undefined ? undefined : { ref, content, interrupt: 'keys' };
}

/**
 * What an ask about a call holds, by its tool: a question, a plan, or any
 * other tool's permission. None for a question whose input cannot be read
 * as one: the terminal alone shows it.
 */
function askContentOf({ tool, input }: Pick<ToolCall, 'tool' | 'input'>): AskContent | undefined {
  if (tool === QUESTION_TOOL) return questionContent(input);
  if (tool === PLAN_TOOL)
    return { kind: 'plan', plan: typeof input.plan === 'string' ? input.plan : '' };
  const { description } = input;
  return typeof description === 'string' && description !== ''
    ? { kind: 'permission', tool, input, description }
    : { kind: 'permission', tool, input };
}

/**
 * A question's content from its tool's input: each question in order, its
 * text, header, options and whether several may be chosen. None unless
 * every question has a text and at least one option with a label.
 */
function questionContent(input: Readonly<Record<string, unknown>>): AskContent | undefined {
  const { questions } = input;
  if (!Array.isArray(questions) || questions.length === 0) return undefined;
  const read = questions.map(questionOf);
  if (read.some((question) => question === undefined)) return undefined;
  return { kind: 'question', questions: read as Question[] };
}

function questionOf(entry: unknown): Question | undefined {
  if (!isRecord(entry) || typeof entry.question !== 'string') return undefined;
  const { options } = entry;
  if (!Array.isArray(options) || options.length === 0) return undefined;
  const read = options.map(optionOf);
  if (read.some((option) => option === undefined)) return undefined;
  return {
    text: entry.question,
    ...(isText(entry.header) ? { header: entry.header } : {}),
    options: read as QuestionOption[],
    multiple: entry.multiSelect === true,
  };
}

function optionOf(entry: unknown): QuestionOption | undefined {
  if (!isRecord(entry) || typeof entry.label !== 'string') return undefined;
  return isText(entry.description)
    ? { label: entry.label, description: entry.description }
    : { label: entry.label };
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** A value with its objects' keys sorted, so that the same input reads the same in every hook. */
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((field) => [field, sortedKeys(value[field])]),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
