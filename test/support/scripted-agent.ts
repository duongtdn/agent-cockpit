import { execFileSync } from 'node:child_process';
import { cpSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Driver } from '../../src/server/driver.ts';
import {
  apiError,
  type FallbackRule,
  type LoggedRequest,
  messageText,
  pacedTurn,
  startFakeApi,
  type ToolResult,
  type Turn,
  toolCallIn,
  toolResultIn,
  toolUse,
  turn,
} from './fake-api/index.ts';
import { PLAN, planFileNamedIn, TWO_QUESTIONS } from './questions-and-plans.ts';
import { tearDownRun } from './real-agent/run-root.ts';
import { startRealAgentShim } from './real-agent/shim.ts';
import { houseDesignAnswer } from './scripted-house.ts';
import { studyDeskAnswer } from './scripted-study-desk.ts';

/** What the fake API answers to every question, at once, except one that asks for a thorough answer. */
export const SCRIPTED_ANSWER =
  'This is the scripted answer of the fake API: no model ran. Start the example with --real to ask your own agent.';

/** What the fake API gives as the translation a one-shot call's schema asks for. */
export const SCRIPTED_TRANSLATION = 'Scripted translation of the fake API: no model ran.';

/**
 * What a text says to have the fake API refuse it, with a status 403 the
 * agent takes as final: a one-shot call's API error, for an example's page
 * to show.
 */
export const SCRIPTED_API_FAILURE = 'SCRIPTED_API_FAILURE';

/** The tool the agent offers the model for a one-shot call's output schema. */
const STRUCTURED_OUTPUT_TOOL = 'StructuredOutput';

/** What a prompt says to be answered with {@link THOROUGH_ANSWER}. */
const ASKS_FOR_A_THOROUGH_ANSWER = 'thoroughly';

/**
 * What the fake API answers to a prompt that asks for a thorough answer:
 * a long text, written slowly ({@link THOROUGH_PACE}, about 40 seconds),
 * so that a person has the time to watch a turn at work and to stop it.
 */
const THOROUGH_ANSWER = Array.from(
  { length: 8 },
  (_, part) =>
    `Part ${part + 1} of 8 of the scripted thorough answer of the fake API: no model ran. It is written a few words at a time, as a model at work writes, so that you can stop it.`,
).join('\n\n');

/** How slowly {@link THOROUGH_ANSWER} is written: about 30 characters a second. */
const THOROUGH_PACE = { pieceLength: 6, gapMs: 200 } as const;

/**
 * What a prompt says to have the agent create an empty file, the file its
 * one group: a `touch` of one plain file name between backquotes.
 */
const ASKS_FOR_A_TOUCH = /`touch ([\w.-]+)`/;

/** What the fake API answers once the command it called ran. */
const COMMAND_RAN =
  'Done: the command ran. This is the scripted answer of the fake API: no model ran.';

/** What the fake API answers once the command it called was refused, before the refusal's text. */
const COMMAND_REFUSED = 'The command was not run. The refusal said:';

/** What a prompt says to have the agent ask the person {@link TWO_QUESTIONS}. */
const ASKS_TO_BE_ASKED = 'Ask me which fruit';

/** What a prompt says to have the agent plan, then ask to have its plan approved. */
const ASKS_FOR_A_PLAN = 'Plan a greeting file';

/** What a prompt says to have the agent call the example's MCP tool. */
const ASKS_TO_DESCRIBE_THE_HOUSE = 'Describe the house';

/**
 * What a prompt says to have the agent read two files outside its folder
 * and ask the person {@link TWO_QUESTIONS}, in one reply: three asks at once.
 */
const ASKS_TO_READ_AND_ASK = 'Read /etc/hosts and /etc/shells';

/** The files {@link ASKS_TO_READ_AND_ASK} has the agent read, each a permission it asks. */
const FILES_READ = ['/etc/hosts', '/etc/shells'] as const;

/** What a prompt says to have the agent start a background task that creates {@link TASK_FILE}. */
const ASKS_FOR_A_BACKGROUND_TASK = 'Start a background task';

/** The file the background task creates, with a `touch` it asks the person's permission for. */
const TASK_FILE = 'task-file.txt';

/** What the fake API answers once the background task was started. */
const TASK_RUNNING = 'The task is running.';

/** The example's MCP tool, as the agent names a plugin's: its plugin `forms`, its server `house`. */
const DESCRIBE_HOUSE_TOOL = 'mcp__plugin_forms_house__describe_house';

