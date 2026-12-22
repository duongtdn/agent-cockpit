/**
 * The entry `@duongtdn/agent-cockpit/channel`: the channel declaration and
 * its types. An app imports it from its server and its browser code alike, so
 * it imports neither side of the cockpit, and nothing at run time: its types
 * name zod's, its code is four small functions.
 *
 * @packageDocumentation
 */

export type {
  AssignInput,
  AssignmentNames,
  AssignmentResult,
  ChannelShape,
} from '../shared/channel-shape.js';
export type { Assignment, Channel, ChannelMessage, Notice, Request } from './declaration.js';
export { assignment, defineChannel, notice, request } from './declaration.js';
