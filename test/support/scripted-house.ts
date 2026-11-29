import {
  type LoggedRequest,
  type RequestMessage,
  type ToolResult,
  type Turn,
  toolCallIn,
  toolResultIn,
  toolUse,
  turn,
} from './fake-api/index.ts';

/**
 * How the examples' scripted API designs a house for `examples/house-design`:
 * it publishes a model through the example's channel, then waits for the
 * person's review (`awaitReview`) or asks for it later (`reviewRequested`),
 * by what the design prompt asked; it revises the rooms a review comments
 * on, each 4 m² larger, and publishes the next version. It reads the
 * conversation's history: the last model it published, and the prompt that
 * set the mode.
 */

/** The example's app name, which names its channel's server: its tools are `mcp__<name>__<message>`. */
const APP = 'house-design';
const PUBLISH = `mcp__${APP}__publishModel`;
const AWAIT_REVIEW = `mcp__${APP}__awaitReview`;
const REVIEW_REQUESTED = `mcp__${APP}__reviewRequested`;

/** A design prompt, at the start of its text block: the house its group. */
const DESIGN_PROMPT = /^Design the house ([a-z][a-z0-9-]*)\./;

/** A later review's prompt, at the start of its text block: the house, the version, whether approved. */
const REVIEW_PROMPT =
  /^Review of the house ([a-z][a-z0-9-]*), version (\d+): (approved|changes asked)\./;

/** A comment's line in a later review's prompt: the room its group. */
const COMMENT_LINE = /^- ([a-z][a-z0-9-]*): /gm;

/** How much larger a room a comment names becomes, in m². */
const ENLARGED_BY = 4;

interface Room {
  readonly id: string;
  readonly name: string;
  readonly area: number;
}

interface HouseModel {
  readonly version: number;
  readonly house: string;
  readonly floors: readonly { readonly name: string; readonly rooms: readonly Room[] }[];
}

/** What a prompt of the conversation asks: a design, now or later, or a later review. */
type HousePrompt =
  | { readonly kind: 'design'; readonly house: string; readonly mode: 'now' | 'later' }
  | {
      readonly kind: 'review';
      readonly house: string;
      readonly approved: boolean;
      readonly rooms: readonly string[];
    };

type Block = Readonly<Record<string, unknown>>;

/** The first model of a house. */
function firstModel(house: string): HouseModel {
  return {
    version: 1,
    house,
    floors: [
      {
        name: 'Ground floor',
        rooms: [
          { id: 'hall', name: 'Hall', area: 8 },
          { id: 'kitchen', name: 'Kitchen', area: 16 },
          { id: 'living', name: 'Living room', area: 24 },
        ],
      },
      {
        name: 'Upper floor',
        rooms: [
          { id: 'bedroom', name: 'Bedroom', area: 16 },
          { id: 'bath', name: 'Bathroom', area: 8 },
          { id: 'study', name: 'Study', area: 12 },
        ],
      },
    ],
  };
}

/** What the first model's review summary says. */
const FIRST_SUMMARY = 'Version 1: two floors, six rooms.';

/**
 * The scripted API's turn in a house's conversation, read from its last
 * user message: a prompt in it first (the agent sends a prompt typed after
 * an interrupted call with that call's result), else a channel tool's
 * result.
 *
 * @param request - The conversation request.
 * @returns The turn; `undefined` when the conversation is no house's, or
 * its last message is nothing this design answers.
 */
export function houseDesignAnswer(request: LoggedRequest): Turn | undefined {
  const messages = request.body?.messages ?? [];
  const mode = lastPrompt(messages);
  if (mode === undefined) return undefined;
  const last = messages.findLast(({ role }) => role === 'user');
  const lastModel = lastPublished(messages);
  const prompted = promptIn(last);
  if (prompted?.kind === 'design') return publish(lastModel, prompted.house, []);
  if (prompted?.kind === 'review') {
    return prompted.approved
      ? approved(prompted.house, lastModel)
      : publish(lastModel, prompted.house, prompted.rooms);
  }
  const result = toolResultIn(last);
  if (result === undefined) return undefined;
  return answerToResult(result, toolCallIn(messages, result.callId), mode, messages);
}

