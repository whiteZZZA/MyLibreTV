param([string]$RelocationRoot = $env:TEMP, [switch]$KeepCopy)
$ErrorActionPreference = 'Stop'
$resources = Join-Path $PSScriptRoot 'src-tauri\resources'
if (!(Test-Path -LiteralPath (Join-Path $resources 'server\server.js'))) { throw 'Run prepare-resources.ps1 first.' }
$temp = (Resolve-Path -LiteralPath $RelocationRoot).Path
$copy = Join-Path $temp ('LibreTV-native-smoke-' + [guid]::NewGuid().ToString('N'))
$oldPath = $env:PATH
$oldNodePath = $env:NODE_PATH
$oldPort = $env:PORT
$oldHost = $env:HOSTNAME
$oldNodeEnv = $env:NODE_ENV
$oldInstance = $env:LIBRETV_DESKTOP_INSTANCE
$child = $null
try {
    New-Item -ItemType Directory -Path $copy | Out-Null
    & robocopy $resources $copy /E /R:1 /W:1 /NP /NFL /NDL /NJH /NJS | Out-Null
    if ($LASTEXITCODE -ge 8) { throw 'Relocation copy failed.' }
    # Simulate a target with no system-installed Node.js and no project node_modules.
    $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
    $env:NODE_PATH = $null
    if (Get-Command node.exe -ErrorAction SilentlyContinue) { throw 'Unexpected Node on test PATH.' }
    $env:PORT = '18998'
    $env:HOSTNAME = '127.0.0.1'
    $env:NODE_ENV = 'production'
    $env:LIBRETV_DESKTOP_INSTANCE = 'libretv-smoke-' + [guid]::NewGuid().ToString('N')
    $server = Join-Path $copy 'server'
    # Even when the relocation directory is inside the development workspace (for
    # restricted environments), reject CommonJS resolution back into the source project.
    @'
const path = require('node:path');
const Module = require('node:module');
const root = path.resolve(__dirname, '..');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (...args) {
  const result = resolve.apply(this, args);
  if (typeof result === 'string' && path.isAbsolute(result)) {
    const relative = path.relative(root, result);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('Non-portable module resolution: ' + result);
    }
  }
  return result;
};
'@ | Set-Content -LiteralPath (Join-Path $server 'module-boundary.cjs') -Encoding UTF8
    $out = Join-Path $copy 'server.log'
    $err = Join-Path $copy 'server-error.log'
    $child = Start-Process -FilePath (Join-Path $copy 'runtime\node.exe') -ArgumentList '--require ./module-boundary.cjs server.js' -WorkingDirectory $server -WindowStyle Hidden -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
    $deadline = (Get-Date).AddSeconds(35)
    $ready = $false
    $httpReady = $false
    while ((Get-Date) -lt $deadline) {
        $child.Refresh()
        if ($child.HasExited) { throw "Relocated server exited: $(Get-Content -LiteralPath $err -Raw)" }
        if ((Get-Content -LiteralPath $out -Raw -ErrorAction SilentlyContinue) -match 'Ready in') { $ready = $true; break }
        Start-Sleep -Milliseconds 250
    }
    if (!$ready) { throw 'Relocated server did not report readiness.' }
    Write-Host 'PASS: bundled Node starts the relocated standalone server with no Node in PATH and CommonJS module resolution confined to the copied resources.'
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:18998/api/desktop-health' -TimeoutSec 4
        if ($response.StatusCode -ne 200 -or $response.Content -ne $env:LIBRETV_DESKTOP_INSTANCE) { throw 'Unexpected readiness response.' }
        $homeResponse = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:18998/' -TimeoutSec 4
        if ($homeResponse.StatusCode -ne 200 -or $homeResponse.Content -notmatch 'LibreTV') { throw 'Home page was not served.' }
        $httpReady = $true
        Write-Host 'PASS: readiness endpoint and home page from relocated resources.'
    } catch { Write-Warning "HTTP verification unavailable/failed: $($_.Exception.Message). Readiness log was verified, not the HTTP response." }
    Get-Content -LiteralPath $out -Tail 10
    if (!$httpReady) { exit 2 }
} finally {
    if ($child) { $child.Refresh(); if (!$child.HasExited) { Stop-Process -Id $child.Id; $child.WaitForExit() } }
    $env:PATH = $oldPath
    $env:NODE_PATH = $oldNodePath
    $env:PORT = $oldPort
    $env:HOSTNAME = $oldHost
    $env:NODE_ENV = $oldNodeEnv
    $env:LIBRETV_DESKTOP_INSTANCE = $oldInstance
    if (!$KeepCopy -and (Test-Path -LiteralPath $copy)) {
        $resolved = (Resolve-Path -LiteralPath $copy).Path
        if ($resolved.StartsWith($temp.TrimEnd('\') + '\LibreTV-native-smoke-', [StringComparison]::OrdinalIgnoreCase)) {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}
