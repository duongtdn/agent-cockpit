import { FAIL_ASSIGNMENT, NEXT_ASSIGNMENT, resultToolOf } from '../shared/channel-shape.js';

/**
 * Everything an agent reads of the assignment loop, and nothing else: the
 * server's instructions, the three kinds of tool's descriptions, and each
 * text a call of theirs is answered with. The wording is public once
 * released, and a change of it is a change of this one module.
 *
 * Each refusal says what to do next: the model reads a tool error as
 * written, and goes on in the same turn.
 */

/**
 * The calls of one reply arrive in any order, and the waiting call gives
 * nothing new while an assignment is held (it is refused, or, across a
 * network, given that one again): a model that sends a result and the next
 * waiting call together may lose the second.
 *
 * @param result - What to wait for, as the sentence names it.
 */
function waitForResultOf(result: string): string {
  return `Wait for ${result} before you call ${NEXT_ASSIGNMENT}: never send the two calls together, since ${NEXT_ASSIGNMENT} gives you nothing new while you hold an assignment.`;
}

const WAIT_FOR_THIS_RESULT = waitForResultOf("this call's result");

/**
 * The server's instructions, which an agent's model has before it loads any
 * tool: a tool's description is read only once the tool is loaded.
 */
export const LOOP_INSTRUCTIONS = `This server hands you work as assignments. Call ${NEXT_ASSIGNMENT} and wait: its result is one assignment, { id, kind, input }. Do the work, then return its result with ${resultToolOf('<kind>')}, or call ${FAIL_ASSIGNMENT} with a reason if it cannot be done, each time giving the assignment's id. Then call ${NEXT_ASSIGNMENT} again, every time, until the person tells you to stop. ${waitForResultOf(`the result of ${resultToolOf('<kind>')} or ${FAIL_ASSIGNMENT}`)} You hold one assignment at a time.`;

/**
 * The description of the tool an agent waits on.
 *
 * @param kinds - The declaration's assignments' names, in its order.
 */
export function waitingToolDescription(kinds: readonly string[]): string {
  return `Wait for the next assignment from the app. The call stays open until the app hands you one, however long that takes; its result is JSON: { id, kind, input }. Do what that kind of assignment asks, then return the result with ${resultToolOf('<kind>')} (kinds: ${kinds.join(', ')}), or call ${FAIL_ASSIGNMENT} with a reason if you cannot do it; both take the id. Then call ${NEXT_ASSIGNMENT} again: keep the loop going until the person tells you to stop. ${waitForResultOf(`the result of ${resultToolOf('<kind>')} or ${FAIL_ASSIGNMENT}`)} You hold one assignment at a time: this call gives you nothing new while you hold one.`;
}

/**
 * The description of the tool that returns an assignment.
 *
 * @param kind - The assignment's name.
 * @param description - The assignment's own description, as the app declared it.
 */
export function resultToolDescription(kind: string, description: string): string {
  return `Return the result of the assignment you hold, of kind "${kind}": ${description} Give its id as \`assignment\` and the result as \`result\`. If the result does not fit, you are told how and can call again. Then call ${NEXT_ASSIGNMENT} again. ${WAIT_FOR_THIS_RESULT}`;
}

/** The description of the tool that says an assignment cannot be done. */
export const FAILING_TOOL_DESCRIPTION = `Say that the assignment you hold cannot be done: give its id as \`assignment\` and the reason, in words the person who asked can read. Use it instead of inventing a result. It is for work whose result cannot be given in the shape its kind asks for: an answer that says no, where that shape can say it, is a result, returned with ${resultToolOf('<kind>')}. Then call ${NEXT_ASSIGNMENT} again. ${WAIT_FOR_THIS_RESULT}`;

/** The assignment a connection holds, as a text names it. */
export interface HeldNamed {
  readonly id: string;
  /** Its name in the declaration. */
  readonly kind: string;
}

const WAIT_FOR_NEXT = `Call ${NEXT_ASSIGNMENT} to wait for the next one.`;
const HOLD_NONE = `You hold no assignment. Call ${NEXT_ASSIGNMENT} to wait for one.`;

