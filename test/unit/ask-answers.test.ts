import { describe, expect, it } from 'vitest';
import { checkAnswer } from '../../src/server/asks/answers.ts';
import { readInputForm } from '../../src/server/asks/input-form.ts';
import type {
  Ask,
  InputAsk,
  InputForm,
  PermissionAsk,
  PlanAsk,
  QuestionAsk,
} from '../../src/shared/ask.ts';

const CORE = { key: 'k', answerable: 'app', since: '2026-11-28T00:00:00.000Z' } as const;

/** A permission's ask. */
const PERMISSION: PermissionAsk = {
  ...CORE,
  id: 'p',
  kind: 'permission',
  tool: 'Bash',
  input: { command: 'touch a' },
};

/** A question's ask: one single choice, one of several. */
const QUESTION: QuestionAsk = {
  ...CORE,
  id: 'q',
  kind: 'question',
  questions: [
    {
      text: 'Which fruit?',
      options: [{ label: 'Durian' }, { label: 'Mango' }],
      multiple: false,
    },
    {
      text: 'Which colors?',
      options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }],
      multiple: true,
    },
  ],
};

/** A plan's ask. */
const PLAN: PlanAsk = { ...CORE, id: 'pl', kind: 'plan', plan: '# Plan' };

/** The issues of an answer to an ask, none when it fits. */
function issuesOf(answer: unknown, ask: Ask = PERMISSION) {
  const checked = checkAnswer(ask, answer);
  return 'issues' in checked ? checked.issues : [];
}

/** The paths of an answer's issues. */
function pathsOf(answer: unknown, ask: Ask = PERMISSION) {
  return issuesOf(answer, ask).map((issue) => issue.path);
}

describe("a permission's answer", () => {
  it.each([
    { allow: true },
    { allow: true, remember: 'session' },
    { allow: false },
    { allow: false, message: 'Use the test runner instead.' },
    { allow: false, message: 'x'.repeat(100_000) },
  ])('takes %j as it is', (answer) => {
    expect(checkAnswer(PERMISSION, answer)).toEqual({ answer });
  });

  it.each([null, 'allow', true, 1, ['allow']])('is refused when it is no object: %j', (answer) => {
    expect(pathsOf(answer)).toEqual([[]]);
  });

  it.each([{}, { allow: 'yes' }, { allow: 1 }, { allow: null }, { remember: 'session' }])(
    'is refused when allow is missing or no boolean: %j',
    (answer) => {
      expect(pathsOf(answer)).toEqual([['allow']]);
    },
  );

  it.each(['always', true, null])('is refused when remember is %j, not session', (remember) => {
    expect(pathsOf({ allow: true, remember })).toEqual([['remember']]);
  });

  it('is refused at remember when it remembers a denial', () => {
    expect(pathsOf({ allow: false, remember: 'session' })).toEqual([['remember']]);
  });

  it('is refused at message when an allow carries a message', () => {
    expect(pathsOf({ allow: true, message: 'Go on.' })).toEqual([['message']]);
  });

  it.each([
    [{ allow: true, remember: undefined }, { allow: true }],
    [{ allow: false, message: undefined }, { allow: false }],
    [{ allow: true, message: undefined }, { allow: true }],
    [{ allow: false, remember: undefined }, { allow: false }],
  ])('takes a field given as undefined as absent, and leaves it out: %j', (answer, taken) => {
    const checked = checkAnswer(PERMISSION, answer);
    expect(checked).toEqual({ answer: taken });
    expect(Object.keys('answer' in checked ? checked.answer : {})).toEqual(['allow']);
  });

  it('takes a message of 100,000 characters counted in code points, astral ones among them', () => {
    const answer = { allow: false, message: '\u{1F600}'.repeat(100_000) };
    expect(checkAnswer(PERMISSION, answer)).toEqual({ answer });
  });

  it.each([
    ['no string', 42],
    ['empty', ''],
    ['over 100,000 characters', 'x'.repeat(100_001)],
    ['over 100,000 astral characters', '\u{1F600}'.repeat(100_001)],
  ])("is refused when a denial's message is %s", (_case, message) => {
    expect(pathsOf({ allow: false, message })).toEqual([['message']]);
  });

  it.each([
    { allow: true, approve: true },
    { allow: false, answers: { q: 'a' } },
    { allow: true, mode: 'auto' },
  ])('is refused when it has another field, as another kind of answer does: %j', (answer) => {
    const issues = issuesOf(answer);
    expect(issues).toHaveLength(1);
    const [field] = Object.keys(answer).filter((name) => name !== 'allow');
    expect(issues[0]?.message).toContain(field);
  });

  it('gives each issue a path and a message', () => {
    for (const issue of issuesOf({ allow: false, message: '' })) {
      expect(issue).toEqual({ path: expect.any(Array), message: expect.any(String) });
    }
  });
});

