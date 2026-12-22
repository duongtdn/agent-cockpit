import { open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type {
  DriverEvent,
  RecordEntry,
  RecordReading,
  RecordReadOptions,
} from '../server/driver.js';
import { WORDING } from './agent-wording.js';
import { beganByTheAgent, taskStartedBy } from './background-tasks.js';
import { findTranscript, type TranscriptLookup } from './conversations.js';
import { turnErrorKind } from './hook-payloads.js';
import { toolSummary } from './tool-summary.js';
import {
  blocksOf,
  createTranscriptReading,
  isCompactBoundary,
  isInterruption,
  isPrompt,
  isRecord,
  isText,
  linesIn,
  notificationOf,
  recordedAt,
  resultsOf,
  type TranscriptLine,
  type TranscriptReading,
  textOf,
  turnRead,
} from './transcript-watch.js';

/** What a reading of the record for history tells, beside the entries' own rules. */
export interface HistoryReadingOptions {
  /** A background task's own record: its texts with no turn, its calls, its channel's calls. */
  readonly task?: boolean;
  /** The app's channel as the cockpit declares it: its MCP server's name and the names of its tools. */
  readonly channel?: { readonly server: string; readonly messages: readonly string[] };
}

/** The facts a task's own record tells: no prompt, no turn, no task of its own. */
const OF_A_TASK: ReadonlySet<DriverEvent['type']> = new Set([
  'message',
  'call-started',
  'call-ended',
  'channel-called',
]);

/** The triggers of a compaction the agent names. */
const TRIGGERS: readonly unknown[] = ['manual', 'auto'];

/**
 * Reads the entries in what was written into a transcript, for history:
 * each whole line that is JSON, with its bytes, its time (its own, or the
 * last one read before it) and the facts it tells, by the same rules as the
 * live reading for the record's own (texts, interruptions) and, in place of
 * the entries the hooks' facts wait on, the facts the hooks tell live: a
 * prompt taken, a call started and ended, a task started and finished, a
 * turn's end or failure, a compaction done.
 *
 * @param unread - What was written and not read yet, from the reading's offset.
 * @param reading - The reading of the same transcript. Updated as the entries are read.
 * @param options - A task's record; the app's channel.
 * @returns The entries of its whole lines, in order, and what follows the last.
 */
export function historyEntriesIn(
  unread: Buffer,
  reading: TranscriptReading,
  options: HistoryReadingOptions = {},
): { entries: RecordEntry[]; rest: Buffer } {
  const { lines, rest } = linesIn(unread, reading);
  const entries = lines.flatMap((line) => historyEntryOf(line, reading, options) ?? []);
  return { entries, rest };
}

/**
 * Reads one whole line of a transcript for history: its bytes, its time
 * (its own, or the last one read before it) and the facts it tells, as
 * {@link historyEntriesIn} reads each.
 *
 * @param line - The line, as {@link linesIn} cut it.
 * @param reading - The reading of the same transcript. Updated as the entry is read.
 * @param options - A task's record; the app's channel.
 * @returns The entry; `undefined` for a line that is no JSON object.
 */
export function historyEntryOf(
  { entry, span }: TranscriptLine,
  reading: TranscriptReading,
  options: HistoryReadingOptions = {},
): RecordEntry | undefined {
  if (!isRecord(entry)) return undefined;
  const { at: own } = recordedAt(entry);
  if (own !== undefined) reading.lastAt = own;
  const facts = factsOf(entry, reading, options);
  const at = reading.lastAt === undefined ? {} : { at: reading.lastAt };
  return { from: span.from, to: span.to, ...at, facts };
}

function factsOf(
  entry: Record<string, unknown>,
  reading: TranscriptReading,
  options: HistoryReadingOptions,
): DriverEvent[] {
  const ofTurn = turnRead(entry, reading);
  if (options.task === true) {
    return factsOfEntry(entry, reading, {}, options).filter((fact) => OF_A_TASK.has(fact.type));
  }
  return factsOfEntry(entry, reading, ofTurn, options);
}

function factsOfEntry(
  entry: Record<string, unknown>,
  reading: TranscriptReading,
  ofTurn: { turn?: string },
  options: HistoryReadingOptions,
): DriverEvent[] {
  if (isInterruption(entry)) return [{ type: 'interrupted', ...recordedAt(entry), ...ofTurn }];
  if (isPrompt(entry)) return [promptTaken(entry)];
  if (entry.type === 'assistant') return factsOfTheAgent(entry, reading, ofTurn, options);
  const results = resultsOf(entry);
  if (results.length > 0)
    return results.flatMap(({ ref, block }) => ended(ref, block, entry, reading));
  if (entry.type === 'system' && entry.subtype === 'stop_hook_summary')
    return [{ type: 'turn-ended' }];
  if (isCompactBoundary(entry)) return compacted(entry);
  const notified = notificationOf(entry);
  if (notified !== undefined) return [{ type: 'task-finished', ...notified }];
  return [];
}

/** A prompt taken, as `UserPromptSubmit` tells it: its text, its turn, and whether the agent began it. */
function promptTaken(entry: Record<string, unknown> & { readonly promptId: string }): DriverEvent {
  const prompt = promptText(entry);
  if (beganByTheAgent(entry, prompt)) {
    return { type: 'prompt-taken', turn: entry.promptId, byAgent: true };
  }
  return {
    type: 'prompt-taken',
    ...(prompt === undefined ? {} : { prompt }),
    turn: entry.promptId,
  };
}

/** A prompt's text: a string, or its text blocks joined by a newline; trimmed, as the hook gives it. */
function promptText(entry: Record<string, unknown>): string | undefined {
  if (!isRecord(entry.message)) return undefined;
  const text = joinedText(entry.message.content);
  return text?.trim();
}

/** A content's text: a string, or its text blocks joined by a newline. */
function joinedText(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  return content
    .filter((block) => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
    .map((block) => (block as { text: string }).text)
    .join('\n');
}

/**
 * The facts of an entry of the agent's own: each text, each call started
 * (with the channel's call it is, when it is one), in the entry's order; an
 * API error's entry the failed turn, with its error's kind and text.
 */
function factsOfTheAgent(
  entry: Record<string, unknown>,
  reading: TranscriptReading,
  ofTurn: { turn?: string },
  options: HistoryReadingOptions,
): DriverEvent[] {
  if (entry.isApiErrorMessage === true) {
    const message = isRecord(entry.message) ? (joinedText(entry.message.content) ?? '') : '';
    return [{ type: 'turn-failed', error: { kind: turnErrorKind(entry.error), message } }];
  }
  return blocksOf(entry).flatMap((block): DriverEvent[] => {
    const text = textOf(block, entry, ofTurn);
    if (text !== undefined) return [text];
    if (block.type !== 'tool_use' || !isText(block.id)) return [];
    const tool = isText(block.name) ? block.name : '';
    const input = isRecord(block.input) ? block.input : {};
    reading.calls.set(block.id, { tool, input });
    const started: DriverEvent = {
      type: 'call-started',
      ref: block.id,
      tool,
      summary: toolSummary(tool, input),
    };
    const message = channelMessage(tool, options);
    return message === undefined
      ? [started]
      : [started, { type: 'channel-called', ref: block.id, message, input: block.input }];
  });
}

/** The channel's message a tool is, as the cockpit declares the channel; `undefined` for any other tool. */
function channelMessage(tool: string, { channel }: HistoryReadingOptions): string | undefined {
  if (channel === undefined) return undefined;
  const prefix = `mcp__${channel.server}__`;
  if (!tool.startsWith(prefix)) return undefined;
  const message = tool.slice(prefix.length);
  return channel.messages.includes(message) ? message : undefined;
}

/**
 * A call's end, from its result: run, or failed with the result's text;
 * the background task it started first, when its response names one.
 */
function ended(
  ref: string,
  block: Record<string, unknown>,
  entry: Record<string, unknown>,
  reading: TranscriptReading,
): DriverEvent[] {
  const call = reading.calls.get(ref);
  const task =
    call === undefined ? undefined : taskStartedBy(call.tool, call.input, entry.toolUseResult);
  const failed = block.is_error === true;
  const error = failed ? errorOf(joinedText(block.content), entry.toolUseResult) : undefined;
  return [
    ...(task === undefined ? [] : [{ type: 'task-started', task, ref } as const]),
    {
      type: 'call-ended',
      ref,
      outcome: failed ? 'failed' : 'done',
      ...(error === undefined ? {} : { error }),
    },
  ];
}

/**
 * A failed call's error, as its hook tells it: the result's text, but for
 * the advice the agent adds to the model's copy after the error it was
 * given (a tool's schema, after an input it refused), which the result's
 * own `Error: …` does not hold.
 */
function errorOf(text: string | undefined, result: unknown): string | undefined {
  const { prefix } = WORDING.errorPrefix.words;
  if (typeof result !== 'string' || !result.startsWith(prefix)) return text;
  const given = result.slice(prefix.length);
  return given !== '' && text?.startsWith(`${given}\n\n`) === true ? given : text;
}

/** A compaction done, by the trigger its boundary names; none for a trigger the agent does not name. */
function compacted(entry: Record<string, unknown>): DriverEvent[] {
  const trigger = isRecord(entry.compactMetadata) ? entry.compactMetadata.trigger : undefined;
  return TRIGGERS.includes(trigger)
    ? [{ type: 'compaction-ended', done: { trigger: trigger as 'manual' | 'auto' } }]
    : [];
}

/** How much of a record one read takes: the server is given way to between two. */
const CHUNK_BYTES = 65_536;

/**
 * Reads the agent's record of a conversation, or of a background task's own
 * (`<project>/<conversation>/subagents/agent-<task>.jsonl`, beside the
 * conversation's), for history: found as a resume finds the conversation.
 * Read a chunk at a time, the event loop free between two, up to what the
 * file holds when the reading gets there, whole lines only.
 *
 * @param lookup - The conversation, and where to look.
 * @param options - A task's record in place of the conversation's; the app's channel.
 * @returns The reading; `undefined` when the agent keeps no such record.
 * @throws The file system's error, when the record exists but cannot be read.
 */
export async function readRecord(
  lookup: TranscriptLookup,
  options: RecordReadOptions = {},
): Promise<RecordReading | undefined> {
  const transcript = await findTranscript(lookup);
  if (transcript === undefined) return undefined;
  const path =
    options.task === undefined
      ? transcript
      : join(
          dirname(transcript),
          lookup.conversationId,
          'subagents',
          `agent-${options.task}.jsonl`,
        );
  const first = await firstChunkOf(path);
  if (first === undefined) return undefined;
  const reading = createTranscriptReading(lookup.conversationId);
  const readingOptions: HistoryReadingOptions = {
    ...(options.task === undefined ? {} : { task: true }),
    ...(options.channel === undefined ? {} : { channel: options.channel }),
  };
  return {
    async *[Symbol.asyncIterator]() {
      let unread: Buffer = Buffer.alloc(0);
      for await (const chunk of chunksFrom(path, first)) {
        const read = historyEntriesIn(Buffer.concat([unread, chunk]), reading, readingOptions);
        unread = read.rest;
        yield* read.entries;
      }
    },
  };
}

/**
 * Reads the first chunk of a record: what tells whether the agent keeps it.
 *
 * @param path - The record's file.
 * @returns Its first bytes, a chunk at most; `undefined` when there is no such file.
 * @throws The file system's error, when the file exists but cannot be read.
 */
export async function firstChunkOf(path: string): Promise<Buffer | undefined> {
  return chunkAt(path, 0).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
}

/**
 * Reads a record a chunk at a time from its start, the event loop free
 * between two, up to what the file holds when the reading gets there.
 *
 * @param path - The record's file.
 * @param first - Its first chunk, as {@link firstChunkOf} read it.
 * @returns Its chunks, in order; the last ends wherever the file did, a line cut or not.
 * @throws The file system's error, when the file can no longer be read.
 */
export async function* chunksFrom(path: string, first: Buffer): AsyncGenerator<Buffer> {
  let chunk = first;
  let position = 0;
  while (chunk.length > 0) {
    yield chunk;
    position += chunk.length;
    await new Promise((resolve) => setImmediate(resolve));
    chunk = await chunkAt(path, position);
  }
}

/** The bytes of a file from a position, a chunk at most; none at its end. */
async function chunkAt(path: string, position: number): Promise<Buffer> {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(CHUNK_BYTES);
    const { bytesRead } = await file.read(buffer, 0, CHUNK_BYTES, position);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}
