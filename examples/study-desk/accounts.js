// The app's users: who is signed in to a browser, and whose agent holds a
// token. In memory, and made anew at each start: a real app has its own
// sign-in and storage, and takes from here what a token and a cookie need.

import { createHash, randomBytes } from 'node:crypto';

/**
 * The sign-in's cookie. By its `__Host-` a browser takes it only with
 * `Secure`, `Path=/` and no `Domain`: no other subdomain can set one.
 */
const COOKIE = '__Host-study-desk';

/** How long a sign-in lasts, in seconds. */
const SIGN_IN_LASTS = 8 * 60 * 60;

/**
 * Creates the accounts.
 *
 * @param names - The users' names, each its id too.
 * @returns What the server asks of them, below.
 */
export function createAccounts(names) {
  // A real app keeps of a password only a slow hash (scrypt, argon2): people choose guessable ones.
  const passwords = new Map(names.map((name) => [name, randomBytes(9).toString('base64url')]));
  /** Who is signed in, by the digest of their cookie's secret. */
  const signIns = new Map();
  /** Whose agent each token is, by the token's digest. One token a user. */
  const tokens = new Map();

  function forgetToken(user) {
    for (const [digest, owner] of tokens) if (owner === user) tokens.delete(digest);
  }

  return {
    /** Each user's name and password, for the terminal to print. */
    passwords: () => [...passwords],

    /**
     * The user a browser's request is of, by its cookie, or `undefined`. The
     * one function that says so, for the app's routes and the cockpit alike:
     * where two differed, a page reloaded on `no-user` would reload for ever.
     */
    userOf: (request) => signIns.get(digestOf(secretIn(request))),

    /**
     * Signs a person in to the browser a request comes from.
     *
     * @returns The `Set-Cookie` header; `undefined` for a wrong name or
     * password, which the answer does not tell apart.
     */
    signIn(request, name, password) {
      if (!passwords.has(name) || passwords.get(name) !== password) return undefined;
      // The one its browser had ends: a page still open under it would go on as its user.
      signIns.delete(digestOf(secretIn(request)));
      const secret = randomBytes(32).toString('base64url');
      const digest = digestOf(secret);
      signIns.set(digest, name);
      setTimeout(() => signIns.delete(digest), SIGN_IN_LASTS * 1000).unref();
      return cookieOf(secret, SIGN_IN_LASTS);
    },

    /** Signs the browser out, on the server too. Returns the `Set-Cookie` header that takes its cookie away. */
    signOut(request) {
      signIns.delete(digestOf(secretIn(request)));
      return cookieOf('', 0);
    },

    /** The user a token is of, or `undefined`. */
    userOfToken: (token) => tokens.get(digestOf(token)),
    hasToken: (user) => [...tokens.values()].includes(user),
    forgetToken,

    /** Makes a user's token, in place of the one they had. It is kept nowhere: show it now, once. */
    newToken(user) {
      // "made-up": what the scripted agent of `DEMO.md` may be given, and nothing that looks real.
      const token = `made-up-${randomBytes(32).toString('hex')}`;
      forgetToken(user);
      tokens.set(digestOf(token), user);
      return token;
    },
  };
}

/** All that is kept of a secret. A fast hash will do: nobody can try 32 random bytes one by one. */
function digestOf(secret) {
  return createHash('sha256').update(secret).digest('hex');
}

/**
 * `HttpOnly`: no script of the page's can read it. `Secure`: it is sent over
 * TLS alone; Chromium and Firefox take this very machine for as good, another
 * browser may not keep it here. `SameSite=Strict`: no other site's page can have
 * it sent.
 */
function cookieOf(secret, maxAge) {
  return `${COOKIE}=${secret}; Max-Age=${maxAge}; Path=/; Secure; HttpOnly; SameSite=Strict`;
}

function secretIn({ headers }) {
  const cookies = headers.cookie?.split('; ') ?? [];
  return cookies.find((each) => each.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '';
}
