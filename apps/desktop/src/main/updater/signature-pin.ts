/**
 * Update signature check for a self-signed release certificate.
 *
 * electron-updater's NSIS updater checks a downloaded installer before it runs
 * it: `publisherName` (written into resources/app-update.yml from
 * electron-builder.yml `win.signtoolOptions.publisherName`) must match the
 * signer, and its default check also needs Windows to report the signature as
 * fully trusted (`Get-AuthenticodeSignature` Status 0, "Valid"). See
 * electron-updater `windowsExecutableCodeSignatureVerifier.ts` and the
 * `verifyUpdateCodeSignature` setter on NsisUpdater (a custom function
 * `(publisherName: string[], path: string) => Promise<string | null>`; null
 * means the update is accepted, a string is the reason it is refused).
 *
 * Our releases are signed with a self-signed certificate (user decision
 * 2026-12-02). On a PC that has not imported that certificate as a trusted
 * root, Windows reports such a signature as intact but untrusted, so the
 * default check would refuse every update. Turning verification off instead
 * would accept an installer signed by anyone.
 *
 * This check pins the certificate instead: the update is accepted only when
 * - its signature is intact (Valid, or UnknownError where the signer's chain
 *   has exactly one problem: an untrusted root), and
 * - its signer subject matches a configured publisher name, and
 * - its signer certificate is the very certificate (same SHA-1 thumbprint)
 *   that signed the app that is running now, and
 * - both signature reads report the file that was asked for.
 * A certificate made by someone else can copy our subject but not our
 * thumbprint. The trade-off: a release signed with a new certificate (for
 * example after the old one expires) cannot auto-update an older install;
 * those players reinstall from the Releases page once.
 */
import { win32 } from 'node:path';

/** What `Get-AuthenticodeSignature` (plus a chain build) reports about one file. */
export interface AuthenticodeInfo {
  /** System.Management.Automation.SignatureStatus as a number. */
  status: number;
  /** The file the signature was read from, as PowerShell reports it. */
  path: string | null;
  /** The signer certificate's SHA-1 thumbprint (upper-case hex), or null if unsigned. */
  thumbprint: string | null;
  /** The signer certificate's subject DN, or null if unsigned. */
  subject: string | null;
  /** X509ChainStatusFlags names from building the signer's chain (revocation not checked); empty when it is clean. */
  chain: string[];
}

/**
 * SignatureStatus values (Microsoft.PowerShell.Security, Get-AuthenticodeSignature):
 * Valid = 0, UnknownError = 1, NotSigned = 2, HashMismatch = 3, NotTrusted = 4,
 * NotSupportedFileFormat = 5, Incompatible = 6.
 * https://learn.microsoft.com/dotnet/api/system.management.automation.signaturestatus
 */
export const SIGNATURE_STATUS = { valid: 0, unknownError: 1, notSigned: 2, hashMismatch: 3, notTrusted: 4 } as const;

/**
 * Whether a signature is intact. Checked on Windows 11 with throwaway
 * self-signed certificates (2026-12-02): a file signed with a self-signed
 * certificate whose root is not trusted on this PC reports UnknownError
 * (StatusMessage "A certificate chain processed, but terminated in a root
 * certificate which is not trusted by the trust provider"), its thumbprint,
 * and the chain status ["UntrustedRoot"]; the same file with one byte changed
 * reports HashMismatch; an unsigned or unparsable file reports NotSigned or
 * UnknownError with no signer. So UnknownError counts only with a signer and
 * a chain whose sole problem is UntrustedRoot. Everything else (including
 * NotTrusted, an explicitly distrusted signer) is refused.
 */
function isIntact(info: AuthenticodeInfo): boolean {
  if (info.thumbprint === null || info.subject === null) return false;
  if (info.status === SIGNATURE_STATUS.valid) return true;
  return info.status === SIGNATURE_STATUS.unknownError && info.chain.length === 1 && info.chain[0] === 'UntrustedRoot';
}

/** The CN of a subject DN ("CN=Name, O=Org" → "Name"), or the whole string when it has no CN. */
function commonName(dn: string): string {
  const m = /(?:^|,)\s*CN=("(?:[^"]|"")*"|[^,]*)/i.exec(dn);
  if (!m?.[1]) return dn.trim();
  const v = m[1].trim();
  return v.startsWith('"') ? v.slice(1, -1).replace(/""/g, '"') : v;
}

function subjectMatches(subject: string, publisherNames: readonly string[]): boolean {
  const cn = commonName(subject);
  return publisherNames.some((name) => name.trim() === subject.trim() || commonName(name) === cn);
}

