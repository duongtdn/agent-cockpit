/**
 * The sessions core: the registry of the cockpit's sessions by key, their
 * states as the driver's events and the host tell them, their launches,
 * the prompts typed into them and their ends, and the list an app and the
 * browser follow. It speaks to tmux only through the session host, and to
 * the agent only through the driver. What a run, a send or an open does
 * in each state is the units of work's (`units-of-work.ts`), on top of it.
 *
 * @packageDocumentation
 */

import { randomUUID } from 'node:crypto';
import type { AskingTask, AskSettled, InputAnswer } from '../../shared/ask.js';
import type { ChannelDenial } from '../../shared/channel.js';
import { CockpitError } from '../../shared/cockpit-error.js';
import {
  type BackgroundTask,
  type EndedSession,
  type EndReason,
  type EndResult,
  type InterruptResult,
  isSessionKey,
  type Pending,
  type Session,
} from '../../shared/session.js';
import type { SessionsActivity } from '../activity/activity.js';
import type { ConversationBeginning } from '../activity/mapping.js';
import type { HeldHook, HookHold } from '../agent-listener/agent-listener.js';
import type { Answering, Asks, SettledByAgent } from '../asks/asks.js';
import {
  type AgentEndReason,
  type AskOfCall,
  type Confinement,
  type Conversation,
  type Driver,
  type DriverEvent,
  type DriverPart,
  type HookAddress,
  type HookRequest,
  type JsonValue,
  type LaunchChannel,
  type OpenCall,
  type RecordStanding,
  type ScreenReading,
  type TypingOutcome,
  TypingStoppedError,
} from '../driver.js';
import type { Attachment, SessionHost, TerminalSize } from '../session-host/session-host.js';
import { SessionHostError } from '../session-host/session-host-error.js';
import type { LaunchFile } from '../state/launch-files.js';
import type { TerminalHold } from '../terminal-hold.js';
import { fulfilledWithin, pausedFor, settlesBeforeAbort } from './abort-race.js';
import {
  type LaunchFacts,
  type LostRequest,
  RECORD_LAG_BOUND_MS,
  RECORD_LAG_INTERVAL_MS,
  type Rebuilt,
  rebuiltCourse,
  recordLags,
  type ScreenNeed,
  type ScreenSeen,
  screenNeeded,
} from './adoption.js';
import { ATTACH_INTERVAL_MS, type AttachWatch, createAttachWatch } from './attach-watch.js';
import {
  endAfterInterrupt,
  type InterruptedBeforeEnd,
  interruptBeforeEnd,
} from './end-after-interrupt.js';
import { FirstPrompt, type StartingSession } from './first-prompt.js';
import { Followers } from './followers.js';
import { Launches } from './launch.js';
import { LaunchPromptWatch } from './launch-prompt-watch.js';
import type { FoundSession } from './live-sessions.js';
import { LivenessWatch } from './liveness-watch.js';
import { typingFailure, wrongState } from './refusals.js';
import { requestIdOf } from './request-ids.js';
import { SessionLifecycle } from './session-lifecycle.js';
import {
  type AgentPending,
  asksSettledBy,
  courseAfter,
  courseAsked,
  courseLetGo,
  courseSettled,
  courseTaskAsked,
  courseWithdrawn,
  courseWorkNoLongerAwaited,
  isOfTheActivityOnly,
  isWorkAwaited,
  ownTurnOf,
  type SessionCourse,
  tasksKnown,
  waitsOnAnAsk,
  withdrawableOf,
} from './session-states.js';
import {
  type DialogShown,
  type StartUpReading,
  StartUpWatch,
  type StartUpWatchOptions,
} from './start-up-watch.js';
import {
  type InterruptedSession,
  interruptTurn,
  type TerminalAsk,
  type TerminalAskClosing,
} from './turn-interrupt.js';
import { SessionTypingTerminal } from './typing-terminal.js';
import { WithdrawnWatch } from './withdrawn-watch.js';

export { RECORD_LAG_BOUND_MS, RECORD_LAG_INTERVAL_MS } from './adoption.js';
export { INPUT_BOX_BOUND_MS } from './input-box-wait.js';
export { PROMPT_BOUND_MS } from './launch-prompt-watch.js';
export { wrongState } from './refusals.js';
export { SCREEN_INTERVAL_MS } from './screen-watch.js';
export { READY_BOUND_MS, START_DEADLINE_MS } from './start-up-watch.js';

/**
 * How often the host is listed to see sessions that are gone. A session's
 * end then reaches the app's page within a second, as its other changes
 * do; one list asks tmux once for every session, a few milliseconds, and
 * none is asked while no session lives. An attached terminal tells its
 * session's end sooner.
 */
export const LIVENESS_INTERVAL_MS = 1000;

/**
 * Why an operation on a session — a run, a send, an open, an interrupt, an end — did
 * not settle as it would have: the cockpit was closed first. It carries no
 * code, since no request of an app's can mend it — on the wire it is a 500
 * with no body — and the session, if its agent was started, goes on in
 * tmux, as every session does when the app's server stops.
 */
export class SessionsClosedError extends Error {
  override readonly name = 'SessionsClosedError';

  /** @param key - The key of the operation that was pending. */
  constructor(key: string) {
    super(
      `The cockpit was closed before the operation on the session ${key} settled; an agent already started goes on in tmux.`,
    );
  }
}

/**
 * Hands out the address and token a session's hooks report with, and takes
 * the token back: the agent-facing listener's side of a session.
 */
export interface HookAccess {
  /**
   * Mints a new token for a launch of the session, which the listener
   * accepts from now on in place of any earlier one of that key.
   *
   * @param key - The session's key.
   * @returns Where its hooks report, and with which token.
   */
  grant(key: string): HookAddress;
  /**
   * Accepts again the token a live session was launched with, by an
   * earlier process of the app: the listener takes it for the key from now
   * on, in place of any earlier one, as {@link grant} does without minting.
   * The session's agent keeps the address and the token it was launched
   * with, and cannot be given new ones.
   *
   * @param key - The session's key.
   * @param token - The token its launch file keeps.
   */
  accept(key: string, token: string): void;
  /**
   * Revokes the session's token: the listener refuses it from now on.
   *
   * @param key - The session's key.
   */
  revoke(key: string): void;
  /**
   * Tells whose a token is: the key of the session it was last granted to,
   * not revoked since.
   *
   * @param token - The token a request carried.
   * @returns The key; `undefined` for a token no live launch holds.
   */
  keyOf(token: string | undefined): string | undefined;
}

/**
 * The app's channel as the sessions core works with it: how each launch
 * names it to its agent, and the closing of a launch's calls as its
 * session leaves `launching` or `live`.
 */
export interface SessionsChannel {
  /** The channel, as a launch gives it to the driver. */
  readonly launch: LaunchChannel;
  /**
   * Closes a launch's channel: its open requests settled `cancelled`, its
   * calls still being checked dropped. Idempotent.
   *
   * @param connection - The launch's connection.
   */
  closeConnection(connection: string): void;
  /**
   * Records a request of a session found live, pending when the earlier
   * process stopped, as settled `lost`: its stream went with that process.
   * The settlement is kept for the snapshot, told to the `settled`
   * followers of its message and recorded; an answer to it is refused
   * `already-settled`.
   *
   * @param key - The session's key.
   * @param id - The request's id, made from the agent's call.
   * @param message - The channel's message the call sent.
   * @param at - When it was settled.
   * @returns Whether it was settled: not when the session is gone, nor when
   * this process holds a request of the id, open or settled, the call's
   * request having reached it.
   */
  lostAtStart(key: string, id: string, message: string, at: string): boolean;
  /**
   * Tells a tool of the assignment loop from a message's.
   *
   * @param tool - A tool of the channel's server, by its bare name.
   * @returns Whether it is the waiting tool, a result tool or the failure tool.
   */
  isLoopTool(tool: string): boolean;
}

/** A session's launch as the channel reads it. */
export interface ChannelLaunch {
  /** The launch's connection. */
  readonly connection: string;
  /** The conversation the session works in. */
  readonly conversationId: string;
}

/** Where a channel request opened: its session's key, and the background task that made it. */
export interface RequestPlace {
  /** The session's key. */
  readonly key: string;
  /** The background task; none for the session's own request. */
  readonly task?: AskingTask;
}

/** The sessions' folders in the state folder. */
export interface SessionFolders {
  /**
   * Makes sure the session's folder exists, readable by the app's user
   * alone.
   *
   * @param key - The session's key.
   * @returns The folder's absolute path.
   */
  prepare(key: string): Promise<string>;
  /**
   * Deletes the session's folder and all it holds — the files the driver
   * wrote there, its hook token among them. A symbolic link in it, or in its
   * place, is deleted as a link: what it leads to is left as it is. Nothing
   * to do when the key has no folder. Callers serialize it with `prepare`
   * for the same key, in the key's queue: a folder prepared while it is
   * deleted could be lost under a launch.
   *
   * @param key - The session's key.
   * @throws `TypeError` when the key is not of the form `[a-z0-9-]+`: its
   * folder could lie outside the sessions' folder, and nothing is deleted.
   * The file system's error when the folder cannot be deleted whole.
   */
  remove(key: string): Promise<void>;
  /**
   * Writes the launch file of the session, in its prepared folder, in
   * place of an earlier launch's: aside, then renamed, readable by the
   * app's user alone.
   *
   * @param key - The session's key.
   * @param launch - The launch.
   * @throws `TypeError` when the key is not of the form `[a-z0-9-]+`. The
   * file system's error when it cannot be written.
   */
  writeLaunch(key: string, launch: LaunchFile): Promise<void>;
  /**
   * Reads the launch file of the session.
   *
   * @param key - The session's key.
   * @returns The launch; `undefined` when the key has no file, or one that
   * holds no launch of this version.
   * @throws `UntrustedStateError` when the file is a symbolic link, no
   * regular file or another user's; `TypeError` when the key is not of the
   * form `[a-z0-9-]+`; the file system's error when it cannot be read.
   */
  readLaunch(key: string): Promise<LaunchFile | undefined>;
}

/** What the sessions core works with. */
export interface SessionsOptions {
  /** Where the sessions live. */
  readonly host: SessionHost;
  /** The driver of the agent the sessions run. */
  readonly driver: Driver;
  /** The listener's side of each session. */
  readonly hooks: HookAccess;
  /** Where each session's files go. */
  readonly folders: SessionFolders;
  /**
   * Gives the environment a launch starts from, before the driver's
   * changes: the server's, without what the app hides from its sessions.
   */
  readonly environment: () => Readonly<Record<string, string>>;
  /**
   * Admits the agent a launch with this environment would run, before
   * anything of the launch is listed or written: rejects with why it may
   * not run (`agent-not-found`, `agent-too-old`).
   */
  readonly admitAgent: (environment: Readonly<Record<string, string>>) => Promise<void>;
  /**
   * Reads what a launch's agent must not reach, at each launch, before
   * anything of it is written: a launch whose confinement cannot be read
   * fails with that error.
   */
  readonly confinement: () => Promise<Confinement>;
  /** Holds the keys of the page's terminals of a session while a prompt is typed into it. */
  readonly holds: TerminalHold;
  /**
   * The asks of every session: the core opens there what its sessions'
   * agents ask a person, settles them from what the agents tell, and
   * follows the app's answers.
   */
  readonly asks: Asks;
  /**
   * Sends a signal to a process: how a session's agent is asked to end
   * gracefully. `process.kill` when left out.
   */
  readonly signal?: (pid: number, signal: NodeJS.Signals) => void;
  /**
   * Whether an MCP server's input request is held for the app (`'app'`)
   * or let go to the agent's terminal (`'terminal'`, when left out).
   */
  readonly elicitations?: 'terminal' | 'app';
  /** The app's channel; none with no channel. */
  readonly channel?: SessionsChannel;
  /**
   * The activity the sessions feed: the facts they heard, the prompts they
   * send (noted before the agent can take them), their withdrawals and
   * their removals. None in a core that keeps no activity.
   */
  readonly activity?: SessionsActivity;
}

/** One launch of a session's agent, what the units of work decided: which conversation, where, with what. */
export interface SessionLaunch {
  /** The key of the session's unit of work. */
  readonly key: string;
  /** The folder the agent works in: an absolute path. */
  readonly directory: string;
  /** The conversation the agent works in: one it keeps, resumed, or a new one under this id. */
  readonly conversationId: string;
  /** Whether the conversation is resumed; a new one is started when left out. */
  readonly resume?: boolean;
  /**
   * The first prompt; absent for a launch to type in, which starts at
   * `idle`. One the driver cannot pass on the agent's command line is
   * typed once the agent is ready: the session stays `starting` until the
   * agent takes it.
   */
  readonly prompt?: string;
  /** The job's driver part, checked, laid over the app's options at launch; none when it has none. */
  readonly part?: DriverPart;
  /**
   * For a new conversation, what began it: the conversation the key leaves
   * and the history entry recorded for the new one. Handed to the activity
   * before the agent runs, so that the agent's first word of the
   * conversation tells the move with its reason.
   */
  readonly began?: ConversationBeginning;
}

/**
 * The cockpit's sessions: those it launched in this process, each by its
 * key, `ended` ones included.
 */