/** What follows a channel tool's result. */
function answerToResult(
  result: ToolResult,
  call: Block | undefined,
  mode: HousePrompt,
  messages: readonly RequestMessage[],
): Turn | undefined {
  const lastModel = lastPublished(messages);
  switch (call?.name) {
    case PUBLISH: {
      if (result.isError) return turn(`The model was refused: ${result.text}`);
      if (lastModel === undefined) return undefined;
      const asked = { version: lastModel.version, summary: summaryOf(lastModel, messages) };
      const later = mode.kind === 'review' || mode.mode === 'later';
      return turn(toolUse(later ? REVIEW_REQUESTED : AWAIT_REVIEW, asked));
    }
    case AWAIT_REVIEW: {
      const review = result.isError ? undefined : reviewIn(result.text);
      if (review === undefined) return turn(`The review did not come back: ${result.text}`);
      return review.approved
        ? approved(mode.house, lastModel)
        : publish(lastModel, mode.house, review.rooms);
    }
    case REVIEW_REQUESTED: {
      const { version } = call.input as { readonly version: number };
      return turn(`I asked for your review of version ${version}; it comes later.`);
    }
    default:
      return undefined;
  }
}

function approved(house: string, model: HouseModel | undefined): Turn {
  return turn(`The house ${house} is approved at version ${model?.version ?? 1}.`);
}

/** Publishes the next model: the first, or the last one revised by the rooms commented on. */
function publish(last: HouseModel | undefined, house: string, rooms: readonly string[]): Turn {
  if (last === undefined) return turn(toolUse(PUBLISH, { ...firstModel(house) }));
  const commented = new Set(rooms);
  return turn(
    toolUse(PUBLISH, {
      ...last,
      version: last.version + 1,
      floors: last.floors.map((floor) => ({
        ...floor,
        rooms: floor.rooms.map((room) =>
          commented.has(room.id) ? { ...room, area: room.area + ENLARGED_BY } : room,
        ),
      })),
    }),
  );
}

/** What changed in a model since the one published before it, in the model's order. */
function summaryOf(model: HouseModel, messages: readonly RequestMessage[]): string {
  const before = published(messages).at(-2);
  if (before === undefined) return FIRST_SUMMARY;
  const areas = new Map(roomsOf(before).map((room) => [room.id, room.area]));
  const changed = roomsOf(model)
    .filter((room) => areas.get(room.id) !== room.area)
    .map((room) => `${room.name} enlarged to ${room.area} m²`);
  return `Version ${model.version}: ${changed.length === 0 ? 'no room changed' : changed.join(', ')}.`;
}

function roomsOf(model: HouseModel): readonly Room[] {
  return model.floors.flatMap((floor) => floor.rooms);
}

/** The prompt of the conversation's last user message that holds one: it sets the mode. */
function lastPrompt(messages: readonly RequestMessage[]): HousePrompt | undefined {
  for (let at = messages.length - 1; at >= 0; at--) {
    const message = messages[at];
    if (message?.role !== 'user') continue;
    const prompted = promptIn(message);
    if (prompted !== undefined) return prompted;
  }
  return undefined;
}

/** The house's prompt a message holds: the text block that starts with one; the agent adds its reminders as blocks of their own. */
function promptIn(message: RequestMessage | undefined): HousePrompt | undefined {
  for (const text of textsOf(message)) {
    const design = DESIGN_PROMPT.exec(text);
    if (design !== null) {
      const house = design[1] as string;
      return { kind: 'design', house, mode: text.includes('awaitReview') ? 'now' : 'later' };
    }
    const review = REVIEW_PROMPT.exec(text);
    if (review !== null) {
      return {
        kind: 'review',
        house: review[1] as string,
        approved: review[3] === 'approved',
        rooms: [...text.matchAll(COMMENT_LINE)].map((line) => line[1] as string),
      };
    }
  }
  return undefined;
}

function textsOf(message: RequestMessage | undefined): string[] {
  if (message === undefined) return [];
  if (typeof message.content === 'string') return [message.content];
  return message.content.flatMap(({ type, text }) =>
    type === 'text' && typeof text === 'string' ? [text] : [],
  );
}

/** The models the conversation published, in order: the inputs of its `publishModel` calls. */
function published(messages: readonly RequestMessage[]): HouseModel[] {
  return messages.flatMap(({ role, content }) =>
    role === 'assistant' && typeof content !== 'string'
      ? content
          .filter(({ type, name }) => type === 'tool_use' && name === PUBLISH)
          .map(({ input }) => input as HouseModel)
      : [],
  );
}

function lastPublished(messages: readonly RequestMessage[]): HouseModel | undefined {
  return published(messages).at(-1);
}

/** A review, as `awaitReview`'s result gives it as JSON: whether approved, the rooms commented on. */
function reviewIn(text: string): { approved: boolean; rooms: string[] } | undefined {
  try {
    const parsed = JSON.parse(text) as {
      approved?: unknown;
      comments?: readonly { room?: unknown }[];
    };
    if (typeof parsed.approved !== 'boolean') return undefined;
    const rooms = (parsed.comments ?? []).flatMap(({ room }) =>
      typeof room === 'string' ? [room] : [],
    );
    return { approved: parsed.approved, rooms };
  } catch {
    return undefined;
  }
}
