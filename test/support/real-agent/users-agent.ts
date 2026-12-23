import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { ClaudeCodeSetup } from '../../../src/claude-code/index.ts';
import { shellWord } from '../../../src/claude-code/shell-word.ts';
import { runProgram } from '../../../src/server/program-run.ts';
import {
  connectionArguments,
  socketNameFor,
} from '../../../src/server/session-host/tmux-commands.ts';
import { createTmuxSessionHost } from '../../../src/server/session-host/tmux-session-host.ts';
import { type AgentSession, sessionOf } from '../agent-session.ts';
import { pinnedAgentBinary } from './binary.ts';
import {
  AGENT_MODEL,
  type AgentApi,
  type AgentFolders,
  agentEnvironment,
  onlyTheseVariables,
} from './environment.ts';
import { type AgentLaunch, assertStaysLocal, confinementProblem } from './guard.ts';
import { liveVariableRules, VARIABLE_RULES, type VariableRule } from './launch-rules.ts';
import { createAgentFolders, tearDownRun } from './run-root.ts';

/** The run's own site over TLS. */
interface SiteOverTls {
  /** Its origin: see `endpoint` of the guard's `AgentLaunch`. */
  readonly endpoint: `https://${string}`;
  /** The port the site also listens on in plain `http:`. */
  readonly plainPort: number;
  /** The site's certificate, as PEM: kept in a file of the run's, which the agent is told of. */
  readonly certificate: string;
}

/** A site of this machine's without TLS, which has no certificate to show. */
interface SiteWithoutTls {
  /** Its origin: see `endpoint` of the guard's `AgentLaunch`. */
  readonly endpoint: `http://${string}`;
  readonly plainPort?: never;
  readonly certificate?: never;
}

/** What an agent a user starts is given. */
export type UsersAgentOptions = (SiteOverTls | SiteWithoutTls) & {
  /** The API it talks to. */
  readonly api: AgentApi;
  /** The program run as the agent; the binary the suite names by default. */
  readonly program?: string;
  /** Variables beside its recipe, each of which the launch rules must let pass; none by default. */
  readonly variables?: Readonly<Record<string, string>>;
  /** Whether its screens are kept out of a failed test's timeline: see `SessionPlace`. */
  readonly isPrivate?: boolean;
};

/** Where a run of the program works. */
export interface UsersFolder {
  /** Another folder of the run's than the work folder. */
  readonly folder?: string;
}

/** What a test chooses about one start of an agent. */
export interface UsersStart extends UsersFolder {
  /** The conversation to go on with; a new one by default. */
  readonly resume?: string;
  /** How long after its start, in milliseconds, its terminal ends itself, whoever still runs then; never by default. */
  readonly endsItselfAfterMs?: number;
}

/**
 * An agent started as a user starts it, by the commands a page shows and no
 * cockpit: no driver and no settings on its command line. Every run of its
 * program is judged by the guard just before it: the files it would read
 * then, not those of the setup.
 */
export interface UsersAgent extends AgentFolders {
  /** The file of the site's certificate, in a folder of its own; none is there for a site without TLS. */
  readonly certificateFile: string;
  /**
   * Does what a user does once: keeps their token, in the bytes `keepToken`
   * writes, then runs `addEntry` in the work folder.
   *
   * @throws Error with the guard's reason: nothing is run then.
   */
  setUp(commands: ClaudeCodeSetup['commands'], token: string): Promise<void>;
  /** Keeps the user's token alone, over the one kept before, in the bytes `keepToken` writes. */
  keepToken(commands: ClaudeCodeSetup['commands'], token: string): Promise<void>;
  /**
   * Runs one of the commands that is over at once (`claude mcp …`), in the
   * work folder or the one given.
   *
   * @returns What it wrote.
   * @throws Error with the guard's reason: nothing is run then; or with what
   * the command wrote when it failed.
   */
  run(command: string, where?: UsersFolder): Promise<string>;
  /**
   * Runs the command that starts the agent, in the work folder or the one
   * given and a terminal of its own, with the conversation's id and the model
   * added.
   * Nobody trusted the folder before: the agent asks first, as a user's does.
   *
   * @throws Error with the guard's reason: nothing is run then.
   */
  start(command: string, options?: UsersStart): Promise<AgentSession>;
  /**
   * Tells why the agent, started now by a command, would not be confined as a
   * session of the cockpit's is; nothing when it would be. Nothing is run.
   */
  confinementProblem(command: string): Promise<string | undefined>;
  /** Ends every session, waits until they are gone and removes the root. Safe to call twice. */
  close(): Promise<void>;
}