/** What a call of the loop is answered with. */
export const LOOP_ANSWER = {
  /** The waiting call, refused: the connection holds an assignment. */
  holdsOne: ({ id, kind }: HeldNamed) =>
    `You hold the assignment ${id}, of kind "${kind}", and have not returned it. Return its result with ${resultToolOf(kind)}, or call ${FAIL_ASSIGNMENT} with a reason if you cannot do it. Then call ${NEXT_ASSIGNMENT} again.`,
  /** The waiting call, refused: another one is open on the connection. */
  alreadyWaiting: `A call of ${NEXT_ASSIGNMENT} is already open on this connection. Wait for its result: one call at a time.`,
  /** The same across a network, where the call open may be one its agent let go of unheard. */
  alreadyWaitingAcross: `A call of ${NEXT_ASSIGNMENT} is already open on this connection. Wait for its result: one call at a time. If you know of no such call, because it was interrupted or stopped, the app was not told of it: tell the person to close this agent and start it again, and then to ask it to wait for work.`,
  /** The waiting call of an agent whose other one has its place. */
  replaced: 'Another call of yours waits in place of this one. Nothing is to be done.',
  /** What an assignment given once more carries, beside itself, as its `note`. */
  givenAgain:
    'Given again: this is the same assignment, not a new one. Another call of yours may have brought it already, or may still bring it. If you have begun it, or it is under way, go on with it. Do it once, and return it once.',
  /** A result or a failure sent again, of an assignment its connection already ended, and what the agent then does. */
  alreadyEnded: (id: string, state: 'done' | 'failed', held: HeldNamed | undefined) => {
    const known =
      state === 'done'
        ? `The app already has your result of the assignment ${id}: the first time you sent it, it was taken.`
        : `The app was already told that the assignment ${id} cannot be done.`;
    const then =
      held === undefined
        ? WAIT_FOR_NEXT
        : `You hold the assignment ${held.id}, of kind "${held.kind}": go on with it.`;
    return `${known} Nothing more is to be done for it. ${then}`;
  },
  /** Any call: the app cancelled the assignment the connection held. */
  cancelled: (id: string) =>
    `The app cancelled the assignment ${id}. Stop working on it: nothing more is returned for it. ${WAIT_FOR_NEXT}`,
  /** Any call: the assignment the connection held was settled `lost`. */
  lost: (id: string) =>
    `The assignment ${id} was given up as lost: no call came for it in time. Stop working on it: nothing more is returned for it. ${WAIT_FOR_NEXT}`,
  /** A result or a failure that names an assignment the connection does not hold. */
  notYours: (given: string, held: HeldNamed | undefined) =>
    held === undefined
      ? `The assignment ${given} is no longer yours: nothing is returned for it. ${HOLD_NONE}`
      : `The assignment ${given} is no longer yours: nothing is returned for it. You hold the assignment ${held.id}, of kind "${held.kind}": return its result with ${resultToolOf(held.kind)}, or call ${FAIL_ASSIGNMENT} with a reason.`,
  /** A result or a failure that names none, while the connection holds none. */
  holdNone: HOLD_NONE,
  /** A result given through another kind's tool. */
  otherKindsTool: ({ id, kind }: HeldNamed) =>
    `You hold the assignment ${id}, of kind "${kind}": return it with ${resultToolOf(kind)}.`,
  /**
   * A result that fits, and that its own schema turns into what JSON cannot
   * write: no value of the agent's is at fault, so it is not told to correct one.
   */
  unwritable: ({ id, kind }: HeldNamed, why: string) =>
    `Your result fits, but the app cannot take it: what its own schema makes of it cannot be written as JSON (${why}). Nothing was returned, and the same result will be refused again. You still hold the assignment ${id}: return another result with ${resultToolOf(kind)} only if a different one is also true, else call ${FAIL_ASSIGNMENT} and give this as the reason.`,
  /** A result taken. */
  returned: (id: string) =>
    `Returned to the app as the result of the assignment ${id}. ${WAIT_FOR_NEXT}`,
  /** A failure taken. */
  failed: (id: string) =>
    `The app was told that the assignment ${id} cannot be done. ${WAIT_FOR_NEXT}`,
} as const;