export interface Sessions {
  /**
   * Launches the agent of a key with no live session, and resolves once
   * the session leaves `starting`. An `ended` session of the key is
   * replaced by the new one.
   *
   * @param launch - See {@link SessionLaunch}.
   * @returns The session as it left `starting`: `busy` (the prompt taken),
   * `idle` (no prompt, or one the agent took without a turn), `waiting` (a
   * dialog in the terminal, which a person must answer), or `ended` (the
   * agent was gone before it reported: `declined` when it left a dialog).
   * A first prompt typed after the start settles the launch once the agent
   * took it (`busy`), or at `waiting` when a dialog showed first, never
   * waiting for a person: {@link firstPrompt} then tells what became of it.
   * @throws `TypeError` for a key that is no session key.
   * @throws `CockpitError` `wrong-state` when the key has a live session;
   * `unobservable` when the agent reported nothing and showed no dialog by
   * {@link START_DEADLINE_MS}, or within {@link READY_BOUND_MS} of showing
   * its input box: the session was ended. For a first prompt typed after
   * the start, what a send fails with (`prompt-not-taken`, `wrong-state`,
   * also when the session left `starting` before the box showed): the
   * session is then `idle`, unless it had left `starting`. What the agent's admission rejects with
   * (`agent-not-found`, `agent-too-old`), and what the driver's launch
   * rejects with (such as `sandbox-unavailable`).
   * @throws `SessionsClosedError` when the core is closed before the launch
   * settles, or was closed before it: a launch not yet on the host stops,
   * one already there goes on, unwatched.
   * @throws `SessionHostError` `session-exists` when a session of the key
   * lives on the host, one the caller did not have taken back
   * ({@link adopt}): nothing is written for it, and it is not listed.
   * Other `SessionHostError`s when the host fails.
   */
  launch(launch: SessionLaunch): Promise<Session>;
  /**
   * Types a prompt into an `idle` session, the keys of the page's
   * terminals held meanwhile, and resolves once the agent took it.
   *
   * @param key - The session's key.
   * @param prompt - The prompt.
   * @returns The session once the agent took the prompt.
   * @throws `CockpitError` `wrong-state` with the state the session is in
   * when it is not `idle` or is being ended, or when the typing found anything but the input
   * box, or the hooks told of anything but the prompt's own turn;
   * `prompt-not-taken` when the agent did not take it, the box cleared and
   * the person's draft put back. What the host fails with.
   */
  send(key: string, prompt: string): Promise<Session>;
  /**
   * What became of the first prompt of a key's session typed after the
   * start, whose launch may have settled `waiting` before it was typed.
   *
   * @param key - The session's key.
   * @returns A promise that settles once the agent took it (`busy`), or the
   * session ended first (`ended`), or that rejects as the launch would
   * have; `undefined` when the key's session has no prompt typed after
   * the start.
   * @throws (the promise) `CockpitError` `prompt-not-taken`, `wrong-state`
   * as {@link launch} lists; `SessionsClosedError` once the core is closed
   * before it settled.
   */
  firstPrompt(key: string): Promise<Session> | undefined;
  /**
   * Ends a live session gracefully: its agent is sent the driver's signal
   * and given the driver's bound to exit, keeping its conversation, then
   * killed on the host. The session is `ended` for the reason given. From
   * the moment it is asked until the session is gone, a send to it is
   * refused.
   *
   * @param key - The session's key.
   * @param reason - Why the cockpit ends it.
   * @returns The background tasks known running as its process went,
   * stopped with it: those an `idle` session listed, or those a session in
   * a turn listed before it and the subagents the turn started; none with
   * no live session. Settles once the session ended, its end told, however
   * its going was seen first. Asked of a session the cockpit is already
   * ending, or whose going from the host began, it waits for that end, its
   * reason kept, and gives the tasks that end stopped; when that end's kill
   * failed, it ends the session itself, for its own reason.
   * @throws `SessionHostError` when the host cannot kill a session that
   * outlived the bound: the session is live again, its agent heard, its
   * reason what it was, and a later end may kill it.
   * @throws `SessionsClosedError` when the core is closed, or is closed
   * while the agent is given its bound: nothing is signalled or killed
   * once it is.
   */
  end(key: string, reason: EndReason): Promise<readonly BackgroundTask[]>;
  /**
   * Ends a key's session as an app asks: its turn interrupted first, then
   * ended as {@link end} does. A `busy` session, or one waiting on more
   * than the terminal, has its turn interrupted as {@link interrupt} does,
   * but a prompt it withdraws is left in the box (no key goes in once the
   * end was asked), then is ended whether or not the interrupt was
   * confirmed; an `idle` one, or one waiting in the terminal only (a
   * start-up dialog, a panel), is ended at once, no key pressed. A session
   * the cockpit is ending already has that end awaited, its reason kept;
   * one that end left live, its kill failed, is then ended by this one, by
   * its state then, its turn interrupted first. From the moment it is
   * asked, a process that goes ended for the reason given, though the
   * agent said otherwise or a start-up dialog showed.
   *
   * @param key - The session's key.
   * @param reason - Why the cockpit ends it.
   * @returns `ended` once the session ended, its process gone, with the
   * background tasks known running as it went, stopped with it;
   * `nothing-to-end` with the session's state, none for a key with no
   * session, on an `ended` one.
   * @throws `CockpitError` `wrong-state` on a `starting` session.
   * @throws `SessionHostError` when the host cannot kill a session that
   * outlived the driver's bound: the session is live again, heard, and a
   * later end may kill it.
   * @throws `SessionsClosedError` when the core is closed, or is closed
   * before the end settles: nothing more is pressed, signalled or killed.
   */
  interruptAndEnd(key: string, reason: EndReason): Promise<EndResult>;
  /**
   * Does the first half of {@link interruptAndEnd}, and gives the second
   * to carry out later: the session's turn interrupted as that end
   * interrupts it, or the end under way joined, the reason prevailing
   * from now on over the agent's word, as it does there. What waits
   * between the halves is the caller's: a launch that replaces the
   * session interrupts it before it is admitted, so that no other key's
   * start waits behind the interrupt, and ends it once admitted.
   *
   * @param key - The session's key.
   * @param reason - Why the cockpit ends it.
   * @returns The end to carry out. `end` ends the session as {@link end}
   * does and gives the tasks it stopped (none when no live session is
   * left); a session changed since the first half and in a turn again (a
   * person's prompt, an ask) is interrupted first, as that half does,
   * while a turn that half could not confirm stopped gets nothing more
   * pressed. `abandon` lets the reason go when the caller will not end
   * it. Either settles the reason; the other then does nothing.
   * @throws `CockpitError` `wrong-state` on a `starting` session.
   * @throws `SessionsClosedError` when the core is closed, or is closed
   * before the interrupt settles: nothing more is pressed.
   */
  interruptToEnd(key: string, reason: EndReason): Promise<EndToCarryOut>;
  /**
   * Interrupts the turn of a key's session, as `interruptTurn` does, once,
   * never twice, on a `busy` session or one waiting on more than the
   * terminal: the driver's reply written to the hook of its oldest ask
   * the app can answer, no key pressed, every ask of the turn settled
   * `cancelled`; else the driver's keys for an ask answerable in the
   * terminal only (one Esc); else the driver's keys for a `busy` turn (one
   * Esc). Then the driver's bound for it to be `idle`; a reply not
   * confirmed within it is followed by the busy plan's keys, once, and the
   * bound again (a Yes in the terminal leaves its hook unread until the
   * tool has run); nothing pressed where no turn runs. A session the cockpit is
   * ending is first awaited ended, then read again. Background tasks go
   * on: the `idle` session lists those it listed before the turn and the
   * subagents the turn started; a shell or a monitor the turn started
   * fires no hook as it starts, and is listed from the next end of a turn. A prompt withdrawn into the input box, or the
   * command of a compaction begun `idle`, is cleared once
   * the screen showed it, whoever pressed the Esc: a person's Esc in the
   * terminal while the interrupt waits cannot be told from the cockpit's.
   *
   * @param key - The session's key.
   * @returns `interrupted` once the session is `idle`, told before a
   * withdrawn prompt is cleared; `nothing-to-interrupt` with the session's
   * state, none for a key with no session, when there was no turn to stop
   * or the session ended meanwhile.
   * @throws `CockpitError` `wrong-state` on a `starting` session;
   * `interrupt-unconfirmed` with the key and the last state when the
   * session was not `idle` within the driver's bound, left as it is. What
   * the host fails with as the keys are pressed.
   * @throws `SessionsClosedError` when the core is closed, or is closed
   * before the interrupt settles: nothing more is pressed.
   */
  interrupt(key: string): Promise<InterruptResult>;
  /**
   * Forgets a key whose session ended, as a unit of work removed: it is no
   * longer listed, and its conversation is unknown, so that its next launch
   * replaces nothing and follows on from no conversation. Its followers are
   * told when there was a session to forget. The asks drop its settled
   * asks: a later answer to one of them is refused `unknown-id`.
   *
   * @param key - The key.
   * @returns Whether the core had a session of the key to forget.
   * @throws `CockpitError` `wrong-state` with the session's state when it
   * has not ended: a live session is never forgotten while it runs.
   */
  forget(key: string): boolean;
  /**
   * The session of a key, as it is now.
   *
   * @param key - The key.
   * @returns The session; `undefined` when this core launched none for the key.
   */
  session(key: string): Session | undefined;
  /**
   * The conversation a key's session works in now: the one launched, or one
   * the agent moved to.
   *
   * @param key - The key.
   * @returns Its id; `undefined` when this core launched no session for the key.
   */
  conversationOf(key: string): string | undefined;
  /**
   * Tells each move of a session's agent to another conversation (Claude
   * Code's `/clear`).
   *
   * @param listener - Called with the key, the new conversation's id and
   * the id of the one the agent left.
   * @returns A function that stops telling it.
   */
  onConversation(listener: ConversationListener): () => void;
  /**
   * The keys whose session lives, or is being launched or ended.
   *
   * @returns The keys, in the order they were first launched.
   */
  liveKeys(): string[];
  /**
   * Counts the terminals attached to a session: the page's and a person's
   * own `tmux attach`.
   *
   * @param key - The session's key.
   * @throws `SessionHostError` when the host fails.
   */
  terminalsAttached(key: string): Promise<number>;
  /**
   * Takes a request of a session's hooks, already proved to come from its
   * agent: the driver reads it, and the session's state follows. A request
   * of a key with no live session changes nothing. A request that asks a
   * person is held and opens an ask the app can answer, while its session
   * is launched or live and not being ended; on any other session it is
   * answered `{}` at once, the dialog left to the terminal.
   *
   * @param request - The request.
   * @param hold - Holds the request, for a reply given later, when called
   * synchronously before `receive` returns; a request not held is
   * answered `{}`.
   */
  receive(request: HookRequest, hold: HookHold): void;
  /**
   * Attaches a terminal to a live session. Its end, when the session's is,
   * ends the session at once, without waiting for the next list of the host.
   *
   * @param key - The session's key.
   * @param size - The terminal's size.
   * @returns The attachment; `undefined` when no session of the key lives:
   * there is nothing to attach to.
   * @throws `SessionHostError` `host-failed` when the host fails.
   */
  attach(key: string, size: TerminalSize): Promise<Attachment | undefined>;
  /**
   * Lists the sessions, in the order their keys were first launched.
   *
   * @returns Each session as it is now.
   */
  list(): Session[];
  /**
   * Follows the sessions: the listener gets the list now, then the whole
   * list again at every change. A listener that throws stops neither the
   * others nor the change: what it threw goes to `console.error`.
   *
   * @param listener - Called with the list.
   * @returns A function that stops the following.
   */
  follow(listener: (sessions: readonly Session[]) => void): () => void;
  /**
   * The connection of the launch a token belongs to, while its session
   * opens channel calls (`launching` or `live`, the core open): the channel's
   * `authenticate`.
   *
   * @param token - The bearer token a channel request carried.
   * @returns The connection; `undefined` for a token no such launch holds.
   */
  connectionOf(token: string): string | undefined;
  /**
   * Lists a channel request the runtime opened on a launch's connection:
   * the session waits on it, its own or a background task's, as the
   * agent's own id of the call tells. One synchronous step, as an ask
   * opens.
   *
   * @param connection - The launch's connection.
   * @param id - The request's id.
   * @param ref - The agent's own id of the call; none when the call carries none.
   * @returns Where it is listed; `undefined` when the connection's session
   * opens no request (its launch left `launching` or `live`): nothing listed.
   */
  requestOpened(connection: string, id: string, ref: string | undefined): RequestPlace | undefined;
  /**
   * Drops a channel request settled from its session's list: a session
   * waiting on nothing more goes on by its own turn. One it does not list
   * changes nothing.
   *
   * @param connection - The launch's connection.
   * @param id - The request's id.
   */
  requestSettled(connection: string, id: string): void;
  /**
   * Lists that the agent of a launch waits for its next assignment: the
   * session waits on it, its own or a background task's, as the agent's
   * own id of the waiting call tells. One synchronous step, as a request
   * opens.
   *
   * @param connection - The launch's connection.
   * @param ref - The agent's own id of the call; none when the call carries none.
   * @returns Where it is listed; `undefined` when the connection's session
   * takes no call (its launch left `launching` or `live`): nothing listed.
   */
  workAwaited(connection: string, ref: string | undefined): RequestPlace | undefined;
  /**
   * Drops the wait for an assignment from its session's list: the agent
   * was handed one, or let its call go. A session waiting on nothing more
   * goes on by its own turn. One that lists none changes nothing.
   *
   * @param connection - The launch's connection.
   */
  workNoLongerAwaited(connection: string): void;
  /**
   * Reads the background task a call of the channel was started by, and
   * forgets nothing.
   *
   * @param connection - The launch's connection.
   * @param ref - The agent's own id of the call.
   * @returns The task; `undefined` for the session's own call, or a connection no session has.
   */
  callTaskOf(connection: string, ref: string): AskingTask | undefined;
  /**
   * The key of the session whose current launch has a connection.
   *
   * @param connection - The connection.
   * @returns The key; `undefined` for a connection no current launch has.
   */
  keyOfConnection(connection: string): string | undefined;
  /**
   * The current launch of a session, as the channel makes a request's id
   * from it and settles a request lost at start on it.
   *
   * @param key - The session's key.
   * @returns Its launch's connection and the conversation it works in;
   * `undefined` for a key with no session.
   */
  channelLaunchOf(key: string): ChannelLaunch | undefined;
  /**
   * Takes back the app's sessions found live on the host: as the cockpit
   * starts, those left by an earlier process of the app; later, one of a key
   * this core holds as ended, or holds none of, which stays listed as it was
   * until its state is rebuilt. At once, before it
   * returns: each found session with a launch file or a record is held
   * live (not listed yet: nothing is told of it before its state is
   * rebuilt), its token accepted again when its agent reports to
   * `listenerUrl`, and what it tells from then on kept. Then each, side by
   * side: its state rebuilt from where its agent stands in its record since
   * its launch and, where that cannot tell, from its screen; it is listed
   * in that state, what it told meanwhile taken in order, its record
   * followed from where the reading stopped and its watches armed as a
   * launch's. Nothing is typed into it meanwhile. A session whose agent
   * reports to another address, or that has no launch file, cannot be
   * observed: once rebuilt it is ended `unobservable`, its turn interrupted
   * first where one runs (not awaited). A found session with neither a
   * launch file nor a record is killed (no key pressed), and never listed.
   *
   * @param found - The sessions found live, as `findLiveSessions` gives them.
   * @param listenerUrl - The agent-facing listener's address.
   * @returns Settles once every found session is live or gone, and every
   * one with neither file nor record killed.
   * @throws `SessionsClosedError` when the core is closed first, or was;
   * the host's error when a session with neither file nor record cannot
   * be killed.
   */
  adopt(found: readonly FoundSession[], listenerUrl: string): Promise<void>;
  /**
   * Stops watching: no timer of the core runs any more, and none starts.
   * Every launch still pending settles with `SessionsClosedError`; a launch
   * not yet on the host goes no further. The sessions themselves go on, on
   * the host: nothing is killed. No pending ask is settled and nobody is
   * told: their held hooks are the listener's to drop as it closes.
   */
  close(): void;
}

/**
 * Told a move of a session's agent to another conversation.
 *
 * @param key - The session's key.
 * @param conversationId - The conversation it moved to.
 * @param left - The conversation it left.
 */
export type ConversationListener = (key: string, conversationId: string, left: string) => void;

/**
 * Creates the sessions core.
 *
 * @param options - See {@link SessionsOptions}.
 * @returns The core, with no session; it runs nothing until a run.
 */
export function createSessions(options: SessionsOptions): Sessions {
  return new SessionRegistry(options);
}

