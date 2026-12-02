# Coordinate a cold game backup with the existing hosted writers. The private
# profile identifies the installed services. Hosts without that profile do not
# have a hosted seat to pause.
function Get-HostedBackupProfile {
    $path = Join-Path $opsDir 'hosted-backup.private.json'
    if (-not (Test-Path -LiteralPath $path)) { return }
    $profile = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($profile.schema -ne 1 -or [int]$profile.controllerPort -lt 1 -or [int]$profile.controllerPort -gt 65535) { throw 'Invalid hosted backup profile' }
    foreach ($name in @('python','seat','sharedHold','supervisor','sharedHealth')) {
        if ([string]$profile.$name -notmatch '^[A-Za-z]:[/\\]') { throw "Invalid hosted backup path: $name" }
    }
    if ($profile.roleId -notmatch '^[a-z0-9_-]{1,64}$') { throw 'Invalid hosted backup role binding' }
    $profile
}

function Wait-HostedBackup([scriptblock]$Check, [int]$Seconds) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        if (& $Check) { return $true }
        if ($clock.Elapsed.TotalSeconds -ge $Seconds) { return $false }
        Start-Sleep -Seconds 2
    } while ($true)
}

function Read-HostedBackupJson([string]$Path) {
    Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Get-HostedBackupListener([int]$Port) {
    $listeners = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    if ($listeners.Count -ne 1) { return }
    [int]$listeners[0].OwningProcess
}

function Get-HostedBackupLoop($State, [string]$Operation = 'status') {
    if ((Get-HostedBackupListener $State.Profile.controllerPort) -ne $State.ControllerPid) { throw 'Hosted controller process changed' }
    $url = 'http://127.0.0.1:' + [int]$State.Profile.controllerPort
    if ($Operation -eq 'status') {
        $loop = (Invoke-RestMethod -Uri ($url + '/api/status') -TimeoutSec 5 -MaximumRedirection 0).loop
    } else {
        $loop = Invoke-RestMethod -Uri ($url + '/api/run/' + $Operation) -Method Post -Headers @{Origin=$url} -Body '{}' -ContentType 'application/json' -TimeoutSec 5 -MaximumRedirection 0
    }
    if ($loop.paused -isnot [bool]) { throw 'Hosted loop pause state unavailable' }
    $loop
}

function Test-HostedBackupWorld($State) {
    $url = 'http://127.0.0.1:' + [int]$State.Profile.controllerPort + '/api/worlds'
    $worlds = (Invoke-RestMethod -Uri $url -TimeoutSec 5 -MaximumRedirection 0).worlds
    return @($worlds | Where-Object { $_.id -ceq 'numen' -and $_.status -ceq 'active' -and
        @($_.lamps | Where-Object { $_.label -ceq 'Numen' -and $_.state -ceq 'online' }).Count -eq 1 }).Count -eq 1
}

function Read-HostedBackupNative($State, [switch]$Drain) {
    $argsList = @('-B','-X','utf8',(Join-Path $PSScriptRoot 'hosted-backup-readback.py'),$State.Profile.seat)
    if ($Drain) { $argsList += '--drain' }
    $output = & $State.Profile.python @argsList
    if ($LASTEXITCODE -ne 0) { return }
    $output | ConvertFrom-Json
}

function Get-HostedBackupShared($State, [switch]$Drained) {
    $coord = Read-HostedBackupJson $State.Profile.supervisor
    $report = Read-HostedBackupJson $State.Profile.sharedHealth
    $child = $coord.children.npc
    $writer = @($report.roles | Where-Object id -ceq $State.Profile.roleId)
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    if ($writer.Count -ne 1 -or $writer[0].bodyId -cne $State.Body -or $writer[0].running -ne $false -or
        $writer[0].health.connected -ne $false -or $writer[0].health.lifecycle -cne 'destroyed' -or
        $writer[0].unknownRequests -ne 0 -or [Math]::Abs($now - [double]$coord.time) -gt 15) { return $false }
    if ($Drained) {
        return $coord.maintenance -eq $true -and $child.running -eq $false -and [int]$child.pid -eq $State.SharedWrapper -and
            [int]$report.pid -eq $State.SharedService -and $report.pausing -eq $true -and
            @($report.roles | Where-Object { $_.running -ne $false -or $_.unknownRequests -ne 0 }).Count -eq 0 -and
            -not (Get-Process -Id @($State.SharedWrapper,$State.SharedService) -ErrorAction SilentlyContinue)
    }
    return $coord.maintenance -eq $false -and $coord.gameAvailable -eq $true -and $child.running -eq $true -and
        [int]$child.pid -gt 0 -and [int]$report.pid -gt 0 -and $report.pausing -eq $false -and
        (Get-Item -LiteralPath $State.Profile.sharedHealth).LastWriteTimeUtc -gt [datetime]::UtcNow.AddSeconds(-15)
}

function Add-HostedBackupHold($State) {
    $stream = [IO.File]::Open($State.Profile.sharedHold, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($State.Operation)
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
        $State.OwnsHold = $true
    } finally { $stream.Dispose() }
}

function Remove-HostedBackupHold($State) {
    if (-not $State.OwnsHold) { return }
    if ([IO.File]::ReadAllText($State.Profile.sharedHold) -cne $State.Operation) { throw 'Hosted backup lost ownership of resident hold' }
    [IO.File]::Delete($State.Profile.sharedHold)
    $State.OwnsHold = $false
}

function Resume-HostedBackup($State, [bool]$GameReady) {
    $game = Get-HostedBackupListener 25565
    if (-not $GameReady -or -not $game) { throw 'Game unavailable; hosted backup holds retained' }
    $strongRecovery = $State.OwnsHold
    Remove-HostedBackupHold $State
    if (-not (Wait-HostedBackup {
        try {
            if ((Get-HostedBackupListener 25565) -ne $game) { return $false }
            $native = Read-HostedBackupNative $State
            $loop = Get-HostedBackupLoop $State
            $shared = -not $strongRecovery -or (Get-HostedBackupShared $State)
            $native.roleUuid -ceq $State.Body -and $native.ready -eq $true -and $native.fenced -eq $true -and
                $native.mode -ceq 'harness' -and $shared -and (Test-HostedBackupWorld $State) -and
                ($State.WasPaused -or $loop.paused -eq $true)
        } catch { $false }
    } 125)) { throw 'Hosted backup recovery not verified; Cortico remains paused' }
    if (-not $State.WasPaused -and (Get-HostedBackupLoop $State 'resume').paused -ne $false) {
        throw 'Hosted backup loop resume was not acknowledged'
    }
}

function Stop-HostedBackupWork($Profile, [int]$GamePid) {
    if (-not $Profile) { return }
    $controller = Get-HostedBackupListener $Profile.controllerPort
    $seat = Read-HostedBackupJson $Profile.seat
    $coord = Read-HostedBackupJson $Profile.supervisor
    $shared = Read-HostedBackupJson $Profile.sharedHealth
    $state = @{
        Profile=$Profile; Body=([guid]$seat.bodyId).ToString(); ControllerPid=$controller
        SharedWrapper=[int]$coord.children.npc.pid; SharedService=[int]$shared.pid
        Operation='cold-backup:' + [guid]::NewGuid().ToString('N'); OwnsHold=$false; WasPaused=$false
    }
    if (-not $controller -or (Get-HostedBackupListener 25565) -ne $GamePid -or
        -not (Get-HostedBackupShared $state) -or -not (Test-HostedBackupWorld $state)) {
        throw 'Original hosted backup writers are not verified'
    }
    $native = Read-HostedBackupNative $state
    if ($native.roleUuid -cne $state.Body -or $native.ready -ne $true -or $native.fenced -ne $true -or
        $native.mode -cne 'harness' -or $native.epoch -le 0) {
        throw 'Original native fence is unavailable before backup'
    }
    $state.WasPaused = (Get-HostedBackupLoop $state).paused
    $pauseRequested = -not $state.WasPaused
    try {
        if ($pauseRequested -and (Get-HostedBackupLoop $state 'pause').paused -ne $true) { throw 'Hosted loop pause was not acknowledged' }
        Add-HostedBackupHold $state
        if (-not (Wait-HostedBackup {
            try {
                if ((Get-HostedBackupListener 25565) -ne $GamePid -or -not (Get-HostedBackupShared $state -Drained)) { return $false }
                $loop = Get-HostedBackupLoop $state
                if (-not $loop.paused -or $loop.phase.state -cne 'idle') { return $false }
                $facts = Read-HostedBackupNative $state -Drain
                $facts.roleUuid -ceq $state.Body -and $facts.ready -eq $true -and $facts.fenced -eq $true -and
                    $facts.mode -ceq 'harness' -and $facts.epoch -eq $native.epoch -and $facts.workPending -eq $false -and
                    $null -ne $facts.originalReceipts -and @($facts.originalReceipts | Where-Object {
                        $_.state -cnotin @('completed','failed','blocked','cancelled')
                    }).Count -eq 0
            } catch { $false }
        } 125)) { throw 'Hosted work or original receipt is still outstanding; cold backup skipped' }
        $state
    } catch {
        # A failed pause acknowledgement is uncertain. Only resume an observed
        # pause on the original listener. Existing operator pauses stay set.
        if ($state.OwnsHold -or ($pauseRequested -and (Get-HostedBackupLoop $state).paused)) {
            Resume-HostedBackup $state ((Get-HostedBackupListener 25565) -eq $GamePid)
        }
        throw
    }
}
