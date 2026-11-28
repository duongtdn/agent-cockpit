import { z } from 'zod';
import type {
  Ask,
  AskAnswer,
  InputAnswer,
  InputAsk,
  QuestionAnswer,
  QuestionAsk,
} from '../../shared/ask.js';
import type { Issue } from '../../shared/cockpit-error.js';
import { issuesOf } from '../jobs.js';
import { lengthOverPromptBound, MAX_PROMPT_LENGTH } from '../prompt-length.js';
import { formIssues } from './input-form.js';

/**
 * A text the model reads — a denial's or a rejection's message, a free
 * answer: non-empty, and at most the prompt's bound, counted as the
 * prompt's is, in code points (whatever zod's own `max` counts).
 */
const MESSAGE = z
  .string()
  .min(1)
  .refine((message) => lengthOverPromptBound(message) === undefined, {
    error: `Expected at most ${MAX_PROMPT_LENGTH} characters.`,
  });

/**
 * A field given as `undefined` taken as absent, and left out: an app built
 * without `exactOptionalPropertyTypes` may write one, which JSON would drop
 * on the wire anyway.
 */
function withoutUndefinedFields(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined));
}

/** A question's answer by its options: at least one label. */
const CHOICES = z.strictObject({ choices: z.array(z.string()).min(1) });

/** A question's free answer. */
const FREE_TEXT = z.strictObject({ text: MESSAGE });

/**
 * One entry of a question's answer: its choices or its free text, never
 * both. The branch is picked by the field the entry has, so that an issue
 * points into it (a choice that is no string) rather than at the entry.
 */
const QUESTION_ENTRY = z.unknown().transform((given, context) => {
  const entry = withoutUndefinedFields(given);
  const shape = entryShapeOf(entry);
  if (shape === undefined) {
    context.addIssue({ code: 'custom', message: 'Expected either { choices } or { text }.' });
    return z.NEVER;
  }
  const parsed = shape.safeParse(entry);
  if (parsed.success) return parsed.data;
  for (const { path, message } of parsed.error.issues) {
    context.addIssue({ code: 'custom', path, message });
  }
  return z.NEVER;
});

function entryShapeOf(entry: unknown): typeof CHOICES | typeof FREE_TEXT | undefined {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined;
  const hasChoices = 'choices' in entry;
  if (hasChoices === 'text' in entry) return undefined;
  return hasChoices ? CHOICES : FREE_TEXT;
}