/** A session as the registry keeps it. */
interface Entry {
  readonly key: string;
  readonly directory: string;
  /** The environment the launch starts from, which the driver is given. */
  readonly environment: Readonly<Record<string, string>>;
  /** The conversation the agent works in: the one launched, until the agent names another. */
  conversationId: string;
  /**
   * Whether that conversation is known to be new — a launch that resumes
   * none, or one the agent moved to — and is followed from its start.
   */
  conversationIsNew: boolean;
  /** Whether the session has a first prompt: on the command line, or typed once the agent is ready. */
  readonly launchedWithPrompt: boolean;
  /** What becomes of the launch, and of a first prompt typed once the agent is ready. */
  readonly firstPrompt: FirstPrompt;
  /** The terminal a prompt is being typed through, which hears the session's hooks. */
  typing?: SessionTypingTerminal;
  /**
   * The ended session of the key this launch, or this session taken back,
   * replaces: listed until the new one is, and back if the launch fails; let
   * go once the launch is on the host, or the session's state is rebuilt.
   */
  replaces?: Entry;
  session: Session;
  /** What the agent told that a later event needs and the session does not carry. */
  told: Omit<SessionCourse, 'session'>;
  /**
   * Called at each change of the session, or of its own turn beneath its
   * asks, with the session as its own turn has it then, until they
   * unsubscribe.
   */
  readonly changeListeners: Set<(session: Session) => void>;
  /** Reads the screen for what an Esc put back into the box (the open turn's prompt, a compaction's command), which nothing else tells. */
  readonly withdrawal: WithdrawnWatch;
  /** Where its launch and life stand: what the core may do with it. */
  readonly lifecycle: SessionLifecycle;
  /** Why the cockpit itself ends the session, which prevails over the agent's word. */
  endedBecause?: EndReason;
  /**
   * Why an app asked the session to end, while its turn is interrupted
   * before the end begins: it prevails over the agent's word too.
   */
  endAskedBecause?: EndReason;
  /** Why the agent said it was ending. */
  agentSaid?: AgentEndReason;
  /** The background tasks known running as its process went: those its end stopped. */
  stoppedTasks?: readonly BackgroundTask[];
  /**
   * Whether a hook of the agent's other than its end was heard: it can be
   * observed, and it is past its start-up dialogs.
   */
  heard: boolean;
  /** Reads the screen from the launch until {@link heard}. */
  startUp?: StartUpWatch;
  /** Reads the screen for a panel a launch prompt opened, which no hook nor entry tells. */
  promptWatch?: LaunchPromptWatch;
  /** Stops following what the agent tells outside its hooks, once its record was read a last time. */
  stopFollowing?: () => Promise<void>;
  /**
   * Stops following the conversations the agent moved away from while a
   * turn was open, each still heard until no turn is.
   */
  readonly stopFollowingLeft: (() => Promise<void>)[];
  /** Its agent's asks still pending, by id: the call each is about, and its held hook. */
  readonly asks: Map<string, OpenAsk>;
  /**
   * The hooks of asks an interrupt's reply settled, by id, still open: the
   * agent closes them as it reads the reply; those left are let go once
   * that interrupt is over, or as the session's end begins or it ends.
   */
  readonly hooksLeftOpen: Map<string, OpenAsk>;
  /**
   * The references of the asks an interrupt closed in the terminal and
   * waits to hear closed, each with what tells the interrupt so.
   */
  readonly closingRefs: Map<string, () => void>;
  /**
   * How many interrupts of its turn are under way: as while it types, none
   * of a background task's asks moves to the terminal meanwhile, where a
   * key the interrupt presses could land on it.
   */
  interrupting: number;
  /**
   * The background tasks' asks that would have gone to the terminal at once
   * while the core pressed keys (an interrupt, its typing), their requests
   * held, in the order they came: let go once the last key is pressed.
   */
  readonly heldBackFromTheTerminal: HeldBack[];
  /** The host's kill of the session while it is out: settled, whether it killed or failed. */
  killOut?: Promise<unknown>;
  /** Its launch's connection to the app's channel: a random UUID of this launch, never reused. */
  readonly connection: string;
  /** Its channel requests pending, by id: the background task of each, none for its own. */
  readonly requests: Map<string, { readonly task?: AskingTask }>;
  /** The wait for an assignment it lists: the background task whose call it is, none for its own. */
  workAwaited?: { readonly task?: AskingTask };
  /** The background tasks' calls started and not yet a request, by the agent's own id of the call. */
  readonly callTasks: Map<string, AskingTask>;
  /**
   * What a session found live had pending when the earlier process
   * stopped, taken back as it went live, by the agent's own id of the
   * call: an ask answerable in the terminal only, or a channel request
   * settled lost. The call's end settles the one, and drops the other
   * from the session's list, as no hook of the driver's ties it to them.
   */
  readonly takenBack: Map<string, TakenBack>;
  /** The rules that hide the channel from its agent, as its launch found them. */
  channelDenied?: readonly ChannelDenial[];
  /**
   * What a session found live as the cockpit started heard while its state
   * was rebuilt, in order: taken once its rebuilt course is set. Present
   * only until then, or until it goes: it is not listed meanwhile.
   */
  heardWhileAdopting?: HeardWhileAdopting[];
  /** Whether it was found live on the panel its launch prompt opened, which the start-up watch never saw. */
  panelFound?: true;
  /** The end the core began of it, taken back and not observable; none for any other. */
  endingUnobserved?: Promise<void>;
  /** Where the first following of its record begins: the end of what its rebuild read; none for a launch. */
  followFrom?: number;
}

/** What a new entry is made of: a launch's, or a session's found live. */
interface NewEntry
  extends Pick<
    Entry,
    | 'key'
    | 'directory'
    | 'conversationId'
    | 'conversationIsNew'
    | 'launchedWithPrompt'
    | 'firstPrompt'
  > {
  readonly start: 'reserved' | 'adopting';
  /** Its placeholder state's time: now, for a launch. */
  readonly since?: string;
  readonly replaces?: Entry;
}

/**
 * What a session being taken back heard: a hook, read, its request held
 * when its ask would be; a channel request opened; or its agent's wait for
 * an assignment begun.
 */
type HeardWhileAdopting =
  | HeardHook
  | { readonly kind: 'request'; readonly id: string; readonly task?: AskingTask }
  | { readonly kind: 'work-awaited'; readonly task?: AskingTask };

/** An ask or a channel request a session found live had pending, taken back: see `Entry.takenBack`. */
interface TakenBack {
  readonly kind: 'ask' | 'request';
  /** The ask's or the request's id. */
  readonly id: string;
}

/** A hook a session being taken back sent, read. */
interface HeardHook {
  readonly kind: 'hook';
  readonly events: readonly DriverEvent[];
  readonly ask?: AskOfCall;
  /** The ask's request, held as it came; none when its ask is let go at once. */
  held?: HeldHook;
  /** Whether the agent closed that request meanwhile: no ask opens for it. */
  closed: boolean;
  /** Called when the agent closes it once its ask opened. */
  onClosed?: () => void;
}

/** The second half of an end asked by an app, its turn interrupted already: see `Sessions.interruptToEnd`. */
export interface EndToCarryOut {
  /**
   * Ends the session as `Sessions.end` does, once it interrupted a turn
   * begun since the first half, as that half does.
   *
   * @returns The background tasks stopped with it; none when no live
   * session is left.
   * @throws What `Sessions.end` throws.
   */
  end(): Promise<readonly BackgroundTask[]>;
  /** Lets the end's reason go: the caller will not end the session. */
  abandon(): void;
}

/** An ask of a session's agent, pending, as the core keeps it. */
interface OpenAsk {
  /** The driver's reference to the call the ask is about. */
  readonly ref: string;
  /** The hook the agent waits on for the app's answer; none for an ask answerable in the terminal only. */
  readonly held?: HeldHook;
  /**
   * How a turn whose oldest held ask, or oldest ask answerable in the
   * terminal only, this is gets stopped: as the driver read it for the
   * way the ask was opened, held or let go.
   */
  readonly interrupt: AskOfCall['interrupt'];
  /** What its held hook is given when the ask is settled by anything but the app's answer; `{}` when absent. */
  readonly closingReply?: JsonValue;
  /** The id of the background task that asked; none for an ask of the session's own. */
  readonly task?: string;
}

/**
 * Where the core puts an ask's request: held for the app; let go to the
 * terminal at once; or held or let go by whether a terminal is attached
 * (a background task's).
 */
type Route = 'hold' | 'let-go' | 'by-terminal';

/** How the oldest held ask of a turn lets it be stopped: by the reply its hook took, or by keys. */
type OldestHeld = { readonly by: 'reply'; readonly id: string } | { readonly by: 'keys' };

/** A background task's ask held back from the terminal while an interrupt runs: none opened yet. */
interface HeldBack {
  readonly ask: AskOfCall;
  readonly held: HeldHook;
  /** Whether the agent closed its request meanwhile: nothing opens for it. */
  closed: boolean;
}

/** The request of an ask the core holds for the app's answer, and where the ask's id goes once it opens. */
interface Holding {
  readonly held: HeldHook;
  /** Given the ask's id once opened: what the hold's close settles. */
  readonly opening: { id?: string };
}

/** An ask the core settled from what the agent told, its registry told after the session's change. */
interface Settlement {
  readonly id: string;
  readonly open: OpenAsk;
  readonly by: SettledByAgent;
  /** The person's answer in the terminal, when the agent told it. */
  readonly answer?: InputAnswer;
}

class SessionRegistry implements Sessions {
  readonly #options: SessionsOptions;
  readonly #entries = new Map<string, Entry>();
  readonly #followers = new Followers();
  readonly #conversationListeners = new Set<ConversationListener>();
  readonly #watch: LivenessWatch;
  /** Aborted by the close: what every operation under way checks before it goes on. */
  readonly #closing = new AbortController();
  readonly #launches: Launches<Entry>;
  readonly #stopHearingAnswers: () => void;
  /** Counts the terminals of each session holding a background task's ask for the app. */
  readonly #attachWatch: AttachWatch;
  /** While above zero, a change is not told: a step that makes several tells the last once. */
  #untold = 0;

