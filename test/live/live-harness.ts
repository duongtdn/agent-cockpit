import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onTestFinished } from 'vitest';
import type { ClaudeCodeOptions } from '../../src/claude-code/index.ts';
import type { Ask, AskAnswer } from '../../src/shared/ask.ts';
import type { ChannelShape } from '../../src/shared/channel-shape.ts';
import {
  type ContractCockpitOptions,
  type HarnessCockpit,
  PERSONS_SANDBOX,
  startHarnessCockpit,
} from '../contract/cockpit-harness.ts';
import type { HOUSE } from '../support/channel-client.ts';
import { LIVE_TOKEN_VARIABLE } from '../support/real-agent/environment.ts';

/**
 * The live suite's harness: the contract suite's cockpit, its agents
 * talking to Anthropic's own API, logged in by the token the person gives
 * the run (`COCKPIT_LIVE_TOKEN`), never by their configuration. Every
 * launch passes the contract suite's guard under the live suite's table of
 * variables; every session runs in the sandbox; every ask a check does not
 * expect is denied. The token reaches the agent through the environment
 * alone, never a file: no file the run leaves holds it.
 */

/** The model of every live check: the cheapest that does the job. */
export const LIVE_MODEL = 'haiku';

/**
 * Reads the token the person gave the run.
 *
 * @param environment - The process's variables.
 * @returns The token.
 * @throws Error, at once, when none was given, saying how to make one.
 */
export function liveToken(environment: Readonly<Record<string, string | undefined>>): string {
  const token = environment[LIVE_TOKEN_VARIABLE];
  if (token !== undefined && token !== '') return token;
  throw new Error(
    `The live suite runs on the real model, logged in by a token given for the run: set ${LIVE_TOKEN_VARIABLE} to a token made with \`claude setup-token\`, as in ${LIVE_TOKEN_VARIABLE}=<token> pnpm test:live.`,
  );
}

/**
 * The person's settings of a live run: the sandbox on, or no session
 * starts (in `auto` the agent's own check runs some commands unasked).
 */
export function liveSettings(): Readonly<Record<string, unknown>> {
  return PERSONS_SANDBOX;
}

/** What a check's denial tells the model. */
const NOT_EXPECTED = 'Not expected by the live check: denied.';

/**
 * Answers an ask a live check does not expect, with a denial of its kind:
 * a model's stray call runs nothing.
 *
 * @param ask - The ask the cockpit offered.
 * @param expected - Whether the check expects it, and answers it itself.
 * @returns The denial; nothing for an ask the check expects.
 */
export function liveAskAnswer(ask: Ask, expected: (ask: Ask) => boolean): AskAnswer | undefined {
  if (expected(ask)) return undefined;
  switch (ask.kind) {
    case 'permission':
      return { allow: false, message: NOT_EXPECTED };
    case 'question':
      return { answers: ask.questions.map(() => ({ text: NOT_EXPECTED })) };
    case 'plan':
      return { approve: false, message: NOT_EXPECTED };
    case 'input':
      return { action: 'decline' };
  }
}

/**
 * Finds the files under a folder that hold a token: every file, however
 * deep, links not followed.
 *
 * @param folder - The folder; none found when it does not exist.
 * @param token - The token.
 * @returns The files' paths, never their content.
 */
export function filesHolding(folder: string, token: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => readFileSync(file).includes(token));
}

/** What a live check starts its cockpit with. */
export interface LiveCockpitOptions<C extends ChannelShape = typeof HOUSE>
  extends Pick<ContractCockpitOptions<C>, 'channel' | 'elicitations'> {
  /** The driver's options beside the model, which is {@link LIVE_MODEL}. */
  readonly driver?: Omit<ClaudeCodeOptions, 'model'>;
  /** Variables the agent is given beside its recipe, each passing the live table. */
  readonly variables?: Readonly<Record<string, string>>;
  /** Whether the check expects an ask, and answers it itself; none by default. */
  readonly expects?: (ask: Ask) => boolean;
}

/** The test-results folder of the package, which a run's files go to. */
const RESULTS_FOLDER = fileURLToPath(new URL('../../test-results/', import.meta.url));

/**
 * Starts the cockpit of a live check, on Anthropic's API, and ends it when
 * the check finishes: the contract harness's teardown, then a check that
 * no file the run left holds the token, the shim's own included: the agent
 * is given it from the server's environment, `COCKPIT_LIVE_TOKEN`.
 *
 * @param options - See {@link LiveCockpitOptions}.
 * @throws Error when no token was given, as {@link liveToken}.
 */
export async function startLiveCockpit<C extends ChannelShape = typeof HOUSE>(
  options: LiveCockpitOptions<C> = {},
): Promise<HarnessCockpit<C>> {
  const token = liveToken(process.env);
  const { driver, variables, expects = () => false, ...rest } = options;
  const cockpit = await startHarnessCockpit(
    { kind: 'anthropic', token },
    {
      ...rest,
      driver: { ...driver, model: LIVE_MODEL },
      personsSettings: liveSettings(),
      ...(variables === undefined ? {} : { shim: { variables } }),
    },
  );
  // Run before the harness's teardown, which removes the root: hooks of a test finish last first.
  onTestFinished(() => {
    const leaks = [cockpit.root, RESULTS_FOLDER].flatMap((folder) => filesHolding(folder, token));
    if (leaks.length > 0) throw new Error(`The token was left in: ${leaks.join(', ')}`);
  });
  cockpit.cockpit.asks.follow('*', (ask) => {
    const answer = liveAskAnswer(ask, expects);
    if (answer !== undefined) void cockpit.cockpit.asks.answer(ask.id, answer);
  });
  return cockpit;
}
