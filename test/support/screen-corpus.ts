import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The folder of the saved screens, each `<family>-<case>.txt`. */
export const SCREENS = fileURLToPath(new URL('../fixtures/screens/', import.meta.url));

/** The manifest: each family of saved screens, the file names' text before their case, to the version of the agent that drew them. */
export const MANIFEST = join(SCREENS, 'versions.json');

/** A saved screen, with the version of the agent that drew it. */
export interface CorpusScreen {
  /** The file's name, without `.txt`. */
  readonly name: string;
  /** The agent's version, such as `2.1.353`. */
  readonly version: string;
  readonly text: string;
}

function readManifest(folder = SCREENS): Record<string, string> {
  const path = join(folder, 'versions.json');
  if (!existsSync(path))
    throw new Error(`The folder ${folder} of saved screens has no versions.json`);
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>;
}

/**
 * Gives every saved screen of a folder with its version, sorted by file name.
 *
 * @param folder - Another folder than the corpus's, with its own `versions.json`.
 * @returns The screens.
 * @throws Error naming the file or the family, when the folder and its manifest disagree, or the folder when it has no manifest.
 */
export function corpus(folder = SCREENS): CorpusScreen[] {
  const manifest = readManifest(folder);
  const files = Object.fromEntries(
    readdirSync(folder)
      .filter((file) => file.endsWith('.txt'))
      .map((file) => [file, readFileSync(join(folder, file), 'utf8')]),
  );
  return buildCorpus(files, manifest);
}

/**
 * Gives the version of the agent that drew a saved screen.
 *
 * @param name - The screen's name, without `.txt`.
 * @returns The version.
 * @throws Error naming the screen when it belongs to no family.
 */
export function versionOf(name: string): string {
  const manifest = readManifest();
  return manifest[familyOf(name, Object.keys(manifest))] as string;
}

/**
 * Joins files to the versions of their families.
 *
 * @param files - Each file's name, with `.txt`, to its text.
 * @param manifest - Each family to its version.
 * @returns The screens, sorted by file name.
 * @throws Error naming a file with no family or a family with no file.
 */
export function buildCorpus(
  files: Readonly<Record<string, string>>,
  manifest: Readonly<Record<string, string>>,
): CorpusScreen[] {
  const families = Object.keys(manifest);
  const screens = Object.keys(files)
    .sort()
    .map((file) => {
      const name = file.slice(0, -'.txt'.length);
      const family = familyOf(name, families);
      return { name, version: manifest[family] as string, text: files[file] as string, family };
    });
  for (const family of families) {
    if (!screens.some((screen) => screen.family === family)) {
      throw new Error(`The family ${family} of the saved screens has no file`);
    }
  }
  return screens.map(({ name, version, text }) => ({ name, version, text }));
}

/**
 * Gives the family a screen belongs to: the longest of the families its
 * name starts with, followed by a dash (`s1` and `s10` are both prefixes of
 * `s10-compact-0`; a family can hold a dash itself, as a prerelease's).
 */
function familyOf(name: string, families: readonly string[]): string {
  const family = families
    .filter((one) => name.startsWith(`${one}-`))
    .sort((a, b) => b.length - a.length)[0];
  if (family === undefined) throw new Error(`The saved screen ${name} belongs to no family`);
  return family;
}
