/**
 * The channel's runtime. It is no entry of the package: the core and the
 * hosted cockpit alone import it and hand it everything it needs as
 * arguments, so that it stays separable from sessions and the terminal. It
 * imports only the channel declaration, the shared code, Node built-ins and
 * zod.
 *
 * @packageDocumentation
 */

export type { Caller, GatedCall, RefusedCaller, ServedCaller } from './caller.js';
export {
  type ChannelCallOrigin,
  type ChannelServer,
  type ChannelServerOptions,
  createChannelServer,
} from './channel-server.js';
export { declarationIssues } from './declaration-check.js';
export { ChannelClosedError } from './held-calls.js';
export { SETTLEMENTS_KEPT } from './recent-settlements.js';
export type {
  AssignOutcome,
  CancelOutcome,
  ChannelAssignment,
  ChannelCall,
  ChannelLoopCall,
  ChannelPresence,
  ChannelRefusal,
  ChannelSettlement,
  ChannelSinks,
} from './records.js';
