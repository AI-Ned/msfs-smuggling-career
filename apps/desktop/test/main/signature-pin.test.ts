import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { authenticodeInvocation, readAuthenticode } from '../../src/main/updater/electron-updater-adapter';
import {
  AUTHENTICODE_SCRIPT,
  checkPinnedSignature,
  createPinnedVerifier,
  parseAuthenticodeJson,
  samePath,
  SIG_PATH_ENV,
  SIGNATURE_STATUS,
  type AuthenticodeInfo,
} from '../../src/main/updater/signature-pin';

// The update signature pin for self-signed releases (signature-pin.ts).
// The fixtures mirror real output of AUTHENTICODE_SCRIPT, recorded on
// Windows 11 (2026-12-02) for copies of one exe signed with two throwaway
// self-signed certificates with the same subject, one of them then changed by
// one byte. They are SYNTHETIC test certificates, not the release certificate.

const PUBLISHER = ['CN=AI-Ned (msfs-smuggling-career)'];
const OURS = '023136827CBBD9E757DDE5F063CD80CC2F1557B6';
const OTHER = 'F3E1D01D39D6F4052EF7B23703622F1265EAE1EC';
const UNTRUSTED_ROOT = ['UntrustedRoot'];

const sig = (
  status: number,
  thumbprint: string | null,
  chain: string[] = status === SIGNATURE_STATUS.unknownError ? UNTRUSTED_ROOT : [],
  subject = 'CN=AI-Ned (msfs-smuggling-career)',
  path: string | null = 'C:\\x\\update.exe',
): AuthenticodeInfo => ({ status, path, thumbprint, subject: thumbprint === null ? null : subject, chain });

/** The running app: installed from a release signed with our certificate (root not trusted on this PC). */
const RUNNING = sig(SIGNATURE_STATUS.unknownError, OURS);

