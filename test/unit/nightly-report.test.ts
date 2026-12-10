import { describe, expect, it } from 'vitest';
import { type AgentRun, type MinimumRun, nightlyReport } from '../../ci/nightly-report.ts';
import type { BehaviorResult, ContractResults } from '../contract/results.ts';

const PLACE = {
  ref: 'main',
  commit: '0123456789abcdef0123',
  url: 'https://github.com/o/r/actions/runs/1',
};

const RUNNER = {
  platform: 'linux',
  os: 'Ubuntu 26.04 LTS',
  kernel: '6.17.0-1004-azure',
  arch: 'x64',
  tmux: '3.6',
} as const;
const MINIMUM_MACHINE = { ...RUNNER, os: 'Ubuntu 22.04.5 LTS', tmux: '3.2a' } as const;

function run(
  version: string,
  failed: readonly number[],
  otherFailures: readonly string[] = [],
  machine: ContractResults['machine'] = RUNNER,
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
    machine,
  };
  return { version, results };
}

/** The pinned agent's run on the machine of the cockpit's minimum tmux. */
function minimum(
  failed: readonly number[] = [],
  { tmux = '3.2a', jobFailed = false }: { tmux?: string; jobFailed?: boolean } = {},
): MinimumRun {
  return {
    ...run('2.1.332', failed, [], { ...MINIMUM_MACHINE, tmux }),
    minimumTmux: '3.2a',
    jobFailed,
  };
}

