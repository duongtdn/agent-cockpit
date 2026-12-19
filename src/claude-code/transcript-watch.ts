import { open, stat } from 'node:fs/promises';
import type { DriverEvent, RecordSpan } from '../server/driver.js';
import { WORDING } from './agent-wording.js';
import { notifiedTask } from './background-tasks.js';
import { type TranscriptLookup, transcriptSearch } from './conversations.js';

/**
 * How often a watched transcript is looked at. An interruption is written
 * within about 60 ms of the Esc; a quarter of a second more keeps its
 * `idle` within the second in which a session's other changes reach the
 * app's page, for one `stat` per round.
 */
export const TRANSCRIPT_POLL_MS = 250;

/** Which of a local command's entries an entry is. */
type CommandEntry = Extract<DriverEvent, { type: 'command-done' }>['entry'];

const { stem } = WORDING.interruption.words;
const { caveat, stdout, stderr, name, unknown } = WORDING.localCommand.words;

const LINE_END = 0x0a;

/** A watch of a transcript. */
export interface TranscriptWatch {
  /**
   * Resolves once the watch knows what the transcript held when it began:
   * what is written from then on is reported.
   */
  readonly begun: Promise<void>;
  /**
   * Stops the watch once it read the transcript a last time: what was
   * written before the call is reported before it resolves, nothing after.
   * The agent writes its last entries within a poll of its last hooks: a
   * session's end, or the move to another conversation, is told after
   * them.
   */
  stop(): Promise<void>;
}

/** A conversation's transcript to follow, and whether the conversation is known to be new. */
export interface FollowedTranscript extends TranscriptLookup {
  /**
   * Whether the conversation is known to be new: its transcript, all of it
   * the session's, is read from its start, however early the agent wrote
   * it (a `/clear` writes the command's end within a poll of its hook).
   */
  readonly isNew: boolean;
  /**
   * Where to begin reading, whatever {@link isNew} says: where an earlier
   * reading of the same record stopped, so that no entry is read twice or
   * missed.
   */
  readonly from?: number;
}

/**
 * Follows a conversation's transcript and reports what is written into it
 * that no hook tells: each text the agent wrote, each interruption, each
 * entry of a local command's end, with when the agent recorded it, and the
 * entries the hooks' facts name (a prompt's, a call's, a turn's end), in
 * the order the agent recorded them. A conversation known to
 * be new is read from its start; another's earlier entries are not
 * reported, so that a resumed conversation's past is not told again; one
 * told where to begin begins there, where a reading of where the agent
 * stands stopped. The transcript may not exist yet: a new conversation
 * writes it with its first entry, and it is looked for as
 * {@link transcriptSearch} does until found.
 * A transcript that shrank was written anew, and is read again from its
 * start.
 *
 * @param transcript - The conversation, where to look for it, and whether it is new.
 * @param report - Receives the events of each round that found any.
 * @returns The watch.
 */
export function followTranscript(
  transcript: FollowedTranscript,
  report: (events: readonly DriverEvent[]) => void,
): TranscriptWatch {
  /** No round is scheduled any more. */
  let stopped = false;
  /** Nothing is reported any more: the last read is over. */
  let silent = false;
  let timer: NodeJS.Timeout | undefined;
  /** The beginning or the round under way, or the last one over. */
  let step: Promise<void> = Promise.resolve();
  let last: Promise<void> | undefined;
  let path: string | undefined;
  let offset = 0;
  let unread: Buffer = Buffer.alloc(0);
  let reading = createTranscriptReading(transcript.conversationId);

  const find = transcriptSearch(transcript);

  async function begin(): Promise<void> {
    // What it tells reaches the session after its follow began, never within the call.
    await Promise.resolve();
    if (transcript.from !== undefined) offset = transcript.from;
    else if (!transcript.isNew) {
      path = await find();
      if (path !== undefined) offset = (await stat(path)).size;
    }
    reading.offset = offset;
    if (!silent)
      report([{ type: 'record-begun', conversation: transcript.conversationId, from: offset }]);
  }

  async function round(): Promise<void> {
    path ??= await find();
    if (path === undefined) return;
    const size = (await stat(path)).size;
    if (size < offset) {
      offset = 0;
      unread = Buffer.alloc(0);
      reading = createTranscriptReading(transcript.conversationId);
    }
    if (size === offset) return;
    const read = await readBytes(path, offset, size);
    offset += read.length;
    const { events, rest } = eventsIn(Buffer.concat([unread, read]), reading);
    unread = rest;
    if (events.length > 0 && !silent) report(events);
  }

  function after(next: Promise<void>): void {
    // A transcript that cannot be read now is looked at again in the next round.
    step = next.catch(() => {});
    void step.then(() => {
      if (!stopped) timer = setTimeout(() => after(round()), TRANSCRIPT_POLL_MS);
    });
  }

  const begun = begin();
  after(begun);
  return {
    begun: begun.catch(() => {}),
    stop() {
      if (last !== undefined) return last;
      stopped = true;
      clearTimeout(timer);
      // After the round under way, never beside it: no entry is read twice.
      last = step
        .then(round)
        .catch(() => {})
        .finally(() => {
          silent = true;
        });
      return last;
    },
  };
}

