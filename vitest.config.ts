import { defineConfig } from 'vitest/config';
import { PATIENCE } from './test/support/patience.ts';

/**
 * The contract suite's workers, the same on every machine: each runs the real
 * agent, and the load they make together, not the machine's core count, must
 * decide what a test meets. CI's runner gives vitest three by default.
 */
const CONTRACT_WORKERS = 3;

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['test/unit/**/*.test.ts'] } },
      {
        // Longer than the wait for what a real terminal shows, so that a
        // failed wait reports what it saw.
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          globalSetup: ['test/support/tmux-sockets-global.ts'],
          setupFiles: ['test/support/tmux-sockets-setup.ts', 'test/support/timeline-setup.ts'],
          testTimeout: PATIENCE.integrationTest,
          // A test's teardown waits for its processes to exit, under bounds of the same table.
          hookTimeout: PATIENCE.integrationTest,
        },
      },
      {
        // The contract suite drives the real agent: it runs only as its own
        // project, never along with another. Its waits fail by themselves,
        // saying what the agent showed, well before this timeout.
        test: {
          name: 'contract',
          include: ['test/contract/**/*.test.ts'],
          globalSetup: [
            'test/support/tmux-sockets-global.ts',
            // With RECORD_HOOK_PAYLOADS=1, the run records the agent's hook payloads.
            'test/support/hooks/payload-recording-global.ts',
            // With RECORD_SCREENS=1, the run joins the agent's version to the saved screens.
            'test/support/screen-recording-global.ts',
          ],
          setupFiles: ['test/support/tmux-sockets-setup.ts', 'test/support/timeline-setup.ts'],
          testTimeout: PATIENCE.contractTest,
          // A test's teardown waits for its processes to exit, under bounds of the same table.
          hookTimeout: PATIENCE.contractTest,
          maxWorkers: CONTRACT_WORKERS,
          tags: [
            {
              name: 'agent',
              description:
                "A row that runs the pinned agent alone, no code of the cockpit's: it proves nothing of a commit's code, only of the pin: left out of `pnpm check`, run by `pnpm test:contract`, `pnpm check:ci` and the nightly run.",
            },
            {
              name: 'slow',
              description:
                "An agent row that waits a minute or more on the agent's own clock, which no setting shortens: left out of `pnpm check`, run by `pnpm check:ci` and `pnpm test:contract`.",
            },
          ],
        },
      },
      {
        // The nightly's canary: what the driver's reader concludes of the screens and
        // transcripts the newest agent's rows recorded again, against the corpus's.
        // It reads files, runs no agent and makes no model call; `pnpm test:canary`.
        test: { name: 'canary', include: ['test/canary/**/*.test.ts'] },
      },
      {
        // CI's sanity check: the main journeys once each, on the pinned agent
        // against the scripted API, one at a time.
        test: {
          name: 'smoke',
          include: ['test/smoke/**/*.test.ts'],
          globalSetup: ['test/support/tmux-sockets-global.ts'],
          setupFiles: ['test/support/tmux-sockets-setup.ts', 'test/support/timeline-setup.ts'],
          testTimeout: PATIENCE.contractTest,
          hookTimeout: PATIENCE.contractTest,
          maxWorkers: 1,
        },
      },
      {
        // The real model, by hand only (`pnpm test:live`): never in `pnpm check`, `check:ci` or CI.
        // With no token given, the run fails at once, before any agent starts.
        test: {
          name: 'live',
          include: ['test/live/**/*.test.ts'],
          globalSetup: ['test/live/token-global.ts', 'test/support/tmux-sockets-global.ts'],
          setupFiles: ['test/support/tmux-sockets-setup.ts', 'test/support/timeline-setup.ts'],
          testTimeout: PATIENCE.liveTest,
          hookTimeout: PATIENCE.liveTest,
          // One check at a time: a real model's budget, spent in order.
          maxWorkers: 1,
        },
      },
      { test: { name: 'pack', include: ['test/pack/**/*.test.ts'] } },
      {
        // The packed build installed by npm on a machine with no build tools, in a
        // container (after `pnpm build`): `pnpm test:install`, never in `pnpm check`.
        test: {
          name: 'install',
          include: ['test/install/**/*.test.ts'],
          testTimeout: PATIENCE.install,
        },
      },
      {
        // A real Chromium (Playwright's): what only a browser shows of the
        // terminal, its keys, its fit and its copy.
        test: {
          name: 'browser',
          include: ['test/browser/**/*.test.ts'],
          globalSetup: ['test/support/tmux-sockets-global.ts'],
          setupFiles: ['test/support/tmux-sockets-setup.ts', 'test/support/timeline-setup.ts'],
          testTimeout: PATIENCE.browserTest,
          // A test's teardown waits for its processes to exit, under bounds of the same table.
          hookTimeout: PATIENCE.browserTest,
        },
      },
      {
        // A browser through an example app, as a person uses it: the example
        // runs as its own process on the built package (after `pnpm build`).
        test: {
          name: 'e2e',
          include: ['test/e2e/**/*.test.ts'],
          // An agent a user starts runs in a terminal of the test's own.
          globalSetup: ['test/support/tmux-sockets-global.ts'],
          setupFiles: ['test/support/tmux-sockets-setup.ts', 'test/support/timeline-setup.ts'],
          testTimeout: PATIENCE.endToEndTest,
          hookTimeout: PATIENCE.endToEndTest,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text', 'html'],
      thresholds: { lines: 90, branches: 90 },
    },
  },
});
