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

/** What a rebuild knows of the launch: how its first prompt was given, and when. */
export interface LaunchFacts {
  /** On the agent's command line, to be typed once it was ready, or none. */
  readonly prompt: 'command-line' | 'typed' | 'none';
  /** When it was launched; the rebuild's start for a session with no launch file. */
  readonly launchedAt: string;
}

/** What a rebuild read of the screen, or why it read none. */
export type ScreenSeen =
  | {
      /** The row reads no screen. */
      readonly seen: 'not-read';
    }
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

/** What a rebuild reads of the screen: nothing, what it shows, or that and whether the agent is ready. */
export type ScreenNeed = 'none' | 'shows' | 'shows-and-ready';

/**
 * What watches a rebuilt session once it is live: none; the start-up
 * watch, as at a launch; the start-up watch with its rule for the input
 * box shown with no hook made the agent's readiness; the watch of a panel
 * its launch prompt opened.
 */
export type RebuiltWatch = 'none' | 'start-up' | 'start-up-idle-box' | 'panel';

/** The rebuilt state of a session found live. */
export interface Rebuilt {
  /** Its course, as the core follows it from then on. */
  readonly course: SessionCourse;
  /** Whether its agent counts as heard past its start: its record told a turn or a command. */
  readonly heard: boolean;
  /** What watches it once it is live. */
  readonly watch: RebuiltWatch;
}

/**
 * Tells what a rebuild reads of a session's screen before its course: none
 * where the record tells the state, what the screen shows where an open
 * call's dialog or a start may wait, and, for a session launched with no
 * prompt on its command line that recorded nothing, also whether the agent
 * waits for a prompt.
 *
 * @param standing - Where the agent stands; `undefined` when its record could not be read.
 * @param launch - How the launch gave its first prompt.
 */
export function screenNeeded(standing: AgentStanding | undefined, launch: LaunchFacts): ScreenNeed {
  if (standing?.kind === 'resting') return 'none';
  if (standing?.kind === 'in-turn') return ownCallsOf(standing).length > 0 ? 'shows' : 'none';
  return launch.prompt === 'command-line' ? 'shows' : 'shows-and-ready';
}

/**
 * Rebuilds a session found live: its course, whether it is heard past its
 * start, and what watches it. A screen the row does not read is taken as
 * not read.
 *
 * @param key - The session's key.
 * @param read - Where its agent stands and its tasks; `undefined` when its record could not be read.
 * @param screen - What was read of its screen.
 * @param launch - How its launch gave its first prompt, and when.
 */
export function rebuiltCourse(
  key: string,
  read: RecordStanding | undefined,
  screen: ScreenSeen,
  launch: LaunchFacts,
): Rebuilt {
  const standing = read?.standing;
  const seen = screenNeeded(standing, launch) === 'none' ? { seen: 'not-read' as const } : screen;
  if (standing?.kind === 'resting') return heard({ session: idleOf(key, standing, read) });
  if (standing?.kind === 'in-turn') return heard(inTurnCourse(key, standing, read, seen));
  return nothingRecorded(key, seen, launch);
}

/** A course rebuilt from a record that told a turn: heard, watched by nothing. */
function heard(course: SessionCourse): Rebuilt {
  return { course, heard: true, watch: 'none' };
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
 * A turn open: `busy`, but `waiting` in the terminal when a call of its own
 * is open and the screen shows no input box — a dialog no hook holds any
 * more. The prompt stays withdrawable only while nothing else of the turn
 * is recorded.
 */
function inTurnCourse(
  key: string,
  standing: Extract<AgentStanding, { kind: 'in-turn' }>,
  read: RecordStanding | undefined,
  screen: ScreenSeen,
): SessionCourse {
  const tasks = read?.tasks ?? [];
  const turn = {
    promptTakenAt: standing.at,
    ...(tasks.length === 0 ? {} : { tasksDuringTurn: tasks }),
  };
  const calls = ownCallsOf(standing);
  const oldest = calls[0];
  if (oldest !== undefined && showsNoInputBox(screen)) {
    const waiting: Session = {
      key,
      state: 'waiting',
      since: oldest.at,
      pending: [{ kind: 'terminal' }],
    };
    return { session: waiting, ...turn };
  }
  const busy: Session = { key, state: 'busy', since: standing.at };
  const withdrawable =
    calls.length === 0 && standing.calls.length === 0 ? standing.withdrawable : undefined;
  return {
    session: busy,
    ...turn,
    ...(withdrawable === undefined ? {} : { withdrawablePrompt: withdrawable }),
  };
}

/**
 * A session whose agent recorded nothing since its launch, or whose record
 * could not be read: a start-up dialog or a panel waits in the terminal;
 * the agent ready for a prompt it was not launched with is `idle`;
 * anything else is `starting`, watched as a launch is.
 */
function nothingRecorded(key: string, screen: ScreenSeen, launch: LaunchFacts): Rebuilt {
  const since = launch.launchedAt;
  const promptOnCommandLine = launch.prompt === 'command-line';
  if (screen.seen === 'read' && (screen.shows === 'dialog' || screen.shows === 'panel')) {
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
  return standing.calls
    .filter((call) => call.channel === undefined)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
