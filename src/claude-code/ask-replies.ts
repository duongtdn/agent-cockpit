import { isAbsolute, posix } from 'node:path';
import { holdsRuleSyntax } from '../server/confinement.js';
import type { AskContent, AskOfCall, JsonValue } from '../server/driver.js';
import type {
  Ask,
  AskAnswer,
  InputAnswer,
  PermissionAnswer,
  PlanAnswer,
  QuestionAnswer,
} from '../shared/ask.js';
import type { HeldRequest } from './ask-reading.js';

/**
 * How Claude Code is answered on a hook it holds for a person: the
 * decision in its reply, by the ask's kind; the session rule a permission's
 * "remember" adds; a question's answers and a plan's approval, which only
 * the agent's own input given back carries.
 *
 * @packageDocumentation
 */

/** A permission rule as the agent takes it in `addRules`: a tool, and what of it, or all of it. */
interface PermissionRule {
  readonly toolName: string;
  readonly ruleContent?: string;
}

/**
 * The tools on a file whose rule the agent honors, and the tool each rule
 * names: a `Write(...)` rule has no effect, while an `Edit` rule on a file
 * lets both `Write` and `Edit` of it run.
 */
const FILE_RULE_TOOLS: Readonly<Record<string, string>> = {
  Write: 'Edit',
  Edit: 'Edit',
  Read: 'Read',
};

/**
 * The agent's other tools that read or write files by path, whose rule's
 * spelling no contract row holds: a rule of the tool's name alone would
 * reach every file, whatever path the call named, or none (a `Glob` or a
 * `Grep` may leave out its `path`).
 */
const UNSPELLED_FILE_TOOLS: ReadonlySet<string> = new Set([
  'NotebookEdit',
  'NotebookRead',
  'MultiEdit',
  'Glob',
  'Grep',
  'LS',
]);

/**
 * The input fields by which a tool names a file or folder it works on: a
 * tool not known to work on files is taken as one when its input has one.
 */
const PATH_FIELDS = ['file_path', 'notebook_path', 'path', 'local_path'] as const;

/**
 * The reply that stops a turn holding a `PermissionRequest`: a deny that
 * interrupts, with no message, which the agent would show nowhere. The
 * agent closes the turn's other held hooks and writes one marker.
 */
export const INTERRUPT_REPLY = decisionReply({ behavior: 'deny', interrupt: true });

/**
 * The reply that closes an MCP server's input request with nobody's
 * answer: the server is told it was cancelled. An empty reply would let
 * the agent show the form, even for a call already gone.
 */
export const ELICITATION_CANCEL = elicitationReply({ action: 'cancel' });

/** An ask's content of one kind. */
type ContentOf<Kind extends Ask['kind']> = Extract<AskContent, { kind: Kind }>;

/**
 * Each kind's reply to the app's answer. The core checked the answer
 * against the ask, so that it is of the ask's kind; and the request held
 * is the one the driver noted for the ask.
 */
const REPLIES: {
  readonly [Kind in Ask['kind']]: (ask: AskOfCall, answer: AskAnswer) => JsonValue;
} = {
  permission: ({ content }, answer) =>
    permissionReply(content as ContentOf<'permission'>, answer as PermissionAnswer),
  question: ({ content, held }, answer) =>
    questionReply(content as ContentOf<'question'>, held as HeldRequest, answer as QuestionAnswer),
  plan: ({ held }, answer) => planReply(held as HeldRequest, answer as PlanAnswer),
  input: (_ask, answer) => inputReply(answer as InputAnswer),
};

/**
 * Gives the reply to a held hook that carries the app's answer, by the
 * ask's kind.
 *
 * @param ask - The ask, as the driver read it from the hook.
 * @param answer - The app's answer, already checked against the ask.
 * @returns The hook's reply body.
 */
export function answerReply(ask: AskOfCall, answer: AskAnswer): JsonValue {
  return REPLIES[ask.content.kind](ask, answer);
}

/**
 * A permission's reply: an `allow`, an `allow` adding one session rule
 * when the answer remembers, or a `deny`, with the answer's message when
 * it has one.
 *
 * "Remember" never adds a rule wider than the call the person saw: a
 * `Bash` call by its exact command, never a prefix, since a first word
 * may be a program that runs any other command; a
 * `Write` or `Edit` as an `Edit` rule on the file's absolute path, a
 * `Read` as a `Read` rule on it; any other tool by its name. A rule that
 * cannot be spelled exactly is not written: the call is allowed once.
 */
