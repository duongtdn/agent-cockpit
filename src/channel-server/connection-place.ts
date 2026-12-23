/** What the public records of a connection name it by, beside the connection. */
export interface ConnectionPlace {
  /** The session whose agent the connection is, in a cockpit of sessions. */
  readonly session?: { readonly key: string };
  /** The target its work is assigned to: a session's `{ key }`, with its user where the app has users. */
  readonly target?: { readonly user?: string; readonly key: string };
}
