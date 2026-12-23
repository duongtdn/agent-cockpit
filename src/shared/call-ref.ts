/**
 * Reads the agent's own id of a channel call from the call's `_meta`: Claude
 * Code's `claudecode/toolUseId`, which its hooks of the call carry as
 * `tool_use_id`, and which it sends again when it makes the same call anew.
 *
 * @param meta - The call's `_meta`, as received.
 * @returns The id; nothing for a call that carries none, or one that is no text.
 */
export function callRefOf(meta: Readonly<Record<string, unknown>>): string | undefined {
  const ref = meta['claudecode/toolUseId'];
  return typeof ref === 'string' ? ref : undefined;
}
