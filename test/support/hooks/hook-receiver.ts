import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { cameTrue } from '../eventually.ts';
import { noteHook } from '../timeline.ts';
import { recordHookPayload } from './payload-recording.ts';

/** A hook a session sent, as a test's receiver got it. */
export interface ReceivedHook {
  /** The event's name. */
  readonly event: string;
  /** How it came: posted by the agent, or reported by a command hook. */
  readonly via: 'http' | 'command';
  /** The headers of the request. */
  readonly headers: IncomingHttpHeaders;
  /** The hook's payload. */
  readonly payload: Record<string, unknown>;
  /** Fulfilled when the sender closes the connection before any answer. */
  readonly closedBySender: Promise<void>;
  /** Tells whether the connection is still open, an answer still possible. */
  isOpen(): boolean;
  /** Answers a held hook. */
  answer(output: unknown): void;
  /**
   * Closes a held hook's connection with no answer, as a receiver that went
   * away does; {@link closedBySender} then never comes.
   */
  drop(): void;
}

/** An HTTP server that receives a session's hooks, for a test to read and answer. */
export interface HookReceiver {
  /** Every hook received so far, in the order of arrival. */
  readonly received: readonly ReceivedHook[];
  /** Gives the names of the events received so far, in the order of arrival. */
  events(): string[];
  /**
   * Gives settings that send a session's hooks here: an HTTP hook for every
   * event there is ({@link HOOK_EVENTS}), `SessionStart` included, with an
   * `Authorization` header; command hooks for `SessionStart` and
   * `SessionEnd`. An agent, real or fake, is given both kinds so that a
   * test sees which one it uses. Each HTTP hook waits 300 seconds for its
   * answer, but an event given its own timeout, in seconds.
   */
  settings(timeouts?: Readonly<Record<string, number>>): object;
  /** Holds, from now on, the hooks of an event until the test answers them; the others get `{}` at once. */
  hold(event: string): void;
  /**
   * Keeps, from now on, the payloads of an event out of a recording run:
   * for a test whose payload would be taken for another shape of the event
   * (its example then what the fake agent fires for that shape).
   */
  unrecorded(event: string): void;
  /**
   * Waits for the next hook of an event that no earlier call was given.
   *
   * @returns The hook; a held one still waits for its answer.
   */
  next(event: string): Promise<ReceivedHook>;
  /**
   * Hands every request to `/channel` to a handler from now on, as the
   * cockpit's listener hands its channel's: an MCP server on the same
   * address as the hooks, the run's own.
   */
  serveChannel(handle: (request: IncomingMessage, response: ServerResponse) => void): void;
  /** The address of the receiver, `http://127.0.0.1:<port>`. */
  readonly address: string;
  /** Closes the server and every connection it holds. */
  close(): Promise<void>;
}

/** The header the receiver's settings give every HTTP hook. */
export const RECEIVER_AUTHORIZATION = 'Bearer hook-receiver-test-token';

/**
 * Every hook event of the pinned Claude Code, as its settings name them. The
 * receiver registers them all, so that a test that saw no hook saw that
 * none fired. A contract test compares the list with the agent's own.
 */
export const HOOK_EVENTS: readonly string[] = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'Notification',
  'UserPromptSubmit',
  'UserPromptExpansion',
  'SessionStart',
  'SessionEnd',
  'Stop',
  'StopFailure',
  'Interrupt',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
  'PostCompact',
  'PreModelSwitch',
  'PostModelSwitch',
  'PermissionRequest',
  'PermissionDenied',
  'Setup',
  'TeammateIdle',
  'TaskCreated',
  'TaskCompleted',
  'Elicitation',
  'ElicitationResult',
  'ConfigChange',
  'WorktreeCreate',
  'WorktreeRemove',
  'InstructionsLoaded',
  'CwdChanged',
  'FileChanged',
  'DirectoryAdded',
  'MessageDisplay',
  'PreSkillShellCommand',
];

/** The events that also get a command hook: the one Claude Code does not post, and the one it tells both ways. */
const COMMAND_EVENTS = ['SessionStart', 'SessionEnd'];

const REPORT_HOOK = fileURLToPath(new URL('./report-hook.mjs', import.meta.url));

/**
 * Starts a hook receiver on a port of the loopback interface.
 *
 * @param port - The port: a free one by default; a closed receiver's, for
 * a test of a listener started again at the same address.
 * @returns The receiver, listening.
 */
