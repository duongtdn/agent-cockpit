import { describe, expect, it } from 'vitest';
import { type AgentRun, nightlyReport } from '../../ci/nightly-report.ts';
import type { BehaviorResult, ContractResults } from '../contract/results.ts';

const PLACE = {
  ref: 'main',
  commit: '0123456789abcdef0123',
  url: 'https://github.com/o/r/actions/runs/1',
};

function run(
  version: string,
  failed: readonly number[],
  otherFailures: readonly string[] = [],
): AgentRun {
  const behaviors: BehaviorResult[] = [1, 2, 3].map((number) => ({
    number,
    title: `Row ${number}`,
    result: failed.includes(number) ? 'fail' : 'pass',
  }));
  const results: ContractResults = {
    agent: 'claude-code',
    agentVersion: version,
    date: '2026-12-09T04:23:00.000Z',
    behaviors,
    otherFailures,
    lostEnters: [],
    sandbox: { available: true },
    networkByMode: [],
  };
  return { version, results };
}

describe("the nightly run's report", () => {
  it('open no issue when every row passed on both, and count them in the summary', () => {
    const report = nightlyReport(run('2.1.332', []), run('2.1.337', []), PLACE);

    expect(report.issue).toBeUndefined();
    expect(report.summary).toContain('Every row passed on both: 3 behaviors on 2.1.337.');
    expect(report.summary).toContain('on `main` at 0123456789ab');
  });

  it('tell a row failed on the newest release alone as changed with it, under a title naming it', () => {
    const report = nightlyReport(run('2.1.332', []), run('2.1.337', [2]), PLACE);

    expect(report.issue?.title).toBe('Nightly contract run: Claude Code 2.1.337');
    expect(report.issue?.body).toContain(
      '### Changed with 2.1.337: pass on the pinned 2.1.332, fail on 2.1.337\n\n- 2 — Row 2\n',
    );
    expect(report.issue?.body).not.toContain('too');
    expect(report.summary).toBe(report.issue?.body);
  });

  it('tell a row failed on both as failing on the pinned agent too', () => {
    const report = nightlyReport(run('2.1.332', [3]), run('2.1.337', [3]), PLACE);

    expect(report.issue?.body).toContain(
      "### Failing on the pinned 2.1.332 too: not this release's doing\n\n- 3 — Row 3\n",
    );
    expect(report.issue?.body).not.toContain('Changed with');
  });

  it('tell a row failed on the pinned agent alone', () => {
    const report = nightlyReport(run('2.1.332', [1]), run('2.1.337', []), PLACE);

    expect(report.issue?.body).toContain(
      '### Failing on the pinned 2.1.332 alone\n\n- 1 — Row 1\n',
    );
  });

  it('class a failed test that names no behavior as a row is, by its title', () => {
    const check = 'the hook receiver registers every hook event the pinned agent has';
    const report = nightlyReport(run('2.1.332', []), run('2.1.337', [], [check]), PLACE);

    expect(report.issue?.body).toContain(`- ${check}\n`);
    expect(report.issue?.body).toContain('### Changed with 2.1.337');
  });

  it("open an issue when the newest release's run left no results, naming its version", () => {
    const report = nightlyReport(
      run('2.1.332', []),
      { version: '2.1.337', results: undefined },
      PLACE,
    );

    expect(report.issue?.title).toBe('Nightly contract run: Claude Code 2.1.337');
    expect(report.issue?.body).toContain(
      '### No results\n\n- 2.1.337: the run left no results; its rows are not known.\n',
    );
  });

  it('title the issue of a run on another branch with the branch', () => {
    const report = nightlyReport(run('2.1.332', []), run('2.1.337', [2]), {
      ...PLACE,
      ref: 'nightly-forced-fail',
    });

    expect(report.issue?.title).toBe(
      'Nightly contract run on nightly-forced-fail: Claude Code 2.1.337',
    );
  });
});
