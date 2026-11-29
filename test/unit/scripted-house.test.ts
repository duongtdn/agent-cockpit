import { describe, expect, it } from 'vitest';
import { jobsOf, reviewPrompt } from '../../examples/house-design/jobs.js';
import {
  type LoggedRequest,
  type RequestMessage,
  type Turn,
  toolUse,
  turn,
} from '../support/fake-api/index.ts';
import { houseDesignAnswer } from '../support/scripted-house.ts';

/**
 * How the examples' scripted API designs a house for "House design": its
 * answers to the example's own prompts (built by the example's job and
 * `reviewPrompt`, never copied, so that a reworded prompt it cannot read
 * fails here) and to the results of the channel's tools.
 */

const PUBLISH = 'mcp__house-design__publishModel';
const AWAIT_REVIEW = 'mcp__house-design__awaitReview';
const REVIEW_REQUESTED = 'mcp__house-design__reviewRequested';

/** The first model the scripted API publishes for a house. */
function firstModel(house: string) {
  return {
    version: 1,
    house,
    floors: [
      {
        name: 'Ground floor',
        rooms: [
          { id: 'hall', name: 'Hall', area: 8 },
          { id: 'kitchen', name: 'Kitchen', area: 16 },
          { id: 'living', name: 'Living room', area: 24 },
        ],
      },
      {
        name: 'Upper floor',
        rooms: [
          { id: 'bedroom', name: 'Bedroom', area: 16 },
          { id: 'bath', name: 'Bathroom', area: 8 },
          { id: 'study', name: 'Study', area: 12 },
        ],
      },
    ],
  };
}

type Model = ReturnType<typeof firstModel>;

/** A model of a version, its rooms' areas changed as given. */
function revised(model: Model, version: number, areas: Readonly<Record<string, number>> = {}) {
  return {
    ...model,
    version,
    floors: model.floors.map((floor) => ({
      ...floor,
      rooms: floor.rooms.map((room) => ({ ...room, area: areas[room.id] ?? room.area })),
    })),
  };
}

/** The example's design prompt, as its job writes it. */
function designPrompt(house: string, review: 'now' | 'later'): string {
  const job = jobsOf().find(({ id }) => id === 'design');
  if (job === undefined) throw new Error('The example has no job "design".');
  return job.prompt({ house, review });
}

const REMINDER = { type: 'text', text: '<system-reminder>\nToday is a day.\n</system-reminder>' };

/** A prompt as the agent sends it: a reminder block of its own before it. */
function prompt(text: string): RequestMessage {
  return { role: 'user', content: [REMINDER, { type: 'text', text }] };
}

function call(id: string, name: string, input: unknown): RequestMessage {
  return { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] };
}

function result(id: string, text: string, isError = false): Readonly<Record<string, unknown>> {
  return {
    type: 'tool_result',
    tool_use_id: id,
    content: [{ type: 'text', text }],
    ...(isError ? { is_error: true } : {}),
  };
}

function resultMessage(id: string, text: string, isError = false): RequestMessage {
  return { role: 'user', content: [result(id, text, isError)] };
}

function said(text: string): RequestMessage {
  return { role: 'assistant', content: [{ type: 'text', text }] };
}

function answerTo(messages: readonly RequestMessage[]): Turn | undefined {
  const request: LoggedRequest = {
    number: 1,
    kind: 'conversation',
    method: 'POST',
    path: '/v1/messages',
    body: { messages },
  };
  return houseDesignAnswer(request);
}

/** The history of a conversation that published a model, and was given `Delivered to the app.` */
function published(id: string, model: unknown): RequestMessage[] {
  return [call(id, PUBLISH, model), resultMessage(id, 'Delivered to the app.')];
}

