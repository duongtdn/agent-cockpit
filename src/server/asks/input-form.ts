import type { InputField, InputForm } from '../../shared/ask.js';
import type { Issue } from '../../shared/cockpit-error.js';
import { lengthOverPromptBound, MAX_PROMPT_LENGTH } from '../prompt-length.js';

/**
 * MCP's flat forms, as an MCP server asks a person to fill one through the
 * agent (an elicitation): reading the server's JSON Schema into the form
 * the app is given, and checking an app's values against it. Any driver
 * whose agent speaks MCP reads its forms here, so that what the cockpit
 * offers and what it checks are one knowledge.
 *
 * @packageDocumentation
 */

/** The keywords every field may carry beside its shape's. */
const LABELS = ['title', 'description', 'default'] as const;

/** Each field shape's own keywords, beside {@link LABELS}. */
const SHAPE_KEYWORDS = {
  text: ['type', 'minLength', 'maxLength', 'format'],
  number: ['type', 'minimum', 'maximum'],
  yesNo: ['type'],
  choiceByEnum: ['type', 'enum', 'enumNames'],
  choiceByOneOf: ['type', 'oneOf'],
  choices: ['type', 'items', 'minItems', 'maxItems'],
} as const;

type Shape = keyof typeof SHAPE_KEYWORDS;

/** The formats a text field may name. */
const FORMATS: readonly string[] = ['email', 'uri', 'date', 'date-time'];

/**
 * Reads an MCP server's form request (`requested_schema`): an object of
 * flat fields, each one of MCP's shapes with only its keywords, each
 * keyword of its type. The form read holds exactly what the cockpit checks
 * values against: a top level's other keys are left out; a field's unknown
 * keyword makes the whole form unreadable, so that no value passes
 * unchecked.
 *
 * @param schema - The schema as the agent gave it.
 * @returns The form, a value of its own, its fields in the server's order;
 * `undefined` when it is not a form the cockpit can check.
 */
export function readInputForm(schema: unknown): InputForm | undefined {
  if (!isRecord(schema) || schema.type !== 'object' || !isRecord(schema.properties)) {
    return undefined;
  }
  const names = Object.keys(schema.properties);
  const fields: [string, InputField][] = [];
  for (const name of names) {
    const field = readField(schema.properties[name]);
    if (field === undefined) return undefined;
    fields.push([name, field]);
  }
  // Each name an own field, `__proto__` among them: an assignment would set the object's prototype.
  const properties = Object.fromEntries(fields);
  const { required } = schema;
  if (required === undefined) return { type: 'object', properties };
  if (!isDistinctTexts(required) || !required.every((name) => names.includes(name))) {
    return undefined;
  }
  return { type: 'object', properties, required: [...required] };
}

function readField(field: unknown): InputField | undefined {
  if (!isRecord(field)) return undefined;
  const shape = shapeOf(field);
  if (shape === undefined) return undefined;
  const allowed: readonly string[] = [...SHAPE_KEYWORDS[shape], ...LABELS];
  if (Object.keys(field).some((keyword) => !allowed.includes(keyword))) return undefined;
  if (!labelsFit(field, shape) || !keywordsFit(field, shape)) return undefined;
  return structuredClone(field) as unknown as InputField;
}

/** The shape a field claims by its type and the keyword that tells its kind. */
function shapeOf(field: Record<string, unknown>): Shape | undefined {
  switch (field.type) {
    case 'string':
      if ('enum' in field) return 'choiceByEnum';
      return 'oneOf' in field ? 'choiceByOneOf' : 'text';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'yesNo';
    case 'array':
      return 'choices';
    default:
      return undefined;
  }
}

function labelsFit(field: Record<string, unknown>, shape: Shape): boolean {
  const { title, description } = field;
  if (title !== undefined && typeof title !== 'string') return false;
  if (description !== undefined && typeof description !== 'string') return false;
  return field.default === undefined || defaultFits(field.default, shape);
}

function defaultFits(value: unknown, shape: Shape): boolean {
  switch (shape) {
    case 'number':
      return isFiniteNumber(value);
    case 'yesNo':
      return typeof value === 'boolean';
    case 'choices':
      return Array.isArray(value) && value.every((item) => typeof item === 'string');
    default:
      return typeof value === 'string';
  }
}

