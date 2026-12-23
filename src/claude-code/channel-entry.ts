/**
 * The channel server's own timeout of a call, 30 days in milliseconds: it
 * wins over the agent's tool timeout, and a call waits for a person.
 */
const CHANNEL_TIMEOUT_MS = 2_592_000_000;

/** Where a channel's entry has its token from. */
export interface EntryToken {
  /** The headers of every request, as they are. */
  readonly headers: { readonly Authorization: string };
  /** A shell command that prints headers as JSON: each takes the place of the one above of its name. */
  readonly headersHelper?: string;
}

/**
 * Makes the entry of an app's channel in Claude Code's MCP configuration: an
 * `http` server with a timeout of its own. The one writer of it, for a
 * session the driver launches and for an agent a user starts: they differ in
 * where the token is alone.
 *
 * @param url - The channel's address.
 * @param token - See {@link EntryToken}.
 * @returns The entry, as the agent reads it.
 */
export function channelEntry(url: string, token: EntryToken): object {
  return { type: 'http', url, ...token, timeout: CHANNEL_TIMEOUT_MS };
}
