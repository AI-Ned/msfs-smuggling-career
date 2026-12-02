<#
.SYNOPSIS
  Creates the self-signed code-signing certificate for msfs-smuggling-career
  releases (run once, by hand). See docs/RELEASING.md.

.DESCRIPTION
  - Creates a code-signing certificate with the subject
    "CN=AI-Ned (msfs-smuggling-career)", valid for 5 years. New-SelfSignedCertificate
    can only create it in a certificate store, so it is made in
    Cert:\CurrentUser\My and removed from there (with its private key) once
    it has been exported.
  - Asks for a password and exports the certificate with its private key as a
    password-protected .pfx (AES-256 / SHA-256) to a folder OUTSIDE the
    repository (by default %APPDATA%\msfs-smuggling-career-signing\). It also
    exports the public certificate (.cer) there, which players may import if
    they want Windows to trust the releases.
  - Prints the environment variables electron-builder reads when it signs
    (CSC_LINK and CSC_KEY_PASSWORD). The password is never printed and never
    written to disk in plain text.

  The subject must match `win.signtoolOptions.publisherName` in
  apps/desktop/electron-builder.yml. The app pins this certificate for its
  auto-updates, so keep the .pfx and its password safe and backed up: a
  release signed with a different certificate cannot auto-update installs
  signed with this one.

.PARAMETER OutDir
  Where to write the .pfx and .cer. Must be outside the repository (links and
  junctions are followed before this is checked).

.PARAMETER Force
  Create a new certificate even if the .pfx already exists in OutDir (the old
  files are overwritten).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\signing\new-selfsigned-cert.ps1
#>
[CmdletBinding()]
param(
  [string]$OutDir = (Join-Path $env:APPDATA 'msfs-smuggling-career-signing'),
  [switch]$Force
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$Subject = 'CN=AI-Ned (msfs-smuggling-career)'
$ValidYears = 5
$Store = 'Cert:\CurrentUser\My'
$BaseName = 'msfs-smuggling-career-signing'

# The real path of $Path: every existing component that is a junction or a
# symbolic link is replaced by its target (parts that don't exist yet are kept).
function Resolve-RealPath([string]$Path) {
  $full = [System.IO.Path]::GetFullPath($Path).TrimEnd('\')
  $root = [System.IO.Path]::GetPathRoot($full).TrimEnd('\')
  if ($full -eq $root) { return $full }
  $parent = Split-Path -Parent $full
  $realParent = Resolve-RealPath $parent
  $candidate = Join-Path $realParent (Split-Path -Leaf $full)
  $item = Get-Item -LiteralPath $candidate -Force -ErrorAction SilentlyContinue
  if ($null -ne $item -and ($item.LinkType -eq 'Junction' -or $item.LinkType -eq 'SymbolicLink')) {
    $target = @($item.Target)[0]
    if ($target) {
      if (-not [System.IO.Path]::IsPathRooted($target)) { $target = Join-Path $realParent $target }
      return Resolve-RealPath $target
    }
  }
  return $candidate
}

# Never write the key into the repository (the .gitignore also blocks *.pfx, *.p12 and *.cer).
$repoRoot = (Resolve-RealPath (Join-Path $PSScriptRoot '..\..')) + '\'
$outFull = (Resolve-RealPath $OutDir) + '\'
if ($outFull.StartsWith($repoRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "OutDir '$OutDir' is inside the repository. Choose a folder outside it, e.g. the default %APPDATA%\$BaseName."
}

$pfxPath = Join-Path $OutDir "$BaseName.pfx"
$cerPath = Join-Path $OutDir "$BaseName.cer"
if ((Test-Path -LiteralPath $pfxPath) -and -not $Force) {
  throw "$pfxPath already exists. A new certificate breaks auto-update for installs signed with the old one. Re-run with -Force only if you really want to replace it."
}

$password = Read-Host -AsSecureString -Prompt 'Choose a password for the .pfx'
$confirm = Read-Host -AsSecureString -Prompt 'Repeat the password'

# Compare the two entries in memory only, then wipe the plain copies.
$p1 = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($password)
$p2 = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($confirm)
try {
  $plain1 = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($p1)
  $plain2 = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($p2)
  if ($plain1.Length -lt 8) { throw 'The password must be at least 8 characters.' }
  if ($plain1 -cne $plain2) { throw 'The passwords do not match.' }
} finally {
  [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p1)
  [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p2)
  $plain1 = $null
  $plain2 = $null
}

$cert = New-SelfSignedCertificate `
  -Type CodeSigningCert `
  -Subject $Subject `
  -FriendlyName 'msfs-smuggling-career release signing' `
  -CertStoreLocation $Store `
  -KeyAlgorithm RSA `
  -KeyLength 3072 `
  -HashAlgorithm SHA256 `
  -KeyExportPolicy Exportable `
  -NotAfter (Get-Date).AddYears($ValidYears)

try {
  New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
  Export-PfxCertificate -Cert $cert -FilePath $pfxPath -Password $password -CryptoAlgorithmOption AES256_SHA256 | Out-Null
  Export-Certificate -Cert $cert -FilePath $cerPath -Type CERT | Out-Null
} finally {
  # The .pfx is the only copy of the private key; nothing stays in the store.
  Remove-Item -LiteralPath "$Store\$($cert.Thumbprint)" -DeleteKey
}

Write-Host ''
Write-Host "Created $Subject"
Write-Host "  Thumbprint: $($cert.Thumbprint)"
Write-Host "  Valid until: $($cert.NotAfter.ToString('yyyy-MM-dd'))"
Write-Host "  Private key (.pfx, password-protected): $pfxPath"
Write-Host "  Public certificate (.cer, for players):  $cerPath"
Write-Host "  (removed from $Store; the .pfx is the only copy of the key)"
Write-Host ''
Write-Host 'Back up the .pfx and its password somewhere safe (not in the repository).'
Write-Host ''
Write-Host 'To sign a build, set these in the PowerShell session that runs the build:'
Write-Host "  `$env:CSC_LINK = '$pfxPath'"
Write-Host "  `$env:CSC_KEY_PASSWORD = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR([System.Runtime.InteropServices.Marshal]::SecureStringToBSTR((Read-Host -AsSecureString -Prompt 'pfx password')))"
Write-Host 'The second line asks for the password; it stays in that session only.'