function keywordsFit(field: Record<string, unknown>, shape: Shape): boolean {
  switch (shape) {
    case 'text':
      return (
        isOptional(field.minLength, isCount) &&
        isOptional(field.maxLength, isCount) &&
        (field.format === undefined || FORMATS.includes(field.format as string))
      );
    case 'number':
      return (
        isOptional(field.minimum, isFiniteNumber) &&
        isOptional(field.maximum, isFiniteNumber) &&
        !((field.minimum as number) > (field.maximum as number))
      );
    case 'yesNo':
      return true;
    case 'choiceByEnum':
      return (
        isDistinctTexts(field.enum) &&
        field.enum.length > 0 &&
        isOptional(
          field.enumNames,
          (names) =>
            Array.isArray(names) &&
            names.length === (field.enum as unknown[]).length &&
            names.every((name) => typeof name === 'string'),
        )
      );
    case 'choiceByOneOf':
      return isTitledChoices(field.oneOf);
    case 'choices':
      return (
        itemsFit(field.items) &&
        isOptional(field.minItems, isCount) &&
        isOptional(field.maxItems, isCount)
      );
  }
}

/** The choices of several: a list of texts by `enum`, or of titled values by `anyOf`. */
function itemsFit(items: unknown): boolean {
  if (!isRecord(items)) return false;
  const keys = Object.keys(items).sort().join();
  if (keys === 'enum,type') {
    return items.type === 'string' && isDistinctTexts(items.enum) && items.enum.length > 0;
  }
  return keys === 'anyOf' && isTitledChoices(items.anyOf);
}

/** A non-empty list of `{ const, title }`, both texts, each `const` once. */
function isTitledChoices(entries: unknown): boolean {
  if (!Array.isArray(entries) || entries.length === 0) return false;
  const fit = entries.every(
    (entry) =>
      isRecord(entry) &&
      Object.keys(entry).sort().join() === 'const,title' &&
      typeof entry.const === 'string' &&
      typeof entry.title === 'string',
  );
  return fit && isDistinctTexts(entries.map((entry: { const: unknown }) => entry.const));
}

/**
 * Checks an accept's values against its form: every required field
 * given, no field the form does not have, each value of its field's type,
 * within its bounds (a text's in code points, and at most the cockpit's
 * bound on a free text whatever the form allows), one of its choices
 * (several each once, their count within bounds), of its format. Nothing
 * is filled from a field's `default`.
 *
 * @param form - The form, as {@link readInputForm} read it.
 * @param values - The values given, an object.
 * @returns One issue per field that does not fit, in the form's order
 * (inside a list of choices, at the item), then one per field the form
 * does not have; none when the values fit.
 */
export function formIssues(form: InputForm, values: Readonly<Record<string, unknown>>): Issue[] {
  const required = new Set(form.required ?? []);
  const issues = Object.entries(form.properties).flatMap(([name, field]): Issue[] => {
    // Only the values' own fields: an inherited one (`constructor`) is no value given.
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    if (value !== undefined) return fieldIssues(field, value, ['values', name]);
    return required.has(name) ? [{ path: ['values', name], message: 'A required field.' }] : [];
  });
  const strangers = Object.keys(values).filter((name) => !Object.hasOwn(form.properties, name));
  return [
    ...issues,
    ...strangers.map((name) => ({
      path: ['values', name],
      message: `${JSON.stringify(name)} is no field of the form.`,
    })),
  ];
}

type Path = readonly (string | number)[];

function fieldIssues(field: InputField, value: unknown, path: Path): Issue[] {
  if ('enum' in field || 'oneOf' in field) return issueAt(path, choiceProblem(field, value));
  switch (field.type) {
    case 'string':
      return issueAt(path, textProblem(field, value));
    case 'number':
    case 'integer':
      return issueAt(path, numberProblem(field, value));
    case 'boolean':
      return issueAt(path, typeof value === 'boolean' ? undefined : 'Expected true or false.');
    case 'array':
      return choicesIssues(field, value, path);
  }
}

function issueAt(path: Path, message: string | undefined): Issue[] {
  return message === undefined ? [] : [{ path, message }];
}

/** A field of one choice, or of several. */
type ChoiceField = Extract<InputField, { enum: unknown } | { oneOf: unknown } | { items: unknown }>;

/** The values of a field of one choice, or of several. */
function offeredOf(field: ChoiceField): readonly string[] {
  if ('enum' in field) return field.enum;
  if ('oneOf' in field) return field.oneOf.map((entry) => entry.const);
  const { items } = field;
  return 'enum' in items ? items.enum : items.anyOf.map((entry) => entry.const);
}

