import { z } from 'zod';
import type { Channel, ChannelMessage } from '../channel/index.js';
import { CockpitError, type Issue } from '../shared/cockpit-error.js';

/** A message as the agent sees it in its tool list. */
export interface Tool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: { readonly readOnlyHint: true };
}

/** The narrowest common form of tool names among agents' tool lists. */
const MESSAGE_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Checks a declaration as the runtime is created, and gives the tools it is
 * served as: each message in the declaration's key order, read-only, its
 * input schema as zod's JSON Schema export describes the input it takes.
 *
 * @param declaration - What the app gave, unchecked.
 * @returns The declaration, checked, and its tools.
 * @throws `CockpitError` `invalid-options` with every issue found, each path
 * starting at the message's name.
 */
export function checkedDeclaration(declaration: unknown): {
  readonly channel: Channel;
  readonly tools: readonly Tool[];
} {
  if (typeof declaration !== 'object' || declaration === null) {
    throw refused([{ path: [], message: 'The channel must be an object of its messages.' }]);
  }
  const entries = Object.entries(declaration);
  if (entries.length === 0) {
    throw refused([{ path: [], message: 'The channel must declare one message or more.' }]);
  }
  const issues: Issue[] = [];
  const tools: Tool[] = [];
  for (const [name, message] of entries) {
    const found = messageIssues(name, message);
    if (found.issues.length > 0) issues.push(...found.issues);
    else if (found.inputSchema !== undefined) {
      tools.push({
        name,
        description: (message as ChannelMessage).description,
        inputSchema: found.inputSchema,
        annotations: { readOnlyHint: true },
      });
    }
  }
  if (issues.length > 0) throw refused(issues);
  return { channel: declaration as Channel, tools };
}

function messageIssues(
  name: string,
  message: unknown,
): { issues: Issue[]; inputSchema?: Record<string, unknown> } {
  if (!MESSAGE_NAME.test(name)) {
    return {
      issues: [{ path: [name], message: 'A message name is 1 to 64 letters, digits, _ or -.' }],
    };
  }
  const { kind, description, input, output } = (message ?? {}) as Record<string, unknown>;
  if (kind !== 'notice' && kind !== 'request') {
    return { issues: [{ path: [name], message: 'A message is built by notice() or request().' }] };
  }
  const issues: Issue[] = [];
  if (typeof description !== 'string' || description === '') {
    issues.push({ path: [name, 'description'], message: 'A description is a non-empty string.' });
  }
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
    return {
      inputSchema: z.toJSONSchema(input as z.ZodType, { io: 'input', unrepresentable: 'throw' }),
    };
  } catch (error) {
    return { issue: error instanceof Error ? error.message : String(error) };
  }
}

/** Whether a value is a schema the runtime can check a value with. */
function isSchema(value: unknown): boolean {
  return typeof (value as { safeParseAsync?: unknown } | undefined)?.safeParseAsync === 'function';
}

function refused(issues: Issue[]): CockpitError<'invalid-options'> {
  return new CockpitError('invalid-options', 'The channel declaration does not fit.', { issues });
}
