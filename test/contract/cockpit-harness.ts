import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { type ClaudeCodeOptions, claudeCode } from '../../src/claude-code/index.ts';
import {
  type Conversation,
  type Driver,
  type DriverEvent,
  HOOKS_PATH,
  type HookRequest,
  type LaunchCommand,
  type ProgramEnding,
} from '../../src/server/driver.ts';
import {
  type Cockpit,
  type CockpitOptions,
  createCockpit,
  type Job,
} from '../../src/server/index.ts';
import { createTmuxSessionHost } from '../../src/server/session-host/tmux-session-host.ts';
import type { ChannelShape } from '../../src/shared/channel-shape.ts';
import type { Session, SessionState } from '../../src/shared/session.ts';
import { terminalPath } from '../../src/shared/wire.ts';
import { type AgentSession, sessionOf } from '../support/agent-session.ts';
import type { HOUSE } from '../support/channel-client.ts';
import { cameTrue, eventually } from '../support/eventually.ts';
import { type FakeApi, type FakeApiOptions, startFakeApi } from '../support/fake-api/index.ts';
import { recordHooksReceived } from '../support/hooks/hooks-received.ts';
import { recordHookPayload } from '../support/hooks/payload-recording.ts';
import { startNodeHttpApp } from '../support/node-http-app.ts';
import { PATIENCE, POLL } from '../support/patience.ts';
import { agentFoldersOutside, tearDownRun } from '../support/real-agent/run-root.ts';
import {
  type RealAgentShim,
  type RealAgentShimOptions,
  startRealAgentShim,
} from '../support/real-agent/shim.ts';
import { runAll } from '../support/run-all.ts';
import { noteHook, noteState } from '../support/timeline.ts';
import { openedSocket } from '../support/wire-client.ts';
import { assertNoUnexpectedPath, inputBoxText } from './harness.ts';
import { type KeyLog, startKeyLog } from './key-log.ts';

/**
 * A cockpit as an app makes one, with the Claude Code driver, running the
 * pinned agent against the scripted API: the driver's own launch, settings
 * and hooks, the core's own listener and its token checks. Only `claude`
 * on the server's `PATH` is the test's (a shim that runs the pinned binary
 * with the recipe's variables), and every launch passes the real-agent
 * guard before the cockpit starts it.
 */