describe("a question's answer", () => {
  it.each([
    { answers: [{ choices: ['Durian'] }, { choices: ['Red', 'Blue'] }] },
    { answers: [{ text: 'When ripe.' }, { choices: ['Green'] }] },
    { answers: [{ choices: ['Mango'] }, { text: 'None of them.' }] },
    { answers: [{ choices: ['Durian'] }, { choices: ['Blue', 'Red', 'Green'] }] },
  ])('takes %j as it is', (answer) => {
    expect(checkAnswer(QUESTION, answer)).toEqual({ answer });
  });

  it.each([null, 'Durian', 1, [{ choices: ['Durian'] }]])(
    'is refused when it is no object: %j',
    (answer) => {
      expect(pathsOf(answer, QUESTION)).toEqual([[]]);
    },
  );

  it.each([{}, { answers: 'Durian' }, { answers: { 0: { text: 'x' } } }])(
    'is refused at answers when they are missing or no list: %j',
    (answer) => {
      expect(pathsOf(answer, QUESTION)).toEqual([['answers']]);
    },
  );

  it.each([[[{ choices: ['Durian'] }]], [[{ text: 'a' }, { text: 'b' }, { text: 'c' }]], [[]]])(
    'is refused at answers when they are not one per question: %j',
    (answers) => {
      expect(pathsOf({ answers }, QUESTION)).toEqual([['answers']]);
    },
  );

  it.each([null, 'Durian', {}, { choices: ['Durian'], text: 'Durian' }])(
    'is refused at the entry when it is neither choices nor a text: %j',
    (entry) => {
      const issues = issuesOf({ answers: [entry, { choices: ['Red'] }] }, QUESTION);
      expect(issues.map((issue) => issue.path)).toEqual([['answers', 0]]);
    },
  );

  it('is refused at choices when they are empty', () => {
    expect(pathsOf({ answers: [{ choices: [] }, { choices: ['Red'] }] }, QUESTION)).toEqual([
      ['answers', 0, 'choices'],
    ]);
  });

  it('is refused at a choice that is no string', () => {
    expect(
      pathsOf({ answers: [{ choices: ['Durian'] }, { choices: ['Red', 3] }] }, QUESTION),
    ).toEqual([['answers', 1, 'choices', 1]]);
  });

  it.each(['Durian', 'Purple'])(
    "is refused at a choice that is none of its question's options: %s",
    (label) => {
      expect(
        pathsOf({ answers: [{ choices: ['Durian'] }, { choices: [label] }] }, QUESTION),
      ).toEqual([['answers', 1, 'choices', 0]]);
    },
  );

  it('is refused at a choice given twice, the repeat', () => {
    expect(
      pathsOf({ answers: [{ choices: ['Durian'] }, { choices: ['Red', 'Red'] }] }, QUESTION),
    ).toEqual([['answers', 1, 'choices', 1]]);
  });

  it('is refused at choices when a question of one choice gets two', () => {
    expect(
      pathsOf({ answers: [{ choices: ['Durian', 'Mango'] }, { choices: ['Red'] }] }, QUESTION),
    ).toEqual([['answers', 0, 'choices']]);
  });

  it.each([
    ['no string', 42],
    ['empty', ''],
    ['over 100,000 characters', 'x'.repeat(100_001)],
    ['over 100,000 astral characters', '\u{1F600}'.repeat(100_001)],
  ])('is refused at a free answer that is %s', (_case, text) => {
    expect(pathsOf({ answers: [{ text }, { choices: ['Red'] }] }, QUESTION)).toEqual([
      ['answers', 0, 'text'],
    ]);
  });

  it('takes a free answer of 100,000 astral characters', () => {
    const answer = { answers: [{ text: '\u{1F600}'.repeat(100_000) }, { choices: ['Red'] }] };
    expect(checkAnswer(QUESTION, answer)).toEqual({ answer });
  });

  it.each(['allow', 'remember', 'approve'])(
    "is refused, naming it, when it carries another kind's field: %s",
    (field) => {
      const issues = issuesOf(
        { answers: [{ choices: ['Durian'] }, { choices: ['Red'] }], [field]: true },
        QUESTION,
      );
      expect(issues).toHaveLength(1);
      expect(issues[0]?.message).toContain(field);
    },
  );

  it('is refused only for the entry that does not fit when the count is wrong too', () => {
    expect(pathsOf({ answers: [{ choices: [] }] }, QUESTION)).toEqual([['answers', 0, 'choices']]);
  });

  it('takes a field given as undefined as absent, and leaves it out', () => {
    const answers = [
      { choices: ['Durian'], text: undefined },
      { text: 'x', choices: undefined },
    ];
    expect(checkAnswer(QUESTION, { answers, approve: undefined })).toEqual({
      answer: { answers: [{ choices: ['Durian'] }, { text: 'x' }] },
    });
  });

  it('gives each issue a path and a message', () => {
    for (const issue of issuesOf({ answers: [{ choices: [] }, { text: '' }] }, QUESTION)) {
      expect(issue).toEqual({ path: expect.any(Array), message: expect.any(String) });
    }
  });
});

