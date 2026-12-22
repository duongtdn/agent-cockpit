import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChannelDenial } from '../shared/channel.js';
import type { PermissionRules, SettingSource } from './options.js';

/**
 * Where Claude Code reads an organization's managed settings on Linux: a
 * file, and a folder of drop-ins read after it, in their names' order.
 */
const MANAGED_FOLDER = '/etc/claude-code';

/** What the denials of a launch's channel are read from. */
export interface DenialSources {
  /** The channel's server name. */
  readonly server: string;
  /** The channel's URL, as the launch's MCP configuration names it. */
  readonly url: string;
  /** The names of the channel's tools. */
  readonly messages: readonly string[];
  /** The agent's configuration folder, which holds the person's `settings.json`. */
  readonly configFolder: string;
  /** The folder the agent works in, which holds the project's and the local settings. */
  readonly directory: string;
  /** The sources of settings the launch loads below its own; every one when left out. */
  readonly settingSources?: readonly SettingSource[] | undefined;
  /** The app's permission rules, a job's laid over them. */
  readonly appPermissions: PermissionRules;
  /** The managed settings' folder; Claude Code's own on Linux when left out. */
  readonly managedFolder?: string;
}

/** A settings file the agent reads, with its source. */
interface SettingsFile {
  readonly source: Exclude<ChannelDenial['source'], 'app'>;
  readonly file: string;
}

/**
 * Reads what hides a launch's channel from the agent, in every source the
 * launch loads, in the order user, project, local, managed (the file, then
 * its drop-ins), then the app's own permissions: each entry of
 * `permissions.deny` that names the server, one of its tools, or every MCP
 * tool; each `deniedMcpServers` entry whose `serverName` is the server's
 * name or whose `serverUrl` pattern matches its URL; each
 * `allowedMcpServers` list that names neither, read from the managed files
 * alone once one of them says `allowManagedMcpServersOnly`. Within a file,
 * the entries in that order of settings. A file missing, or unreadable as
 * an object of JSON, gives nothing: the agent reads nothing from it either.
 *
 * @param sources - See {@link DenialSources}.
 * @returns Each denial; none when nothing hides the channel.
 */
export async function readChannelDenials(sources: DenialSources): Promise<ChannelDenial[]> {
  const files = await settingsFilesOf(sources);
  const read = await Promise.all(
    files.map(async (each) => ({ ...each, settings: await settingsIn(each.file) })),
  );
  const managedOnly = read.some(
    ({ source, settings }) => source === 'managed' && settings?.allowManagedMcpServersOnly === true,
  );
  const denials: ChannelDenial[] = [];
  for (const { source, file, settings } of read) {
    if (settings === undefined) continue;
    const readsAllowList = !managedOnly || source === 'managed';
    for (const denial of denialsIn(settings, sources, readsAllowList)) {
      denials.push({ source, file, ...denial });
    }
  }
  for (const denial of denialsIn({ permissions: sources.appPermissions }, sources, false)) {
    denials.push({ source: 'app', ...denial });
  }
  return denials;
}

/** The settings files of the sources the launch loads, in the agent's order. */
async function settingsFilesOf(sources: DenialSources): Promise<SettingsFile[]> {
  const loads = (source: SettingSource) =>
    sources.settingSources === undefined || sources.settingSources.includes(source);
  const files: SettingsFile[] = [];
  if (loads('user'))
    files.push({ source: 'user', file: join(sources.configFolder, 'settings.json') });
  if (loads('project')) {
    files.push({ source: 'project', file: join(sources.directory, '.claude', 'settings.json') });
  }
  if (loads('local')) {
    files.push({
      source: 'local',
      file: join(sources.directory, '.claude', 'settings.local.json'),
    });
  }
  const managed = sources.managedFolder ?? MANAGED_FOLDER;
  files.push({ source: 'managed', file: join(managed, 'managed-settings.json') });
  const dropIns = join(managed, 'managed-settings.d');
  const names = await readdir(dropIns).catch((): string[] => []);
  for (const name of names.filter((each) => each.endsWith('.json')).sort()) {
    files.push({ source: 'managed', file: join(dropIns, name) });
  }
  return files;
}

/** A file's settings, when it holds an object of JSON. */
async function settingsIn(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The denials one source's settings hold, without their source. */
function denialsIn(
  settings: Record<string, unknown>,
  sources: DenialSources,
  readsAllowList: boolean,
): Omit<ChannelDenial, 'source' | 'file'>[] {
  const { server, url, messages } = sources;
  const found: Omit<ChannelDenial, 'source' | 'file'>[] = [];
  const permissions = settings.permissions;
  const deny = isRecord(permissions) && Array.isArray(permissions.deny) ? permissions.deny : [];
  for (const entry of deny) {
    if (typeof entry !== 'string') continue;
    const hidden = messagesDenied(entry, server, messages);
    if (hidden !== undefined) {
      found.push({ rule: `permissions.deny ${JSON.stringify(entry)}`, messages: hidden });
    }
  }
  const deniedServers = Array.isArray(settings.deniedMcpServers) ? settings.deniedMcpServers : [];
  for (const entry of deniedServers) {
    if (namesServer(entry, server, url)) {
      found.push({ rule: `deniedMcpServers ${JSON.stringify(entry)}`, messages: 'all' });
    }
  }
  const allowed = settings.allowedMcpServers;
  if (
    readsAllowList &&
    Array.isArray(allowed) &&
    !allowed.some((entry) => namesServer(entry, server, url))
  ) {
    found.push({ rule: `allowedMcpServers (does not name ${server})`, messages: 'all' });
  }
  return found;
}

/** The messages a permission deny hides: every one, these, or none (`undefined`). */
function messagesDenied(
  entry: string,
  server: string,
  messages: readonly string[],
): ChannelDenial['messages'] | undefined {
  const own = `mcp__${server}`;
  if (entry === own || entry === `${own}__*` || entry === 'mcp__*') return 'all';
  if (!entry.startsWith(`${own}__`)) return undefined;
  const message = entry.slice(own.length + 2);
  return messages.includes(message) ? [message] : undefined;
}

/** Whether an entry of `deniedMcpServers` or `allowedMcpServers` names the channel's server. */
function namesServer(entry: unknown, server: string, url: string): boolean {
  if (!isRecord(entry)) return false;
  if (typeof entry.serverName === 'string') return entry.serverName === server;
  return typeof entry.serverUrl === 'string' && urlMatches(entry.serverUrl, url);
}

/**
 * Whether a URL pattern matches a URL, as Claude Code describes its own
 * matching: `*` any run of characters, every other character itself, and
 * a trailing `/` either way.
 */
function urlMatches(pattern: string, url: string): boolean {
  const bare = pattern.endsWith('/') ? pattern.slice(0, -1) : pattern;
  const spelled = new RegExp(
    `^${bare
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}/?$`,
  );
  return spelled.test(url);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