export interface ContractCockpit<C extends ChannelShape = typeof HOUSE> {
  /** The app's name: its channel's server, which the agent's tool names carry (`mcp__<name>__<message>`). */
  readonly name: string;
  /**
   * The cockpit's channel, of the declaration the test gave: {@link HOUSE}'s
   * for the rows that name none. The one {@link restart} made, once it did.
   */
  readonly channel: Cockpit<C>['channel'];
  /** The scripted double of the API the agent talks to. */
  readonly api: FakeApi;
  /** The cockpit: the one {@link restart} made, once it did. */
  readonly cockpit: Cockpit;
  /**
   * Restarts the cockpit as an app's new process does: closes it, its
   * sessions going on in tmux, then creates one anew with the same name,
   * state folder, driver (this recording one: the hooks it reads, what it
   * follows and the timeline go on), jobs and app port, served by the same
   * app. {@link cockpit} names the new one from then on, and the teardown
   * ends it.
   *
   * @param options - `beforeStart` is waited for between the close and the
   * new cockpit: what the agent does as the old one goes (a dialog it draws
   * once its hook is dropped), which an app's new process, slower to start
   * than this one, would find done.
   * @returns Once the new cockpit was created.
   * @throws What `createCockpit` throws; the closed cockpit stays the one named then.
   */
  restart(options?: { readonly beforeStart?: () => Promise<void> }): Promise<void>;
  /** The folder the sessions work in: the cockpit's `directory`. */
  readonly workFolder: string;
  /** The run's temporary root, which holds the other folders. */
  readonly root: string;
  /** The agent's configuration folder, where the person's own settings are. */
  readonly configFolder: string;
  /** The `PATH` of the server's process: the shim's folder first, so that `claude` is the shim. */
  readonly serverPath: string;
  /** The cockpit's state folder, the app's `stateDirectory`: a state root no session may reach. */
  readonly stateFolder: string;
  /** The agent's `HOME`, where the person's own files are. */
  readonly home: string;
  /** The port of the app's browser-facing server, which the cockpit denies every session's sandbox. */
  readonly appPort: number;
  /**
   * Every hook request the driver was given to read, in order of arrival.
   * The listener gives the driver only a request that carried the
   * session's token in its `Authorization` header.
   */
  readonly hooksRead: readonly HookRequest[];
  /**
   * The body of every hook request the cockpit's listener received, in
   * order of arrival, before the core read it: what the agent sent. The
   * core reads a hook only while its session is listened, so a hook that
   * arrives once the session ended (a command hook's report outrun by
   * `SessionEnd`) is here and not in {@link hooksRead}.
   */
  readonly hooksReceived: readonly unknown[];
  /**
   * Every write the cockpit made into its sessions' terminals so far, in
   * order: the arguments of each tmux `send-keys` it ran, keys, text and
   * bytes alike. The test's own, through {@link terminal}, are not among them.
   */
  keysSent(): string[][];
  /**
   * Holds the next reading of the agent's record the cockpit makes: its
   * entries are given up to the one at this index, then wait until the
   * test opens the gate it returns.
   */
  holdRecordReading(before: number): () => void;
  /** Every command the driver gave the cockpit to launch. */
  readonly launches: readonly LaunchCommand[];
  /** How each one-shot call's agent ended, as the driver was given it to read, in order. */
  readonly oneShotEndings: readonly ProgramEnding[];
  /** Every conversation the cockpit had the driver follow, in order. */
  readonly conversationsFollowed: readonly Conversation[];
  /** Every conversation the cockpit asked the driver whether it can resume, in order. */
  readonly askedToResume: readonly Conversation[];
  /**
   * What the cockpit saw of its sessions, in order: each hook the driver
   * was given to read, and each session as it changed state.
   */
  readonly timeline: readonly Moment[];
  /**
   * Runs the job {@link SAY}: one session, of the key given, on the prompt given.
   *
   * @param key - The session's key; {@link SAID_KEY} by default.
   * @returns What the cockpit's run resolved with.
   */
  say(prompt: string, key?: string): ReturnType<Cockpit['run']>;
  /**
   * Runs a job through the cockpit, as an app does: {@link SAY} or one of
   * the test's own.
   *
   * @returns What the cockpit's run resolved with.
   */
  run(...call: Parameters<Cockpit['run']>): ReturnType<Cockpit['run']>;
  /**
   * Sends a prompt to a unit of work through the cockpit, as an app does.
   *
   * @returns What the cockpit's send resolved with.
   */
  send(...call: Parameters<Cockpit['send']>): ReturnType<Cockpit['send']>;
  /**
   * Opens a unit of work through the cockpit, as an app does.
   *
   * @returns What the cockpit's open resolved with.
   */
  open(...call: Parameters<Cockpit['open']>): ReturnType<Cockpit['open']>;
  /**
   * Interrupts the turn of a unit of work's session through the cockpit, as an app does.
   *
   * @returns What the cockpit's interrupt resolved with.
   */
  interrupt(key: string): ReturnType<Cockpit['interrupt']>;
  /**
   * Ends a unit of work's session through the cockpit, as an app does.
   *
   * @returns What the cockpit's end resolved with.
   */
  end(key: string): ReturnType<Cockpit['end']>;
  /**
   * Attaches a terminal to a session of a key through the cockpit, as the
   * page's mounted terminal does: a WebSocket of the app's server, with
   * the app's token, at the size a session is launched at.
   *
   * @returns Once the session's host counts the terminal: its detach,
   *   which closes the socket and resolves once the host no longer counts it.
   * @throws Error when the host does not count it within the bound.
   */
  attachTerminal(key: string): Promise<() => Promise<void>>;
  /**
   * Gives the conversation a session of a key was last launched with.
   *
   * @throws Error when no session of the key was launched.
   */
  conversationOf(key: string): string;
  /** The states the session of a key went through, each once, in order, as the cockpit's following told them. */
  states(key: string): SessionState[];
  /**
   * Waits until the session of a key is in a state.
   *
   * @returns The session as listed then.
   * @throws Error when it takes too long, or the agent sent a request the test scripted no answer for.
   */
  sessionIn(key: string, state: SessionState): Promise<Session>;
  /**
   * Gives the terminal of a session, to type into and read, as a person at
   * the mounted terminal would.
   *
   * @param key - The session's key.
   * @param conversationId - Its conversation's id, where its transcript is read.
   */
  terminal(key: string, conversationId?: string): AgentSession;
  /**
   * Submits a text typed into a session's terminal as a person and the
   * driver do: Enter, a few seconds for the hook that confirms it, Enter
   * again while the text stays in the input box, up to three times.
   *
   * @param confirmation - The hook that tells the text was taken: `UserPromptSubmit` by default.
   * @returns The hook's payload.
   * @throws Error when the box still holds the text after the last Enter.
   */
  submitInTerminal(key: string, text: string, confirmation?: string): Promise<HookPayload>;
  /**
   * Submits the text a session's input box holds already, as
   * {@link submitInTerminal} does once it typed it.
   *
   * @param text - What the box holds.
   */
  submitInputBoxInTerminal(key: string, text: string, confirmation?: string): Promise<HookPayload>;
  /**
   * Ends a session as a person does in its terminal: `/exit`, submitted as
   * the driver submits, Enter again while it stays in the input box.
   *
   * @returns The session, `ended`.
   */
  exitByItself(key: string, conversationId: string): Promise<Session>;
  /**
   * Ends a session's agent with SIGKILL, as a crash or a machine that
   * stops does: the agent saves nothing on its way out.
   *
   * @returns The session, `ended`.
   */
  killAgent(key: string): Promise<Session>;
}