describe("a plan's answer", () => {
  it.each([
    { approve: true },
    { approve: true, mode: 'acceptEdits' },
    { approve: true, mode: 'turbo' },
    { approve: false },
    { approve: false, message: 'Keep the old API.' },
  ])('takes %j as it is', (answer) => {
    expect(checkAnswer(PLAN, answer)).toEqual({ answer });
  });

  it.each([{}, { approve: 'yes' }, { approve: 1 }, { mode: 'auto' }])(
    'is refused at approve when it is missing or no boolean: %j',
    (answer) => {
      expect(pathsOf(answer, PLAN)).toEqual([['approve']]);
    },
  );

  it.each([
    [{ approve: true, message: 'Go.' }, ['message']],
    [{ approve: false, mode: 'auto' }, ['mode']],
    [{ approve: true, mode: '' }, ['mode']],
    [{ approve: true, mode: 3 }, ['mode']],
  ])('is refused at the field the other branch takes or that does not fit: %j', (answer, path) => {
    expect(pathsOf(answer, PLAN)).toEqual([path]);
  });

  it.each([
    ['empty', ''],
    ['over 100,000 characters', 'x'.repeat(100_001)],
    ['over 100,000 astral characters', '\u{1F600}'.repeat(100_001)],
  ])("is refused at a rejection's message that is %s", (_case, message) => {
    expect(pathsOf({ approve: false, message }, PLAN)).toEqual([['message']]);
  });

  it.each(['allow', 'answers', 'remember'])(
    "is refused, naming it, when it carries another kind's field: %s",
    (field) => {
      const issues = issuesOf({ approve: true, [field]: true }, PLAN);
      expect(issues).toHaveLength(1);
      expect(issues[0]?.message).toContain(field);
    },
  );

  it.each([
    [{ approve: true, mode: undefined }, { approve: true }],
    [{ approve: false, message: undefined }, { approve: false }],
  ])('takes a field given as undefined as absent, and leaves it out: %j', (answer, taken) => {
    expect(checkAnswer(PLAN, answer)).toEqual({ answer: taken });
  });

  it('gives each issue a path and a message', () => {
    for (const issue of issuesOf({ approve: false, message: '' }, PLAN)) {
      expect(issue).toEqual({ path: expect.any(Array), message: expect.any(String) });
    }
  });
});

describe('an answer of another kind than its ask', () => {
  it.each([
    [PLAN, { answers: [{ choices: ['Durian'] }] }, 'answers'],
    [QUESTION, { approve: true }, 'approve'],
    [QUESTION, { allow: true }, 'allow'],
    [PERMISSION, { approve: true }, 'approve'],
  ] as const)(
    'is refused by the shape of the ask, naming the foreign field: %#',
    (ask, answer, field) => {
      const issues = issuesOf(answer, ask);
      expect(issues).toHaveLength(1);
      expect(issues[0]?.message).toContain(field);
    },
  );
});