describe('the scripted API’s house design', () => {
  it('leaves another example’s conversation to the other rules', () => {
    expect(
      answerTo([prompt('Create the empty file a.txt: run `touch a.txt`, nothing else.')]),
    ).toBeUndefined();
  });

  it('publishes the first model of the house a design prompt names', () => {
    expect(answerTo([prompt(designPrompt('cottage', 'now'))])).toEqual(
      turn(toolUse(PUBLISH, firstModel('cottage'))),
    );
  });

  it.each([
    ['alone in its message', [] as const],
    ['after a reminder of the agent’s', [REMINDER] as const],
  ])('reads a design prompt %s', (_case, before) => {
    const text = designPrompt('cottage', 'now');

    expect(answerTo([{ role: 'user', content: [...before, { type: 'text', text }] }])).toEqual(
      turn(toolUse(PUBLISH, firstModel('cottage'))),
    );
  });

  it('waits for the review once the model is delivered, a design prompt asking for one now', () => {
    expect(
      answerTo([prompt(designPrompt('cottage', 'now')), ...published('a', firstModel('cottage'))]),
    ).toEqual(
      turn(toolUse(AWAIT_REVIEW, { version: 1, summary: 'Version 1: two floors, six rooms.' })),
    );
  });

  it('asks for the review later once the model is delivered, a design prompt asking for that', () => {
    expect(
      answerTo([prompt(designPrompt('barn', 'later')), ...published('a', firstModel('barn'))]),
    ).toEqual(
      turn(toolUse(REVIEW_REQUESTED, { version: 1, summary: 'Version 1: two floors, six rooms.' })),
    );
  });

  it('says a refused model was refused', () => {
    expect(
      answerTo([
        prompt(designPrompt('cottage', 'now')),
        call('a', PUBLISH, firstModel('cottage')),
        resultMessage('a', 'bad model', true),
      ]),
    ).toEqual(turn('The model was refused: bad model'));
  });

  it('says the house is approved when the review approves it', () => {
    const v2 = revised(firstModel('cottage'), 2);

    expect(
      answerTo([
        prompt(designPrompt('cottage', 'now')),
        ...published('a', v2),
        call('b', AWAIT_REVIEW, { version: 2, summary: 's' }),
        resultMessage('b', '{"approved":true,"comments":[]}'),
      ]),
    ).toEqual(turn('The house cottage is approved at version 2.'));
  });

  it('revises the rooms a review comments on, publishes the next version and waits for its review', () => {
    const history = [
      prompt(designPrompt('cottage', 'now')),
      ...published('a', firstModel('cottage')),
      call('b', AWAIT_REVIEW, { version: 1, summary: 'Version 1: two floors, six rooms.' }),
      resultMessage(
        'b',
        '{"approved":false,"comments":[{"room":"kitchen","text":"Wider, please"}]}',
      ),
    ];
    const v2 = revised(firstModel('cottage'), 2, { kitchen: 20 });

    expect(answerTo(history)).toEqual(turn(toolUse(PUBLISH, v2)));
    expect(answerTo([...history, ...published('c', v2)])).toEqual(
      turn(toolUse(AWAIT_REVIEW, { version: 2, summary: 'Version 2: Kitchen enlarged to 20 m².' })),
    );
  });

  it('names every room it changed, in the model’s order', () => {
    const history = [
      prompt(designPrompt('cottage', 'now')),
      ...published('a', firstModel('cottage')),
      call('b', AWAIT_REVIEW, { version: 1, summary: 's' }),
      resultMessage(
        'b',
        JSON.stringify({
          approved: false,
          comments: [
            { room: 'study', text: 'More' },
            { room: 'hall', text: 'More' },
          ],
        }),
      ),
    ];
    const v2 = revised(firstModel('cottage'), 2, { hall: 12, study: 16 });

    expect(answerTo(history)).toEqual(turn(toolUse(PUBLISH, v2)));
    expect(answerTo([...history, ...published('c', v2)])).toEqual(
      turn(
        toolUse(AWAIT_REVIEW, {
          version: 2,
          summary: 'Version 2: Hall enlarged to 12 m², Study enlarged to 16 m².',
        }),
      ),
    );
  });

  it.each([
    [
      'comments on an unknown room only',
      [
        prompt(designPrompt('cottage', 'now')),
        ...published('a', firstModel('cottage')),
        call('b', AWAIT_REVIEW, { version: 1, summary: 's' }),
        resultMessage('b', '{"approved":false,"comments":[{"room":"attic","text":"More"}]}'),
      ],
      2,
    ],
    [
      'a design prompt on a conversation that published version 2',
      [
        prompt(designPrompt('cottage', 'now')),
        ...published('a', revised(firstModel('cottage'), 2)),
        call('b', AWAIT_REVIEW, { version: 2, summary: 's' }),
        resultMessage('b', '{"approved":true,"comments":[]}'),
        said('The house cottage is approved at version 2.'),
        prompt(designPrompt('cottage', 'now')),
      ],
      3,
    ],
  ])('publishes the next version with no room changed after %s', (_case, history, version) => {
    const next = revised(firstModel('cottage'), version);

    expect(answerTo(history)).toEqual(turn(toolUse(PUBLISH, next)));
    expect(answerTo([...history, ...published('z', next)])).toEqual(
      turn(toolUse(AWAIT_REVIEW, { version, summary: `Version ${version}: no room changed.` })),
    );
  });

  it.each([
    ['a refusal', 'cancelled', true],
    ['a text that is not JSON', 'no review', false],
  ])('says the review did not come back on %s', (_case, text, isError) => {
    expect(
      answerTo([
        prompt(designPrompt('cottage', 'now')),
        ...published('a', firstModel('cottage')),
        call('b', AWAIT_REVIEW, { version: 1, summary: 's' }),
        resultMessage('b', text, isError),
      ]),
    ).toEqual(turn(`The review did not come back: ${text}`));
  });

  it('says the review comes later once it asked for it', () => {
    expect(
      answerTo([
        prompt(designPrompt('barn', 'later')),
        ...published('a', firstModel('barn')),
        call('b', REVIEW_REQUESTED, { version: 1, summary: 's' }),
        resultMessage('b', 'Delivered to the app.'),
      ]),
    ).toEqual(turn('I asked for your review of version 1; it comes later.'));
  });

  /** A conversation that asked for a review of version 1 later, and ended its turn. */
  function laterHistory(house: string, model: unknown, version = 1): RequestMessage[] {
    return [
      prompt(designPrompt(house, 'later')),
      ...published('a', model),
      call('b', REVIEW_REQUESTED, { version, summary: 's' }),
      resultMessage('b', 'Delivered to the app.'),
      said(`I asked for your review of version ${version}; it comes later.`),
    ];
  }

  it('says the house is approved when a later review approves it', () => {
    const history = laterHistory('barn', revised(firstModel('barn'), 2), 2);

    expect(
      answerTo([...history, prompt(reviewPrompt('barn', 2, { approved: true, comments: [] }))]),
    ).toEqual(turn('The house barn is approved at version 2.'));
  });

  it('revises from a later review, publishes the next version and asks for its review later again', () => {
    const history = [
      ...laterHistory('barn', firstModel('barn')),
      prompt(
        reviewPrompt('barn', 1, { approved: false, comments: [{ room: 'study', text: 'Bigger' }] }),
      ),
    ];
    const v2 = revised(firstModel('barn'), 2, { study: 16 });

    expect(answerTo(history)).toEqual(turn(toolUse(PUBLISH, v2)));
    expect(answerTo([...history, ...published('c', v2)])).toEqual(
      turn(
        toolUse(REVIEW_REQUESTED, { version: 2, summary: 'Version 2: Study enlarged to 16 m².' }),
      ),
    );
  });

  it('takes a prompt sent with an interrupted call’s result in the mode that prompt names', () => {
    const v3 = revised(firstModel('cottage'), 3);
    const history = [
      prompt(designPrompt('cottage', 'now')),
      ...published('a', v3),
      call('b', AWAIT_REVIEW, { version: 3, summary: 's' }),
      {
        role: 'user',
        content: [
          result('b', '[Request interrupted by user for tool use]', true),
          REMINDER,
          { type: 'text', text: designPrompt('cottage', 'later') },
        ],
      },
    ];
    const v4 = revised(firstModel('cottage'), 4);

    expect(answerTo(history)).toEqual(turn(toolUse(PUBLISH, v4)));
    expect(answerTo([...history, ...published('c', v4)])).toEqual(
      turn(toolUse(REVIEW_REQUESTED, { version: 4, summary: 'Version 4: no room changed.' })),
    );
  });

  it('reads a comment whose own line breaks the app made spaces', () => {
    const history = [
      ...laterHistory('barn', firstModel('barn')),
      prompt(
        reviewPrompt('barn', 1, {
          approved: false,
          comments: [{ room: 'kitchen', text: 'Wider\nplease\r\nnow' }],
        }),
      ),
    ];

    expect(answerTo(history)).toEqual(
      turn(toolUse(PUBLISH, revised(firstModel('barn'), 2, { kitchen: 20 }))),
    );
  });
});
