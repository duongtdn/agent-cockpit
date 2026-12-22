import { z } from 'zod';
import type { Channel } from '../channel/index.js';
import { FAIL_ASSIGNMENT, NEXT_ASSIGNMENT, resultToolOf } from '../shared/channel-shape.js';
import { CockpitError, type Issue } from '../shared/cockpit-error.js';
import {
  FAILING_TOOL_DESCRIPTION,
  LOOP_INSTRUCTIONS,
  resultToolDescription,
  waitingToolDescription,
} from './loop-tools.js';

/** A tool as the agent sees it in its tool list: a message's, or one of the assignment loop's. */
export interface Tool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: { readonly readOnlyHint: true };
}

/** The narrowest common form of tool names among agents' tool lists. */
const MESSAGE_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** An assignment's name: short enough that its result tool's name is a tool name too. */
const ASSIGNMENT_NAME_MAX = 64 - resultToolOf('').length;

const READ_ONLY = { readOnlyHint: true } as const;

/** The JSON Schema options of every tool: the input a schema takes, and a refusal of what JSON Schema cannot say. */
const AS_TOOL_INPUT = { io: 'input', unrepresentable: 'throw' } as const;

/** A declaration as the runtime serves it. */
export interface CheckedDeclaration {
  readonly channel: Channel;
  /**
   * Its tools, in the order listed: each notice and request in the
   * declaration's key order, then, when it holds an assignment, the tool to
   * wait on, each assignment's result tool in key order, and the tool that
   * says one cannot be done.
   */
  readonly tools: readonly Tool[];
  /** What `initialize` tells the agent of the assignment loop; none for a declaration with no assignment. */
  readonly instructions?: string;
}

/**
 * Checks a declaration as the runtime is created, and gives the tools it is
 * served as: each read-only, its input schema as zod's JSON Schema export
 * describes the input it takes.
 *
 * @param declaration - What the app gave, unchecked.
 * @returns The declaration, checked, its tools, and the loop's instructions when it holds an assignment.
 * @throws `CockpitError` `invalid-options` with every issue found, each path
 * starting at the message's name.
 */
export function checkedDeclaration(declaration: unknown): CheckedDeclaration {
  const { issues, tools, instructions } = examined(declaration);
  if (issues.length > 0) throw refused(issues);
  return {
    channel: declaration as Channel,
    tools,
    ...(instructions === undefined ? {} : { instructions }),
  };
}

/**
 * Gives every issue of a declaration, as {@link checkedDeclaration} would
 * refuse it, without throwing: the core collects them with the other
 * options' issues into one error.
 *
 * @param declaration - What the app gave, unchecked.
 * @returns Each issue, each path starting at the message's name; none for a declaration that fits.
 */
export function declarationIssues(declaration: unknown): Issue[] {
  return examined(declaration).issues;
}

/** What the check found of one message: its issues, and the tool it is served as when it has none. */
interface Examined {
  readonly issues: Issue[];
  /** A notice's or a request's own tool. */
  readonly tool?: Tool;
  /** An assignment's result tool. */
  readonly resultTool?: Tool;
}

/** A declaration's issues, and its tools when it has none. */
function examined(declaration: unknown): { issues: Issue[]; tools: Tool[]; instructions?: string } {
  if (typeof declaration !== 'object' || declaration === null) {
    return {
      issues: [{ path: [], message: 'The channel must be an object of its messages.' }],
      tools: [],
    };
  }
  const entries = Object.entries(declaration);
  if (entries.length === 0) {
    return {
      issues: [{ path: [], message: 'The channel must declare one message or more.' }],
      tools: [],
    };
  }
  // By the kind alone: an assignment with an issue of its own still reserves its result tool's name.
  const assignments = entries.filter(([, message]) => kindOf(message) === 'assignment');
  const reserved = reservedNames(assignments.map(([name]) => name));
  const found = entries.map(([name, message]): Examined => {
    const { issues, ...tools } = messageIssues(name, message);
    const taken = reserved.get(name);
    return {
      issues: taken === undefined ? issues : [...issues, { path: [name], message: taken }],
      ...tools,
    };
  });
  const issues = found.flatMap((each) => each.issues);
  if (issues.length > 0) return { issues, tools: [] };
  const tools = found.flatMap(({ tool }) => (tool === undefined ? [] : [tool]));
  if (assignments.length === 0) return { issues, tools };
  return {
    issues,
    tools: [
      ...tools,
      waitingTool(assignments.map(([name]) => name)),
      ...found.flatMap(({ resultTool }) => (resultTool === undefined ? [] : [resultTool])),
      FAILING_TOOL,
    ],
    instructions: LOOP_INSTRUCTIONS,
  };
}

/** The names a declaration with these assignments cannot give a message, each with why. */
function reservedNames(assignments: readonly string[]): Map<string, string> {
  if (assignments.length === 0) return new Map();
  return new Map([
    [
      NEXT_ASSIGNMENT,
      `${NEXT_ASSIGNMENT} is the tool an agent waits for an assignment on: a declaration with an assignment cannot name a message so.`,
    ],
    [
      FAIL_ASSIGNMENT,
      `${FAIL_ASSIGNMENT} is the tool an agent says an assignment cannot be done with: a declaration with an assignment cannot name a message so.`,
    ],
    ...assignments.map((name): [string, string] => [
      resultToolOf(name),
      `${resultToolOf(name)} is the tool that returns the assignment ${JSON.stringify(name)}: rename one of the two.`,
    ]),
  ]);
}

function kindOf(message: unknown): unknown {
  return (message as { kind?: unknown } | null | undefined)?.kind;
}