describe('checkPinnedSignature', () => {
  it('accepts an update signed with the same self-signed certificate (root not trusted here)', () => {
    expect(checkPinnedSignature(PUBLISHER, sig(SIGNATURE_STATUS.unknownError, OURS), RUNNING)).toBeNull();
  });

  it('accepts it too when the player trusts the certificate (Valid), and ignores thumbprint case', () => {
    expect(checkPinnedSignature(PUBLISHER, sig(SIGNATURE_STATUS.valid, OURS.toLowerCase()), sig(SIGNATURE_STATUS.valid, OURS))).toBeNull();
  });

  it('accepts UnknownError only when the chain problem is exactly UntrustedRoot', () => {
    for (const chain of [[], ['NotTimeValid'], ['UntrustedRoot', 'NotTimeValid'], ['PartialChain'], ['Revoked']]) {
      expect(checkPinnedSignature(PUBLISHER, sig(SIGNATURE_STATUS.unknownError, OURS, chain), RUNNING), chain.join('+')).toMatch(/not intact \(status 1/);
      expect(checkPinnedSignature(PUBLISHER, sig(SIGNATURE_STATUS.unknownError, OURS), sig(SIGNATURE_STATUS.unknownError, OURS, chain))).toMatch(/not signed/);
    }
  });

  it('refuses a certificate with our subject but another thumbprint (anyone can copy a subject)', () => {
    expect(checkPinnedSignature(PUBLISHER, sig(SIGNATURE_STATUS.unknownError, OTHER), RUNNING)).toMatch(/different certificate/);
  });

  it('refuses a changed file (HashMismatch), even with our thumbprint and an UntrustedRoot chain', () => {
    expect(checkPinnedSignature(PUBLISHER, sig(SIGNATURE_STATUS.hashMismatch, OURS, UNTRUSTED_ROOT), RUNNING)).toMatch(/not intact \(status 3/);
  });

  it('refuses an unsigned update, an explicitly distrusted signer and an unreadable signer', () => {
    expect(checkPinnedSignature(PUBLISHER, sig(SIGNATURE_STATUS.notSigned, null), RUNNING)).toMatch(/not intact/);
    expect(checkPinnedSignature(PUBLISHER, sig(SIGNATURE_STATUS.notTrusted, OURS), RUNNING)).toMatch(/not intact/);
    // A non-PE file reports UnknownError with no signer certificate.
    expect(checkPinnedSignature(PUBLISHER, sig(SIGNATURE_STATUS.unknownError, null, []), RUNNING)).toMatch(/not intact/);
  });

  it('refuses a signer whose subject is not a configured publisher', () => {
    expect(checkPinnedSignature(PUBLISHER, sig(SIGNATURE_STATUS.unknownError, OURS, UNTRUSTED_ROOT, 'CN=Someone Else'), RUNNING)).toMatch(/not by CN=AI-Ned/);
    expect(checkPinnedSignature([], sig(SIGNATURE_STATUS.unknownError, OURS), RUNNING)).toMatch(/not by/);
  });

  it('matches the publisher by full subject or by CN', () => {
    const full = 'CN=AI-Ned (msfs-smuggling-career), O=Example';
    expect(checkPinnedSignature(['AI-Ned (msfs-smuggling-career)'], sig(0, OURS, [], full), sig(0, OURS, [], full))).toBeNull();
    expect(checkPinnedSignature([full], sig(0, OURS, [], full), sig(0, OURS, [], full))).toBeNull();
    expect(checkPinnedSignature(['CN="AI-Ned (msfs-smuggling-career)"'], sig(0, OURS), sig(0, OURS))).toBeNull();
  });

  it('refuses when this installed copy is unsigned (nothing to pin to)', () => {
    expect(checkPinnedSignature(PUBLISHER, sig(SIGNATURE_STATUS.unknownError, OURS), sig(SIGNATURE_STATUS.notSigned, null))).toMatch(/not signed/);
  });
});

describe('parseAuthenticodeJson', () => {
  it('reads the recorded outputs, including \\u-escaped non-ASCII paths', () => {
    expect(
      parseAuthenticodeJson(
        `{"Status":1,"Path":"C:\\\\Temp\\\\a\\u2018b \\u00fc.exe","Thumbprint":"${OURS}","Subject":"CN=Pin Test (scratch)","Chain":["UntrustedRoot"]}\r\n`,
      ),
    ).toEqual({ status: 1, path: 'C:\\Temp\\a\u2018b \u00fc.exe', thumbprint: OURS, subject: 'CN=Pin Test (scratch)', chain: ['UntrustedRoot'] });
    expect(parseAuthenticodeJson('{"Status":2,"Path":"C:\\\\a.ps1","Thumbprint":null,"Subject":null,"Chain":[]}')).toEqual({
      status: 2,
      path: 'C:\\a.ps1',
      thumbprint: null,
      subject: null,
      chain: [],
    });
  });

  it('treats a missing or non-numeric status as unknown (-1), which is refused', () => {
    const info = parseAuthenticodeJson('{"Status":"Valid","Thumbprint":"AB","Subject":"CN=x"}');
    expect(info).toMatchObject({ status: -1, path: null, chain: [] });
    expect(checkPinnedSignature(['CN=x'], info, sig(0, 'AB', [], 'CN=x'))).toMatch(/not intact/);
  });

  it('throws on output that is not JSON', () => {
    expect(() => parseAuthenticodeJson('Get-AuthenticodeSignature : not found')).toThrow();
  });
});

describe('the PowerShell invocation', () => {
  it('passes the path only in the environment; the command text is the constant script', () => {
    const path = 'C:\\Users\\o\'brien\\\u2018$(calc)\u2019;#\\setup.exe';
    const inv = authenticodeInvocation(path);
    expect(inv.file).toBe('powershell.exe');
    expect(inv.args.at(-1)).toBe(AUTHENTICODE_SCRIPT);
    expect(inv.args.join(' ')).not.toContain('brien');
    expect(inv.args.join(' ')).not.toContain('setup.exe');
    expect(inv.env[SIG_PATH_ENV]).toBe(path);
    expect(inv.env['PSModulePath']).toBeUndefined();
    expect(AUTHENTICODE_SCRIPT).toContain(`-LiteralPath $env:${SIG_PATH_ENV}`);
  });

  it('samePath compares Windows paths normalised and case-insensitively', () => {
    expect(samePath('C:\\Temp\\A\\..\\b.exe', 'c:\\temp\\B.EXE')).toBe(true);
    expect(samePath('C:\\Temp\\b.exe', 'C:\\Temp\\c.exe')).toBe(false);
    expect(samePath('C:\\Temp\\b.exe', null)).toBe(false);
  });
});

describe('createPinnedVerifier', () => {
  const at = (info: AuthenticodeInfo, path: string): AuthenticodeInfo => ({ ...info, path });

  it('reads the update and the running exe, and accepts a match', async () => {
    const read: string[] = [];
    const verify = createPinnedVerifier((p) => {
      read.push(p);
      return Promise.resolve(at(p === 'C:\\app\\running.exe' ? RUNNING : sig(SIGNATURE_STATUS.unknownError, OURS), p));
    }, 'C:\\app\\running.exe');
    expect(await verify(PUBLISHER, 'C:\\tmp\\update.exe')).toBeNull();
    expect(read.sort()).toEqual(['C:\\app\\running.exe', 'C:\\tmp\\update.exe']);
  });

  it('refuses when a read reports another file than the one asked for', async () => {
    const verify = createPinnedVerifier((p) => Promise.resolve(at(sig(SIGNATURE_STATUS.unknownError, OURS), p.endsWith('update.exe') ? 'C:\\tmp\\other.exe' : p)), 'C:\\app\\running.exe');
    expect(await verify(PUBLISHER, 'C:\\tmp\\update.exe')).toMatch(/different file/);
    const noPath = createPinnedVerifier((p) => Promise.resolve(at(sig(SIGNATURE_STATUS.unknownError, OURS), p.endsWith('running.exe') ? '' : p)), 'C:\\app\\running.exe');
    expect(await noPath(PUBLISHER, 'C:\\tmp\\update.exe')).toMatch(/different file/);
  });

  it('refuses (never throws) when a signature cannot be read', async () => {
    const verify = createPinnedVerifier(() => Promise.reject(new Error('powershell.exe not found')), 'running.exe');
    expect(await verify(PUBLISHER, 'update.exe')).toBe('could not read the signature: powershell.exe not found');
  });
});

// The real PowerShell call, on this PC (Windows only: the updater only runs there).
describe.runIf(process.platform === 'win32')('readAuthenticode (Windows PowerShell)', () => {
  const dir = mkdtempSync(join(tmpdir(), "smuggler sig it's ü-"));
  // If a file name were ever run as code, these names would create this file in PowerShell's working
  // folder (inherited: this process's cwd). File names can't hold a path separator, so it is relative.
  const marker = `smuggler-sig-injection-${process.pid}.txt`;
  const markerPath = join(process.cwd(), marker);
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(markerPath, { force: true });
  });

  const hostile = [
    'plain.ps1',
    'a\u2018b.ps1',
    'a\u2019b.ps1',
    'a\u201Ab.ps1',
    'a\u201Bb.ps1',
    `x$(New-Item -ItemType File -Path ${marker}).ps1`,
    `x\u2018; New-Item -ItemType File -Path ${marker}; \u2018x.ps1`,
    `x\u2019) ; New-Item -ItemType File -Path ${marker} #.ps1`,
    "x'; New-Item -ItemType File -Path " + marker + "; 'x.ps1",
    'semi;colon #hash.ps1',
  ];

  it.each(hostile)('reads "%s" as a literal unsigned file (NotSigned, same path, nothing run)', async (name) => {
    const file = join(dir, name);
    writeFileSync(file, 'Write-Output 1\n');
    const info = await readAuthenticode(file);
    expect(info).toMatchObject({ status: SIGNATURE_STATUS.notSigned, thumbprint: null, subject: null, chain: [] });
    expect(samePath(file, info.path)).toBe(true);
    expect(existsSync(markerPath)).toBe(false);
  });

  it('reads a signed exe (this Node binary) with its signer thumbprint, subject and path', async () => {
    const info = await readAuthenticode(process.execPath);
    expect(info.status).toBe(SIGNATURE_STATUS.valid);
    expect(info.thumbprint).toMatch(/^[0-9A-F]{40}$/);
    expect(info.subject).toMatch(/CN=/);
    expect(samePath(process.execPath, info.path)).toBe(true);
  });

  it('rejects for a missing file', async () => {
    await expect(readAuthenticode(join(dir, 'missing.exe'))).rejects.toThrow();
  });
});
