/**
 * A session's launch file: what the cockpit keeps of a launch in the
 * session's own folder, so that a restarted server knows the session it
 * finds live on the host — its address and token, its conversation, how
 * its first prompt was given and when it was launched. It says what the
 * launch was, never what the agent did since.
 *
 * @packageDocumentation
 */

import { join } from 'node:path';
import { z } from 'zod';
import type { ChannelDenial } from '../../shared/channel.js';
import type { DriverSettings, HookAddress } from '../driver.js';
import { readOwnFile } from './own-files.js';
import { writePrivateFile } from './private-files.js';

/** The name of the launch file in a session's folder. */
const LAUNCH_FILE = 'launch.json';

/** The version of a launch file: a file of another version is read as none, not misread. */
const FILE_VERSION = 1;

/** One launch of a session's agent, as its launch file keeps it. */
export interface LaunchFile {
  /** Where the agent's hooks report, and with which token: what its agent keeps for good. */
  readonly address: HookAddress;
  /** The conversation the agent was launched in. */
  readonly conversationId: string;
  /** The folder the agent works in: an absolute path. */
  readonly directory: string;
  /**
   * How its first prompt was given: on the agent's command line, to be
   * typed once the agent was ready, or none.
   */
  readonly prompt: 'command-line' | 'typed' | 'none';
  /** When it was launched, taken before the agent was put on the host. */
  readonly launchedAt: string;
  /** The driver's settings of the launch, as `Driver.launchSettings` gave them. */
  readonly launchSettings: DriverSettings;
  /** The rules that hide the app's channel from its agent; none when none does. */
  readonly channelDenied?: readonly ChannelDenial[];
}

const channelDenialSchema = z.object({
  source: z.enum(['user', 'project', 'local', 'managed', 'app']),
  file: z.string().exactOptional(),
  rule: z.string(),
  messages: z.union([z.literal('all'), z.array(z.string())]),
});

const launchFileSchema = z.object({
  version: z.literal(FILE_VERSION),
  launch: z.object({
    address: z.object({ url: z.string(), token: z.string() }),
    conversationId: z.string().min(1),
    directory: z.string().min(1),
    prompt: z.enum(['command-line', 'typed', 'none']),
    launchedAt: z.iso.datetime(),
    launchSettings: z.json(),
    channelDenied: z.array(channelDenialSchema).exactOptional(),
  }),
});

/**
 * Writes a session's launch file in its folder: aside, then renamed over
 * the one an earlier launch wrote, readable by the app's user alone (it
 * holds the session's token).
 *
 * @param folder - The session's folder, prepared.
 * @param launch - The launch.
 * @throws The file system's error when it cannot be written.
 */
export async function writeLaunchFile(folder: string, launch: LaunchFile): Promise<void> {
  await writePrivateFile(
    join(folder, LAUNCH_FILE),
    `${JSON.stringify({ version: FILE_VERSION, launch })}\n`,
  );
}

/**
 * Reads a session's launch file from its folder.
 *
 * @param folder - The session's folder.
 * @returns The launch; `undefined` when the file or the folder is missing,
 * or the file holds no launch of this version.
 * @throws `UntrustedStateError` when the file is a symbolic link, no
 * regular file or another user's; the file system's error when it cannot
 * be read.
 */
export async function readLaunchFile(folder: string): Promise<LaunchFile | undefined> {
  let content: string;
  try {
    content = await readOwnFile(join(folder, LAUNCH_FILE));
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
  const parsed = launchFileSchema.safeParse(parsedJson(content));
  return parsed.success ? (parsed.data.launch as LaunchFile) : undefined;
}

function parsedJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    return undefined;
  }
}
