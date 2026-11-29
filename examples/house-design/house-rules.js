// What the app keeps of a house, and when: the rules its server's store
// (`houses.js`) and its page both apply, written once. Pure: no I/O, no
// import. An entry is `{ model?, awaited? }`, `awaited` the review the
// agent asked for later: `{ version, summary, since? }`. Each rule returns
// the next entry, a new object, and leaves the one it was given unchanged.

/**
 * Takes a model the agent published. Only a newer version is kept: a
 * notice and a read-back may cross, and the older must not win. A newer
 * model drops an awaited review of an older version, which would be a
 * review of a model that is no longer the latest.
 *
 * @param entry - The house's entry.
 * @param model - The model published.
 * @returns The next entry; the one given when the model is not newer.
 */
export function withModel(entry, model) {
  if (entry.model !== undefined && model.version <= entry.model.version) return entry;
  const { awaited, ...rest } = entry;
  if (awaited !== undefined && awaited.version < model.version) return { ...rest, model };
  return { ...entry, model };
}

/**
 * Takes a review the agent asked for, to come later: kept when it is of
 * the kept model's version or a newer one (its notice may come before its
 * model's), and of no older version than a review already awaited.
 *
 * @param entry - The house's entry.
 * @param asked - `{ version, summary, since }`.
 * @returns The next entry; the one given when the review is of an older version.
 */
export function withReviewAsked(entry, asked) {
  const newest = Math.max(entry.model?.version ?? 0, entry.awaited?.version ?? 0);
  if (asked.version < newest) return entry;
  return { ...entry, awaited: { ...asked } };
}

/**
 * Takes what the server's store holds of a house, as the page reads it
 * back: the server is the truth. The model is the newer of the two. The
 * awaited review is the server's, except one of the page's of a version
 * above everything the server's snapshot holds: its notice reached the page
 * after the snapshot was taken, so the snapshot cannot speak for it. As
 * with `withModel`, no review is kept of a version older than the model:
 * the page may have taken a newer model after the snapshot was taken.
 *
 * @param page - The page's entry.
 * @param server - The server's entry: `{ model?, awaited? }`.
 * @returns The next entry for the page.
 */
export function withServerView(page, server) {
  const model = newer(page.model, server.model);
  const snapshot = Math.max(server.model?.version ?? 0, server.awaited?.version ?? 0);
  const candidate =
    page.awaited !== undefined && page.awaited.version > snapshot ? page.awaited : server.awaited;
  const awaited =
    candidate !== undefined && candidate.version >= (model?.version ?? 0) ? candidate : undefined;
  return {
    ...(model === undefined ? {} : { model }),
    ...(awaited === undefined ? {} : { awaited }),
  };
}

/** The model of the higher version; the server's on a tie. */
function newer(pageModel, serverModel) {
  if (pageModel === undefined) return serverModel;
  if (serverModel === undefined) return pageModel;
  return pageModel.version > serverModel.version ? pageModel : serverModel;
}
