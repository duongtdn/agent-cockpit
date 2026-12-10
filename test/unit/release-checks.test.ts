import { describe, expect, it } from 'vitest';
import { type ReleaseFacts, releaseProblems } from '../../ci/release-checks.ts';

const TESTED_ON =
  'Tested on Ubuntu 26.04 LTS (tmux 3.6) and Ubuntu 22.04.5 LTS (tmux 3.2a), Linux x64.';
const CHANGELOG = [
  '# Changelog',
  '',
  '## Unreleased',
  '',
  '## 0.1.0',
  '',
  '- The first release.',
  '',
  TESTED_ON,
  '',
].join('\n');
const GOOD: ReleaseFacts = {
  tag: 'v0.1.0',
  version: '0.1.0',
  changelog: CHANGELOG,
  onMain: true,
  minimumTmux: '3.2a',
};

describe("a release tag's checks", () => {
  it('pass a tag that is v and the version, with a section in the changelog, on main', () => {
    expect(releaseProblems(GOOD)).toEqual([]);
  });

  it('refuse a tag that is not vX.Y.Z', () => {
    expect(releaseProblems({ ...GOOD, tag: '0.1.0' })).toEqual([
      "The tag 0.1.0 is not a release's: vX.Y.Z.",
    ]);
    expect(releaseProblems({ ...GOOD, tag: 'v0.1' })).toEqual([
      "The tag v0.1 is not a release's: vX.Y.Z.",
    ]);
  });

  it("refuse a tag that is not package.json's version", () => {
    expect(releaseProblems({ ...GOOD, tag: 'v0.1.1' })).toEqual([
      "The tag v0.1.1 is not package.json's version, 0.1.0.",
    ]);
  });

  it('refuse a version the changelog has no section for', () => {
    expect(
      releaseProblems({ ...GOOD, changelog: '# Changelog\n\n## Unreleased\n\n- Work.\n' }),
    ).toEqual(['CHANGELOG.md has no section "## 0.1.0".']);
  });

  it('refuse a section that says nothing before the next one', () => {
    const changelog = '# Changelog\n\n## 0.1.0\n\n## 0.0.1\n\n- Older.\n';
    expect(releaseProblems({ ...GOOD, changelog })).toEqual([
      'CHANGELOG.md\'s section "## 0.1.0" says nothing.',
    ]);
  });

  it('take a section with a date after the version', () => {
    const changelog = `# Changelog\n\n## 0.1.0 - 2026-12-09\n\n- The first release.\n\n${TESTED_ON}\n`;
    expect(releaseProblems({ ...GOOD, changelog })).toEqual([]);
  });

  it("never take another version's section for the version's own", () => {
    const changelog = '# Changelog\n\n## 0.1.0-beta\n\n- A beta.\n';
    expect(releaseProblems({ ...GOOD, changelog })).toEqual([
      'CHANGELOG.md has no section "## 0.1.0".',
    ]);
  });

  it('refuse a tagged commit that is not on main', () => {
    expect(releaseProblems({ ...GOOD, onMain: false })).toEqual([
      'The tagged commit is not on main.',
    ]);
  });

  it('refuse a section that states no machine its tests ran on', () => {
    const changelog = '# Changelog\n\n## 0.1.0\n\n- The first release.\n';
    expect(releaseProblems({ ...GOOD, changelog })).toEqual([
      'CHANGELOG.md\'s section "## 0.1.0" states no machines: a line "Tested on …" naming each system its tests ran on and its tmux.',
    ]);
  });

  it("refuse a section whose machines leave out the cockpit's minimum tmux", () => {
    const changelog =
      '# Changelog\n\n## 0.1.0\n\n- The first release.\n\nTested on Ubuntu 26.04 LTS (tmux 3.6), Linux x64.\n';
    expect(releaseProblems({ ...GOOD, changelog })).toEqual([
      'CHANGELOG.md\'s section "## 0.1.0" names no machine of tmux 3.2a, the oldest the cockpit supports.',
    ]);
  });

  it("never read a later section's machines as the version's own", () => {
    const changelog = `# Changelog\n\n## 0.1.1\n\n- A fix.\n\n## 0.1.0\n\n- First.\n\n${TESTED_ON}\n`;
    expect(releaseProblems({ ...GOOD, tag: 'v0.1.1', version: '0.1.1', changelog })).toEqual([
      'CHANGELOG.md\'s section "## 0.1.1" states no machines: a line "Tested on …" naming each system its tests ran on and its tmux.',
    ]);
  });
});
