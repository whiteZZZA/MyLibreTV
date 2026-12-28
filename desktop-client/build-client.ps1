param([switch]$SkipWebBuild)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Push-Location $root
try {
    if (-not $SkipWebBuild) {
        npm run build
        if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
    }
    if (!(Test-Path '.next/BUILD_ID')) { throw 'Frontend production build is missing.' }
    cargo test --offline --manifest-path desktop-client/Cargo.toml
    if ($LASTEXITCODE -ne 0) { throw 'Rust tests failed.' }
    cargo build --release --offline --manifest-path desktop-client/Cargo.toml
    if ($LASTEXITCODE -ne 0) { throw 'Rust release build failed.' }
    $dist = Join-Path $PSScriptRoot 'dist'
    New-Item -ItemType Directory -Force $dist | Out-Null
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'target/release/LibreTV.exe') -Destination (Join-Path $dist 'LibreTV.exe') -Force
    Write-Host "Built: $dist\LibreTV.exe"
} finally {
    Pop-Location
}
