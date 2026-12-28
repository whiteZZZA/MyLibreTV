param(
    [string]$NodeExe = (Get-Command node.exe -ErrorAction Stop).Source,
    [string]$NodeLicense = '',
    [string]$MpvDir = '',
    [switch]$SkipWebBuild,
    [switch]$AllowEolNode
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$node = (Resolve-Path -LiteralPath $NodeExe).Path
$version = (& $node --version).Trim()
if ((& $node -p process.arch).Trim() -ne 'x64') { throw 'The Windows x64 installer requires an x64 Node.js runtime.' }
$major = [int]($version.TrimStart('v').Split('.')[0])
if ($major -lt 22 -and !$AllowEolNode) {
    throw "Release builds require a supported Node.js LTS (22+). Download Windows x64 Node.js from nodejs.org and supply -NodeExe. Found $version. -AllowEolNode is for local testing only."
}
if (!$NodeLicense) { $NodeLicense = Join-Path (Split-Path $node -Parent) 'LICENSE' }
if (!(Test-Path -LiteralPath $NodeLicense -PathType Leaf)) { throw 'Supply the LICENSE file from the same Node.js distribution with -NodeLicense.' }
if ($MpvDir) {
    $MpvDir = (Resolve-Path -LiteralPath $MpvDir).Path
    if (!(Test-Path -LiteralPath (Join-Path $MpvDir 'mpv.exe') -PathType Leaf)) { throw 'MpvDir must contain a trusted Windows x64 mpv.exe and its required DLLs/licenses.' }
    if (!(Get-ChildItem -LiteralPath $MpvDir -File | Where-Object { $_.Name -match '^(LICENSE|COPYING)' })) { throw 'MpvDir must include its distribution license files (LICENSE/COPYING).' }
}

function Copy-Tree([string]$Source, [string]$Destination, [switch]$NoEnv) {
    $args = @($Source, $Destination, '/E', '/R:1', '/W:1', '/NP', '/NFL', '/NDL', '/NJH', '/NJS')
    if ($NoEnv) {
        $args += @('/XF', '.env', '.env.*')
        # Next can still trace build tools through the standalone server entry.
        # Restrict exclusions to exact paths in the generated server tree.
        $args += @('/XD', (Join-Path $Source 'node_modules\typescript'))
    }
    if ($Source -eq (Join-Path $root 'public')) {
        # Unreferenced artwork is retained in the web project, not distributed in the Windows build.
        $args += @('/XF', 'shinchan-home-side.png', 'shinchan-watch-side.png')
    }
    & robocopy @args | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Copy failed: $Source" }
}

Push-Location $root
$oldFlag = $env:LIBRETV_DESKTOP_BUILD
$oldTelemetry = $env:NEXT_TELEMETRY_DISABLED
$tsconfig = Join-Path $root 'tsconfig.json'
$nextEnv = Join-Path $root 'next-env.d.ts'
$originalTsconfig = [IO.File]::ReadAllBytes($tsconfig)
$originalNextEnv = [IO.File]::ReadAllBytes($nextEnv)
try {
    if (!$SkipWebBuild) {
        $env:LIBRETV_DESKTOP_BUILD = '1'
        $env:NEXT_TELEMETRY_DISABLED = '1'
        & $node (Join-Path $root 'node_modules\next\dist\bin\next') build
        if ($LASTEXITCODE -ne 0) { throw 'Desktop Next.js production build failed.' }
    }
    $output = Join-Path $root '.next-desktop'
    $standalone = Join-Path $output 'standalone'
    if (!(Test-Path -LiteralPath (Join-Path $standalone 'server.js') -PathType Leaf)) { throw 'Desktop standalone server.js is missing.' }
    $tauriDir = (Resolve-Path (Join-Path $PSScriptRoot 'src-tauri')).Path
    $resources = Join-Path $tauriDir 'resources'
    $staging = Join-Path $tauriDir ('resources-stage-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $staging | Out-Null
    Copy-Tree $standalone (Join-Path $staging 'server') -NoEnv
    Copy-Tree (Join-Path $root 'public') (Join-Path $staging 'server\public')
    Copy-Tree (Join-Path $output 'static') (Join-Path $staging 'server\.next-desktop\static')
    New-Item -ItemType Directory -Path (Join-Path $staging 'runtime') | Out-Null
    Copy-Item -LiteralPath $node -Destination (Join-Path $staging 'runtime\node.exe')
    Copy-Item -LiteralPath $NodeLicense -Destination (Join-Path $staging 'runtime\LICENSE-node.txt')
    Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination (Join-Path $staging 'LICENSE-LibreTV.txt')
    if ($MpvDir) { Copy-Tree $MpvDir (Join-Path $staging 'mpv') }
    # Refuse to ship runtime secrets or reparse points referring to the build machine.
    $leak = Get-ChildItem -LiteralPath $staging -File -Force -Recurse | Where-Object { $_.Name -eq '.env' -or $_.Name -like '.env.*' } | Select-Object -First 1
    if ($leak) { throw "Unexpected environment file in staging: $($leak.Name)" }
    $links = Get-ChildItem -LiteralPath $staging -Force -Recurse | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | Select-Object -First 1
    if ($links) { throw "Non-portable reparse point in staging: $($links.FullName)" }
    if (Test-Path -LiteralPath $resources) {
        $resolved = (Resolve-Path -LiteralPath $resources).Path
        if ($resolved -ne (Join-Path $tauriDir 'resources')) { throw 'Refusing to remove a resources directory outside the generated staging location.' }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
    $resolvedStaging = (Resolve-Path -LiteralPath $staging).Path
    if (!$resolvedStaging.StartsWith($tauriDir + '\resources-stage-', [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe staging path.' }
    Move-Item -LiteralPath $resolvedStaging -Destination $resources
    $bytes = (Get-ChildItem -LiteralPath $resources -File -Recurse | Measure-Object Length -Sum).Sum
    Write-Host ('Staged: {0} ({1:N1} MiB, Node {2}, native mpv: {3})' -f $resources, ($bytes / 1MB), $version, [bool]$MpvDir)
} finally {
    # next build writes generated type paths into the development files; keep the
    # original web project configuration unchanged after a desktop-only build.
    [IO.File]::WriteAllBytes($tsconfig, $originalTsconfig)
    [IO.File]::WriteAllBytes($nextEnv, $originalNextEnv)
    $env:LIBRETV_DESKTOP_BUILD = $oldFlag
    $env:NEXT_TELEMETRY_DISABLED = $oldTelemetry
    Pop-Location
}
