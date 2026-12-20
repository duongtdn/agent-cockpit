import type { SourceFile } from 'typescript/unstable/ast';
import { API } from 'typescript/unstable/sync';

/**
 * Reads TypeScript and JavaScript files with the TypeScript compiler, so that
 * comments and strings are told from code, whatever they hold.
 *
 * @param paths - The absolute paths of the files.
 * @param read - Reads one parsed file; what it returns is kept, for the compiler is closed when this returns.
 * @returns What `read` gave, by each file's path.
 */
export function readParsed<T>(
  paths: readonly string[],
  read: (path: string, source: SourceFile) => T,
): Map<string, T> {
  const compiler = new API();
  try {
    const snapshot = compiler.updateSnapshot({ openFiles: [...paths] });
    return new Map(
      paths.map((path) => {
        const source = snapshot.getDefaultProjectForFile(path)?.program.getSourceFile(path);
        if (source === undefined) throw new Error(`The compiler did not read ${path}`);
        return [path, read(path, source)];
      }),
    );
  } finally {
    compiler.close();
  }
}

/** The line, from 1, that holds a position of a file's text. */
export function lineAt(text: string, position: number): number {
  let line = 1;
  for (
    let index = text.indexOf('\n');
    index >= 0 && index < position;
    index = text.indexOf('\n', index + 1)
  ) {
    line += 1;
  }
  return line;
}
