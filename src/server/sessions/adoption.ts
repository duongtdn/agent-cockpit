/**
 * The state a live session found as the cockpit starts is rebuilt into:
 * one table, from where its agent stands by its own record since the
 * launch, what its screen shows where the record cannot tell, and how its
 * launch gave its first prompt. A pure function, so that every row is
 * tested as it is.
 *
 * @packageDocumentation
 */

import type { Pending, Session, StartupDialog } from '../../shared/session.js';
import type { AgentStanding, OpenCall, RecordStanding, ScreenReading } from '../driver.js';
import type { SessionCourse } from './session-states.js';

/**
 * How often the record of a session found at a screen its record does not
 * explain is read again: the agent writes its record a moment after its
 * hooks.
 */
export const RECORD_LAG_INTERVAL_MS = 100;

/**
 * How long the record of such a session is read again before it is
 * rebuilt from what it holds: the agent's record has been seen to lag its
 * hooks by about a second.
 */
export const RECORD_LAG_BOUND_MS = 2_000;

/** What a rebuild knows of the launch: how its first prompt was given, and when. */
export interface LaunchFacts {
  /** On the agent's command line, to be typed once it was ready, or none. */
  readonly prompt: 'command-line' | 'typed' | 'none';
  /** When it was launched; the rebuild's start for a session with no launch file. */
  readonly launchedAt: string;
}

/** What a rebuild read of the screen, or that it could read none. */
export type ScreenSeen =
  | {
      /** The screen could not be read: gone, or a person scrolling back. */
      readonly seen: 'unreadable';
    }
  | {
      readonly seen: 'read';
      /** What it showed, as the driver read it. */
      readonly shows: ScreenReading['shows'];
      /** The dialog shown, when the driver named it. */
      readonly dialog?: StartupDialog;
      /**
       * Whether the agent showed it waits for a prompt on two readings in a
       * row that were alike; `false` whenever the row does not ask it.
       */
      readonly ready: boolean;
    };

/** What a rebuild reads of the screen: what it shows, or that and whether the agent is ready. */
export type ScreenNeed = 'shows' | 'shows-and-ready';

/**
 * What watches a rebuilt session once it is live: none; the start-up
 * watch, as at a launch; the start-up watch with its rule for the input
 * box shown with no hook made the agent's readiness; the watch of a panel
 * its launch prompt opened.
 */
export type RebuiltWatch = 'none' | 'start-up' | 'start-up-idle-box' | 'panel';

/** A channel call a session found live waits on: its request went with the stopped server. */
export interface LostRequest {
  /** The agent's id of the call. */
  readonly ref: string;
  /** When the agent recorded it. */
  readonly at: string;
  /** The channel's message it calls. */
  readonly message: string;
}

/** The rebuilt state of a session found live. */
export interface Rebuilt {
  /**
   * Its course, as the core follows it from then on. A course waiting on
   * a call handed on lists for it what the core cannot open: a wait in the
   * terminal in place of the ask of `reopen`, nothing for `lostRequests`.
   */
  readonly course: SessionCourse;
  /** Whether its agent counts as heard past its start: its record told a turn or a command. */
  readonly heard: boolean;
  /** What watches it once it is live. */
  readonly watch: RebuiltWatch;
  /** The one call of its own open behind a dialog, whose ask the core takes back. */
  readonly reopen?: OpenCall;
  /** The channel's calls open since before the start, oldest first, whose requests the core settles lost and waits on; absent for none. */
  readonly lostRequests?: readonly LostRequest[];
}

/**
 * Tells what a rebuild reads of a session's screen before its course: what
 * it shows, for every session, since a dialog may wait where the record
 * lags; and, for a session launched with no prompt on its command line
 * that recorded nothing, also whether the agent waits for a prompt.
 *
 * @param standing - Where the agent stands; `undefined` when its record could not be read.
 * @param launch - How the launch gave its first prompt.
 */
export function screenNeeded(standing: AgentStanding | undefined, launch: LaunchFacts): ScreenNeed {
  if (standing?.kind === 'resting' || standing?.kind === 'in-turn') return 'shows';
  return launch.prompt === 'command-line' ? 'shows' : 'shows-and-ready';
}