async function readBytes(path: string, from: number, to: number): Promise<Buffer> {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(to - from);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, from);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

/**
 * What a reading of one transcript keeps from one entry to the next: where
 * it is in the file, the turn of the last user entry read (the agent's own
 * entries do not carry it), the last time an entry was recorded at, and
 * each call's tool and input (its result's entry names the call only).
 */
export interface TranscriptReading {
  /** The conversation whose transcript it reads. */
  readonly conversation: string;
  /** The offset in the file of the first byte not read yet. */
  offset: number;
  /** The agent's id of the turn the record is in, once a user entry named it. */
  turn?: string;
  /** The time of the last entry read that had one. */
  lastAt?: string;
  /** Each call read, by its id: its tool and its input. */
  readonly calls: Map<string, { readonly tool: string; readonly input: Record<string, unknown> }>;
}

/**
 * Makes a new reading of a conversation's transcript, from its start.
 *
 * @param conversation - The conversation's id.
 */
export function createTranscriptReading(conversation: string): TranscriptReading {
  return { conversation, offset: 0, calls: new Map() };
}

/** One whole line of a transcript: its entry parsed (`undefined` for no JSON), and its bytes. */
export interface TranscriptLine {
  readonly entry: unknown;
  readonly span: RecordSpan;
}

/**
 * Cuts what was written into a transcript into its whole lines: one entry,
 * as JSON, a line. Cut at the last line end, so that a line, or a
 * character, written in two parts is read once whole. The reading's offset
 * moves past the lines given.
 *
 * @param unread - What was written and not read yet, from the reading's offset.
 * @param reading - The reading of the same transcript.
 * @returns Its whole lines, in order, but empty ones, and what follows the last.
 */
export function linesIn(
  unread: Buffer,
  reading: TranscriptReading,
): { lines: TranscriptLine[]; rest: Buffer } {
  const lines: TranscriptLine[] = [];
  let start = 0;
  for (let end = unread.indexOf(LINE_END); end !== -1; end = unread.indexOf(LINE_END, start)) {
    const text = unread.subarray(start, end).toString('utf8');
    const span = {
      conversation: reading.conversation,
      from: reading.offset + start,
      to: reading.offset + end + 1,
    };
    if (text !== '') lines.push({ entry: parsed(text), span });
    start = end + 1;
  }
  reading.offset += start;
  return { lines, rest: unread.subarray(start) };
}

/**
 * Reads the events in what was written into a transcript, as a live
 * session's watch tells them: the record's own (each text, interruption,
 * local command's end) and the entries the hooks' facts wait on, each with
 * its line's bytes.
 *
 * @param unread - What was written and not read yet, from the reading's offset.
 * @param reading - What the reading of the same transcript kept so far.
 * Updated as the entries are read.
 * @returns The events of its whole lines, in order, and what follows the
 * last of them, to read with what comes next. A line that is no JSON tells
 * nothing.
 */
export function eventsIn(
  unread: Buffer,
  reading: TranscriptReading,
): { events: DriverEvent[]; rest: Buffer } {
  const { lines, rest } = linesIn(unread, reading);
  const events = lines.flatMap(({ entry, span }) =>
    eventsOfEntry(entry, reading).map((event) => ({ ...event, span }) as DriverEvent),
  );
  return { events, rest };
}

/** The live events of one entry, with no span yet. */
function eventsOfEntry(entry: unknown, reading: TranscriptReading): DriverEvent[] {
  if (!isRecord(entry)) return [];
  const ofTurn = turnRead(entry, reading);
  if (isInterruption(entry)) return [{ type: 'interrupted', ...recordedAt(entry), ...ofTurn }];
  if (isPrompt(entry)) return [{ type: 'recorded', anchor: { prompt: entry.promptId } }];
  if (entry.type === 'assistant') return eventsOfTheAgent(entry, ofTurn);
  const results = resultsOf(entry);
  if (results.length > 0) return results.map(({ ref }) => anchored({ result: ref }));
  if (entry.type === 'system' && entry.subtype === 'stop_hook_summary') return [TURN_END];
  if (isCompactBoundary(entry)) return [anchored({ compaction: true })];
  const notified = notificationOf(entry);
  if (notified !== undefined) return [anchored({ notification: notified.id })];
  const commandEntry = commandEntryOf(entry);
  if (commandEntry !== undefined) {
    return [{ type: 'command-done', entry: commandEntry, ...recordedAt(entry) }];
  }
  return [];
}

