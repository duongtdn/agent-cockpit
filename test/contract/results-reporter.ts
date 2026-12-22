import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Reporter, TestModule } from 'vitest/node';
import { thisMachine } from '../support/machine-facts.ts';
import { pinnedAgentVersion } from '../support/real-agent/binary.ts';
import { sandboxStatus } from '../support/real-agent/sandbox.ts';
import { resultsOfRun } from './results.ts';

/** The package's folder, from which a run's results file is named: `test-results/`, which git ignores. */
const PACKAGE_FOLDER = new URL('../../', import.meta.url);

/**
 * A vitest reporter that writes what a run of the contract suite, or of
 * the live suite, found, each project in its file (`contract.json`,
 * `live.json`). The contract suite's: the
 * agent's version, read once from the pinned binary, and each behavior's
 * number, title and outcome, the Enters the agent lost, whether the
 * agent's sandbox could run, what a sandboxed command reached in each
 * mode measured, and the machine the run ran on. A reporter, because it sees every test of every
 * file once the run has ended, in the one process that outlives them: a
 * failed, timed-out or crashed test is recorded like any other, and no two
 * files write the results at the same time.
 */
export default class ContractResultsReporter implements Reporter {
  onTestRunEnd(modules: readonly TestModule[]): void {
    const projects = new Set(modules.map((module) => module.project.name));
    for (const project of projects) {
      const tests = modules
        .filter((module) => module.project.name === project)
        .flatMap((module) =>
          Array.from(module.children.allTests(), (test) => {
            const { lostEnters, networkReach, findings } = test.meta();
            return {
              name: test.name,
              state: test.result().state,
              lostEnters: lostEnters ?? [],
              ...(networkReach === undefined ? {} : { networkReach }),
              ...(findings === undefined ? {} : { findings }),
            };
          }),
        );
      const { file, results } = resultsOfRun(
        project,
        {
          agentVersion: pinnedAgentVersion(),
          endedAt: new Date(),
          sandbox: sandboxStatus(),
          machine: thisMachine(),
        },
        tests,
      );
      const path = fileURLToPath(new URL(file, PACKAGE_FOLDER));
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify(results, null, 2)}\n`);
    }
  }
}