  constructor(options: SessionsOptions) {
    this.#options = options;
    this.#stopHearingAnswers = options.asks.on('settled', (settled) => this.#answered(settled));
    this.#attachWatch = createAttachWatch({
      count: (key) => options.host.countAttached(key),
      onAttached: (key) => this.#terminalAttached(key),
      intervalMs: ATTACH_INTERVAL_MS,
    });
    this.#watch = new LivenessWatch({
      list: () => options.host.list(),
      onGone: (key) => void this.#goneByKey(key),
      intervalMs: LIVENESS_INTERVAL_MS,
    });
    this.#launches = new Launches({
      ...options,
      channel: options.channel?.launch,
      entries: this.#entries,
      closing: this.#closing.signal,
      notify: () => this.#notify(),
      refusal: (key) => new SessionsClosedError(key),
    });
  }

  async launch(launch: SessionLaunch): Promise<Session> {
    const { key, prompt, part, resume } = launch;
    if (!isSessionKey(key)) throw new TypeError(`${JSON.stringify(key)} is no session key.`);
    this.#refuseIfClosed(key);
    const existing = this.#entries.get(key);
    if (existing !== undefined && !existing.lifecycle.isEnded) throw wrongState(existing.session);

    const typed = prompt !== undefined && !this.#options.driver.promptFitsLaunch(prompt);
    const entry = this.#newEntry(launch, typed ? prompt : undefined, existing);
    this.#launches.reserve(entry);
    // Held until the host confirms the start: a start that fails late may follow its agent's words.
    this.#options.activity?.launching(key);
    // Noted before the agent runs: its first word of the conversation may come at once.
    this.#options.activity?.beginning(key, launch.conversationId, launch.began);
    // Noted before the agent can take it: a prompt on the command line is taken as given.
    if (prompt !== undefined && !typed) this.#options.activity?.noted(key, prompt);
    try {
      const command = await this.#launches.start(entry, {
        prompt: typed ? undefined : prompt,
        ...(typed ? { typed } : {}),
        ...(resume === undefined ? {} : { resume }),
        ...(part === undefined ? {} : { part }),
      });
      this.#denyChannel(entry, command.channelDenied);
    } catch (error) {
      this.#launchFailed(entry);
      this.#options.activity?.launchFailed(
        key,
        launch.began === undefined ? undefined : launch.conversationId,
      );
      throw error;
    }
    this.#options.activity?.launched(key);
    this.#watchLive(entry);
    return this.#outcome(entry);
  }

  async send(key: string, prompt: string): Promise<Session> {
    const entry = this.#entries.get(key);
    if (entry === undefined) {
      throw new CockpitError('wrong-state', `The key ${key} has no session.`, {
        key,
        state: 'ended',
      });
    }
    if (entry.lifecycle.isBeingEnded) throw wrongState(entry.session, 'The cockpit is ending it.');
    if (!entry.lifecycle.takesInput || entry.session.state !== 'idle') {
      throw wrongState(entry.session);
    }
    const outcome = await this.#type(entry, prompt);
    if (outcome !== 'taken') throw typingFailure(outcome, entry.session);
    return entry.session;
  }

  async end(key: string, reason: EndReason): Promise<readonly BackgroundTask[]> {
    this.#refuseIfClosed(key);
    const unobserved = this.#unobservedEnd(key);
    if (unobserved !== undefined) await unobserved;
    const entry = this.#entries.get(key);
    return entry === undefined ? [] : this.#endIfLive(entry, reason);
  }

  /** Ends a session live or being ended, as {@link end} does: none with neither. */
  #endIfLive(entry: Entry, reason: EndReason): Promise<readonly BackgroundTask[]> {
    const { lifecycle } = entry;
    if (!(lifecycle.isLive || lifecycle.hasEndUnderWay)) return Promise.resolve([]);
    return this.#endOrJoin(entry, reason);
  }

  async interruptAndEnd(key: string, reason: EndReason): Promise<EndResult> {
    this.#refuseIfClosed(key);
    const unobserved = this.#unobservedEnd(key);
    if (unobserved !== undefined) await unobserved;
    const entry = this.#entries.get(key);
    if (entry === undefined) return { action: 'nothing-to-end' };
    const asked = this.#askToEnd(entry, reason);
    try {
      return await endAfterInterrupt({
        ...asked.interruptedBeforeEnd,
        end: () => this.#endOrJoin(entry, reason),
      });
    } finally {
      asked.letGo();
    }
  }

  async interruptToEnd(key: string, reason: EndReason): Promise<EndToCarryOut> {
    this.#refuseIfClosed(key);
    const unobserved = this.#unobservedEnd(key);
    if (unobserved !== undefined) await unobserved;
    const entry = this.#entries.get(key);
    if (entry === undefined) return { end: async () => [], abandon: () => {} };
    const asked = this.#askToEnd(entry, reason);
    try {
      await interruptBeforeEnd(asked.interruptedBeforeEnd);
    } catch (error) {
      asked.letGo();
      throw error;
    }
    const interrupted = this.session(key);
    return {
      end: async () => {
        try {
          // Changed since, it may be in a turn again (a person's prompt, an ask): never one its
          // interrupt left unconfirmed, which would get the keys twice.
          if (this.session(key) !== interrupted) {
            await interruptBeforeEnd(asked.interruptedBeforeEnd);
          }
          return await this.#endIfLive(entry, reason);
        } finally {
          asked.letGo();
        }
      },
      abandon: () => asked.letGo(),
    };
  }

  /**
   * Asks a session to end for a reason, from now until {@link letGo}: a
   * process that goes meanwhile goes because the cockpit asked it to.
   * Gives what the interrupt the end asks first works with.
   */
  #askToEnd(
    entry: Entry,
    reason: EndReason,
  ): { readonly interruptedBeforeEnd: InterruptedBeforeEnd; letGo(): void } {
    const ask = () => {
      if (entry.lifecycle.isLive) entry.endAskedBecause = reason;
    };
    ask();
    return {
      interruptedBeforeEnd: {
        session: () => this.#ownTurn(entry),
        hasEndUnderWay: () => entry.lifecycle.hasEndUnderWay,
        // The prompt it may withdraw is left in the box: no key goes in once the end was asked.
        interrupt: () => this.#interruptTurn(entry, this.#interruptTarget(entry)),
        join: async () => {
          await this.#join(entry);
          // Live again, its kill failed: this end is the one asked now.
          ask();
        },
      },
      letGo: () => {
        delete entry.endAskedBecause;
      },
    };
  }

  /**
   * Ends a live session, or waits for the end under way or the going of
   * one that is not: the tasks known as its process went.
   */
  async #endOrJoin(entry: Entry, reason: EndReason): Promise<readonly BackgroundTask[]> {
    this.#refuseIfClosed(entry.key);
    return entry.lifecycle.isLive ? this.#endLive(entry, reason) : this.#joinEnd(entry, reason);
  }

  /** Ends a live session: its agent signalled, given the driver's bound, then killed. */
  async #endLive(entry: Entry, reason: EndReason): Promise<readonly BackgroundTask[]> {
    const reasonBefore = entry.endedBecause;
    entry.endedBecause = reason;
    // From the moment it is asked, before the signal: no send types into it meanwhile.
    entry.lifecycle.move('ending');
    // Signalled, the agent reads no reply on them: an interrupt that left them may still wait.
    releaseHooksLeftOpen(entry);
    const { signal, boundMs } = this.#options.driver.ending;
    await this.#signal(entry.key, signal);
    const ended = entry.lifecycle.ended.then(() => true);
    const exited = (await fulfilledWithin(ended, boundMs, this.#closing.signal)) ?? false;
    // Closed, the core no longer watches the session: whether it is gone, nothing tells.
    this.#refuseIfClosed(entry.key);
    if (!exited) await this.#kill(entry, reasonBefore);
    return entry.stoppedTasks ?? [];
  }

  /**
   * Waits for the end under way of a session asked to end again, and gives
   * the tasks that end stopped. One whose kill failed left the session
   * live, or another waiting end began anew: this end then ends it, for
   * its own reason, or joins that one.
   */
  async #joinEnd(entry: Entry, reason: EndReason): Promise<readonly BackgroundTask[]> {
    const stopped = await this.#join(entry);
    const { lifecycle } = entry;
    return lifecycle.isLive || lifecycle.hasEndUnderWay ? this.#endOrJoin(entry, reason) : stopped;
  }

  /**
   * Waits for the end under way of a session, and gives the tasks known as
   * its process went: none when it is live again, its kill failed.
   */
  async #join(entry: Entry): Promise<readonly BackgroundTask[]> {
    await settlesBeforeAbort(entry.lifecycle.endUnderWay, this.#closing.signal);
    this.#refuseIfClosed(entry.key);
    return entry.stoppedTasks ?? [];
  }

  /**
   * Kills a session whose agent did not exit within the driver's bound, and
   * waits for its end. One the core found gone meanwhile is not killed: its
   * end is awaited. A kill that fails leaves the session live, its reason
   * what it was before the end was asked.
   */
  async #kill(entry: Entry, reasonBefore: EndReason | undefined): Promise<void> {
    const { lifecycle } = entry;
    if (!lifecycle.can('killing')) return lifecycle.ended;
    lifecycle.move('killing');
    try {
      await this.#killOnHost(entry);
    } catch (error) {
      // Gone meanwhile, the session ends all the same: the end did what it was asked.
      if (!lifecycle.can('live')) return lifecycle.ended;
      lifecycle.move('live');
      if (reasonBefore === undefined) delete entry.endedBecause;
      else entry.endedBecause = reasonBefore;
      throw error;
    }
    await this.#gone(entry);
  }

  /** Kills the session on the host, the kill kept while it is out for the session's going to await. */
  #killOnHost(entry: Entry): Promise<unknown> {
    const killing = this.#options.host.kill(entry.key);
    entry.killOut = killing.catch(() => undefined);
    return killing;
  }

  async interrupt(key: string): Promise<InterruptResult> {
    this.#refuseIfClosed(key);
    const unobserved = this.#unobservedEnd(key);
    if (unobserved !== undefined) await unobserved;
    const entry = this.#entries.get(key);
    if (entry === undefined) return { action: 'nothing-to-interrupt' };
    const { driver } = this.#options;
    return this.#interruptTurn(entry, {
      ...this.#interruptTarget(entry),
      clearInputBox: () =>
        this.#throughTypingTerminal(entry, (terminal) => driver.clearInputBox(terminal)),
    });
  }

  /**
   * Interrupts a session's turn once the end under way, if any, settled.
   * No background task's ask moves to the terminal meanwhile (see
   * `#pressesKeys`).
   */
  async #interruptTurn(entry: Entry, target: InterruptedSession): Promise<InterruptResult> {
    entry.interrupting += 1;
    try {
      // An end under way is the cockpit's own: its outcome is the state the interrupt reads.
      await settlesBeforeAbort(entry.lifecycle.endUnderWay, this.#closing.signal);
      this.#refuseIfClosed(entry.key);
      return await interruptTurn(target, {
        interrupting: this.#options.driver.interrupting,
        closing: this.#closing.signal,
        refusal: () => new SessionsClosedError(entry.key),
      });
    } finally {
      entry.interrupting -= 1;
      this.#keysOver(entry);
    }
  }

  /**
   * Whether the cockpit may be pressing keys into the session now: an
   * interrupt under way, or a prompt typed or a box cleared. No background
   * task's ask moves to the terminal meanwhile, where a key would answer it.
   */
  #pressesKeys(entry: Entry): boolean {
    return entry.interrupting > 0 || entry.typing !== undefined;
  }

  /**
   * Once the cockpit presses no more keys into the session: the tasks' asks
   * held back are let go, and the terminals counted at once for those held.
   */
  #keysOver(entry: Entry): void {
    if (this.#pressesKeys(entry)) return;
    this.#letGoTheHeldBack(entry);
    this.#attachWatch.checkNow(entry.key);
  }

  /** The session as an interrupt works with it, which clears no input box. */
  #interruptTarget(entry: Entry): InterruptedSession {
    const { key } = entry;
    return {
      key,
      session: () => this.session(key),
      ownTurn: () => this.#ownTurn(entry),
      waitsOnATaskInTheTerminal: () => [...entry.asks.values()].some(isTasksInTheTerminal),
      changeListeners: entry.changeListeners,
      withdrawal: entry.withdrawal,
      takesKeys: () => this.#takesInput(entry),
      sendKeys: (keys) => this.#options.host.sendKeys(key, keys),
      hasLeftTheHost: () => entry.lifecycle.hasLeftTheHost,
      gone: () => this.#gone(entry),
      stopByReply: (reply) => this.#stopByReply(entry, reply),
      oldestTerminalAsk: () => oldestTerminalAsk(entry),
      closeTerminalAsk: (ref) => this.#closeTerminalAsk(entry, ref),
      releaseHooksLeftOpen: () => releaseHooksLeftOpen(entry),
    };
  }

  /**
   * Settles every ask of the session's turn `cancelled`, told, as the
   * interrupt closes what the terminal shows of one, and waits to hear it
   * closed, as `InterruptedSession.closeTerminalAsk` says. The held hooks
   * are left open until the interrupt is over, as a reply leaves them.
   */
  #closeTerminalAsk(entry: Entry, ref: string): TerminalAskClosing {
    this.#cancelTheTurnsAsks(entry);
    let heard: () => void = () => {};
    const closed = new Promise<void>((resolve) => {
      heard = resolve;
    });
    entry.closingRefs.set(ref, heard);
    return { closed, stopWaiting: () => void entry.closingRefs.delete(ref) };
  }

  /**
   * Stops a session's turn by the driver's reply, written to its oldest
   * ask the app can answer, as `InterruptedSession.stopByReply` says.
   */
  #stopByReply(entry: Entry, reply: JsonValue): boolean {
    const stopped = this.#replyToTheOldestHeld(entry, reply);
    if (stopped?.by !== 'reply') return false;
    this.#cancelTheTurnsAsks(entry, stopped.id);
    return true;
  }

  /**
   * Settles every ask of the session's turn `cancelled`, told, as an
   * interrupt stops the turn: the held hooks but the one its reply went to
   * are left open, for the agent closes them as it stops, until the
   * interrupt is over.
   *
   * @param replied - The ask whose hook took the interrupt's reply, if one did.
   */
  #cancelTheTurnsAsks(entry: Entry, replied?: string): void {
    const settlements = takeAsks(entry, isOwn, 'cancelled');
    const ids = settlements.map(({ id }) => id);
    this.#take(entry, courseSettled(courseOf(entry), ids, now()));
    // Told once the session changed, as the agent's settlements are.
    for (const { id, open } of settlements) {
      if (open.held !== undefined && id !== replied) entry.hooksLeftOpen.set(id, open);
      this.#options.asks.settle(id, 'cancelled');
    }
  }

  /**
   * Writes a reply to the hook of the session's oldest ask of its own the
   * app can answer, when that ask takes one; one found closed was let go by the
   * agent, and the next one decides.
   *
   * @returns The ask whose hook took the reply; `keys` when the oldest
   * held ask takes none, nothing written; none when no hook is held, or
   * each one was found closed.
   */
  #replyToTheOldestHeld(entry: Entry, reply: JsonValue): OldestHeld | undefined {
    for (const [id, { held, interrupt, task }] of [...entry.asks]) {
      if (held === undefined || task !== undefined) continue;
      if (interrupt === 'keys') return { by: 'keys' };
      if (held.reply(reply) === 'written') return { by: 'reply', id };
      this.#heldClosed(entry, id);
    }
    return undefined;
  }

  firstPrompt(key: string): Promise<Session> | undefined {
    return this.#entries.get(key)?.firstPrompt.typed;
  }

  forget(key: string): boolean {
    const entry = this.#entries.get(key);
    if (entry === undefined) {
      this.#options.activity?.forget(key);
      return false;
    }
    if (!entry.lifecycle.isEnded) throw wrongState(entry.session);
    this.#entries.delete(key);
    this.#options.asks.forget(key);
    this.#options.activity?.forget(key);
    this.#notify();
    return true;
  }

  session(key: string): Session | undefined {
    const entry = this.#entries.get(key);
    if (entry === undefined) return undefined;
    const isListed = entry.heardWhileAdopting === undefined && !entry.lifecycle.isReserved;
    return isListed ? entry.session : entry.replaces?.session;
  }

  conversationOf(key: string): string | undefined {
    return this.#entries.get(key)?.conversationId;
  }

  onConversation(listener: ConversationListener): () => void {
    const own: ConversationListener = (key, conversationId, left) =>
      listener(key, conversationId, left);
    this.#conversationListeners.add(own);
    return () => void this.#conversationListeners.delete(own);
  }

  liveKeys(): string[] {
    return [...this.#entries.values()]
      .filter((entry) => !entry.lifecycle.isEnded)
      .map((entry) => entry.key);
  }

  terminalsAttached(key: string): Promise<number> {
    return this.#options.host.countAttached(key);
  }

  /** Asks the session's agent to end: its process sent the signal, if it still has one. */
  async #signal(key: string, signal: NodeJS.Signals): Promise<void> {
    const agent = await this.#options.host.processOf(key).catch(() => undefined);
    if (agent === undefined || this.#closing.signal.aborted) return;
    try {
      (this.#options.signal ?? process.kill)(agent.pid, signal);
    } catch {
      // Gone already: the watch tells its end.
    }
  }

  /**
   * Types a prompt into a live session through its checked terminal, the
   * page's terminals' keys held meanwhile.
   *
   * @returns What became of it; a write the terminal refused, which the
   * driver let through, is `no-input-box`: the session showed or told
   * something else.
   */
  async #type(entry: Entry, prompt: string): Promise<TypingOutcome> {
    const { activity, driver } = this.#options;
    // Noted before the first key: the agent may report it taken before the typing resolves.
    activity?.noted(entry.key, driver.promptAsTaken(prompt));
    const outcome = await this.#throughTypingTerminal(entry, (terminal) =>
      driver.typePrompt(prompt, terminal),
    );
    if (outcome !== 'taken') activity?.dropNote(entry.key);
    return outcome;
  }

  /**
   * Writes into a live session through its checked terminal, the page's
   * terminals' keys held meanwhile: a prompt typed, or the input box
   * cleared.
   *
   * @returns What the write came to; a write the terminal refused, which
   * the driver let through, is `no-input-box`.
   */
  async #throughTypingTerminal<T>(
    entry: Entry,
    write: (terminal: SessionTypingTerminal) => Promise<T>,
  ): Promise<T | 'no-input-box'> {
    const terminal = new SessionTypingTerminal({
      key: entry.key,
      host: this.#options.host,
      readInputBox: (text) => this.#options.driver.readInputBox(text),
      dialogWaitsForTheBox: (text) => this.#options.driver.dialogWaitsForTheBox(text),
      session: () => (this.#typesInto(entry) ? entry.session : undefined),
    });
    entry.typing = terminal;
    const release = this.#options.holds.hold(entry.key);
    try {
      return await write(terminal);
    } catch (error) {
      if (error instanceof TypingStoppedError) return 'no-input-box';
      throw error;
    } finally {
      terminal.close();
      if (entry.typing === terminal) delete entry.typing;
      release();
      this.#keysOver(entry);
    }
  }

  receive({ key, path, body }: HookRequest, hold: HookHold): void {
    const entry = this.#entries.get(key);
    if (entry === undefined || !entry.lifecycle.isListened) return;
    const { events, ask } = this.#options.driver.readHook({ key, path, body });
    const kept = entry.heardWhileAdopting;
    if (kept !== undefined) {
      kept.push(this.#heardWhileAdopting(events, ask, hold));
      return;
    }
    this.#told(entry, events);
    if (ask === undefined || !this.#opensAsks(entry)) return;
    this.#takeAsk(entry, ask, hold);
  }

  /**
   * Keeps a hook a session being taken back sent: its request held at once
   * when its ask would be held (the listener needs it before `receive`
   * returns), the agent's close of it noted until its ask opens.
   */
  #heardWhileAdopting(
    events: readonly DriverEvent[],
    ask: AskOfCall | undefined,
    hold: HookHold,
  ): HeardHook {
    const heard: HeardHook = {
      kind: 'hook',
      events,
      closed: false,
      ...(ask === undefined ? {} : { ask }),
    };
    if (ask === undefined || this.#routeOf(ask) === 'let-go') return heard;
    heard.held = hold(() => {
      if (heard.onClosed === undefined) heard.closed = true;
      else heard.onClosed();
    });
    return heard;
  }

  /** Puts an ask of the agent's where its route says: held for the app, let go to the terminal, or by its terminals. */
  #takeAsk(entry: Entry, ask: AskOfCall, hold: HookHold): void {
    const route = this.#routeOf(ask);
    if (route === 'by-terminal') this.#openTaskAsk(entry, ask, hold);
    // An ask the core lets go holds no request: the listener answers it at once, the terminal shows it.
    else if (route === 'let-go' && ask.content.task !== undefined && this.#pressesKeys(entry)) {
      this.#holdBack(entry, ask, hold);
    } else if (route === 'let-go') this.#openAsk(entry, ask);
    else {
      const opening: { id?: string } = {};
      const held = hold(() => this.#heldClosed(entry, opening.id));
      this.#openAsk(entry, ask, { held, opening });
    }
  }

  /**
   * Where the core puts an ask's request: held for the app, but for one the
   * agent shows only once let go — an MCP server's input request by the
   * `elicitations` option (a background task's let go under `'terminal'`
   * whatever the terminals), any other ask of a background task's by
   * whether a terminal is attached, any other of the session's own let go.
   */
  #routeOf({ letGo, content }: AskOfCall): Route {
    if (letGo === undefined) return 'hold';
    const takesForms = this.#options.elicitations === 'app';
    if (content.task === undefined)
      return content.kind === 'input' && takesForms ? 'hold' : 'let-go';
    return content.kind === 'input' && !takesForms ? 'let-go' : 'by-terminal';
  }

  /**
   * Opens a background task's ask by the terminals attached: its request
   * held at once (the listener needs it before this returns), the
   * terminals counted, then, in one step, the ask opened let go to the
   * terminal when one is attached and no interrupt of the turn is under
   * way, else held for the app and watched. A count that fails holds: the
   * watch counts again, and an ask let go never comes back. Nothing opens
   * for a request the agent closed meanwhile, or a session that no longer
   * opens asks (its request closed, but at the core's close: the listener
   * drops it), as an ask settled by anything but the app's answer.
   */
  #openTaskAsk(entry: Entry, ask: AskOfCall, hold: HookHold): void {
    const opening: { id?: string; closed?: boolean } = {};
    const held = hold(() => {
      if (opening.id === undefined) opening.closed = true;
      else this.#heldClosed(entry, opening.id);
    });
    void this.#options.host
      .countAttached(entry.key)
      .catch(() => 0)
      .then((attached) => {
        if (opening.closed === true || this.#closing.signal.aborted) return;
        if (!this.#opensAsks(entry) || this.#entries.get(entry.key) !== entry) {
          closeHeld(openAskOf(ask, held));
          return;
        }
        if (attached > 0 && !this.#pressesKeys(entry)) {
          held.release();
          this.#openAsk(entry, ask);
        } else this.#openAsk(entry, ask, { held, opening });
      });
  }

  /**
   * Holds back a background task's ask that would go to the terminal at
   * once, while the cockpit presses keys into the session (an interrupt, a
   * prompt typed, a box cleared): its request held, no ask opened, so that
   * no key lands on its dialog.
   */
  #holdBack(entry: Entry, ask: AskOfCall, hold: HookHold): void {
    const closed = { closed: false };
    const held = hold(() => {
      closed.closed = true;
    });
    entry.heldBackFromTheTerminal.push(Object.assign(closed, { ask, held }));
  }

  /**
   * Lets go, in the order they came, the background tasks' asks held back
   * while keys were pressed: each released `{}` and opened answerable in
   * the terminal. Nothing opens for a request the agent closed meanwhile;
   * one whose session no longer opens asks is closed with its closing
   * reply, as an ask settled by anything but the app's answer; at the
   * core's close the listener drops them.
   */
  #letGoTheHeldBack(entry: Entry): void {
    const heldBack = entry.heldBackFromTheTerminal.splice(0);
    if (this.#closing.signal.aborted) return;
    const opens = this.#opensAsks(entry) && this.#entries.get(entry.key) === entry;
    for (const { ask, held, closed } of heldBack) {
      if (closed) continue;
      if (!opens) closeHeld(openAskOf(ask, held));
      else {
        held.release();
        this.#openAsk(entry, ask);
      }
    }
  }

  /** A terminal was counted attached to the session: each background task's ask it holds for the app goes to it. */
  #terminalAttached(key: string): void {
    const entry = this.#entries.get(key);
    if (entry === undefined || this.#pressesKeys(entry)) return;
    for (const [id, open] of [...entry.asks]) {
      if (isTasksHeld(open)) this.#letGoToTerminal(entry, id, open);
    }
  }

  /**
   * Hands a background task's held ask to the terminal, in one step: kept
   * let go, listed `terminal` in its place, its request let go with `{}`
   * (the agent shows it then), and given again to the app answerable in
   * the terminal only.
   */
  #letGoToTerminal(entry: Entry, id: string, open: OpenAsk): void {
    const { held: _released, closingReply: _unread, ...letGo } = open;
    entry.asks.set(id, letGo);
    this.#take(entry, courseLetGo(courseOf(entry), id));
    open.held?.release();
    this.#options.asks.changeAnswering(id, { answerable: 'terminal' });
  }

  /** Follows the session's state from what its agent told, a hook's events or others. */
  #told(entry: Entry, events: readonly DriverEvent[]): void {
    // Closed, the core runs no timer of its own: nothing it hears would be watched.
    if (this.#closing.signal.aborted || !entry.lifecycle.isListened || events.length === 0) return;
    const at = now();
    const settlements: Settlement[] = [];
    const asked: AskOfCall[] = [];
    // One hook is one change: its followers never see a session half told.
    let course: SessionCourse = courseOf(entry);
    for (const event of events) {
      // Heard even for an ask the interrupt took already: the word it waits on.
      if (event.type === 'ask-settled' || event.type === 'call-finished') {
        entry.closingRefs.get(event.ref)?.();
      }
      course = { ...course, session: this.#sessionAfterStartUp(entry, course.session, event) };
      // The agent says it ends, the session goes on until its process is
      // gone: declining a dialog may say so too, before any other hook.
      if (event.type === 'ending') entry.agentSaid = event.reason;
      else if (!isOfTheActivityOnly(event)) this.#hear(entry);
      if (event.type === 'conversation') this.#moveTo(entry, event.conversationId);
      keepCallTasks(entry, event);
      const settled = this.#settledBy(entry, course, event);
      settlements.push(...settled);
      course = courseSettled(
        course,
        [...settled.map(({ id }) => id), ...lostRequestsLetGo(entry, course, event)],
        at,
      );
      if (event.type === 'asked-in-terminal' && this.#opensAsks(entry)) asked.push(event.ask);
      course = courseAfter(course, event, entry.launchedWithPrompt, at);
    }
    this.#take(entry, course);
    // Told once the session changed: what a handler does then starts from it.
    for (const settlement of settlements) this.#tellSettled(settlement);
    for (const ask of asked) this.#openAsk(entry, ask);
    this.#options.activity?.told(entry.key, events);
    entry.typing?.heard(events);
    if (events.some((event) => event.type === 'ready')) this.#awaitPrompt(entry);
  }

  /**
   * The asks of the session an event settles, taken from those it keeps:
   * the one about a call that finished, or every one, at the end of the
   * batch or the turn, or at its interruption.
   */
  #settledBy(entry: Entry, course: SessionCourse, event: DriverEvent): Settlement[] {
    switch (event.type) {
      case 'call-finished':
        return takeAsks(entry, (open) => open.ref === event.ref, 'terminal');
      case 'call-ended':
        // An ask taken back at start: the driver never saw it asked, and reads its end so.
        if (entry.takenBack.get(event.ref)?.kind !== 'ask') return [];
        entry.takenBack.delete(event.ref);
        return takeAsks(entry, (open) => open.ref === event.ref, 'terminal');
      case 'ask-settled': {
        const taken = takeAsks(entry, (open) => open.ref === event.ref, event.by);
        const { answer } = event;
        return answer === undefined
          ? taken
          : taken.map((settlement) => ({ ...settlement, answer }));
      }
      case 'batch-ended':
        if (event.task !== undefined) {
          return takeAsks(entry, (open) => open.task === event.task, 'terminal');
        }
        break;
      case 'task-finished':
        return takeAsks(entry, (open) => open.task === event.id, 'cancelled');
      case 'tasks': {
        // A task the person stopped in the terminal tells nothing else: the list no longer names it.
        const running = new Set(event.running.map((task) => task.id));
        return takeAsks(
          entry,
          (open) => open.task !== undefined && !running.has(open.task),
          'cancelled',
        );
      }
    }
    const by = asksSettledBy(course, event);
    return by === undefined ? [] : takeAsks(entry, isOwn, by);
  }

  /**
   * Closes the agent's hook (the agent no longer reads an answer on it),
   * and tells the settlement.
   */
  #tellSettled({ id, open, by, answer }: Settlement): void {
    closeHeld(open);
    this.#options.asks.settle(id, by, answer);
  }

  /**
   * Whether an ask of the session's agent opens: while the session is
   * launched or live, not being ended (its process goes within the end's
   * bound), and the core open.
   */
  #opensAsks(entry: Entry): boolean {
    const { phase } = entry.lifecycle;
    return !this.#closing.signal.aborted && (phase === 'launching' || phase === 'live');
  }

  /** Whether the session takes the channel's requests: as it opens asks, or keeping them while it is taken back. */
  #takesRequests(entry: Entry): boolean {
    return (
      this.#opensAsks(entry) ||
      (entry.lifecycle.phase === 'adopting' && !this.#closing.signal.aborted)
    );
  }

  /**
   * Opens an ask of the session's agent: held for the app's answer when its
   * request is held, else answerable in the terminal only; the session waits
   * on it. An ask a follower answered as it opened is over already.
   */
  #openAsk(entry: Entry, ask: AskOfCall, holding?: Holding): void {
    const held = holding?.held;
    const answering: Answering =
      held === undefined
        ? { answerable: 'terminal' }
        : {
            answerable: 'app',
            handOff: (answer) => held.reply(this.#options.driver.answerReply(ask, answer)),
          };
    entry.firstPrompt.agentAsked();
    const { id } = this.#options.asks.open(entry.key, ask.content, answering);
    if (holding !== undefined) holding.opening.id = id;
    if (!this.#options.asks.pending(entry.key).some((each) => each.id === id)) return;
    entry.asks.set(id, openAskOf(ask, held));
    const pending = { kind: held === undefined ? 'terminal' : 'ask', id } as const;
    this.#waitOn(entry, pending, ask.content.task);
  }

  /**
   * Makes the session wait on what its agent waits on, an ask, a channel
   * request or its next assignment, its own or the background task's given:
   * the agent is past its start-up dialogs, and observed.
   */
  #waitOn(entry: Entry, pending: AgentPending, task: AskingTask | undefined): void {
    const course = courseOf(entry);
    const session = this.#sessionPastStartUp(entry, course.session);
    this.#hear(entry);
    const asked = task === undefined ? courseAsked : courseTaskAsked;
    this.#take(entry, asked({ ...course, session }, pending, now()));
  }

  /** The agent closed the hook of a pending ask: it let the ask go (a "No" in the terminal, an Esc). */
  #heldClosed(entry: Entry, id: string | undefined): void {
    if (id === undefined || this.#closing.signal.aborted) return;
    entry.hooksLeftOpen.delete(id);
    if (!entry.asks.delete(id)) return;
    this.#take(entry, courseSettled(courseOf(entry), [id], now()));
    // Closed by the agent: there is no hook left to let go.
    this.#options.asks.settle(id, 'cancelled');
  }

  /**
   * An ask settled in the registry: by the app's answer, written, or
   * cancelled as the answer found the connection closed. The core's own
   * settlements are no longer among the session's asks.
   */
  #answered({ id, key }: AskSettled): void {
    const entry = this.#entries.get(key);
    if (entry === undefined || !entry.asks.delete(id)) return;
    this.#take(entry, courseSettled(courseOf(entry), [id], now()));
  }

  /**
   * Settles every pending ask of a session that ended, `cancelled`, each
   * hook still open let go, those an interrupt left open among them.
   */
  #cancelAsks(entry: Entry): void {
    for (const settlement of takeAsks(entry, () => true, 'cancelled')) {
      this.#tellSettled(settlement);
    }
    releaseHooksLeftOpen(entry);
    // An interrupt waiting to hear a form closed hears no more of a session gone.
    for (const heard of entry.closingRefs.values()) heard();
  }

  /** Takes the course the session is on now. */
  #take(entry: Entry, { session, ...told }: SessionCourse): void {
    const ownTurnMoved = session === entry.session && told.beneath !== entry.told.beneath;
    entry.told = told;
    this.#update(entry, session);
    // Its own turn moved beneath its asks: the withdrawal and an interrupt follow it.
    if (ownTurnMoved) this.#ownTurnChanged(entry);
    const own = this.#ownTurn(entry);
    if (!isInTurn(own)) void stopFollowingTheConversationsLeft(entry);
    entry.withdrawal.follow(withdrawableOf(courseOf(entry), own));
    this.#watchWhileHeld(entry);
  }

  /** The session as its own turn has it: what its background tasks wait on set aside. */
  #ownTurn(entry: Entry): Session {
    return ownTurnOf(courseOf(entry), (pending) => {
      if (isWorkAwaited(pending)) return entry.workAwaited?.task !== undefined;
      const { id } = pending;
      if (id === undefined) return false;
      return entry.asks.get(id)?.task !== undefined || entry.requests.get(id)?.task !== undefined;
    });
  }

  /** Watches the session's terminals while it holds a background task's ask for the app, and only then. */
  #watchWhileHeld(entry: Entry): void {
    const holds = [...entry.asks.values()].some(isTasksHeld);
    if (holds && !entry.lifecycle.isEnded) this.#attachWatch.watch(entry.key);
    else this.#attachWatch.unwatch(entry.key);
  }

  /**
   * Follows the conversation the agent moved to, when it is another (Claude
   * Code's `/clear` starts one under a new id): what the driver tells
   * outside the hooks is read from it, from its start (the agent may write
   * into it before the following begins), and the session's end asks
   * whether it can resume.
   */
  #moveTo(entry: Entry, conversationId: string): void {
    const left = entry.conversationId;
    if (conversationId === left) return;
    entry.conversationId = conversationId;
    entry.conversationIsNew = true;
    for (const listener of this.#conversationListeners) listener(entry.key, conversationId, left);
    // Not followed yet, during the launch: the following starts on the new one.
    if (entry.stopFollowing === undefined) return;
    // An Esc and then a `/clear` within a poll of the driver's leave the
    // interruption written only into the conversation left: it is heard
    // until the turn open now is over, whichever conversation tells it.
    entry.stopFollowingLeft.push(entry.stopFollowing);
    this.#follow(entry);
  }

  #follow(entry: Entry): void {
    const from = entry.followFrom;
    delete entry.followFrom;
    const followed = {
      ...conversationOf(entry),
      isNew: entry.conversationIsNew,
      ...(from === undefined ? {} : { from }),
    };
    entry.stopFollowing = this.#options.driver.follow(followed, (events) =>
      this.#read(entry, events),
    );
  }

  /**
   * Hears what the agent's record tells: as the agent's word while the
   * session is listened to; once it is not (killed, gone), for the activity
   * alone, until the session's end is told, so that its last read comes
   * before what the activity holds is let go.
   */
  #read(entry: Entry, events: readonly DriverEvent[]): void {
    if (entry.lifecycle.isListened) this.#told(entry, events);
    else if (!entry.lifecycle.isEnded && !this.#closing.signal.aborted) {
      this.#options.activity?.told(entry.key, events);
    }
  }

  async attach(key: string, size: TerminalSize): Promise<Attachment | undefined> {
    const entry = this.#entries.get(key);
    if (entry === undefined || !entry.lifecycle.isLive) return undefined;
    try {
      const attachment = await this.#options.host.attach(key, size);
      attachment.onEnd(() => void this.#checkLive(entry));
      // A background task's ask held for the app goes to this terminal now, not at the next count.
      this.#attachWatch.checkNow(key);
      return attachment;
    } catch (error) {
      if (!(error instanceof SessionHostError && error.reason === 'no-session')) throw error;
      await this.#gone(entry);
      return undefined;
    }
  }

  list(): Session[] {
    return [...this.#entries.values()].flatMap((entry) => {
      if (entry.heardWhileAdopting === undefined && !entry.lifecycle.isReserved) {
        return [entry.session];
      }
      return entry.replaces === undefined ? [] : [entry.replaces.session];
    });
  }

  follow(listener: (sessions: readonly Session[]) => void): () => void {
    return this.#followers.add(listener, this.list());
  }

  connectionOf(token: string): string | undefined {
    const key = this.#options.hooks.keyOf(token);
    const entry = key === undefined ? undefined : this.#entries.get(key);
    return entry !== undefined && this.#takesRequests(entry) ? entry.connection : undefined;
  }

  requestOpened(connection: string, id: string, ref: string | undefined): RequestPlace | undefined {
    const entry = this.#byConnection(connection);
    if (entry === undefined || !this.#takesRequests(entry)) return undefined;
    const kept = entry.heardWhileAdopting;
    const task = ref === undefined ? undefined : this.#taskOfCall(entry, ref);
    if (kept !== undefined)
      kept.push({ kind: 'request', id, ...(task === undefined ? {} : { task }) });
    else this.#openRequest(entry, id, task);
    return task === undefined ? { key: entry.key } : { key: entry.key, task };
  }

  /**
   * The background task whose call the agent's id names, forgotten as its
   * call is now listed (a request, a wait for an assignment); for a session
   * being taken back, as the hooks it sent meanwhile tell it.
   */
  #taskOfCall(entry: Entry, ref: string): AskingTask | undefined {
    const task = this.#readTaskOfCall(entry, ref);
    if (entry.heardWhileAdopting === undefined) entry.callTasks.delete(ref);
    return task;
  }

  /** The background task whose call the agent's id names, nothing forgotten. */
  #readTaskOfCall(entry: Entry, ref: string): AskingTask | undefined {
    const kept = entry.heardWhileAdopting;
    if (kept === undefined) return entry.callTasks.get(ref);
    const started = kept
      .flatMap((heard) => (heard.kind === 'hook' ? heard.events : []))
      .find((event) => event.type === 'call-started' && event.ref === ref);
    return started?.type === 'call-started' ? started.task : undefined;
  }

  /** Lists a channel request of the session's agent: the session waits on it. */
  #openRequest(entry: Entry, id: string, task: AskingTask | undefined): void {
    entry.requests.set(id, task === undefined ? {} : { task });
    // A first prompt waiting for the input box is never typed over a request.
    entry.firstPrompt.agentAsked();
    this.#waitOn(entry, { kind: 'request', id }, task);
  }

  requestSettled(connection: string, id: string): void {
    const entry = this.#byConnection(connection);
    const kept = entry?.heardWhileAdopting;
    if (kept !== undefined) {
      const at = kept.findIndex((heard) => heard.kind === 'request' && heard.id === id);
      if (at >= 0) kept.splice(at, 1);
      return;
    }
    if (entry === undefined || !entry.requests.delete(id)) return;
    this.#take(entry, courseSettled(courseOf(entry), [id], now()));
  }

  workAwaited(connection: string, ref: string | undefined): RequestPlace | undefined {
    const entry = this.#byConnection(connection);
    if (entry === undefined || !this.#takesRequests(entry)) return undefined;
    const kept = entry.heardWhileAdopting;
    const task = ref === undefined ? undefined : this.#taskOfCall(entry, ref);
    if (kept !== undefined) {
      kept.push({ kind: 'work-awaited', ...(task === undefined ? {} : { task }) });
    } else this.#awaitWork(entry, task);
    return task === undefined ? { key: entry.key } : { key: entry.key, task };
  }

  /** Lists the agent's wait for its next assignment: the session waits on it. */
  #awaitWork(entry: Entry, task: AskingTask | undefined): void {
    entry.workAwaited = task === undefined ? {} : { task };
    // A first prompt waiting for the input box is never typed over the waiting call.
    entry.firstPrompt.agentAsked();
    this.#waitOn(entry, { kind: 'next-assignment' }, task);
  }

  workNoLongerAwaited(connection: string): void {
    const entry = this.#byConnection(connection);
    const kept = entry?.heardWhileAdopting;
    if (kept !== undefined) {
      const at = kept.findIndex((heard) => heard.kind === 'work-awaited');
      if (at >= 0) kept.splice(at, 1);
      return;
    }
    if (entry?.workAwaited === undefined) return;
    delete entry.workAwaited;
    this.#take(entry, courseWorkNoLongerAwaited(courseOf(entry), now()));
  }

  callTaskOf(connection: string, ref: string): AskingTask | undefined {
    const entry = this.#byConnection(connection);
    return entry === undefined ? undefined : this.#readTaskOfCall(entry, ref);
  }

  keyOfConnection(connection: string): string | undefined {
    return this.#byConnection(connection)?.key;
  }

  channelLaunchOf(key: string): ChannelLaunch | undefined {
    const entry = this.#entries.get(key);
    return entry === undefined
      ? undefined
      : { connection: entry.connection, conversationId: entry.conversationId };
  }

  async adopt(found: readonly FoundSession[], listenerUrl: string): Promise<void> {
    const keys = found.map(({ key }) => key).join(', ');
    this.#refuseIfClosed(keys);
    const startedAt = now();
    // Each one's first part runs here, before this returns: held live, its token accepted.
    const adoptions = Promise.all(
      found.map((each) => this.#adoptOne(each, listenerUrl, startedAt)),
    );
    adoptions.catch(() => {});
    if (!(await settlesBeforeAbort(adoptions, this.#closing.signal))) {
      throw new SessionsClosedError(keys);
    }
    await adoptions;
  }

  /**
   * Takes back one session found live: at once, its entry held live and
   * its token accepted when its agent reports here; then its state rebuilt;
   * then, for one that cannot be observed, its end begun. One with neither
   * a launch file nor a record has no entry: it is killed.
   */
  async #adoptOne(found: FoundSession, listenerUrl: string, startedAt: string): Promise<void> {
    const { key, launch, conversationId, directory } = found;
    if (conversationId === undefined || directory === undefined) {
      await this.#options.host.kill(key);
      return;
    }
    const facts: LaunchFacts =
      launch === undefined
        ? { prompt: 'none', launchedAt: startedAt }
        : { prompt: launch.prompt, launchedAt: launch.launchedAt };
    const replaces = this.#entries.get(key);
    const entry = this.#adoptedEntry(found, conversationId, directory, facts.launchedAt);
    // Held as ended while its agent ran on: listed so until its state is rebuilt.
    if (replaces !== undefined) entry.replaces = replaces;
    this.#entries.set(key, entry);
    const observable = launch?.address.url === listenerUrl;
    if (observable) this.#options.hooks.accept(key, launch.address.token);
    this.#watch.watch(key);
    await this.#rebuild(entry, facts, launch?.launchedAt, startedAt);
    if (entry.lifecycle.phase !== 'live') {
      // Gone meanwhile: taken back once its end is told. Closed: `adopt` has settled.
      if (!this.#closing.signal.aborted) await entry.lifecycle.ended;
      return;
    }
    if (!observable) void this.#endUnobserved(entry);
  }

  /**
   * Rebuilds a session being taken back, then makes it live: where its
   * agent stands in its record since its launch, read with the app's
   * channel; its screen; its course from those.
   * Nothing is done for one gone or closed meanwhile.
   */
  async #rebuild(
    entry: Entry,
    launch: LaunchFacts,
    since: string | undefined,
    startedAt: string,
  ): Promise<void> {
    // A record that cannot be read is no record: the session is observed by its hooks alone, as a launch.
    let read = await this.#readStanding(entry, since).catch(() => undefined);
    if (!this.#isAdopting(entry)) return;
    let screen = await this.#screenSeen(entry.key, screenNeeded(read?.standing, launch));
    // The agent records an asked call once its hook is answered or dropped, and some dialogs
    // never: a dialog its record does not explain yet may be an ask whose call it is about to hold.
    // Bounded by the clock, not by the pauses: each reading reads the whole record, which a long
    // conversation makes slow.
    const until = Date.now() + RECORD_LAG_BOUND_MS;
    while (recordLags(read, screen) && Date.now() < until) {
      if (!this.#isAdopting(entry)) return;
      if (!(await pausedFor(RECORD_LAG_INTERVAL_MS, this.#closing.signal))) return;
      if (!this.#isAdopting(entry)) return;
      // A reading that fails says nothing of the record's growth: the last one stands.
      const again = await this.#readStanding(entry, since).catch(() => undefined);
      if (again === undefined) break;
      read = again;
      if (!this.#isAdopting(entry)) return;
      const seen = await this.#screenSeen(entry.key, screenNeeded(read.standing, launch));
      // A screen gone or scrolled back says nothing new: the session's going is the liveness
      // watch's to tell, and the bound's end rebuilds it from what was last seen.
      if (seen.seen !== 'unreadable') screen = seen;
    }
    if (!this.#isAdopting(entry)) return;
    const isLoopTool = (tool: string): boolean => this.#options.channel?.isLoopTool(tool) === true;
    const rebuilt = rebuiltCourse(entry.key, read, screen, launch, { startedAt, isLoopTool });
    this.#goLive(entry, rebuilt, read?.offset);
  }

  /** Reads where the agent of a session being taken back stands, since its launch, with the app's channel. */
  #readStanding(entry: Entry, since: string | undefined): Promise<RecordStanding> {
    const channel = this.#options.channel?.launch;
    return this.#options.driver.readStanding(conversationOf(entry), {
      ...(since === undefined ? {} : { since }),
      ...(channel === undefined
        ? {}
        : { channel: { server: channel.server, messages: channel.messages } }),
    });
  }

  /** Whether the session is still being taken back: not gone, the core not closed. */
  #isAdopting(entry: Entry): boolean {
    return entry.lifecycle.phase === 'adopting' && !this.#closing.signal.aborted;
  }

  /**
   * Reads what a rebuild needs of the screen: what it shows; or that, read
   * twice in a row, and whether the agent showed it waits for a prompt on
   * both readings alike.
   */
  async #screenSeen(key: string, need: ScreenNeed): Promise<ScreenSeen> {
    const first = await this.#readScreenForReadiness(key);
    if (first === undefined) return { seen: 'unreadable' };
    if (need === 'shows') return seenOf(first, false);
    const second = await this.#readScreenForReadiness(key);
    if (second === undefined) return { seen: 'unreadable' };
    const alike = first.shows === second.shows && first.ready === true && second.ready === true;
    return seenOf(second, alike);
  }

  /**
   * Reads the screen as the start-up watch of a session found live with no
   * hook to come reads it: what it shows, and whether the agent waits for a
   * prompt by its screen.
   */
  async #readScreenForReadiness(key: string): Promise<StartUpReading | undefined> {
    const text = await this.#readScreenText(key);
    if (text === undefined) return undefined;
    const { driver } = this.#options;
    return { ...driver.readScreen(text), ready: driver.screenStateSigns.readyForAPrompt(text) };
  }

  /**
   * Makes a rebuilt session live, in one step: its course taken (it is
   * listed from here), what it heard meanwhile taken in order as a live
   * session takes it, its record followed from where the rebuild read it,
   * and the watch its course needs armed.
   */
  #goLive(entry: Entry, rebuilt: Rebuilt, followFrom: number | undefined): void {
    const { heard, watch } = rebuilt;
    const kept = entry.heardWhileAdopting ?? [];
    delete entry.heardWhileAdopting;
    delete entry.replaces;
    entry.lifecycle.move('live');
    entry.heard = heard;
    // Found on its launch prompt's panel: what it heard meanwhile is taken as at a launch that saw it.
    if (watch === 'panel') entry.panelFound = true;
    // Told once, with what it heard meanwhile: a follower never sees it without a request
    // the channel already lists.
    this.#untold += 1;
    const course = this.#courseTakenBack(entry, rebuilt, kept);
    try {
      this.#take(entry, course);
      for (const each of kept) this.#takeHeard(entry, each);
    } finally {
      this.#untold -= 1;
    }
    this.#notify();
    if (followFrom !== undefined) entry.followFrom = followFrom;
    this.#follow(entry);
    // From the first hook on, the hooks tell: a hook it sent meanwhile ended its start-up, as at a
    // launch, and any hook ends the watch of a panel.
    if (!entry.heard) this.#watchRebuilt(entry, watch, dialogWaitedOn(course.session));
  }

  /**
   * The rebuilt course with what the session had pending when the earlier
   * process stopped taken back: the ask of the one call of its own open
   * behind a dialog, opened answerable in the terminal only, since the
   * call; each of the channel's requests, settled lost by the id made from
   * its call and waited on. Each is kept by its call, for the call's end to
   * settle. What reached this process of a call meanwhile, its hook's ask
   * or its request, is the call's instead, taken as heard.
   */
  #courseTakenBack(
    entry: Entry,
    { course, reopen, lostRequests = [] }: Rebuilt,
    kept: readonly HeardWhileAdopting[],
  ): SessionCourse {
    const { session } = course;
    if (session.state !== 'waiting') return course;
    const askHeard = reopen !== undefined && kept.some((heard) => opensAnAskOf(heard, reopen.ref));
    // The wait in the terminal the rebuild listed for the call is the ask its hook opens.
    let pending = askHeard
      ? session.pending.filter((each) => !isBareTerminalWait(each))
      : this.#askTakenBack(entry, session.pending, reopen);
    for (const lost of lostRequests) {
      const request = this.#requestLost(entry, lost, kept);
      if (request !== undefined) pending = [...pending, { kind: 'request', id: request }];
    }
    // Nothing left to wait on, nothing heard meanwhile to list: the calls'
    // requests reached this process and were settled, the turn goes on.
    if (pending.length === 0 && !askHeard && !kept.some((heard) => heard.kind !== 'hook')) {
      const { key } = session;
      return {
        ...course,
        session: { key, state: 'busy', since: course.promptTakenAt ?? session.since },
      };
    }
    return { ...course, session: { ...session, pending } };
  }

  /**
   * The session's list with the ask of the call opened, answerable in the
   * terminal only, since the call, in place of its bare wait in the
   * terminal, and kept by the call; as it was for no call, or one the
   * driver reads no ask of.
   */
  #askTakenBack(
    entry: Entry,
    pending: readonly Pending[],
    call: OpenCall | undefined,
  ): readonly Pending[] {
    const ask = call === undefined ? undefined : this.#options.driver.askOfCall(call);
    if (call === undefined || ask === undefined) return pending;
    const answering = { answerable: 'terminal' } as const;
    const { id } = this.#options.asks.open(entry.key, ask.content, answering, call.at);
    entry.asks.set(id, openAskOf(ask, undefined));
    entry.takenBack.set(call.ref, { kind: 'ask', id });
    return pending.map((each) => (isBareTerminalWait(each) ? { kind: 'terminal', id } : each));
  }

  /**
   * Settles lost the request of a channel call a session found live
   * waits on, and lists it: its id, made from the call. None when the call
   * reached this process while the session was taken back: its request,
   * open or settled meanwhile, is the call's, taken as heard.
   */
  #requestLost(
    entry: Entry,
    { ref, message }: LostRequest,
    kept: readonly HeardWhileAdopting[],
  ): string | undefined {
    const channel = this.#options.channel;
    if (channel === undefined) return undefined;
    const id = requestIdOf(entry.key, entry.conversationId, ref);
    if (kept.some((heard) => heard.kind === 'request' && heard.id === id)) return undefined;
    if (!channel.lostAtStart(entry.key, id, message, now())) return undefined;
    entry.requests.set(id, {});
    entry.takenBack.set(ref, { kind: 'request', id });
    return id;
  }

  /** Takes what a session heard while it was taken back, as `receive` and `requestOpened` take it once it is live. */
  #takeHeard(entry: Entry, heard: HeardWhileAdopting): void {
    if (heard.kind === 'request') {
      if (this.#opensAsks(entry)) this.#openRequest(entry, heard.id, heard.task);
      return;
    }
    if (heard.kind === 'work-awaited') {
      if (this.#opensAsks(entry)) this.#awaitWork(entry, heard.task);
      return;
    }
    this.#told(entry, heard.events);
    const { ask, held } = heard;
    if (ask === undefined || heard.closed || !this.#opensAsks(entry)) {
      closeHeardHold(heard);
      return;
    }
    // Let go by the listener as it came: the terminal shows it, and no key is pressed now.
    if (held === undefined) this.#openAsk(entry, ask);
    else {
      this.#takeAsk(entry, ask, (onClosed) => {
        heard.onClosed = onClosed;
        return held;
      });
    }
  }

  /** Arms the watch a rebuilt session not heard past its start needs, as its course says, from the dialog its rebuild read. */
  #watchRebuilt(entry: Entry, watch: Rebuilt['watch'], shown: DialogShown | undefined): void {
    const atStart = shown === undefined ? {} : { shownAtStart: shown };
    if (watch === 'start-up') this.#watchStartUp(entry, atStart);
    else if (watch === 'start-up-idle-box') {
      this.#watchStartUp(entry, { ...atStart, onReady: () => this.#readyByItsBox(entry) });
    } else if (watch === 'panel') this.#watchForPanel(entry);
  }

  /**
   * A session found live with no hook to come, launched with no prompt,
   * showed its free input box twice: it is `idle`, and heard past its start.
   */
  #readyByItsBox(entry: Entry): void {
    this.#hear(entry);
    this.#update(entry, { key: entry.key, state: 'idle', since: now() });
  }

  /**
   * Ends a session taken back that cannot be observed (its agent reports to
   * another address, or its token is unknown), as an app's end does: its
   * turn interrupted first where one runs; one still starting has none.
   */
  async #endUnobserved(entry: Entry): Promise<void> {
    const ending =
      entry.session.state === 'starting'
        ? this.end(entry.key, 'unobservable')
        : this.interruptAndEnd(entry.key, 'unobservable');
    // Not an app's call, it runs beside them: an app's interrupt or end joins it, as an end under
    // way, rather than press the interrupt's keys a second time.
    entry.endingUnobserved = ending.then(
      () => {},
      // Closed, or the host failed: the session goes on in tmux, and the liveness watch tells its going.
      () => {},
    );
    await entry.endingUnobserved;
  }

  /**
   * The end the core began of a session it took back and cannot observe,
   * for an operation on the key to wait for, as for any end under way: it
   * would otherwise press the interrupt's keys a second time, or end it
   * for another reason. Nothing to wait for, `undefined`, keeps the
   * operation in the step it was called in.
   */
  #unobservedEnd(key: string): Promise<void> | undefined {
    return this.#entries.get(key)?.endingUnobserved;
  }

  /** Lets go what a session being taken back held as it goes: no ask opens for a session gone. */
  #letGoTheHeardWhileAdopting(entry: Entry): void {
    for (const heard of entry.heardWhileAdopting?.splice(0) ?? []) {
      if (heard.kind === 'hook') closeHeardHold(heard);
    }
  }

  /** The current session of a key whose launch has the connection. */
  #byConnection(connection: string): Entry | undefined {
    for (const entry of this.#entries.values()) if (entry.connection === connection) return entry;
    return undefined;
  }

  /** Closes the channel of a session's launch: what it opened is settled, what it sends refused. */
  #closeChannel(entry: Entry): void {
    this.#options.channel?.closeConnection(entry.connection);
  }

  /** Keeps the rules that hide the channel from the launch's agent, listed on the session from now on. */
  #denyChannel(entry: Entry, denials: readonly ChannelDenial[] | undefined): void {
    if (denials === undefined) return;
    entry.channelDenied = denials;
    this.#update(entry, withDenials(entry, entry.session));
  }

  close(): void {
    // A graceful end stops waiting for its agent.
    this.#closing.abort();
    this.#watch.close();
    this.#attachWatch.close();
    this.#stopHearingAnswers();
    for (const entry of this.#entries.values()) {
      // Settled by nobody, told to nobody: the listener drops their connections.
      entry.asks.clear();
      entry.requests.clear();
      delete entry.workAwaited;
      entry.hooksLeftOpen.clear();
      entry.heardWhileAdopting?.splice(0);
      entry.typing?.close();
      entry.firstPrompt.stop();
      stopReadingTheScreen(entry);
      entry.withdrawal.stop();
      void stopFollowingEveryConversation(entry);
      entry.firstPrompt.fail(new SessionsClosedError(entry.key));
    }
  }

  /** A session to launch, `reserved`: listed only once its launch begins. */
  #newEntry(
    { key, directory, conversationId, resume, prompt }: SessionLaunch,
    toType: string | undefined,
    replaces: Entry | undefined,
  ): Entry {
    return this.#entry({
      key,
      directory,
      conversationId,
      conversationIsNew: resume !== true,
      launchedWithPrompt: prompt !== undefined,
      firstPrompt: new FirstPrompt(toType),
      start: 'reserved',
      ...(replaces === undefined ? {} : { replaces }),
    });
  }

  /**
   * A session found live, being taken back: `adopting`, not listed until
   * its state is rebuilt, its first prompt never typed (the stopped server
   * typed it, or the agent's box holds it as a person's draft).
   */
  #adoptedEntry(
    { key, launch }: FoundSession,
    conversationId: string,
    directory: string,
    since: string,
  ): Entry {
    const entry = this.#entry({
      key,
      directory,
      conversationId,
      conversationIsNew: false,
      launchedWithPrompt: launch?.prompt === 'command-line',
      firstPrompt: new FirstPrompt(undefined),
      start: 'adopting',
      since,
    });
    entry.heardWhileAdopting = [];
    if (launch?.channelDenied !== undefined) entry.channelDenied = launch.channelDenied;
    return entry;
  }

  #entry({
    key,
    directory,
    conversationId,
    conversationIsNew,
    launchedWithPrompt,
    firstPrompt,
    start,
    since = now(),
    replaces,
  }: NewEntry): Entry {
    const entry: Entry = {
      key,
      directory,
      environment: this.#options.environment(),
      conversationId,
      conversationIsNew,
      launchedWithPrompt,
      firstPrompt,
      session: { key, state: 'starting', since },
      told: {},
      changeListeners: new Set(),
      withdrawal: new WithdrawnWatch({
        read: () => this.#readScreenText(key),
        signs: this.#options.driver.screenStateSigns,
        // Not while the cockpit kills it: its hooks are not heard either.
        onWithdrawn: (what) => {
          if (!entry.lifecycle.isListened) return;
          const course = courseOf(entry);
          const withdrawn = courseWithdrawn(course, now());
          this.#take(entry, withdrawn);
          // A compaction is no turn: its interruption is none of the activity's.
          if (withdrawn !== course && what !== 'compaction') {
            this.#options.activity?.withdrawn(key);
          }
        },
      }),
      lifecycle: new SessionLifecycle(start, () => this.#closeChannel(entry)),
      heard: false,
      stopFollowingLeft: [],
      asks: new Map(),
      hooksLeftOpen: new Map(),
      closingRefs: new Map(),
      interrupting: 0,
      heldBackFromTheTerminal: [],
      connection: randomUUID(),
      requests: new Map(),
      callTasks: new Map(),
      takenBack: new Map(),
      ...(replaces === undefined ? {} : { replaces }),
    };
    return entry;
  }

  /**
   * Lets go of what a launch that failed began: its hooks were heard from
   * the grant, so a first prompt may wait for the box, and its agent may
   * have asked.
   */
  #launchFailed(entry: Entry): void {
    // Removed with no move: its channel closes here, as a move out of `launching` closes it.
    this.#closeChannel(entry);
    entry.firstPrompt.stop();
    entry.typing?.close();
    stopReadingTheScreen(entry);
    this.#cancelAsks(entry);
  }

  /** Watches a session put on the host: its liveness, its agent's conversation and its start. */
  #watchLive(entry: Entry): void {
    // Closed while the host started it: the session goes on, unwatched.
    if (this.#closing.signal.aborted) return;
    this.#watch.watch(entry.key);
    this.#follow(entry);
    if (!entry.heard) this.#watchStartUp(entry);
  }

  /**
   * Reads the screen until the agent's first hook: a dialog makes the
   * session wait in the terminal, and a start with neither is ended at the
   * watch's deadline.
   */
  #watchStartUp(
    entry: Entry,
    found: Pick<StartUpWatchOptions, 'onReady' | 'shownAtStart'> = {},
  ): void {
    entry.startUp = new StartUpWatch({
      read: () =>
        found.onReady === undefined
          ? this.#readScreen(entry.key)
          : this.#readScreenForReadiness(entry.key),
      onDialog: (shown) => this.#waitInTerminal(entry, shown),
      onDeadline: () => void this.#endUnobservable(entry),
      ...found,
    });
    entry.startUp.start();
  }

  /**
   * The agent is heard past its start: any hook proves it can be observed,
   * so a silent start whose kill failed is no longer one, and ends for its
   * own reason; the screen is no longer read.
   */
  #hear(entry: Entry): void {
    entry.heard = true;
    // Live again, its kill failed: an end under way keeps its reason, the agent heard or not.
    if (entry.endedBecause === 'unobservable' && entry.lifecycle.isLive) delete entry.endedBecause;
    stopReadingTheScreen(entry);
  }

  /**
   * The session an event of the agent applies to: a session that waited in
   * the terminal for a start-up dialog is `starting` again once the agent
   * goes on, whose hooks come only once every dialog is answered. One that
   * waited on a panel waits on it still: only its launch prompt opens one,
   * past every start-up dialog, and a first hook late under load may come
   * after it showed.
   */
  #sessionAfterStartUp(entry: Entry, session: Session, event: DriverEvent): Session {
    // A fact of the activity alone proves nothing of the agent: the following's start tells one.
    if (event.type === 'ending' || isOfTheActivityOnly(event)) return session;
    return this.#sessionPastStartUp(entry, session);
  }

  /** The session once the agent was heard past its start: no longer waiting on a start-up dialog. */
  #sessionPastStartUp(entry: Entry, session: Session): Session {
    if (entry.heard || session.state !== 'waiting' || launchPanelSeen(entry)) return session;
    return { key: session.key, state: 'starting', since: now() };
  }

  /**
   * Follows a launch prompt once the agent is ready: a prompt too long for
   * the command line is typed now; one passed on it is taken with a hook, or
   * is a local command, which fires none. Such a command's end is written in
   * the transcript, which the core follows; a panel it opens is read on
   * screen.
   */
  #awaitPrompt(entry: Entry): void {
    if (!entry.launchedWithPrompt) return;
    if (launchPanelSeen(entry)) {
      // The prompt was taken and opened its panel: its close is all that is left to read, once.
      if (entry.promptWatch === undefined && entry.session.state === 'waiting') {
        this.#watchForPanel(entry);
      }
      return;
    }
    if (entry.session.state !== 'starting') return;
    if (entry.firstPrompt.typeOnceReady(this.#starting(entry))) return;
    this.#watchForPanel(entry);
  }

  /**
   * Reads the screen for a panel the launch prompt opened, until a hook or
   * the transcript tells (any ends the watch): the panel makes the session
   * wait in the terminal, and the close of one the driver names, read by
   * its sign, makes it `idle`.
   */
  #watchForPanel(entry: Entry): void {
    const { driver } = this.#options;
    const watch = new LaunchPromptWatch({
      read: () => this.#readScreenText(entry.key),
      readScreen: (text) => driver.readScreen(text),
      signs: driver.screenStateSigns,
      onPanel: (shown) => this.#waitInTerminal(entry, shown),
      onPanelClosed: () => this.#update(entry, { key: entry.key, state: 'idle', since: now() }),
      panelSeen: launchPanelSeen(entry),
    });
    entry.promptWatch = watch;
    watch.start();
  }

  /**
   * Makes the session wait for a person in the terminal, naming the dialog
   * when the driver knows it; a session already waiting for the same keeps
   * its `since`, and one whose dialog changed (onboarding, then login)
   * keeps it too: it waits all along. One that waits on an ask of its
   * agent's waits on it: the dialog shown is the ask's.
   */
  #waitInTerminal(entry: Entry, { dialog }: DialogShown): void {
    const { session } = entry;
    if (waitsOnAnAsk(session)) return;
    const unseen = session.state === 'waiting' ? session.pending.filter(showsNothingOnScreen) : [];
    const waited =
      session.state === 'waiting'
        ? session.pending.find((each) => !showsNothingOnScreen(each))
        : undefined;
    if (waited !== undefined && waited.dialog === dialog) return;
    this.#update(entry, {
      key: entry.key,
      state: 'waiting',
      since: session.state === 'waiting' ? session.since : now(),
      // A channel request and a wait for an assignment show nothing on screen: they stay
      // listed beside the dialog.
      pending: [
        ...unseen,
        dialog === undefined ? { kind: 'terminal' } : { kind: 'terminal', dialog },
      ],
    });
  }

  /**
   * Reads what the session's screen shows, as the driver tells it:
   * `undefined` when it cannot be read, or shows a person's scrolling back
   * rather than the agent's screen.
   */
  async #readScreen(key: string): Promise<ScreenReading | undefined> {
    const text = await this.#readScreenText(key);
    return text === undefined ? undefined : this.#options.driver.readScreen(text);
  }

  /** Reads the session's screen as text: `undefined` as {@link #readScreen} gives it. */
  async #readScreenText(key: string): Promise<string | undefined> {
    try {
      const screen = await this.#options.host.readScreen(key);
      return screen.inCopyMode ? undefined : screen.text;
    } catch {
      // Gone, or the host failed: the liveness watch tells the one, the next read the other.
      return undefined;
    }
  }

  /** Stops an operation once the core is closed: nothing more is put on the host, or taken off it. */
  #refuseIfClosed(key: string): void {
    if (this.#closing.signal.aborted) throw new SessionsClosedError(key);
  }

  async #outcome(entry: Entry): Promise<Session> {
    const session = await entry.firstPrompt.launched;
    if (session.state === 'ended' && session.reason === 'unobservable') {
      throw new CockpitError('unobservable', 'The agent reported nothing; its session was ended.', {
        key: entry.key,
        cause: this.#options.driver.silentStartCause,
      });
    }
    return session;
  }

  /** Ends a session whose agent never reported: the cockpit keeps none it cannot observe. */
  async #endUnobservable(entry: Entry): Promise<void> {
    const { lifecycle } = entry;
    // Being ended by the cockpit already, it ends for the reason it was asked; gone, it ends by itself.
    if (!lifecycle.isLive) return;
    entry.endedBecause = 'unobservable';
    // From here the run's outcome is `unobservable`: a late hook changes nothing.
    lifecycle.move('killing');
    try {
      await this.#killOnHost(entry);
    } catch (error) {
      // Still on the host, perhaps: the watch ends it when it goes.
      if (lifecycle.can('live')) lifecycle.move('live');
      entry.firstPrompt.failLaunch(error);
      return;
    }
    await this.#gone(entry);
  }

  async #checkLive(entry: Entry): Promise<void> {
    if (!entry.lifecycle.isOnHost) return;
    try {
      if (!(await this.#options.host.isLive(entry.key))) await this.#gone(entry);
    } catch {
      // The watch's next list tells.
    }
  }

  #goneByKey(key: string): void {
    const entry = this.#entries.get(key);
    if (entry !== undefined) void this.#gone(entry);
  }

  /**
   * Ends a session whose process is gone from the host, once, however many
   * find it gone: each awaits the one end.
   */
  #gone(entry: Entry): Promise<void> {
    // Closed, the core tells nothing more: what is in tmux is no longer its to follow.
    if (this.#closing.signal.aborted) return Promise.resolve();
    if (entry.lifecycle.can('going')) {
      this.#letGoTheHeardWhileAdopting(entry);
      // Gone while the cockpit asked it to end, it ends for that reason, though the ask is let go
      // (its interrupt failing, the core closing) before the end is told.
      if (entry.endedBecause === undefined && entry.endAskedBecause !== undefined) {
        entry.endedBecause = entry.endAskedBecause;
      }
    }
    return entry.lifecycle.go(async () => {
      // A kill still out acts on the key's name: a session launched before it settled could be the one it kills.
      await entry.killOut;
      entry.stoppedTasks = tasksKnown(courseOf(entry));
      entry.callTasks.clear();
      entry.firstPrompt.stop();
      stopReadingTheScreen(entry);
      entry.withdrawal.stop();
      // Read a last time: what its record holds is told before the activity lets go what it holds.
      await stopFollowingEveryConversation(entry);
      this.#watch.unwatch(entry.key);
      this.#options.hooks.revoke(entry.key);
      const canResume = await this.#options.driver
        .canResume(conversationOf(entry))
        // A conversation the driver cannot find is one it cannot resume.
        .catch(() => false);
      const { key } = entry;
      return () => {
        // Gone before it was rebuilt: listed from its end.
        delete entry.heardWhileAdopting;
        delete entry.replaces;
        this.#update(entry, { key, state: 'ended', since: now(), canResume, ...endOf(entry) });
        this.#cancelAsks(entry);
        this.#options.activity?.gone(key);
        this.#attachWatch.unwatch(key);
      };
    });
  }

  /** The session as its first prompt is typed into it. */
  #starting(entry: Entry): StartingSession {
    return {
      key: entry.key,
      holds: this.#options.holds,
      session: () => entry.session,
      takesInput: () => this.#typesInto(entry),
      readScreen: () => this.#readScreen(entry.key),
      waitInTerminal: (shown) => this.#waitInTerminal(entry, shown),
      type: (prompt) => this.#type(entry, prompt),
      update: (session) => this.#update(entry, session),
    };
  }

  /**
   * Whether keys may go into the session now: the core open, the session
   * the key's (not one whose launch failed: the key's name may reach
   * another) and not being ended.
   */
  #takesInput(entry: Entry): boolean {
    return (
      entry.lifecycle.takesInput &&
      !this.#closing.signal.aborted &&
      this.#entries.get(entry.key) === entry
    );
  }

  /**
   * Whether the core may type into the session now (a prompt, a clearing,
   * a draft put back): as {@link #takesInput} says, and no end asked of it
   * by an app, whose interrupt alone goes in before its signal.
   */
  #typesInto(entry: Entry): boolean {
    return this.#takesInput(entry) && entry.endAskedBecause === undefined;
  }

  #update(entry: Entry, session: Session): void {
    if (session === entry.session) return;
    entry.session = withDenials(entry, session);
    entry.firstPrompt.changed(session);
    this.#ownTurnChanged(entry, () => this.#notify());
  }

  /**
   * Tells what follows the session's own turn that it changed, with the own
   * turn as it is now: a follower told in between may move it on again.
   */
  #ownTurnChanged(entry: Entry, between: () => void = () => {}): void {
    const own = this.#ownTurn(entry);
    entry.withdrawal.changed(own);
    between();
    for (const listener of entry.changeListeners) listener(own);
  }

  #notify(): void {
    if (this.#untold > 0) return;
    this.#followers.tell(() => this.list());
  }
}

