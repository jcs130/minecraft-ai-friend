#Requires -Version 7.2
param(
    [ValidateSet('Status','Stop')][string]$Action = 'Status',
    [ValidateRange(0,600)][int]$WaitSeconds = 120
)
. (Join-Path $PSScriptRoot 'Instance.ps1')
$state = Read-QidengState
if (!$state) {
    if ($Action -eq 'Stop') { throw 'No supervised instance to stop.' }
    [pscustomobject]@{ Phase='NotStarted'; WatchAlive=$false; JavaAlive=$false }
    return
}
$alive = Test-QidengProcess $state.WatchPid $state.WatchStarted
$childAlive = Test-QidengProcess $state.JavaPid $state.JavaStarted
if ($Action -eq 'Stop') {
    if (!$alive) {
        if ($childAlive) { throw 'Supervisor offline. Cannot reach its stdin. No process was terminated.' }
    } else {
        if ($state.RunId -cnotmatch '^[a-f0-9]{32}$') { throw 'Invalid run ID.' }
        $request = Join-Path $RuntimeDir "stop-$($state.RunId).request"
        Assert-QidengPath $request
        if (![IO.File]::Exists($request)) {
            [IO.File]::Open($request, 'CreateNew', 'Write', 'None').Dispose()
        }
        if ($WaitSeconds -eq 0) { Write-Output 'Stop requested.'; return }
        $clock = [Diagnostics.Stopwatch]::StartNew()
        while (Test-QidengProcess $state.WatchPid $state.WatchStarted) {
            if ($clock.Elapsed.TotalSeconds -ge $WaitSeconds) {
                throw 'Shutdown still pending. Inspect the local logs. No process was terminated.'
            }
            Start-Sleep -Milliseconds 500
        }
        $state = Read-QidengState
        $alive = Test-QidengProcess $state.WatchPid $state.WatchStarted
        $childAlive = Test-QidengProcess $state.JavaPid $state.JavaStarted
    }
}
[pscustomobject]@{
    Phase = $state.Phase
    WatchAlive = $alive
    JavaAlive = $childAlive
    WatchPid = $state.WatchPid
    JavaPid = $state.JavaPid
    Attempt = $state.Attempt
    LastExit = $state.LastExit
    UpdatedUtc = $state.UpdatedUtc
}