/** The record reached an entry a fact names. */
function anchored(anchor: Extract<DriverEvent, { type: 'recorded' }>['anchor']): DriverEvent {
  return { type: 'recorded', anchor };
}

/**
 * Notes the turn a user entry names, and gives the turn the entry is in:
 * read late, an entry may be of a turn before the one open.
 */
export function turnRead(
  entry: Record<string, unknown>,
  reading: TranscriptReading,
): { turn?: string } {
  if (entry.type === 'user' && isText(entry.promptId)) reading.turn = entry.promptId;
  return reading.turn === undefined ? {} : { turn: reading.turn };
}

/** The record reached a turn's end. */
const TURN_END: DriverEvent = { type: 'recorded', anchor: { turnEnd: true } };

/**
 * The events of an entry of the agent's own: each text it wrote, as far as
 * written (an interruption may have cut it), and each call it made, in the
 * entry's order. An API error's entry is the failed turn's end: its text is
 * the error's, not the agent's.
 */
function eventsOfTheAgent(
  entry: Record<string, unknown>,
  ofTurn: { turn?: string },
): DriverEvent[] {
  if (entry.isApiErrorMessage === true) return [TURN_END];
  return blocksOf(entry).flatMap((block): DriverEvent[] => {
    const text = textOf(block, entry, ofTurn);
    if (text !== undefined) return [text];
    if (block.type === 'tool_use' && isText(block.id)) return [anchored({ call: block.id })];
    return [];
  });
}

/** A text block of the agent's, as the event that tells it; `undefined` for any other block. */
export function textOf(
  block: Record<string, unknown>,
  entry: Record<string, unknown>,
  ofTurn: { turn?: string },
): Extract<DriverEvent, { type: 'message' }> | undefined {
  if (block.type !== 'text' || !isText(block.text)) return undefined;
  const { at } = recordedAt(entry);
  return {
    type: 'message',
    text: block.text,
    ...(at === undefined ? {} : { recordedAt: at }),
    ...ofTurn,
  };
}

/** The blocks of an entry's message, when its content is a list of them. */
export function blocksOf(entry: Record<string, unknown>): Record<string, unknown>[] {
  if (!isRecord(entry.message) || !Array.isArray(entry.message.content)) return [];
  return entry.message.content.filter(isRecord);
}

/** The results of calls a `user` entry holds: each call's id and its block. */
export function resultsOf(
  entry: Record<string, unknown>,
): { readonly ref: string; readonly block: Record<string, unknown> }[] {
  return blocksOf(entry).flatMap((block) =>
    block.type === 'tool_result' && isText(block.tool_use_id)
      ? [{ ref: block.tool_use_id, block }]
      : [],
  );
}

/** Tells a compaction's boundary: what the agent records once it compacted. */
export function isCompactBoundary(entry: Record<string, unknown>): boolean {
  return entry.type === 'system' && entry.subtype === 'compact_boundary';
}

/**
 * The task a background task's notification names, as the agent queues it
 * (its `enqueue`, written before the prompt it becomes); `undefined` for
 * any other entry.
 */
export function notificationOf(entry: Record<string, unknown>): ReturnType<typeof notifiedTask> {
  if (entry.type !== 'queue-operation' || entry.operation !== 'enqueue') return undefined;
  return notifiedTask(entry.content);
}

/** When the agent recorded an entry, when the entry says: an `at` to spread into its event. */
export function recordedAt(entry: unknown): { at?: string } {
  const { timestamp } = entry as { readonly timestamp?: unknown };
  const at = typeof timestamp === 'string' ? Date.parse(timestamp) : Number.NaN;
  return Number.isNaN(at) ? {} : { at: new Date(at).toISOString() };
}

/** Tells a prompt's entry: a person's, the launch's or a notification's, which names its turn. */
export function isPrompt(
  entry: Record<string, unknown>,
): entry is Record<string, unknown> & { readonly promptId: string } {
  return entry.type === 'user' && entry.promptSource !== undefined && isText(entry.promptId);
}

