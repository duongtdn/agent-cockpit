import type { Ask, AskAnswer } from '../../shared/ask.js';
import type { Issue } from '../../shared/cockpit-error.js';
import type { CockpitOptions } from '../cockpit-options.js';
import { openNetworkRefusal } from '../cockpit-options.js';
import type { Driver } from '../driver.js';
import type { AnswerIssues } from './asks.js';

/**
 * Makes the cockpit's own rules on an answer: a plan approved into a mode
 * is refused at `mode` when the driver's agent does not go on in that mode
 * after a plan, or when the cockpit is opened beyond loopback and a session
 * in that mode would act beyond its lines unasked, unaccepted — the rule a
 * launch follows. Every other answer passes.
 *
 * @param driver - The driver, which tells the reach of a session in a mode after a plan.
 * @param authorize - The cockpit's `authorize`: none on loopback alone.
 * @returns The rules, for the asks' `answerIssues`.
 */
export function answerRulesOf(
  driver: Pick<Driver, 'modeAfterPlan'>,
  authorize: CockpitOptions['authorize'],
): AnswerIssues {
  return (ask: Ask, answer: AskAnswer): readonly Issue[] => {
    if (ask.kind !== 'plan' || !('approve' in answer) || !answer.approve) return [];
    const { mode } = answer;
    if (mode === undefined) return [];
    const network = driver.modeAfterPlan(mode);
    if (network === undefined) {
      return [{ path: ['mode'], message: `The agent does not go on in ${mode} after a plan.` }];
    }
    const refusal = openNetworkRefusal(authorize, network);
    if (refusal === undefined) return [];
    return [
      {
        path: ['mode'],
        message: `The cockpit is opened beyond loopback (authorize), and a session in ${mode} acts beyond the cockpit's lines without asking the person. ${refusal}`,
      },
    ];
  };
}
