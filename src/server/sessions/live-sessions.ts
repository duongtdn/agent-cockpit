/**
 * The app's sessions found live on the host as the cockpit starts: those
 * an earlier process of the app launched, which went on in tmux when it
 * stopped. Each is known by its launch file and its key's record.
 *
 * @packageDocumentation
 */

import { resolve } from 'node:path';
import { isSessionKey } from '../../shared/session.js';
import type { SessionHost } from '../session-host/session-host.js';
import type { LaunchFile } from '../state/launch-files.js';
import type { RecordStore, UnitRecord } from '../state/records.js';
import type { SessionFolders } from './sessions.js';

/** A session found live on the host as the cockpit starts. */
export interface FoundSession {
  /** Its key: the tmux session's name. */
  readonly key: string;
  /** Its launch, as its launch file keeps it; none with no file, or one that holds no launch. */
  readonly launch?: LaunchFile;
  /** Whether its key has a record. */
  readonly record?: true;
  /**
   * The conversation its agent works in: the record's when it names the
   * launch's (the agent may have moved on since, as the record says), else
   * the launch's; the record's with no launch file; none with neither.
   */
  readonly conversationId?: string;
  /** The folder its agent works in, absolute: the launch's, else the record's; none with neither. */
  readonly directory?: string;
  /**
   * Whether its launch never settled, so no record names it: the record is
   * written only once a launch settles.
   */
  readonly unrecorded: boolean;
}

/** What the live sessions are found with. */
export interface LiveSessionsOptions {
  /** The app's session host. */
  readonly host: Pick<SessionHost, 'list'>;
  /** The sessions' folders, where each launch file is. */
  readonly folders: Pick<SessionFolders, 'readLaunch'>;
  /** The units of work's records. */
  readonly records: Pick<RecordStore, 'get'>;
  /** The app's folder, absolute: a record's folder is relative to it. */
  readonly appFolder: string;
}

/**
 * Finds the app's sessions live on the host: each tmux session of the
 * app's socket whose name is a session key, with its launch file and its
 * record. A name that is no key is not the cockpit's, and is left alone.
 *
 * @param options - See {@link LiveSessionsOptions}.
 * @returns The sessions, in the host's order.
 * @throws The host's `SessionHostError` when it cannot list its sessions;
 * `UntrustedStateError` when a launch file cannot be trusted.
 */
export async function findLiveSessions(options: LiveSessionsOptions): Promise<FoundSession[]> {
  const names = await options.host.list();
  const found: FoundSession[] = [];
  for (const key of names.filter(isSessionKey)) {
    const launch = await options.folders.readLaunch(key);
    found.push(foundSession(key, launch, options.records.get(key), options.appFolder));
  }
  return found;
}

function foundSession(
  key: string,
  launch: LaunchFile | undefined,
  record: UnitRecord | undefined,
  appFolder: string,
): FoundSession {
  const recorded = record === undefined ? {} : { record: true as const };
  if (launch === undefined) {
    if (record === undefined) return { key, unrecorded: false };
    const directory = resolve(appFolder, record.directory);
    return {
      key,
      ...recorded,
      conversationId: record.conversationId,
      directory,
      unrecorded: false,
    };
  }
  const settled = record !== undefined && namesConversation(record, launch.conversationId);
  return {
    key,
    launch,
    ...recorded,
    conversationId: settled ? record.conversationId : launch.conversationId,
    directory: launch.directory,
    unrecorded: !settled,
  };
}

/** Whether the record names the conversation, as its current one or an earlier one the agent moved on from. */
function namesConversation(record: UnitRecord, conversationId: string): boolean {
  return (
    record.conversationId === conversationId || record.earlierConversations.includes(conversationId)
  );
}
