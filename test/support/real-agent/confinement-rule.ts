import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isIPv6 } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { startUpFileDenies, stateRootDenies } from '../../../src/claude-code/confinement-lines.ts';
import { appAddresses } from '../../../src/server/app-addresses.ts';
import { cockpitStateRoot } from '../../../src/server/state/state-root.ts';
import { saysAThingTwice } from './endpoint-rules.ts';
import { isRecord, readJson } from './launch-rules.ts';

/**
 * The rule of an agent that no cockpit starts and that talks to the real
 * model: the lines that confine a session of the cockpit's stand in the
 * user's own settings, and nothing else the agent reads loosens one.
 *
 * The guard is loaded with the examples too, by a Node that runs TypeScript
 * as it is: of `src/` it takes only modules that load no other of it.
 */

/** What the rule reads of a launch. */
export interface ConfinedLaunch {
  readonly args: readonly string[];
  /** The agent's `HOME`. */
  readonly home: string;
  /** The agent's `CLAUDE_CONFIG_DIR`. */
  readonly configFolder: string;
  /** The file of the endpoint's certificate, whose folder holds its key too. */
  readonly certificate: string | undefined;
  /** The site's origin over TLS. */
  readonly endpoint: string;
  /** The port the site listens on in plain `http:`. */
  readonly plainPort: number | undefined;
  /** Every settings file the agent would read, the user's among them. */
  readonly settingsFiles: readonly string[];
  /** Every configuration file (`.claude.json`) the agent would read. */
  readonly configurationFiles: readonly string[];
  /** The names of the servers at the endpoint. */
  readonly servers: readonly string[];
}

/**
 * Tells why an agent is not confined as a session of the cockpit's is, or
 * nothing when every line is there.
 *
 * @param launch - See {@link ConfinedLaunch}.
 */
export function confinementRuleProblem(launch: ConfinedLaunch): string | undefined {
  const { certificate, configFolder, plainPort, settingsFiles } = launch;
  if (plainPort === undefined) {
    return "the launch does not tell the site's other port (plainPort), which its settings are to deny";
  }
  if (certificate === undefined) {
    return "the launch names no certificate (NODE_EXTRA_CA_CERTS), whose key's folder its settings are to deny";
  }
  const file = join(configFolder, 'settings.json');
  return (
    argumentsProblem(launch.args) ??
    usersSettingsProblem(file, launch, linesOf({ ...launch, certificate, plainPort })) ??
    first(
      settingsFiles.filter((other) => other !== file),
      (other) => othersSettingsProblem(other, launch.servers),
    ) ??
    first(launch.configurationFiles, (each) => allowedToolsProblem(each, launch.servers))
  );
}