/** A hook's payload, as the driver read it. */
export type HookPayload = Record<string, unknown>;

/**
 * One thing the cockpit saw of its sessions: a hook read, what the driver
 * told outside the hooks of a conversation it follows, or a session's new
 * state.
 */
export type Moment =
  | { readonly hook: HookPayload }
  | { readonly told: readonly DriverEvent[] }
  | { readonly session: Session };

/** The key of a session the job {@link SAY} runs when the test names none. */
export const SAID_KEY = 'say';

const sayArgs = z.object({ prompt: z.string(), key: z.string() });

/** The job every test may run: the prompt as it is given, on the key given. */
export const SAY = {
  id: 'say',
  title: 'Say something',
  args: sayArgs,
  key: ({ key }: z.output<typeof sayArgs>) => key,
  prompt: ({ prompt }: z.output<typeof sayArgs>) => prompt,
} satisfies Job<typeof sayArgs>;

const ENTER_PRESSES = 3;

/** The size a terminal is attached at: a session's own until one attaches, so that its screen keeps its rows. */
const ATTACHED_SIZE = { columns: 120, rows: 40 } as const;

/** The token the cockpit's link carries now: the app's, which the page is given. */
function tokenOf(cockpit: Cockpit): string {
  return new URL(cockpit.link('http://127.0.0.1/')).hash.replace('#cockpit=', '');
}

/** Waits until the terminals a session's host counts attached pass a test. */
function attachedCount(
  host: ReturnType<typeof createTmuxSessionHost>,
  key: string,
  passes: (count: number) => boolean,
): Promise<void> {
  return eventually(
    async () => {
      const count = await host.countAttached(key);
      if (!passes(count)) throw new Error(`The host counts ${count} terminals attached to ${key}.`);
    },
    undefined,
    PATIENCE.condition,
  );
}

/** The run's folders, for a test that builds its options from them. */
export type CockpitFolders = Pick<RealAgentShim, 'root' | 'home' | 'configFolder' | 'workFolder'>;

