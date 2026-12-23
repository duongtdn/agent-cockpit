import { CockpitError, type Issue, unknownNames } from '../shared/cockpit-error.js';
import { isSessionKey } from '../shared/session.js';
import { channelEntry } from './channel-entry.js';
import { shellWord } from './shell-word.js';

/** What an app says of the place a user's Claude Code is to work at. None of it is a token. */
export interface ClaudeCodeSetupOptions {
  /** The app's name on the user's machine, the MCP server's there: 1 to 57 letters, digits, `_` or `-`, the first no `-`. */
  readonly name: string;
  /** The public address `handleAgent` is mounted at, without the key: `https:`, or `http:` for `localhost`, `127.0.0.1` or `[::1]`. */
  readonly url: string;
  /** The key the agent is to work at: one folder, one key. */
  readonly key: string;
}

/** What an app shows a user who connects their own Claude Code: commands to copy, for a POSIX shell. */
export interface ClaudeCodeSetup {
  /** The file on the user's machine that keeps their token, written from `~`: one for every key of the site. */
  readonly tokenFile: string;
  readonly commands: {
    /** Once a machine, and again for a new token: asks for the token, unseen, and keeps it in `tokenFile`. */
    readonly keepToken: string;
    /** Once a folder, run in it: makes Claude Code's entry for that folder alone. */
    readonly addEntry: string;
    /** Each time, run in the folder: starts Claude Code in the mode that asks before it acts. */
    readonly start: string;
    /** Run in the folder: undoes `addEntry`. */
    readonly removeEntry: string;
    /** Undoes `keepToken`, for every folder. */
    readonly forgetToken: string;
  };
}

const OPTION_NAMES: readonly string[] = ['name', 'url', 'key'];

/**
 * A server's name that `claude mcp` takes for no option of its own, and with
 * which the full name of each tool, `mcp__<name>__<tool>`, a tool's own being
 * 64 characters at most, stays within the 128 the model's API takes.
 */
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,56}$/;

/** The names Claude Code keeps for itself. */
const RESERVED_NAMES: readonly string[] = [
  '__proto__',
  'workspace',
  'claude-in-chrome',
  'computer-use',
];

/** A host that names a file as it is, but for the brackets and colons of an IPv6 address. */
const HOST = /^(?:[a-z0-9._-]+|\[[0-9a-f:]+\])$/;

/** The hosts no token leaves the machine for: `http:` is taken there alone. */
const LOOPBACK_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]'];

/** The longest name of a file, in bytes, on the common file systems. */
const LONGEST_FILE_NAME = 255;

/** What `keepToken` adds to the file's name while it writes. */
const WHILE_WRITTEN = '.new';

/**
 * What the entry sends while no token is kept. With no header at all Claude
 * Code takes the endpoint's 401 for a call to sign in, which it has not.
 */
const NO_TOKEN = 'Bearer no-token-kept-yet';

/**
 * Makes the commands with which a user of a hosted cockpit connects their
 * own Claude Code to one key. It reads and writes nothing, and takes no
 * token: the user gives theirs to `keepToken`, in their own terminal. A
 * token given as `name`, as `key` or in the path of `url` cannot be told
 * from one, and would stand in the commands.
 *
 * @param options - See {@link ClaudeCodeSetupOptions}.
 * @returns See {@link ClaudeCodeSetup}.
 * @throws `CockpitError` `invalid-options`, with every issue found, none of
 * which repeats a value: a name Claude Code would not take, an address a
 * token must not be sent to or that names no file, what is no key, and any
 * other option.
 */
export function claudeCodeSetup(options: ClaudeCodeSetupOptions): ClaudeCodeSetup {
  const { name, address, key } = checkedOptions(options);
  const tokenFile = `~/.config/agent-cockpit/${fileNameOf(name, address)}`;
  const entry = channelEntry(`${address.origin}${address.pathname.replace(/\/$/, '')}/${key}`, {
    headers: { Authorization: NO_TOKEN },
    headersHelper: `cat ${tokenFile}`,
  });
  return {
    tokenFile,
    commands: {
      keepToken: keepTokenCommand(name, tokenFile),
      addEntry: `claude mcp add-json --scope local ${name} ${shellWord(JSON.stringify(entry))}`,
      start: 'claude --permission-mode default',
      removeEntry: `claude mcp remove --scope local ${name}`,
      forgetToken: `rm -f ${tokenFile}`,
    },
  };
}

/**
 * Names the token's file by the server and the address's host and port:
 * `+` stands for what a shell reads as its own, and is in no host taken, so
 * no two addresses share a file.
 */
