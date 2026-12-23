import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Finds the files under a folder that hold a token: every file, however
 * deep, links not followed.
 *
 * @param folder - The folder; none found when it does not exist.
 * @param token - The token.
 * @returns The files' paths, never their content.
 */
export function filesHolding(folder: string, token: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => readFileSync(file).includes(token));
}
