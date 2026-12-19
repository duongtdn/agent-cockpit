import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { historyEntriesIn } from '../../src/claude-code/record-reading.ts';
import {
  commandEntryOf,
  createTranscriptReading,
  eventsIn,
  interruptedByFields,
  interruptedByWords,
  isInterruption,
} from '../../src/claude-code/transcript-watch.ts';
import type { DriverEvent, RecordSpan } from '../../src/server/driver.ts';
import { courseAfter, type SessionCourse } from '../../src/server/sessions/session-states.ts';

/** The conversation the tests' transcripts are read as. */
const C = 'c1';

/** Reads what was written into a transcript of {@link C}, from its start or from a reading kept. */
function read(unread: Buffer, reading = createTranscriptReading(C)) {
  return eventsIn(unread, reading);
}

/** The span of a buffer's line of this index (counted from 0): its bytes, the newline included. */
function line(written: Buffer, index: number): RecordSpan {
  let from = 0;
  for (let at = 0; at < index; at += 1) from = written.indexOf(0x0a, from) + 1;
  return { conversation: C, from, to: written.indexOf(0x0a, from) + 1 };
}

/** An entry as Claude Code writes one of its own into a conversation: a `user` message of text blocks. */
function userBlocks(text: string): object {
  return {
    type: 'user',
    sessionId: '6f1c2f0e-3b1a-4c66-9d57-0a4b8a3e5c11',
    timestamp: '2026-11-26T10:00:00.000Z',
    message: { role: 'user', content: [{ type: 'text', text }] },
  };
}

describe("the transcript's interruption markers", () => {
  it.each([
    ['while the agent writes', '[Request interrupted by user]'],
    ['while a tool call is open', '[Request interrupted by user for tool use]'],
  ])('tells the marker of a turn interrupted %s', (_, marker) => {
    expect(isInterruption(userBlocks(marker))).toBe(true);
  });

  it.each([
    [
      'a prompt that reads as a marker: typed, its content a text',
      {
        type: 'user',
        message: { role: 'user', content: '[Request interrupted by user]' },
      },
    ],
    [
      'an answer of the agent',
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: '[Request interrupted by user]' }],
        },
      },
    ],
    ['another text of the agent’s own', userBlocks('[This turn ended before it finished.]')],
    [
      'a tool result',
      {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }],
        },
      },
    ],
    ['an entry with no message', { type: 'system', subtype: 'turn_duration' }],
    ['what is no entry', 'user'],
    ['nothing', null],
  ])('tells no interruption in %s', (_, entry) => {
    expect(isInterruption(entry)).toBe(false);
  });
});

describe('the events in what a transcript was written with', () => {
  const marker = JSON.stringify(userBlocks('[Request interrupted by user]'));
  const prompt = JSON.stringify({ type: 'user', message: { role: 'user', content: 'Go é' } });

  const interrupted = { type: 'interrupted', at: '2026-11-26T10:00:00.000Z' };
  const spanned = (from: number, to: number) => ({
    ...interrupted,
    span: { conversation: C, from, to },
  });

  it('reads whole lines, and keeps a line not yet whole for later, its span once whole', () => {
    const written = Buffer.from(`${prompt}\n${marker}\n${marker.slice(0, 20)}`);
    const reading = createTranscriptReading(C);
    const { events, rest } = read(written, reading);

    expect(events).toEqual([{ ...interrupted, span: line(written, 1) }]);
    expect(rest.toString()).toBe(marker.slice(0, 20));
    const second = line(written, 1).to;
    expect(
      read(Buffer.concat([rest, Buffer.from(`${marker.slice(20)}\n`)]), reading).events,
    ).toEqual([spanned(second, second + Buffer.byteLength(`${marker}\n`))]);
  });

  it('tells when the agent recorded an interruption, as its entry says', () => {
    const untimed = JSON.stringify({ ...JSON.parse(marker), timestamp: undefined });
    const unreadable = JSON.stringify({ ...JSON.parse(marker), timestamp: 'soon' });

    const written = Buffer.from(`${marker}\n${untimed}\n${unreadable}\n`);
    expect(read(written).events).toEqual([
      { ...interrupted, span: line(written, 0) },
      { type: 'interrupted', span: line(written, 1) },
      { type: 'interrupted', span: line(written, 2) },
    ]);
  });

  it('keeps a character cut between two writes whole', () => {
    const bytes = Buffer.from(`${prompt}\n`);
    const cut = bytes.indexOf(Buffer.from('é')) + 1;

    const reading = createTranscriptReading(C);
    const first = read(bytes.subarray(0, cut), reading);
    const second = read(Buffer.concat([first.rest, bytes.subarray(cut)]), reading);

    expect(first.rest).toEqual(bytes.subarray(0, cut));
    expect(second).toEqual({ events: [], rest: Buffer.alloc(0) });
  });

  it('skips a line that is no JSON, and blank lines', () => {
    const written = Buffer.from(`not json\n\n${marker}\n`);
    expect(read(written).events).toEqual([{ ...interrupted, span: line(written, 2) }]);
  });
});