function choiceProblem(field: ChoiceField, value: unknown): string | undefined {
  const offered = offeredOf(field);
  if (typeof value === 'string' && offered.includes(value)) return undefined;
  return `Expected one of ${offered.map((each) => JSON.stringify(each)).join(', ')}.`;
}

function textProblem(
  field: Extract<InputField, { type: 'string' }>,
  value: unknown,
): string | undefined {
  if (typeof value !== 'string') return 'Expected a text.';
  if (lengthOverPromptBound(value) !== undefined) {
    return `Expected at most ${MAX_PROMPT_LENGTH} characters.`;
  }
  const length = [...value].length;
  const { minLength, maxLength } = field as { minLength?: number; maxLength?: number };
  if (minLength !== undefined && length < minLength) {
    return `Expected at least ${minLength} characters.`;
  }
  if (maxLength !== undefined && length > maxLength) {
    return `Expected at most ${maxLength} characters.`;
  }
  const { format } = field as { format?: string };
  if (format === undefined || FORMAT_CHECKS[format]?.(value)) return undefined;
  return `Expected a ${format}.`;
}

function numberProblem(
  field: Extract<InputField, { type: 'number' | 'integer' }>,
  value: unknown,
): string | undefined {
  if (!isFiniteNumber(value)) return 'Expected a finite number.';
  if (field.type === 'integer' && !Number.isInteger(value)) return 'Expected a whole number.';
  if (field.minimum !== undefined && value < field.minimum) {
    return `Expected at least ${field.minimum}.`;
  }
  if (field.maximum !== undefined && value > field.maximum) {
    return `Expected at most ${field.maximum}.`;
  }
  return undefined;
}

function choicesIssues(
  field: Extract<InputField, { type: 'array' }>,
  value: unknown,
  path: Path,
): Issue[] {
  if (!Array.isArray(value)) return [{ path, message: 'Expected a list of choices.' }];
  const offered = offeredOf(field);
  const itemIssues = value.flatMap((item, at): Issue[] => {
    if (typeof item !== 'string' || !offered.includes(item)) {
      return [{ path: [...path, at], message: `${JSON.stringify(item)} is not offered.` }];
    }
    if (value.indexOf(item) !== at) {
      return [{ path: [...path, at], message: `${JSON.stringify(item)} is chosen twice.` }];
    }
    return [];
  });
  if (itemIssues.length > 0) return itemIssues;
  const { minItems, maxItems } = field;
  if (minItems !== undefined && value.length < minItems) {
    return [{ path, message: `Expected at least ${minItems} choices.` }];
  }
  if (maxItems !== undefined && value.length > maxItems) {
    return [{ path, message: `Expected at most ${maxItems} choices.` }];
  }
  return [];
}

/** A text of a format: an email, an absolute URI, a real day, a time with its zone. */
const FORMAT_CHECKS: Readonly<Record<string, (value: string) => boolean>> = {
  email: (value) => /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/u.test(value),
  uri: isAbsoluteUri,
  date: (value) => {
    const day = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
    return day !== null && isRealDay(day[1], day[2], day[3]);
  },
  'date-time': (value) => {
    const at =
      /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/iu.exec(
        value,
      );
    if (at === null || !isRealDay(at[1], at[2], at[3])) return false;
    const [hour, minute, second] = [at[4], at[5], at[6]].map(Number) as [number, number, number];
    const zoneFits = at[9] === undefined || (Number(at[9]) <= 23 && Number(at[10]) <= 59);
    return hour <= 23 && minute <= 59 && second <= 60 && zoneFits;
  },
};

function isAbsoluteUri(value: string): boolean {
  try {
    return new URL(value).protocol !== '';
  } catch {
    return false;
  }
}

function isRealDay(year?: string, month?: string, day?: string): boolean {
  // Set by its parts: `Date.UTC` would read the years 0 to 99 as 1900 to 1999.
  const date = new Date(0);
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  return (
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day)
  );
}

function isOptional(value: unknown, fits: (value: unknown) => boolean): boolean {
  return value === undefined || fits(value);
}

/** A bound of a count: a whole number, not below zero. */
function isCount(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) >= 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isDistinctTexts(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === 'string') &&
    new Set(value).size === value.length
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
