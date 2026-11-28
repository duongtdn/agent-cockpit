import type { AskContent, AskOfCall, DriverEvent, HookOutcome } from '../server/driver.js';
import type { Question, QuestionOption } from '../shared/ask.js';

/** The tool by which the agent asks a person questions. */
const QUESTION_TOOL = 'AskUserQuestion';

/** The tool by which the agent asks a person to approve its plan. */
const PLAN_TOOL = 'ExitPlanMode';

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
  readonly hook: 'PermissionRequest' | 'PreToolUse';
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
 * A tool call of the session's own, from its `PreToolUse` until its
 * `PostToolUse` or `PostToolUseFailure`.
 */
interface Call extends ToolCall {
  readonly id: unknown;
  readonly promptId: unknown;
  /** Whether the agent may ask about it in its terminal alone, by the mode it was called in. */
  readonly askableInTerminal: boolean;
  /** Whether an ask was matched to it: by its `PermissionRequest`, or opened from a `Notification`. */
  asked: boolean;
}

/** An ask opened and not yet settled by a call finished. */
interface OpenAsk {
  readonly ref: string;
  readonly identity: string;
  /** The id of the call it was matched to, by its `PreToolUse`; none when the driver read none. */
  readonly callId: unknown;
}

/** A session's unfinished calls and open asks, each in arrival order. */
interface Turn {
  calls: Call[];
  asks: OpenAsk[];
}

/**
 * Reads a hook of a session's own (no background task's) for its asks:
 * the ask it opens, and the events that settle one or open one in the
 * terminal.
 */
export type AskReader = (key: string, payload: Record<string, unknown>) => HookOutcome;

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
 * @returns The reader: for a hook, the ask it opens (a permission, a
 * question or a plan of the session's own, on its `PermissionRequest`; a
 * question in `dontAsk`, on its `PreToolUse`) and the events it tells
 * (`call-finished`, `batch-ended`, `asked-in-terminal`); none for any
 * other hook.
 */
export function createAskReader(): AskReader {
  const turns = new Map<string, Turn>();
  let refsMade = 0;
  const openAsk: AskOpener = (turn, call, how) => {
    refsMade += 1;
    const ref = `call-${refsMade}`;
    turn.asks.push({ ref, identity: call.identity, callId: call.id });
    return { ref, ...how };
  };

  return (key, payload) => {
    const turn = turns.get(key) ?? { calls: [], asks: [] };
    const outcome = read(turn, payload, openAsk);
    if (turn.calls.length === 0 && turn.asks.length === 0) turns.delete(key);
    else turns.set(key, turn);
    return outcome;
  };
}

/** Opens an ask about a call: its identity and id, and the ask as the driver read it, but its reference. */
type AskOpener = (
  turn: Turn,
  call: Pick<Call, 'identity' | 'id'>,
  how: Omit<AskOfCall, 'ref'>,
) => AskOfCall;

function read(turn: Turn, payload: Record<string, unknown>, openAsk: AskOpener): HookOutcome {
  switch (payload.hook_event_name) {
    case 'PreToolUse':
      return callStarted(turn, payload, openAsk);
    case 'PermissionRequest':
      return permissionAsked(turn, payload, openAsk);
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return callFinished(turn, payload);
    case 'Notification':
      return notified(turn, payload, openAsk);
    case 'PostToolBatch':
      // The next batch's calls come only after this hook's reply: whatever is open is this batch's.
      forget(turn);
      return { events: [{ type: 'batch-ended' }] };
    case 'Stop':
    case 'StopFailure':
    case 'UserPromptSubmit':
    case 'SessionStart':
    case 'SessionEnd':
      // A plain "No", an Esc or an interruption ends a turn with no hook for its calls; a turn
      // may follow with no UserPromptSubmit, whose identical call an entry left would absorb.
      forget(turn);
      return NOTHING;
    default:
      return NOTHING;
  }
}

function callStarted(
  turn: Turn,
  payload: Record<string, unknown>,
  openAsk: AskOpener,
): HookOutcome {
  const started = toolCall(payload);
  if (started === undefined) return NOTHING;
  const call: Call = {
    ...started,
    id: payload.tool_use_id,
    promptId: payload.prompt_id,
    askableInTerminal: payload.permission_mode !== ASKS_THROUGH_ITS_HOOK,
    asked: false,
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
  return { events: [], ask: openAsk(turn, call, { content, interrupt: 'keys', held }) };
}

function permissionAsked(
  turn: Turn,
  payload: Record<string, unknown>,
  openAsk: AskOpener,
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
  return { events: [], ask: openAsk(turn, about, { content, interrupt: 'reply', held }) };
}

function callFinished(turn: Turn, payload: Record<string, unknown>): HookOutcome {
  const finished = toolCall(payload);
  if (finished === undefined) return NOTHING;
  const id = payload.tool_use_id;
  turn.calls = turn.calls.filter((each) => each.id !== id);
  const settled =
    turn.asks.find((each) => each.callId !== undefined && each.callId === id) ??
    turn.asks.find((each) => each.identity === finished.identity);
  if (settled === undefined) return NOTHING;
  turn.asks = turn.asks.filter((each) => each !== settled);
  return { events: [{ type: 'call-finished', ref: settled.ref }] };
}

function notified(turn: Turn, payload: Record<string, unknown>, openAsk: AskOpener): HookOutcome {
  if (!ASKING_NOTIFICATIONS.includes(payload.notification_type)) return NOTHING;
  // A held ask's notice comes as a dialog's would: a call running in default mode is no ask.
  const call = turn.calls.find((each) => !each.asked && each.askableInTerminal);
  if (call === undefined) return NOTHING;
  call.asked = true;
  const content = askContentOf(call);
  if (content === undefined) return NOTHING;
  const event: DriverEvent = {
    type: 'asked-in-terminal',
    ask: openAsk(turn, call, { content, interrupt: 'keys' }),
  };
  return { events: [event] };
}

function forget(turn: Turn): void {
  turn.calls = [];
  turn.asks = [];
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
 * What an ask about a call holds, by its tool: a question, a plan, or any
 * other tool's permission. None for a question whose input cannot be read
 * as one: the terminal alone shows it.
 */
function askContentOf({ tool, input }: ToolCall): AskContent | undefined {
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
