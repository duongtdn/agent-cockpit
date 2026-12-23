import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { certificateOf } from './certificate-rule.ts';
import { confinementRuleProblem } from './confinement-rule.ts';
import {
  type AtTheEndpoint,
  configurationVariablesProblem,
  endpointConfigurationProblem,
  endpointProblem,
  isWithoutTls,
  mcpCommandProblem,
  serversAtTheEndpoint,
} from './endpoint-rules.ts';
import { ROOT_NAME_PREFIX } from './environment.ts';
import {
  aRealFolderInsideTheRoot,
  argumentsProblem,
  configurationFileProblem,
  isInside,
  isRealFolder,
  mcpServerFileProblem,
  plainLoopbackOrigin,
  pluginsProblem,
  RULES_FILE,
  ruleIn,
  settingsInFileProblem,
  VARIABLE_RULES,
  type VariableRule,
} from './launch-rules.ts';
import {
  configurationFilesOf,
  managedMcpServerFilesOf,
  pluginsFolderOf,
  projectMcpServerFilesOf,
  type SettingsFolders,
  settingsFilesOf,
  worktreeMarkerOf,
} from './settings-sources.ts';

/** Everything a launch hands the agent that decides whom it calls and whose files it reads. */
export interface AgentLaunch {
  /**
   * Every variable the launch gives the agent. Its process has the
   * terminal's own beside them, which no launch carries.
   */
  readonly environment: Readonly<Record<string, string>>;
  /** The agent's arguments, its settings among them, exactly as it would get them. */
  readonly args: readonly string[];
  /** The folder the session would work in. */
  readonly workFolder: string;
  /** The temporary folder the run owns. */
  readonly root: string;
  /**
   * The origin of the run's own site, the one address an MCP server of the
   * agent's may have: `https://127.x.y.z:<port>`, or, for one of this machine's
   * without TLS and never on the real model, `http://127.0.0.1:<port>`. None by
   * default, and the launch is then judged as one that reaches no server by an
   * address.
   */
  readonly endpoint?: string;
  /** The port that site also listens on in plain `http:`, on this machine alone: a launch on the real model has it denied too. */
  readonly plainPort?: number;
}

/** What the guard knows of the machine it runs on. */
export interface Machine {
  /** The machine's temporary folder, resolved. */
  readonly temporaryFolder: string;
  /** The person's home. */
  readonly home: string;
  /** The folders the agent reads an organization's managed settings from, on this system. */
  readonly managedSettingsFolders: readonly string[];
}

/**
 * Where the agent reads managed settings on Linux, and on WSL, where it
 * may be told to take the ones of Windows. A folder that does not exist
 * holds none.
 */
const MANAGED_SETTINGS_FOLDERS = ['/etc/claude-code', '/mnt/c/Program Files/ClaudeCode'];

/**
 * Refuses a launch in which the agent could reach Anthropic or the person's
 * own configuration. The runner calls it before every launch: no mistake in
 * a test may cost a real request or touch a real login. It asks one
 * question of everything the agent would read — its variables, its
 * arguments, every settings file — is it inside the run's root, and does a
 * rule let it pass? The rules are the tables of `launch-rules.ts`.
 *
 * A machine's managed settings are read under the same rules as any other
 * settings file: an organization's file that only adds permissions lets
 * the suite run, one that could send the agent elsewhere stops it. A file
 * that gives the agent MCP servers — a `.mcp.json` in the work folder or
 * above it, the agent's configuration file (`.claude.json`, in the
 * configuration folder and in the home) — passes when each server is a
 * program the agent starts, as a command hook is; the machine's managed one
 * stops it whatever it holds. The person's plugins pass when each
 * marketplace is a folder of the run and each plugin holds commands and
 * hooks that stay local.
 *
 * A launch that names an `endpoint`, the run's own site over TLS, may have
 * three things more, each in one form (`endpoint-rules.ts`): a folder's MCP
 * server at that address, whose token is made up; the certificate that
 * vouches for that address alone (`certificate-rule.ts`); and `claude mcp` in
 * place of a session, for such a server. An endpoint without TLS has no
 * certificate, and is never reached on the real model. On the real model a
 * launch at an endpoint has the lines that confine a session of the cockpit's
 * in the user's settings (`confinement-rule.ts`).
 *
 * @param launch - What the agent would be started with.
 * @param machine - The machine's temporary folder, the person's home and
 * where managed settings are; this machine's by default.
 * @throws Error saying what is refused: a root that is not a folder the
 * runner made in the temporary folder, or that holds the person's home; a
 * work folder that is no real folder inside the root, or that is in a git
 * worktree, whose repository's settings are elsewhere; a variable with no
 * rule, or one missing or holding something else — `ANTHROPIC_BASE_URL`
 * anything but a loopback origin, `HOME`, `CLAUDE_CONFIG_DIR` or `TMPDIR`
 * anything but a real folder inside the root; an argument with no rule, or
 * settings given as a file that can be written; a setting with no rule, or one its rule
 * refuses, on the command line or in any settings file the agent reads (an
 * `env` that sets `HOME`, `CLAUDE_CONFIG_DIR` or `TMPDIR` among them: the
 * files checked are the launch's folders'); an MCP server that is no
 * program, or any of the machine's managed ones; a plugin or a marketplace
 * its rules refuse.
 * @param rules - The variables' table: the contract suite's by default; the
 * live suite's (`liveVariableRules`) for an agent of that suite alone.
 */
