import type {
  BackgroundTask,
  BusySession,
  IdleSession,
  Pending,
  Session,
  WaitingSession,
} from '../../shared/session.js';
import type { SettledByAgent } from '../asks/asks.js';
import type { DriverEvent } from '../driver.js';

/**
 * What a `waiting` session lists for one of its agent's asks: one the app
 * can answer (`ask`), or one answerable in the terminal only (`terminal`),
 * each with the ask's id; or for a channel request (`request`), with the
 * request's id.
 */
export interface AskPending {
  /** Who can answer it: the app, or the terminal alone; the app's channel, for a request. */
  readonly kind: 'ask' | 'terminal' | 'request';
  /** The ask's id, or the request's. */
  readonly id: string;
}

/**
 * What a `waiting` session lists while its agent waits for its next
 * assignment: no id, for there is nothing to answer it by.
 */
export interface WorkPending {
  readonly kind: 'next-assignment';
}

/** What a `waiting` session lists for something its agent waits on: an ask, a request, its next assignment. */
export type AgentPending = AskPending | WorkPending;

/**
 * A session as the core follows it from its agent's events: the session as
 * it is listed, and what a later event needs that the session does not
 * carry.
 */
export interface SessionCourse {
  /** The session, as the app and the browser see it. */
  readonly session: Session;
  /**
   * The `idle` session a compaction began on: the session is `busy` until
   * the compaction ends, then returns to it, its `since` kept — the person
   * did nothing meanwhile. The `busy` session's own `since` is when the
   * compaction began.
   */
  readonly compactingFrom?: IdleSession;
  /**
   * When the agent last took a prompt, as `since` holds it: an
   * interruption recorded before it ended an earlier turn.
   */
  readonly promptTakenAt?: string;
  /**
   * The prompt of the open turn, while nothing else of that turn was told:
   * an early Esc may put it back into the input box, which no hook, no
   * transcript entry and nothing but the screen tells. Absent for a turn
   * whose prompt the agent gave no text of, and for one with no prompt (a
   * compaction begun `idle`).
   */
  readonly withdrawablePrompt?: string;
  /**
   * The background tasks the session listed as it left `idle` for a turn,
   * less those finished since: no `busy` session lists them, and the
   * `idle` session an interruption or a withdrawn prompt leaves, of which
   * no `Stop` gives a list, lists them again.
   */
  readonly tasksDuringTurn?: readonly BackgroundTask[];
  /**
   * While the session is `waiting` on its agent's asks: the session its
   * own turn has it as, which it is once nothing waits — `busy` in a turn,
   * or `idle` with its last message, error and tasks (a background task's
   * ask may wait on a session whose own turn is over). The own turn's
   * events move it, as they would move the session with nothing pending.
   * Absent for a session waiting in the terminal for a start-up dialog or
   * a panel, which waited before any turn.
   */
  readonly beneath?: IdleSession | BusySession;
}

/**
 * Gives the course a driver's event leaves the session on: the same object
 * when the event changes nothing, and always the same session object when
 * the session does not change, so that the caller tells a change by
 * identity. A session that stays in its state keeps its `since`: it entered
 * the state once.
 *
 * `ending` changes no state: the agent only says why it will end, and the
 * session has ended only once its process is gone.
 *
 * @param course - The course as it is; its session never `ended`, whose
 * events the caller drops.
 * @param event - What a hook told.
 * @param launchedWithPrompt - Whether the launch gave the agent a first
 * prompt: then `ready` is not `idle`, for the agent goes on to take it.
 * @param now - The time of the event, as `since` holds it.
 */
export function courseAfter(
  course: SessionCourse,
  event: DriverEvent,
  launchedWithPrompt: boolean,
  now: string,
): SessionCourse {
  return underTheAsks(course, (own) => ownCourseAfter(own, event, launchedWithPrompt, now));
}

/** The course after an event of a session's own turn, with no ask pending above it. */
function ownCourseAfter(
  course: SessionCourse,
  event: DriverEvent,
  launchedWithPrompt: boolean,
  now: string,
): SessionCourse {
  const after = nextCourse(course, event, launchedWithPrompt, now);
  if (event.type === 'prompt-taken') return withWithdrawablePrompt(after, event.prompt);
  return isOfTheTurn(course, event) ? withoutWithdrawablePrompt(after) : after;
}

/**
 * What an Esc may put back into the input box, which only the screen then
 * tells: the open turn's prompt, or the command of a compaction begun
 * `idle`.
 */