/**
 * Transcripts of Claude Code 2.1.332 against the scripted API, the agent's
 * bookkeeping of its requests left out: local commands given as the launch
 * prompt (`launch-`: `/clear`'s is its new conversation), and a `/compact`
 * typed after a turn that completes, fails on an API error, or is
 * interrupted by an Esc (`compact-`).
 */
const TRANSCRIPTS = fileURLToPath(new URL('../fixtures/transcripts/', import.meta.url));

function transcript(name: string): Buffer {
  return readFileSync(`${TRANSCRIPTS}${name}.jsonl`);
}

describe('the end of a command of the agent’s own, in a transcript', () => {
  /** What the turn before a `/compact` tells: its prompt's entry, its text, its end's entry. */
  const TURN_BEFORE = ['recorded', 'message', 'recorded'];

  it.each([
    // The command's output; `/context` writes no caveat.
    ['launch-context', [], ['result']],
    // The caveat, then the output.
    ['launch-clear', [], ['caveat', 'result']],
    ['launch-compact', [], ['caveat', 'result']],
    // The unknown command's own entry.
    ['launch-nosuchcommand', [], ['result']],
    // The compaction's boundary, the entry its end waits on, then its record.
    ['compact-completes', [...TURN_BEFORE, 'recorded'], ['caveat', 'result']],
    ['compact-fails', TURN_BEFORE, ['caveat', 'result']],
    // The caveat alone: no command name, no output.
    ['compact-interrupted', TURN_BEFORE, ['caveat']],
  ])(
    'is read in %s, each entry told as the caveat or the result, after the turn before it',
    (name, before, entries) => {
      const { events } = read(transcript(name));

      expect(events.map((event) => event.type)).toEqual([
        ...before,
        ...entries.map(() => 'command-done'),
      ]);
      expect(
        events.flatMap((event) => (event.type === 'command-done' ? [event.entry] : [])),
      ).toEqual(entries);
    },
  );

  it('tells when the agent recorded each entry, as the entry says', () => {
    const written = transcript('compact-interrupted');
    const { events } = read(written);

    const turn = '29388b6e-53da-4269-94a9-1ebca27a3256';
    expect(events).toEqual([
      { type: 'recorded', anchor: { prompt: turn }, span: line(written, 4) },
      {
        type: 'message',
        text: 'Something to compact.',
        recordedAt: '2026-11-27T03:48:36.804Z',
        turn,
        span: line(written, 10),
      },
      { type: 'recorded', anchor: { turnEnd: true }, span: line(written, 15) },
      {
        type: 'command-done',
        entry: 'caveat',
        at: '2026-11-27T03:48:38.003Z',
        span: line(written, 18),
      },
    ]);
  });

  it('tells no time for an entry that says none, or none it can read', () => {
    const caveat = (timestamp: unknown) => ({
      type: 'user',
      timestamp,
      message: { role: 'user', content: '<local-command-caveat>Run here.</local-command-caveat>' },
    });
    const lines = [caveat(undefined), caveat('not a time')].map((entry) => JSON.stringify(entry));
    const written = Buffer.from(`${lines.join('\n')}\n`);

    expect(read(written).events).toEqual([
      { type: 'command-done', entry: 'caveat', span: line(written, 0) },
      { type: 'command-done', entry: 'caveat', span: line(written, 1) },
    ]);
  });

  it.each([
    [
      'a prompt the person typed that reads as a command’s output',
      {
        type: 'user',
        promptSource: 'typed',
        message: { role: 'user', content: '<local-command-stdout>ok</local-command-stdout>' },
      },
    ],
    [
      'the command’s name alone',
      {
        type: 'system',
        subtype: 'local_command',
        content: '<command-name>/context</command-name>',
      },
    ],
    [
      'an informational entry of another kind',
      { type: 'system', subtype: 'informational', content: 'Resuming the conversation.' },
    ],
    [
      'an entry that quotes the tag inside, in a text of no command’s',
      { type: 'user', message: { role: 'user', content: 'see <local-command-stdout>' } },
    ],
  ])('is not read in %s', (_, entry) => {
    expect(read(Buffer.from(`${JSON.stringify(entry)}\n`)).events).toEqual([]);
  });

  it('is not read in an answer of the agent’s that opens with the tag: that is its message', () => {
    const answer = {
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: '<local-command-caveat>' }] },
    };

    const written = Buffer.from(`${JSON.stringify(answer)}\n`);
    expect(read(written).events).toEqual([
      { type: 'message', text: '<local-command-caveat>', span: line(written, 0) },
    ]);
  });
});

