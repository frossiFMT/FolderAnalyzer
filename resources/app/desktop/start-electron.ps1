$ErrorActionPreference = 'Stop'
$version = '40.10.2'
$expectedHash = '25EA6CFDC06DEBA58DAFA6A3FC1FBD6DCDA9E06A14035150EE1D9F73BCA2E651'
$cacheRoot = Join-Path $env:LOCALAPPDATA 'electron\Cache'
$archive = Get-ChildItem -LiteralPath $cacheRoot -Filter "electron-v$version-win32-x64.zip" -File -Recurse |
    Select-Object -First 1
if (-not $archive) { throw "Runtime Electron $version non disponibile nella cache locale." }
$stream = [System.IO.File]::OpenRead($archive.FullName)
try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { $actualHash = ([System.BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '') }
    finally { $sha.Dispose() }
} finally { $stream.Dispose() }
if ($actualHash -ne $expectedHash) { throw 'Il runtime Electron in cache non supera la verifica SHA-256.' }
$runtime = Join-Path $env:LOCALAPPDATA "FolderAnalyzer\electron-$version-win32-x64"
$executable = Join-Path $runtime 'electron.exe'
if (-not (Test-Path -LiteralPath $executable)) {
    New-Item -ItemType Directory -Path $runtime -Force | Out-Null
    Expand-Archive -LiteralPath $archive.FullName -DestinationPath $runtime -Force
}
$projectRoot = Split-Path -Parent $PSScriptRoot
& $executable $projectRoot
exit $LASTEXITCODE
