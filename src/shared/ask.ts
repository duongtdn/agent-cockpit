/**
 * The agent's asks: what a person must decide before the agent goes on, as
 * the app sees and answers them, and how each one was settled. Both sides
 * read them from here: the server's `cockpit.asks` and the client's
 * `asks` give and take the same values.
 *
 * @packageDocumentation
 */

/**
 * A background task that asked a person. Not exported from the package's
 * entry points: an app reads it as an ask's `task`.
 */
export interface AskingTask {
  /** Its id, as the session's `backgroundTasks` names it. */
  readonly id: string;
  /** Its type, as the agent names it (`''` when the agent gives none). */
  readonly type: string;
}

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
  /**
   * The background task that asked (see {@link AskingTask}). Absent for an
   * ask of the session's own.
   */
  readonly task?: AskingTask;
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
  /** The background task that asked: as {@link PermissionAsk.task}. */
  readonly task?: AskingTask;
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
  /** The background task that asked: as {@link PermissionAsk.task}. */
  readonly task?: AskingTask;
  /** When the ask opened, an ISO 8601 time. */
  readonly since: string;
}

/** What every field of an {@link InputForm} may carry beside its shape. */
interface InputFieldLabels {
  /** The field's label. */
  readonly title?: string;
  /** What the field is for. */
  readonly description?: string;
}

/**
 * One field of an {@link InputForm}, in MCP's flat shapes: a text (of a
 * `format`, when given), a number (`integer`: a whole one), a yes or no,
 * one choice (by `enum`, labelled by `enumNames`, or by `oneOf` entries of
 * a `const` and its `title`), or several choices (`type: 'array'`, its
 * `items` by `enum` or by `anyOf` entries). Bounds count a text's code
 * points and a list's items, both inclusive. A `default` is the server's
 * suggestion for the page to fill; the cockpit fills nothing.
 */
export type InputField = InputFieldLabels &
  (
    | {
        readonly type: 'string';
        readonly minLength?: number;
        readonly maxLength?: number;
        readonly format?: 'email' | 'uri' | 'date' | 'date-time';
        readonly default?: string;
      }
    | {
        readonly type: 'number' | 'integer';
        readonly minimum?: number;
        readonly maximum?: number;
        readonly default?: number;
      }
    | { readonly type: 'boolean'; readonly default?: boolean }
    | {
        readonly type: 'string';
        readonly enum: readonly string[];
        readonly enumNames?: readonly string[];
        readonly default?: string;
      }
    | {
        readonly type: 'string';
        readonly oneOf: readonly { readonly const: string; readonly title: string }[];
        readonly default?: string;
      }
    | {
        readonly type: 'array';
        readonly items:
          | { readonly type: 'string'; readonly enum: readonly string[] }
          | { readonly anyOf: readonly { readonly const: string; readonly title: string }[] };
        readonly minItems?: number;
        readonly maxItems?: number;
        readonly default?: readonly string[];
      }
  );

/**
 * The form an MCP server asks a person to fill: its fields, in the
 * server's order, and the names of those that must be filled. It holds
 * exactly the keywords the cockpit checks an answer against.
 */
export interface InputForm {
  /** Always an object of fields. */
  readonly type: 'object';
  /** The fields, by name. */
  readonly properties: { readonly [name: string]: InputField };
  /** The names of the fields an accept must fill. */
  readonly required?: readonly string[];
}

/**
 * An MCP server the agent uses asks a person for input: a form to fill, or
 * a URL to open. The app draws it from these fields alone and answers it
 * with an {@link InputAnswer}. It has exactly one of `form` and `url`.
 */
export interface InputAsk {
  /** The ask's id, to answer it by: opaque, unique for the cockpit process's life. */
  readonly id: string;
  /** The key of the unit of work whose session asks. */
  readonly key: string;
  /** Its kind. */
  readonly kind: 'input';
  /** The MCP server's name, as the agent gives it (a plugin's: `plugin:<plugin>:<server>`). */
  readonly server: string;
  /** The server's message: what it asks, as text to show, never as markup. */
  readonly message: string;
  /** The form to fill, for a form request. */
  readonly form?: InputForm;
  /** The absolute `http` or `https` URL to open, for a URL request: shown whole, opened only by the person. */
  readonly url?: string;
  /** Who can answer it: as {@link PermissionAsk.answerable}. */
  readonly answerable: 'app' | 'terminal';
  /** The background task that asked: as {@link PermissionAsk.task}. */
  readonly task?: AskingTask;
  /** When the ask opened, an ISO 8601 time. */
  readonly since: string;
}

/** Anything the agent asks a person, one kind per member. */
export type Ask = PermissionAsk | QuestionAsk | PlanAsk | InputAsk;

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

/**
 * The answer to an {@link InputAsk}: accept it, with `values` for a form —
 * one per field filled, each of its field's type (a text, a number, a
 * boolean, or a list of texts), every required field among them — and none
 * for a URL; decline it; or cancel it. No other field is taken.
 */
export type InputAnswer =
  | {
      readonly action: 'accept';
      readonly values?: {
        readonly [field: string]: string | number | boolean | readonly string[];
      };
    }
  | { readonly action: 'decline' }
  | { readonly action: 'cancel' };

/** The answer to an {@link Ask}, of its kind. */
export type AskAnswer = PermissionAnswer | QuestionAnswer | PlanAnswer | InputAnswer;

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
  /**
   * What the person answered in the terminal, when the agent told it: an
   * input request's only. No other settlement carries one.
   */
  readonly answer?: InputAnswer;
}