/** What a test chooses of the cockpit it starts. */
export interface ContractCockpitOptions<C extends ChannelShape = typeof HOUSE> {
  /**
   * The driver's options, as an app gives them, or built from the run's
   * folders (a plugin's folder among them): none by default.
   */
  readonly driver?: ClaudeCodeOptions | ((folders: CockpitFolders) => ClaudeCodeOptions);
  /**
   * The folder the cockpit's sessions work in, its `directory`, made by the
   * test from the run's folders: the work folder, trusted in the agent's
   * configuration, by default.
   */
  readonly directory?: (folders: CockpitFolders) => string;
  /**
   * What the shim is made with: the pieces of the recipe left out, the
   * variables it gives the agent, those it passes on from the launch.
   */
  readonly shim?: RealAgentShimOptions;
  /**
   * The person's own settings (the user's `settings.json` of the agent's
   * configuration folder), which the agent reads beside the driver's and
   * the guard checks as it checks them: none by default.
   */
  readonly personsSettings?: Readonly<Record<string, unknown>>;
  /**
   * The address the app's server listens on: `127.0.0.1` by default; `::`
   * for every address of the machine, both families, where a sandboxed
   * command could reach it by any of them were it not denied.
   */
  readonly appAddress?: string;
  /** The app's jobs beside {@link SAY}: none by default. */
  readonly jobs?: readonly Job[];
  /** Whether an MCP server's input requests are offered to the app: the cockpit's default when left out. */
  readonly elicitations?: 'terminal' | 'app';
  /** The app's channel: none by default; most rows declare {@link HOUSE}, a row of its own declaration gives it. */
  readonly channel?: C;
  /**
   * How the API's double tells side requests: by default a request that
   * offers no tools, which a one-shot call's text request is too; its rows
   * count every request as the call's own.
   */
  readonly api?: Pick<FakeApiOptions, 'isSideRequest'>;
}

/**
 * The person's own settings that turn the sandbox on, as a person does (the
 * driver turns it on only when the app asks, with `claudeCode({ sandbox })`):
 * a command it cannot run in fails, never runs unconfined.
 */
export const PERSONS_SANDBOX = { sandbox: { enabled: true, failIfUnavailable: true } };

/**
 * The person's own acceptance of the warning a session in
 * `bypassPermissions` opens with, given once as a person does.
 */
export const BYPASS_ACCEPTED = { skipDangerousModePermissionPrompt: true };

/**
 * The API the harness's agents talk to: the scripted double, as every
 * contract row has it, or Anthropic's own, logged in by the run's token, for
 * the live suite alone (`test/live/`).
 */
export type HarnessApi =
  | { readonly kind: 'scripted'; readonly api: FakeApi }
  | { readonly kind: 'anthropic'; readonly token: string };

/** The harness's cockpit, whichever API its agents talk to: {@link ContractCockpit} without the double. */
export type HarnessCockpit<C extends ChannelShape = typeof HOUSE> = Omit<ContractCockpit<C>, 'api'>;

/** What the harness's waits read of the API: a request nothing scripted fails them at once. */
interface ApiWatch {
  assertNothingUnexpected(): void;
  unexpectedRequest(): Promise<Error>;
}

/** The watch of Anthropic's API: every request is the model's own, none unexpected. */
const NOTHING_UNEXPECTED: ApiWatch = {
  assertNothingUnexpected: () => {},
  unexpectedRequest: () => new Promise<Error>(() => {}),
};

/**
 * Starts a cockpit with the Claude Code driver for the running test, and
 * ends it when the test finishes, passed or failed: the cockpit, its tmux
 * server, the agents' processes, the temporary root, the server's
 * variables the test changed, the API's double — each of them, whatever the
 * others did. The test then fails if the agent sent a request nothing
 * scripted, or left something outside its root.
 *
 * @param options - See {@link ContractCockpitOptions}.
 */
export async function startContractCockpit<C extends ChannelShape = typeof HOUSE>(
  options: ContractCockpitOptions<C> = {},
): Promise<ContractCockpit<C>> {
  const api = await startFakeApi(options.api);
  const cockpit = await startHarnessCockpit({ kind: 'scripted', api }, options);
  // The same object, its getters kept: the double added beside them.
  return Object.assign(cockpit, { api });
}

/**
 * Starts the harness's cockpit on an API, as {@link startContractCockpit}
 * says; the scripted double's own checks run only on it. The live suite
 * starts it on Anthropic's API (`test/live/live-harness.ts`).
 *
 * @param source - The API the agents talk to.
 * @param options - See {@link ContractCockpitOptions}; its `api` is the double's own.
 */