export async function startHookReceiver(port = 0): Promise<HookReceiver> {
  const received: ReceivedHook[] = [];
  const held = new Set<string>();
  const unrecorded = new Set<string>();
  const untaken = new Map<string, ReceivedHook[]>();
  const waiting = new Map<string, ((hook: ReceivedHook) => void)[]>();

  function deliver(hook: ReceivedHook): void {
    received.push(hook);
    noteHook(String(hook.payload.session_id ?? hook.via), hook.payload);
    if (!unrecorded.has(hook.event)) recordHookPayload(hook.payload);
    const waiter = waiting.get(hook.event)?.shift();
    if (waiter) waiter(hook);
    else untaken.set(hook.event, [...(untaken.get(hook.event) ?? []), hook]);
    if (!held.has(hook.event)) hook.answer({});
  }

  let channel: ((request: IncomingMessage, response: ServerResponse) => void) | undefined;
  const server = createServer((request, response) => {
    if (channel !== undefined && (request.url ?? '').startsWith('/channel')) {
      channel(request, response);
      return;
    }
    void readHook(request, response).then(deliver);
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    received,
    events: () => received.map((hook) => hook.event),
    settings: (timeouts = {}) => settingsFor(address, timeouts),
    address,
    serveChannel(handle) {
      channel = handle;
    },
    hold: (event) => void held.add(event),
    unrecorded: (event) => void unrecorded.add(event),
    next(event) {
      const arrived = untaken.get(event)?.shift();
      if (arrived) return Promise.resolve(arrived);
      return new Promise((resolve) => {
        waiting.set(event, [...(waiting.get(event) ?? []), resolve]);
      });
    },
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/** Reads a request of `/<via>/<event>` as the hook it carries. */
async function readHook(request: IncomingMessage, response: ServerResponse): Promise<ReceivedHook> {
  const [via, event] = (request.url ?? '').split('/').slice(1) as ['http' | 'command', string];
  let body = '';
  for await (const chunk of request.setEncoding('utf8')) body += chunk;
  let dropped = false;
  const closedBySender = new Promise<void>((resolve) => {
    response.on('close', () => {
      if (!response.writableEnded && !dropped) resolve();
    });
  });
  return {
    event,
    via,
    headers: request.headers,
    payload: JSON.parse(body) as Record<string, unknown>,
    closedBySender,
    isOpen: () => !response.writableEnded && !response.destroyed,
    answer: (output) =>
      void response.setHeader('content-type', 'application/json').end(JSON.stringify(output)),
    drop: () => {
      dropped = true;
      response.destroy();
    },
  };
}

/** How long an HTTP hook waits for its answer, in seconds, unless a test gives its event another. */
const HOOK_TIMEOUT = 300;

function settingsFor(address: string, timeouts: Readonly<Record<string, number>>): object {
  const groups = new Map<string, object[]>();
  const add = (event: string, hook: object) =>
    groups.set(event, [...(groups.get(event) ?? []), { matcher: '*', hooks: [hook] }]);
  for (const event of HOOK_EVENTS) {
    add(event, {
      type: 'http',
      url: `${address}/http/${event}`,
      headers: { Authorization: RECEIVER_AUTHORIZATION },
      timeout: timeouts[event] ?? HOOK_TIMEOUT,
    });
  }
  for (const event of COMMAND_EVENTS) {
    add(event, { type: 'command', command: reportCommand(`${address}/command/${event}`) });
  }
  return { hooks: Object.fromEntries(groups) };
}

/** The command line of a hook that reports to an address, each word quoted for the shell. */
function reportCommand(url: string): string {
  return [process.execPath, REPORT_HOOK, url].map((word) => `'${word}'`).join(' ');
}

/**
 * Tells whether a hook's connection stays open through a bound: an absence
 * has no sign to wait for.
 *
 * @param hook - A held hook.
 * @param ms - The bound, from `PATIENCE`.
 */
export async function staysOpen(hook: ReceivedHook, ms: number): Promise<boolean> {
  let closed = false;
  void hook.closedBySender.then(() => {
    closed = true;
  });
  return !(await cameTrue(() => closed || !hook.isOpen(), ms));
}

/**
 * Tells whether the agent closed a hook's connection within a bound.
 *
 * @param hook - A held hook.
 * @param ms - The bound, from `PATIENCE`.
 */
export async function closedWithin(hook: ReceivedHook, ms: number): Promise<boolean> {
  let closed = false;
  void hook.closedBySender.then(() => {
    closed = true;
  });
  return cameTrue(() => closed, ms);
}
