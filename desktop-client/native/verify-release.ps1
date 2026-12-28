param([switch]$ReuseWebBuild)
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    $node = (Resolve-Path 'tools\node\node-v22.24.0-win-x64\node.exe').Path
    New-Item -ItemType Directory -Path 'build' -Force | Out-Null
    & rustc --edition=2021 --test src-tauri/src/backend.rs -o build/backend-test.exe
    if ($LASTEXITCODE) { throw 'Rust test compilation failed' }
    & .\build\backend-test.exe
    if ($LASTEXITCODE) { throw 'Rust tests failed' }
    Push-Location ..\..
    try {
        & $node node_modules/vitest/vitest.mjs run
        if ($LASTEXITCODE) { throw 'Frontend tests failed' }
    } finally { Pop-Location }
    & .\build-installer.ps1 -Edition Both -SkipWebBuild:$ReuseWebBuild
    foreach ($edition in @('Lite','Offline')) {
        & .\test-installer.ps1 -Edition $edition
    }
    Get-ChildItem -LiteralPath 'dist' -Filter 'LibreTV-Setup-*-x64-*.exe' |
        Sort-Object LastWriteTime -Descending | Select-Object -First 2 Name,Length
} finally { Pop-Location }
