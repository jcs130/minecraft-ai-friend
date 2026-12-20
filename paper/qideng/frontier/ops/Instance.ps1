#Requires -Version 7.2
# Shared read-only checks. The only supported base directory is the marked parent of ops.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Windows PowerShell 7.2+ required.' }
$InstanceRoot = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $InstanceRoot 'server'
$JavaExe = Join-Path $InstanceRoot 'jdk\bin\java.exe'
$RuntimeDir = Join-Path $InstanceRoot 'run'
$LogDir = Join-Path $InstanceRoot 'logs'
$WatchState = Join-Path $RuntimeDir 'watch.json'
$Utf8 = [Text.UTF8Encoding]::new($false)
$InstanceTag = 'qideng-paper-26.3'
$Marker = Join-Path $InstanceRoot 'qideng.instance'

function Assert-QidengPath([string]$Path) {
    # Decline junctions and symbolic links in the instance's managed paths.
    $node = [IO.Path]::GetFullPath($Path)
    while ($node) {
        if ((Test-Path -LiteralPath $node) -and
            ((Get-Item -LiteralPath $node -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Linked instance path refused: $node"
        }
        if ($node -eq $InstanceRoot) { return }
        $node = Split-Path -Parent $node
    }
    throw "Path outside instance: $Path"
}

foreach ($path in @($PSScriptRoot, $Marker, $JavaExe, $ServerDir, $RuntimeDir, $LogDir, $WatchState)) {
    Assert-QidengPath $path
}
if (-not [IO.File]::Exists($Marker) -or [IO.File]::ReadAllText($Marker).Trim() -cne $InstanceTag) {
    throw "Unrecognized instance: $InstanceRoot"
}

function Assert-QidengSettings {
    $game = Join-Path $ServerDir 'server.properties'
    $policy = Join-Path $PSScriptRoot 'Offline.ps1'
    $online = 'true'
    if (Test-Path -LiteralPath $policy) {
        Assert-QidengPath $policy
        . $policy
        Assert-QidengOfflineSettings
        $online = 'false'
    }
    $voice = Join-Path $ServerDir 'plugins\voicechat\voicechat-server.properties'
    foreach ($file in @($game, $voice, $JavaExe, (Join-Path $ServerDir 'paper.jar'))) {
        Assert-QidengPath $file
        if (-not [IO.File]::Exists($file)) { throw "Required file missing: $file" }
    }
    foreach ($pair in @(
        @{ File = $game; Values = @{'server-ip'=''; 'server-port'='25633'; 'online-mode'=$online; 'enable-rcon'='false'; 'enable-query'='false'; 'management-server-enabled'='false'} }
        @{ File = $voice; Values = @{port='24633'} }
    )) {
        $lines = [IO.File]::ReadAllLines($pair.File)
        foreach ($item in $pair.Values.GetEnumerator()) {
            $key = [Regex]::Escape($item.Key)
            $found = @($lines | Where-Object { $_ -cmatch "^\s*$key(?:[=:\s]|$)" })
            if ($found.Count -ne 1 -or $found[0] -cnotmatch "^\s*$key\s*=\s*$($item.Value)\s*$") {
                throw "Review $($item.Key) in $($pair.File)"
            }
        }
    }
}

function Read-QidengState {
    if (-not [IO.File]::Exists($WatchState)) { return }
    $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
    $file = [IO.File]::Open($WatchState, 'Open', 'Read', $share)
    try {
        $reader = [IO.StreamReader]::new($file, $Utf8)
        try { $reader.ReadToEnd() | ConvertFrom-Json -AsHashtable }
        finally { $reader.Dispose() }
    } finally { $file.Dispose() }
}

function Test-QidengProcess([int]$ProcessId, [string]$Started) {
    if ($ProcessId -le 0) { return $false }
    $proc = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if ($null -eq $proc) { return $false }
    try { return ($proc.StartTime.ToUniversalTime().Ticks.ToString() -eq $Started) }
    finally { $proc.Dispose() }
}