export function assertStaysLocal(
  launch: AgentLaunch,
  machine: Machine = thisMachine(),
  rules: Readonly<Record<string, VariableRule>> = VARIABLE_RULES,
): void {
  const problem =
    rootProblem(launch.root, machine) ??
    workFolderProblem(launch) ??
    (launch.endpoint === undefined ? undefined : endpointProblem(launch.endpoint)) ??
    withoutTlsProblem(launch) ??
    environmentProblem(launch.environment, launch.root, variableRulesOf(launch, rules)) ??
    commandLineProblem(launch) ??
    settingsFilesProblem(launch, machine) ??
    mcpServerFilesProblem(launch, machine) ??
    pluginsOfProblem(launch, machine) ??
    (launch.endpoint !== undefined && isOnTheRealModel(launch)
      ? confinementProblem(launch, machine)
      : undefined);
  if (problem !== undefined) throw new Error(`The real agent is not started: ${problem}.`);
}

/**
 * Gives the origin of an API address the agent may be told of: plain HTTP,
 * on the loopback interface by address, with its port, and nothing else — no
 * user, no path. A name is refused, `localhost` too: what it resolves to is
 * the machine's to say. The agent is given the origin and never the address
 * as written, so that it cannot read the text another way than it was read here.
 *
 * @param address - The address, as a test gave it.
 * @returns The origin, such as `http://127.0.0.1:4010`.
 * @throws Error naming `ANTHROPIC_BASE_URL` for any other address.
 */
export function loopbackOrigin(address: string): string {
  const origin = plainLoopbackOrigin(address);
  if (origin === undefined) {
    throw new Error(
      `The real agent is not started: ANTHROPIC_BASE_URL would be ${JSON.stringify(address)}, not a plain http address of the loopback interface, with its port.`,
    );
  }
  return origin;
}

/**
 * Tells why the settings of a launch at an endpoint do not confine its agent
 * as a session of the cockpit's is, or nothing when every line is there and
 * no settings file of the folder, or above it, loosens one.
 *
 * @param launch - The launch, its files as the agent would read them now.
 * @param machine - See {@link assertStaysLocal}.
 */
export function confinementProblem(
  launch: AgentLaunch,
  machine: Machine = thisMachine(),
): string | undefined {
  const at = endpointOf(launch);
  if (at === undefined) return 'the launch names no endpoint';
  const configFolder = launch.environment.CLAUDE_CONFIG_DIR as string;
  return confinementRuleProblem({
    args: launch.args,
    home: at.home,
    configFolder,
    certificate: launch.environment.NODE_EXTRA_CA_CERTS,
    endpoint: at.endpoint,
    plainPort: launch.plainPort,
    settingsFiles: settingsFilesOfLaunch(launch, machine),
    configurationFiles: configurationFilesOfLaunch(launch, machine),
    servers: serversAtTheEndpoint(ownConfigurationFileOf(launch)),
  });
}

/** Why a launch at an endpoint without TLS is refused for that alone. */
function withoutTlsProblem(launch: AgentLaunch): string | undefined {
  if (launch.endpoint === undefined || !isWithoutTls(launch.endpoint)) return undefined;
  if (isOnTheRealModel(launch)) return "the real model's agent has no endpoint without TLS";
  return Object.hasOwn(launch.environment, 'NODE_EXTRA_CA_CERTS')
    ? 'NODE_EXTRA_CA_CERTS: a certificate has no use at http:'
    : undefined;
}

