import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { beforeEach } from 'vitest';
import type { ExampleApp } from './example-app.ts';
import { PATIENCE } from './patience.ts';
import { failedTestPath } from './timeline.ts';

/**
 * What an end-to-end test keeps when it fails: the page as the person saw
 * it, and what the example printed. A failed wait names only what it waited
 * for; the page tells what showed instead (a refusal under a panel, another
 * result), and the example's output what its server said.
 */

const repository = join(import.meta.dirname, '..', '..');

/** What a failed test's page and app are read from: the file's own, as it holds them. */
export interface FailureWitnesses {
  readonly page: () => Page | undefined;
  readonly app: () => ExampleApp | undefined;
}

/**
 * Writes, for each test of the file that fails, the page's text, its
 * screenshot and the example's output under `test-results/timelines/`
 * (CI keeps the folder), named after the test.
 *
 * @param witnesses - Where the file holds its page and its example.
 */
export function keepPageOnFailure(witnesses: FailureWitnesses): void {
  beforeEach(({ task, onTestFailed }) => {
    onTestFailed(async () => {
      const path = (ending: string) =>
        failedTestPath(repository, task.file.filepath, task.fullName, ending);
      const page = witnesses.page();
      const text = await page
        ?.locator('body')
        // biome-ignore lint/performance/useDomNodeTextContent: what the person saw, laid out, without hidden text.
        .innerText({ timeout: PATIENCE.condition })
        .catch((error: unknown) => `The page could not be read: ${String(error)}`);
      await page?.screenshot({ path: path('.page.png'), fullPage: true }).catch(() => {});
      const printed = witnesses.app()?.printed() ?? 'No example running.';
      const record = path('.page.txt');
      writeFileSync(
        record,
        `${task.fullName}\n\n== the page (${page?.url() ?? 'none'})\n${text ?? 'No page.'}\n\n== what the example printed\n${printed}\n`,
      );
      process.stderr.write(`The failed test's page: ${record}\n`);
    });
  });
}