export async function startHarnessCockpit<C extends ChannelShape = typeof HOUSE>(
  source: HarnessApi,
  options: Omit<ContractCockpitOptions<C>, 'api'> = {},
): Promise<HarnessCockpit<C>> {
  const closers: (() => Promise<void>)[] = [];
  const finalChecks: (() => void)[] = [];
  onTestFinished(() => runAll([...closers.reverse(), ...finalChecks]));
  let api: ApiWatch = NOTHING_UNEXPECTED;
  if (source.kind === 'scripted') {
    const double = source.api;
    api = double;
    closers.push(() => double.close());
    finalChecks.push(
      () => double.assertNothingUnexpected(),
      () => assertNoUnexpectedPath(double),
    );
  }
  const shim = await startRealAgentShim(
    source.kind === 'scripted'
      ? { kind: 'scripted', origin: source.api.baseUrl }
      : { kind: 'anthropic', token: source.token },
    options.shim,
  );
  // Last of all, and also when the cockpit never started (its options refused): no root is left behind.
  closers.push(() => rm(shim.root, { recursive: true, force: true, maxRetries: 5 }));
  finalChecks.push(() => {
    const left = agentFoldersOutside(shim.root);
    if (left.length > 0)
      throw new Error(`The agent left folders outside its root: ${left.join(', ')}`);
  });
  closers.push(async () => void vi.unstubAllEnvs());
  const keyLog = startKeyLog(shim.root);
  serveFrom(shim, keyLog);
  if (options.personsSettings !== undefined) {
    writeFileSync(
      join(shim.configFolder, 'settings.json'),
      JSON.stringify(options.personsSettings),
    );
  }

  const hooksRead: HookRequest[] = [];
  const listenerPorts = new Set<number>();
  const received = recordHooksReceived(HOOKS_PATH, (port) => listenerPorts.has(port));
  closers.push(async () => received.stop());
  const launches: LaunchCommand[] = [];
  const launchedKeys: string[] = [];
  const conversationsFollowed: Conversation[] = [];
  const askedToResume: Conversation[] = [];
  const conversations = new Map<string, string>();
  const timeline: Moment[] = [];
  const readingHolds: DriverRecord['readingHolds'][number][] = [];
  const name = `contract-cockpit-${randomUUID()}`;
  // The test's own keys go through the real tmux, so that the log holds only the cockpit's.
  const host = createTmuxSessionHost({ appName: name, executable: keyLog.realTmux });
  const processIds: number[] = [];
  // The app's browser-facing server, on the neutral handler: it listens
  // first, then gives the cockpit its port, as an app does.
  const app = await startNodeHttpApp(options.appAddress ?? '127.0.0.1');
  closers.push(() => app.close());
  const driverOptions =
    typeof options.driver === 'function' ? options.driver(shim) : options.driver;
  const directory = options.directory?.(shim) ?? shim.workFolder;
  // Any declaration's cockpit, as the harness keeps it; the tests read its channel as their declaration's.
  const cockpitOptions: CockpitOptions<ChannelShape | undefined> = {
    name,
    directory,
    driver: recorded(shim.guarded(claudeCode(driverOptions)), {
      hooksRead,
      listenerPorts,
      launches,
      launchedKeys,
      conversationsFollowed,
      askedToResume,
      conversations,
      timeline,
      appName: name,
      readingHolds,
    }),
    jobs: [SAY as unknown as Job, ...(options.jobs ?? [])],
    stateDirectory: shim.stateFolder,
    port: app.port,
    ...(options.elicitations === undefined ? {} : { elicitations: options.elicitations }),
    ...(options.channel === undefined ? {} : { channel: options.channel }),
  };
  let cockpit: Cockpit = await createCockpit<ChannelShape | undefined>(cockpitOptions);
  app.serve(cockpit);
  closers.push(() =>
    tearDownRun({
      endSessions: async () => {
        try {
          await cockpit.close();
        } finally {
          await host.shutDown();
        }
      },
      processIds,
      root: shim.root,
    }),
  );
  const following = followed(api, timeline);
  following.watch(cockpit);
  closers.push(async () => following.stop());

  /** Remembers the agent a key's session runs, for the teardown, which waits for it to exit. */
  const rememberAgentOf = async (key: string) => {
    const running = await host.processOf(key).catch(() => undefined);
    if (running !== undefined) processIds.push(running.pid);
  };
  const keysLaunchedSince = (index: number) => new Set(launchedKeys.slice(index));
  /** Waits for an operation on a key, then remembers the agent it may have launched. */
  async function launching<T>(key: string, operation: Promise<T>): Promise<T> {
    try {
      return await operation;
    } finally {
      await rememberAgentOf(key);
    }
  }
  const conversationOf = (key: string) => {
    const conversation = conversations.get(key);
    if (conversation === undefined) throw new Error(`No session of the key ${key} was launched.`);
    return conversation;
  };
  const terminal = (key: string, conversationId = conversationOf(key)) =>
    sessionOf(host, { name: key, id: conversationId, configFolder: shim.configFolder });

  return {
    get cockpit() {
      return cockpit;
    },
    async restart(restartOptions = {}) {
      following.stop();
      await cockpit.close();
      await restartOptions.beforeStart?.();
      cockpit = await createCockpit<ChannelShape | undefined>(cockpitOptions);
      app.serve(cockpit);
      following.watch(cockpit);
    },
    name,
    get channel() {
      return cockpit.channel as unknown as Cockpit<C>['channel'];
    },
    workFolder: directory,
    root: shim.root,
    configFolder: shim.configFolder,
    serverPath: process.env.PATH ?? '',
    stateFolder: shim.stateFolder,
    home: shim.home,
    appPort: app.port,
    hooksRead,
    hooksReceived: received.bodies,
    launches,
    oneShotEndings: shim.oneShotEndings,
    conversationsFollowed,
    askedToResume,
    timeline,
    say: (prompt, key = SAID_KEY) => launching(key, cockpit.run(SAY.id, { prompt, key })),
    async run(jobId, args, runOptions) {
      // The key is the job's: known once the run launched, from what the driver was given.
      const before = launches.length;
      try {
        return await cockpit.run(jobId, args, runOptions);
      } finally {
        for (const key of keysLaunchedSince(before)) await rememberAgentOf(key);
      }
    },
    send: (key, prompt) => launching(key, cockpit.send(key, prompt)),
    open: (key, openOptions) => launching(key, cockpit.open(key, openOptions)),
    keysSent: () => keyLog.writes(),
    holdRecordReading(before) {
      let open = () => {};
      const opened = new Promise<void>((resolve) => {
        open = resolve;
      });
      readingHolds.push({ before, opened });
      return open;
    },
    async attachTerminal(key) {
      const terminalSocket = await openedSocket(
        `${app.base.replace(/^http/u, 'ws')}${terminalPath(key)}`,
        { token: tokenOf(cockpit) },
      );
      terminalSocket.socket.send(JSON.stringify({ type: 'resize', ...ATTACHED_SIZE }));
      await attachedCount(host, key, (count) => count > 0);
      return async () => {
        terminalSocket.socket.close();
        await terminalSocket.closed;
        await attachedCount(host, key, (count) => count === 0);
      };
    },
    interrupt: (key) => cockpit.interrupt(key),
    end: (key) => cockpit.end(key),
    conversationOf,
    async killAgent(key) {
      const running = await host.processOf(key);
      if (running === undefined) throw new Error(`No agent of the key ${key} runs.`);
      process.kill(running.pid, 'SIGKILL');
      return following.sessionIn(key, 'ended');
    },
    states: following.states,
    sessionIn: (key, state) => following.sessionIn(key, state),
    terminal,
    async submitInTerminal(key, text, confirmation = 'UserPromptSubmit') {
      const session = terminal(key);
      await session.type(text);
      return submittedInTerminal({ session, hooksRead, text, confirmation, api });
    },
    submitInputBoxInTerminal: (key, text, confirmation = 'UserPromptSubmit') =>
      submittedInTerminal({ session: terminal(key), hooksRead, text, confirmation, api }),
    async exitByItself(key, conversationId) {
      const session = terminal(key, conversationId);
      // An end of this exit: the key's session may have ended before.
      const from = following.states(key).length;
      await session.type('/exit');
      for (let enters = 1; ; enters++) {
        await session.press('Enter');
        const ended = await following
          .sessionIn(key, 'ended', PATIENCE.submit, from)
          .catch(() => undefined);
        if (ended !== undefined) return ended;
        const box = inputBoxText(await session.screen().catch(() => ''));
        if (box === undefined || !box.includes('/exit') || enters === ENTER_PRESSES) {
          return following.sessionIn(key, 'ended', PATIENCE.agentStep, from);
        }
      }
    },
  };
}

