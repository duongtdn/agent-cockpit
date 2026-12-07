import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  followTranscript,
  TRANSCRIPT_POLL_MS,
  type TranscriptWatch,
} from '../../src/claude-code/transcript-watch.ts';
import type { DriverEvent } from '../../src/server/driver.ts';
import { eventually } from '../support/eventually.ts';

const CONVERSATION = '6f1c2f0e-3b1a-4c66-9d57-0a4b8a3e5c11';
/** The work folder, whose project folder holds the conversation. */
const DIRECTORY = '/work/chapter-1';
const PROMPT = { type: 'user', message: { role: 'user', content: 'Explain a.ts' } };
const RECORDED_AT = '2026-11-27T10:00:00.000Z';
const MARKER = {
  type: 'user',
  timestamp: RECORDED_AT,
  message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] },
};
const INTERRUPTED = { type: 'interrupted', at: RECORDED_AT };

/** The bytes an entry takes in the file, its newline included. */
const bytesOf = (entry: unknown) => Buffer.byteLength(`${JSON.stringify(entry)}\n`);

/** The interruption of the marker written at an offset of the file: its entry's span. */
const interruptedAt = (from: number) => ({
  ...INTERRUPTED,
  span: { conversation: CONVERSATION, from, to: from + bytesOf(MARKER) },
});

/** Where the watch began reading the record. */
const begunAt = (from: number) => ({ type: 'record-begun', conversation: CONVERSATION, from });

let configFolder: string;
let transcript: string;
let reported: DriverEvent[];
let watch: TranscriptWatch | undefined;

beforeEach(() => {
  configFolder = mkdtempSync(join(tmpdir(), 'cockpit-transcript-'));
  transcript = join(configFolder, 'projects', '-work-chapter-1', `${CONVERSATION}.jsonl`);
  reported = [];
});

afterEach(async () => {
  await watch?.stop();
  watch = undefined;
  rmSync(configFolder, { recursive: true, force: true });
});

function followInto(into: DriverEvent[], isNew = false): TranscriptWatch {
  return followTranscript(
    { configFolder, conversationId: CONVERSATION, directory: DIRECTORY, isNew },
    (events) => into.push(...events),
  );
}

/** Follows the conversation: one the agent kept, or, `new`, one known to be new. */
async function follow(conversation: 'kept' | 'new' = 'kept'): Promise<void> {
  watch = followInto(reported, conversation === 'new');
  await watch.begun;
}

