import { describe, expect, it } from 'vitest';
import { toolSummary } from '../../src/claude-code/tool-summary.ts';
import { recordedPayload } from '../support/recorded-hooks.ts';

/** A lone half of a UTF-16 surrogate pair: what a cut between a pair's halves leaves. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("the one line a call's summary is", () => {
  it('is the description a call carries, rather than its command', () => {
    const { tool_name: tool, tool_input: input } = recordedPayload('PreToolUse', {
      tool_name: 'Bash',
    });

    const { description } = input as { description: string };

    expect(toolSummary(tool as string, input as Record<string, unknown>)).toBe(description);
    expect(description).not.toBe((input as { command: string }).command);
  });

  it.each([
    ['Bash', 'command', 'npm test'],
    ['Read', 'file_path', '/work/a.ts'],
    ['Write', 'file_path', '/work/b.ts'],
    ['Edit', 'file_path', '/work/c.ts'],
    ['NotebookEdit', 'file_path', '/work/d.ipynb'],
    ['Glob', 'pattern', 'src/**/*.ts'],
    ['Grep', 'pattern', 'TODO'],
    ['WebFetch', 'url', 'https://example.com/'],
    ['WebSearch', 'query', 'tmux send-keys'],
    ['Skill', 'skill', 'commit'],
  ])('with no description, %s says what it acts on: its %s', (tool, field, value) => {
    expect(toolSummary(tool, { [field]: value, other: 'not this' })).toBe(value);
  });

  it('is empty for a tool whose input says nothing it knows: an MCP tool, a description that is no text', () => {
    expect(toolSummary('mcp__house__publishModel', { rooms: [{ name: 'Hall' }] })).toBe('');
    expect(toolSummary('Bash', { description: 7 })).toBe('');
    expect(toolSummary('Bash', { description: '' })).toBe('');
  });

  it('is the first line only', () => {
    expect(toolSummary('Bash', { command: 'git status\ngit diff' })).toBe('git status');
  });

  it('keeps 200 characters whole', () => {
    const line = 'a'.repeat(200);

    expect(toolSummary('Bash', { command: line })).toBe(line);
  });

  it('cuts a longer line to 200 characters, the ellipsis among them', () => {
    expect(toolSummary('Bash', { command: 'a'.repeat(201) })).toBe(`${'a'.repeat(199)}…`);
  });

  it('counts a character beyond the basic plane as one, and never cuts it in two', () => {
    const summary = toolSummary('Bash', { command: `${'a'.repeat(198)}😀tail` });

    expect(summary).toBe(`${'a'.repeat(198)}😀…`);
    expect([...summary]).toHaveLength(200);
    expect(summary).toHaveLength(201);
  });

  it.each([0, 1, 2, 3])(
    'leaves no half of a pair alone, whatever comes before: %i letters, then emoji',
    (letters) => {
      const summary = toolSummary('Bash', { command: 'a'.repeat(letters) + '😀'.repeat(300) });

      expect(summary).not.toMatch(LONE_SURROGATE);
      expect([...summary]).toHaveLength(200);
    },
  );
});