function messageIssues(name: string, message: unknown): Examined {
  if (!MESSAGE_NAME.test(name)) {
    return {
      issues: [{ path: [name], message: 'A message name is 1 to 64 letters, digits, _ or -.' }],
    };
  }
  const { kind, description, input, output } = (message ?? {}) as Record<string, unknown>;
  if (kind !== 'notice' && kind !== 'request' && kind !== 'assignment') {
    return {
      issues: [
        { path: [name], message: 'A message is built by notice(), request() or assignment().' },
      ],
    };
  }
  const issues: Issue[] = [];
  if (kind === 'assignment' && name.length > ASSIGNMENT_NAME_MAX) {
    issues.push({
      path: [name],
      message: `An assignment's name is 1 to ${ASSIGNMENT_NAME_MAX} letters, digits, _ or -: its tool is ${resultToolOf('<name>')}.`,
    });
  }
  const described = typeof description === 'string' && description !== '';
  if (!described) {
    issues.push({ path: [name, 'description'], message: 'A description is a non-empty string.' });
  }
  const schemas = schemaIssues(name, kind, input, output);
  issues.push(...schemas.issues);
  if (issues.length > 0 || !described || schemas.inputSchema === undefined) return { issues };
  if (kind === 'assignment') {
    return { issues, resultTool: resultTool(name, description, schemas.inputSchema) };
  }
  return {
    issues,
    tool: { name, description, inputSchema: schemas.inputSchema, annotations: READ_ONLY },
  };
}

/**
 * The issues of a message's schemas, and the input schema of its tool when
 * it has none: a notice's or a request's own input, an assignment's result
 * tool's.
 */
function schemaIssues(
  name: string,
  kind: 'notice' | 'request' | 'assignment',
  input: unknown,
  output: unknown,
): { issues: Issue[]; inputSchema?: Record<string, unknown> } {
  if (kind === 'assignment') {
    const issues: Issue[] = [];
    // What the app sends, checked when it is handed: no tool takes it, so any schema does.
    if (!isSchema(input)) {
      issues.push({ path: [name, 'input'], message: "An assignment's input is a zod schema." });
    }
    const described = describedResult(output);
    if ('issue' in described) issues.push({ path: [name, 'output'], message: described.issue });
    return 'issue' in described ? { issues } : { issues, inputSchema: described.inputSchema };
  }
  const issues: Issue[] = [];
  const described = describedInput(input);
  if ('issue' in described) issues.push({ path: [name, 'input'], message: described.issue });
  if (kind === 'request' && !isSchema(output)) {
    issues.push({ path: [name, 'output'], message: "A request's output is a zod schema." });
  }
  return 'issue' in described ? { issues } : { issues, inputSchema: described.inputSchema };
}

/** The input as JSON Schema, or why it cannot be a tool's input. */
function describedInput(
  input: unknown,
): { inputSchema: Record<string, unknown> } | { issue: string } {
  // The schema's own kind, not `instanceof`: the app's zod may be another
  // copy of the library than the cockpit's.
  const kind: unknown = (input as { def?: { type?: unknown } } | undefined)?.def?.type;
  if (kind !== 'object' || !isSchema(input)) return { issue: 'An input is a zod object schema.' };
  try {
    return { inputSchema: z.toJSONSchema(input as z.ZodType, AS_TOOL_INPUT) };
  } catch (error) {
    return { issue: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The input of an assignment's result tool as JSON Schema, or why its output
 * cannot be one: the assignment's id, and the result nested under `result`,
 * so that the app's schema checks it as declared, whatever its shape, and no
 * field of the app's meets the id.
 */
function describedResult(
  output: unknown,
): { inputSchema: Record<string, unknown> } | { issue: string } {
  if (!isSchema(output)) return { issue: "An assignment's output is a zod schema." };
  try {
    // Described as one schema, so that what the output's own description
    // refers to (a recursive type's definitions) is found from the tool's root.
    const wrapper = z.object({ assignment: z.string(), result: output as z.ZodType });
    const {
      $schema: _dialect,
      required: _required,
      ...described
    } = z.toJSONSchema(wrapper, AS_TOOL_INPUT);
    // Both required, even where the output takes `undefined`: the model always says what it returns.
    return { inputSchema: { ...described, required: ['assignment', 'result'] } };
  } catch (error) {
    return { issue: error instanceof Error ? error.message : String(error) };
  }
}

function waitingTool(kinds: readonly string[]): Tool {
  return {
    name: NEXT_ASSIGNMENT,
    description: waitingToolDescription(kinds),
    inputSchema: { type: 'object', properties: {} },
    annotations: READ_ONLY,
  };
}

function resultTool(kind: string, description: string, inputSchema: Tool['inputSchema']): Tool {
  return {
    name: resultToolOf(kind),
    description: resultToolDescription(kind, description),
    inputSchema,
    annotations: READ_ONLY,
  };
}

const FAILING_TOOL: Tool = {
  name: FAIL_ASSIGNMENT,
  description: FAILING_TOOL_DESCRIPTION,
  inputSchema: {
    type: 'object',
    properties: { assignment: { type: 'string' }, reason: { type: 'string', minLength: 1 } },
    required: ['assignment', 'reason'],
  },
  annotations: READ_ONLY,
};

/** Whether a value is a schema the runtime can check a value with. */
function isSchema(value: unknown): boolean {
  return typeof (value as { safeParseAsync?: unknown } | undefined)?.safeParseAsync === 'function';
}

function refused(issues: Issue[]): CockpitError<'invalid-options'> {
  return new CockpitError('invalid-options', 'The channel declaration does not fit.', { issues });
}