/** An accept's values: an object of the form's fields, checked against the form once it has this shape. */
const VALUES = z.custom<Record<string, unknown>>(
  (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
  { error: "Expected the values, an object of the form's fields." },
);

/**
 * Each kind's answer, as the app may give it. Every shape is strict: a field
 * of another kind's answer is refused rather than dropped, so that an answer
 * meant for another ask never reaches the agent as half of one. A field of
 * the other branch is named, so that its issue points at it.
 */
const ANSWER_SHAPES: { readonly [Kind in Ask['kind']]: z.ZodType<AskAnswer> } = {
  permission: z.preprocess(
    withoutUndefinedFields,
    z.discriminatedUnion('allow', [
      z.strictObject({
        allow: z.literal(true),
        remember: z.literal('session').exactOptional(),
        message: z.never({ error: 'An allow carries no message.' }).exactOptional(),
      }),
      z.strictObject({
        allow: z.literal(false),
        remember: z.never({ error: 'A denial cannot be remembered.' }).exactOptional(),
        message: MESSAGE.exactOptional(),
      }),
    ]),
  ),
  question: z.preprocess(
    withoutUndefinedFields,
    z.strictObject({ answers: z.array(QUESTION_ENTRY) }),
  ),
  plan: z.preprocess(
    withoutUndefinedFields,
    z.discriminatedUnion('approve', [
      z.strictObject({
        approve: z.literal(true),
        mode: z.string().min(1).exactOptional(),
        message: z.never({ error: 'An approval carries no message.' }).exactOptional(),
      }),
      z.strictObject({
        approve: z.literal(false),
        mode: z.never({ error: 'A rejection goes on in no mode.' }).exactOptional(),
        message: MESSAGE.exactOptional(),
      }),
    ]),
  ),
  input: z.preprocess(
    withoutUndefinedFields,
    z.discriminatedUnion('action', [
      z.strictObject({ action: z.literal('accept'), values: VALUES.exactOptional() }),
      z.strictObject({
        action: z.literal('decline'),
        values: z.never({ error: 'A decline carries no values.' }).exactOptional(),
      }),
      z.strictObject({
        action: z.literal('cancel'),
        values: z.never({ error: 'A cancel carries no values.' }).exactOptional(),
      }),
    ]),
  ) as z.ZodType<AskAnswer>,
};

/**
 * The field each kind's answer cannot do without: an answer that lacks its
 * ask's and has another kind's was meant for another ask, and is refused
 * by that field alone.
 */
const OWN_FIELD: { readonly [Kind in Ask['kind']]: string } = {
  permission: 'allow',
  question: 'answers',
  plan: 'approve',
  input: 'action',
};

/** An answer checked against its ask: the answer it fits as, or each way it does not fit. */
export type AnswerCheck = { readonly answer: AskAnswer } | { readonly issues: readonly Issue[] };

/**
 * Checks an answer the app gave against its ask: first the shape its ask's
 * kind takes, then, once it has that shape, the ask's content (a question's
 * answers one per question, each choice one of that question's options; an
 * input request's values those its form takes).
 *
 * @param ask - The ask answered.
 * @param answer - The answer as given: any value, a parsed body among them.
 * @returns The answer, when it fits, its fields given as `undefined` left
 * out; else its issues, each with a path and a message: those of its shape
 * alone when it has not the shape.
 */
export function checkAnswer(ask: Ask, answer: unknown): AnswerCheck {
  const foreign = foreignFieldIssue(ask.kind, answer);
  if (foreign !== undefined) return { issues: [foreign] };
  const parsed = ANSWER_SHAPES[ask.kind].safeParse(answer);
  if (!parsed.success) return { issues: issuesOf(parsed.error.issues) };
  const issues = contentIssues(ask, parsed.data);
  return issues.length === 0 ? { answer: parsed.data } : { issues };
}

/** How an answer of the right shape does not fit its ask's content: a question's or an input request's. */
function contentIssues(ask: Ask, answer: AskAnswer): Issue[] {
  if (ask.kind === 'question') return questionIssues(ask, answer as QuestionAnswer);
  if (ask.kind === 'input') return inputIssues(ask, answer as InputAnswer);
  return [];
}

/**
 * How an input request's accept does not fit it: values given to a URL, or
 * none to a form, or values that do not fit the form.
 */
function inputIssues({ form }: InputAsk, answer: InputAnswer): Issue[] {
  if (answer.action !== 'accept') return [];
  if (form === undefined) {
    return answer.values === undefined
      ? []
      : [{ path: ['values'], message: 'A URL request takes no values.' }];
  }
  if (answer.values === undefined) {
    return [{ path: ['values'], message: "A form's accept takes its values." }];
  }
  return formIssues(form, answer.values);
}

/** The issue of an answer meant for another kind of ask, if it is one. */
function foreignFieldIssue(kind: Ask['kind'], answer: unknown): Issue | undefined {
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) return undefined;
  if (OWN_FIELD[kind] in answer) return undefined;
  const foreign = Object.values(OWN_FIELD).find((field) => field in answer);
  if (foreign === undefined) return undefined;
  return {
    path: [],
    message: `The answer to a ${kind} takes ${OWN_FIELD[kind]}, not ${foreign}, which answers another kind of ask.`,
  };
}

/**
 * How a question's answer, of the right shape, does not fit the questions:
 * the count of its entries, then each entry's choices — a label that is
 * none of that question's options, one given twice, or several for a
 * question of one choice.
 */
function questionIssues({ questions }: QuestionAsk, { answers }: QuestionAnswer): Issue[] {
  if (answers.length !== questions.length) {
    return [
      {
        path: ['answers'],
        message: `Expected ${questions.length} answers, one per question, in their order; got ${answers.length}.`,
      },
    ];
  }
  return answers.flatMap((entry, index) => {
    const question = questions[index];
    if (!('choices' in entry) || question === undefined) return [];
    return choiceIssues(entry.choices, question, ['answers', index, 'choices']);
  });
}

function choiceIssues(
  choices: readonly string[],
  { text, options, multiple }: QuestionAsk['questions'][number],
  path: readonly (string | number)[],
): Issue[] {
  const labels = new Set(options.map(({ label }) => label));
  const issues = choices.flatMap((choice, at): Issue[] => {
    if (!labels.has(choice)) {
      return [
        {
          path: [...path, at],
          message: `${JSON.stringify(choice)} is none of the options of ${JSON.stringify(text)}.`,
        },
      ];
    }
    if (choices.indexOf(choice) !== at) {
      return [{ path: [...path, at], message: `${JSON.stringify(choice)} is chosen twice.` }];
    }
    return [];
  });
  if (issues.length > 0 || multiple || choices.length === 1) return issues;
  return [{ path, message: `${JSON.stringify(text)} takes one choice, not ${choices.length}.` }];
}
