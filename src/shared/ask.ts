/**
 * The agent's asks: what a person must decide before the agent goes on, as
 * the app sees and answers them, and how each one was settled. Both sides
 * read them from here: the server's `cockpit.asks` and the client's
 * `asks` give and take the same values.
 *
 * @packageDocumentation
 */

/**
 * The agent asks whether it may run a tool: its permission dialog. The app
 * draws it from these fields alone and answers it with a
 * {@link PermissionAnswer}.
 */
export interface PermissionAsk {
  /** The ask's id, to answer it by: opaque, unique for the cockpit process's life. */
  readonly id: string;
  /** The key of the unit of work whose session asks. */
  readonly key: string;
  /** Its kind. */
  readonly kind: 'permission';
  /** The agent's name for the tool (`Bash`, `Write`). */
  readonly tool: string;
  /** The tool's input as the agent gave it: a JSON object, its own `description` field included. */
  readonly input: { readonly [field: string]: unknown };
  /** The agent's one-line description of the call, when it gives one. */
  readonly description?: string;
  /**
   * Who can answer it: the app (`'app'`), or only a person in the session's
   * terminal (`'terminal'`), the app's answer then refused `terminal-only`.
   */
  readonly answerable: 'app' | 'terminal';
  /** When the ask opened, an ISO 8601 time. */
  readonly since: string;
}

/** One option of a {@link Question}. */
export interface QuestionOption {
  /** What the option says: the label an answer names it by. */
  readonly label: string;
  /** What the option means, when the agent gives it. */
  readonly description?: string;
}

/** One question of a {@link QuestionAsk}. */
export interface Question {
  /** The question. */
  readonly text: string;
  /** Its short label, when the agent gives one. */
  readonly header?: string;
  /** Its options, in the agent's order. */
  readonly options: readonly QuestionOption[];
  /** Whether several options may be chosen; else exactly one. */
  readonly multiple: boolean;
}

/**
 * The agent asks a person a few questions, each with its options and room
 * for a free answer. The app draws them from these fields alone and
 * answers them all at once with a {@link QuestionAnswer}.
 */
export interface QuestionAsk {
  /** The ask's id, to answer it by: opaque, unique for the cockpit process's life. */
  readonly id: string;
  /** The key of the unit of work whose session asks. */
  readonly key: string;
  /** Its kind. */
  readonly kind: 'question';
  /** The questions, at least one, in the agent's order. */
  readonly questions: readonly Question[];
  /** Who can answer it: as {@link PermissionAsk.answerable}. */
  readonly answerable: 'app' | 'terminal';
  /** When the ask opened, an ISO 8601 time. */
  readonly since: string;
}

/**
 * The agent asks a person to approve its plan before it leaves plan mode.
 * The app shows the plan and answers with a {@link PlanAnswer}.
 */
export interface PlanAsk {
  /** The ask's id, to answer it by: opaque, unique for the cockpit process's life. */
  readonly id: string;
  /** The key of the unit of work whose session asks. */
  readonly key: string;
  /** Its kind. */
  readonly kind: 'plan';
  /** The plan, as Markdown text: empty when the agent shows none, asking only to leave plan mode. */
  readonly plan: string;
  /** Who can answer it: as {@link PermissionAsk.answerable}. */
  readonly answerable: 'app' | 'terminal';
  /** When the ask opened, an ISO 8601 time. */
  readonly since: string;
}

/** Anything the agent asks a person, one kind per member. */
export type Ask = PermissionAsk | QuestionAsk | PlanAsk;

/**
 * The answer to a {@link PermissionAsk}: allow the call, once or for the
 * rest of the session (`remember: 'session'`), or deny it, with a message
 * the agent gives the model (non-empty, at most 100,000 characters). No
 * other field is taken.
 */
export type PermissionAnswer =
  | { readonly allow: true; readonly remember?: 'session' }
  | { readonly allow: false; readonly message?: string };

/**
 * The answer to a {@link QuestionAsk}: one entry per question, in the
 * questions' order, each either `choices` — distinct labels of that
 * question's options, exactly one unless the question is `multiple` — or
 * `text`, a free answer (non-empty, at most 100,000 characters). A question
 * is answered whole; the way out is an interrupt. No other field is taken.
 */
export type QuestionAnswer = {
  readonly answers: readonly (
    | { readonly choices: readonly string[] }
    | { readonly text: string }
  )[];
};

/**
 * The answer to a {@link PlanAsk}: approve it, the session going on in the
 * permission mode `mode` names (in the driver's words) when given, or
 * reject it, with a message the agent gives the model (non-empty, at most
 * 100,000 characters). A `mode` the agent does not go on in after a plan,
 * or that the cockpit could not launch a session in, is refused. No other
 * field is taken.
 */
export type PlanAnswer =
  | { readonly approve: true; readonly mode?: string }
  | { readonly approve: false; readonly message?: string };

/** The answer to an {@link Ask}, of its kind. */
export type AskAnswer = PermissionAnswer | QuestionAnswer | PlanAnswer;

/**
 * An ask settled, and by whom: the app's answer (`'app'`), a person in the
 * terminal (`'terminal'`), or neither, the ask gone with its turn or its
 * session (`'cancelled'`).
 */
export interface AskSettled {
  /** The ask's id. */
  readonly id: string;
  /** The key of the unit of work whose session asked. */
  readonly key: string;
  /** What settled it. */
  readonly by: 'app' | 'terminal' | 'cancelled';
}