const runFile = promisify(execFile);

const TERMINAL_SIZE = { columns: 120, rows: 40 };

/**
 * The API a command of a live run is told of, in place of the real one and
 * with the scripted API's key: a port of the system's own, where nobody listens.
 */
const NOBODYS_API: AgentApi = { kind: 'scripted', origin: 'http://127.0.0.1:9' };

/** The variables a run of the program is given, and the table they are judged by. */
interface Surroundings {
  readonly environment: Readonly<Record<string, string>>;
  readonly rules: Readonly<Record<string, VariableRule>>;
}

/**
 * Makes the folders of an agent a user starts. Nothing runs yet.
 *
 * @returns The agent; the caller closes it, whatever the test's outcome.
 */
export async function usersAgent(options: UsersAgentOptions): Promise<UsersAgent> {
  const { api, program = pinnedAgentBinary(), isPrivate = false } = options;
  const { endpoint, plainPort, certificate } = options;
  const folders = await createAgentFolders(['folder-trust']);
  const certificateFile = join(folders.root, 'site', 'site.pem');
  if (certificate !== undefined) {
    await mkdir(dirname(certificateFile));
    await writeFile(certificateFile, certificate);
  }
  const environmentAt = (at: AgentApi, more: Readonly<Record<string, string>> = {}) => ({
    ...agentEnvironment(folders, at),
    ...(certificate === undefined ? {} : { NODE_EXTRA_CA_CERTS: certificateFile }),
    ...more,
  });
  const forSessions: Surroundings = {
    environment: environmentAt(api, options.variables),
    rules: api.kind === 'scripted' ? VARIABLE_RULES : liveVariableRules(api.token),
  };
  // The real model's token is of no use to a command that starts no session.
  const forCommands: Surroundings =
    api.kind === 'scripted'
      ? forSessions
      : { environment: environmentAt(NOBODYS_API), rules: VARIABLE_RULES };

  const appName = `users-agent-${randomUUID()}`;
  const host = createTmuxSessionHost({ appName });
  const processIds: number[] = [];
  const closing = new AbortController();
  let starts = 0;
  let closed: Promise<void> | undefined;

  const launchOf = (
    args: readonly string[],
    workFolder: string,
    { environment }: Surroundings,
  ): AgentLaunch => {
    const site = plainPort === undefined ? { endpoint } : { endpoint, plainPort };
    return { environment, args, workFolder, root: folders.root, ...site };
  };
  const judge = (args: readonly string[], workFolder: string, given: Surroundings): void =>
    assertStaysLocal(launchOf(args, workFolder, given), undefined, given.rules);
  /** The arguments of a session: the command's own, the conversation and the model. */
  const sessionArguments = async (
    command: string,
    conversation: readonly string[],
  ): Promise<string[]> => [...(await wordsOf(command)), ...conversation, '--model', AGENT_MODEL];

  async function keepToken(commands: ClaudeCodeSetup['commands'], token: string): Promise<void> {
    const file = join(folders.home, tokenFileOf(commands));
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    // As `keepToken` does: an agent that reads it meanwhile reads the old token or the new.
    await writeFile(`${file}.new`, `{"Authorization":"Bearer ${token}"}\n`, { mode: 0o600 });
    await rename(`${file}.new`, file);
  }

  async function run(
    command: string,
    { folder = folders.workFolder }: UsersFolder = {},
  ): Promise<string> {
    const args = await wordsOf(command);
    judge(args, folder, forCommands);
    const { ending } = await runProgram({
      command: program,
      args,
      environment: forCommands.environment,
      directory: folder,
      signal: closing.signal,
    });
    if (ending.status !== 0) {
      throw new Error(
        `claude ${args.slice(0, 2).join(' ')} failed (${ending.startFailure ?? ending.status}): ${ending.output}${ending.errors}`,
      );
    }
    return ending.output;
  }

  /**
   * Has the terminal's own server end itself after a time, whatever became
   * of this process by then: a job of the server's, which ends with it.
   */
  async function armTheEnd(afterMs: number): Promise<void> {
    const end = `setTimeout(() => process.kill(#{pid}), ${afterMs})`;
    await runFile('tmux', [
      ...connectionArguments(socketNameFor(appName)),
      'run-shell',
      '-b',
      // By `exec`: a shell that waited for it would outlive the server.
      `exec ${shellWord(process.execPath)} -e ${shellWord(end)}`,
    ]);
  }

  return {
    ...folders,
    certificateFile,
    run,
    keepToken,
    async setUp(commands, token) {
      await keepToken(commands, token);
      await run(commands.addEntry);
    },
    async start(command, { resume, endsItselfAfterMs, folder = folders.workFolder } = {}) {
      const id = resume ?? randomUUID();
      const args = await sessionArguments(command, [
        resume === undefined ? '--session-id' : '--resume',
        id,
      ]);
      judge(args, folder, forSessions);
      starts += 1;
      const name = `agent-${starts}`;
      await host.start({
        name,
        folder,
        command: program,
        args,
        environment: onlyTheseVariables(forSessions.environment, process.env),
        size: TERMINAL_SIZE,
      });
      if (endsItselfAfterMs !== undefined) {
        await armTheEnd(endsItselfAfterMs).catch(async (error: unknown) => {
          // It would run on with nobody to end it.
          await host.shutDown();
          throw error;
        });
      }
      const session = sessionOf(host, {
        name,
        id,
        configFolder: folders.configFolder,
        isPrivate,
      });
      // Remembered for the teardown. An agent that exited at once has none: its session's end tells.
      await session.processId().then(
        (pid) => processIds.push(pid),
        () => undefined,
      );
      return session;
    },
    async confinementProblem(command) {
      const args = await sessionArguments(command, ['--session-id', randomUUID()]);
      return confinementProblem(launchOf(args, folders.workFolder, forSessions));
    },
    close() {
      closing.abort();
      closed ??= tearDownRun({
        endSessions: () => host.shutDown(),
        processIds,
        root: folders.root,
      });
      return closed;
    },
  };
}

/** What stands for the agent as its command's words are read: it writes each, and nothing runs. */
const WRITES_ITS_WORDS = `claude() { for word; do printf '%s\\0' "$word"; done; }`;

/**
 * Reads a command as a shell does, which gives the agent these arguments:
 * by a shell that finds no program, so that the command's words are judged
 * before anything of it runs.
 */
async function wordsOf(command: string): Promise<string[]> {
  const { stdout } = await runFile('/bin/sh', ['-e', '-c', `${WRITES_ITS_WORDS}\n${command}`], {
    env: { PATH: '/nonexistent' },
  });
  return stdout.split('\0').slice(0, -1);
}

/** The token's file, from the home, as the command that forgets it names it. */
function tokenFileOf({ forgetToken }: ClaudeCodeSetup['commands']): string {
  const file = /^rm -f ~\/(\S+)$/.exec(forgetToken)?.[1];
  if (file === undefined) throw new Error(`Not the command that forgets a token: ${forgetToken}`);
  return file;
}
