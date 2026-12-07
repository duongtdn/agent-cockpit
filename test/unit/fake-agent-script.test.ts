import { describe, expect, it } from 'vitest';
import { parseScript } from '../support/fake-agent/script.ts';

const read = (steps: unknown, prompt?: string) => parseScript(JSON.stringify(steps), prompt);

describe("the fake agent's script", () => {
  it('reads a turn on the launch prompt, a hold, then the exit', () => {
    const steps = [{ do: 'turn', reply: 'Done.' }, { do: 'hold' }, { do: 'exit' }];

    expect(read(steps, 'Explain a.ts')).toEqual(steps);
  });

  it('reads a turn that asks for its calls on the way, each a tool and its input', () => {
    const steps = [
      {
        do: 'turn',
        reply: 'Done.',
        asks: [
          { tool: 'Bash', input: { command: 'touch a.txt', description: 'Create a.txt' } },
          { tool: 'Write', input: { file_path: '/work/b.txt', content: 'b' } },
        ],
      },
    ];

    expect(read(steps, 'Make a.txt and b.txt')).toEqual(steps);
  });

  it('reads a turn that shows its texts on the way, before its reply', () => {
    const steps = [{ do: 'turn', reply: 'Done.', texts: ['Looking.', 'Found it.'] }];

    expect(read(steps, 'Find it')).toEqual(steps);
  });

  it("reads holds before the turn that takes the launch's prompt, as an agent yet to take it", () => {
    const once = [{ do: 'hold' }, { do: 'turn', reply: 'Done.' }];
    const twice = [{ do: 'hold' }, { do: 'hold' }, { do: 'turn', reply: 'Done.' }];

    expect(read(once, 'Explain a.ts')).toEqual(once);
    expect(read(twice, 'Explain a.ts')).toEqual(twice);
  });

  it('reads a turn that holds once its prompt is taken, as a model at work', () => {
    const steps = [{ do: 'turn', reply: 'Done.', holdAfterPrompt: true }];

    expect(read(steps, 'Explain a.ts')).toEqual(steps);
  });

  it("reads a turn that calls the app's channel on the way, a message and its input", () => {
    const steps = [
      {
        do: 'turn',
        reply: 'Reviewed.',
        channelCall: { message: 'awaitReview', input: { summary: 'Two floors.' } },
        asks: [{ tool: 'Bash', input: { command: 'touch a.txt', description: 'Create a.txt' } }],
      },
    ];

    expect(read(steps, 'Ask for a review')).toEqual(steps);
  });

  it('reads an ask whose call is recorded only once the test releases it, as a record that lags its hooks', () => {
    const steps = [
      {
        do: 'turn',
        reply: 'Done.',
        asks: [
          {
            tool: 'Bash',
            input: { command: 'touch a.txt', description: 'Create a.txt' },
            recordWhenReleased: true,
          },
        ],
      },
    ];

    expect(read(steps, 'Make a.txt')).toEqual(steps);
  });

  it('reads a launch with no prompt that only waits, or no script at all', () => {
    expect(read([{ do: 'hold' }, { do: 'exit' }])).toEqual([{ do: 'hold' }, { do: 'exit' }]);
    expect(read([])).toEqual([]);
  });

  it.each([
    ['what is no list', { do: 'exit' }, undefined, 'a script is a list of steps'],
    ['a step it does not play', [{ do: 'type', text: 'hi' }], 'hi', 'step 1 cannot be played'],
    ['a turn with no reply', [{ do: 'turn' }], 'hi', 'step 1 cannot be played'],
    ['a step with a field of no use', [{ do: 'exit', status: 3 }], undefined, 'step 1 cannot'],
    ['a turn with a field of no use', [{ do: 'turn', reply: 'a', at: 1 }], 'hi', 'step 1 cannot'],
    ['asks that are no list', [{ do: 'turn', reply: 'a', asks: {} }], 'hi', 'step 1 cannot'],
    ['texts that are no list', [{ do: 'turn', reply: 'a', texts: 'b' }], 'hi', 'step 1 cannot'],
    ['texts that are not all text', [{ do: 'turn', reply: 'a', texts: ['b', 2] }], 'hi', 'step 1'],
    [
      'an ask with no tool',
      [{ do: 'turn', reply: 'a', asks: [{ input: {} }] }],
      'hi',
      'step 1 cannot be played',
    ],
    [
      'an ask whose input is no object',
      [{ do: 'turn', reply: 'a', asks: [{ tool: 'Bash', input: 'ls' }] }],
      'hi',
      'step 1 cannot be played',
    ],
    [
      'an ask with a field of no use',
      [{ do: 'turn', reply: 'a', asks: [{ tool: 'Bash', input: {}, answer: 'allow' }] }],
      'hi',
      'step 1 cannot be played',
    ],
    [
      'a channel call with no message',
      [{ do: 'turn', reply: 'a', channelCall: { input: {} } }],
      'hi',
      'step 1 cannot be played',
    ],
    [
      'a channel call whose input is no object',
      [{ do: 'turn', reply: 'a', channelCall: { message: 'awaitReview', input: 'x' } }],
      'hi',
      'step 1 cannot be played',
    ],
    [
      'a channel call with a field of no use',
      [{ do: 'turn', reply: 'a', channelCall: { message: 'awaitReview', input: {}, id: 1 } }],
      'hi',
      'step 1 cannot be played',
    ],
    [
      'an ask recorded when released that is no flag',
      [{ do: 'turn', reply: 'a', asks: [{ tool: 'Bash', input: {}, recordWhenReleased: 'yes' }] }],
      'hi',
      'step 1 cannot be played',
    ],
    ['a turn with no launch prompt', [{ do: 'turn', reply: 'Done.' }], undefined, 'gave none'],
    ['a launch prompt no step takes', [{ do: 'hold' }], 'hi', 'no step takes it'],
    [
      'a second prompt, which only an input box could take',
      [
        { do: 'turn', reply: 'a' },
        { do: 'turn', reply: 'b' },
      ],
      'hi',
      'step 2 takes a prompt',
    ],
    [
      'a prompt taken after a step that is no hold',
      [{ do: 'turn', reply: 'a' }, { do: 'hold' }, { do: 'turn', reply: 'b' }],
      'hi',
      'step 3 takes a prompt',
    ],
    [
      'a hold after the prompt that is no flag',
      [{ do: 'turn', reply: 'a', holdAfterPrompt: 'yes' }],
      'hi',
      'step 1 cannot be played',
    ],
    ['a step after the exit', [{ do: 'exit' }, { do: 'hold' }], undefined, 'goes on after step 1'],
    [
      'a step after staying busy',
      [{ do: 'stay-busy' }, { do: 'exit' }],
      'hi',
      'goes on after step 1',
    ],
  ])('refuses %s', (_what, steps, prompt, problem) => {
    expect(() => read(steps, prompt)).toThrow(problem);
  });
});
