param([switch]$SkipWebBuild, [switch]$StageOnly, [ValidateSet('Lite','Offline','Both')][string]$Edition='Both')
$ErrorActionPreference='Stop'
Push-Location $PSScriptRoot
try {
    $node = (Resolve-Path 'tools\node\node-v22.24.0-win-x64\node.exe').Path
    $csc = "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    $sdk = 'tools\sdk\lib\net462'
    $wv = Get-AuthenticodeSignature 'tools\webview.exe'
    if ($wv.Status -ne 'Valid' -or $wv.SignerCertificate.Subject -notmatch 'Microsoft Corporation') { throw 'WebView2 offline installer is not Microsoft signed.' }
    $bootstrap=Get-AuthenticodeSignature 'tools\webview-bootstrap.exe'
    if ($bootstrap.Status -ne 'Valid' -or $bootstrap.SignerCertificate.Subject -notmatch 'Microsoft Corporation') { throw 'WebView2 bootstrapper signature check failed' }
    if (!$SkipWebBuild) { & .\prepare-resources.ps1 -NodeExe $node }
    if (!(Test-Path 'src-tauri\resources\server\server.js')) { throw 'Missing desktop production build.' }
    $payload = Join-Path $PSScriptRoot 'build\payload'
    if(Test-Path -LiteralPath $payload){
        $resolved = (Resolve-Path -LiteralPath $payload).Path
        if($resolved -ne $payload -or ((Get-Item -LiteralPath $payload).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unexpected build path'}
        # Retain the previous staging directory outside the new installer.
        Move-Item -LiteralPath $resolved -Destination (Join-Path $PSScriptRoot ('build\previous-' + [guid]::NewGuid().ToString('N')))
    }
    New-Item -ItemType Directory -Path $payload,'dist' -Force | Out-Null
    & rustc --edition=2021 -C opt-level=s -C strip=symbols -C panic=abort host.rs -o "$payload\LibreTV.exe"
    if($LASTEXITCODE){ throw 'Rust build failed' }
    & $csc /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /win32icon:src-tauri\icons\icon.ico "/out:$payload\LibreTV.Window.exe" /r:System.Web.Extensions.dll "/r:$sdk\Microsoft.Web.WebView2.Core.dll" "/r:$sdk\Microsoft.Web.WebView2.WinForms.dll" Window.cs Mpv.cs LocalTransport.cs Diagnostics.cs Compact.cs
    if($LASTEXITCODE){ throw 'Window build failed' }
    Copy-Item -LiteralPath 'bridge.js',"$sdk\Microsoft.Web.WebView2.Core.dll","$sdk\Microsoft.Web.WebView2.WinForms.dll",'tools\sdk\runtimes\win-x64\native\WebView2Loader.dll','tools\libmpv\build\x64\libmpv-2.dll' -Destination $payload -Force
    $licenses = Join-Path $payload 'licenses'
    New-Item -ItemType Directory -Path $licenses -Force | Out-Null
    Copy-Item -LiteralPath 'tools\sdk\LICENSE.txt','tools\sdk\NOTICE.txt','tools\libmpv\Endpne.LibMPV.Windows.nuspec','COPYING-LGPL-2.1.txt','ThirdParty.txt' -Destination $licenses -Force
    & robocopy 'src-tauri\resources' "$payload\resources" /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if($LASTEXITCODE -ge 8){ throw 'Resources copy failed' }
    if ((Get-FileHash "$payload\resources\runtime\node.exe").Hash -ne (Get-FileHash $node).Hash) { throw 'Wrong Node runtime' }
    Copy-Item -LiteralPath 'desktop-start.cjs' -Destination "$payload\resources\server\desktop-start.cjs"
    # Fail before compression if the standalone server borrows modules from the repository.
    & "$payload\resources\runtime\node.exe" test-installed.cjs $payload --preflight
    if($LASTEXITCODE){throw 'Standalone server preflight failed'}
    if($StageOnly){return}
    $entries=Get-ChildItem -LiteralPath $payload -Recurse -Force
    $lines=foreach($entry in ($entries | Sort-Object {$_.FullName.Length} -Descending)){
        $verb=if($entry.PSIsContainer){'RMDir'}else{'Delete'}
        $verb+' "$INSTDIR'+$entry.FullName.Substring($payload.Length).Replace('$','$$')+'"'
    }
    $lines | Set-Content -LiteralPath 'build\uninstall-files.nsh' -Encoding utf8
    $editions=if($Edition -eq 'Both'){@('Lite','Offline')}else{@($Edition)}
    foreach($variant in $editions){
        & .\tools\nsis\nsis-3.11\makensis.exe /INPUTCHARSET UTF8 /V3 "/DEDITION=$variant" setup.nsi
        if($LASTEXITCODE){ throw 'NSIS build failed' }
        $exe = "LibreTV-Setup-0.3.8-x64-$variant.exe"
        $checksum = Get-FileHash "dist\$exe"
        "$($checksum.Hash)  $exe" | Set-Content -LiteralPath "dist\$exe.sha256" -Encoding ascii
        $checksum | Format-List
    }
} finally { Pop-Location }