describe('what a transcript tells of a turn, in the order the agent recorded it', () => {
  /** A kept transcript's entries, parsed. */
  const entries = (name: string) =>
    transcript(name)
      .toString('utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);

  /** Entries written as lines, as the agent writes them. */
  const written = (...each: readonly unknown[]) =>
    Buffer.from(`${each.map((entry) => JSON.stringify(entry)).join('\n')}\n`);

  it('tells the prompt’s entry, the text an interruption cut as far as it was written, when the agent recorded it, then the interruption, each in its turn', () => {
    const [, , cut, marker] = entries('interrupted-mid-stream');
    const message = cut?.message as { content: { text: string }[] };
    const turn = 'ff7bf074-03df-481b-b593-067ed33fd54b';

    const kept = transcript('interrupted-mid-stream');
    expect(read(kept).events).toEqual([
      { type: 'recorded', anchor: { prompt: turn }, span: line(kept, 0) },
      {
        type: 'message',
        text: message.content[0]?.text,
        recordedAt: '2026-12-03T03:50:22.636Z',
        turn,
        span: line(kept, 2),
      },
      { type: 'interrupted', at: marker?.timestamp, turn, span: line(kept, 3) },
    ]);
    expect(message.content[0]?.text).toMatch(
      /^Writing a long answer that will be cut\. .*Writing a long a$/,
    );
  });

  it('tells every text of a turn, and the entries the hooks wait on: the prompt, each call, each result, the end, each with its line’s span', () => {
    const turn = '0209caf1-a1fc-44fd-b536-0dfb03def675';
    const kept = transcript('turn-with-calls');
    // The spans computed from the file's own lines, in bytes: the prompt holds a tab, a text an em dash.
    const lines = kept.toString('utf8').split('\n');
    const offsets = lines.map((_, index) =>
      lines.slice(0, index).reduce((sum, each) => sum + Buffer.byteLength(each) + 1, 0),
    );
    const at = (index: number): RecordSpan => ({
      conversation: C,
      from: offsets[index] as number,
      to: (offsets[index] as number) + Buffer.byteLength(lines[index] as string) + 1,
    });

    expect(read(kept).events).toEqual([
      { type: 'recorded', anchor: { prompt: turn }, span: at(0) },
      {
        type: 'message',
        text: 'First text of the reply.',
        recordedAt: '2026-12-03T05:23:17.640Z',
        turn,
        span: at(1),
      },
      { type: 'recorded', anchor: { call: 'toolu_fake_1_1' }, span: at(2) },
      { type: 'recorded', anchor: { result: 'toolu_fake_1_1' }, span: at(4) },
      {
        type: 'message',
        text: 'Two tools now.',
        recordedAt: '2026-12-03T05:23:17.750Z',
        turn,
        span: at(7),
      },
      { type: 'recorded', anchor: { call: 'toolu_fake_2_1' }, span: at(8) },
      { type: 'recorded', anchor: { call: 'toolu_fake_2_2' }, span: at(9) },
      { type: 'recorded', anchor: { result: 'toolu_fake_2_1' }, span: at(11) },
      { type: 'recorded', anchor: { result: 'toolu_fake_2_2' }, span: at(14) },
      {
        type: 'message',
        text: 'The last text.',
        recordedAt: '2026-12-03T05:23:17.841Z',
        turn,
        span: at(17),
      },
      { type: 'recorded', anchor: { turnEnd: true }, span: at(19) },
    ]);
    expect(at(19)).toEqual(line(kept, 19));
  });

  it('tells a failed turn’s end from the API error’s entry, and its text as no message', () => {
    const kept = transcript('turn-failed');
    expect(read(kept).events).toEqual([
      {
        type: 'recorded',
        anchor: { prompt: '82f2821e-a173-4a05-9b00-893bef56d738' },
        span: line(kept, 0),
      },
      { type: 'recorded', anchor: { turnEnd: true }, span: line(kept, 1) },
    ]);
  });

  it('tells a text in the turn of the last user entry read, and in none before any', () => {
    const [prompt, , , , toolResult] = entries('turn-with-calls');
    const [, firstText] = entries('turn-with-calls');
    const turn = '0209caf1-a1fc-44fd-b536-0dfb03def675';

    const alone = written(firstText);
    const before = read(alone).events;
    expect(before).toEqual([
      {
        type: 'message',
        text: 'First text of the reply.',
        recordedAt: '2026-12-03T05:23:17.640Z',
        span: line(alone, 0),
      },
    ]);
    expect(before[0]).not.toHaveProperty('turn');

    // The tool's result is a user entry of the same turn: a text after it stays in the turn.
    const after = written(prompt, toolResult, firstText);
    expect(read(after).events.slice(2)).toEqual([
      {
        type: 'message',
        text: 'First text of the reply.',
        recordedAt: '2026-12-03T05:23:17.640Z',
        turn,
        span: line(after, 2),
      },
    ]);
  });

  it('keeps the turn across what is read in later rounds', () => {
    const [prompt, firstText] = entries('turn-with-calls');
    const reading = createTranscriptReading(C);
    const first = written(prompt);
    read(first, reading);
    const second = written(firstText);

    expect(read(second, reading).events).toEqual([
      {
        type: 'message',
        text: 'First text of the reply.',
        recordedAt: '2026-12-03T05:23:17.640Z',
        turn: '0209caf1-a1fc-44fd-b536-0dfb03def675',
        span: { conversation: C, from: first.length, to: first.length + second.length },
      },
    ]);
  });

  it('tells the text of an entry that thinks before it writes, and not the thinking (derived: a thinking block added to a kept entry)', () => {
    const [prompt, firstText] = entries('turn-with-calls');
    const message = firstText?.message as { content: unknown[] };
    const thinking = {
      ...firstText,
      message: {
        ...message,
        content: [
          { type: 'thinking', thinking: 'Let me look first.', signature: '' },
          ...message.content,
        ],
      },
    };

    const both = written(prompt, thinking);
    expect(read(both).events.slice(1)).toEqual([
      {
        type: 'message',
        text: 'First text of the reply.',
        recordedAt: '2026-12-03T05:23:17.640Z',
        turn: '0209caf1-a1fc-44fd-b536-0dfb03def675',
        span: line(both, 1),
      },
    ]);
  });

  it('tells no text for an interruption that cut none', () => {
    const [prompt, reminder, , marker] = entries('interrupted-mid-stream');
    const turn = 'ff7bf074-03df-481b-b593-067ed33fd54b';

    const three = written(prompt, reminder, marker);
    expect(read(three).events).toEqual([
      { type: 'recorded', anchor: { prompt: turn }, span: line(three, 0) },
      { type: 'interrupted', at: marker?.timestamp, turn, span: line(three, 2) },
    ]);
  });

  it('gives one span to the facts of one line, and one to a line written in two reads (derived: two text blocks in a kept entry)', () => {
    const [prompt, firstText] = entries('turn-with-calls');
    const message = firstText?.message as { content: unknown[] };
    const two = {
      ...firstText,
      message: { ...message, content: [...message.content, { type: 'text', text: 'And — more.' }] },
    };
    const bytes = written(prompt, two);
    const cut = bytes.indexOf(Buffer.from('—')) + 1;
    const reading = createTranscriptReading(C);

    const events = [...read(bytes.subarray(0, cut), reading).events];
    events.push(
      ...read(
        Buffer.concat([bytes.subarray(bytes.indexOf(0x0a) + 1, cut), bytes.subarray(cut)]),
        reading,
      ).events,
    );

    expect(events.map((event) => ('span' in event ? event.span : undefined))).toEqual([
      line(bytes, 0),
      line(bytes, 1),
      line(bytes, 1),
    ]);
  });

  it('tells the entries the rest of the hooks wait on, in file order: a compaction’s boundary, a task’s notification (not its dequeue)', () => {
    const compacted = read(transcript('compact-completes')).events;
    const task = read(transcript('task-launched')).events;

    expect(
      compacted
        .filter((event) => event.type === 'recorded')
        .map((event) => event.type === 'recorded' && event.anchor),
    ).toEqual([{ prompt: expect.any(String) }, { turnEnd: true }, { compaction: true }]);
    expect(
      task
        .filter((event) => event.type === 'recorded')
        .map((event) => event.type === 'recorded' && event.anchor),
    ).toEqual([
      { prompt: expect.any(String) },
      { call: 'toolu_fake_8_1' },
      { result: 'toolu_fake_8_1' },
      { turnEnd: true },
      { notification: 'ac1605e45f0155b86' },
      { prompt: expect.any(String) },
      { turnEnd: true },
    ]);
  });
});

describe('the record read for history, by the same entry rules', () => {
  const ownOfTheRecord = (facts: readonly DriverEvent[]) =>
    facts
      .filter((fact) => fact.type === 'message' || fact.type === 'interrupted')
      .map((fact) => {
        const { span: _span, ...rest } = fact as DriverEvent & { span?: unknown };
        return rest;
      });
  const bothReadings = (name: string) => ({
    live: read(transcript(name)).events,
    history: historyEntriesIn(transcript(name), createTranscriptReading(C)).entries.flatMap(
      (entry) => entry.facts,
    ),
  });

  it("gives a failed turn's own texts and interruptions as the live reading does: turn-failed", () => {
    const { live, history } = bothReadings('turn-failed');

    expect(ownOfTheRecord(history)).toEqual(ownOfTheRecord(live));
  });

  it.each([
    'turn-with-calls',
    'interrupted-mid-stream',
    'compact-completes',
    'compact-interrupted',
    'launch-turn',
    'task-launched',
    'shell-task',
  ])("gives the record's own texts and interruptions as the live reading does: %s", (name) => {
    const { live, history } = bothReadings(name);

    expect(ownOfTheRecord(history)).toEqual(ownOfTheRecord(live));
    expect(ownOfTheRecord(live).length).toBeGreaterThan(0);
  });
});

/** A `user` entry as the agent writes its own rows: the fields it gives, and a content. */
function harness(content: unknown, fields: Record<string, unknown> = {}): object {
  return {
    type: 'user',
    timestamp: '2026-11-26T10:00:00.000Z',
    rowSource: 'harness',
    message: { role: 'user', content },
    ...fields,
  };
}

const text = (words: string) => [{ type: 'text', text: words }];

describe('an interruption, by the entry’s fields or by its words', () => {
  it.each([
    ['a text of no known marker', harness(text('[Turn stopped]'))],
    ['the stream cut’s marker', harness(text('[Request interrupted by user]'))],
    ['the tool use marker', harness(text('[Request interrupted by user for tool use]'))],
  ])('tells a marker by its fields alone: %s', (_, entry) => {
    expect(interruptedByFields(entry)).toBe(true);
  });

  it.each([
    ['a typed prompt', harness(text('[Turn stopped]'), { promptSource: 'typed' })],
    ['a meta row', harness(text('[Turn stopped]'), { isMeta: true })],
    ['a row of the local kind', harness(text('[Turn stopped]'), { rowSource: 'local' })],
    ['a row with no source', harness(text('[Turn stopped]'), { rowSource: undefined })],
    ['an empty list', harness([])],
    ['a string content', harness('[Turn stopped]')],
    [
      'a text beside a tool result',
      harness([...text('x'), { type: 'tool_result', tool_use_id: 't' }]),
    ],
    [
      'an answer of the agent',
      { type: 'assistant', rowSource: 'harness', message: { content: text('x') } },
    ],
    ['what is no entry', 'user'],
  ])('tells no marker by its fields in %s', (_, entry) => {
    expect(interruptedByFields(entry)).toBe(false);
  });

  it.each([
    ['the stream cut’s ending', userBlocks('[Request interrupted by user]')],
    ['the tool use ending', userBlocks('[Request interrupted by user for tool use]')],
    [
      'an ending not known yet',
      userBlocks('[Request interrupted by user for a reason not known yet]'),
    ],
  ])('tells a marker by its words alone: %s', (_, entry) => {
    expect(interruptedByWords(entry)).toBe(true);
  });

  it.each([
    ['a typed prompt', { ...userBlocks('[Request interrupted by user]'), promptSource: 'typed' }],
    ['another text', userBlocks('[Turn stopped]')],
    ['another case', userBlocks('[request interrupted by user]')],
    [
      'a string content',
      { type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } },
    ],
    [
      'an answer of the agent',
      { type: 'assistant', message: { content: text('[Request interrupted by user]') } },
    ],
  ])('tells no marker by its words in %s', (_, entry) => {
    expect(interruptedByWords(entry)).toBe(false);
  });

  it.each([
    ['its fields only, reworded', harness(text('[Turn stopped]')), true],
    ['its words only', userBlocks('[Request interrupted by user]'), true],
    ['both', harness(text('[Request interrupted by user]')), true],
    ['a harness row with a string content', harness('[Turn stopped]'), false],
    ['a text with neither, no source', userBlocks('[Turn stopped]'), false],
    [
      'a typed prompt with an image that holds the marker text',
      harness(text('[Request interrupted by user]'), { promptSource: 'typed' }),
      false,
    ],
  ])('tells an interruption by either anchor, and a typed prompt by none: %s', (_, entry, told) => {
    expect(isInterruption(entry)).toBe(told);
  });

  it('tells a harness row of any text as one, the risk the fields take', () => {
    expect(isInterruption(harness(text('anything the agent writes')))).toBe(true);
  });

  it.each([
    ['reworded, by its fields', harness(text('[Turn stopped]'))],
    [
      'ended in a way not known, by its words',
      userBlocks('[Request interrupted by user for a reason]'),
    ],
  ])('tells interrupted for a marker, live: %s', (_, entry) => {
    const written = Buffer.from(`${JSON.stringify(entry)}\n`);

    expect(read(written).events).toEqual([
      { type: 'interrupted', at: '2026-11-26T10:00:00.000Z', span: line(written, 0) },
    ]);
  });
});

