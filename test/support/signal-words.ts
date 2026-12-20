import { readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import {
  isCallExpression,
  isExportDeclaration,
  isIdentifier,
  isImportDeclaration,
  isImportTypeNode,
  isLiteralTypeNode,
  isNoSubstitutionTemplateLiteral,
  isPropertyAccessExpression,
  isRegularExpressionLiteral,
  isStringLiteral,
  isTemplateHead,
  isTemplateMiddle,
  isTemplateTail,
  type Node,
  type SourceFile,
  SyntaxKind,
} from 'typescript/unstable/ast';
import type { RecordSignal, ScreenSignal } from '../contract/dialog-keys.ts';
import { lineAt, readParsed } from './parsed-sources.ts';

/**
 * The guard on the agent's wording: what a signal says in the module that
 * holds it is said nowhere else in the code of the contract rows and their
 * support. A copy would keep passing when the agent words the thing
 * otherwise, and the module's one failure, which says the agent changed,
 * would never be the one a person reads.
 *
 * The words are the module's own table, so no list of identifiers is kept
 * beside it. What is compared: every string, template and regular
 * expression of the code, in matched form (case folded, white space one
 * space). Not guarded: comments; a title, the first argument of `it`,
 * `it.each(...)(`, `test` and `describe` (it names the promise and may
 * quote the agent's words as history); the lead words of an option
 * (`Yes`, `No`), too common to search for; the arguments of a parameterized
 * signal. A word no signal holds yet is not seen: a new wording a row starts
 * to match is for the rules of the review.
 */

/** The folders whose code is scanned. */
const SCANNED_FOLDERS: readonly string[] = ['contract', 'support'];

/** The files of the module itself, where the words live. */
export const MODULE_FILES: readonly string[] = ['contract/dialog-keys.ts', 'contract/form-keys.ts'];

/** What the module's files must not import: the driver's own record of the agent's wording. */
const DRIVER_IMPORT = /(?:^|\/)src\/claude-code(?:\/|$)|agent-wording/u;

/** A file allowed to hold a signal's words, with why. */
export interface AllowedFile {
  /** The file, relative to `test/`. */
  readonly file: string;
  readonly reason: string;
}

/**
 * The files allowed to hold a signal's words. A file with no words in it is
 * reported, so that an entry goes when its words do.
 */
export const ALLOWED_FILES: readonly AllowedFile[] = [
  {
    file: 'support/input-box-model.ts',
    reason:
      'a model of a dialog over a draft, for the driver\u2019s unit tests: it draws what the agent draws',
  },
  {
    file: 'support/fake-agent/transcript.ts',
    reason:
      'the fake agent writes the marker the real agent records: it is a copy of the agent by purpose',
  },
];

/** What the guard reports. */
export interface WordsViolation {
  readonly file: string;
  /** The line, from 1; 0 for an allowed file that is not used. */
  readonly line: number;
  /** The signal whose words are held, or the specifier of a driver import, or empty. */
  readonly signal: string;
  /** `words`: a signal's words in code; `unused`: an allowed file that holds none; `driver import`: the module reads the driver's record. */
  readonly problem: 'words' | 'unused' | 'driver import';
}

/** The signals among a module's exports: a screen or a record signal. */
export function signalsOf(
  exported: Readonly<Record<string, unknown>>,
): (ScreenSignal | RecordSignal)[] {
  return Object.values(exported).filter(
    (value): value is ScreenSignal | RecordSignal =>
      typeof value === 'object' &&
      value !== null &&
      'kind' in value &&
      (value.kind === 'screen' || value.kind === 'record'),
  );
}

/** The words of a signal that no row may write: all of a static one, the fixed part of a parameterized one. */
function guardedWords(signal: ScreenSignal | RecordSignal): readonly string[] {
  if (signal.kind === 'record') return signal.words;
  return typeof signal.words === 'function' ? (signal.fixed ?? []) : signal.words;
}

const matched = (text: string): string => text.toLowerCase().replace(/\s+/gu, ' ').trim();

/** The files scanned, relative to `test/`, in order. */
function scannedFiles(testRoot: string): string[] {
  const files: string[] = [];
  const visit = (folder: string): void => {
    for (const entry of readdirSync(join(testRoot, folder), { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (/\.(?:ts|mjs)$/u.test(entry.name)) files.push(path.split(sep).join('/'));
    }
  };
  for (const folder of SCANNED_FOLDERS) {
    try {
      visit(folder);
    } catch {
      // A folder the tree does not have has nothing to scan.
    }
  }
  return files.sort();
}

/** The runner calls whose first argument is a title. */
const TITLED = new Set(['it', 'test', 'describe']);

const nameOf = (node: Node): string | undefined => (isIdentifier(node) ? node.text : undefined);

/** The first name of a chain of calls and property reads. */
function rootOf(node: Node): string | undefined {
  if (isIdentifier(node)) return node.text;
  if (isPropertyAccessExpression(node) || isCallExpression(node)) return rootOf(node.expression);
  return undefined;
}

/** Whether a call's first argument is a title: `it(...)`, `it.only(...)`, `it.each(table)(...)`; not `it.each(table)` itself. */
function titles(call: Node): boolean {
  if (!isCallExpression(call)) return false;
  const root = rootOf(call.expression);
  if (root === undefined || !TITLED.has(root)) return false;
  const callee = call.expression;
  if (isPropertyAccessExpression(callee)) {
    const last = nameOf(callee.name);
    return last !== 'each' && last !== 'for';
  }
  return true;
}

/** The text a string-like node holds, as a person reads it: `undefined` when it holds none. */
function textOf(node: Node): string | undefined {
  if (
    isStringLiteral(node) ||
    isNoSubstitutionTemplateLiteral(node) ||
    isTemplateHead(node) ||
    isTemplateMiddle(node) ||
    isTemplateTail(node)
  ) {
    return node.text;
  }
  // A regular expression escapes its punctuation: what it matches is read without the escapes.
  if (isRegularExpressionLiteral(node)) return node.text.replace(/\\(.)/gu, '$1');
  return undefined;
}

/** The module a node names, when it loads one. */
function specifierOf(node: Node): Node | undefined {
  if (isImportDeclaration(node) || isExportDeclaration(node)) return node.moduleSpecifier;
  if (isImportTypeNode(node)) {
    return isLiteralTypeNode(node.argument) ? node.argument.literal : node.argument;
  }
  if (isCallExpression(node) && node.expression.kind === SyntaxKind.ImportKeyword) {
    return node.arguments[0];
  }
  return undefined;
}

interface Read {
  /** The places where a string holds a word: line and signal. */
  readonly words: { line: number; signal: string }[];
  /** The module specifiers that name the driver's record, with their lines. */
  readonly imports: { line: number; specifier: string }[];
}

function readFile(source: SourceFile, signals: readonly (ScreenSignal | RecordSignal)[]): Read {
  const words: Read['words'] = [];
  const imports: Read['imports'] = [];
  const exempt: [number, number][] = [];
  const guarded = signals.map((signal) => ({
    name: signal.name,
    words: guardedWords(signal)
      .map(matched)
      .filter((text) => text !== ''),
  }));
  const visit = (node: Node): void => {
    if (titles(node) && isCallExpression(node)) {
      const [title] = node.arguments;
      if (title !== undefined) exempt.push([title.getStart(), title.end]);
    }
    const specifier = specifierOf(node);
    if (specifier !== undefined) {
      const text = textOf(specifier);
      if (text !== undefined && DRIVER_IMPORT.test(text)) {
        imports.push({ line: lineAt(source.text, specifier.getStart()), specifier: text });
      }
    }
    const text = textOf(node);
    const start = node.getStart();
    if (text !== undefined && !exempt.some(([from, to]) => start >= from && start < to)) {
      const held = matched(text);
      for (const signal of guarded) {
        if (signal.words.some((word) => held.includes(word))) {
          words.push({ line: lineAt(source.text, start), signal: signal.name });
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return { words, imports };
}

/**
 * Finds the code that holds a signal's words, an allowed file that holds
 * none, and a module file that imports the driver's record of the wording.
 *
 * @param testRoot - The `test/` folder.
 * @param signals - The signals whose words are guarded.
 * @param allowed - The files allowed to hold words.
 * @returns What is wrong, in file order; empty when the code is as the list says.
 */
export function findWordsViolations(
  testRoot: string,
  signals: readonly (ScreenSignal | RecordSignal)[],
  allowed: readonly AllowedFile[] = [],
): WordsViolation[] {
  const files = scannedFiles(testRoot);
  const reads = readParsed(
    files.map((file) => join(testRoot, file)),
    (_path, source) => readFile(source, signals),
  );
  const violations: WordsViolation[] = [];
  const used = new Set<string>();
  for (const file of files) {
    const read = reads.get(join(testRoot, file));
    if (read === undefined) continue;
    if (MODULE_FILES.includes(file)) {
      violations.push(
        ...read.imports.map(({ line, specifier }) => ({
          file,
          line,
          signal: specifier,
          problem: 'driver import' as const,
        })),
      );
      continue;
    }
    if (read.words.length > 0 && allowed.some((entry) => entry.file === file)) used.add(file);
    if (allowed.some((entry) => entry.file === file)) continue;
    violations.push(
      ...read.words.map(({ line, signal }) => ({ file, line, signal, problem: 'words' as const })),
    );
  }
  return [
    ...violations,
    ...allowed
      .filter((entry) => !used.has(entry.file))
      .map((entry) => ({ file: entry.file, line: 0, signal: '', problem: 'unused' as const })),
  ];
}
