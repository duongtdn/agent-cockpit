import { accessSync, chmodSync, constants, statSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { shellWord } from '../../../src/claude-code/launching.ts';
import type { Driver, LaunchCommand, ProgramEnding } from '../../../src/server/driver.ts';
import { pinnedAgentBinary } from './binary.ts';
import {
  type AgentFolders,
  agentEnvironment,
  type RecipePiece,
  TERMINAL_VARIABLES,
} from './environment.ts';
import { assertStaysLocal, loopbackOrigin } from './guard.ts';
import { isInside } from './launch-rules.ts';
import { createAgentFolders, type McpServersOf } from './run-root.ts';

/** What the Claude Code driver launches, looked up on the `PATH` of the server's environment. */
const AGENT_COMMAND = 'claude';

/**
 * The launch's variable that names, to the shim, the variables the driver
 * added over the launch's own environment: computed for each launch, where
 * the guard reads it, and never given to the agent.
 */
const ADDED_VARIABLES = 'REAL_AGENT_SHIM_ADDED';

/** The form of a variable's name the shim's shell can expand. */
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The pinned agent in place of the `claude` a driver launches, for a test
 * that runs a cockpit with its real driver: a `claude` of the run's own,
 * first on the server's `PATH`, runs the pinned binary with the recipe's
 * variables and those the driver's launch adds, no other, whatever the
 * server's environment holds: the agent runs as the product runs it. The
 * driver's launches are checked by the guard before the cockpit starts
 * them, as the runner's are.
 */
export interface RealAgentShim extends AgentFolders {
  /** Where the cockpit keeps its state: inside the root, so its settings files are checked there. */
  readonly stateFolder: string;
  /**
   * The variables the server's process is given for the test: `PATH`, the
   * shim's folder first, so that the driver launches the shim; `HOME` and
   * `CLAUDE_CONFIG_DIR`, the agent's, so that the driver finds the
   * conversations where the agent keeps them.
   */
  readonly serverVariables: Readonly<Record<string, string>>;
  /**
   * Gives a driver whose every launch is checked before the cockpit starts
   * it: the command resolves to this shim on the launch's `PATH`; the
   * settings file the driver wrote is made read-only, then it and every
   * argument, the work folder and every settings file the agent would read
   * pass the guard's rules, under the variables the shim gives the agent:
   * the recipe's, those named in {@link RealAgentShimOptions.passedOn} and
   * every one the launch's command adds over the launch's own environment
   * (a name it does not carry, or another value), but a name the recipe
   * gives, whose value stays the recipe's. The command carries one variable
   * more, which names the added ones to the shim and reaches no agent.
   * Nothing else of the driver changes.
   *
   * @param driver - The driver, as an app builds it.
   * @returns The driver, checked.
   */
  guarded(driver: Driver): Driver;
  /**
   * How each one-shot call of a guarded driver ended, as its
   * `readOneShot` was given it, in order: what the contract suite records
   * of the agent's endings (`one-shot-endings.ts`).
   */
  readonly oneShotEndings: readonly ProgramEnding[];
}

/** What a shim is made with, beside the API's address. */
export interface RealAgentShimOptions {
  /**
   * The pieces of the configuration that starts the agent at its input
   * prompt left out, each for the start-up dialog it spares; none by default.
   */
  readonly leftOutOfRecipe?: readonly RecipePiece[];
  /**
   * Variables the shim gives the agent beside the ones that keep it local,
   * over them for a name both have; each must pass its launch rule. None by default.
   */
  readonly variables?: Readonly<Record<string, string>>;
  /**
   * Variables the shim passes on from the launch when the launch carries
   * them, rather than dropping them: what the driver lets through then
   * reaches the agent, checked by the guard as the launch's. None by default.
   */
  readonly passedOn?: readonly string[];
  /** The person's MCP servers, in the agent's configuration file; none by default. */
  readonly mcpServers?: McpServersOf;
  /**
   * The program the shim runs, by its absolute path: the pinned agent by
   * default; a test of the shim's own gives one that reports what it was given.
   */
  readonly program?: string;
  /**
   * Leaves the API key out of the variables the agent is given, for a test
   * of an agent with no login: it then calls no one. `false` by default.
   */
  readonly withoutLogin?: boolean;
}

/** What a command the guard checks runs for: a launch's or a one-shot call's folder and environment. */
interface CommandFor {
  /** The folder the agent works in. */
  readonly directory: string;
  /** The environment the core gave the driver, which the command's is compared with. */
  readonly environment: Readonly<Record<string, string>>;
}

/**
 * The variables a one-shot call's command sets that win over the recipe's:
 * its `TMPDIR`, the call's own folder, so that what the agent leaves there
 * goes with the call.
 */
const CALL_OWN_VARIABLES: readonly string[] = ['TMPDIR'];

/**
 * Makes the run's temporary root, with the agent's folders, a state folder
 * and the shim. Nothing runs until the cockpit launches.
 *
 * @param apiBaseUrl - Where the API's double listens: a plain HTTP address
 * of the loopback interface, with its port.
 * @param options - See {@link RealAgentShimOptions}.
 * @returns The shim; the caller removes its root (`tearDownRun`).
 * @throws Error naming `ANTHROPIC_BASE_URL` when the API's address is not a
 * plain HTTP address of the loopback interface; nothing is made then.
 */
export async function startRealAgentShim(
  apiBaseUrl: string,
  options: RealAgentShimOptions = {},
): Promise<RealAgentShim> {
  const apiOrigin = loopbackOrigin(apiBaseUrl);
  const { leftOutOfRecipe = [], variables = {}, passedOn = [], mcpServers } = options;
  const program = options.program ?? pinnedAgentBinary();
  const folders = await createAgentFolders(leftOutOfRecipe, mcpServers);
  const recipe = agentEnvironment(folders, apiOrigin);
  if (options.withoutLogin === true) delete (recipe as Partial<typeof recipe>).ANTHROPIC_API_KEY;
  const environment = { ...recipe, ...variables };
  const shimFolder = join(folders.root, 'bin');
  const stateFolder = join(folders.root, 'state');
  await mkdir(shimFolder);
  const shim = writeRealAgentShim(shimFolder, environment, program, passedOn);

  const oneShotEndings: ProgramEnding[] = [];

  /**
   * Checks a command before the cockpit runs it, and gives the names of the
   * variables it adds that the shim passes on: those it sets over the
   * environment it was given, but a name the recipe gives, unless named in
   * `winning`.
   */
  function checkCommand(
    command: Pick<LaunchCommand, 'command' | 'args' | 'environment'>,
    given: CommandFor,
    winning: readonly string[] = [],
  ): string[] {
    const workFolder = given.directory;
    const resolved = onPath(command.command, command.environment.PATH, workFolder);
    if (resolved !== shim) {
      throw new Error(
        `The real agent is not started: ${JSON.stringify(command.command)} on the launch's PATH is ${JSON.stringify(resolved)}, not the shim ${shim}.`,
      );
    }
    makeSettingsReadOnly(command.args, folders.root);
    const passed = Object.fromEntries(
      passedOn.flatMap((name) => {
        const value = command.environment[name];
        return value === undefined ? [] : [[name, value]];
      }),
    );
    const added = addedNames(command.environment, given.environment).filter(
      (name) => (winning.includes(name) || !(name in environment)) && !passedOn.includes(name),
    );
    const addedVariables = Object.fromEntries(
      added.map((name) => [name, command.environment[name] as string]),
    );
    assertStaysLocal({
      environment: { ...environment, ...passed, ...addedVariables },
      args: command.args,
      workFolder,
      root: folders.root,
    });
    return added;
  }

  return {
    ...folders,
    stateFolder,
    serverVariables: {
      PATH: `${shimFolder}:${process.env.PATH ?? ''}`,
      HOME: folders.home,
      CLAUDE_CONFIG_DIR: folders.configFolder,
    },
    guarded: (driver) => ({
      ...driver,
      async launch(launch) {
        const command = await driver.launch(launch);
        const added = checkCommand(command, launch);
        return {
          ...command,
          environment: { ...command.environment, [ADDED_VARIABLES]: added.join(' ') },
        };
      },
      async oneShotCommand(call) {
        const command = await driver.oneShotCommand(call);
        const added = checkCommand(command, call, CALL_OWN_VARIABLES);
        return {
          ...command,
          environment: { ...command.environment, [ADDED_VARIABLES]: added.join(' ') },
        };
      },
      readOneShot(ending, call) {
        oneShotEndings.push(ending);
        return driver.readOneShot(ending, call);
      },
    }),
    oneShotEndings,
  };
}

/**
 * The names of the variables a launch's command sets over the launch's own
 * environment: one it does not carry, or with another value. One carried
 * unchanged is the server's, not the driver's.
 *
 * @throws Error for a name the shim's shell could not expand.
 */
function addedNames(
  command: Readonly<Record<string, string>>,
  launch: Readonly<Record<string, string>>,
): string[] {
  const added = Object.keys(command).filter((name) => launch[name] !== command[name]);
  const unnamed = added.find((name) => !VARIABLE_NAME.test(name));
  if (unnamed !== undefined) {
    throw new Error(
      `The real agent is not started: the launch adds ${JSON.stringify(unnamed)}, not a variable's name.`,
    );
  }
  return added;
}

/**
 * Writes a `claude` that runs a program with exactly the variables given,
 * the terminal's own ({@link TERMINAL_VARIABLES}), the ones the session
 * host sets, those passed on from the launch when it carries them, and
 * those its `REAL_AGENT_SHIM_ADDED` names (a guarded driver's launch names
 * there what the driver added), each over the given: everything else the
 * launch carries is dropped. The arguments pass as they are.
 *
 * @param folder - An existing folder of the run's own.
 * @param environment - The variables the program is given.
 * @param program - The program's absolute path.
 * @param passedOn - The names of the launch's variables passed on, over the given ones; none by default.
 * @returns The shim's path.
 * @throws Error for a program whose path holds `=`, which `env` would read
 * as a variable, or a name passed on that is no variable's name.
 */
export function writeRealAgentShim(
  folder: string,
  environment: Readonly<Record<string, string>>,
  program: string,
  passedOn: readonly string[] = [],
): string {
  if (program.includes('=')) throw new Error(`The program's path holds "=": ${program}`);
  const unnamed = passedOn.find((name) => !VARIABLE_NAME.test(name));
  if (unnamed !== undefined) throw new Error(`Not a variable's name: ${JSON.stringify(unnamed)}`);
  const shim = join(folder, AGENT_COMMAND);
  // `${NAME+"NAME=$NAME"}` is one word when the terminal or the launch set NAME, and none when not.
  const whenSet = (name: string) => `\${${name}+"${name}=$${name}"}`;
  const given = Object.entries(environment).map(([name, value]) => shellWord(`${name}=${value}`));
  const words = [
    '/usr/bin/env',
    '-i',
    ...TERMINAL_VARIABLES.map(whenSet),
    ...given,
    ...passedOn.map(whenSet),
    '"$@"',
  ];
  // Each added variable goes before the program as one `NAME=value` word, which env sets after
  // the given ones; a name that is none (a launch no guard read) stops the shim before any eval.
  const script = [
    '#!/bin/sh',
    `set -- ${shellWord(program)} "$@"`,
    `for name in $${ADDED_VARIABLES}; do`,
    `  case $name in ''|[0-9]*|*[!A-Za-z0-9_]*) echo "Not a variable's name: $name" >&2; exit 70;; esac`,
    '  eval "set -- \\"\\$name=\\$$name\\" \\"\\$@\\""',
    'done',
    `exec ${words.join(' ')}`,
  ];
  writeFileSync(shim, `${script.join('\n')}\n`);
  chmodSync(shim, 0o700);
  return shim;
}

/**
 * Finds the program a command names as `execvp` would on a `PATH`, an empty
 * entry being the working folder.
 *
 * @returns Its path, or `undefined` when no entry holds it.
 */
function onPath(command: string, path: string | undefined, workFolder: string): string | undefined {
  if (command.includes('/')) return resolve(workFolder, command);
  return (path ?? '')
    .split(':')
    .map((entry) => join(resolve(workFolder, entry || '.'), command))
    .find(isExecutableFile);
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Takes the write permission from the settings file of a launch, when it is
 * one inside the root: the guard lets a settings file pass only once nobody
 * can write it, so that what the agent reads is what was checked.
 */
function makeSettingsReadOnly(args: readonly string[], root: string): void {
  const separator = args.indexOf('--');
  const options = separator === -1 ? args : args.slice(0, separator);
  // The driver's settings and its MCP configuration: each a file of the launch's own.
  for (const option of ['--settings', '--mcp-config']) {
    const at = options.indexOf(option);
    const file = at === -1 ? undefined : options[at + 1];
    if (file !== undefined && isAbsolute(file) && isInside(file, root)) chmodSync(file, 0o400);
  }
}