describe("the nightly run's report", () => {
  it('open no issue when every row passed on each run, and count them in the summary', () => {
    const report = nightlyReport(
      { pinned: run('2.1.332', []), newest: run('2.1.337', []), minimum: minimum() },
      PLACE,
    );

    expect(report.issue).toBeUndefined();
    expect(report.summary).toContain(
      "Every row passed on each run: 3 behaviors on 2.1.337, and on tmux 3.2a, the cockpit's minimum.",
    );
    expect(report.summary).toContain('on `main` at 0123456789ab');
  });

  it('tell a row failed on the newest release alone as changed with it, under a title naming it', () => {
    const report = nightlyReport(
      { pinned: run('2.1.332', []), newest: run('2.1.337', [2]), minimum: minimum() },
      PLACE,
    );

    expect(report.issue?.title).toBe('Nightly contract run: Claude Code 2.1.337');
    expect(report.issue?.body).toContain(
      '### Changed with 2.1.337: pass on the pinned 2.1.332, fail on 2.1.337\n\n- 2 — Row 2\n',
    );
    expect(report.issue?.body).not.toContain('too');
    expect(report.summary).toBe(report.issue?.body);
  });

  it('tell a row failed on both as failing on the pinned agent too', () => {
    const report = nightlyReport(
      { pinned: run('2.1.332', [3]), newest: run('2.1.337', [3]), minimum: minimum() },
      PLACE,
    );

    expect(report.issue?.body).toContain(
      "### Failing on the pinned 2.1.332 too: not this release's doing\n\n- 3 — Row 3\n",
    );
    expect(report.issue?.body).not.toContain('Changed with');
  });

  it('tell a row failed on the pinned agent alone', () => {
    const report = nightlyReport(
      { pinned: run('2.1.332', [1]), newest: run('2.1.337', []), minimum: minimum() },
      PLACE,
    );

    expect(report.issue?.body).toContain(
      '### Failing on the pinned 2.1.332 alone\n\n- 1 — Row 1\n',
    );
  });

  it('class a failed test that names no behavior as a row is, by its title', () => {
    const check = 'the hook receiver registers every hook event the pinned agent has';
    const report = nightlyReport(
      { pinned: run('2.1.332', []), newest: run('2.1.337', [], [check]), minimum: minimum() },
      PLACE,
    );

    expect(report.issue?.body).toContain(`- ${check}\n`);
    expect(report.issue?.body).toContain('### Changed with 2.1.337');
  });

  it("open an issue when the newest release's run left no results, naming its version", () => {
    const report = nightlyReport(
      {
        pinned: run('2.1.332', []),
        newest: { version: '2.1.337', results: undefined },
        minimum: minimum(),
      },
      PLACE,
    );

    expect(report.issue?.title).toBe('Nightly contract run: Claude Code 2.1.337');
    expect(report.issue?.body).toContain(
      '### No results\n\n- 2.1.337: the run left no results; its rows are not known.\n',
    );
  });

  it('title the issue of a run on another branch with the branch', () => {
    const report = nightlyReport(
      { pinned: run('2.1.332', []), newest: run('2.1.337', [2]), minimum: minimum() },
      { ...PLACE, ref: 'nightly-forced-fail' },
    );

    expect(report.issue?.title).toBe(
      'Nightly contract run on nightly-forced-fail: Claude Code 2.1.337',
    );
  });

  it('name the machine each run ran on, in the summary, for the release to state', () => {
    const report = nightlyReport(
      { pinned: run('2.1.332', []), newest: run('2.1.337', []), minimum: minimum() },
      PLACE,
    );

    expect(report.summary).toContain(
      [
        'Machines:',
        '',
        '- the pinned 2.1.332: Ubuntu 26.04 LTS, tmux 3.6 (linux, x64)',
        '- the newest 2.1.337: Ubuntu 26.04 LTS, tmux 3.6 (linux, x64)',
        '- the pinned 2.1.332 on the minimum machine: Ubuntu 22.04.5 LTS, tmux 3.2a (linux, x64)',
        '',
      ].join('\n'),
    );
  });

  it("tell a row failed on the minimum machine alone, as tmux's", () => {
    const report = nightlyReport(
      { pinned: run('2.1.332', []), newest: run('2.1.337', []), minimum: minimum([2]) },
      PLACE,
    );

    expect(report.issue?.title).toBe('Nightly contract run: Claude Code 2.1.337');
    expect(report.issue?.body).toContain(
      "### Failing on tmux 3.2a, the cockpit's minimum, alone: pass on the pinned 2.1.332 on CI's runner\n\n- 2 — Row 2\n",
    );
    expect(report.issue?.body).not.toContain('Changed with');
  });

  it("tell a row failed on the pinned agent on both machines once, as the pinned agent's", () => {
    const report = nightlyReport(
      { pinned: run('2.1.332', [1]), newest: run('2.1.337', []), minimum: minimum([1]) },
      PLACE,
    );

    expect(report.issue?.body).toContain(
      '### Failing on the pinned 2.1.332 alone\n\n- 1 — Row 1\n',
    );
    expect(report.issue?.body).not.toContain("the cockpit's minimum, alone");
  });

  it("open an issue when the minimum machine ran another tmux than the cockpit's minimum", () => {
    const report = nightlyReport(
      {
        pinned: run('2.1.332', []),
        newest: run('2.1.337', []),
        minimum: minimum([], { tmux: '3.4' }),
      },
      PLACE,
    );

    expect(report.issue?.body).toContain(
      "### The minimum machine ran tmux 3.4, not the cockpit's minimum, 3.2a: its rows prove nothing of 3.2a\n",
    );
  });

  it("open an issue when the minimum machine's run failed with no row failed: its integration tests or its set-up", () => {
    const report = nightlyReport(
      {
        pinned: run('2.1.332', []),
        newest: run('2.1.337', []),
        minimum: minimum([], { jobFailed: true }),
      },
      PLACE,
    );

    expect(report.issue?.body).toContain(
      "### The minimum machine's run failed outside its contract rows: its integration tests or its set-up, in the run's log\n",
    );
  });

  it("open an issue when the minimum machine's run left no results", () => {
    const report = nightlyReport(
      {
        pinned: run('2.1.332', []),
        newest: run('2.1.337', []),
        minimum: { ...minimum([], { jobFailed: true }), results: undefined },
      },
      PLACE,
    );

    expect(report.issue?.body).toContain(
      '### No results\n\n- 2.1.332 on the minimum machine: the run left no results; its rows are not known.\n',
    );
    expect(report.issue?.body).not.toContain('outside its contract rows');
  });

  it('tell results that name no machine apart from no results, and a minimum machine of no tmux known', () => {
    const { machine: _, ...withoutMachine } = minimum().results as ContractResults;
    const report = nightlyReport(
      {
        pinned: run('2.1.332', []),
        newest: { version: '2.1.337', results: undefined },
        minimum: { ...minimum(), results: withoutMachine as ContractResults },
      },
      PLACE,
    );

    expect(report.summary).toContain('- the newest 2.1.337: no results\n');
    expect(report.summary).toContain(
      '- the pinned 2.1.332 on the minimum machine: no machine recorded\n',
    );
    expect(report.issue?.body).toContain(
      "### The minimum machine ran tmux unknown, not the cockpit's minimum, 3.2a",
    );
  });
});
