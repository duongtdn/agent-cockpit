import { expect, it } from 'vitest';
import { HOSTED_TEXT, LOOP_TEXT } from '../support/hosted-numbers.ts';
import { hostedWorld, useHostedWorlds } from '../support/hosted-world.ts';

/** The most an agent is told at the start: some agents cut what is longer than 2,048 characters. */
const MOST_CHARACTERS = 2_000;

useHostedWorlds();

it('tells an agent the loop, then what to do after a lost connection and when its waiting call goes to the background, whole and short enough for every agent', async () => {
  const answer = await hostedWorld().agent('ann', 'k1').initialize();

  const { instructions } = (answer.body as { result: { instructions: string } }).result;
  expect(instructions).toBe(`${LOOP_TEXT}\n\n${HOSTED_TEXT.instructions}`);
  expect(instructions.length).toBeLessThanOrEqual(MOST_CHARACTERS);
});
