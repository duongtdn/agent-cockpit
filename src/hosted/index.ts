/**
 * The entry `@duongtdn/agent-cockpit/hosted`: the channel alone, for an
 * app's own site whose users run their agents on their own machines.
 *
 * @packageDocumentation
 */

export type {
  CancelResult,
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelRequest,
  ChannelSettled,
} from '../shared/channel.js';
export type { CockpitErrorCode, CockpitErrorFields, Issue } from '../shared/cockpit-error.js';
export { CockpitError, isCockpitError } from '../shared/cockpit-error.js';
export {
  createHostedCockpit,
  type HostedChannelMembersOf,
  type HostedCockpit,
  type HostedPlace,
  type RevokeResult,
} from './create-hosted-cockpit.js';
export type { HostedCockpitOptions } from './hosted-options.js';
export type { HostedTarget } from './places.js';