/** Whether the agent would call Anthropic's own API: no rule lets it be told of another but the run's double. */
function isOnTheRealModel(launch: AgentLaunch): boolean {
  return launch.environment.ANTHROPIC_BASE_URL === undefined;
}

/** What the rules of the endpoint are asked with; nothing for a launch that names none. */
function endpointOf({ endpoint, environment, root }: AgentLaunch): AtTheEndpoint | undefined {
  // Checked before: the environment has a home, a real folder inside the root.
  return endpoint === undefined ? undefined : { endpoint, home: environment.HOME as string, root };
}

/**
 * The launch's table of variables, with the endpoint's certificate when it
 * names one. It is in no table of its own: a settings file's `env` passes
 * the rules of a table, and is judged knowing no endpoint.
 */
function variableRulesOf(
  { endpoint }: AgentLaunch,
  rules: Readonly<Record<string, VariableRule>>,
): Readonly<Record<string, VariableRule>> {
  if (endpoint === undefined) return rules;
  return { ...rules, NODE_EXTRA_CA_CERTS: { given: 'optional', check: certificateOf(endpoint) } };
}

/** The arguments pass as a session's; at an endpoint, as those of `claude mcp` too. */
function commandLineProblem(launch: AgentLaunch): string | undefined {
  const at = endpointOf(launch);
  if (at === undefined || launch.args[0] !== 'mcp') {
    return argumentsProblem(launch.args, launch.root);
  }
  return isOnTheRealModel(launch)
    ? "claude mcp is not given the real model's token, which it has no use for"
    : mcpCommandProblem(launch.args, at);
}

/** The configuration file of the launch's configuration folder, where `claude mcp` writes. */
function ownConfigurationFileOf(launch: AgentLaunch): string {
  return join(launch.environment.CLAUDE_CONFIG_DIR as string, '.claude.json');
}

function thisMachine(): Machine {
  return {
    temporaryFolder: realpathSync(tmpdir()),
    // The home of the account, not of a `HOME` a caller may have changed.
    home: userInfo().homedir,
    managedSettingsFolders: MANAGED_SETTINGS_FOLDERS,
  };
}

function rootProblem(root: string, machine: Machine): string | undefined {
  if (!isInside(root, machine.temporaryFolder)) {
    return `the root ${describe(root)} is not a folder inside the temporary folder ${machine.temporaryFolder}`;
  }
  if (root === machine.home || isInside(machine.home, root)) {
    return `the root ${describe(root)} holds the person's home`;
  }
  if (!isMadeByTheRunner(root, machine)) {
    return `the root ${describe(root)} is not a folder the runner made: a real folder of ${machine.temporaryFolder} named ${ROOT_NAME_PREFIX}…`;
  }
  return undefined;
}

function isMadeByTheRunner(root: string, machine: Machine): boolean {
  const isNamedAsOne =
    resolve(root) === root &&
    dirname(root) === machine.temporaryFolder &&
    basename(root).startsWith(ROOT_NAME_PREFIX);
  return isNamedAsOne && isRealFolder(root);
}

function workFolderProblem(launch: AgentLaunch): string | undefined {
  const problem =
    ownWorkFolderProblem(launch.workFolder, launch.root) ??
    workFoldersOf(launch)
      .map(worktreeProblem)
      .find((found) => found !== undefined);
  return problem === undefined
    ? undefined
    : `the work folder ${describe(launch.workFolder)} is ${problem}`;
}

/**
 * A work folder is the run's own: a real folder inside the root, or a link
 * inside it, in a real folder, to one. A link is checked by both paths,
 * since the agent may look for settings above either.
 */
function ownWorkFolderProblem(workFolder: string, root: string): string | undefined {
  if (!isLink(workFolder)) return aRealFolderInsideTheRoot(workFolder, root);
  const leadsToOwn =
    isInside(workFolder, root) &&
    isRealPath(dirname(workFolder)) &&
    existsSync(workFolder) &&
    aRealFolderInsideTheRoot(realpathSync(workFolder), root) === undefined;
  return leadsToOwn ? undefined : `a link that leads to no real folder inside ${root}`;
}

/** The paths the agent may name its work folder by: as given, and resolved. */
function workFoldersOf(launch: AgentLaunch): string[] {
  const resolved = realpathSync(launch.workFolder);
  return resolved === launch.workFolder ? [resolved] : [launch.workFolder, resolved];
}

function isLink(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;
}

