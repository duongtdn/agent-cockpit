import { describe, expect, it } from 'vitest';
import { claudeCode } from '../../src/claude-code/index.ts';
import { HOOKS_PATH, type OpenCall } from '../../src/server/driver.ts';
import { recordedPayload } from '../support/recorded-hooks.ts';

// Every payload is the pinned Claude Code's, as the contract suite recorded it; a test changes
// a field only to try the driver on a value of its own.
const AT = '2026-12-07T10:00:02.000Z';
const REF = 'toolu_x';

/** The recorded payload of an event of the session's own (no background task's) for a tool. */
function ownPayload(event: string, tool: string): Record<string, unknown> {
  return recordedPayload(event, (each) => each.tool_name === tool && !('agent_id' in each));
}

/** The open call the agent's record would give for a hook's tool and input. */
function callOf(payload: Record<string, unknown>): OpenCall {
  return {
    ref: REF,
    tool: payload.tool_name as string,
    input: payload.tool_input as Record<string, unknown>,
    at: AT,
  };
}

describe("the Claude Code driver's ask of a call the record keeps open", () => {
  it.each(['Bash', 'Write', 'Read', 'AskUserQuestion', 'ExitPlanMode'])(
    "describes %s's call as its PermissionRequest is read, stopped by keys",
    (tool) => {
      const asked = ownPayload('PermissionRequest', tool);
      const read = claudeCode().readHook({ key: 'chapter-1', path: HOOKS_PATH, body: asked });

      expect(claudeCode().askOfCall(callOf(asked))).toEqual({
        ref: REF,
        content: read.ask?.content,
        interrupt: 'keys',
      });
    },
  );

  it('keeps what the live reading keeps: a description, a plan, every question', () => {
    const driver = claudeCode();
    const bash = ownPayload('PermissionRequest', 'Bash');
    const bashInput = bash.tool_input as Record<string, unknown>;
    expect(driver.askOfCall(callOf(bash))?.content).toEqual({
      kind: 'permission',
      tool: 'Bash',
      input: bashInput,
      description: bashInput.description,
    });

    const plan = ownPayload('PermissionRequest', 'ExitPlanMode');
    expect(driver.askOfCall(callOf(plan))?.content).toEqual({
      kind: 'plan',
      plan: (plan.tool_input as Record<string, unknown>).plan,
    });

    const question = ownPayload('PermissionRequest', 'AskUserQuestion');
    const questions = (question.tool_input as { questions: unknown[] }).questions;
    const content = driver.askOfCall(callOf(question))?.content;
    expect(content?.kind).toBe('question');
    expect(content?.kind === 'question' ? content.questions : []).toHaveLength(questions.length);
  });

  it("describes no MCP tool's call: its form or permission is not in the record", () => {
    const driver = claudeCode();
    const form = ownPayload('PostToolUse', 'mcp__elicit__choose_roof');

    expect(driver.askOfCall(callOf(form))).toBeUndefined();
    expect(
      driver.askOfCall({ ref: REF, tool: 'mcp__house__publishModel', input: {}, at: AT }),
    ).toBeUndefined();
  });

  it('describes no question that has none to ask', () => {
    const asked = ownPayload('PermissionRequest', 'AskUserQuestion');

    expect(
      claudeCode().askOfCall({
        ...callOf(asked),
        input: { ...callOf(asked).input, questions: [] },
      }),
    ).toBeUndefined();
  });

  it("keeps nothing of the call: the hook that ends it reads as any call's end", () => {
    const driver = claudeCode();
    driver.askOfCall(callOf(ownPayload('PermissionRequest', 'Bash')));
    const ended: Record<string, unknown> = {
      ...ownPayload('PostToolUse', 'Bash'),
      tool_use_id: REF,
    };

    expect(driver.readHook({ key: 'chapter-1', path: HOOKS_PATH, body: ended }).events).toEqual([
      { type: 'working' },
      { type: 'call-ended', ref: REF, outcome: 'done', durationMs: ended.duration_ms },
    ]);
  });
});
