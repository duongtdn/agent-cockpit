/**
 * What the agent is scripted to ask in the question and plan tests and in
 * the examples' scripted agent: its questions, its plan, what its dialogs
 * show, and where plan mode tells the model to write the plan. One copy,
 * so that the contract rows and the examples ask the same.
 */

/** A question of a single choice. Each option carries a description, which the agent requires. */
export const FRUIT = {
  question: 'Which fruit should the demo use?',
  header: 'Fruit',
  options: [
    { label: 'Mango', description: 'Sweet and yellow' },
    { label: 'Kiwi', description: 'Green inside' },
  ],
  multiSelect: false,
};

/** A question of several choices. */
export const COLORS = {
  question: 'Which colors should it show?',
  header: 'Colors',
  options: [
    { label: 'Red', description: 'Warm' },
    { label: 'Blue', description: 'Cool' },
    { label: 'Green', description: 'Calm' },
  ],
  multiSelect: true,
};

/** `AskUserQuestion`'s input with {@link FRUIT} alone. */
export const ONE_QUESTION = { questions: [FRUIT] };

/** `AskUserQuestion`'s input with {@link FRUIT} and {@link COLORS}. */
export const TWO_QUESTIONS = { questions: [FRUIT, COLORS] };

/** The plan the model writes to its plan file. */
export const PLAN = '# Plan\n\n1. Add `greet.txt`.\n2. Say hello in it.\n';

/** What the question dialog offers below its options, gone once it is answered. */
export const QUESTION_DIALOG = 'Type something else';

/** What the plan dialog asks when the model wrote its plan file. */
export const PLAN_DIALOG = 'Would you like to proceed?';

/** Where plan mode tells the model to write its plan, as the agent names it in a request. */
const PLAN_FILE = /[^"\\ ]*\/plans\/[a-z0-9-]+\.md/;

/**
 * The plan file a request to the model names, in plan mode.
 *
 * @param body - The request's body, as the fake API logged it.
 * @returns The plan file's path; none when the request names none.
 */
export function planFileNamedIn(body: unknown): string | undefined {
  return PLAN_FILE.exec(JSON.stringify(body ?? {}))?.[0];
}