function isRealPath(path: string): boolean {
  return realpathSync(path) === path;
}

function worktreeProblem(workFolder: string): string | undefined {
  const marker = worktreeMarkerOf(workFolder);
  return marker === undefined
    ? undefined
    : `in a git worktree (${marker} is no folder): the agent would read the settings of a repository elsewhere, which are not checked`;
}

/** Where the agent reads settings, once for each path its work folder goes by. */
function settingsFoldersOf(launch: AgentLaunch, machine: Machine): SettingsFolders[] {
  return workFoldersOf(launch).map((workFolder) => ({
    // Checked before: the environment has them, real folders inside the root.
    configFolder: launch.environment.CLAUDE_CONFIG_DIR as string,
    homeFolder: launch.environment.HOME as string,
    workFolder,
    managedSettingsFolders: machine.managedSettingsFolders,
  }));
}

function environmentProblem(
  environment: Readonly<Record<string, string>>,
  root: string,
  rules: Readonly<Record<string, VariableRule>>,
): string | undefined {
  // A variable of no rule first: it says which table a launch was made for.
  for (const [name, value] of Object.entries(environment)) {
    const rule = ruleIn(rules, name);
    if (rule === undefined) {
      return `${name} is no variable an agent is given: it has no rule in its table of variables (${RULES_FILE})`;
    }
    if (rule.given === 'by the terminal')
      return `${name} is the terminal's to give, not a launch's`;
    const reason = rule.check(value, root);
    // The key's value stays out of a failure message, fake or not.
    if (reason !== undefined) return `${name} is ${reason}`;
  }
  for (const [name, rule] of Object.entries(rules)) {
    if (rule.given === 'required' && environment[name] === undefined) return `${name} is not set`;
  }
  return undefined;
}

function settingsFilesOfLaunch(launch: AgentLaunch, machine: Machine): string[] {
  return [...new Set(settingsFoldersOf(launch, machine).flatMap(settingsFilesOf))];
}

function configurationFilesOfLaunch(launch: AgentLaunch, machine: Machine): string[] {
  return [...new Set(settingsFoldersOf(launch, machine).flatMap(configurationFilesOf))];
}

/** Every settings file the agent would read passes the rules the settings of the command line pass. */
function settingsFilesProblem(launch: AgentLaunch, machine: Machine): string | undefined {
  for (const file of settingsFilesOfLaunch(launch, machine)) {
    const problem = settingsInFileProblem(file, launch.root);
    if (problem !== undefined)
      return `the settings of ${file}, which the agent would read: ${problem}`;
  }
  return undefined;
}

/**
 * Every file that gives the agent MCP servers passes their rules (each a
 * program of the test's), but the machine's managed one, which stops the
 * launch whatever it holds: an organization's servers are not the test's.
 */
function mcpServerFilesProblem(launch: AgentLaunch, machine: Machine): string | undefined {
  const folders = settingsFoldersOf(launch, machine);
  const [managed] = folders.flatMap(managedMcpServerFilesOf);
  if (managed !== undefined) {
    return `the MCP servers of ${managed}, which the agent would read: an organization's, which no rule lets pass`;
  }
  const at = endpointOf(launch);
  const own = ownConfigurationFileOf(launch);
  const checks: [string, string | undefined][] = [
    ...new Set(folders.flatMap(projectMcpServerFilesOf)),
  ].map((file) => [file, mcpServerFileProblem(file, launch.root)]);
  checks.push(
    ...configurationFilesOfLaunch(launch, machine).map((file): [string, string | undefined] => [
      file,
      at === undefined
        ? configurationFileProblem(file)
        : (configurationVariablesProblem(file) ??
          (file === own ? endpointConfigurationProblem(file, at) : configurationFileProblem(file))),
    ]),
  );
  const refused = checks.find(([, problem]) => problem !== undefined);
  return refused === undefined
    ? undefined
    : `the MCP servers of ${refused[0]}, which the agent would read: ${refused[1]}`;
}

/** The person's plugins, which the agent loads at its start, pass their rules. */
function pluginsOfProblem(launch: AgentLaunch, machine: Machine): string | undefined {
  const [folders] = settingsFoldersOf(launch, machine);
  if (folders === undefined) return undefined;
  const problem = pluginsProblem(pluginsFolderOf(folders), launch.root);
  return problem === undefined ? undefined : `the person's plugins: ${problem}`;
}

function describe(value: string): string {
  return JSON.stringify(value);
}
