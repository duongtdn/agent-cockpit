import { join } from 'node:path';
import {
  type Confinement,
  type Conversation,
  type Driver,
  type DriverPart,
  type DriverSettings,
  HOOKS_PATH,
  type HookAddress,
  type Launch,
  type LaunchChannel,
  type LaunchCommand,
  type SessionNetwork,
} from '../server/driver.js';
import { writePrivateFile } from '../server/state/private-files.js';
import type { ChannelDenial } from '../shared/channel.js';
import { CockpitError, type Issue } from '../shared/cockpit-error.js';
import type { KeyRule } from '../shared/wire.js';
import { agentVersionReader } from './agent-version.js';
import { allowedDomainClashes } from './allowed-domains.js';
import { askOfOpenCall } from './ask-reading.js';
import { answerReply, INTERRUPT_REPLY } from './ask-replies.js';
import { readChannelDenials } from './channel-denials.js';
import { agentConfigFolder, keepsConversation, type TranscriptLookup } from './conversations.js';
import { createHookReader } from './hook-payloads.js';
import {
  AGENT_COMMAND,
  agentArguments,
  agentEnvironment,
  MAX_ARGUMENT_BYTES,
  sessionStartCommand,
} from './launching.js';
import { oneShotCommand, readOneShot } from './one-shot.js';
import {
  type CheckedOptions,
  type ClaudeCodeJobPart,
  type ClaudeCodeOptions,
  checkJobPart,
  checkOptions,
  laidOver,
  type PermissionMode,
  type PermissionRules,
} from './options.js';
import { personsFolderIssues, personsStartUpFiles } from './persons-files.js';
import { readRecord } from './record-reading.js';
import { readStanding } from './record-standing.js';
import { sandboxChecker } from './sandbox-check.js';
import {
  dialogWaitsForTheBox,
  readInputBox,
  readScreen,
  SCREEN_STATE_SIGNS,
} from './screen-reading.js';
import { settingsDocument } from './settings-document.js';
import { TESTED_RANGE } from './tested-range.js';
import { followTranscript } from './transcript-watch.js';
import { clearInputBox, promptAsTaken, typePrompt } from './typing.js';

/**
 * How a session is ended: SIGTERM, never `/exit`, which a person's draft
 * would turn into a prompt and background tasks into a dialog. The agent
 * exits within 0.6–1.4 s, its conversation resumable; the bound leaves it
 * room under load.
 */
const ENDING = { signal: 'SIGTERM', boundMs: 5_000 } as const;

/**
 * How a turn is stopped. A busy one: one Esc, never two, which on an empty
 * box open the rewind menu, a dialog no hook reports. The agent records the
 * interruption within 0.36 s on a loaded machine (an Esc before the model
 * answered, within 0.17 s, puts the prompt back into an empty box); the
 * bound leaves it about fourteen times that. One holding a
 * `PermissionRequest`: that hook denied with `interrupt`, no message, which
 * the agent would show nowhere; it closes the turn's other held hooks
 * within milliseconds and writes one marker. One waiting on a dialog no
 * hook holds: one Esc, the only way left. A question held on
 * `PreToolUse` (in `dontAsk`), which no reply stops: one Esc too, the busy
 * plan's, which closes the held hook.
 */
const INTERRUPTING = {
  busy: { keys: ['Escape'] },
  appAsk: { reply: INTERRUPT_REPLY },
  terminalAsk: { keys: ['Escape'] },
  boundMs: 5_000,
} as const;

/**
 * The modes the agent goes on in when a plan is approved into them
 * (`setMode`); it ignores any other, `bypassPermissions` and `plan` among
 * them, and goes on in `default`.
 */
const MODES_AFTER_A_PLAN: ReadonlySet<string> = new Set([
  'default',
  'acceptEdits',
  'auto',
  'dontAsk',
]);

/** The session's settings, which carry the token in the HTTP hooks' header. */
const SETTINGS_FILE = 'settings.json';

/** Where the `SessionStart` hook reports, with the token: its command line names only this file. */
const ADDRESS_FILE = 'hook-address.json';

/** The MCP configuration of the app's channel, which carries the token in its header. */
const MCP_CONFIG_FILE = 'mcp.json';

/**
 * The channel server's own timeout of a call, 30 days in milliseconds: it
 * wins over the agent's tool timeout, and a request waits for a person.
 */