function permissionReply(content: ContentOf<'permission'>, answer: PermissionAnswer): JsonValue {
  if (!answer.allow) return denial(answer.message);
  const rule =
    answer.remember === 'session' ? rememberedRule(content.tool, content.input) : undefined;
  if (rule === undefined) return decisionReply({ behavior: 'allow' });
  return decisionReply({
    behavior: 'allow',
    updatedPermissions: [
      { type: 'addRules', rules: [{ ...rule }], behavior: 'allow', destination: 'session' },
    ],
  });
}

/**
 * A question's reply: the call allowed with the agent's input as it gave
 * it, its answers added, each question's by its text: the labels chosen
 * joined by ", ", in the app's order, or the free answer. An `allow` with
 * no input the agent ignores.
 */
function questionReply(
  { questions }: ContentOf<'question'>,
  held: HeldRequest,
  { answers }: QuestionAnswer,
): JsonValue {
  const byText = Object.fromEntries(
    questions.map(({ text }, index) => {
      const entry = answers[index];
      const answered =
        entry === undefined ? '' : 'text' in entry ? entry.text : entry.choices.join(', ');
      return [text, answered];
    }),
  );
  const updatedInput = { ...held.input, answers: byText } as JsonValue;
  if (held.hook === 'PreToolUse') {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput,
      },
    };
  }
  return decisionReply({ behavior: 'allow', updatedInput });
}

/**
 * A plan's reply: approved with the agent's input given back as it was
 * (an `allow` with none the agent ignores), and into the answer's mode for
 * the session when it names one; or rejected, with the answer's message
 * when it has one.
 */
function planReply(held: HeldRequest, answer: PlanAnswer): JsonValue {
  if (!answer.approve) return denial(answer.message);
  const updatedInput = held.input as JsonValue;
  if (answer.mode === undefined) return decisionReply({ behavior: 'allow', updatedInput });
  return decisionReply({
    behavior: 'allow',
    updatedInput,
    updatedPermissions: [{ type: 'setMode', mode: answer.mode, destination: 'session' }],
  });
}

/**
 * An input request's reply: the answer's action, and an accept's values
 * as the content the server gets (none for a URL).
 */
function inputReply(answer: InputAnswer): JsonValue {
  if (answer.action !== 'accept' || answer.values === undefined) {
    return elicitationReply({ action: answer.action });
  }
  return elicitationReply({ action: 'accept', content: answer.values as JsonValue });
}

function elicitationReply(fields: { readonly [field: string]: JsonValue }): JsonValue {
  return { hookSpecificOutput: { hookEventName: 'Elicitation', ...fields } };
}

/** A `deny`, with a message for the model when one is given. */
function denial(message: string | undefined): JsonValue {
  return decisionReply(
    message === undefined ? { behavior: 'deny' } : { behavior: 'deny', message },
  );
}

function decisionReply(decision: { readonly [field: string]: JsonValue }): JsonValue {
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
}

/** The session rule that remembers a call, or none when no rule spells it exactly. */
function rememberedRule(
  tool: string,
  input: { readonly [field: string]: unknown },
): PermissionRule | undefined {
  if (holdsRuleSyntax(tool)) return undefined;
  if (tool === 'Bash') return commandRule(input.command);
  const fileRuleTool = FILE_RULE_TOOLS[tool];
  if (fileRuleTool !== undefined) return fileRule(fileRuleTool, input.file_path);
  if (UNSPELLED_FILE_TOOLS.has(tool) || PATH_FIELDS.some((field) => field in input)) {
    return undefined;
  }
  return { toolName: tool };
}

/**
 * A command's rule: its exact line. An empty line has none: `Bash()` could
 * read as every command.
 */
function commandRule(command: unknown): PermissionRule | undefined {
  if (typeof command !== 'string' || command.trim() === '' || holdsRuleSyntax(command)) {
    return undefined;
  }
  return { toolName: 'Bash', ruleContent: command };
}

/**
 * A file's rule, on its absolute path spelled `//<path>`, the one spelling
 * the agent honors. A path the agent may resolve otherwise than as written
 * (relative, or with a `.`, `..`, doubled or trailing `/`) has none.
 */
function fileRule(toolName: string, path: unknown): PermissionRule | undefined {
  const exact =
    typeof path === 'string' &&
    isAbsolute(path) &&
    posix.normalize(path) === path &&
    !path.endsWith('/');
  if (!exact || holdsRuleSyntax(path)) return undefined;
  return { toolName, ruleContent: `/${path}` };
}
