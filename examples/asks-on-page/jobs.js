// The jobs of "Asks on the page". Two have the agent create an empty file
// with `touch`, a command it asks the person's permission for: the first
// in the agent's default mode, where the cockpit offers the ask to the
// page; the second in plan mode, where the agent asks in its terminal
// alone, and the page can only show where to answer. Two more have it ask
// the person questions, and ask for its plan to be approved. One has it
// call the app's MCP server, which asks the person to fill a form. One has
// it ask several things in one reply, all on the page at once. The last
// has it start a background task, which asks on its own once the
// session's turn is over.

import { claudeCode } from '@duongtdn/agent-cockpit/claude-code';
import { z } from 'zod';

/** A plain file name in the work folder: no folder, no hidden file, nothing the shell reads as its own. */
const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

const args = z.object({
  file: z
    .string()
    .regex(FILE_NAME, 'A plain file name: letters, digits, _, . and -, not starting with a dot.')
    .meta({ label: 'File' }),
});

/** No arguments: a job that asks the same thing whatever the run. */
const noArgs = z.object({});

/** What the job "Ask me" says: the scripted agent asks its two questions. */
const ASK_ME =
  'Ask me which fruit and which colors the demo should use, with AskUserQuestion, nothing else.';

/** What the job "Plan a change" says: the scripted agent writes its plan, then asks to have it approved. */
const PLAN_A_CHANGE =
  'Plan a greeting file: write the plan to your plan file, then ask me to approve it with ExitPlanMode.';

/** What the job "Describe the house" says: the scripted agent calls the app's MCP tool. */
const DESCRIBE_THE_HOUSE =
  'Describe the house: call the tool describe_house of the MCP server house, nothing else.';

/** What the job "Read and ask" says: the scripted agent reads two files outside its folder and asks two questions, in one reply. */
const READ_AND_ASK =
  'Read /etc/hosts and /etc/shells, and ask me which fruit and which colors the demo should use, all at once.';

/** What the job "A background task" says: the scripted agent starts a subagent in the background, which asks to create its file. */
const BACKGROUND_TASK = 'Start a background task that creates the file task-file.txt.';

/** The prompt of the file jobs: the scripted agent calls exactly this command. */
const prompt = ({ file }) => `Create the empty file ${file}: run \`touch ${file}\`, nothing else.`;

/**
 * The app's jobs. Each is one session, whatever the file: a run on it once
 * it is idle sends the next prompt to the same session, so that an answer
 * remembered for the session shows on the next file.
 *
 * @returns The jobs, in the order the page offers them.
 */
export function jobsOf() {
  return [
    {
      id: 'create',
      title: 'Create a file',
      description: 'The agent asks to run `touch`; the page answers.',
      args,
      key: () => 'create',
      prompt,
    },
    {
      id: 'create-in-plan',
      title: 'Create a file in plan mode',
      description:
        'In plan mode the agent asks in its terminal alone: the page shows the ask and where to answer it.',
      args,
      key: () => 'plan',
      prompt,
      driver: claudeCode.job({ permissionMode: 'plan' }),
    },
    {
      id: 'question',
      title: 'Ask me',
      description: 'The agent asks two questions; the page answers them.',
      args: noArgs,
      key: () => 'question',
      prompt: () => ASK_ME,
    },
    {
      id: 'plan-approval',
      title: 'Plan a change',
      description: 'In plan mode, the agent writes a plan and asks to have it approved.',
      args: noArgs,
      key: () => 'plan-approval',
      prompt: () => PLAN_A_CHANGE,
      driver: claudeCode.job({ permissionMode: 'plan' }),
    },
    {
      id: 'house',
      title: 'Describe the house',
      description: "The app's MCP server asks for a form; the page fills it in.",
      args: noArgs,
      key: () => 'house',
      prompt: () => DESCRIBE_THE_HOUSE,
      // The plugin's tools run unasked: the form comes with no permission ask before it.
      driver: claudeCode.job({ permissions: { allow: ['mcp__plugin_forms_house'] } }),
    },
    {
      id: 'several',
      title: 'Read and ask',
      description:
        'The agent reads two files outside its folder and asks two questions in one reply: three asks at once, answered in any order.',
      args: noArgs,
      key: () => 'several',
      prompt: () => READ_AND_ASK,
    },
    {
      id: 'task',
      title: 'A background task',
      description:
        'The agent starts a background task and ends its turn; the task asks to create its file. With no terminal attached the page answers it.',
      args: noArgs,
      key: () => 'task',
      prompt: () => BACKGROUND_TASK,
    },
  ];
}
