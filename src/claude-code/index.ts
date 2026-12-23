/**
 * The entry `@duongtdn/agent-cockpit/claude-code`: the Claude Code driver, and
 * the commands that connect a user's own Claude Code to a hosted cockpit, for
 * the app's Node server.
 *
 * @packageDocumentation
 */

export { claudeCode } from './claude-code.js';
export type {
  ClaudeCodeJobPart,
  ClaudeCodeOptions,
  ClaudeCodeSandbox,
  PermissionMode,
  PermissionRules,
} from './options.js';
export type { ClaudeCodeSetup, ClaudeCodeSetupOptions } from './setup.js';
export { claudeCodeSetup } from './setup.js';
