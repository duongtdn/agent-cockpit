import {
  type LoggedRequest,
  type PacedTurn,
  pacedTurn,
  type RequestMessage,
  type Turn,
  toolCallIn,
  toolResultIn,
  toolUse,
  turn,
} from './fake-api/index.ts';

/**
 * How the examples' scripted API works for `examples/study-desk`: it waits
 * for an assignment through the example's channel, does it, returns it, and
 * waits for the next one. A question that says "Ask me" is asked back
 * before it is answered; one that says it "cannot be answered" is failed;
 * an attempt passes when it is a palindrome. It reads the conversation's
 * history for the assignment it holds.
 *
 * An agent a user starts on the hosted example is another matter in three
 * things, and does what the cockpit's instructions say of each: its waiting
 * call goes to the background, and the work comes by a notice; a wait that
 * failed is made again; and it stops where another agent took its place.
 */

/** The example's app name, which names its channel's server: its tools are `mcp__<name>__<tool>`. */
const APP = 'study-desk';
const NEXT = `mcp__${APP}__next_assignment`;
const RETURN_ANSWER = `mcp__${APP}__return_answer`;
const RETURN_CHECK = `mcp__${APP}__return_check`;
const FAIL = `mcp__${APP}__fail_assignment`;
const CLARIFY = `mcp__${APP}__clarify`;

/**
 * What puts the agent in the loop, at the start of its text block: the prompt
 * of the example's job, or the sentence its hosted page has a user type.
 */
const ENTERS_THE_LOOP =
  /^(?:Work for the study desk\b|Call next_assignment and keep the loop going\b)/;

// The cockpit's words in a tool's error, looked for inside it: the agent
// may add a note of its own after them.

/** The waiting call was refused: the agent still holds an assignment. */
const STILL_HOLDS_ONE = 'You hold the assignment ';
/** The assignment held is no longer the agent's: it was cancelled, or given up as lost. */
const WAIT_FOR_THE_NEXT = 'Call next_assignment to wait for the next one.';
/** Another agent of the same user and key has the work. */
const ANOTHER_TOOK_ITS_PLACE = 'Another agent, started later, now takes the work of this place.';
/** The waiting call was refused: one of the agent's is open. */
const WAITS_ALREADY = 'A call of next_assignment is already open on this connection.';

// The agent's own words.