/**
 * An example app's stand-in for the agent's model: the Claude Code this
 * repository pins, against a scripted fake of Anthropic's API, so that a
 * person can try the example with no login, no network and no cost. Every
 * question gets {@link SCRIPTED_ANSWER} at once, except one that asks for
 * a thorough answer, which gets {@link THOROUGH_ANSWER}, written slowly;
 * one that asks for `` `touch <file>` ``, which calls `Bash` with that
 * command (the agent asks the person's permission first) and then says
 * whether it ran; one that asks to be asked, which asks the person two
 * questions and says what they answered; and one that asks for a plan,
 * which writes a plan to the plan file the agent names, asks to have it
 * approved, and says whether it was; one that asks to describe the
 * house, which calls the example's MCP tool and says what came back; one
 * that asks to read two files and be asked, which reads `/etc/hosts` and
 * `/etc/shells` (outside the work folder: each asks the person) and asks
 * the two questions, all in one reply; and one that asks for a background
 * task, which starts a subagent in the background whose `touch` asks the
 * person, and says the task is running; a one-shot call whose schema
 * offers `StructuredOutput` gets {@link SCRIPTED_TRANSLATION} through it,
 * and one whose text holds {@link SCRIPTED_API_FAILURE} an API error 403.
 * A house's design, through the
 * channel of `examples/house-design`, is `scripted-house.ts`'s; the
 * assignments of `examples/study-desk` are `scripted-study-desk.ts`'s.
 */
export interface ScriptedAgent {
  /** The temporary folder that holds everything a session writes, removed by {@link close}. */
  readonly root: string;
  /** The folder the sessions work in, trusted by the agent: the cockpit's `directory`. */
  readonly workFolder: string;
  /** The cockpit's `stateDirectory`. */
  readonly stateFolder: string;
  /**
   * Gives the app's driver, checked: every launch must start the pinned
   * agent's shim and pass the contract runner's guard (the work folder, the
   * variables, the arguments, every settings file the agent would read, no
   * file of MCP servers, the machine's managed settings) before the cockpit
   * starts it.
   *
   * @param driver - The driver, as the app builds it (`claudeCode()`).
   * @returns The driver, checked.
   */
  driver(driver: Driver): Driver;
  /**
   * Copies an app's plugin into the root, where the guard takes it (a
   * folder of the run's, holding only its manifest, commands, and MCP
   * servers that are its own programs run by `node`).
   *
   * @param folder - The plugin's folder.
   * @returns The copy's folder: the driver's `pluginDir`.
   */
  plugin(folder: string): string;
  /**
   * Ends the sessions and their tmux server, waits for the agents to exit,
   * stops the fake API, removes the root and gives this process back the
   * variables {@link startScriptedAgent} changed. Each step is tried,
   * whatever the one before did.
   */
  close(): Promise<void>;
}

/**
 * Starts the scripted agent: the fake API on a loopback port, and the
 * contract runner's shim in a temporary root (the agent's `HOME` and
 * configuration, which starts it at its prompt with no dialog; a trusted work
 * folder; the cockpit's state; the tmux socket). On a failure nothing is
 * left behind.
 *
 * Changes this process's `PATH` (the shim first, so the driver launches it),
 * `HOME` and `CLAUDE_CONFIG_DIR` (where the driver looks for conversations)
 * and `TMUX_TMPDIR` (where the cockpit's tmux socket goes), until
 * {@link ScriptedAgent.close}.
 *
 * @param appName - The app's name, as given to `createCockpit`: its tmux socket is named after it.
 * @returns The scripted agent.
 */
export async function startScriptedAgent(appName: string): Promise<ScriptedAgent> {
  const api = await startFakeApi({ fallback: scriptedAnswerTo });
  const shim = await startRealAgentShim({ kind: 'scripted', origin: api.baseUrl }).catch(
    async (error: unknown) => {
      await api.close();
      throw error;
    },
  );
  const tmuxSocket = `agent-cockpit-${appName}`;
  const restoreVariables = setVariables({
    ...shim.serverVariables,
    TMUX_TMPDIR: join(shim.root, 'tmux'),
  });

  async function close(): Promise<void> {
    try {
      await tearDownRun({
        endSessions: async () => endTmuxServer(tmuxSocket),
        // Taken before the server ends: an agent still writes its files while it exits.
        processIds: paneProcesses(tmuxSocket),
        root: shim.root,
      });
    } finally {
      try {
        await api.close();
      } finally {
        restoreVariables();
      }
    }
  }

  await mkdir(join(shim.root, 'tmux'), { mode: 0o700 }).catch(async (error: unknown) => {
    await close();
    throw error;
  });
  return {
    root: shim.root,
    workFolder: shim.workFolder,
    stateFolder: shim.stateFolder,
    driver: (driver) => shim.guarded(driver),
    plugin: (folder) => {
      const copy = join(shim.root, 'plugins', basename(folder));
      cpSync(folder, copy, { recursive: true });
      return copy;
    },
    close,
  };
}

/**
 * The fake API's answer to the conversation's last message: to a prompt
 * that asks for a `touch`, that call; to one that asks to be asked, the
 * questions; to one that asks for a plan, its plan written; to a tool's
 * result, what follows from it (by the tool called); to any other prompt,
 * {@link THOROUGH_ANSWER} when it asks for that, else
 * {@link SCRIPTED_ANSWER}; a house's conversation as `houseDesignAnswer`
 * says, the study desk's as `studyDeskAnswer` says. The prompt is read first: after a call the
 * person interrupted, the agent sends the next prompt in the same message
 * as the call's result.
 */
