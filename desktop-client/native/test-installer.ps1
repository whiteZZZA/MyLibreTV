param([ValidateSet('Lite','Offline')][string]$Edition='Lite')
$ErrorActionPreference='Stop'
Push-Location $PSScriptRoot
$oldPath=$env:PATH
$oldNodePath=$env:NODE_PATH
try {
    $installer=(Resolve-Path "dist\LibreTV-Setup-0.3.8-x64-$Edition.exe").Path
    $digest=(Get-Content -LiteralPath "$installer.sha256" -Raw).Trim().Split(' ')[0]
    if((Get-FileHash $installer).Hash -ne $digest){throw 'Checksum mismatch'}
    $dest=Join-Path $PSScriptRoot ('build\verify-'+[guid]::NewGuid().ToString('N'))
    $env:PATH="$env:SystemRoot\System32;$env:SystemRoot"
    $env:NODE_PATH=$null
    if(Get-Command node.exe -ErrorAction SilentlyContinue){throw 'System node.exe on PATH'}
    $proc=Start-Process -FilePath $installer -ArgumentList "/S /TESTCOPY /D=$dest" -WindowStyle Hidden -PassThru -Wait
    if($proc.ExitCode -ne 0){throw "Installer error $($proc.ExitCode)"}
    Write-Host "Installed to $dest"
    $payload=(Resolve-Path build/payload).Path
    $files=Get-ChildItem -LiteralPath $payload -Recurse -File -Force
    foreach($file in $files){
        $target=$dest+$file.FullName.Substring($payload.Length)
        if ($file.Name -match '^\.env($|\.)'){throw 'Packaged environment file'}
        if((Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $target).Hash){throw "Mismatch: $target"}
    }
    Write-Host "PASS: $($files.Count) installed files have matching SHA-256."
    & "$dest\resources\runtime\node.exe" test-installed.cjs $dest
    if($LASTEXITCODE){throw 'Installed server test failed'}
    & "$dest\resources\runtime\node.exe" test-drive-restart.cjs $dest
    if($LASTEXITCODE){throw 'Installed restart test failed'}
    & "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /platform:x64 /optimize+ /codepage:65001 "/out:$dest\PlaybackTest.exe" /r:System.Web.Extensions.dll PlaybackTest.cs Mpv.cs
    if($LASTEXITCODE){throw 'Playback test compilation failed'}
    Push-Location build
    try {
        & "$dest\PlaybackTest.exe"
        if($LASTEXITCODE){throw 'Raw playback test failed'}
        foreach ($video in @('synthetic1080.mp4','synthetic2160.mp4')) {
            if(Test-Path -LiteralPath $video){
                $width=if($video -eq 'synthetic1080.mp4'){1920}else{3840}
                & "$dest\PlaybackTest.exe" $video $width
                if($LASTEXITCODE){throw "Playback test failed: $video"}
            }
        }
    } finally {Pop-Location}
} finally {
    $env:PATH=$oldPath
    $env:NODE_PATH=$oldNodePath
    Pop-Location
}