export type Withdrawable = { readonly prompt: string } | 'compaction';

/**
 * Tells what of a session an Esc may put back into the input box now.
 *
 * @param course - The course as it is.
 * @param own - The session as its own turn has it, its tasks' asks set aside.
 * @returns It; `undefined` for a session not `busy`, or past it.
 */
export function withdrawableOf(course: SessionCourse, own: Session): Withdrawable | undefined {
  if (own.state !== 'busy') return undefined;
  if (course.compactingFrom !== undefined) return 'compaction';
  const prompt = course.withdrawablePrompt;
  return prompt === undefined ? undefined : { prompt };
}

/**
 * Gives the course once the screen showed withdrawn what the session is
 * `busy` with ({@link withdrawableOf}). A prompt an early Esc withdrew:
 * `idle`, listing the background tasks it listed before the turn, the
 * prompt no longer withdrawable. A compaction begun `idle`: the `idle`
 * session it left. A session not `busy` has nothing to withdraw, and keeps
 * its course.
 *
 * @param course - The course as it is.
 * @param now - The time the screen was read, as `since` holds it.
 * @returns The course, the same object when nothing changes.
 */
export function courseWithdrawn(course: SessionCourse, now: string): SessionCourse {
  return underTheAsks(course, (own) => {
    const { key, state } = own.session;
    if (state !== 'busy') return own;
    if (own.compactingFrom !== undefined) return withSession(own, own.compactingFrom);
    return withSession(own, withTasks({ key, state: 'idle', since: now }, tasksSetAside(own)));
  });
}

/**
 * Moves a session's own turn: beneath its pending asks while it waits on
 * them (the session listed unchanged), else the session itself.
 */
function underTheAsks(
  course: SessionCourse,
  move: (own: SessionCourse) => SessionCourse,
): SessionCourse {
  const { beneath = turnBeneath(course.session), ...rest } = course;
  if (beneath === undefined) return move(course);
  // A session no longer waiting (a start-up dialog's wait read past) has nothing above its turn.
  if (course.session.state !== 'waiting') return move(rest);
  const own = { ...rest, session: beneath };
  const moved = move(own);
  if (moved === own) return course;
  return { ...moved, session: course.session, beneath: moved.session as IdleSession | BusySession };
}

/**
 * The own turn beneath a session that waits with none kept: a turn, for
 * one that lists an ask or a channel request of its agent's (a dialog it
 * waited on first, a request opened above it), which goes on while they
 * are pending; none for one that waits on a dialog alone.
 */
function turnBeneath(session: Session): BusySession | undefined {
  return waitsOnItsAgent(session) ? busySince(session, session.since) : undefined;
}

/**
 * The background tasks known running in a session: those an `idle` session
 * lists, or, in a turn, those it set aside as the turn began and the
 * subagents the turn started, less those finished since.
 *
 * @param course - The course as it is.
 * @returns The tasks, empty when none is known.
 */
export function tasksKnown(course: SessionCourse): readonly BackgroundTask[] {
  const session = course.beneath ?? course.session;
  return session.state === 'idle' ? (session.backgroundTasks ?? []) : tasksSetAside(course);
}

/**
 * Gives the course once the agent asks a person, or waits for its next
 * assignment: `waiting`, the ask listed
 * after whatever the session waited for already, its `since` kept when it
 * waited already. A session not yet in a turn enters one, setting aside
 * the tasks it listed; the turn's prompt is no longer withdrawable, for the
 * agent works on it.
 *
 * @param course - The course as it is; its session never `ended`.
 * @param ask - What the session lists for the ask.
 * @param now - The time the ask opened, as `since` holds it.
 * @returns The new course.
 */
export function courseAsked(course: SessionCourse, ask: AgentPending, now: string): SessionCourse {
  if (course.session.state === 'waiting') {
    // Its own turn, beneath a task's ask, enters a turn as an own ask comes.
    const turn = underTheAsks(course, (own) => inTurn(own, now));
    return withoutWithdrawablePrompt(listed(turn, course.session, ask));
  }
  const turn = withoutWithdrawablePrompt(inTurn(course, now));
  return waitingOn(turn, turn.session, ask, now);
}

