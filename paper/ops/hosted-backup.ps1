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

function Assert-HostedBackupIntentAvailable([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $record = Read-HostedBackupJson $Path
    if ($record.schema -ne 1 -or -not $record.operation -or $record.phase -cnotin @('complete','aborted')) {
        throw "A prior hosted backup requires reconciliation before another scheduled backup. Read $Path"
    }
}

function Write-HostedBackupIntent($State, [string]$Phase, [switch]$Begin) {
    $path = $State.Intent
    if ($Begin) {
        Assert-HostedBackupIntentAvailable $path
    } else {
        if ((Read-HostedBackupJson $path).operation -cne $State.Operation) { throw 'Hosted backup intent ownership changed' }
    }
    $intent = [ordered]@{
        schema=1; operation=$State.Operation; phase=$Phase; updatedAt=[DateTimeOffset]::UtcNow.ToString('o')
        gamePid=$State.OriginalGamePid; controllerPid=$State.ControllerPid
        sharedWrapperPid=$State.SharedWrapper; sharedServicePid=$State.SharedService
        roleUuid=$State.Body; wasPaused=$State.WasPaused; ownsSharedHold=$State.OwnsHold
    }
    $tmp = $path + '.' + [guid]::NewGuid().ToString('N')
    try {
        $stream = [IO.File]::Open($tmp, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes(($intent | ConvertTo-Json -Compress))
            $stream.Write($bytes, 0, $bytes.Length)
            $stream.Flush($true)
        } finally { $stream.Dispose() }
        if (Test-Path -LiteralPath $path) {
            [IO.File]::Replace($tmp,$path,[NullString]::Value)
        } else {
            [IO.File]::Move($tmp,$path)
        }
    } finally { [IO.File]::Delete($tmp) }
}

function Get-HostedBackupListener([int]$Port) {
    $listeners = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    if ($listeners.Count -ne 1) { return }
    [int]$listeners[0].OwningProcess
}

function Get-HostedBackupLoop($State, [string]$Operation = 'status', $PriorFailure = $null) {
    if ((Get-HostedBackupListener $State.Profile.controllerPort) -ne $State.ControllerPid) { throw 'Hosted controller process changed' }
    $url = 'http://127.0.0.1:' + [int]$State.Profile.controllerPort
    if ($Operation -eq 'status') {
        $loop = (Invoke-RestMethod -Uri ($url + '/api/status') -TimeoutSec 5 -MaximumRedirection 0).loop
    } else {
        # Listener inspection can outlast a concurrent operator pause.
        if ($Operation -eq 'resume') { Assert-HostedResumeAllowed $State $PriorFailure }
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
            $report.shutdownComplete -is [bool] -and $report.shutdownComplete -and
            @($report.roles | Where-Object { $_.running -ne $false -or $_.cleanupComplete -isnot [bool] -or
                -not $_.cleanupComplete -or
                $_.health.connected -ne $false -or $_.health.lifecycle -cne 'destroyed' -or $_.unknownRequests -ne 0 }).Count -eq 0 -and
            -not (Get-Process -Id @($State.SharedWrapper,$State.SharedService) -ErrorAction SilentlyContinue)
    }
    return $coord.maintenance -eq $false -and $coord.gameAvailable -eq $true -and $child.running -eq $true -and
        [int]$child.pid -gt 0 -and [int]$report.pid -gt 0 -and $report.pausing -eq $false -and
        (Get-Item -LiteralPath $State.Profile.sharedHealth).LastWriteTimeUtc -gt [datetime]::UtcNow.AddSeconds(-15)
}

function Add-HostedBackupHold($State) {
    # The reader treats a partial/empty marker as an ordinary operator stop.
    # Publish complete bytes without ever replacing another owner's pause.
    $temp = $State.Profile.sharedHold + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
    $stream = [IO.File]::Open($temp, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes($State.Operation)
            $stream.Write($bytes, 0, $bytes.Length)
            $stream.Flush($true)
        } finally { $stream.Dispose() }
        [IO.File]::Move($temp,$State.Profile.sharedHold)
        $State.OwnsHold = $true
    } finally { [IO.File]::Delete($temp) }
}

function Remove-HostedBackupHold($State) {
    if (-not $State.OwnsHold) { return }
    if ([IO.File]::ReadAllText($State.Profile.sharedHold) -cne $State.Operation) { throw 'Hosted backup lost ownership of resident hold' }
    [IO.File]::Delete($State.Profile.sharedHold)
    $State.OwnsHold = $false
    if ($State.Proof) {
        # Only this operation's file. A stale receipt cannot satisfy another nonce.
        try { [IO.File]::Delete($State.Proof) } catch { Write-Warning 'Lease receipt cleanup deferred' }
    }
}

