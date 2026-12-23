import {
  type LoggedRequest,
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
 */

/** The example's app name, which names its channel's server: its tools are `mcp__<name>__<tool>`. */
const APP = 'study-desk';
const NEXT = `mcp__${APP}__next_assignment`;
const RETURN_ANSWER = `mcp__${APP}__return_answer`;
const RETURN_CHECK = `mcp__${APP}__return_check`;
const FAIL = `mcp__${APP}__fail_assignment`;
const CLARIFY = `mcp__${APP}__clarify`;

/** The prompt that puts the agent in the loop, at the start of its text block. */
const LOOP_PROMPT = /^Work for the study desk\b/;

// The cockpit's words in a tool's error, looked for inside it: the agent
// may add a note of its own after them.

/** The waiting call was refused: the agent still holds an assignment. */
const STILL_HOLDS_ONE = 'You hold the assignment ';
/** The assignment held is no longer the agent's: it was cancelled, or given up as lost. */
const WAIT_FOR_THE_NEXT = 'Call next_assignment to wait for the next one.';

/** An assignment, as the waiting call's result gives it. */
type Handed = { readonly id: string } & (
  | { readonly kind: 'answer'; readonly input: { readonly question: string } }
  | { readonly kind: 'check'; readonly input: { readonly attempt: string } }
);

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
 * last user message: the loop's prompt in it first (the agent sends a
 * prompt typed after an interrupted call with that call's result), else a
 * channel tool's result.
 *
 * @param request - The conversation request.
 * @returns The turn; `undefined` when the conversation never entered the
 * desk's loop, or its last message is another prompt.
 */
export function studyDeskAnswer(request: LoggedRequest): Turn | undefined {
  const messages = request.body?.messages ?? [];
  if (!messages.some(entersTheLoop)) return undefined;
  const last = messages.findLast(({ role }) => role === 'user');
  if (entersTheLoop(last)) return turn(toolUse(NEXT));
  const result = toolResultIn(last);
  if (result === undefined) return undefined;
  const { text, isError } = result;
  // Whatever was called: the assignment held ended, and the call is told so.
  if (isError && text.includes(WAIT_FOR_THE_NEXT)) return turn(toolUse(NEXT));
  const stopped = turn(`The loop stopped: ${text}`);
  const held = lastHanded(messages);
  switch (toolCallIn(messages, result.callId)?.name) {
    case RETURN_ANSWER:
    case RETURN_CHECK:
    case FAIL:
      return turn(toolUse(NEXT));
    case NEXT:
      if (held === undefined) return stopped;
      return !isError || text.includes(STILL_HOLDS_ONE) ? workOn(held) : stopped;
    case CLARIFY:
      return isError || held === undefined ? stopped : answerAfterReply(held, text);
    default:
      return stopped;
  }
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
    const result = toolResultIn(message);
    if (result === undefined || result.isError) continue;
    if (toolCallIn(messages, result.callId)?.name === NEXT) {
      return JSON.parse(result.text) as Handed;
    }
  }
  return undefined;
}

/** Whether a message holds the loop's prompt: in a text block of its own, beside the agent's reminders. */
function entersTheLoop(message: RequestMessage | undefined): boolean {
  if (message?.role !== 'user') return false;
  if (typeof message.content === 'string') return LOOP_PROMPT.test(message.content);
  return message.content.some(({ text }) => typeof text === 'string' && LOOP_PROMPT.test(text));
}