/** A form's input request: a field of every shape. */
const FORM: InputAsk = {
  ...CORE,
  id: 'f',
  kind: 'input',
  server: 'elicit',
  message: 'Tell me about the house.',
  form: {
    type: 'object',
    properties: {
      roof: { type: 'string', enum: ['flat', 'pitched'], default: 'flat' },
      floors: { type: 'integer', minimum: 1, maximum: 5 },
      garden: { type: 'boolean' },
      name: { type: 'string', maxLength: 40 },
      nick: { type: 'string', minLength: 2 },
      essay: { type: 'string', maxLength: 200_000 },
      mail: { type: 'string', format: 'email' },
      site: { type: 'string', format: 'uri' },
      day: { type: 'string', format: 'date' },
      at: { type: 'string', format: 'date-time' },
      size: {
        type: 'string',
        oneOf: [
          { const: 'small', title: 'Small' },
          { const: 'large', title: 'Large' },
        ],
      },
      colours: {
        type: 'array',
        items: { type: 'string', enum: ['red', 'green', 'blue'] },
        minItems: 1,
        maxItems: 2,
      },
      tags: {
        type: 'array',
        items: {
          anyOf: [
            { const: 'a', title: 'A' },
            { const: 'b', title: 'B' },
          ],
        },
      },
      ratio: { type: 'number', minimum: 0, maximum: 1 },
    },
    required: ['roof'],
  },
};

/** A URL's input request. */
const LINK: InputAsk = {
  ...CORE,
  id: 'l',
  kind: 'input',
  server: 'elicit',
  message: 'Open the page.',
  url: 'https://example.com/connect',
};

/** A form of no fields. */
const EMPTY: InputAsk = { ...FORM, id: 'e', form: { type: 'object', properties: {} } };

/** An accept to the form with these values beside the required roof. */
const accept = (values: Record<string, unknown>) => ({
  action: 'accept',
  values: { roof: 'flat', ...values },
});