/**
 * Gives the course once a background task asks a person, or waits for its
 * next assignment: `waiting`, the
 * ask listed after whatever the session waited for already, its `since`
 * kept when it waited already. The session's own turn is left as it was,
 * beneath the ask: an `idle` session stays so, with its last message,
 * error and tasks, and a turn's prompt may still be withdrawn.
 *
 * @param course - The course as it is; its session never `ended`.
 * @param ask - What the session lists for the ask.
 * @param now - The time the ask opened, as `since` holds it.
 * @returns The new course.
 */
export function courseTaskAsked(
  course: SessionCourse,
  ask: AgentPending,
  now: string,
): SessionCourse {
  const { session } = course;
  if (session.state !== 'waiting') return waitingOn(course, session, ask, now);
  // Waiting with no turn beneath (a start-up dialog): a task asks, so the agent runs.
  const beneath = course.beneath ?? busySince(session, now);
  return { ...listed(course, session, ask), beneath };
}

/**
 * Gives the course once an ask the app could answer is handed to the
 * terminal: listed `terminal` in its place, everything else kept.
 *
 * @param course - The course as it is.
 * @param id - The ask's id.
 * @returns The course, the same object when the session does not list it for the app.
 */
export function courseLetGo(course: SessionCourse, id: string): SessionCourse {
  const { session } = course;
  if (session.state !== 'waiting') return course;
  const at = session.pending.findIndex((each) => each.kind === 'ask' && each.id === id);
  if (at === -1) return course;
  const pending = session.pending.with(at, { kind: 'terminal', id });
  return { ...course, session: { ...session, pending } };
}

/**
 * The session as its own turn has it: what background tasks wait on (an
 * ask, a request, the next assignment) set aside. Not waiting, the
 * session; waiting on any entry that is no task's, waiting on those;
 * waiting on tasks' entries alone, what is beneath.
 *
 * @param course - The course as it is.
 * @param isTasks - Whether an entry of its list is a background task's.
 * @returns The session.
 */
export function ownTurnOf(course: SessionCourse, isTasks: (pending: Pending) => boolean): Session {
  const { session } = course;
  if (session.state !== 'waiting') return session;
  const own = session.pending.filter((each) => !isTasks(each));
  if (own.length === session.pending.length) return session;
  if (own.length > 0) return { ...session, pending: own };
  return course.beneath ?? session;
}

/** The course of a waiting session with the ask listed after what it waits for: `since` and `beneath` kept. */
function listed(course: SessionCourse, waited: WaitingSession, ask: AgentPending): SessionCourse {
  return { ...course, session: { ...waited, pending: [...waited.pending, ask] } };
}

/**
 * The course of a session that now waits on an ask, its own turn beneath:
 * the session as it was, `busy` from now for one not yet in a turn.
 */
function waitingOn(
  course: SessionCourse,
  session: Session,
  ask: AgentPending,
  now: string,
): SessionCourse {
  const waiting: WaitingSession = {
    key: session.key,
    state: 'waiting',
    since: now,
    pending: [ask],
  };
  const beneath =
    session.state === 'idle' || session.state === 'busy' ? session : busySince(session, now);
  return { ...course, session: waiting, beneath };
}

/**
 * Gives the course once some of the agent's asks are settled: they leave
 * the session's list; a session that waits for nothing more is `busy` from
 * now, for the agent goes on (an interruption that ended its turn as well
 * then makes it `idle`, as the event tells).
 *
 * @param course - The course as it is.
 * @param ids - The ids of the asks settled.
 * @param now - The time they were settled, as `since` holds it.
 * @returns The course, the same object when the session listed none of them.
 */
export function courseSettled(
  course: SessionCourse,
  ids: readonly string[],
  now: string,
): SessionCourse {
  return courseWithout(course, (each) => each.id !== undefined && ids.includes(each.id), now);
}

/**
 * Gives the course once the agent waits for its next assignment no more
 * (handed one, or its call let go): the entry leaves the session's list; a
 * session that waits for nothing more is what was beneath, else `busy`,
 * from now.
 *
 * @param course - The course as it is.
 * @param now - The time the wait ended, as `since` holds it.
 * @returns The course, the same object when the session listed no such wait.
 */
export function courseWorkNoLongerAwaited(course: SessionCourse, now: string): SessionCourse {
  return courseWithout(course, isWorkAwaited, now);
}

/** Whether a pending entry is the agent's wait for its next assignment. */
export function isWorkAwaited(pending: Pending): boolean {
  return pending.kind === 'next-assignment';
}

/**
 * The course with the entries picked gone from the session's list: one
 * that waits for nothing more goes on by what was beneath, else `busy`,
 * from now. The same object when none was listed.
 */
