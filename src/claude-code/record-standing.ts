import type {
  AgentStanding,
  DriverEvent,
  OpenCall,
  RecordEntry,
  RecordStanding,
  StandingReadOptions,
} from '../server/driver.js';
import type { BackgroundTask } from '../shared/session.js';
import { findTranscript, type TranscriptLookup } from './conversations.js';
import {
  chunksFrom,
  firstChunkOf,
  type HistoryReadingOptions,
  historyEntryOf,
} from './record-reading.js';
import {
  commandEntryOf,
  createTranscriptReading,
  isRecord,
  linesIn,
  type TranscriptLine,
  type TranscriptReading,
} from './transcript-watch.js';

/** What a conversation the agent recorded nothing of stands at. */
const NO_RECORD: RecordStanding = { offset: 0, tasks: [], standing: { kind: 'nothing' } };

/**
 * Reads where the agent of a live session stands by its record: found as a
 * resume finds the conversation, read a chunk at a time from its start, up
 * to its last whole line (a line still being written is left for the
 * following). Every entry is read, so that each call's tool and input are
 * known to the entries that name the call; only those recorded at or after
 * `since` move the standing and the tasks, so that a resumed conversation's
 * earlier launches (a turn a kill cut among them) tell nothing of this one.
 *
 * The facts are the history reading's, entry by entry: a prompt taken opens
 * a turn, its text withdrawable until anything else of the turn is
 * recorded (but for the agent's own prompt on a task's notification, which
 * no person typed); each call stays open until its result is recorded; a
 * turn's end, its failure or an interruption ends it, the end with the
 * turn's last text. A local command's end tells a rest only where nothing
 * was told yet (a launch prompt that was one): the live reading moves no
 * session on one either, and a compaction's own entries leave the turn
 * before it as it was. The agent's bookkeeping tells nothing.
 *
 * @param lookup - The conversation, and where to look.
 * @param options - The launch's time; the app's channel.
 * @returns The standing, the tasks started and not finished, and the offset
 * just past the last whole line; nothing at offset 0 with no record.
 * @throws The file system's error, when the record exists but cannot be read.
 */
export async function readStanding(
  lookup: TranscriptLookup,
  options: StandingReadOptions = {},
): Promise<RecordStanding> {
  const path = await findTranscript(lookup);
  const first = path === undefined ? undefined : await firstChunkOf(path);
  if (path === undefined || first === undefined) return NO_RECORD;
  const reading = createTranscriptReading(lookup.conversationId);
  const course = createCourse(options);
  let unread: Buffer = Buffer.alloc(0);
  for await (const chunk of chunksFrom(path, first)) {
    const { lines, rest } = linesIn(Buffer.concat([unread, chunk]), reading);
    unread = rest;
    for (const line of lines) readLine(course, line, reading);
  }
  return { offset: reading.offset, tasks: [...course.tasks.values()], standing: course.standing };
}

/** What a reading of the standing keeps from one entry to the next. */
interface Course {
  /** The launch's time, in milliseconds; none counts every entry. */
  readonly since: number | undefined;
  readonly readingOptions: HistoryReadingOptions;
  standing: AgentStanding;
  /** The tasks started since the launch and not finished, by their ids. */
  readonly tasks: Map<string, BackgroundTask>;
  /** The last text of the turn read, whenever it began: its end tells it. */
  lastText: string | undefined;
}

function createCourse({ since, channel }: StandingReadOptions): Course {
  return {
    since: since === undefined ? undefined : Date.parse(since),
    readingOptions: channel === undefined ? {} : { channel },
    standing: { kind: 'nothing' },
    tasks: new Map(),
    lastText: undefined,
  };
}