/**
 * Waits until a session of the cockpit is in a state, at a moment of its
 * timeline after the one given: for a session that is in it again.
 *
 * @param from - The index in the timeline from which on to look.
 * @returns The session, as it was then.
 * @throws Error when it takes too long, or the agent sent a request the test scripted no answer for.
 */
export async function sessionAfter(
  cockpit: ContractCockpit,
  state: SessionState,
  from: number,
): Promise<Session> {
  return eventually(
    () => {
      const found = cockpit.timeline
        .slice(from)
        .flatMap((moment) => ('session' in moment ? [moment.session] : []))
        .find((session) => session.state === state);
      if (found === undefined) {
        throw new Error(
          `Waited ${PATIENCE.agentStep} ms for a session to be ${state} after moment ${from}.`,
        );
      }
      return found;
    },
    () => cockpit.api.assertNothingUnexpected(),
    PATIENCE.agentStep,
  );
}

/**
 * Gives the prompts the agent took since a point of the hooks the driver
 * read: what each `UserPromptSubmit` carried.
 *
 * @param cockpit - The contract cockpit.
 * @param from - How many of {@link ContractCockpit.hooksRead} to pass over.
 * @returns The prompts, in order.
 */
export function promptsSince(cockpit: ContractCockpit, from: number): unknown[] {
  return cockpit.hooksRead
    .slice(from)
    .map((request) => request.body as HookPayload)
    .filter((payload) => payload.hook_event_name === 'UserPromptSubmit')
    .map((payload) => payload.prompt);
}