/**
 * Tells whether a session's record may not hold yet the ask its screen
 * shows, so that it is worth reading again: a screen its record does not
 * explain ({@link screenUnexplained}) that may be an ask's dialog — one of
 * no name, or a dialog that is no start-up dialog. A named start-up dialog
 * or a panel is never an ask's: the screen alone decides it.
 *
 * @param read - Where the agent stands and its tasks; `undefined` when its record could not be read.
 * @param screen - What was read of its screen.
 * @returns Whether to read the record again.
 */
export function recordLags(read: RecordStanding | undefined, screen: ScreenSeen): boolean {
  return screenUnexplained(read, screen) && mayBeAnAsksDialog(screen);
}

/**
 * Whether a session's screen shows no input box that its record does not
 * explain: no call of its own open that a dialog would be for. A session
 * resting with a background task running is explained: the dialog may be
 * the task's. A record that could not be read explains nothing here.
 */
function screenUnexplained(read: RecordStanding | undefined, screen: ScreenSeen): boolean {
  if (read === undefined || !showsNoInputBox(screen)) return false;
  const { standing } = read;
  if (standing.kind === 'in-turn') return ownCallsOf(standing).length === 0;
  if (standing.kind === 'resting') return read.tasks.length === 0;
  return true;
}

/** Whether what the screen shows may be an ask's dialog: not a named start-up dialog, not a panel. */
function mayBeAnAsksDialog(screen: ScreenSeen): boolean {
  if (screen.seen !== 'read') return false;
  return screen.shows === 'unknown' || (screen.shows === 'dialog' && screen.dialog === undefined);
}

/** What a rebuild reads of the app's channel. */
export interface RebuiltChannel {
  /**
   * When this process began to take its sessions back: a channel call
   * recorded later is on its way to it, not lost.
   */
  readonly startedAt: string;
  /** Whether a tool of the channel's server is one of the assignment loop's. */
  readonly isLoopTool: (tool: string) => boolean;
}

/**
 * Rebuilds a session found live: its course, whether it is heard past its
 * start, and what watches it.
 *
 * @param key - The session's key.
 * @param read - Where its agent stands and its tasks; `undefined` when its record could not be read.
 * @param screen - What was read of its screen.
 * @param launch - How its launch gave its first prompt, and when.
 * @param channel - What the rebuild reads of the app's channel.
 */
export function rebuiltCourse(
  key: string,
  read: RecordStanding | undefined,
  screen: ScreenSeen,
  launch: LaunchFacts,
  channel: RebuiltChannel,
): Rebuilt {
  const standing = read?.standing;
  if (standing?.kind === 'resting') {
    return heard({ session: restingSession(key, standing, read, screen) });
  }
  if (standing?.kind === 'in-turn') return inTurnRebuilt(key, standing, read, screen, channel);
  return nothingRecorded(key, screen, launch);
}

/** A course rebuilt from a record that told a turn: heard, watched by nothing. */
function heard(course: SessionCourse, handedOn: Partial<Rebuilt> = {}): Rebuilt {
  return { course, heard: true, watch: 'none', ...handedOn };
}

/**
 * A turn over: `idle`; but `waiting` in the terminal at a screen with no
 * input box the record does not explain (read again for its bound where
 * it may be an ask's dialog), unless a background task runs, whose the
 * dialog may be.
 */
function restingSession(
  key: string,
  standing: Extract<AgentStanding, { kind: 'resting' }>,
  read: RecordStanding | undefined,
  screen: ScreenSeen,
): Session {
  if (screenUnexplained(read, screen)) {
    return { key, state: 'waiting', since: standing.at, pending: [{ kind: 'terminal' }] };
  }
  return idleOf(key, standing, read);
}

function idleOf(
  key: string,
  standing: Extract<AgentStanding, { kind: 'resting' }>,
  read: RecordStanding | undefined,
): Session {
  const { at, lastMessage, error } = standing;
  const tasks = read?.tasks ?? [];
  return {
    key,
    state: 'idle',
    since: at,
    ...(lastMessage === undefined ? {} : { lastMessage }),
    ...(error === undefined ? {} : { error }),
    ...(tasks.length === 0 ? {} : { backgroundTasks: tasks }),
  };
}

/**
 * A turn open: `busy`; `waiting` in the terminal when the screen shows no
 * input box — on the one call of its own open, whose ask is handed on, on
 * several, or on a dialog the record does not explain; `waiting` on the
 * channel's calls lost, whose requests are handed on, whatever the screen
 * shows. The prompt stays withdrawable only while nothing else of the
 * turn is recorded.
 */
