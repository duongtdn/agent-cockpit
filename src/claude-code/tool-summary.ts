/** The longest summary, in characters (code points), the ellipsis of a cut one among them. */
const SUMMARY_LENGTH = 200;

/** What marks a summary cut. */
const CUT = '…';

/** The field of each tool's input that says what it acts on, read when the call has no description. */
const FIELD_OF_TOOL: Readonly<Record<string, string>> = {
  Bash: 'command',
  Read: 'file_path',
  Write: 'file_path',
  Edit: 'file_path',
  NotebookEdit: 'file_path',
  Glob: 'pattern',
  Grep: 'pattern',
  WebFetch: 'url',
  WebSearch: 'query',
  Skill: 'skill',
};

/**
 * One line on what a call does, for its activity: the description the
 * agent gave the call, or else the field that says what the tool acts on;
 * its first line, cut to 200 characters. Empty when neither is a text:
 * an input is never dumped whole (an MCP tool's can be large).
 *
 * @param tool - The tool's name, as the agent calls it.
 * @param input - The call's input, as the agent gave it.
 */
export function toolSummary(tool: string, input: Readonly<Record<string, unknown>>): string {
  const field = FIELD_OF_TOOL[tool];
  const said =
    textOf(input.description) ?? (field === undefined ? undefined : textOf(input[field]));
  const [line = ''] = (said ?? '').split('\n');
  const characters = [...line];
  return characters.length <= SUMMARY_LENGTH
    ? line
    : `${characters.slice(0, SUMMARY_LENGTH - 1).join('')}${CUT}`;
}

/** A value that is a text with something in it. */
function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}