/**
 * Gives the server's process the shim's variables, for the test: the driver
 * reads them there. The key log's `tmux` comes second on the `PATH`, after
 * the shim's folder, which holds the `claude` the driver must find first.
 */
function serveFrom(shim: RealAgentShim, keyLog: KeyLog): void {
  for (const [name, value] of Object.entries(shim.serverVariables)) vi.stubEnv(name, value);
  const [shimFolder = '', ...rest] = (shim.serverVariables.PATH as string).split(':');
  vi.stubEnv('PATH', [shimFolder, keyLog.folder, ...rest].join(':'));
}

/** What a recorded driver keeps. */
interface DriverRecord {
  readonly hooksRead: HookRequest[];
  /** The port of each listener the launches' hooks were given: the ports whose hooks are received. */
  readonly listenerPorts: Set<number>;
  readonly launches: LaunchCommand[];
  /** The key of each launch, in the order of {@link launches}. */
  readonly launchedKeys: string[];
  readonly conversationsFollowed: Conversation[];
  readonly askedToResume: Conversation[];
  /** The conversation each key was last launched with. */
  readonly conversations: Map<string, string>;
  readonly timeline: Moment[];
  /** The app's name: its channel's tools carry it. */
  readonly appName: string;
  /** The next readings of the record to hold, each before an entry until its gate opens. */
  readonly readingHolds: { readonly before: number; readonly opened: Promise<void> }[];
}

/** Whether a hook's payload is of a tool of the app's channel. */
function isChannelToolOf(appName: string, body: unknown): boolean {
  const tool = (body as { tool_name?: unknown } | undefined)?.tool_name;
  return typeof tool === 'string' && tool.startsWith(`mcp__${appName}__`);
}

/**
 * Gives a driver that keeps what it launched, every hook it read, every
 * conversation it followed and what it told of them, and every conversation
 * it was asked about; nothing of it changes.
 */
function recorded(driver: Driver, record: DriverRecord): Driver {
  return {
    ...driver,
    async launch(launch) {
      const command = await driver.launch(launch);
      record.launches.push(command);
      record.listenerPorts.add(Number(new URL(launch.hooks.url).port));
      record.launchedKeys.push(launch.key);
      record.conversations.set(launch.key, launch.conversationId);
      return command;
    },
    readHook(request) {
      record.hooksRead.push(request);
      noteHook(request.key, request.body);
      // The channel's tools carry the run's own random name: the agent's half records their shapes under a stable one.
      if (!isChannelToolOf(record.appName, request.body)) recordHookPayload(request.body);
      record.timeline.push({ hook: request.body as HookPayload });
      return driver.readHook(request);
    },
    follow(conversation, report) {
      record.conversationsFollowed.push(conversation);
      return driver.follow(conversation, (events) => {
        record.timeline.push({ told: events });
        report(events);
      });
    },
    canResume(conversation) {
      record.askedToResume.push(conversation);
      return driver.canResume(conversation);
    },
    async readRecord(conversation, options) {
      const reading = await driver.readRecord(conversation, options);
      const hold = reading === undefined ? undefined : record.readingHolds.shift();
      if (reading === undefined || hold === undefined) return reading;
      return (async function* held() {
        let index = 0;
        for await (const entry of reading) {
          if (index === hold.before) await hold.opened;
          index += 1;
          yield entry;
        }
      })();
    },
  };
}

