import type { Driver } from '../../src/server/driver.ts';
import { CockpitError } from '../../src/shared/cockpit-error.ts';

/**
 * The parts of a driver that a test double's tests do not exercise: no
 * agent found, every part and environment fitting, a confined network (a plan approved into any mode among it), a screen that tells
 * nothing and no sign on it, nothing told outside the hooks, no input box (nothing typed or cleared), every first prompt
 * fitting the launch, the same settings for every part, SIGTERM to end, Esc to interrupt (a held ask by a reply that names it), each answer replied as it is, every channel name fitting, no call's id read, no record kept and no ask described from a call, no one-shot call run (its command refused, every ending read as no agent). A double spreads them, then gives what its tests rest on.
 */
export const DRIVER_DEFAULTS: Pick<
  Driver,
  | 'testedRange'
  | 'agentVersion'
  | 'checkPart'
  | 'environmentIssues'
  | 'networkOf'
  | 'modeAfterPlan'
  | 'readScreen'
  | 'screenStateSigns'
  | 'follow'
  | 'readInputBox'
  | 'dialogWaitsForTheBox'
  | 'typePrompt'
  | 'clearInputBox'
  | 'promptFitsLaunch'
  | 'promptAsTaken'
  | 'launchSettings'
  | 'ending'
  | 'interrupting'
  | 'answerReply'
  | 'channelIssues'
  | 'callRefOf'
  | 'readRecord'
  | 'readStanding'
  | 'askOfCall'
  | 'oneShotCommand'
  | 'readOneShot'
> = {
  testedRange: { oldest: '0.0.0', newest: '0.0.0' },
  agentVersion: async () => ({ found: false, command: 'claude' }),
  checkPart: () => [],
  environmentIssues: async () => [],
  networkOf: () => ({ reach: 'confined' }),
  modeAfterPlan: () => ({ reach: 'confined' }),
  readScreen: () => ({ shows: 'nothing' }),
  screenStateSigns: {
    launchPanelClosed: () => false,
    promptWithdrawn: () => false,
    compactionWithdrawn: () => false,
    readyForAPrompt: () => false,
  },
  follow: () => async () => {},
  readInputBox: () => undefined,
  dialogWaitsForTheBox: () => false,
  typePrompt: async () => 'not-taken',
  clearInputBox: async () => 'no-input-box',
  promptFitsLaunch: () => true,
  promptAsTaken: (prompt) => prompt,
  launchSettings: () => ({}),
  ending: { signal: 'SIGTERM', boundMs: 1_000 },
  interrupting: {
    busy: { keys: ['Escape'] },
    appAsk: { reply: { interrupt: true } },
    terminalAsk: { keys: ['Escape'] },
    boundMs: 1_000,
  },
  answerReply: (_ask, answer) => ({ answer }),
  channelIssues: () => [],
  callRefOf: () => undefined,
  readRecord: async () => undefined,
  readStanding: async () => ({ offset: 0, tasks: [], standing: { kind: 'nothing' } }),
  askOfCall: () => undefined,
  oneShotCommand: async () => {
    throw new Error('This double runs no one-shot call: give it its own oneShotCommand.');
  },
  readOneShot: () => {
    throw new CockpitError('agent-not-found', 'This double reads no one-shot ending.', {
      command: 'claude',
    });
  },
};
