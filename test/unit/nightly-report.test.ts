import { describe, expect, it } from 'vitest';
import {
  type AgentRun,
  type CanaryChange,
  type CanaryFindings,
  type CanaryRun,
  type MinimumRun,
  type NightlyRuns,
  type RunPlace,
  nightlyReport as reportOf,
} from '../../ci/nightly-report.ts';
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

/** What the canary finds on a night when nothing reads differently. */
function canary(findings: Partial<CanaryFindings> | null = {}, version = '2.1.337'): CanaryRun {
  return {
    version,
    findings:
      findings === null
        ? undefined
        : {
            compared: 20,
            comparedScreens: 15,
            comparedTranscripts: 5,
            changed: [],
            noReference: [],
            notRecorded: [],
            notCompared: [],
            ...findings,
          },
  };
}

const screenChange = (name: string, newText = 'a dialog\nTrust this folder?'): CanaryChange => ({
  kind: 'screen',
  case: name,
  was: { shows: 'input-box' },
  is: { shows: 'dialog', dialog: 'trust-folder' },
  oldVersion: '2.1.332',
  newVersion: '2.1.337',
  oldText: '╭─────╮\n│ > │\n╰─────╯',
  newText,
});

/** The night's report, with a canary that found nothing unless the test says otherwise. */
function nightlyReport(
  runs: Omit<NightlyRuns, 'canary'> & { canary?: CanaryRun },
  place: RunPlace,
) {
  return reportOf({ canary: canary(), ...runs }, place);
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

  describe('the canary', () => {
    const green = { pinned: run('2.1.332', []), newest: run('2.1.337', []), minimum: minimum() };

    it('open an issue for a screen read differently with every row green, as its own section with the old and new text', () => {
      const report = nightlyReport(
        { ...green, canary: canary({ changed: [screenChange('box-tall-0')] }) },
        PLACE,
      );

      expect(report.issue?.title).toBe('Nightly contract run: Claude Code 2.1.337');
      const body = report.issue?.body ?? '';
      expect(body).toContain(
        "### The agent's screen for `box-tall-0` changed (Claude Code 2.1.332 -> 2.1.337)",
      );
      expect(body).toContain('╭─────╮\n│ > │\n╰─────╯');
      expect(body).toContain('a dialog\nTrust this folder?');
      expect(body).toContain('{"shows":"input-box"}');
      expect(body).toContain('{"shows":"dialog","dialog":"trust-folder"}');
      expect(report.summary).toBe(body);
    });

    it("keep a changed screen's section apart from the failed rows' sections", () => {
      const report = nightlyReport(
        {
          ...green,
          newest: run('2.1.337', [2]),
          canary: canary({ changed: [screenChange('box-tall-0')] }),
        },
        PLACE,
      );

      const body = report.issue?.body ?? '';
      const rows = body.indexOf('### Changed with 2.1.337');
      const screen = body.indexOf("### The agent's screen for");
      expect(rows).toBeGreaterThan(-1);
      expect(screen).toBeGreaterThan(rows);
      expect(body.slice(rows, screen)).toContain('- 2 — Row 2');
      expect(body.slice(screen)).not.toContain('Row 2');
    });

    it('open no issue when nothing reads differently, and say in the summary what was compared', () => {
      const report = nightlyReport(green, PLACE);

      expect(report.issue).toBeUndefined();
      expect(report.summary).toContain(
        "The canary compared 15 screens and 5 transcripts the newest agent's rows recorded with the saved ones: none reads differently.",
      );
      expect(report.summary).not.toContain("The agent's screen");
    });

    it('count a canary that left no findings as a run with no results, and open the issue', () => {
      const report = nightlyReport({ ...green, canary: canary(null) }, PLACE);

      expect(report.issue?.body).toContain(
        "### No results\n\n- the canary on 2.1.337: it left no findings; the agent's screens were not compared with the saved ones.\n",
      );
    });

    it('tell the later screens by name only when the first take the body to its bound, the body under 65,536', () => {
      const wide = 'x'.repeat(5_000);
      const changed = Array.from({ length: 30 }, (_, at) => screenChange(`box-${at}`, wide));

      const report = nightlyReport({ ...green, canary: canary({ changed }) }, PLACE);

      const body = report.issue?.body ?? '';
      expect(body.length).toBeLessThan(65_536);
      expect(body).toContain("### The agent's screen for `box-0` changed");
      expect(body).not.toContain("### The agent's screen for `box-29` changed");
      expect(body).toMatch(/### Canary: \d+ more changed, named only/);
      expect(body).toContain('- the screen for `box-29`');
      expect(body).toContain('canary-claude-code-2.1.337');
    });

    it('tell a transcript read differently by both readings, with no entries', () => {
      const change: CanaryChange = {
        kind: 'transcript',
        case: 'interrupts',
        was: { interruptions: 2 },
        is: { interruptions: 1 },
        oldVersion: '2.1.332',
        newVersion: '2.1.337',
      };

      const report = nightlyReport({ ...green, canary: canary({ changed: [change] }) }, PLACE);

      const body = report.issue?.body ?? '';
      expect(body).toContain(
        "### The agent's transcript for `interrupts` changed (Claude Code 2.1.332 -> 2.1.337)",
      );
      expect(body).toContain('{"interruptions":2}');
      expect(body).toContain('{"interruptions":1}');
      expect(body).toContain('canary-claude-code-2.1.337');
      expect(body).not.toContain('```');
    });

    it('list the cases not recorded and the cases with no reference apart from the changes, and open no issue for them', () => {
      const report = nightlyReport(
        { ...green, canary: canary({ notRecorded: ['panel-cost-0'], noReference: ['box-new-0'] }) },
        PLACE,
      );

      expect(report.issue).toBeUndefined();
      expect(report.summary).toContain(
        '### Canary: not recorded this night, so not compared with the saved one\n\n- `panel-cost-0`\n',
      );
      expect(report.summary).toContain(
        '### Canary: no earlier saved one to compare with\n\n- `box-new-0`\n',
      );
      expect(report.summary).not.toContain("The agent's screen");
    });

    it('list the cases left out of the comparison with their reasons, on a clean night and on a night with an issue', () => {
      const notCompared = [{ case: 'interrupts', reason: 'its row records one scenario' }];
      const heading =
        '### Canary: left out of the comparison, until their rows record what the saved one holds\n\n- `interrupts`: its row records one scenario\n';

      const clean = nightlyReport({ ...green, canary: canary({ notCompared }) }, PLACE);
      const changed = nightlyReport(
        { ...green, canary: canary({ notCompared, changed: [screenChange('box-0')] }) },
        PLACE,
      );

      expect(clean.issue).toBeUndefined();
      expect(clean.summary).toContain(heading);
      expect(changed.issue?.body).toContain(heading);
    });

    it('fence a screen with a longer fence than any run of backticks it holds', () => {
      const report = nightlyReport(
        { ...green, canary: canary({ changed: [screenChange('box-0', 'a ``` b')] }) },
        PLACE,
      );

      expect(report.issue?.body).toContain('````\na ``` b\n````');
    });
  });
});