describe("an input request's answer", () => {
  it.each([
    [FORM, accept({ floors: 3, garden: true, name: 'Ann', size: 'large', colours: ['red'] })],
    [
      FORM,
      accept({
        nick: 'Al',
        essay: 'Long.',
        mail: 'a@b.co',
        site: 'https://example.com/x',
        day: '2028-02-29',
        at: '2026-11-29T10:00:00Z',
        tags: ['a', 'b'],
        ratio: 0.5,
      }),
    ],
    [FORM, { action: 'accept', values: { roof: 'pitched' } }],
    [FORM, { action: 'decline' }],
    [FORM, { action: 'cancel' }],
    [LINK, { action: 'accept' }],
    [LINK, { action: 'decline' }],
    [EMPTY, { action: 'accept', values: {} }],
  ] as const)('takes %#: %j as it is', (ask, answer) => {
    expect(checkAnswer(ask, answer)).toEqual({ answer });
  });

  it.each([null, 'accept', 1, ['accept']])('is refused when it is no object: %j', (answer) => {
    expect(pathsOf(answer, FORM)).toEqual([[]]);
  });

  it.each([{}, { action: 'ok' }, { action: true }])(
    'is refused at action when it names none of the three: %j',
    (answer) => {
      expect(pathsOf(answer, FORM)).toEqual([['action']]);
    },
  );

  it.each([
    [FORM, 'decline'],
    [FORM, 'cancel'],
    [LINK, 'decline'],
    [LINK, 'cancel'],
  ] as const)('is refused when a %# %s carries values, naming them', (ask, action) => {
    const issues = issuesOf({ action, values: { roof: 'flat' } }, ask);
    expect(issues.map(({ path }) => path)).toEqual([['values']]);
    expect(issues[0]?.message).toContain('values');
  });

  it.each([[], null, 'flat', 1])(
    "is refused when an accept's values are no object: %j",
    (values) => {
      expect(pathsOf({ action: 'accept', values }, FORM)).toEqual([['values']]);
    },
  );

  it("is refused when a form's accept has no values", () => {
    expect(pathsOf({ action: 'accept' }, FORM)).toEqual([['values']]);
  });

  it.each([{}, { roof: 'flat' }])("is refused when a URL's accept carries values: %j", (values) => {
    const issues = issuesOf({ action: 'accept', values }, LINK);
    expect(issues).toEqual([{ path: ['values'], message: 'A URL request takes no values.' }]);
  });

  it('is refused at a value for a field the form does not have', () => {
    expect(pathsOf(accept({ colour: 'red' }), FORM)).toEqual([['values', 'colour']]);
  });

  it('is refused at a required field left out', () => {
    expect(pathsOf({ action: 'accept', values: { floors: 2 } }, FORM)).toEqual([
      ['values', 'roof'],
    ]);
  });

  it.each([
    ['roof', 1],
    ['floors', '2'],
    ['garden', 'true'],
    ['name', 7],
    ['colours', 'red'],
    ['ratio', '0.5'],
  ])('is refused at a value of the wrong type: %s %j', (field, value) => {
    expect(pathsOf({ action: 'accept', values: { roof: 'flat', [field]: value } }, FORM)).toEqual([
      ['values', field],
    ]);
  });

  it.each([
    ['floors', 0, false],
    ['floors', 6, false],
    ['floors', 1, true],
    ['floors', 5, true],
    ['floors', 2.5, false],
    ['ratio', 0.5, true],
    ['ratio', Number.POSITIVE_INFINITY, false],
    ['ratio', Number.NaN, false],
  ])(
    'checks a number within its bounds, a whole one for an integer: %s %d',
    (field, value, taken) => {
      expect(pathsOf(accept({ [field]: value }), FORM)).toEqual(taken ? [] : [['values', field]]);
    },
  );

  it.each([
    ['name', 'x'.repeat(40), true],
    ['name', 'x'.repeat(41), false],
    ['name', '😀'.repeat(40), true],
    ['nick', 'x', false],
    ['nick', '😀'.repeat(2), true],
  ])("counts a text's length in code points: %s of %#", (field, value, taken) => {
    expect(pathsOf(accept({ [field]: value }), FORM)).toEqual(taken ? [] : [['values', field]]);
  });

  it.each([
    ['nick', 'x'.repeat(100_001), false],
    ['nick', '😀'.repeat(100_001), false],
    ['nick', '😀'.repeat(100_000), true],
    ['essay', 'x'.repeat(100_001), false],
    ['essay', '😀'.repeat(100_001), false],
    ['essay', 'x'.repeat(100_000), true],
  ])(
    'holds a text to 100,000 code points, whatever its form allows: %s %#',
    (field, value, taken) => {
      expect(pathsOf(accept({ [field]: value }), FORM)).toEqual(taken ? [] : [['values', field]]);
    },
  );

  it.each([
    ['roof', 'domed', false],
    ['size', 'medium', false],
    ['size', 'small', true],
    ['size', 'Small', false],
  ])('takes only a choice offered, by its value: %s %j', (field, value, taken) => {
    expect(pathsOf(accept({ [field]: value }), FORM)).toEqual(taken ? [] : [['values', field]]);
  });

  it.each([
    [
      ['red', 'purple'],
      ['values', 'colours', 1],
    ],
    [
      [1, 'red'],
      ['values', 'colours', 0],
    ],
    [
      ['red', 'red'],
      ['values', 'colours', 1],
    ],
  ])(
    'is refused at a choice among several that is not offered, no text, or given twice: %j',
    (colours, path) => {
      expect(pathsOf(accept({ colours }), FORM)).toEqual([path]);
    },
  );

  it('is refused at a titled choice among several that is not offered', () => {
    expect(pathsOf(accept({ tags: ['a', 'c'] }), FORM)).toEqual([['values', 'tags', 1]]);
  });

  it.each([[[]], [['red', 'green', 'blue']]])(
    'is refused at several choices under or over their count: %j',
    (colours) => {
      expect(pathsOf(accept({ colours }), FORM)).toEqual([['values', 'colours']]);
    },
  );

  it.each([
    ['a@b.co', true],
    ['ab.co', false],
    ['a@@b.co', false],
    ['a@b@c.co', false],
    ['@b.co', false],
    ['a@bco', false],
    ['a b@c.co', false],
  ])('checks an email: %j', (mail, taken) => {
    expect(pathsOf(accept({ mail }), FORM)).toEqual(taken ? [] : [['values', 'mail']]);
  });

  it.each([
    ['https://example.com/x', true],
    ['mailto:a@b.co', true],
    ['/relative', false],
    ['example.com', false],
    ['', false],
  ])('checks a URI: %j', (site, taken) => {
    expect(pathsOf(accept({ site }), FORM)).toEqual(taken ? [] : [['values', 'site']]);
  });

  it.each([
    ['2028-02-29', true],
    ['2026-02-29', false],
    // Years below 100 are years of their own, not 1900 to 1999.
    ['0099-05-01', true],
    ['0099-02-29', false],
    ['2026-13-01', false],
    ['2026-1-01', false],
    ['2026-11-31', false],
    ['2026-11-29T00:00:00Z', false],
  ])('checks a date, a real day: %j', (day, taken) => {
    expect(pathsOf(accept({ day }), FORM)).toEqual(taken ? [] : [['values', 'day']]);
  });

  it.each([
    ['2026-11-29T10:00:00Z', true],
    ['2026-11-29T10:00:00.5+07:00', true],
    ['0050-01-01T00:00:00Z', true],
    ['2026-11-29T10:00:00', false],
    ['2026-11-29 10:00', false],
    ['2026-02-30T10:00:00Z', false],
    ['2026-11-29T25:00:00Z', false],
  ])('checks a date and time with its zone: %j', (at, taken) => {
    expect(pathsOf(accept({ at }), FORM)).toEqual(taken ? [] : [['values', 'at']]);
  });

  it("gives one issue per field, in the form's order", () => {
    const answer = { action: 'accept', values: { colours: ['red', 'pink'], floors: 9 } };
    expect(pathsOf(answer, FORM)).toEqual([
      ['values', 'roof'],
      ['values', 'floors'],
      ['values', 'colours', 1],
    ]);
  });

  it('checks the values against the form only once the answer has its shape', () => {
    expect(pathsOf({ action: 'decline', values: { roof: 'domed' } }, FORM)).toEqual([['values']]);
  });

  it('fills no default: a required field left out is refused though the form gives it one', () => {
    expect(pathsOf({ action: 'accept', values: { floors: 2 } }, FORM)).toEqual([
      ['values', 'roof'],
    ]);
  });

  it('takes a field given as undefined as absent', () => {
    expect(checkAnswer(FORM, { action: 'decline', values: undefined })).toEqual({
      answer: { action: 'decline' },
    });
  });

  it('reads only the values given: a field named as an inherited one (`constructor`) left out is absent', () => {
    const ask: InputAsk = {
      ...FORM,
      form: { type: 'object', properties: { constructor: { type: 'string' as const } } },
    };

    expect(pathsOf({ action: 'accept', values: {} }, ask)).toEqual([]);
    expect(pathsOf({ action: 'accept', values: { constructor: 1 } }, ask)).toEqual([
      ['values', 'constructor'],
    ]);
  });

  it('checks a field named `__proto__` as any other, required or given', () => {
    const form = readInputForm(
      JSON.parse(
        '{"type":"object","properties":{"__proto__":{"type":"integer"}},"required":["__proto__"]}',
      ),
    );
    const ask: InputAsk = { ...FORM, form: form as InputForm };

    expect(Object.keys(ask.form?.properties ?? {})).toEqual(['__proto__']);
    expect(pathsOf({ action: 'accept', values: {} }, ask)).toEqual([['values', '__proto__']]);
    expect(pathsOf(JSON.parse('{"action":"accept","values":{"__proto__":"x"}}'), ask)).toEqual([
      ['values', '__proto__'],
    ]);
    expect(pathsOf(JSON.parse('{"action":"accept","values":{"__proto__":2}}'), ask)).toEqual([]);
  });

  it('gives every issue a path and a message', () => {
    for (const issue of issuesOf(accept({ floors: 'x', colours: ['x'], at: 'x' }), FORM)) {
      expect(issue).toEqual({ path: expect.any(Array), message: expect.any(String) });
    }
  });
});

describe("an answer of another kind than an input request, or an input request's to another kind", () => {
  it.each([
    [FORM, { allow: true }, 'allow'],
    [FORM, { approve: true }, 'approve'],
    [FORM, { answers: [] }, 'answers'],
    [PERMISSION, { action: 'accept' }, 'action'],
    [QUESTION, { action: 'accept' }, 'action'],
    [PLAN, { action: 'accept' }, 'action'],
  ] as const)('is refused at the answer, naming the foreign field: %#', (ask, answer, field) => {
    const issues = issuesOf(answer, ask);
    expect(issues.map(({ path }) => path)).toEqual([[]]);
    expect(issues[0]?.message).toContain(field);
  });
});
