import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isSessionKey } from '../../shared/session.js';
import { appFileName } from '../app-name.js';
import type { OneShotFolders } from '../one-shot.js';
import type { SessionFolders } from '../sessions/sessions.js';
import { readLaunchFile, writeLaunchFile } from './launch-files.js';
import { openOwnFolder, type UntrustedStateError } from './own-files.js';
import { openParentFolders, type ParentFolderOptions } from './parent-folders.js';

/** The folder under the user's state root that holds every app's state folder. */
const COCKPIT_FOLDER = 'agent-cockpit';

/** The folder of the state folder that holds a folder per session. */
const SESSIONS_FOLDER = 'sessions';

/** The folder of the state folder that holds a folder per one-shot call under way. */
const ONE_SHOTS_FOLDER = 'one-shot';

/** The one-shot calls' folders of a state folder. */
export interface OneShotCallFolders extends OneShotFolders {
  /**
   * Removes what calls of a process that died mid-call left. Only the
   * holder of the app's lock may: another cockpit's calls are under way in
   * the folder until then.
   */
  removeLeftovers(): Promise<void>;
}

/** The app's state folder, open. */
export interface StateFolder {
  /** Its absolute path. */
  readonly path: string;
  /** The sessions' folders in it. */
  readonly sessions: SessionFolders;
  /** The one-shot calls' folders in it. */
  readonly oneShots: OneShotCallFolders;
}

/**
 * Gives the path of an app's state folder: the folder the app gives, or
 * `agent-cockpit/<app>` under `$XDG_STATE_HOME` — by default, and when it
 * is not an absolute path, `~/.local/state` — `<app>` being the name the
 * app's tmux socket is named by.
 *
 * @param name - The app's name.
 * @param stateDirectory - The folder the app gives, if any; a relative one
 * is resolved against the server's working folder.
 * @param environment - The server's environment.
 * @returns The folder's absolute path.
 */
export function stateFolderPath(
  name: string,
  stateDirectory: string | undefined,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  if (stateDirectory !== undefined) return resolve(stateDirectory);
  return join(cockpitStateRoot(environment), appFileName(name));
}

/**
 * Gives the cockpit's default state root, which holds every app's state
 * folder: `agent-cockpit` under `$XDG_STATE_HOME`, by default and when it is
 * not an absolute path `~/.local/state`.
 *
 * @param environment - The server's environment.
 * @returns Its absolute path.
 */
export function cockpitStateRoot(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return join(stateRoot(environment), COCKPIT_FOLDER);
}

function stateRoot(environment: Readonly<Record<string, string | undefined>>): string {
  const xdg = environment.XDG_STATE_HOME;
  return xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'state');
}

/**
 * Opens an app's state folder, the cockpit's own: creates it readable by
 * the app's user alone; one that exists must be a folder of the user's —
 * never a symbolic link — and is narrowed to the user alone, as are its
 * sessions' and its one-shot calls' folders. Another user able to write in it could plant the files
 * the cockpit reads, the app's token among them. The folders above it are
 * opened first, as {@link openParentFolders} says: checked, then the
 * missing ones created.
 *
 * @param path - The folder, from {@link stateFolderPath}.
 * @param options - How the folders above it are judged: see {@link ParentFolderOptions}.
 * @returns The open folder.
 * @throws {@link UntrustedStateError} when the folder, or its sessions'
 * folder, is a symbolic link, a file or another user's, or a folder above
 * it could be changed by another user; the file system's error when it
 * cannot be created.
 */
export async function openStateFolder(
  path: string,
  options: ParentFolderOptions = {},
): Promise<StateFolder> {
  await openParentFolders(dirname(path), options);
  await openOwnFolder(path);
  const sessions = join(path, SESSIONS_FOLDER);
  await openOwnFolder(sessions);
  const oneShots = join(path, ONE_SHOTS_FOLDER);
  await openOwnFolder(oneShots);
  return {
    path,
    oneShots: {
      // A random name: calls run side by side; `mkdtemp` makes it for its user alone.
      prepare: () => mkdtemp(join(oneShots, 'call-')),
      async remove(folder) {
        await rm(folder, { recursive: true, force: true });
      },
      async removeLeftovers() {
        const left = await readdir(oneShots);
        await Promise.all(
          left.map((name) => rm(join(oneShots, name), { recursive: true, force: true })),
        );
      },
    },
    sessions: {
      async prepare(key) {
        const folder = sessionFolderOf(sessions, key);
        await openOwnFolder(folder);
        return folder;
      },
      async remove(key) {
        // `rm` deletes a link as a link, at the top as below it: nothing is followed out.
        await rm(sessionFolderOf(sessions, key), { recursive: true, force: true });
      },
      writeLaunch: async (key, launch) => writeLaunchFile(sessionFolderOf(sessions, key), launch),
      readLaunch: async (key) => readLaunchFile(sessionFolderOf(sessions, key)),
    },
  };
}

/**
 * The folder of a session's key in the sessions' folder.
 *
 * @throws `TypeError` when the key is no session key.
 */
function sessionFolderOf(sessions: string, key: string): string {
  // A key holds no `/` or `.`, so its folder never leaves the sessions' folder.
  if (!isSessionKey(key)) throw new TypeError(`${JSON.stringify(key)} is no session key.`);
  return join(sessions, key);
}