export const scriptedAnswerTo: FallbackRule = (request) => {
  const ofAnExample = houseDesignAnswer(request) ?? studyDeskAnswer(request);
  if (ofAnExample !== undefined) return ofAnExample;
  const messages = request.body?.messages ?? [];
  const last = messages.findLast(({ role }) => role === 'user');
  const prompt = messageText(last);
  if (prompt.includes(SCRIPTED_API_FAILURE)) return apiError(403);
  if (offersTool(request, STRUCTURED_OUTPUT_TOOL)) {
    return turn(toolUse(STRUCTURED_OUTPUT_TOOL, { translation: SCRIPTED_TRANSLATION }));
  }
  if (prompt.includes(ASKS_TO_READ_AND_ASK)) {
    return turn(
      ...FILES_READ.map((file) => toolUse('Read', { file_path: file })),
      toolUse('AskUserQuestion', TWO_QUESTIONS),
    );
  }
  if (prompt.includes(ASKS_FOR_A_BACKGROUND_TASK)) return turn(backgroundTask());
  const touched = ASKS_FOR_A_TOUCH.exec(prompt)?.[1];
  if (touched !== undefined) {
    return turn(
      toolUse('Bash', {
        command: `touch ${touched}`,
        description: `Create the empty file ${touched}`,
      }),
    );
  }
  if (prompt.includes(ASKS_TO_BE_ASKED)) return turn(toolUse('AskUserQuestion', TWO_QUESTIONS));
  if (prompt.includes(ASKS_FOR_A_PLAN)) return planWritten(request);
  if (prompt.includes(ASKS_TO_DESCRIBE_THE_HOUSE)) return turn(toolUse(DESCRIBE_HOUSE_TOOL, {}));
  if (toolResultsIn(last?.content) > 1) return turn(EVERY_CALL_ANSWERED);
  const result = toolResultIn(last);
  if (result !== undefined) {
    return answerToToolResult(result, toolCallIn(messages, result.callId)?.name);
  }
  return prompt.includes(ASKS_FOR_A_THOROUGH_ANSWER)
    ? pacedTurn(turn(THOROUGH_ANSWER), THOROUGH_PACE)
    : turn(SCRIPTED_ANSWER);
};

/** Whether a request offers the model a tool of that name. */
function offersTool(request: LoggedRequest, name: string): boolean {
  return (request.body?.tools ?? []).some((tool) => tool.name === name);
}

/** What the fake API answers once the calls of one reply were each answered. */
const EVERY_CALL_ANSWERED =
  'Every call of the reply was answered. This is the scripted answer of the fake API: no model ran.';

/**
 * The call that starts the background task: a subagent of the general
 * kind, whose prompt asks for a `touch`, which the fake API answers by
 * that call when the subagent sends it.
 */
function backgroundTask() {
  return toolUse('Agent', {
    description: 'Create the task file',
    prompt: `Create the empty file ${TASK_FILE}: run \`touch ${TASK_FILE}\`, nothing else.`,
    subagent_type: 'general-purpose',
    run_in_background: true,
  });
}

/** How many tools' results a message holds. */
function toolResultsIn(
  content: string | readonly Readonly<Record<string, unknown>>[] | undefined,
): number {
  if (typeof content !== 'object') return 0;
  return content.filter(({ type }) => type === 'tool_result').length;
}

/**
 * The plan written to the plan file plan mode names to the model, as it
 * tells a model to; with none named, the ask to leave plan mode at once.
 */
function planWritten(request: LoggedRequest): Turn {
  const file = planFileNamedIn(request.body);
  if (file === undefined) return turn(toolUse('ExitPlanMode', {}));
  return turn(toolUse('Write', { file_path: file, content: PLAN }));
}

/** What follows a tool's result, by the tool: the next step of a plan, or what came of the call. */
function answerToToolResult({ text, isError }: ToolResult, tool: unknown): Turn {
  switch (tool) {
    case 'Write':
      return turn(toolUse('ExitPlanMode', {}));
    case 'ExitPlanMode':
      return turn(isError ? `The plan was rejected, saying: ${text}` : 'The plan was approved.');
    case 'Agent':
      return turn(TASK_RUNNING);
    case DESCRIBE_HOUSE_TOOL:
      return turn(`The form came back: ${text}`);
    case 'AskUserQuestion':
      return turn(
        isError
          ? `The questions were not answered: ${text}`
          : `You answered. The agent said: ${text}`,
      );
    default:
      return turn(isError ? `${COMMAND_REFUSED} ${text}` : COMMAND_RAN);
  }
}

/** Sets variables of this process; the function returned gives back what they were. */
function setVariables(variables: Readonly<Record<string, string>>): () => void {
  const before = Object.keys(variables).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, variables);
  return () => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

/** The processes of the sessions on the socket: each pane's process is the agent itself. */
function paneProcesses(socket: string): number[] {
  try {
    return execFileSync('tmux', ['-L', socket, 'list-panes', '-a', '-F', '#{pane_pid}'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split('\n')
      .filter((line) => line !== '')
      .map(Number);
  } catch {
    // No server: no session was run.
    return [];
  }
}

function endTmuxServer(socket: string): void {
  try {
    execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' });
  } catch {
    // No server to end.
  }
}