const CHANNEL_TIMEOUT_MS = 2_592_000_000;

/**
 * Keeps a channel call that takes long in the agent's turn: Claude Code
 * otherwise moves a long MCP call to the background, and the model goes
 * on without its answer.
 */
const CHANNEL_VARIABLES = { CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0' } as const;

/** The form of a server name the agent writes into its tool names as it is. */
const TOOL_NAME_PART = /^[A-Za-z0-9_-]+$/;

/** The longest tool name the model's API takes. */
const MAX_TOOL_NAME = 128;

/**
 * Claude Code's one terminal key: Shift+Enter sends ESC CR, a line break in
 * its input box, where a terminal's bare CR would submit.
 */
const TERMINAL_KEYS: readonly KeyRule[] = [{ key: 'Enter', modifiers: ['shift'], send: '\x1b\r' }];

const SILENT_START_CAUSE =
  "Claude Code's SessionStart hook never reported: its hooks may be turned off " +
  '(disableAllHooks, or managed settings that allow only their own), or the agent ' +
  'stopped before it took input.';

/** How the app accepts an open session, and what it accepts: the end of every reason. */
const ACCEPTANCE =
  "With authorize, a token read from a browser's storage works from afar: " +
  'claudeCode({ acceptOpenNetwork: true }) accepts it.';

/**
 * Why a session in `bypassPermissions` reaches the network beyond the
 * allow-list: its sandbox's proxies let a command through without asking,
 * where `default` asks.
 */
const BYPASS_NETWORK_REASON =
  'In bypassPermissions, a sandboxed command of Claude Code reaches the network beyond the ' +
  "cockpit's allow-list without asking: the app's other addresses, other local ports, the " +
  "internet, and the person's files, a browser's stored token among them.";

/**
 * The modes whose sandboxed commands were seen to ask, or to be refused,
 * before each reach beyond the allow-list — whatever a command names in
 * its `allowed_domains`.
 */
const NETWORK_CONFINED_MODES: ReadonlySet<PermissionMode> = new Set([
  'default',
  'acceptEdits',
  'dontAsk',
]);

/**
 * Why a session in this mode reaches the network beyond the allow-list
 * without asking; none when its commands ask or are refused there.
 */
function networkReason(mode: PermissionMode): string | undefined {
  if (NETWORK_CONFINED_MODES.has(mode)) return undefined;
  return mode === 'bypassPermissions' ? BYPASS_NETWORK_REASON : namedHostsReason(mode);
}

/**
 * Why a session in `plan` or `auto` reaches the network beyond the
 * allow-list: a command may name hosts in its `allowed_domains`, and once
 * the command is approved — by `auto`'s server-side check, with no person
 * asked — they are reached with no ask of the network.
 */
function namedHostsReason(mode: PermissionMode): string {
  return (
    `In ${mode}, a sandboxed command of Claude Code was measured reaching hosts beyond the ` +
    "cockpit's allow-list with no ask of the network once the command naming them in its " +
    'allowed_domains is approved, which the server-side check of auto mode (run in plan too) ' +
    "does without asking the person: other local ports, the internet, and the person's files, a " +
    "browser's stored token among them."
  );
}

/**
 * Where the file tools of each mode that writes without asking the person
 * write so. The file tools run in the agent's process, outside the
 * sandbox, and a hook may run what they wrote; the other modes ask
 * (`default`), refuse (`dontAsk`) or write nothing (`plan`).
 */
const UNASKED_WRITES: Readonly<Partial<Record<PermissionMode, string>>> = {
  acceptEdits: 'inside the work folder',
  auto: 'wherever its server-side check approves',
  bypassPermissions: "anywhere but the files the cockpit's denies name",
};

/**
 * Why a session in this mode acts as the person through its file tools;
 * none when they write nothing the person was not asked about.
 */
function unaskedWritesReason(mode: PermissionMode): string | undefined {
  const where = UNASKED_WRITES[mode];
  if (where === undefined) return undefined;
  return (
    `In ${mode}, the file tools of Claude Code write files without asking the person, ${where}: ` +
    "a script written there runs outside the sandbox once a hook of the project's or the " +
    "person's runs it, and reaches what the person's own commands reach, a browser's stored " +
    'token among them.'
  );
}

/**
 * Creates the Claude Code driver, which `createCockpit` takes as its
 * `driver`. It launches `claude` from the `PATH` of the server's
 * environment, in the session's folder, with settings of its own written in
 * the cockpit's state folder: the hooks that report to the cockpit, the
 * app's permission rules (and a job's), the sandbox when the app asks for
 * it, and the lines that keep the agent from the cockpit's state, the
 * app's ports and the files it can name that start code at the agent's
 * next launch (settings, configuration files and `.mcp.json`, the hooks'
 * scripts, agents and skills of a `.claude` folder, the person's plugins,
 * agents and skills).
 *
 * A session in `default` or `dontAsk` counts as confined: its sandboxed
 * commands were seen to ask, or to be refused, beyond the cockpit's
 * allow-list, and its file tools ask before a write or refuse it. One in
 * `plan`, `auto` or `bypassPermissions` counts as open for its network (a
 * sandboxed command was seen to reach beyond the allow-list unasked), and
 * one in `acceptEdits`, `auto` or `bypassPermissions` for its writes (the
 * file tools write without asking the person, outside the sandbox, files a
 * hook may run): an app opened beyond loopback must accept an open mode.
 *
 * A launch with the sandbox asked for rejects with `CockpitError`
 * `sandbox-unavailable` when the agent would not find what the sandbox
 * needs (on Linux, `bwrap` and `socat` on its `PATH`), or `bwrap` cannot
 * make what it must (probed once per driver, nested as the agent's sandbox
 * does: an AppArmor-confined `bwrap` is caught here, not seen as a session
 * that ends at once): it never runs unsandboxed instead. A launch rejects
 * with `invalid-options` when its environment names a configuration folder
 * or a home its deny rules could miss (relative, or holding a character a
 * rule reads as its own), as `createCockpit` does.
 *
 * `claudeCode.job(…)` builds a job's driver part.
 *
 * @param options - See {@link ClaudeCodeOptions}: the permission mode
 * (`default` when left out), the permission rules, the acceptance of an
 * open mode, the model, the plugin, the sources of settings, whether
 * other MCP servers load, and the sandbox.
 * @returns The driver.
 * @throws `CockpitError` `invalid-options` when the options do not fit,
 * any other option among them.
 */
export const claudeCode: {
  (options?: ClaudeCodeOptions): Driver;
  /**
   * Builds a job's driver part, which the job carries as
   * `driver`: its permission mode replaces the app's, its rules are added
   * to the app's, its model is the sessions' own.
   *
   * @param part - The mode, the rules and the model, each optional.
   * @returns The part, as given.
   * @throws `CockpitError` `invalid-options`, with every issue found, when
   * it does not fit: anything else a job may not set among them.
   */
  job(part: ClaudeCodeJobPart): ClaudeCodeJobPart;
} = Object.assign(createDriver, { job: jobPart });

function createDriver(options?: ClaudeCodeOptions): Driver {
  const checked = checkOptions(options);
  const checkSandbox = sandboxChecker();
  return {
    terminalKeys: TERMINAL_KEYS,
    silentStartCause: SILENT_START_CAUSE,
    testedRange: TESTED_RANGE,
    agentVersion: agentVersionReader(TESTED_RANGE),
    checkPart: checkJobPart,
    environmentIssues: personsFolderIssues,
    networkOf: (part) => networkOf(checked, part),
    modeAfterPlan: (mode) =>
      MODES_AFTER_A_PLAN.has(mode)
        ? networkOf(checked, { permissionMode: mode as PermissionMode })
        : undefined,
    readScreen,
    screenStateSigns: SCREEN_STATE_SIGNS,
    readInputBox,
    dialogWaitsForTheBox,
    typePrompt,
    clearInputBox,
    promptFitsLaunch: (prompt) => Buffer.byteLength(prompt) <= MAX_ARGUMENT_BYTES,
    promptAsTaken,
    launchSettings: (part) => launchSettingsOf(checked, part),
    ending: ENDING,
    interrupting: INTERRUPTING,
    launch: async (launch) => {
      await refuseUnconfinableEnvironment(launch.environment);
      refuseAllowedDomainsOfTheApp(checked.sandbox?.allowedDomains, launch.confinement);
      if (checked.sandbox !== undefined) await checkSandbox(launch.environment);
      return launchSession(launch, checked);
    },
    readHook: createHookReader(),
    channelIssues,
    callRefOf,
    answerReply,
    follow: (conversation, report) =>
      followTranscript(
        {
          ...lookupOf(conversation),
          isNew: conversation.isNew,
          ...(conversation.from === undefined ? {} : { from: conversation.from }),
        },
        report,
      ).stop,
    canResume: (conversation) => keepsConversation(lookupOf(conversation)),
    readRecord: (conversation, options) => readRecord(lookupOf(conversation), options),
    readStanding: (conversation, options) => readStanding(lookupOf(conversation), options),
    askOfCall: askOfOpenCall,
    oneShotCommand,
    readOneShot,
  };
}

/**
 * Where the agent of a session keeps its conversation: the configuration
 * folder of the environment it was launched with, never the server's,
 * which may hold a `CLAUDE_CONFIG_DIR` the app hid from its sessions.
 */
function lookupOf({ conversationId, directory, environment }: Conversation): TranscriptLookup {
  return { configFolder: agentConfigFolder(environment), conversationId, directory };
}

/**
 * What reaches a launch: the mode, the rules and the model with the job's
 * part laid over the app's, and the app's plugin, sources of settings,
 * MCP servers and sandbox. An option left out is left out here too, so
 * that the settings read back from JSON as they were.
 */
function launchSettingsOf(options: CheckedOptions, part?: DriverPart): DriverSettings {
  const { permissionMode, permissions, model } = laidOver(
    options,
    part as ClaudeCodeJobPart | undefined,
  );
  const { pluginDir, settingSources, otherMcpServers, sandbox } = options;
  return JSON.parse(
    JSON.stringify({
      permissionMode,
      permissions,
      model,
      pluginDir,
      settingSources,
      otherMcpServers,
      sandbox,
    }),
  ) as DriverSettings;
}

function jobPart(part: ClaudeCodeJobPart): ClaudeCodeJobPart {
  const issues = checkJobPart(part);
  if (issues.length > 0) {
    throw new CockpitError('invalid-options', "A job's Claude Code driver part does not fit.", {
      issues,
    });
  }
  return part;
}

/**
 * The reach of a session — its commands' network and its file tools'
 * writes — by the job's mode, else the app's; the acceptance always the
 * app's.
 */
function networkOf(options: CheckedOptions, part?: DriverPart): SessionNetwork {
  const mode = laidOver(options, part as ClaudeCodeJobPart | undefined).permissionMode;
  const reasons = [networkReason(mode), unaskedWritesReason(mode)].filter(
    (reason) => reason !== undefined,
  );
  if (reasons.length === 0) return { reach: 'confined' };
  return {
    reach: 'open',
    accepted: options.acceptOpenNetwork,
    reason: [...reasons, ACCEPTANCE].join(' '),
  };
}

async function launchSession(launch: Launch, options: CheckedOptions): Promise<LaunchCommand> {
  const session = laidOver(options, launch.part as ClaudeCodeJobPart | undefined);
  const address: HookAddress = { url: hookUrl(launch.hooks.url), token: launch.hooks.token };
  const addressFile = join(launch.files, ADDRESS_FILE);
  const settingsFile = join(launch.files, SETTINGS_FILE);
  await writePrivateFile(addressFile, JSON.stringify(address));
  await writePrivateFile(
    settingsFile,
    JSON.stringify(
      settingsDocument({
        hookUrl: address.url,
        token: address.token,
        sessionStartCommand: sessionStartCommand(addressFile),
        permissions: session.permissions,
        confinement: launch.confinement,
        ...(await personsStartUpFiles(launch.environment)),
        sandbox: options.sandbox,
        channelServer: launch.channel?.server,
      }),
    ),
  );
  const channel =
    launch.channel === undefined
      ? undefined
      : await launchChannelOf(launch, launch.channel, session.permissions, options);
  return {
    command: AGENT_COMMAND,
    args: agentArguments({
      conversationId: launch.conversationId,
      resume: launch.resume,
      settingsFile,
      permissionMode: session.permissionMode,
      model: session.model,
      pluginDir: options.pluginDir,
      settingSources: options.settingSources,
      mcpConfig: channel?.mcpConfig,
      otherMcpServers: options.otherMcpServers,
      prompt: launch.prompt,
    }),
    // Added after the inherited Claude Code variables are stripped: the channel's own.
    environment: { ...agentEnvironment(launch.environment), ...channel?.variables },
    ...(channel === undefined || channel.denied.length === 0
      ? {}
      : { channelDenied: channel.denied }),
  };
}

/** What a launch with a channel adds: its MCP configuration, written; its variables; its denials. */
interface ChannelOfLaunch {
  readonly mcpConfig: string;
  readonly variables: Readonly<Record<string, string>>;
  readonly denied: readonly ChannelDenial[];
}

/**
 * Writes the MCP configuration of a launch's channel in the session's
 * folder, private as its settings, and reads what hides the channel from
 * the agent in the sources the launch loads.
 */
async function launchChannelOf(
  launch: Launch,
  channel: LaunchChannel,
  permissions: PermissionRules,
  options: CheckedOptions,
): Promise<ChannelOfLaunch> {
  const mcpConfig = join(launch.files, MCP_CONFIG_FILE);
  await writePrivateFile(mcpConfig, JSON.stringify(mcpConfigOf(channel, launch.hooks.token)));
  const denied = await readChannelDenials({
    ...channel,
    configFolder: agentConfigFolder(launch.environment),
    directory: launch.directory,
    settingSources: options.settingSources,
    appPermissions: permissions,
  });
  return { mcpConfig, variables: CHANNEL_VARIABLES, denied };
}

/** The MCP configuration of a launch's channel: one `http` server, the launch's token, the channel's timeout. */
function mcpConfigOf(channel: LaunchChannel, token: string): object {
  return {
    mcpServers: {
      [channel.server]: {
        type: 'http',
        url: channel.url,
        headers: { Authorization: `Bearer ${token}` },
        timeout: CHANNEL_TIMEOUT_MS,
      },
    },
  };
}

/**
 * The issues of an app's name and its channel's messages as Claude Code
 * spells tool names: the server's name as it is only when it is letters,
 * digits, `_` or `-` (the agent turns any other character to `_`, while
 * rules and `deniedMcpServers` compare names as written), and each full
 * name `mcp__<server>__<message>` within the model's API's bound.
 */
function channelIssues(server: string, messages: readonly string[]): Issue[] {
  const issues: Issue[] = [];
  if (!TOOL_NAME_PART.test(server)) {
    issues.push({
      path: ['name'],
      message:
        "With a channel, the app's name must be 1 or more letters, digits, _ or -: Claude Code spells it so in its tool names, and its rules name it so.",
    });
  }
  for (const message of messages) {
    const tool = `mcp__${server}__${message}`;
    if (tool.length > MAX_TOOL_NAME) {
      issues.push({
        path: ['channel', message],
        message: `The tool ${tool} would be ${tool.length} characters: the model's API takes ${MAX_TOOL_NAME} at most.`,
      });
    }
  }
  return issues;
}

/** The agent's own id of a channel call: Claude Code's `claudecode/toolUseId` of its `_meta`, which its hooks of the call carry as `tool_use_id`. */
function callRefOf(meta: Readonly<Record<string, unknown>>): string | undefined {
  const ref = meta['claudecode/toolUseId'];
  return typeof ref === 'string' ? ref : undefined;
}

/**
 * Refuses a launch whose environment names a configuration folder or a
 * home the denies of the person's files could miss: `createCockpit`
 * checked the server's environment, but a launch reads it anew.
 */
async function refuseUnconfinableEnvironment(
  environment: Readonly<Record<string, string>>,
): Promise<void> {
  const issues = await personsFolderIssues(environment);
  if (issues.length === 0) return;
  throw new CockpitError(
    'invalid-options',
    "The agent's files cannot be kept from it in the environment it is launched with.",
    { issues },
  );
}

/**
 * Refuses a launch whose allowed domains name a port of the app's: its
 * ports are known only at a launch, and the sandbox refuses them whatever
 * the allow-list says, so such an entry would never work.
 */
function refuseAllowedDomainsOfTheApp(
  domains: readonly string[] | undefined,
  { appAddresses }: Confinement,
): void {
  const issues = allowedDomainClashes(domains ?? [], appAddresses);
  if (issues.length === 0) return;
  throw new CockpitError(
    'invalid-options',
    "The app's allowed domains for the sandbox name a port of its own.",
    { issues },
  );
}

function hookUrl(base: string): string {
  return `${base.replace(/\/+$/, '')}${HOOKS_PATH}`;
}