/** The result of a call it moved to the background, in place of the tool's. */
const MOVED = /^MCP tool "\S+" is still running after /;
/** The message it sends itself as such a call ends: how, of which tool, and its result, whole. */
const NOTICE =
  /^(?:<system-reminder>\n)?\[SYSTEM NOTIFICATION\b.*?<status>(\w+)<\/status>\n<summary>MCP task \S+ \(([\w-]+)\/(\w+)\).*?<result>\n(.*)\n<\/result>/s;

/** How many times in a row a wait that failed is made again. */
const TRIES = 5;

/** What the agent says before it does: written over some 10 seconds, in which a server starts again or a new token is kept. */
const CALLS_AGAIN = 'The connection dropped: I call again.';
const CALLS_AGAIN_PACE = { pieceLength: 1, gapMs: 270 } as const;

/** An assignment, as the waiting call's result gives it. */
type Handed = { readonly id: string } & (
  | { readonly kind: 'answer'; readonly input: { readonly question: string } }
  | { readonly kind: 'check'; readonly input: { readonly attempt: string } }
);

/** What came of a call of the model's: as its result, or by the notice of one moved to the background. */
interface Outcome {
  readonly tool: unknown;
  readonly text: string;
  readonly isError: boolean;
}

/**
 * What the scripted API answers a question.
 *
 * @param question - The question, as the person asked it.
 * @returns The answer's text.
 */
export function answerTextTo(question: string): string {
  return `Scripted answer to "${question}": no model ran.`;
}

/**
 * The scripted API's turn in the study desk's conversation, read from its
 * last user message: what puts the agent in the loop first (the agent sends
 * a prompt typed after an interrupted call with that call's result), else
 * what came of a channel tool's call.
 *
 * @param request - The conversation request.
 * @returns The turn; `undefined` when the conversation never entered the
 * desk's loop, or its last message is another prompt.
 */
export function studyDeskAnswer(request: LoggedRequest): Turn | PacedTurn | undefined {
  const messages = request.body?.messages ?? [];
  if (!messages.some(entersTheLoop)) return undefined;
  const last = messages.findLast(({ role }) => role === 'user');
  if (entersTheLoop(last)) return turn(toolUse(NEXT));
  const outcome = outcomeIn(messages, last);
  return outcome && turnAfter(outcome, messages);
}

function turnAfter(
  { tool, text, isError }: Outcome,
  messages: readonly RequestMessage[],
): Turn | PacedTurn {
  if (MOVED.test(text)) return turn(tool === NEXT ? 'I wait for work.' : 'I wait for your reply.');
  if (isError && text.includes(ANOTHER_TOOK_ITS_PLACE)) {
    return turn(
      'This terminal no longer receives work: another agent does. To have it back, close this one and start it again.',
    );
  }
  // Whatever was called: the assignment held ended, and the call is told so.
  if (isError && text.includes(WAIT_FOR_THE_NEXT)) return turn(toolUse(NEXT));
  const stopped = turn(`The loop stopped: ${text}`);
  const held = lastHanded(messages);
  switch (tool) {
    case RETURN_ANSWER:
    case RETURN_CHECK:
    case FAIL:
      return turn(toolUse(NEXT));
    case NEXT:
      if (isError && text.includes(WAITS_ALREADY)) return turn('I wait for work.');
      if (isError && !text.includes(STILL_HOLDS_ONE)) return waitAgain(messages);
      return held === undefined ? stopped : workOn(held);
    case CLARIFY:
      return isError || held === undefined ? stopped : answerAfterReply(held, text);
    default:
      return stopped;
  }
}

/** A wait that failed, made again, unless as many before it failed too. */
function waitAgain(messages: readonly RequestMessage[]): Turn | PacedTurn {
  return failedWaits(messages) > TRIES
    ? turn('The connection is down. Once it is back, tell me again to take assignments.')
    : pacedTurn(turn(CALLS_AGAIN, toolUse(NEXT)), CALLS_AGAIN_PACE);
}

/** How many waits failed since the agent was last handed work, or last told to enter the loop. */
function failedWaits(messages: readonly RequestMessage[]): number {
  let failed = 0;
  for (const message of messages.toReversed()) {
    if (entersTheLoop(message)) break;
    const outcome = outcomeIn(messages, message);
    if (outcome?.tool !== NEXT || MOVED.test(outcome.text)) continue;
    if (!outcome.isError) break;
    failed += 1;
  }
  return failed;
}

/** The work of an assignment: the call that returns it, fails it, or asks the person first. */
function workOn(assignment: Handed): Turn {
  if (assignment.kind === 'check') {
    const result = checkOf(assignment.input.attempt);
    return turn(toolUse(RETURN_CHECK, { assignment: assignment.id, result }));
  }
  const { question } = assignment.input;
  if (question.includes('Ask me')) return turn(toolUse(CLARIFY, { question: 'What do you mean?' }));
  if (question.includes('cannot be answered')) {
    const reason =
      'The scripted API fails a question that says it cannot be answered: no model ran.';
    return turn(toolUse(FAIL, { assignment: assignment.id, reason }));
  }
  return returnAnswer(assignment, answerTextTo(question));
}

function answerAfterReply(assignment: Handed, result: string): Turn {
  const { reply } = JSON.parse(result) as { readonly reply: string };
  return returnAnswer(assignment, `Scripted answer, after your reply "${reply}": no model ran.`);
}

function returnAnswer({ id }: Handed, answer: string): Turn {
  return turn(toolUse(RETURN_ANSWER, { assignment: id, result: { answer } }));
}

/** Whether an attempt is a palindrome of five letters or more: its letters alone, whatever their case. */
function checkOf(attempt: string): { readonly passed: boolean; readonly note: string } {
  const letters = attempt.toLowerCase().match(/\p{L}/gu) ?? [];
  if (letters.length < 5) return { passed: false, note: 'Has fewer than five letters.' };
  return letters.join('') === letters.toReversed().join('')
    ? { passed: true, note: 'Reads the same both ways.' }
    : { passed: false, note: 'Does not read the same both ways.' };
}

/** The last assignment the conversation was handed. */
function lastHanded(messages: readonly RequestMessage[]): Handed | undefined {
  for (const message of messages.toReversed()) {
    const outcome = outcomeIn(messages, message);
    if (outcome?.tool !== NEXT || outcome.isError || MOVED.test(outcome.text)) continue;
    return JSON.parse(outcome.text) as Handed;
  }
  return undefined;
}

/** What a message tells came of a call. */
function outcomeIn(
  messages: readonly RequestMessage[],
  message: RequestMessage | undefined,
): Outcome | undefined {
  const result = toolResultIn(message);
  if (result !== undefined) {
    const { text, isError, callId } = result;
    return { tool: toolCallIn(messages, callId)?.name, text, isError };
  }
  for (const text of textsIn(message)) {
    const [, status, server, tool, outcome = ''] = NOTICE.exec(text) ?? [];
    if (status === undefined) continue;
    return { tool: `mcp__${server}__${tool}`, text: outcome, isError: status !== 'completed' };
  }
  return undefined;
}

/** Whether a message puts the agent in the loop: in a text block of its own, beside the agent's reminders. */
function entersTheLoop(message: RequestMessage | undefined): boolean {
  return message?.role === 'user' && textsIn(message).some((text) => ENTERS_THE_LOOP.test(text));
}

/** The texts of a message's own blocks, a tool's result not among them. */
function textsIn(message: RequestMessage | undefined): string[] {
  if (message === undefined) return [];
  if (typeof message.content === 'string') return [message.content];
  return message.content.flatMap(({ text }) => (typeof text === 'string' ? [text] : []));
}
