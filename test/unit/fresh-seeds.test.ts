import { describe, expect, it } from 'vitest';
import { findingOf, resultsOf, summaryOf, variablesFor } from '../../ci/fresh-seeds.ts';
import { GENERATED_TESTS, runOf } from '../support/generated-tests.ts';

const { interleavings, historySeam } = GENERATED_TESTS;

const REPLAY_BY_PATH =
  "INTERLEAVINGS_SEED=1305179908 INTERLEAVINGS_PATH=2:0:0:0:0:2:4:7:6:6:8:9:5:5:5:5 INTERLEAVINGS_REPLAY_PATH='///L:P' pnpm test test/unit/session-interleavings.test.ts";
const REPLAY_BY_COUNT =
  'HISTORY_SEAM_SEED=-9 HISTORY_SEAM_RUNS=4000 pnpm test test/unit/activity-history-seam.test.ts';

describe('the variables of a fresh seed', () => {
  it.each(Object.entries(GENERATED_TESTS))(
    'give the test its seed, 4000 sequences and no path, whatever a replay left in the shell: %s',
    (_name, test) => {
      const left = {
        [`${test.variables}_SEED`]: '5',
        [`${test.variables}_RUNS`]: '5',
        [`${test.variables}_PATH`]: '5:0',
        [`${test.variables}_REPLAY_PATH`]: '//1:H',
      };

      expect(runOf(test, { ...left, ...variablesFor({ test, seed: -9 }) })).toEqual({
        seed: -9,
        sequences: 4000,
      });
    },
  );
});

describe('the finding of a fresh seed that failed', () => {
  // The lines around the command, as vitest printed a real failure.
  it.each([
    [
      'plain',
      `Hint: Enable verbose mode in order to have the list of all failing values encountered during the run

Replay: ${REPLAY_BY_PATH}
 ❯ checkGenerated test/support/generated-tests.ts:100:9`,
    ],
    [
      'colored',
      `Hint: Enable verbose mode in order to have the list of all failing values encountered during the run

Replay: ${REPLAY_BY_PATH}\x1b[39m
\x1b[36m \x1b[2m❯\x1b[22m checkGenerated test/support/generated-tests.ts:\x1b[2m100:9\x1b[22m\x1b[39m`,
    ],
  ])('has the whole command the test printed, from output that is %s', (_kind, output) => {
    expect(findingOf({ test: interleavings, seed: 1305179908, output })).toEqual({
      test: interleavings,
      seed: 1305179908,
      command: REPLAY_BY_PATH,
    });
  });

  it('has a command that tries all its sequences again when the test printed none', () => {
    const output = 'Error: Test timed out in 95000ms.';

    expect(findingOf({ test: historySeam, seed: -9, output })).toEqual({
      test: historySeam,
      seed: -9,
      command: REPLAY_BY_COUNT,
    });
  });
});

describe('the results a run on fresh seeds keeps', () => {
  it('tell each seed failed, passed or not ended, each with the command that runs it again', () => {
    const [failed, passed, hung] = [
      { test: interleavings, seed: 1305179908 },
      { test: interleavings, seed: -9 },
      { test: historySeam, seed: -9 },
    ] as const;

    expect(
      resultsOf([failed, passed, hung], [passed], [{ ...failed, command: REPLAY_BY_PATH }]),
    ).toEqual([
      { result: 'failed', command: REPLAY_BY_PATH },
      {
        result: 'passed',
        command:
          'INTERLEAVINGS_SEED=-9 INTERLEAVINGS_RUNS=4000 pnpm test test/unit/session-interleavings.test.ts',
      },
      { result: 'not ended', command: REPLAY_BY_COUNT },
    ]);
  });
});

describe('the summary of a run on fresh seeds', () => {
  const trials = [
    { test: interleavings, seed: 1305179908 },
    { test: interleavings, seed: 8 },
    { test: historySeam, seed: -9 },
  ];

  it('counts the seeds and gives the command of every one that failed', () => {
    const findings = [
      { test: interleavings, seed: 1305179908, command: REPLAY_BY_PATH },
      { test: historySeam, seed: -9, command: REPLAY_BY_COUNT },
    ];

    expect(summaryOf(trials, findings)).toBe(
      `3 seeds of 4000 sequences each, 2 failed. Replay each:\n  ${REPLAY_BY_PATH}\n  ${REPLAY_BY_COUNT}`,
    );
  });

  it('is the counts alone when none failed', () => {
    expect(summaryOf(trials, [])).toBe('3 seeds of 4000 sequences each, 0 failed.');
  });
});