function parsed(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/**
 * Tells an interruption marker by the entry's own fields: a `user` entry
 * the agent's harness wrote (`rowSource: "harness"`), not a person's prompt
 * (no `promptSource`), not a meta row (the caveat of a local command is
 * one), whose content is a list of text blocks only. Whatever the text says.
 *
 * @param entry - An entry of a transcript, parsed.
 * @returns `true` when its fields are a marker's.
 */
export function interruptedByFields(entry: unknown): boolean {
  if (!isRecord(entry) || entry.type !== 'user' || entry.promptSource !== undefined) return false;
  if (entry.rowSource !== 'harness' || entry.isMeta === true || !isRecord(entry.message)) {
    return false;
  }
  const { content } = entry.message;
  return (
    Array.isArray(content) &&
    content.length > 0 &&
    content.every((block) => isRecord(block) && block.type === 'text')
  );
}

/**
 * Tells an interruption marker by its words: a `user` entry that is no
 * person's prompt, whose list content has a text block that starts as the
 * agent's markers do (so a new ending of the marker reads too).
 *
 * @param entry - An entry of a transcript, parsed.
 * @returns `true` when a text of its content opens as a marker.
 */
export function interruptedByWords(entry: unknown): boolean {
  if (!isRecord(entry) || entry.type !== 'user' || entry.promptSource !== undefined) return false;
  if (!isRecord(entry.message)) return false;
  const { content } = entry.message;
  return (
    Array.isArray(content) &&
    content.some((block) => isRecord(block) && block.type === 'text' && isOpening(block.text, stem))
  );
}

/**
 * Tells an interruption marker, which no hook reports: either its fields
 * or its words say it, each enough alone, so that a reworded marker or a
 * changed field still reads. A person's prompt, whatever it says, never is.
 *
 * @param entry - An entry of a transcript, parsed.
 * @returns `true` when it marks a turn the person interrupted.
 */
export function isInterruption(entry: unknown): boolean {
  return interruptedByFields(entry) || interruptedByWords(entry);
}

/**
 * Tells which of the entries Claude Code writes once a local command has
 * run this one is, by its fields or by its words, either enough: the
 * caveat that opens its record, or its output, its error, or the entry of
 * an unknown command (the results). A person's prompt (`promptSource`) is
 * none, nor is the row that names the command (it can be written before
 * the caveat, and the command has not ended then), nor a compaction's
 * summary.
 *
 * @param entry - An entry of a transcript, parsed.
 * @returns Which, or `undefined` for an entry that records no local command's end.
 */
export function commandEntryOf(entry: unknown): CommandEntry | undefined {
  if (!isRecord(entry) || entry.promptSource !== undefined) return undefined;
  if (isCaveat(entry)) return 'caveat';
  return isResult(entry) ? 'result' : undefined;
}

/** The text an entry holds as a string: a `user` entry's content, a `system` entry's. */
function stringContentOf(entry: Record<string, unknown>): string | undefined {
  const content =
    entry.type === 'system'
      ? entry.content
      : isRecord(entry.message)
        ? entry.message.content
        : undefined;
  return typeof content === 'string' ? content : undefined;
}

/** Whether the entry is a command's own, by the kind of rows the agent writes for one: a `user` entry, or a `system` entry of a local command. */
function isCommandRow(entry: Record<string, unknown>): boolean {
  return entry.type === 'user' || (entry.type === 'system' && entry.subtype === 'local_command');
}

function isCaveat(entry: Record<string, unknown>): boolean {
  const content = stringContentOf(entry);
  if (content === undefined) return false;
  const byFields = entry.type === 'user' && entry.rowSource === 'harness' && entry.isMeta === true;
  return byFields || (isCommandRow(entry) && isOpening(content, caveat));
}

function isResult(entry: Record<string, unknown>): boolean {
  const content = stringContentOf(entry);
  if (entry.type === 'system' && entry.subtype === 'informational')
    return isOpening(content, unknown);
  return isResultByFields(entry, content) || (isCommandRow(entry) && isResultByWords(content));
}

/**
 * The output rows by their fields: a `system` `local_command` row, or a
 * `user` row of the local kind that is neither a meta row nor a
 * compaction's summary. The row that names the command is neither: the
 * agent can write it before the caveat, when the command has not ended.
 */
function isResultByFields(entry: Record<string, unknown>, content: string | undefined): boolean {
  if (isOpening(content, name)) return false;
  if (entry.type === 'system') return entry.subtype === 'local_command';
  return (
    entry.type === 'user' &&
    entry.rowSource === 'local' &&
    entry.isMeta !== true &&
    entry.isCompactSummary !== true &&
    content !== undefined
  );
}

function isResultByWords(content: string | undefined): boolean {
  return [stdout, stderr].some((tag) => isOpening(content, tag));
}

/** Tells a text that opens with some words. */
function isOpening(text: unknown, words: string): boolean {
  return typeof text === 'string' && text.startsWith(words);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}