/** Whether PowerShell's reported path is the requested file (Windows paths: normalised, case-insensitive). */
export function samePath(requested: string, reported: string | null): boolean {
  if (reported === null) return false;
  return win32.normalize(requested).toLowerCase() === win32.normalize(reported).toLowerCase();
}

/**
 * The decision, pure: null accepts the update, a string refuses it (electron-updater
 * then reports "New version … is not signed by the application owner: <reason>").
 */
export function checkPinnedSignature(publisherNames: readonly string[], update: AuthenticodeInfo, running: AuthenticodeInfo): string | null {
  if (!isIntact(update) || update.thumbprint === null || update.subject === null) {
    return `the update's signature is not intact (status ${update.status}${update.chain.length ? `, chain ${update.chain.join('+')}` : ''})`;
  }
  if (!subjectMatches(update.subject, publisherNames)) {
    return `the update is signed by "${update.subject}", not by ${publisherNames.join(' | ')}`;
  }
  if (!isIntact(running) || running.thumbprint === null) {
    return 'this installed copy is not signed, so the update certificate cannot be pinned; reinstall from the Releases page';
  }
  if (update.thumbprint.toUpperCase() !== running.thumbprint.toUpperCase()) {
    return 'the update is signed with a different certificate than this installed copy; reinstall from the Releases page';
  }
  return null;
}

/** Parses the one-line JSON printed by AUTHENTICODE_SCRIPT. */
export function parseAuthenticodeJson(stdout: string): AuthenticodeInfo {
  const raw = JSON.parse(stdout.trim()) as { Status?: unknown; Path?: unknown; Thumbprint?: unknown; Subject?: unknown; Chain?: unknown };
  const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
  return {
    status: typeof raw.Status === 'number' ? raw.Status : -1,
    path: typeof raw.Path === 'string' && raw.Path !== '' ? raw.Path : null,
    thumbprint: text(raw.Thumbprint),
    subject: text(raw.Subject),
    chain: Array.isArray(raw.Chain) ? raw.Chain.filter((s): s is string => typeof s === 'string') : [],
  };
}

/** The environment variable that carries the file path to PowerShell. */
export const SIG_PATH_ENV = 'SMUGGLER_SIG_PATH';

/**
 * The PowerShell script, a constant: the file path never becomes command text.
 * It arrives in the environment variable SIG_PATH_ENV and is read with
 * -LiteralPath, so no character in a file name (ASCII or typographic quotes,
 * `$(...)`, `;`, `#`, …) can change what runs. Interpolating the path into the
 * command, even single-quoted with `'` doubled, is not safe: PowerShell also
 * treats U+2018–U+201B as single quotes.
 *
 * It then builds the signer's chain without revocation checks, so the caller
 * can tell "only the root is untrusted" from other UnknownError causes. The
 * JSON is made pure ASCII (\uXXXX escapes), so a non-ASCII path survives any
 * console code page.
 */
export const AUTHENTICODE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `$s = Get-AuthenticodeSignature -LiteralPath $env:${SIG_PATH_ENV}`,
  '$chain = @()',
  'if ($null -ne $s.SignerCertificate) {',
  '  $c = New-Object System.Security.Cryptography.X509Certificates.X509Chain',
  '  $c.ChainPolicy.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck',
  '  [void]$c.Build($s.SignerCertificate)',
  '  $chain = @($c.ChainStatus | ForEach-Object { $_.Status.ToString() })',
  '}',
  '$j = [pscustomobject]@{ Status = [int]$s.Status; Path = [string]$s.Path; Thumbprint = $s.SignerCertificate.Thumbprint; Subject = $s.SignerCertificate.Subject; Chain = $chain } | ConvertTo-Json -Compress',
  "[regex]::Replace($j, '[^\\x00-\\x7F]', { param($m) '\\u{0:x4}' -f [int][char]$m.Value })",
].join('\n');

export type ReadAuthenticode = (path: string) => Promise<AuthenticodeInfo>;

/**
 * The function to hand to NsisUpdater.verifyUpdateCodeSignature. It never
 * throws: a failure to read either signature, or a read that reports another
 * file, refuses the update.
 */
export function createPinnedVerifier(read: ReadAuthenticode, runningExePath: string): (publisherNames: string[], path: string) => Promise<string | null> {
  return async (publisherNames, path) => {
    try {
      const [update, running] = await Promise.all([read(path), read(runningExePath)]);
      if (!samePath(path, update.path) || !samePath(runningExePath, running.path)) {
        return 'the signature read reported a different file than the one asked for';
      }
      return checkPinnedSignature(publisherNames, update, running);
    } catch (err) {
      return `could not read the signature: ${err instanceof Error ? err.message : String(err)}`;
    }
  };
}
