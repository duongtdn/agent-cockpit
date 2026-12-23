/**
 * Reads the path a request's URL names, without its query: as it is, never
 * decoded, so that one path has one way to be written.
 *
 * @param url - The URL, as Node gave it.
 * @returns The path.
 */
export function pathOf(url: string): string {
  const query = url.indexOf('?');
  return query === -1 ? url : url.slice(0, query);
}