function Test-HostedBackupLease($State) {
    if (-not $State.OwnsHold -or [IO.File]::ReadAllText($State.Profile.sharedHold) -cne $State.Operation) { return $false }
    if (-not $State.Proof) { return $true } # A distinct seat pause file does not revoke this port.
    if (-not [IO.File]::Exists($State.Proof)) { return $false }
    $proof = Read-HostedBackupJson $State.Proof
    return ($proof.schema -eq 1 -and $proof.operation -ceq $State.Operation -and
        $proof.roleUuid -ceq $State.Body -and $proof.epoch -eq $State.OriginalEpoch -and
        $proof.idle -is [bool] -and $proof.idle -and
        [math]::Abs([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [long]$proof.checkedAtMs) -le 10000)
}

function Test-HostedWindowProof($Proof) {
    # A log line followed by $false would otherwise be a truthy array.
    return ($Proof -is [bool] -and $Proof)
}

function Test-HostedBackupDrain($State) {
    if ((Get-HostedBackupListener 25565) -ne $State.OriginalGamePid -or
        -not (Get-HostedBackupShared $State -Drained)) { return $false }
    $loop = Get-HostedBackupLoop $State
    if (-not $loop.paused -or $loop.phase.state -cne 'idle' -or -not (Test-HostedBackupLease $State)) { return $false }
    if ($State.Window) {
        if (!$State.Proof -or $loop.phase.running -isnot [array] -or $loop.phase.running.Count -or
            !(Test-HostedWindowProof (Test-HostedReleaseDrained $State))) { return $false }
    }
    $facts = Read-HostedBackupNative $State -Drain
    return ($facts.roleUuid -ceq $State.Body -and $facts.ready -is [bool] -and $facts.ready -and
        $facts.fenced -is [bool] -and $facts.fenced -and $facts.mode -ceq 'harness' -and
        $facts.epoch -eq $State.OriginalEpoch -and $facts.workPending -is [bool] -and -not $facts.workPending -and
        $facts.originalReceipts -is [array] -and @($facts.originalReceipts | Where-Object {
            $_.state -cnotin @('completed','failed','blocked','cancelled')
        }).Count -eq 0 -and (Test-HostedBackupLease $State))
}

function Assert-HostedResumeAllowed($State, $PriorFailure) {
    # A reviewed window releases its own game marker before recovery. Any
    # marker observed here belongs to another operator, including on veto.
    if ($State.Window -and (Test-Path -LiteralPath $State.PausePath -ErrorAction Stop)) {
        Write-HostedBackupIntent $State 'pause_owner_unresolved'
        if ($PriorFailure) { throw $PriorFailure }
        throw 'Operator pause present, preserving maintenance state'
    }
}

function Resume-HostedBackup($State, [bool]$GameReady, [string]$Terminal = 'complete', $PriorFailure = $null) {
    $game = Get-HostedBackupListener 25565
    if (-not $GameReady -or -not $game) {
        Write-HostedBackupIntent $State 'game_unavailable'
        throw 'Game unavailable; hosted backup holds retained'
    }
    if ($State.Window -and $Terminal -ceq 'aborted' -and $game -ne $State.OriginalGamePid) {
        Write-HostedBackupIntent $State 'game_identity_changed'
        throw 'Original listener changed during cancellation'
    }
    Write-HostedBackupIntent $State 'resuming_writers'
    $strongRecovery = $State.OwnsHold
    Assert-HostedResumeAllowed $State $PriorFailure
    Remove-HostedBackupHold $State
    if (-not (Wait-HostedBackup {
        Assert-HostedResumeAllowed $State $PriorFailure
        try {
            if ((Get-HostedBackupListener 25565) -ne $game) { return $false }
            $native = Read-HostedBackupNative $State
            $loop = Get-HostedBackupLoop $State
            $shared = -not $strongRecovery -or (Get-HostedBackupShared $State)
            if ($State.Window) {
                # Do not wake a different controller or carry an incomplete fleet across maintenance.
                if (!$shared -or (Test-Path -LiteralPath $State.Profile.sharedHold) -or
                    $native.ready -isnot [bool] -or $native.fenced -isnot [bool] -or
                    $native.epoch -le 0 -or $native.workPending -isnot [bool] -or $native.workPending -or
                    ($Terminal -ceq 'aborted' -and $native.epoch -ne $State.OriginalEpoch) -or
                    !(Test-HostedWindowProof (Test-HostedReleaseRecovered $State))) { return $false }
            }
            $native.roleUuid -ceq $State.Body -and $native.ready -eq $true -and $native.fenced -eq $true -and
                $native.mode -ceq 'harness' -and $shared -and (Test-HostedBackupWorld $State) -and
                ($State.WasPaused -or $loop.paused -eq $true)
        } catch { $false }
    } 125)) {
        Write-HostedBackupIntent $State 'writer_recovery_unverified'
        throw 'Hosted backup recovery not verified; Cortico remains paused'
    }
    if ($State.Window -and ((Read-HostedBackupJson $State.Intent).operation -cne $State.Operation -or
        (Get-HostedBackupListener 25565) -ne $game -or (Test-Path -LiteralPath $State.Profile.sharedHold) -or
        !(Test-HostedWindowProof (Test-HostedReleaseRecovered $State)))) { throw 'Recovery ownership or fleet changed' }
    # Recovery checks may take time or run site callbacks. Check again at resume.
    Assert-HostedResumeAllowed $State $PriorFailure
    if (-not $State.WasPaused -and (Get-HostedBackupLoop $State 'resume' $PriorFailure).paused -ne $false) {
        throw 'Hosted backup loop resume was not acknowledged'
    }
    Write-HostedBackupIntent $State $Terminal
}

function Stop-HostedBackupWork($Profile, [int]$GamePid, $Window = $null) {
    if (-not $Profile) { return }
    $controller = Get-HostedBackupListener $Profile.controllerPort
    if (-not $controller) { throw 'Configured Cortico is offline; scheduled backup skipped with existing operator controls preserved' }
    $seat = Read-HostedBackupJson $Profile.seat
    $coord = Read-HostedBackupJson $Profile.supervisor
    $shared = Read-HostedBackupJson $Profile.sharedHealth
    $state = @{
        Profile=$Profile; Body=([guid]$seat.bodyId).ToString(); ControllerPid=$controller
        SharedWrapper=[int]$coord.children.npc.pid; SharedService=[int]$shared.pid
        Operation='cold-backup:' + [guid]::NewGuid().ToString('N'); OwnsHold=$false; WasPaused=$false
        OriginalGamePid=$GamePid; Intent=(Join-Path $opsDir 'hosted-backup-intent.json')
    }
    if ((Get-HostedBackupListener 25565) -ne $GamePid -or
        -not (Get-HostedBackupShared $state) -or -not (Test-HostedBackupWorld $state)) {
        throw 'Original hosted backup writers are not verified'
    }
    $native = Read-HostedBackupNative $state
    if ($native.roleUuid -cne $state.Body -or $native.ready -ne $true -or $native.fenced -ne $true -or
        $native.mode -cne 'harness' -or $native.epoch -le 0) {
        throw 'Original native fence is unavailable before backup'
    }
    $state.OriginalEpoch = $native.epoch
    if ($seat.maintenanceFile -and [IO.Path]::GetFullPath($seat.maintenanceFile) -ieq [IO.Path]::GetFullPath($Profile.sharedHold)) {
        $state.Proof = $Profile.sharedHold + '.lease-' + $state.Operation.Split(':')[1]
    }
    $state.WasPaused = (Get-HostedBackupLoop $state).paused
    if ($null -ne $Window) {
        if ($state.WasPaused -or !$state.Proof -or !$Window.Baseline -or
            $state.SharedService -ne $Window.Baseline.pid -or $state.ControllerPid -ne $Window.ControllerPid -or
            $state.Body -cne $Window.Body -or $state.OriginalEpoch -ne $Window.Epoch -or
            $GamePid -ne $Window.GamePid) { throw 'Admission identity changed before drain' }
        $state.Window = $Window
        $state.PausePath = $pausedFile
        if ($null -ne (Assert-HostedReleaseAdmission $state)) { throw 'Admission returned unexpected output' }
    }
    Write-HostedBackupIntent $state 'prepared' -Begin
    $pauseAcknowledged = $state.WasPaused
    try {
        if (-not $pauseAcknowledged) {
            Write-HostedBackupIntent $state 'requesting_cortico_pause'
            $pauseAcknowledged = (Get-HostedBackupLoop $state 'pause').paused -eq $true
            if (-not $pauseAcknowledged) { throw 'Hosted loop pause was not acknowledged' }
        }
        Write-HostedBackupIntent $state 'claiming_shared_hold'
        Add-HostedBackupHold $state
        Write-HostedBackupIntent $state 'draining_writers'
        if (-not (Wait-HostedBackup {
            # Hard refusals must escape the transient native-read catch.
            if ($null -ne $Window -and $null -ne (Assert-HostedReleaseEnvironment $Window)) {
                throw 'Environment check returned unexpected output'
            }
            try {
                Test-HostedBackupDrain $state
            } catch { $false }
        } 125)) { throw 'Hosted lease, work or original receipt is still outstanding; cold backup skipped' }
        Write-HostedBackupIntent $state 'writers_drained'
        $state
    } catch {
        if ($pauseAcknowledged) {
            Resume-HostedBackup $state ((Get-HostedBackupListener 25565) -eq $GamePid) 'aborted' $_
        } else {
            # A timed-out pause may still have changed the original controller.
            # Keep the intent and leave all controls for those exact processes.
            Write-HostedBackupIntent $state 'pause_acknowledgement_unknown'
        }
        throw
    }
}
