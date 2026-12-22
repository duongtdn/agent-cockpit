import type { Issue } from '../shared/cockpit-error.js';

/** The result of a `tools/call`, as the agent's model reads it: one text, an error or not. */
export interface ToolResult {
  readonly content: readonly [{ readonly type: 'text'; readonly text: string }];
  readonly isError?: true;
}

/**
 * A call's result: one text.
 *
 * @param text - What the model reads.
 */
export function textResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }] };
}

/**
 * A tool error: a refusal the model reads as written, and can act on in its
 * turn.
 *
 * @param text - What the model reads: why, and what to do next.
 */
export function toolError(text: string): ToolResult {
  return { isError: true, content: [{ type: 'text', text }] };
}

/**
 * The tool error for an input that does not fit: one line per issue, its
 * path as the model wrote the field.
 *
 * @param issues - Each way the input does not fit, each path from the call's arguments.
 */
export function misfitError(issues: readonly Issue[]): ToolResult {
  const lines = issues.map(
    ({ path, message }) => `- ${path.length === 0 ? 'input' : path.join('.')}: ${message}`,
  );
  return toolError(['The input does not fit:', ...lines].join('\n'));
}
