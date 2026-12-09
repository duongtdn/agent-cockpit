import { liveToken } from './live-harness.ts';

/** Fails the live run at once, before any agent starts, when the person gave no token. */
export default function requireTheToken(): void {
  liveToken(process.env);
}
