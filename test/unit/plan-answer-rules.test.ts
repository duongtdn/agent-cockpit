import { describe, expect, it } from 'vitest';
import { answerRulesOf } from '../../src/server/asks/answer-rules.ts';
import type { SessionNetwork } from '../../src/server/driver.ts';
import type { Ask, AskAnswer } from '../../src/shared/ask.ts';

const CORE = { id: 'a', key: 'k', answerable: 'app', since: '2026-11-28T00:00:00.000Z' } as const;
const PERMISSION: Ask = { ...CORE, kind: 'permission', tool: 'Bash', input: { command: 'ls' } };
const QUESTION: Ask = {
  ...CORE,
  kind: 'question',
  questions: [{ text: 'Which?', options: [{ label: 'A' }], multiple: false }],
};
const PLAN: Ask = { ...CORE, kind: 'plan', plan: '# Plan' };

const REASON = 'In acceptEdits, the agent writes files unasked.';

/** A driver whose agent goes on, after a plan, in these modes, each with its reach. */
const MODES_AFTER_PLAN: Readonly<Record<string, SessionNetwork>> = {
  default: { reach: 'confined' },
  acceptEdits: { reach: 'open', accepted: false, reason: REASON },
  auto: { reach: 'open', accepted: true, reason: 'Accepted.' },
};

const driver = { modeAfterPlan: (mode: string) => MODES_AFTER_PLAN[mode] };
const authorize = () => true;

/** The issues the rules give of a cockpit opened beyond loopback (`authorize`). */
function issuesOf(ask: Ask, answer: AskAnswer) {
  return answerRulesOf(driver, authorize)(ask, answer);
}

describe("the cockpit's own rules on an answer", () => {
  it.each([
    [PERMISSION, { allow: true }],
    [QUESTION, { answers: [{ choices: ['A'] }] }],
    [PLAN, { approve: false }],
    [PLAN, { approve: true }],
  ] as const)('give nothing for an answer that sets no mode: %#', (ask, answer) => {
    expect(issuesOf(ask, answer)).toEqual([]);
  });

  it.each(['plan', 'bypassPermissions', 'turbo'])(
    'refuse at mode a mode the agent does not go on in after a plan: %s',
    (mode) => {
      const issues = issuesOf(PLAN, { approve: true, mode });
      expect(issues).toEqual([{ path: ['mode'], message: expect.stringContaining(mode) }]);
      expect(issues[0]?.message).toContain('does not go on in');
    },
  );

  it("refuse at mode an open mode not accepted when the cockpit is opened beyond loopback, saying the driver's reason", () => {
    expect(issuesOf(PLAN, { approve: true, mode: 'acceptEdits' })).toEqual([
      { path: ['mode'], message: expect.stringContaining(REASON) },
    ]);
  });

  it('take an open mode on loopback alone, or accepted', () => {
    const onLoopback = answerRulesOf(driver, undefined);
    expect(onLoopback(PLAN, { approve: true, mode: 'acceptEdits' })).toEqual([]);
    expect(issuesOf(PLAN, { approve: true, mode: 'auto' })).toEqual([]);
  });

  it('take a confined mode beyond loopback', () => {
    expect(issuesOf(PLAN, { approve: true, mode: 'default' })).toEqual([]);
  });
});