/**
 * Why a session whose process is gone ended: the cockpit's own reason
 * first; then a start-up dialog the screen showed last, before any hook
 * past it, which the person declined (the agent may say it ends as it
 * goes, as Claude Code does on the bypass warning); then the agent's word.
 */
function endOf(entry: Entry): Pick<EndedSession, 'reason' | 'dialog'> {
  const cockpits = entry.endedBecause ?? entry.endAskedBecause;
  if (cockpits !== undefined) return { reason: cockpits };
  const declined = entry.heard ? undefined : entry.startUp?.dialogShown;
  if (declined === undefined) return { reason: entry.agentSaid ?? 'lost' };
  return declined.dialog === undefined
    ? { reason: 'declined' }
    : { reason: 'declined', dialog: declined.dialog };
}

/**
 * The channel requests taken back at start that an event lets go of, each
 * dropped from the session's list: the request of the call that ended, or
 * every one as the turn ends or is interrupted. Their settlement, lost,
 * was told as they were taken back.
 */
function lostRequestsLetGo(entry: Entry, course: SessionCourse, event: DriverEvent): string[] {
  const ended =
    event.type === 'call-ended'
      ? [event.ref]
      : endsTheTurnsCalls(course, event)
        ? [...entry.takenBack.keys()]
        : [];
  const ids: string[] = [];
  for (const ref of ended) {
    const back = entry.takenBack.get(ref);
    if (back === undefined) continue;
    // The turn's end lets go of an ask taken back too: the asks' own rule settles it.
    entry.takenBack.delete(ref);
    if (back.kind !== 'request') continue;
    entry.requests.delete(back.id);
    ids.push(back.id);
  }
  return ids;
}

