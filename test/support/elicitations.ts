import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The contract suite's MCP server that elicits (`elicit-server.mjs`), as a
 * run gives it to the agent, and what it logged. Its log is a file of the
 * run's root, one JSON object a line, each message in or out.
 */

/** The server's program. */
export const ELICIT_SERVER = fileURLToPath(new URL('elicit-server.mjs', import.meta.url));

/** The name the server is given among the person's MCP servers. */
export const ELICIT = 'elicit';

/** Where a run's server writes its log. */
export function elicitLogOf(root: string): string {
  return join(root, 'mcp.jsonl');
}

/**
 * The person's MCP servers of a run: the server that elicits, run by this
 * Node, logging in the run's root.
 *
 * @param root - The run's temporary root.
 */
export function elicitServerOf(root: string): Readonly<Record<string, object>> {
  return { [ELICIT]: elicitServerSpec(root) };
}

/** One MCP server's entry for the elicitation server: a program, as the guard's rule takes it. */
export function elicitServerSpec(root: string, program = ELICIT_SERVER): object {
  return { type: 'stdio', command: process.execPath, args: [program, elicitLogOf(root)] };
}

/** One message the server logged. */
export interface LoggedMessage {
  readonly dir: 'in' | 'out';
  readonly message?: Record<string, unknown>;
}

/** What the server logged so far; nothing before it started. */
export function elicitLog(root: string): LoggedMessage[] {
  const file = elicitLogOf(root);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as LoggedMessage);
}

/** Whether the agent listed the server's tools: it is ready to be called. */
export function serverListed(root: string): boolean {
  return elicitLog(root).some((entry) => entry.message?.method === 'tools/list');
}

/** The answers the server got to its elicitations, in order: each `{ action, content? }`. */
export function elicitAnswers(root: string): unknown[] {
  return elicitLog(root)
    .filter(
      (entry) =>
        entry.dir === 'in' &&
        entry.message?.method === undefined &&
        String(entry.message?.id ?? '').startsWith('el-'),
    )
    .map((entry) => entry.message?.result ?? entry.message?.error);
}

/** The cancellations the agent sent the server for its calls. */
export function callsCancelled(root: string): number {
  return elicitLog(root).filter(
    (entry) => entry.dir === 'in' && entry.message?.method === 'notifications/cancelled',
  ).length;
}

/** Tells the server's `choose_roof_given_up` to give up on its elicitation. */
export function giveUp(root: string): void {
  writeFileSync(`${elicitLogOf(root)}.give-up`, '');
}

/** The hook's reply that answers an elicitation: accept (with content), decline or cancel. */
export function elicitationReply(action: 'accept' | 'decline' | 'cancel', content?: object) {
  return {
    hookSpecificOutput: {
      hookEventName: 'Elicitation',
      action,
      ...(content === undefined ? {} : { content }),
    },
  };
}

/** How a plugin's `.mcp.json` names the plugin's folder: a variable the agent expands. */
// biome-ignore lint/suspicious/noTemplateCurlyInString: the agent's own variable, not a template.
export const PLUGIN_ROOT = '${CLAUDE_PLUGIN_ROOT}';

/** What the agent's terminal shows of a form an MCP server asks. */
export const FORM_SHOWN = 'requests your input';

/** What the agent's terminal shows of a URL an MCP server asks to open. */
export const URL_SHOWN = 'wants to open a URL';

/** What the agent's terminal shows while the `Elicitation` hook holds. */
export const HOOK_RUNNING = 'running Elicitation hook';
