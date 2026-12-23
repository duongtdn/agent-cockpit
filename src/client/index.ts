/**
 * The entry `@duongtdn/agent-cockpit/client`: the framework-free client, for
 * the app's browser code. It imports no server module.
 *
 * @packageDocumentation
 */

export type {
  ActivityEvent,
  ActivityGap,
  ActivityHistoryOptions,
  ActivityPage,
  ActivitySnapshot,
  ConversationBegan,
  ConversationGone,
  ConversationReason,
  HistoryItem,
  LiveActivityEvent,
  PromptSource,
} from '../shared/activity.js';
export type {
  Ask,
  AskAnswer,
  AskSettled,
  InputAnswer,
  InputAsk,
  InputField,
  InputForm,
  PermissionAnswer,
  PermissionAsk,
  PlanAnswer,
  PlanAsk,
  Question,
  QuestionAnswer,
  QuestionAsk,
  QuestionOption,
} from '../shared/ask.js';
export type {
  CancelResult,
  ChannelAssignment,
  ChannelCall,
  ChannelDenial,
  ChannelPresence,
  ChannelRequest,
  ChannelSettled,
} from '../shared/channel.js';
export type { CockpitErrorCode, CockpitErrorFields, Issue } from '../shared/cockpit-error.js';
export { CockpitError, isCockpitError } from '../shared/cockpit-error.js';
export type { Choice, JobDescription } from '../shared/job.js';
export type {
  BackgroundTask,
  EndReason,
  EndResult,
  HistoryEntry,
  InterruptResult,
  OpenOptions,
  OpenResult,
  Pending,
  RemoveResult,
  RunOptions,
  RunResult,
  SendResult,
  Session,
  SessionRecord,
  SessionState,
  StartupDialog,
  TurnError,
} from '../shared/session.js';
export { cockpitHeaders } from './cockpit-headers.js';
export type { CockpitClient, CockpitClientOptions } from './create-cockpit-client.js';
export { createCockpitClient } from './create-cockpit-client.js';
export type {
  HostedClientMembersOf,
  HostedCockpitClient,
  HostedCockpitClientOptions,
  PagePlace,
} from './create-hosted-cockpit-client.js';
export { createHostedCockpitClient } from './create-hosted-cockpit-client.js';