function courseWithout(
  course: SessionCourse,
  leaves: (pending: Pending) => boolean,
  now: string,
): SessionCourse {
  const { session } = course;
  if (session.state !== 'waiting') return course;
  const pending = session.pending.filter((each) => !leaves(each));
  if (pending.length === session.pending.length) return course;
  if (pending.length > 0) return { ...course, session: { ...session, pending } };
  const { beneath, ...rest } = course;
  return { ...rest, session: { ...(beneath ?? busySince(session, now)), since: now } };
}

/**
 * What settles every ask of the session's own still pending, as an event
 * tells it: the batch's or the turn's end, past which a turn goes only once
 * the person answered in the terminal (`terminal`), or an interruption of
 * the open turn (`cancelled`), not one that ended an earlier turn.
 *
 * @param course - The course before the event.
 * @param event - What the agent told.
 * @returns What settles them; `undefined` for an event that settles none.
 */
export function asksSettledBy(
  course: SessionCourse,
  event: DriverEvent,
): SettledByAgent | undefined {
  switch (event.type) {
    case 'batch-ended':
      return event.task === undefined ? 'terminal' : undefined;
    case 'turn-ended':
    case 'turn-failed':
      return 'terminal';
    case 'interrupted':
      return endsAnEarlierTurn(course, event.at) ? undefined : 'cancelled';
    default:
      return undefined;
  }
}

/**
 * The facts read only for the session's activity: a text and an entry
 * reached, read from the agent's record a moment late, and a call's end.
 * They move no state: they neither prove the agent heard, nor tell of the
 * open turn past its prompt.
 */
const OF_THE_ACTIVITY: ReadonlySet<DriverEvent['type']> = new Set([
  'message',
  'recorded',
  'record-begun',
  'channel-called',
  'call-ended',
]);

/**
 * Tells a fact read only for the session's activity, which moves no state.
 *
 * @param event - A fact a driver told of a session.
 * @returns `true` for a text, an entry of the record reached, the
 * record's reading begun, a channel's call read from it, or a call's end.
 */
export function isOfTheActivityOnly(event: DriverEvent): boolean {
  return OF_THE_ACTIVITY.has(event.type);
}

/**
 * Whether an event tells something of the open turn, past its prompt: the
 * prompt was no longer withdrawable by then. A background task's end is
 * not of the turn, nor an interruption recorded before the turn's prompt
 * was taken, which ended an earlier one. Neither are the facts read from
 * the record (a text, an entry reached), told late, nor a call's end: a
 * failed call gives no `working`, and a task's never moves the session's
 * own course.
 */
function isOfTheTurn(course: SessionCourse, event: DriverEvent): boolean {
  if (event.type === 'task-finished' || isOfTheActivityOnly(event)) return false;
  return !(event.type === 'interrupted' && endsAnEarlierTurn(course, event.at));
}

function withWithdrawablePrompt(course: SessionCourse, prompt: string | undefined): SessionCourse {
  return prompt === undefined
    ? withoutWithdrawablePrompt(course)
    : { ...course, withdrawablePrompt: prompt };
}

function withoutWithdrawablePrompt(course: SessionCourse): SessionCourse {
  if (course.withdrawablePrompt === undefined) return course;
  const { withdrawablePrompt: _told, ...rest } = course;
  return rest;
}

function nextCourse(
  course: SessionCourse,
  event: DriverEvent,
  launchedWithPrompt: boolean,
  now: string,
): SessionCourse {
  const { session, compactingFrom } = course;
  switch (event.type) {
    case 'ready':
      return session.state === 'starting' && !launchedWithPrompt
        ? { ...course, session: { key: session.key, state: 'idle', since: now } }
        : course;
    case 'prompt-taken':
      return { ...inTurn(course, now), promptTakenAt: now };
    case 'working':
      return inTurn(course, now);
    case 'interrupted':
      return endsAnEarlierTurn(course, event.at) ? course : turnOver(course, event, now);
    case 'turn-ended':
    case 'turn-failed':
      return turnOver(course, event, now);
    case 'compaction-began':
      return session.state === 'idle'
        ? { ...course, session: busySince(session, now), compactingFrom: session }
        : course;
    case 'compaction-ended':
      return compactingFrom === undefined ? course : withSession(course, compactingFrom);
    case 'command-done':
      if (compactingFrom !== undefined) {
        return interruptsTheCompaction(course, event)
          ? withSession(course, compactingFrom)
          : course;
      }
      return launchedWithPrompt && awaitsLaunchCommand(session)
        ? withSession(course, { key: session.key, state: 'idle', since: now })
        : course;
    case 'tasks':
      return withIdle(course, (idle) => withTasks(idle, event.running));
    case 'task-started':
      return isInATurn(course)
        ? withTaskDuringTurn(course, event.task)
        : withIdle(course, (idle) => withTask(idle, event.task));
    case 'task-finished':
      return withIdle(withoutTaskDuringTurn(course, event.id), (idle) =>
        withoutTask(idle, event.id),
      );
    case 'conversation':
    case 'ending':
    case 'message':
    case 'recorded':
    case 'record-begun':
    case 'channel-called':
    case 'call-started':
    case 'call-ended':
    case 'call-finished':
    case 'batch-ended':
    case 'asked-in-terminal':
    case 'ask-settled':
      return course;
  }
}

