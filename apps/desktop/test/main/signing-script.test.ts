import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// tools/signing/new-selfsigned-cert.ps1 (M8 release pipeline). The script
// changes the user's certificate store, so tests never run it: they check its
// syntax with PowerShell's parser and read its text.

const ROOT = join(__dirname, '../../../..');
const SCRIPT = join(ROOT, 'tools', 'signing', 'new-selfsigned-cert.ps1');
const TEXT = readFileSync(SCRIPT, 'utf8');
const BUILDER_YML = readFileSync(join(ROOT, 'apps', 'desktop', 'electron-builder.yml'), 'utf8');
const GITIGNORE = readFileSync(join(ROOT, '.gitignore'), 'utf8');

describe('the self-signed certificate script', () => {
  it.runIf(process.platform === 'win32')('parses without errors (PowerShell parser only; nothing runs)', () => {
    const parse =
      `$t = $null; $e = $null; ` +
      `[System.Management.Automation.Language.Parser]::ParseFile($env:SIGNING_SCRIPT, [ref]$t, [ref]$e) | Out-Null; ` +
      `$e | ForEach-Object { "$($_.Extent.StartLineNumber): $($_.Message)" }; exit $e.Count`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', parse], {
      env: { ...process.env, SIGNING_SCRIPT: SCRIPT },
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(out.trim()).toBe('');
  });

  it('makes a 5-year code-signing certificate with the subject the update check pins', () => {
    const subject = /\$Subject = '([^']+)'/.exec(TEXT)?.[1];
    expect(subject).toBe('CN=AI-Ned (msfs-smuggling-career)');
    expect(BUILDER_YML).toContain(`- "${subject}"`);
    expect(TEXT).toMatch(/New-SelfSignedCertificate `\r?\n\s+-Type CodeSigningCert/);
    expect(TEXT).toContain("$Store = 'Cert:\\CurrentUser\\My'");
    expect(TEXT).toContain('$ValidYears = 5');
    expect(TEXT).toContain('-NotAfter (Get-Date).AddYears($ValidYears)');
  });

  it('exports an AES-256 password-protected pfx outside the repository and never writes the password', () => {
    expect(TEXT).toContain("Join-Path $env:APPDATA 'msfs-smuggling-career-signing'");
    expect(TEXT).toMatch(/is inside the repository/);
    expect(TEXT).toContain('$outFull = (Resolve-RealPath $OutDir)');
    expect(TEXT).toContain('Read-Host -AsSecureString');
    expect(TEXT).toContain('Export-PfxCertificate -Cert $cert -FilePath $pfxPath -Password $password -CryptoAlgorithmOption AES256_SHA256');
    expect(TEXT).not.toMatch(/ConvertTo-SecureString[^\n]*-AsPlainText/i);
    expect(TEXT).not.toMatch(/\b(Out-File|Set-Content|Add-Content)\b/i);
    expect(TEXT).not.toMatch(/Write-Host[^\n]*\$plain/i);
  });

  it('removes the store copy and its private key after the export (in a finally)', () => {
    expect(TEXT).toMatch(/\} finally \{[^}]*Remove-Item -LiteralPath "\$Store\\\$\(\$cert\.Thumbprint\)" -DeleteKey/);
  });

  it('refuses to replace an existing pfx in OutDir without -Force', () => {
    expect(TEXT).toContain('if ((Test-Path -LiteralPath $pfxPath) -and -not $Force)');
    expect(TEXT).not.toContain('-CodeSigningCert |');
  });

  it.runIf(process.platform === 'win32')('Resolve-RealPath follows a junction (run alone, from the parsed script)', () => {
    const base = mkdtempSync(join(tmpdir(), 'smuggler-realpath-'));
    try {
      const target = join(base, 'real');
      const link = join(base, 'link');
      mkdirSync(target);
      execFileSync('cmd.exe', ['/d', '/c', 'mklink', '/J', link, target], { windowsHide: true });
      const run =
        `$t = $null; $e = $null; ` +
        `$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:SIGNING_SCRIPT, [ref]$t, [ref]$e); ` +
        `$f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Resolve-RealPath' }, $true); ` +
        `. ([scriptblock]::Create($f.Extent.Text)); Resolve-RealPath $env:PROBE_PATH`;
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', run], {
        env: { ...process.env, SIGNING_SCRIPT: SCRIPT, PROBE_PATH: join(link, 'not-yet', 'x') },
        encoding: 'utf8',
        windowsHide: true,
      });
      expect(out.trim().toLowerCase()).toBe(join(target, 'not-yet', 'x').toLowerCase());
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('prints the electron-builder variables', () => {
    expect(TEXT).toContain('`$env:CSC_LINK');
    expect(TEXT).toContain('`$env:CSC_KEY_PASSWORD');
  });

  it('keys and certificates are git-ignored', () => {
    for (const pattern of ['*.pfx', '*.p12', '*.cer']) expect(GITIGNORE.split(/\r?\n/)).toContain(pattern);
  });
});