function fileNameOf(name: string, { host }: URL): string {
  return `${name}@${host.replace(/[[\]:]/g, '+')}`;
}

/**
 * The command that asks for a token and keeps it. The shell's own `read` and
 * `printf` alone see it, so it is in no process's arguments.
 */
function keepTokenCommand(name: string, tokenFile: string): string {
  const script = [
    `f=${tokenFile}`,
    'umask 077',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's, which reads it.
    'mkdir -p "${f%/*}" || exit 1',
    'trap "stty echo; exit 130" HUP INT QUIT TERM',
    // Before the question: what is pasted on seeing it never shows.
    'stty -echo',
    `printf "Paste your ${name} token, then press Enter (it is not shown): "`,
    'read -r t',
    'stty echo',
    'echo',
    'case $t in ""|*[!A-Za-z0-9._~+/=-]*) echo "That is no token. Nothing was changed."; exit 1;; esac',
    // Put in place at once: an agent that connects meanwhile reads the old token or the new.
    [
      `rm -f "$f${WHILE_WRITTEN}"`,
      `printf "{\\"Authorization\\":\\"Bearer %s\\"}\\n" "$t" > "$f${WHILE_WRITTEN}"`,
      `mv -f "$f${WHILE_WRITTEN}" "$f"`,
      'echo "Token kept in $f"',
    ].join(' && '),
  ].join('; ');
  return `sh -c ${shellWord(script)}`;
}

interface CheckedSetupOptions {
  readonly name: string;
  readonly address: URL;
  readonly key: string;
}

/** Checks what the app gave: an app in JavaScript gives anything. */
function checkedOptions(options: unknown): CheckedSetupOptions {
  if (typeof options !== 'object' || options === null) {
    throw refused([{ path: [], message: 'The options are no object.' }]);
  }
  const { name, url, key } = options as Partial<Record<string, unknown>>;
  const issues = unknownNames(
    options,
    OPTION_NAMES,
    [],
    'There is no such option. None takes a token: the user keeps theirs with `keepToken`.',
  );
  const note = (path: string, message: string | undefined): void => {
    if (message !== undefined) issues.push({ path: [path], message });
  };
  const badName = nameProblem(name);
  note('name', badName);
  note('url', addressProblem(url, badName === undefined ? (name as string) : ''));
  note('key', keyProblem(key));
  if (issues.length > 0) throw refused(issues);
  return { name: name as string, address: new URL(url as string), key: key as string };
}

function refused(issues: readonly Issue[]): CockpitError<'invalid-options'> {
  return new CockpitError('invalid-options', "The options of Claude Code's setup do not fit.", {
    issues,
  });
}

function nameProblem(name: unknown): string | undefined {
  if (typeof name !== 'string' || !NAME.test(name)) {
    return 'Must be 1 to 57 letters, digits, _ or -, the first no -.';
  }
  return RESERVED_NAMES.includes(name) ? 'Claude Code keeps this name for itself.' : undefined;
}

function keyProblem(key: unknown): string | undefined {
  return typeof key === 'string' && isSessionKey(key)
    ? undefined
    : 'Must be a key: 1 to 100 of a-z, 0-9 and -.';
}

/** Tells why an address is none a user's token may be sent to, or none that names its file beside a server's name. */
function addressProblem(url: unknown, name: string): string | undefined {
  if (typeof url !== 'string' || !URL.canParse(url)) {
    return 'Must be the full address the endpoint is mounted at.';
  }
  const address = new URL(url);
  const { protocol, hostname, username, password } = address;
  if (protocol !== 'https:' && !(protocol === 'http:' && LOOPBACK_HOSTS.includes(hostname))) {
    return 'Must be https:, since a token is sent there; http: only for localhost, 127.0.0.1 or [::1].';
  }
  if (username !== '' || password !== '' || hasMoreThanAnAddress(url)) {
    return 'Must hold no user, password, query or fragment.';
  }
  if (!HOST.test(hostname)) {
    return 'Must name a host of letters, digits, ., _ and -, or an IPv6 address.';
  }
  return fileNameOf(name, address).length + WHILE_WRITTEN.length > LONGEST_FILE_NAME
    ? 'Makes a file name too long: use a shorter host.'
    : undefined;
}

/** Reads the text itself for a `?`, a `#` or an `@` before the host: the parser gives a bare one as nothing. */
function hasMoreThanAnAddress(url: string): boolean {
  return /[?#]/.test(url) || /^[^:]*:[/\\]*[^/\\]*@/.test(url);
}