/** Appends entries to the transcript, and gives the offset each was written at. */
function write(...entries: unknown[]): number[] {
  mkdirSync(join(configFolder, 'projects', '-work-chapter-1'), { recursive: true });
  let from = existsSync(transcript) ? statSync(transcript).size : 0;
  const offsets = entries.map((entry) => {
    const at = from;
    from += bytesOf(entry);
    return at;
  });
  appendFileSync(transcript, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
  return offsets;
}

/** Waits until the watch has read the transcript as it is now: a marker written after it is reported. */
async function readUpToNow(): Promise<void> {
  write(MARKER);
  await eventually(() => expect(reported.at(-1)?.type).toBe('interrupted'));
  reported.length = 0;
}

describe("the Claude Code driver's watch of a transcript", () => {
  it('reports an interruption marker written into a transcript that appears after the watch began', async () => {
    await follow();

    const [, marker] = write(PROMPT, MARKER);

    await eventually(() => expect(reported).toEqual([begunAt(0), interruptedAt(marker as number)]));
  });

  it('reports each marker written while it watches, and nothing for the other entries', async () => {
    write(PROMPT);
    await follow();
    await readUpToNow();

    const [, first] = write(
      { type: 'assistant', message: { role: 'assistant', content: [] } },
      MARKER,
      PROMPT,
    );
    const [second] = write(MARKER);

    await eventually(() =>
      expect(reported).toEqual([interruptedAt(first as number), interruptedAt(second as number)]),
    );
  });

  it('never reports what the transcript held before the watch began: a resumed conversation', async () => {
    write(PROMPT, MARKER);
    const size = statSync(transcript).size;
    await follow();

    write(MARKER);
    await eventually(() => expect(reported).toEqual([begunAt(size), interruptedAt(size)]));
  });

  it("reports what a conversation known to be new held before the watch began: a `/clear` launch's entries, written before the following began", async () => {
    const caveat = {
      type: 'user',
      timestamp: RECORDED_AT,
      message: { role: 'user', content: '<local-command-caveat>Run here.</local-command-caveat>' },
    };
    const output = {
      type: 'system',
      subtype: 'local_command',
      timestamp: RECORDED_AT,
      content: '<local-command-stdout></local-command-stdout>',
    };
    write(
      caveat,
      { type: 'user', message: { role: 'user', content: '<command-name>/clear</command-name>' } },
      output,
    );

    await follow('new');

    const lines = [
      caveat,
      { type: 'user', message: { role: 'user', content: '<command-name>/clear</command-name>' } },
      output,
    ];
    const span = (index: number) => {
      const from = lines.slice(0, index).reduce((sum, entry) => sum + bytesOf(entry), 0);
      return { conversation: CONVERSATION, from, to: from + bytesOf(lines[index]) };
    };
    await eventually(() =>
      expect(reported).toEqual([
        begunAt(0),
        { type: 'command-done', entry: 'caveat', at: RECORDED_AT, span: span(0) },
        { type: 'command-done', entry: 'result', at: RECORDED_AT, span: span(2) },
      ]),
    );
  });

  it('reads a conversation known to be new from its start once it appears', async () => {
    await follow('new');

    const [, marker] = write(PROMPT, MARKER);

    await eventually(() => expect(reported).toEqual([begunAt(0), interruptedAt(marker as number)]));
  });

  it('reads the transcript a last time as it stops: what was written before the stop is reported before the stop resolves', async () => {
    await follow();
    write(PROMPT);
    await readUpToNow();

    const [marker] = write(MARKER);
    await watch?.stop();

    expect(reported).toEqual([interruptedAt(marker as number)]);
  });

  it('reports nothing once stopped', async () => {
    await follow();
    write(PROMPT);
    await readUpToNow();
    // A watch that goes on: once it read the marker, the stopped one has had its rounds too.
    const control: DriverEvent[] = [];
    const going = followInto(control);
    await going.begun;

    const size = statSync(transcript).size;

    await watch?.stop();
    write(MARKER);
    await eventually(() => expect(control).toEqual([begunAt(size), interruptedAt(size)]));
    await going.stop();

    expect(reported).toEqual([]);
  });

  it('reads a transcript that shrank again from its start: the agent wrote it anew', async () => {
    write(PROMPT, PROMPT, PROMPT);
    await follow();
    await readUpToNow();

    writeFileSync(transcript, `${JSON.stringify(MARKER)}\n`);

    // Begun once: the record written anew is read from its start, its spans with it.
    await eventually(() => expect(reported).toEqual([interruptedAt(0)]));
  });

  it("tells where its reading began before anything else, in bytes: a resumed conversation's size, non-ASCII text in it", async () => {
    const wide = { type: 'user', message: { role: 'user', content: 'Explain é — ü' } };
    write(wide, PROMPT, wide);
    const size = statSync(transcript).size;

    await follow();

    await eventually(() => expect(reported).toEqual([begunAt(size)]));
    expect(size).toBeGreaterThan(
      JSON.stringify(wide).length * 2 + JSON.stringify(PROMPT).length + 3,
    );
  });

  it('gives an entry appended in two writes the span of its whole line', async () => {
    await follow('new');
    const [prompt] = write(PROMPT);
    const line = `${JSON.stringify(MARKER)}\n`;
    appendFileSync(transcript, line.slice(0, 20));
    await new Promise((resolve) => setTimeout(resolve, TRANSCRIPT_POLL_MS * 2));
    appendFileSync(transcript, line.slice(20));

    const from = (prompt as number) + bytesOf(PROMPT);
    await eventually(() => expect(reported).toEqual([begunAt(0), interruptedAt(from)]));
  });

  it.each([
    ['a conversation kept', false],
    ['a conversation known to be new', true],
  ])(
    'begins where it is told to, whatever the record holds, in %s: where a reading of where the agent stands stopped',
    async (_, isNew) => {
      const [, , from] = write(MARKER, PROMPT, MARKER) as [number, number, number];
      watch = followTranscript(
        { configFolder, conversationId: CONVERSATION, directory: DIRECTORY, isNew, from },
        (events) => reported.push(...events),
      );
      await watch.begun;

      await eventually(() => expect(reported).toEqual([begunAt(from), interruptedAt(from)]));
      const [appended] = write(MARKER) as [number];

      await eventually(() =>
        expect(reported).toEqual([begunAt(from), interruptedAt(from), interruptedAt(appended)]),
      );
    },
  );
});
