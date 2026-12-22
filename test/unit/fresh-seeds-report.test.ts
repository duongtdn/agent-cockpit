import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RESULTS_FILE, type SeedResult } from '../../ci/fresh-seeds.ts';
import { freshSeedsIssue } from '../../ci/fresh-seeds-report.ts';

const root = new URL('../../', import.meta.url);

const PLACE = {
  ref: 'main',
  commit: '0123456789abcdef0123',
  url: 'https://github.com/o/r/actions/runs/1',
};
const FAILED: SeedResult = { result: 'failed', command: 'A_SEED=1 A_PATH=2:0 pnpm test a.test.ts' };
const PASSED: SeedResult = { result: 'passed', command: 'A_SEED=2 A_RUNS=9 pnpm test a.test.ts' };
const NOT_ENDED: SeedResult = {
  result: 'not ended',
  command: 'B_SEED=3 B_RUNS=9 pnpm test b.test.ts',
};

describe('the issue of a failed run on fresh seeds', () => {
  it('gives the command of each seed that failed, and of each that had not ended, apart', () => {
    const { body } = freshSeedsIssue(
      { results: [FAILED, PASSED, NOT_ENDED], job: 'failure' },
      PLACE,
    );

    expect(body).toBe(
      [
        'The generated tests ran on fresh random seeds, on `main` at 0123456789ab; ' +
          'the job ended as `failure`: https://github.com/o/r/actions/runs/1',
        '',
        '### 1 of 3 seeds failed; each again, at that commit',
        '',
        '```sh',
        FAILED.command,
        '```',
        '',
        '### 1 of 3 seeds had not ended when the run was stopped; each again, at that commit',
        '',
        '```sh',
        NOT_ENDED.command,
        '```',
        '',
      ].join('\n'),
    );
  });

  it('says that a run which kept no results left none', () => {
    const { body } = freshSeedsIssue({ results: undefined, job: 'cancelled' }, PLACE);

    expect(body).toContain('the job ended as `cancelled`');
    expect(body).toContain('The run left no results');
    expect(body).not.toContain('seeds passed');
  });

  it('says that the job failed outside its seeds when every one passed', () => {
    const { body } = freshSeedsIssue({ results: [PASSED], job: 'failure' }, PLACE);

    expect(body).toContain('All 1 seeds passed: the job failed outside them');
    expect(body).not.toContain('left no results');
  });

  it('has one title on main whatever failed, and names any other branch in it', () => {
    const titleOf = (ref: string, results?: readonly SeedResult[]) =>
      freshSeedsIssue({ results, job: 'failure' }, { ...PLACE, ref }).title;

    expect(titleOf('main', [FAILED])).toBe('Nightly fresh seeds failed');
    expect(titleOf('main')).toBe('Nightly fresh seeds failed');
    expect(titleOf('next', [FAILED])).toBe('Nightly fresh seeds failed on next');
  });
});

describe('the workflow of fresh seeds', () => {
  const workflow = readFileSync(new URL('.github/workflows/fresh-seeds.yml', root), 'utf8');

  it('starts at night or by hand only: its result may change on the same code', () => {
    const [, triggers = ''] = /^on:\n((?: .*\n)+)/m.exec(workflow) ?? [];

    expect([...triggers.matchAll(/^ {2}(\w+):/gm)].map(([, name]) => name)).toEqual([
      'schedule',
      'workflow_dispatch',
    ]);
  });

  it('reports every run that did not succeed, one out of time or lost too', () => {
    expect(workflow).toContain("if: always() && needs.seeds.result != 'success'");
  });

  it('keeps the results where the script writes them', () => {
    expect(workflow).toContain(`path: ${RESULTS_FILE}\n`);
  });

  it("reports with nothing installed: the report's script imports only Node's own modules", () => {
    const report = readFileSync(new URL('ci/fresh-seeds-report.ts', root), 'utf8');
    const imported = [...report.matchAll(/^import (?!type ).* from '(.+)';$/gm)];

    expect(imported.length).toBeGreaterThan(0);
    expect(imported.map(([, name]) => name).filter((name) => !name?.startsWith('node:'))).toEqual(
      [],
    );
  });
});