describe('the entries of a local command, by their fields or by their words', () => {
  const caveat = (content: unknown, fields: Record<string, unknown> = {}) =>
    harness(content, { isMeta: true, ...fields });
  const local = (content: unknown, fields: Record<string, unknown> = {}) =>
    harness(content, { rowSource: 'local', ...fields });
  const system = (subtype: string, content?: string) => ({ type: 'system', subtype, content });

  it.each([
    ['its fields, the words reworded', caveat('Run here, not by you.'), 'caveat'],
    [
      'its words, no field',
      { type: 'user', message: { content: '<local-command-caveat>Run.' } },
      'caveat',
    ],
    ['both', caveat('<local-command-caveat>Run.'), 'caveat'],
    ['a meta row of a list content', caveat(text('Run here.')), undefined],
    ['a meta row of the local kind, reworded', local('Run here.', { isMeta: true }), undefined],
    ['a typed prompt', caveat('<local-command-caveat>Run.', { promptSource: 'typed' }), undefined],
    [
      'an answer of the agent',
      { type: 'assistant', message: { content: text('<local-command-caveat>') } },
      undefined,
    ],
  ] as const)('tells the caveat by %s', (_, entry, told) => {
    expect(commandEntryOf(entry)).toBe(told);
  });

  it.each([
    ['a system output row, reworded', system('local_command', 'Done.'), 'result'],
    ['a system output row with no content', system('local_command'), 'result'],
    ['a user output row of the local kind, reworded', local('Done.'), 'result'],
    [
      'a user output by its stdout tag',
      { type: 'user', message: { content: '<local-command-stdout>ok' } },
      'result',
    ],
    ['a system output by its stderr tag', system('other', '<local-command-stderr>no'), undefined],
    [
      'a user output by its stderr tag',
      { type: 'user', message: { content: '<local-command-stderr>no' } },
      'result',
    ],
  ] as const)('tells a result by %s', (_, entry, told) => {
    expect(commandEntryOf(entry)).toBe(told);
  });

  it.each([
    [
      'a meta row of the local kind (the context’s listing)',
      local('## Context Usage', { isMeta: true }),
    ],
    ['the summary of a compaction', local('Summary.', { isCompactSummary: true })],
    [
      'the name row of a user command',
      local('<command-name>/clear</command-name>\n<command-args></command-args>'),
    ],
    [
      'the name row of a system command',
      system('local_command', '<command-name>/context</command-name>'),
    ],
    ['an output row of a list content', local(text('Done.'))],
    ['an output row that carries a prompt source', local('Done.', { promptSource: 'typed' })],
  ])('tells no result in %s', (_, entry) => {
    expect(commandEntryOf(entry)).toBeUndefined();
  });

  it.each([
    ['the entry of an unknown command', system('informational', 'Unknown command: /x'), 'result'],
    ['the same with no colon', system('informational', 'Unknown command /x'), 'result'],
    [
      'an informational notice of another kind',
      system('informational', 'Resuming the conversation.'),
      undefined,
    ],
    [
      'a user entry that says it',
      { type: 'user', message: { content: 'Unknown command: /x' } },
      undefined,
    ],
    ['a notice of another subtype', system('notice', 'Unknown command: /x'), undefined],
  ] as const)('tells the unknown command’s entry by its words only: %s', (_, entry, told) => {
    expect(commandEntryOf(entry)).toBe(told);
  });
});