/** Whether a hook heard while a session was taken back opens an ask of the call: its ask, not closed meanwhile. */
function opensAnAskOf(heard: HeardWhileAdopting, ref: string): boolean {
  if (heard.kind !== 'hook' || heard.closed) return false;
  return (
    heard.ask?.ref === ref ||
    heard.events.some((event) => event.type === 'asked-in-terminal' && event.ask.ref === ref)
  );
}

/** Whether a session waits in the terminal on no ask: a dialog no hook told. */
function isBareTerminalWait(pending: Pending): boolean {
  return pending.kind === 'terminal' && pending.id === undefined && pending.dialog === undefined;
}

/** Whether an event ends every call of the session's own turn: the turn's end, or its interruption. */
function endsTheTurnsCalls(course: SessionCourse, event: DriverEvent): boolean {
  return event.type !== 'batch-ended' && asksSettledBy(course, event) !== undefined;
}

/** Removes the session's pending asks that `picked` chooses, to settle them. */
function takeAsks(
  entry: Entry,
  picked: (open: OpenAsk) => boolean,
  by: Settlement['by'],
): Settlement[] {
  const taken = [...entry.asks]
    .filter(([, open]) => picked(open))
    .map(([id, open]) => ({ id, open, by }));
  for (const { id } of taken) entry.asks.delete(id);
  return taken;
}

