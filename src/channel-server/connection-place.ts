/** What the public records of a connection name it by, beside the connection. */
export interface ConnectionPlace {
  /** The session whose agent the connection is, in a cockpit of sessions. */
  readonly session?: { readonly key: string };
}
