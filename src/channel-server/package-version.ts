import { readFileSync } from 'node:fs';

/**
 * The cockpit's own version, as its `package.json` says: read once, as the
 * module loads, from the package's root, two folders above this module in
 * the built package (`dist/channel-server/`) and in its sources
 * (`src/channel-server/`). The channel's server tells it to the agent at
 * `initialize`.
 */
export const PACKAGE_VERSION: string = (
  JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;
