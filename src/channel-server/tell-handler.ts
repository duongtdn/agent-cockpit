/**
 * Gives a fact to a handler of the app's: what it throws goes to
 * `console.error`, and the handlers after it are still told.
 *
 * @param handler - The app's handler.
 * @param fact - What it is told.
 */
export function tellHandler<Fact>(handler: (fact: Fact) => void, fact: Fact): void {
  try {
    handler(fact);
  } catch (error) {
    console.error(error);
  }
}