interface TerminalSubmit {
  readonly session: AgentSession;
  readonly hooksRead: readonly HookRequest[];
  readonly text: string;
  readonly confirmation: string;
  readonly api: ApiWatch;
}

/** Submits what a session's input box holds, as {@link ContractCockpit.submitInTerminal} says. */
async function submittedInTerminal(submit: TerminalSubmit): Promise<HookPayload> {
  const { session, hooksRead, text, confirmation, api } = submit;
  const before = hooksRead.length;
  const confirmed = () =>
    hooksRead
      .slice(before)
      .map((request) => request.body as HookPayload)
      .find((payload) => payload.hook_event_name === confirmation);
  for (let enters = 1; ; enters++) {
    await session.press('Enter');
    const came = await cameTrue(
      () => {
        api.assertNothingUnexpected();
        return confirmed() !== undefined;
      },
      PATIENCE.submit,
      POLL.hooks,
    );
    const hook = confirmed();
    if (came && hook !== undefined) return hook;
    const box = inputBoxText(await session.screen());
    const stillHeld = box !== undefined && box.replace(/\s+/gu, '') === text.replace(/\s+/gu, '');
    if (!stillHeld || enters === ENTER_PRESSES) {
      throw new Error(
        `No ${confirmation} came for ${JSON.stringify(text)} after ${enters} Enters; the box holds ${JSON.stringify(box)}.`,
      );
    }
  }
}

interface Following {
  /** Follows a cockpit's sessions from now on, in place of any cockpit followed before; the states seen are kept. */
  watch(cockpit: Cockpit): void;
  states(key: string): SessionState[];
  /**
   * Waits until the session of a key is in a state.
   *
   * @param from - How many of the key's states to pass over: none by default.
   */
  sessionIn(key: string, state: SessionState, patienceMs?: number, from?: number): Promise<Session>;
  /** Stops following the cockpit followed now. */
  stop(): void;
}

/**
 * Follows a cockpit's sessions, keeping each key's states, each change on
 * the timeline: across a restart, the new cockpit's from where the old
 * one's left off.
 */
function followed(api: ApiWatch, timeline: Moment[]): Following {
  const seen = new Map<string, Session[]>();
  const waiters = new Set<() => void>();
  let stop = () => {};
  function watch(cockpit: Cockpit): void {
    stop();
    stop = cockpit.sessions.follow((sessions) => {
      for (const session of sessions) {
        const history = seen.get(session.key) ?? [];
        if (history.at(-1)?.state !== session.state) {
          seen.set(session.key, [...history, session]);
          noteState(session.key, session.state);
          timeline.push({ session });
        }
      }
      for (const waiter of waiters) waiter();
    });
  }

  function sessionIn(
    key: string,
    state: SessionState,
    patienceMs: number = PATIENCE.agentStep,
    from = 0,
  ): Promise<Session> {
    const found = () =>
      seen
        .get(key)
        ?.slice(from)
        .find((session) => session.state === state);
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(check);
      };
      const check = () => {
        const session = found();
        if (session === undefined) return;
        done();
        resolve(session);
      };
      const timer = setTimeout(() => {
        done();
        const states = (seen.get(key) ?? []).map((session) => session.state);
        reject(
          new Error(
            `Waited ${patienceMs} ms for the session ${key} to be ${state}; it went through: ${states.join(', ') || 'nothing'}.`,
          ),
        );
      }, patienceMs);
      void api.unexpectedRequest().then((failure) => {
        done();
        reject(failure);
      });
      waiters.add(check);
      check();
    });
  }

  return {
    watch,
    states: (key) => (seen.get(key) ?? []).map((session) => session.state),
    sessionIn,
    stop: () => stop(),
  };
}
