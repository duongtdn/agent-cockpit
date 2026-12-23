import { z } from 'zod';

/** An origin an app lists: as a browser sends it. */
export const webOrigin = z
  .string()
  .refine(
    isWebOrigin,
    'Expected an origin as a browser sends it: http: or https:, the host in lower case, a port or none, no path (https://app.example).',
  );

/** An `http:` or `https:` origin as a browser sends it: what `URL` gives back as its own origin. */
function isWebOrigin(text: string): boolean {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  return (url?.protocol === 'http:' || url?.protocol === 'https:') && url.origin === text;
}

/**
 * Tells whether a request's `Origin` is one the app listed, exactly.
 *
 * @param origin - The header.
 * @param origins - The app's origins.
 */
export function isListedOrigin(origin: string, origins: readonly string[]): boolean {
  return origins.includes(origin);
}

/**
 * Tells whether a request's `Host` is the host and port of an origin the
 * app listed.
 *
 * @param host - The header.
 * @param origins - The app's origins.
 */
export function isListedHost(host: string, origins: readonly string[]): boolean {
  // An origin names its host as a browser's `Host` does: in lower case, its
  // default port left out.
  return origins.some((origin) => new URL(origin).host === host.toLowerCase());
}
