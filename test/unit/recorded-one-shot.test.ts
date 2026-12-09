import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { recordedEndings } from '../support/one-shot-endings.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { devDependencies: Record<string, string> };

describe("the real agent's recorded one-shot endings", () => {
  it('are of the pinned agent: moving the pin records them again', () => {
    expect(recordedEndings().version).toBe(manifest.devDependencies['@anthropic-ai/claude-code']);
  });
});