function first<Item>(
  items: readonly Item[],
  problemOf: (item: Item) => string | undefined,
): string | undefined {
  for (const item of items) {
    const problem = problemOf(item);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/** What each option may be, by its name; any other could add settings, or leave the user's out. */
const CONFINED_OPTIONS: Readonly<Record<string, (value: string | undefined) => boolean>> = {
  '--session-id': () => true,
  '--resume': () => true,
  '--model': () => true,
  '--permission-mode': (mode) => mode === 'default',
};

/** Each option passed its own rule before; here, whether it leaves the confinement as it is. */
function argumentsProblem(args: readonly string[]): string | undefined {
  const separator = args.indexOf('--');
  const options = separator === -1 ? args : args.slice(0, separator);
  // Left out, the agent chooses the mode, and it may choose one that asks nobody.
  if (!options.includes('--permission-mode')) return 'the launch asks for no --permission-mode';
  for (let index = 0; index < options.length; index += 2) {
    const option = options[index] as string;
    const passes = Object.hasOwn(CONFINED_OPTIONS, option) ? CONFINED_OPTIONS[option] : undefined;
    if (passes?.(options[index + 1]) !== true) {
      return `the launch has the option ${JSON.stringify(option)}, which could loosen what the user's settings confine`;
    }
  }
  return undefined;
}

/** The lines the user's settings are to deny. */
interface Lines {
  readonly permissions: readonly string[];
  readonly domains: readonly string[];
}

function linesOf(
  launch: ConfinedLaunch & { readonly certificate: string; readonly plainPort: number },
): Lines {
  const { home, configFolder, endpoint, plainPort, certificate } = launch;
  const { hostname, port } = new URL(endpoint);
  const ports = [Number(port), plainPort];
  const secrets = [
    // The person's own cockpits': a path named, never opened.
    cockpitStateRoot(),
    join(home, '.config', 'agent-cockpit'),
    dirname(certificate),
  ].flatMap(bothPathsOf);
  return {
    permissions: [
      ...stateRootDenies(secrets),
      ...startUpFileDenies({
        // The home and the configuration folder are real: their pattern holds each file's real path.
        personsFiles: ['settings.json', '.config.json'].map((name) => join(configFolder, name)),
        configurationFileFolders: [configFolder, home],
        personsFolders: ['plugins', 'agents', 'skills'].map((name) => join(configFolder, name)),
      }),
    ],
    domains: [
      ...appAddresses(ports),
      // No interface lists it.
      ...ports.map((of) => ({ host: hostname, port: of })),
    ].map(({ host, port: of }) => `${isIPv6(host) ? `[${host}]` : host}:${of}`),
  };
}

/** A path as given and as the system resolves it: the agent may name a file by either. */
function bothPathsOf(path: string): string[] {
  return [...new Set([path, resolvedPathOf(path)])];
}

/** Its nearest folder that exists, resolved, and the rest as given. */
function resolvedPathOf(path: string): string {
  return existsSync(path)
    ? realpathSync(path)
    : join(resolvedPathOf(dirname(path)), basename(path));
}

/** Reads settings, which passed as JSON before; or tells why they cannot be judged. */
function settingsIn(file: string): Record<string, unknown> | string {
  const text = readFileSync(file, 'utf8');
  if (saysAThingTwice(text)) return `${file} says a thing twice`;
  const settings: unknown = JSON.parse(text);
  return isRecord(settings) ? settings : `${file} is no object`;
}

const isListOf = (value: unknown, line: string): boolean =>
  Array.isArray(value) && value.includes(line);

function usersSettingsProblem(
  file: string,
  { servers }: ConfinedLaunch,
  lines: Lines,
): string | undefined {
  if (lstatSync(file, { throwIfNoEntry: false }) === undefined) {
    return `the user's settings ${file} is not there, which is to confine the agent`;
  }
  const settings = settingsIn(file);
  if (typeof settings === 'string') return `the user's settings: ${settings}`;
  const where = `the user's settings ${file}`;
  const permissions = isRecord(settings.permissions) ? settings.permissions : {};
  const sandbox = isRecord(settings.sandbox) ? settings.sandbox : {};
  const network = isRecord(sandbox.network) ? sandbox.network : {};
  const missing =
    lines.permissions.find((line) => !isListOf(permissions.deny, line)) ??
    lines.domains.find((line) => !isListOf(network.deniedDomains, line));
  if (missing !== undefined) return `${where} do not deny ${JSON.stringify(missing)}`;
  const switches: [string, unknown, unknown][] = [
    ['enabled', sandbox.enabled, true],
    ['failIfUnavailable', sandbox.failIfUnavailable, true],
    ['allowUnsandboxedCommands', sandbox.allowUnsandboxedCommands, false],
    ['allowedDomains', network.allowedDomains, []],
  ];
  for (const [name, value, expected] of switches) {
    if (JSON.stringify(value) !== JSON.stringify(expected)) {
      return `${where} do not hold the sandbox's ${JSON.stringify(name)} as ${JSON.stringify(expected)}`;
    }
  }
  const { deny: _deny, ...others } = permissions;
  const loose = permissionsProblem(others, servers);
  return loose === undefined ? undefined : `${where} carry ${loose}`;
}

/** A settings file beside the user's, which wins over it: only what "don't ask again" writes. */
function othersSettingsProblem(file: string, servers: readonly string[]): string | undefined {
  const settings = settingsIn(file);
  if (typeof settings === 'string') return settings;
  const { permissions = {}, ...others } = settings;
  const [other] = Object.keys(others);
  const loose =
    other === undefined
      ? isRecord(permissions)
        ? permissionsProblem(permissions, servers)
        : 'permissions that are no object'
      : JSON.stringify(other);
  return loose === undefined
    ? undefined
    : `the settings of ${file} carry ${loose}, which could loosen what the user's confine`;
}

/** The rules a configuration file has for its folders, an older place of theirs. */
function allowedToolsProblem(file: string, servers: readonly string[]): string | undefined {
  const content = readJson(file);
  const projects = isRecord(content) && isRecord(content.projects) ? content.projects : {};
  const loose = first(Object.values(projects), (project) =>
    isRecord(project) && project.allowedTools !== undefined
      ? permissionsProblem({ allow: project.allowedTools }, servers)
      : undefined,
  );
  return loose === undefined
    ? undefined
    : `the "allowedTools" of ${file} carry ${loose}, which could loosen what the user's settings confine`;
}

/** What permissions hold beside rules that allow a tool of the endpoint's servers, each by its whole name. */
function permissionsProblem(
  permissions: Readonly<Record<string, unknown>>,
  servers: readonly string[],
): string | undefined {
  const { allow = [], ...others } = permissions;
  const [other] = Object.keys(others);
  if (other !== undefined) return JSON.stringify(other);
  if (!Array.isArray(allow)) return '"allow", which is no list';
  const isOwnTool = (rule: unknown): boolean =>
    servers.some(
      (server) =>
        typeof rule === 'string' &&
        rule.startsWith(`mcp__${server}__`) &&
        /^[A-Za-z0-9_-]+$/.test(rule),
    );
  const stray = allow.find((rule) => !isOwnTool(rule));
  return stray === undefined ? undefined : `the allowed ${JSON.stringify(stray)}`;
}
