param([string]$Root='build\payload',[int]$Seconds=16,[string]$Mode='home',[string]$Resolution='1080',[string]$Keyword='Aurora')
$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
$dir=(Resolve-Path $Root).Path
if(Test-Path (Join-Path $dir 'portable.flag')){throw 'Use an isolated test copy, not a portable user installation'}
$env:LOCALAPPDATA=Join-Path $PSScriptRoot 'build\test-data'
$data=Join-Path $env:LOCALAPPDATA 'LibreTV Native'
$videos=Join-Path $data 'Videos'
New-Item -ItemType Directory -Force $videos | Out-Null
foreach($size in '1080','2160'){
    $filename="Aurora-$size.mp4"
    $src="build\synthetic$size.mp4"
    if(Test-Path "build\long$size.mp4"){$src="build\long$size.mp4"}
    Copy-Item $src (Join-Path $videos $filename) -Force
}
$log=Join-Path $data 'diagnostics.log'
if(Test-Path $log){Clear-Content -LiteralPath $log}
$env:PATH="$env:SystemRoot\System32;$env:SystemRoot"
$env:NODE_PATH=$null
$arguments='--diagnostics --compact'
if($Mode -eq 'search'){$arguments+=" --search $Keyword"}
if($Mode -eq 'watch'){
    $arguments+=" --play-title Aurora-$Resolution"
}
$before=@(Get-Process -Name LibreTV.Window,node -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
$proc=Start-Process -FilePath "$dir\LibreTV.exe" -ArgumentList $arguments -WindowStyle Hidden -PassThru
try {
    for($i=0;$i -lt $Seconds;$i++){
        Start-Sleep -Seconds 1
        if($proc.HasExited){Write-Host "Exit $($proc.ExitCode)";break}
    }
    Get-Content "$data\server*.log" -Tail 6 -ErrorAction SilentlyContinue
    if(Test-Path $log){
        Copy-Item $log "build\$Mode$Resolution.log" -Force
        Get-Content $log | Where-Object {$_ -notmatch 'workingMiB'} | Select-Object -First 18
        Get-Content $log -Tail 3
    }
} finally {
    foreach($app in @('LibreTV.Window','node')){
        $path=if($app -eq 'node'){"$dir\resources\runtime\node.exe"}else{"$dir\LibreTV.Window.exe"}
        Get-Process -Name $app -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $path -and $before -notcontains $_.Id -and $_.StartTime -ge $proc.StartTime} | Stop-Process
        Start-Sleep -Milliseconds 550
    }
    if(!$proc.HasExited){Stop-Process -Id $proc.Id}
}