/**
 * Whether the session still waits for its launch prompt to be done: not
 * taken yet (`starting`), or a panel it opened waits in the terminal, with
 * no dialog's name and no ask's id (a session waits so only at its start).
 */
function awaitsLaunchCommand(session: Session): boolean {
  if (session.state === 'starting') return true;
  return (
    session.state === 'waiting' &&
    session.pending.every(
      (pending) =>
        pending.kind === 'terminal' && pending.id === undefined && pending.dialog === undefined,
    )
  );
}

/** The course with this session, and no compaction to return from. */
function withSession(course: SessionCourse, session: Session): SessionCourse {
  return course.promptTakenAt === undefined
    ? { session }
    : { session, promptTakenAt: course.promptTakenAt };
}

/**
 * The course of a session whose turn shows: `busy`, its `since` kept when
 * it was already; a compaction that began idle is now inside the turn. The
 * tasks the `idle` session listed are set aside for the turn. A session
 * waiting on an ask or a channel request stays so: the turn beneath it
 * moves instead (a concurrent call's hooks), a start-up dialog listed
 * before them too ({@link underTheAsks}).
 */
function inTurn(course: SessionCourse, now: string): SessionCourse {
  const { session, compactingFrom } = course;
  const resting = compactingFrom ?? (session.state === 'idle' ? session : undefined);
  const turn =
    session.state === 'busy' && compactingFrom === undefined
      ? course
      : withSession(course, session.state === 'busy' ? session : busySince(session, now));
  // A turn that waited on a person goes on with the tasks it set aside.
  const tasks = resting === undefined ? course.tasksDuringTurn : resting.backgroundTasks;
  return tasks === undefined ? turn : { ...turn, tasksDuringTurn: tasks };
}

/**
 * Whether the session lists an ask of its agent's among what it waits for:
 * then a dialog the screen shows is the ask's, never a start-up dialog.
 *
 * @param session - The session.
 */
export function waitsOnAnAsk(session: Session): boolean {
  return session.state === 'waiting' && session.pending.some(isAsk);
}

/** Whether the session lists something its agent waits on: an ask, a channel request, its next assignment. */
function waitsOnItsAgent(session: Session): boolean {
  return (
    session.state === 'waiting' &&
    session.pending.some((pending) => pending.id !== undefined || isWorkAwaited(pending))
  );
}

/** Whether a pending entry is an ask of the agent's: one with an id, not a channel request. */
function isAsk(pending: Pending): boolean {
  return pending.id !== undefined && pending.kind !== 'request';
}

/** The background tasks the open turn set aside: those of the idle session a compaction began on, while it runs. */
function tasksSetAside(course: SessionCourse): readonly BackgroundTask[] {
  return course.compactingFrom?.backgroundTasks ?? course.tasksDuringTurn ?? [];
}

/** Whether a turn runs that no compaction begun `idle` holds: what it starts, it sets aside. */
function isInATurn({ session, compactingFrom }: SessionCourse): boolean {
  return compactingFrom === undefined && (session.state === 'busy' || session.state === 'waiting');
}

/** The course with the task among those set aside for the turn, once. */
function withTaskDuringTurn(course: SessionCourse, task: BackgroundTask): SessionCourse {
  const tasks = course.tasksDuringTurn ?? [];
  if (tasks.some((each) => each.id === task.id)) return course;
  return { ...course, tasksDuringTurn: [...tasks, task] };
}

