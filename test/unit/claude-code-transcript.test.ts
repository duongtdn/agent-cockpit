import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { eventsIn, isInterruption } from '../../src/claude-code/transcript-watch.ts';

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

  it('reads whole lines, and keeps a line not yet whole for later', () => {
    const { events, rest } = eventsIn(Buffer.from(`${prompt}\n${marker}\n${marker.slice(0, 20)}`));

    expect(events).toEqual([interrupted]);
    expect(rest.toString()).toBe(marker.slice(0, 20));
    expect(eventsIn(Buffer.concat([rest, Buffer.from(`${marker.slice(20)}\n`)])).events).toEqual([
      interrupted,
    ]);
  });

  it('tells when the agent recorded an interruption, as its entry says', () => {
    const untimed = JSON.stringify({ ...JSON.parse(marker), timestamp: undefined });
    const unreadable = JSON.stringify({ ...JSON.parse(marker), timestamp: 'soon' });

    expect(eventsIn(Buffer.from(`${marker}\n${untimed}\n${unreadable}\n`)).events).toEqual([
      interrupted,
      { type: 'interrupted' },
      { type: 'interrupted' },
    ]);
  });

  it('keeps a character cut between two writes whole', () => {
    const bytes = Buffer.from(`${prompt}\n`);
    const cut = bytes.indexOf(Buffer.from('é')) + 1;

    const first = eventsIn(bytes.subarray(0, cut));
    const second = eventsIn(Buffer.concat([first.rest, bytes.subarray(cut)]));

    expect(first.rest).toEqual(bytes.subarray(0, cut));
    expect(second).toEqual({ events: [], rest: Buffer.alloc(0) });
  });

  it('skips a line that is no JSON, and blank lines', () => {
    expect(eventsIn(Buffer.from(`not json\n\n${marker}\n`)).events).toEqual([interrupted]);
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
    ['compact-completes', TURN_BEFORE, ['caveat', 'result']],
    ['compact-fails', TURN_BEFORE, ['caveat', 'result']],
    // The caveat alone: no command name, no output.
    ['compact-interrupted', TURN_BEFORE, ['caveat']],
  ])(
    'is read in %s, each entry told as the caveat or the result, after the turn before it',
    (name, before, entries) => {
      const { events } = eventsIn(transcript(name));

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
    const { events } = eventsIn(transcript('compact-interrupted'));

    const turn = '29388b6e-53da-4269-94a9-1ebca27a3256';
    expect(events).toEqual([
      { type: 'recorded', anchor: { prompt: turn } },
      {
        type: 'message',
        text: 'Something to compact.',
        recordedAt: '2026-11-27T03:48:36.804Z',
        turn,
      },
      { type: 'recorded', anchor: { turnEnd: true } },
      { type: 'command-done', entry: 'caveat', at: '2026-11-27T03:48:38.003Z' },
    ]);
  });

  it('tells no time for an entry that says none, or none it can read', () => {
    const caveat = (timestamp: unknown) => ({
      type: 'user',
      timestamp,
      message: { role: 'user', content: '<local-command-caveat>Run here.</local-command-caveat>' },
    });
    const written = [caveat(undefined), caveat('not a time')].map((entry) => JSON.stringify(entry));

    expect(eventsIn(Buffer.from(`${written.join('\n')}\n`)).events).toEqual([
      { type: 'command-done', entry: 'caveat' },
      { type: 'command-done', entry: 'caveat' },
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
      'an entry of the agent’s that quotes the tag inside',
      { type: 'system', subtype: 'local_command', content: 'see <local-command-stdout>' },
    ],
  ])('is not read in %s', (_, entry) => {
    expect(eventsIn(Buffer.from(`${JSON.stringify(entry)}\n`)).events).toEqual([]);
  });

  it('is not read in an answer of the agent’s that opens with the tag: that is its message', () => {
    const answer = {
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: '<local-command-caveat>' }] },
    };

    expect(eventsIn(Buffer.from(`${JSON.stringify(answer)}\n`)).events).toEqual([
      { type: 'message', text: '<local-command-caveat>' },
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

    expect(eventsIn(transcript('interrupted-mid-stream')).events).toEqual([
      { type: 'recorded', anchor: { prompt: turn } },
      {
        type: 'message',
        text: message.content[0]?.text,
        recordedAt: '2026-12-03T03:50:22.636Z',
        turn,
      },
      { type: 'interrupted', at: marker?.timestamp, turn },
    ]);
    expect(message.content[0]?.text).toMatch(
      /^Writing a long answer that will be cut\. .*Writing a long a$/,
    );
  });

  it('tells every text of a turn, and the entries the hooks wait on: the prompt, each call, the end', () => {
    const turn = '0209caf1-a1fc-44fd-b536-0dfb03def675';

    expect(eventsIn(transcript('turn-with-calls')).events).toEqual([
      { type: 'recorded', anchor: { prompt: turn } },
      {
        type: 'message',
        text: 'First text of the reply.',
        recordedAt: '2026-12-03T05:23:17.640Z',
        turn,
      },
      { type: 'recorded', anchor: { call: 'toolu_fake_1_1' } },
      { type: 'message', text: 'Two tools now.', recordedAt: '2026-12-03T05:23:17.750Z', turn },
      { type: 'recorded', anchor: { call: 'toolu_fake_2_1' } },
      { type: 'recorded', anchor: { call: 'toolu_fake_2_2' } },
      { type: 'message', text: 'The last text.', recordedAt: '2026-12-03T05:23:17.841Z', turn },
      { type: 'recorded', anchor: { turnEnd: true } },
    ]);
  });

  it('tells a failed turn’s end from the API error’s entry, and its text as no message', () => {
    expect(eventsIn(transcript('turn-failed')).events).toEqual([
      { type: 'recorded', anchor: { prompt: '82f2821e-a173-4a05-9b00-893bef56d738' } },
      { type: 'recorded', anchor: { turnEnd: true } },
    ]);
  });

  it('tells a text in the turn of the last user entry read, and in none before any', () => {
    const [prompt, , , , toolResult] = entries('turn-with-calls');
    const [, firstText] = entries('turn-with-calls');
    const turn = '0209caf1-a1fc-44fd-b536-0dfb03def675';

    const before = eventsIn(written(firstText)).events;
    expect(before).toEqual([
      { type: 'message', text: 'First text of the reply.', recordedAt: '2026-12-03T05:23:17.640Z' },
    ]);
    expect(before[0]).not.toHaveProperty('turn');

    // The tool's result is a user entry of the same turn: a text after it stays in the turn.
    expect(eventsIn(written(prompt, toolResult, firstText)).events.slice(1)).toEqual([
      {
        type: 'message',
        text: 'First text of the reply.',
        recordedAt: '2026-12-03T05:23:17.640Z',
        turn,
      },
    ]);
  });

  it('keeps the turn across what is read in later rounds', () => {
    const [prompt, firstText] = entries('turn-with-calls');
    const reading = {};
    eventsIn(written(prompt), reading);

    expect(eventsIn(written(firstText), reading).events).toEqual([
      {
        type: 'message',
        text: 'First text of the reply.',
        recordedAt: '2026-12-03T05:23:17.640Z',
        turn: '0209caf1-a1fc-44fd-b536-0dfb03def675',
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

    expect(eventsIn(written(prompt, thinking)).events.slice(1)).toEqual([
      {
        type: 'message',
        text: 'First text of the reply.',
        recordedAt: '2026-12-03T05:23:17.640Z',
        turn: '0209caf1-a1fc-44fd-b536-0dfb03def675',
      },
    ]);
  });

  it('tells no text for an interruption that cut none', () => {
    const [prompt, reminder, , marker] = entries('interrupted-mid-stream');
    const turn = 'ff7bf074-03df-481b-b593-067ed33fd54b';

    expect(eventsIn(written(prompt, reminder, marker)).events).toEqual([
      { type: 'recorded', anchor: { prompt: turn } },
      { type: 'interrupted', at: marker?.timestamp, turn },
    ]);
  });
});
