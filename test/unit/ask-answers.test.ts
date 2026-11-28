import { describe, expect, it } from 'vitest';
import { checkAnswer } from '../../src/server/asks/answers.ts';
import type { Ask, PermissionAsk, PlanAsk, QuestionAsk } from '../../src/shared/ask.ts';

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