/** Closes each hook an interrupt left open: the agent reads no answer on it. */
function releaseHooksLeftOpen(entry: Entry): void {
  for (const open of entry.hooksLeftOpen.values()) closeHeld(open);
  entry.hooksLeftOpen.clear();
}

/** Closes an ask's held hook, if any: with its closing reply when it has one, else with `{}`. */
function closeHeld({ held, closingReply }: OpenAsk): void {
  if (held === undefined) return;
  if (closingReply === undefined) held.release();
  else held.reply(closingReply);
}

/**
 * Closes the request a session being taken back held for an ask that will
 * not open, with its closing reply, as an ask settled by anything but the
 * app's answer: none for one the agent closed, or held none.
 */
function closeHeardHold({ ask, held, closed }: HeardHook): void {
  if (ask !== undefined && held !== undefined && !closed) closeHeld(openAskOf(ask, held));
}

/**
 * An ask as the core keeps it, held or let go: the way its turn is
 * stopped is the driver's for that way, and a let-go ask holds no request
 * to close.
 */
function openAskOf(ask: AskOfCall, held: HeldHook | undefined): OpenAsk {
  const { ref, closingReply } = ask;
  const task = ask.content.task?.id;
  const of = task === undefined ? { ref } : { ref, task };
  if (held === undefined) return { ...of, interrupt: ask.letGo?.interrupt ?? ask.interrupt };
  const open = { ...of, held, interrupt: ask.interrupt };
  return closingReply === undefined ? open : { ...open, closingReply };
}

