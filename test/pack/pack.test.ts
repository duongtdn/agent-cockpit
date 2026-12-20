import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { environmentForNpm } from '../support/npm-environment.ts';

const root = new URL('../../', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));

/** The files `npm pack` would put in the tarball, from the build in `dist/`. */
function listPackedFiles(): string[] {
  const output = execFileSync('npm', ['pack', '--dry-run', '--json'], {
    cwd: fileURLToPath(root),
    encoding: 'utf8',
    env: environmentForNpm(),
  });
  const [tarball] = JSON.parse(output) as [{ files: { path: string }[] }];
  return tarball.files.map((file) => file.path);
}

describe('what npm pack would ship', () => {
  const files = listPackedFiles();

  it('is the build, the license, the readme, the changelog and the manifest only', () => {
    const others = files.filter((file) => !file.startsWith('dist/')).sort();

    expect(others).toEqual(['CHANGELOG.md', 'LICENSE', 'README.md', 'package.json']);
  });

  it('holds the code and the types of every entry', () => {
    const targets = Object.values<{ types: string; import: string }>(manifest.exports).flatMap(
      (target) => [target.types, target.import].map((path) => path.replace('./', '')),
    );

    expect(files).toEqual(expect.arrayContaining(targets));
  });

  it('holds no test and no source', () => {
    expect(files.filter((file) => /\.test\.|\.ts$/.test(file) && !file.endsWith('.d.ts'))).toEqual(
      [],
    );
  });

  it("builds the channel's entry to import nothing but its own files", () => {
    // A page bundles the declaration: a checker or zod imported here would enter it.
    const folder = new URL('dist/channel/', root);
    const specifiers = readdirSync(folder)
      .filter((file) => file.endsWith('.js'))
      .flatMap((file) =>
        [
          ...readFileSync(new URL(file, folder), 'utf8').matchAll(
            /\b(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]/g,
          ),
        ].map((found) => found[1] ?? found[2] ?? ''),
      );

    expect(specifiers.filter((specifier) => !/^\.\/[^/]+$/.test(specifier))).toEqual([]);
  });

  it('builds declarations that name no node-pty', () => {
    // An app without node-pty type-checks these: a declaration that loads it fails its compiler.
    const declarations = files.filter((file) => file.endsWith('.d.ts'));
    const naming = declarations.filter((file) =>
      /(?:\bfrom\s*|\bimport\s*\(\s*)['"]node-pty(?:\/[^'"]*)?['"]/.test(
        readFileSync(new URL(file, root), 'utf8'),
      ),
    );

    expect(declarations.length).toBeGreaterThan(0);
    expect(naming).toEqual([]);
  });

  it('builds declarations that import only what a consumer has the types of', () => {
    // A consumer that type-checks its dependencies (skipLibCheck off) fails on a package
    // whose types it lacks: `ws` has none of its own, and its @types is a devDependency.
    const typed = ['@xterm/xterm', 'fastify', 'zod'];
    const declarations = files.filter((file) => file.endsWith('.d.ts'));
    const specifiers = declarations.flatMap((file) =>
      [
        ...readFileSync(new URL(file, root), 'utf8').matchAll(
          /(?:\bfrom\s*|\bimport\s*\(\s*)['"]([^./'"][^'"]*)['"]/g,
        ),
      ].map((found) => found[1] ?? ''),
    );
    const untyped = specifiers.filter(
      (specifier) =>
        !specifier.startsWith('node:') &&
        !typed.some((name) => specifier === name || specifier.startsWith(`${name}/`)),
    );

    expect(declarations.length).toBeGreaterThan(0);
    expect([...new Set(untyped)]).toEqual([]);
  });
});
