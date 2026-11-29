import { readInputForm } from '../server/asks/input-form.js';
import type { AskContent, AskOfCall, DriverEvent, HookOutcome } from '../server/driver.js';
import type { AskingTask, InputAnswer } from '../shared/ask.js';
import type { HeldRequest } from './ask-reading.js';
import { ELICITATION_CANCEL } from './ask-replies.js';

/**
 * How Claude Code's MCP elicitations read as input requests: the ask an
 * `Elicitation` opens, tied to the call of its server it comes from — the
 * session's own or a background task's, which the hook does not name (it
 * carries no `agent_id` either way) — and the events that settle it — a
 * person's answer in the terminal (`ElicitationResult`), or its call's end
 * with it still open (its server gave up). The ask reader keeps the turns
 * they live in.
 *
 * @packageDocumentation
 */

const NOTHING: HookOutcome = { events: [] };

/**
 * An MCP server's input request open: its server, its id in URL mode, and
 * the call of that server it is tied to, the earliest-arrived unfinished
 * one not tied yet when it came; none when no such call was open.
 */
export interface OpenElicitation {
  readonly ref: string;
  /** When it came, among the session's calls and elicitations. */
  readonly arrival: number;
  readonly server: string;
  readonly elicitationId: unknown;
  readonly callId: unknown;
}

/** An unfinished call of the turn, as an elicitation is tied to one: the server it calls. */
interface CallOfAServer {
  readonly id: unknown;
  /** When it came, among the session's calls and elicitations. */
  readonly arrival: number;
  /** The MCP server whose tool it calls, as its `PreToolUse` names it; none for the agent's own tools. */
  readonly server: unknown;
  /** Whether an elicitation of its server was tied to it. */
  elicited: boolean;
}

/** What of a turn, the session's own or a background task's, the elicitations read and keep. */
export interface ElicitationTurn {
  readonly calls: readonly CallOfAServer[];
  elicitations: OpenElicitation[];
  /** The background task whose turn it is; none for the session's own. */
  readonly task?: AskingTask;
}

/**
 * An MCP server's input request: held, no reply stops its turn (the busy
 * keys do); let go, the terminal shows it, and its keys close the form
 * without stopping the turn. Its request, once held, is closed with a
 * cancel: an empty reply would show the form again for a call already
 * gone. One the cockpit cannot read opens no ask: the terminal's.
 *
 * @param turns - The session's turns, its own first: the elicitation is
 * kept in the turn of the call it is tied to, in the own turn when none,
 * and names that turn's task.
 */
export function elicitationAsked(
  turns: readonly ElicitationTurn[],
  payload: Record<string, unknown>,
  ref: string,
  arrival: number,
): HookOutcome {
  const content = elicitationContent(payload);
  const [own] = turns;
  if (content === undefined || own === undefined) return NOTHING;
  const tie = earliest(
    turns.flatMap((turn) =>
      turn.calls
        .filter((each) => !each.elicited && each.server === content.server)
        .map((call) => ({ turn, call, arrival: call.arrival })),
    ),
  );
  if (tie !== undefined) tie.call.elicited = true;
  const turn = tie?.turn ?? own;
  turn.elicitations.push({
    ref,
    arrival,
    server: content.server,
    elicitationId: payload.elicitation_id,
    callId: tie?.call.id,
  });
  const { requested_schema: schema } = payload;
  const held: HeldRequest = {
    hook: 'Elicitation',
    input: isRecord(schema) ? schema : { url: content.url },
  };
  const ask: AskOfCall = {
    ref,
    content: turn.task === undefined ? content : { ...content, task: turn.task },
    interrupt: 'keys',
    letGo: { interrupt: 'close' },
    closingReply: ELICITATION_CANCEL,
    held,
  };
  return { events: [], ask };
}

/**
 * A person's answer in the terminal settles the open elicitation it is
 * of, in whichever of the session's turns: in URL mode the one of its id,
 * else the earliest of its server.
 */
export function elicitationAnswered(
  turns: readonly ElicitationTurn[],
  payload: Record<string, unknown>,
): HookOutcome {
  const { mcp_server_name: server, mode, elicitation_id: elicitationId } = payload;
  const found = earliest(
    turns.flatMap((turn) =>
      turn.elicitations
        .filter((each) =>
          mode === 'url' && elicitationId !== undefined
            ? each.elicitationId === elicitationId
            : each.server === server,
        )
        .map((elicitation) => ({ turn, elicitation, arrival: elicitation.arrival })),
    ),
  );
  if (found === undefined) return NOTHING;
  const { turn, elicitation: answered } = found;
  turn.elicitations = turn.elicitations.filter((each) => each !== answered);
  const answer = inputAnswerOf(payload);
  const event: DriverEvent =
    answer === undefined
      ? { type: 'ask-settled', ref: answered.ref, by: 'terminal' }
      : { type: 'ask-settled', ref: answered.ref, by: 'terminal', answer };
  return { events: [event] };
}

/**
 * The elicitations still open on a call that finished, settled
 * `cancelled`: their server gave up on them.
 *
 * @returns Their `ask-settled` events; none when none was open on it.
 */
export function elicitationsGivenUp(turn: ElicitationTurn, callId: unknown): DriverEvent[] {
  const givenUp = turn.elicitations.filter(
    (each) => each.callId !== undefined && each.callId === callId,
  );
  turn.elicitations = turn.elicitations.filter((each) => !givenUp.includes(each));
  return givenUp.map(({ ref }) => ({ type: 'ask-settled', ref, by: 'cancelled' }));
}

/**
 * An input request's content from its `Elicitation`: its server, its
 * message, and its form as the cockpit reads it, or its URL. None when any
 * of them cannot be read: a form outside what the cockpit checks, a URL
 * that is no absolute `http` or `https` one, another mode.
 */
function elicitationContent(
  payload: Record<string, unknown>,
): Extract<AskContent, { kind: 'input' }> | undefined {
  const { mcp_server_name: server, message, mode } = payload;
  if (!isText(server) || typeof message !== 'string') return undefined;
  if (mode === 'form') {
    const form = readInputForm(payload.requested_schema);
    return form === undefined ? undefined : { kind: 'input', server, message, form };
  }
  if (mode === 'url' && isWebUrl(payload.url))
    return { kind: 'input', server, message, url: payload.url };
  return undefined;
}

/** The one of these that came first. */
function earliest<T extends { readonly arrival: number }>(found: readonly T[]): T | undefined {
  return found.reduce<T | undefined>(
    (first, each) => (first === undefined || each.arrival < first.arrival ? each : first),
    undefined,
  );
}

function isWebUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === 'http:' || protocol === 'https:';
}

/** A person's answer as `ElicitationResult` tells it; none for an action the cockpit does not know. */
function inputAnswerOf(payload: Record<string, unknown>): InputAnswer | undefined {
  const { action, content } = payload;
  if (action === 'decline' || action === 'cancel') return { action };
  if (action !== 'accept') return undefined;
  return isRecord(content)
    ? {
        action,
        values: content as NonNullable<Extract<InputAnswer, { action: 'accept' }>['values']>,
      }
    : { action };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}
