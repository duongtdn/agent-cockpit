import { describe, expect, it } from 'vitest';
import { agentSdkFor } from '../../ci/agent-sdk-for.ts';

describe('the Agent SDK published for a release of Claude Code', () => {
  it('is the version whose claudeCodeVersion is the release', () => {
    const published = [
      { version: '0.3.340', claudeCodeVersion: '2.1.340' },
      { version: '0.3.341', claudeCodeVersion: '2.1.341' },
      { version: '0.3.345', claudeCodeVersion: '2.1.345' },
    ];

    expect(agentSdkFor(published, '2.1.341')).toBe('0.3.341');
  });

  it('is none when no version names the release: not published yet', () => {
    expect(agentSdkFor([{ version: '0.3.340', claudeCodeVersion: '2.1.340' }], '2.1.341')).toBe(
      undefined,
    );
  });

  it("reads npm's answer for one version alone, an object in place of a list", () => {
    expect(agentSdkFor({ version: '0.3.341', claudeCodeVersion: '2.1.341' }, '2.1.341')).toBe(
      '0.3.341',
    );
  });

  it('takes the last one published where several name the release', () => {
    const published = [
      { version: '0.3.341', claudeCodeVersion: '2.1.341' },
      { version: '0.3.341-1', claudeCodeVersion: '2.1.341' },
    ];

    expect(agentSdkFor(published, '2.1.341')).toBe('0.3.341-1');
  });
});
