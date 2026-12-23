import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { aRealFileInsideTheRoot, type Check } from './launch-rules.ts';

/** A file of one certificate and nothing before, after or beside it. */
const ONE_CERTIFICATE =
  /^-----BEGIN CERTIFICATE-----\n([A-Za-z0-9+/=\n]+)\n-----END CERTIFICATE-----\n?$/;

/**
 * Gives the rule of the certificate the agent is told to trust: the run's
 * own, for the endpoint's address alone, which says itself that it is no
 * authority. Whatever the machine's own rules of signing are, it then
 * vouches for no other server.
 *
 * @param endpoint - The launch's endpoint, which passed `endpointProblem`.
 */
export function certificateOf(endpoint: string): Check<string> {
  return (file, root) => {
    const problem = aRealFileInsideTheRoot(file, root);
    if (problem !== undefined) return problem;
    const certificate = onlyCertificateIn(readFileSync(file, 'utf8'));
    if (certificate === undefined) return 'not a file of exactly one certificate';
    const extensions = extensionsOf(certificate.raw);
    // `ca` false alone is not enough: it is so too of one that says nothing of it and may sign.
    if (certificate.ca || !extensions.some((extension) => extension.equals(NO_AUTHORITY))) {
      return 'a certificate with no critical basicConstraints of CA:FALSE';
    }
    const names = `IP Address:${new URL(endpoint).hostname}`;
    // A common name is taken for the name of a server by a reader that finds no other name.
    if (certificate.subjectAltName !== names || !NAMES_NO_SERVER.test(certificate.subject)) {
      return "a certificate for more or other than the endpoint's address";
    }
    return extensions.every((extension) => HARMLESS_EXTENSIONS.some((id) => hasId(extension, id)))
      ? undefined
      : 'a certificate with an extension that has no rule';
  };
}

/** The one certificate a text holds, its bytes the whole of the block. */
function onlyCertificateIn(text: string): X509Certificate | undefined {
  const base64 = ONE_CERTIFICATE.exec(text)?.[1];
  if (base64 === undefined) return undefined;
  try {
    const certificate = new X509Certificate(text);
    return certificate.raw.equals(Buffer.from(base64, 'base64')) ? certificate : undefined;
  } catch {
    return undefined;
  }
}

/** A subject of a common name alone, which has no dot, as the name of no server on a network has. */
const NAMES_NO_SERVER = /^CN=[A-Za-z0-9-]+$/;

/** The extension `basicConstraints`, critical, its value the empty sequence: `CA:FALSE`. */
const NO_AUTHORITY = Buffer.from('300c0603551d130101ff04023000', 'hex');

/** The ids, as they are encoded, of the names, the constraint and the marks of the two keys. */
const HARMLESS_EXTENSIONS: readonly string[] = [
  '0603551d11',
  '0603551d13',
  '0603551d0e',
  '0603551d23',
];

/** Whether an extension begins with an id, after its own head, whose length is of one to three bytes. */
function hasId(extension: Buffer, id: string): boolean {
  return bodyOf(extension)
    .subarray(0, id.length / 2)
    .equals(Buffer.from(id, 'hex'));
}

/** The tag of a certificate's extensions among its parts, and that of a sequence. */
const EXTENSIONS_TAG = 0xa3;

/**
 * Reads each extension of a certificate, its bytes whole: `X509Certificate`
 * tells neither whether one is critical nor whether it is there. Read in
 * its place, never searched for: a name may hold any bytes.
 */
function extensionsOf(certificate: Buffer): Buffer[] {
  const [signed] = partsOf(bodyOf(certificate));
  const wrapped = partsOf(bodyOf(signed ?? NOTHING)).find(([tag]) => tag === EXTENSIONS_TAG);
  const [list] = partsOf(bodyOf(wrapped ?? NOTHING));
  return partsOf(bodyOf(list ?? NOTHING));
}

const NOTHING = Buffer.alloc(0);

/** Where the content of the first element of some DER begins, and where it ends. */
function boundsOf(der: Buffer): { readonly start: number; readonly end: number } {
  const first = der[1] ?? 0;
  if (first < 0x80) return { start: 2, end: 2 + first };
  const lengthBytes = first & 0x7f;
  const start = 2 + lengthBytes;
  return { start, end: start + der.readUIntBE(2, lengthBytes) };
}

/** The content of an element. */
function bodyOf(element: Buffer): Buffer {
  if (element.length === 0) return element;
  const { start, end } = boundsOf(element);
  return element.subarray(start, end);
}

/** The elements that stand one after the other in a content, each with its head. */
function partsOf(content: Buffer): Buffer[] {
  if (content.length === 0) return [];
  const { end } = boundsOf(content);
  return [content.subarray(0, end), ...partsOf(content.subarray(end))];
}
