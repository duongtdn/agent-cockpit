import type { SessionEnvironment } from '../../../src/server/session-host/session-host.ts';

/** The folders one run of the real agent owns, all under a temporary root. */
export interface AgentFolders {
  /** The temporary folder that holds the others, removed when the run ends. */
  readonly root: string;
  /** The agent's `HOME`: it registers a URL handler there, whatever its configuration folder. */
  readonly home: string;
  /** The agent's `CLAUDE_CONFIG_DIR`: its configuration, its transcripts. */
  readonly configFolder: string;
  /** The folder sessions work in, trusted in the configuration. */
  readonly workFolder: string;
  /** The agent's `TMPDIR`: what it and the commands it runs keep for the time of a session. */
  readonly temporaryFolder: string;
}

/**
 * The folder of a run's root that holds the programs the agent finds first
 * on its `PATH`: `node`, a link to the Node that runs the suite, which a
 * plugin's MCP server is run by, wherever that Node is installed.
 *
 * @param root - The run's temporary root.
 */
export function programsFolderOf(root: string): string {
  return `${root}/programs`;
}

/**
 * The folder of a run's root that names, while they live, the agents a person
 * started in the run's terminal (`users-terminal.ts`): a file each, named by
 * its process id.
 *
 * @param root - The run's temporary root.
 */
export function agentsFolderOf(root: string): string {
  return `${root}/agents`;
}

/** The model a test's agent is started on: the cheapest that does the job. */
export const AGENT_MODEL = 'haiku';

/** How the temporary root of a run begins its name, in the machine's temporary folder. */
export const ROOT_NAME_PREFIX = 'cockpit-real-agent-';

/**
 * The API key the agent is given. It opens nothing: the only API a run
 * reaches is the test's double, which reads no key.
 */
export const FAKE_API_KEY =
  'sk-ant-api03-fake-key-for-tests-only-0000000000000000000000000000-FAKEFAKEAA';

/** How many of a key's last characters the agent's configuration names an approved key by. */
const KEY_SUFFIX_LENGTH = 20;

/**
 * The variables the agent's process has beside the ones a launch gives it:
 * the session host and its tmux set them for every session, over whatever a
 * launch says, so they are known only once the session lives. They name the
 * terminal, its shell and the session's folder.
 */
export const TERMINAL_VARIABLES: readonly string[] = [
  'TMUX',
  'TMUX_PANE',
  'TERM',
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'COLORTERM',
  'SHELL',
  'PWD',
];

/**
 * The variable the person gives the live suite's token in, for the run
 * alone. The token is never written to a file of the run: the server's
 * environment carries it to each launch, and the shim gives it to the agent
 * as `CLAUDE_CODE_OAUTH_TOKEN`.
 */
export const LIVE_TOKEN_VARIABLE = 'COCKPIT_LIVE_TOKEN';

/**
 * The API an agent talks to: the scripted double of the contract suite, at
 * its origin, or Anthropic's own, for the live suite alone, logged in by the
 * token the person gave the run.
 */
export type AgentApi =
  | { readonly kind: 'scripted'; readonly origin: string }
  | { readonly kind: 'anthropic'; readonly token: string };

/**
 * Gives every variable a launch gives the real agent: enough to reach its
 * input prompt with no dialog, and to call nothing but the API named. Nothing
 * of the calling process is in it. The agent's process has these and the
 * terminal's own ({@link TERMINAL_VARIABLES}), no other.
 *
 * @param folders - The run's folders.
 * @param api - The API: the scripted double's origin, with the fake key and
 * no login; or Anthropic's, with no address and no key, logged in by the token.
 * @returns The variables, by name.
 */