/** The idle session with the task listed, once; the same one when it lists it. */
function withTask(idle: IdleSession, task: BackgroundTask): IdleSession {
  const tasks = idle.backgroundTasks ?? [];
  if (tasks.some((each) => each.id === task.id)) return idle;
  return withTasks(idle, [...tasks, task]);
}

/** The course without the task among those set aside for the turn. */
function withoutTaskDuringTurn(course: SessionCourse, id: string): SessionCourse {
  const tasks = course.tasksDuringTurn;
  if (tasks === undefined || !tasks.some((task) => task.id === id)) return course;
  return { ...course, tasksDuringTurn: tasks.filter((task) => task.id !== id) };
}

/**
 * Whether an interruption was recorded before the last prompt was taken:
 * it ended the turn before, which the transcript tells later than the
 * hooks tell the next prompt.
 */
function endsAnEarlierTurn(course: SessionCourse, recordedAt: string | undefined): boolean {
  return course.promptTakenAt !== undefined && recordedBefore(recordedAt, course.promptTakenAt);
}

/**
 * Whether a command's end the transcript recorded interrupts the compaction
 * begun while `idle`: only its caveat, the first entry an interrupted
 * compaction writes when it writes any, and only one not recorded before the compaction began (an earlier
 * command's, written late). A command's result never does: a compaction
 * that is done or failed ends at its hooks.
 */
function interruptsTheCompaction(
  course: SessionCourse,
  event: Extract<DriverEvent, { type: 'command-done' }>,
): boolean {
  return event.entry === 'caveat' && !recordedBefore(event.at, course.session.since);
}

/**
 * Whether what the agent recorded is proved earlier than a moment the
 * cockpit took from a hook.
 *
 * The agent's time and the cockpit's are read from one clock: the agent
 * runs on the server's own host, under its tmux. An entry recorded in the
 * very millisecond, or that says no time, is no proof of being earlier,
 * and is taken as later: a session left `busy` with nothing more to tell
 * would stay so.
 */
function recordedBefore(recordedAt: string | undefined, moment: string): boolean {
  return recordedAt !== undefined && Date.parse(recordedAt) < Date.parse(moment);
}

function busySince(session: Session, now: string): BusySession {
  return { key: session.key, state: 'busy', since: now };
}

/**
 * The end of a turn — an answer, a failure or an interruption: `idle`,
 * with the turn's last message or its error, which replace whatever the last `idle` carried. On
 * an `idle` session there is no turn to end. An interruption, of which no
 * `Stop` lists the tasks, lists those set aside for the turn.
 */
function turnOver(
  course: SessionCourse,
  event: Extract<DriverEvent, { type: 'turn-ended' | 'turn-failed' | 'interrupted' }>,
  now: string,
): SessionCourse {
  const { key, state } = course.session;
  if (state === 'idle') return course;
  const idle: IdleSession = { key, state: 'idle', since: now };
  if (event.type === 'turn-failed') return withSession(course, { ...idle, error: event.error });
  if (event.type === 'interrupted')
    return withSession(course, withTasks(idle, tasksSetAside(course)));
  if (event.lastMessage === undefined) return withSession(course, idle);
  return withSession(course, { ...idle, lastMessage: event.lastMessage });
}

/**
 * Changes what an `idle` session carries: the session itself, or the one a
 * compaction will return to. Any other session carries no tasks.
 */
function withIdle(
  course: SessionCourse,
  change: (idle: IdleSession) => IdleSession,
): SessionCourse {
  const { session, compactingFrom } = course;
  if (compactingFrom !== undefined) {
    const changed = change(compactingFrom);
    return changed === compactingFrom ? course : { ...course, compactingFrom: changed };
  }
  if (session.state !== 'idle') return course;
  const changed = change(session);
  return changed === session ? course : { ...course, session: changed };
}

/** The idle session without the task; the same one when it does not list it. */
function withoutTask(idle: IdleSession, id: string): IdleSession {
  const tasks = idle.backgroundTasks ?? [];
  if (!tasks.some((task) => task.id === id)) return idle;
  return withTasks(
    idle,
    tasks.filter((task) => task.id !== id),
  );
}

/** The idle session with these tasks, the field absent when none runs; the same one when it lists none and none ran. */
function withTasks(idle: IdleSession, running: readonly BackgroundTask[]): IdleSession {
  if (running.length > 0) return { ...idle, backgroundTasks: running };
  if (idle.backgroundTasks === undefined) return idle;
  const { backgroundTasks: _gone, ...withoutTasks } = idle;
  return withoutTasks;
}