function inTurnRebuilt(
  key: string,
  standing: Extract<AgentStanding, { kind: 'in-turn' }>,
  read: RecordStanding | undefined,
  screen: ScreenSeen,
  channel: RebuiltChannel,
): Rebuilt {
  const tasks = read?.tasks ?? [];
  const turn = {
    promptTakenAt: standing.at,
    ...(tasks.length === 0 ? {} : { tasksDuringTurn: tasks }),
  };
  const calls = ownCallsOf(standing);
  const lostRequests = lostRequestsOf(standing, channel);
  const atADialog = showsNoInputBox(screen);
  if (atADialog || lostRequests.length > 0) {
    const waitedOn = [...(atADialog ? calls : []), ...lostRequests];
    const waiting: Session = {
      key,
      state: 'waiting',
      since: oldestTime(waitedOn) ?? standing.at,
      pending: atADialog ? [{ kind: 'terminal' }] : [],
    };
    const [only, ...others] = calls;
    return heard(
      { session: waiting, ...turn },
      {
        ...(atADialog && only !== undefined && others.length === 0 ? { reopen: only } : {}),
        ...(lostRequests.length === 0 ? {} : { lostRequests }),
      },
    );
  }
  const busy: Session = { key, state: 'busy', since: standing.at };
  const withdrawable =
    calls.length === 0 && standing.calls.length === 0 ? standing.withdrawable : undefined;
  return heard({
    session: busy,
    ...turn,
    ...(withdrawable === undefined ? {} : { withdrawablePrompt: withdrawable }),
  });
}

/**
 * The channel's calls open that the agent recorded by the start, oldest
 * first, as the requests lost with the stopped server. The agent records a
 * call before it sends it: one recorded since is on its way to this
 * process, which opens its request as it arrives. A call of a tool of the
 * assignment loop is no request: the new process keeps no assignment, and
 * the agent learns of the stream gone by itself.
 */
function lostRequestsOf(
  standing: Extract<AgentStanding, { kind: 'in-turn' }>,
  { startedAt, isLoopTool }: RebuiltChannel,
): LostRequest[] {
  return byTime(standing.calls).flatMap(({ ref, at, channel }) =>
    channel === undefined || isLoopTool(channel) || Date.parse(at) > Date.parse(startedAt)
      ? []
      : [{ ref, at, message: channel }],
  );
}

/** The earliest of the times, `undefined` for none. */
function oldestTime(waitedOn: readonly { readonly at: string }[]): string | undefined {
  return byTime(waitedOn)[0]?.at;
}

/**
 * A session whose agent recorded nothing since its launch, or whose record
 * could not be read: a start-up dialog or a panel waits in the terminal,
 * and so does any other screen with no input box, its start watched; the
 * agent ready for a prompt it was not launched with is `idle`; anything
 * else is `starting`, watched as a launch is.
 */
function nothingRecorded(key: string, screen: ScreenSeen, launch: LaunchFacts): Rebuilt {
  const since = launch.launchedAt;
  const promptOnCommandLine = launch.prompt === 'command-line';
  if (screen.seen === 'read' && showsNoInputBox(screen)) {
    const pending: Pending =
      screen.shows === 'dialog' && screen.dialog !== undefined
        ? { kind: 'terminal', dialog: screen.dialog }
        : { kind: 'terminal' };
    const watch = promptOnCommandLine && screen.shows === 'panel' ? 'panel' : 'start-up';
    return {
      course: { session: { key, state: 'waiting', since, pending: [pending] } },
      heard: false,
      watch,
    };
  }
  if (!promptOnCommandLine && screen.seen === 'read' && screen.ready) {
    return heard({ session: { key, state: 'idle', since } });
  }
  return {
    course: { session: { key, state: 'starting', since } },
    heard: false,
    watch: promptOnCommandLine ? 'start-up' : 'start-up-idle-box',
  };
}

/** Whether the screen shows something over the input box, read so: a dialog, a panel, a screen of no name. */
function showsNoInputBox(screen: ScreenSeen): boolean {
  return (
    screen.seen === 'read' &&
    (screen.shows === 'dialog' || screen.shows === 'panel' || screen.shows === 'unknown')
  );
}

/** The open calls of the session's own, oldest first: the app channel's call waits on no person. */
function ownCallsOf(standing: Extract<AgentStanding, { kind: 'in-turn' }>): readonly OpenCall[] {
  return byTime(standing.calls.filter((call) => call.channel === undefined));
}

/** The items, oldest first. */
function byTime<T extends { readonly at: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