function readLine(course: Course, line: TranscriptLine, reading: TranscriptReading): void {
  const recorded = historyEntryOf(line, reading, course.readingOptions);
  if (recorded === undefined) return;
  const at = countedAt(course, recorded);
  for (const fact of recorded.facts) noteText(course, fact);
  if (at === undefined) return;
  if (isMoreOfTheTurn(line.entry, recorded)) withdrawn(course);
  for (const fact of recorded.facts) {
    course.standing = standingAfter(course, fact, at, reading);
    readTask(course, fact);
  }
  if (commandEntryOf(line.entry) !== undefined && course.standing.kind === 'nothing') {
    course.standing = { kind: 'resting', at };
  }
}

/**
 * The time of an entry that counts: one recorded at or after the launch. An
 * entry the agent recorded no time for, and none before it, tells nothing:
 * the agent times every entry of a turn or a command.
 */
function countedAt(course: Course, { at }: RecordEntry): string | undefined {
  if (at === undefined) return undefined;
  return course.since === undefined || Date.parse(at) >= course.since ? at : undefined;
}

/**
 * Tells an entry that records more of a turn than its prompt: the agent's
 * own (a text, a call, a thought), or one that tells a fact. The
 * bookkeeping the agent writes after a prompt tells none.
 */
function isMoreOfTheTurn(entry: unknown, { facts }: RecordEntry): boolean {
  if (isRecord(entry) && entry.type === 'assistant') return true;
  return facts.some((fact) => fact.type !== 'prompt-taken');
}

/** Keeps the turn's last text, read before the launch too: a turn may end after it. */
function noteText(course: Course, fact: DriverEvent): void {
  if (fact.type === 'prompt-taken') course.lastText = undefined;
  if (fact.type === 'message') course.lastText = fact.text;
}

/** Something else of the turn is recorded: its prompt can no longer be withdrawn. */
function withdrawn(course: Course): void {
  const { standing } = course;
  if (standing.kind !== 'in-turn' || standing.withdrawable === undefined) return;
  const { withdrawable: _, ...rest } = standing;
  course.standing = rest;
}

/** Where a fact leaves the agent: in a turn, its calls, or resting. */
function standingAfter(
  course: Course,
  fact: DriverEvent,
  at: string,
  reading: TranscriptReading,
): AgentStanding {
  const { standing } = course;
  switch (fact.type) {
    case 'prompt-taken': {
      const typed = fact.byAgent !== true && fact.prompt !== undefined;
      return { kind: 'in-turn', at, ...(typed ? { withdrawable: fact.prompt } : {}), calls: [] };
    }
    case 'call-started':
      return withCalls(standing, (calls) => [...calls, openCall(fact.ref, fact.tool, at, reading)]);
    case 'channel-called':
      return withCalls(standing, (calls) =>
        calls.map((call) => (call.ref === fact.ref ? { ...call, channel: fact.message } : call)),
      );
    case 'call-ended':
      return withCalls(standing, (calls) => calls.filter((call) => call.ref !== fact.ref));
    case 'turn-ended': {
      const { lastText } = course;
      return { kind: 'resting', at, ...(lastText === undefined ? {} : { lastMessage: lastText }) };
    }
    case 'turn-failed':
      return { kind: 'resting', at, error: fact.error };
    case 'interrupted':
      return { kind: 'resting', at };
    default:
      return standing;
  }
}

/** Keeps the tasks a fact starts or finishes. */
function readTask(course: Course, fact: DriverEvent): void {
  if (fact.type === 'task-started') course.tasks.set(fact.task.id, fact.task);
  if (fact.type === 'task-finished') course.tasks.delete(fact.id);
}

/** Changes the open calls of the turn the agent is in; none outside a turn. */
function withCalls(
  standing: AgentStanding,
  change: (calls: readonly OpenCall[]) => readonly OpenCall[],
): AgentStanding {
  return standing.kind === 'in-turn' ? { ...standing, calls: change(standing.calls) } : standing;
}

function openCall(ref: string, tool: string, at: string, reading: TranscriptReading): OpenCall {
  return { ref, tool, input: reading.calls.get(ref)?.input ?? {}, at };
}
