import type { TranscriptEntry } from './transcript-files.ts';

/** A block of a message's content: a text, a tool's call, or a tool's result. */
export type Block = Readonly<Record<string, unknown>>;

/** The blocks of a message's content; a text alone is one block. */
export function blocksOf(content: unknown): readonly Block[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content : [];
}

/** The blocks of the message a transcript's entry holds; none when it holds no message. */
export function entryBlocks({ message }: TranscriptEntry): readonly Block[] {
  return blocksOf(((message ?? {}) as { content?: unknown }).content);
}

/** The text of a block: its own, or its result's. */
export function blockText({ text, content }: Block): string {
  if (typeof text === 'string') return text;
  return blocksOf(content).map(blockText).join('');
}