export function agentEnvironment(folders: AgentFolders, api: AgentApi): Record<string, string> {
  return {
    // The run's programs first: `node` alone, for an MCP server a plugin runs by that name.
    PATH: `${programsFolderOf(folders.root)}:/usr/local/bin:/usr/bin:/bin`,
    HOME: folders.home,
    CLAUDE_CONFIG_DIR: folders.configFolder,
    // Without it the agent keeps a folder a session in the machine's temporary folder, and leaves it there.
    TMPDIR: folders.temporaryFolder,
    LANG: 'C.UTF-8',
    ...(api.kind === 'scripted'
      ? { ANTHROPIC_BASE_URL: api.origin, ANTHROPIC_API_KEY: FAKE_API_KEY }
      : { CLAUDE_CODE_OAUTH_TOKEN: api.token }),
    // Without these two the agent calls Anthropic's hosts and GitHub, whatever its base URL.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1',
    // The suite tests the version it pinned.
    DISABLE_AUTOUPDATER: '1',
  };
}

/**
 * A piece of the configuration with which the agent starts at its input
 * prompt: each spares one start-up dialog, which the agent shows, before
 * any hook, when the piece is left out.
 */
export type RecipePiece = 'onboarding' | 'folder-trust' | 'key-approval';

/**
 * Gives the content of the agent's `.claude.json` with which it starts at
 * its input prompt: each key spares one dialog (the onboarding, the question
 * about the API key, the trust in the folder), and no dialog fires a hook.
 *
 * @param folders - The run's folders; the work folder must be given resolved,
 * as the agent looks its trust up by the resolved path.
 * @param leftOut - The pieces left out, for a test of the dialog each spares; none by default.
 * @returns The configuration, to write as JSON.
 */
export function agentConfiguration(
  folders: Pick<AgentFolders, 'workFolder'>,
  leftOut: readonly RecipePiece[] = [],
): object {
  return {
    ...(leftOut.includes('onboarding') ? {} : { hasCompletedOnboarding: true }),
    ...(leftOut.includes('key-approval')
      ? {}
      : { customApiKeyResponses: { approved: [FAKE_API_KEY.slice(-KEY_SUFFIX_LENGTH)] } }),
    ...(leftOut.includes('folder-trust')
      ? {}
      : { projects: { [folders.workFolder]: { hasTrustDialogAccepted: true } } }),
  };
}

/**
 * Tells a session host to give a session the variables named and no other
 * but the terminal's own: a host starts from the calling process's
 * environment, so every variable of it that is not named is removed — the
 * `CLAUDE_CODE_*`, `CLAUDECODE` and `ANTHROPIC_*` ones of a suite run from
 * an agent's terminal among them. The terminal's own are left to the host:
 * removing one would take it from the session, whoever set it.
 *
 * @param variables - What the launch gives the session.
 * @param inherited - The calling process's environment.
 * @returns The changes that leave the session with `variables` and {@link TERMINAL_VARIABLES}.
 */
export function onlyTheseVariables(
  variables: Readonly<Record<string, string>>,
  inherited: Readonly<Record<string, string | undefined>>,
): SessionEnvironment {
  return {
    set: variables,
    remove: Object.keys(inherited).filter(
      (name) => !Object.hasOwn(variables, name) && !TERMINAL_VARIABLES.includes(name),
    ),
  };
}

/**
 * Gives what a launch leaves in a session's environment once a host has
 * applied the changes: the calling process's variables, without the removed
 * ones, with the set ones. The calling process's values of the terminal's
 * own ({@link TERMINAL_VARIABLES}) are not among them: the host gives the
 * session its own instead.
 *
 * @param changes - The changes a session is started with.
 * @param inherited - The calling process's environment.
 * @returns The session's variables, by name.
 */
export function variablesAfter(
  changes: SessionEnvironment,
  inherited: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const kept = Object.entries(inherited).filter(
    (variable): variable is [string, string] =>
      variable[1] !== undefined &&
      !changes.remove.includes(variable[0]) &&
      !TERMINAL_VARIABLES.includes(variable[0]),
  );
  return { ...Object.fromEntries(kept), ...changes.set };
}