/** Whether an ask is the session's own: no background task's, which no event of its own turn settles. */
function isOwn(open: OpenAsk): boolean {
  return open.task === undefined;
}

/** Whether an ask is a background task's held for the app: what a terminal attaching takes. */
function isTasksHeld(open: OpenAsk): boolean {
  return open.task !== undefined && open.held !== undefined;
}

/** Whether an ask is a background task's in the terminal: a key pressed now would answer it. */
function isTasksInTheTerminal(open: OpenAsk): boolean {
  return open.task !== undefined && open.held === undefined;
}

/**
 * The session's oldest ask of its own answerable in the terminal only, and
 * how its turn is stopped; none while it holds an ask of its own for the
 * app, whose keys stop the turn first.
 */
function oldestTerminalAsk(entry: Entry): TerminalAsk | undefined {
  const asks = [...entry.asks.values()].filter(isOwn);
  if (asks.some((open) => open.held !== undefined)) return undefined;
  const oldest = asks[0];
  if (oldest === undefined) return undefined;
  return { ref: oldest.ref, interrupt: oldest.interrupt === 'close' ? 'close' : 'keys' };
}

/** Whether the start-up watch saw a panel: the launch prompt's, opened before the first hook was heard. */
function launchPanelSeen(entry: Entry): boolean {
  return entry.startUp?.panelSeen === true || entry.panelFound === true;
}

/**
 * Stops every read of the session's screen for its start and its launch
 * prompt, and every wait for one: a hook of the agent's tells from then on.
 */
function stopReadingTheScreen(entry: Entry): void {
  entry.startUp?.stop();
  entry.promptWatch?.stop();
}

/** The dialog a session waits on in the terminal, when it waits on one alone: none otherwise. */
function dialogWaitedOn(session: Session): DialogShown | undefined {
  if (session.state !== 'waiting' || session.pending.length !== 1) return undefined;
  const [pending] = session.pending;
  if (pending?.kind !== 'terminal') return undefined;
  return pending.dialog === undefined ? {} : { dialog: pending.dialog };
}

/** What a rebuild saw of a screen it read, with whether the agent is ready by it. */
function seenOf(reading: StartUpReading, ready: boolean): ScreenSeen {
  if (reading.shows === 'dialog' && reading.dialog !== undefined) {
    return { seen: 'read', shows: reading.shows, dialog: reading.dialog, ready };
  }
  return { seen: 'read', shows: reading.shows, ready };
}

/** Whether a turn of the agent's is open: at work, or waiting on a person's answer. */
function isInTurn(session: Session): boolean {
  return session.state === 'busy' || session.state === 'waiting';
}

/** Stops following the conversations left; each, read a last time, tells what it holds as it stops. */
function stopFollowingTheConversationsLeft(entry: Entry): Promise<void> {
  return Promise.all(entry.stopFollowingLeft.splice(0).map((stop) => stop())).then(() => {});
}

/** Stops following every conversation of the session, once each was read a last time. */
function stopFollowingEveryConversation(entry: Entry): Promise<void> {
  return Promise.all([entry.stopFollowing?.(), stopFollowingTheConversationsLeft(entry)]).then(
    () => {},
  );
}

/** The conversation the session's agent works in now, as the driver is asked about it. */
function conversationOf(entry: Entry): Conversation {
  return {
    conversationId: entry.conversationId,
    directory: entry.directory,
    environment: entry.environment,
  };
}

/**
 * Keeps the background tasks' calls started, to tell a task's channel
 * request from the session's own; forgets those of a task that finished,
 * or that a list of tasks no longer names.
 */
function keepCallTasks(entry: Entry, event: DriverEvent): void {
  if (event.type === 'call-started' && event.task !== undefined) {
    entry.callTasks.set(event.ref, event.task);
  } else if (event.type === 'task-finished') {
    forgetCallTasks(entry, (task) => task === event.id);
  } else if (event.type === 'tasks') {
    forgetCallTasks(entry, (task) => !event.running.some((running) => running.id === task));
  }
}

/** Forgets the calls started of the background tasks picked by their id. */
function forgetCallTasks(entry: Entry, picked: (task: string) => boolean): void {
  for (const [ref, task] of entry.callTasks) if (picked(task.id)) entry.callTasks.delete(ref);
}

/** The session as listed: with the rules that hide its launch's channel, in every state but `ended`. */
function withDenials(entry: Entry, session: Session): Session {
  if (
    entry.channelDenied === undefined ||
    session.state === 'ended' ||
    'channelDenied' in session
  ) {
    return session;
  }
  return { ...session, channelDenied: entry.channelDenied };
}

/** Whether a pending entry shows nothing on screen: a channel request, or the wait for an assignment. */
function showsNothingOnScreen(pending: Pending): boolean {
  return pending.kind === 'request' || isWorkAwaited(pending);
}

function courseOf({ session, told }: Entry): SessionCourse {
  return { ...told, session };
}

function now(): string {
  return new Date().toISOString();
}