describe('a notification, queued with an attribute on its opening', () => {
  it('names the task, as the bare opening does; an opening that starts later names none', () => {
    const queued = (content: string) =>
      JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content });
    const named = '<task-id>a1</task-id>\n</task-notification>';
    const written = Buffer.from(
      `${[
        queued(`<task-notification status="completed">\n${named}`),
        queued(`<task-notification>\n${named}`),
        queued(` <task-notification>\n${named}`),
        queued(`Explain <task-notification>\n${named}`),
      ].join('\n')}\n`,
    );

    expect(read(written).events).toEqual([
      { type: 'recorded', anchor: { notification: 'a1' }, span: line(written, 0) },
      { type: 'recorded', anchor: { notification: 'a1' }, span: line(written, 1) },
    ]);
  });
});

describe('the end of a launch command, as the record and the core fold it', () => {
  it('is the caveat’s or the output’s entry, never the command’s name', () => {
    const lines = transcript('launch-context').toString().split('\n').filter(Boolean);
    const launched = (upTo: number) =>
      read(Buffer.from(`${lines.slice(0, upTo).join('\n')}\n`)).events.reduce<SessionCourse>(
        (course, event) => courseAfter(course, event, true, '2026-11-27T04:00:00.000Z'),
        { session: { key: 'k', state: 'starting', since: '2026-11-27T03:48:00.000Z' } },
      ).session.state;

    // Line 3 is the command's name, line 4 its output.
    expect(launched(4)).toBe('starting');
    expect(launched(5)).toBe('idle');
  });
});
