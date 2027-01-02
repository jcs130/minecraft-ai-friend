# Exercise the ScheduledBackup entry and real hosted lifecycle. Mock the
# separately reviewed release policy, external services, and cold copy only.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../hosted-backup.ps1')
$loopTransport = ${function:Get-HostedBackupLoop}
$errors = $null
$manager = [Management.Automation.Language.Parser]::ParseFile(
    (Join-Path $PSScriptRoot '../manage-server.ps1'), [ref]$null, [ref]$errors)
if ($errors.Count) { throw 'Cannot parse maintenance entry' }
foreach ($name in 'Backup-Server','Invoke-ManagedBackup','Stop-Server') {
    $fn = $manager.Find({ param($n)
        $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq $name
    }, $false)
    if (!$fn) { throw "Missing $name" }
    $text = $fn.Extent.Text
    if ($name -eq 'Backup-Server') {
        # Preserve the real stop, restart and finally paths. No drive or copy I/O.
        $cold = @($fn.Body.EndBlock.Statements | Where-Object {
            $_ -is [Management.Automation.Language.TryStatementAst] -and $_.Body.Extent.Text.Contains('Backup complete:')
        })
        if ($cold.Count -ne 1 -or !$cold[0].Finally) { throw 'Unknown cold backup layout' }
        $copy = @($cold[0].Body.Statements | Where-Object { $_.Extent.Text.StartsWith('$stamp = Get-Date') })
        if ($copy.Count -ne 1) { throw 'Cannot isolate cold file operations' }
        $first = $copy[0].Extent.StartOffset
        $last = $cold[0].Body.Statements[-1].Extent.EndOffset
        $text = $text.Remove($first-$fn.Extent.StartOffset,$last-$first).Insert(
            $first-$fn.Extent.StartOffset, 'Invoke-FixtureCopy')
        if ($text -match 'robocopy|Deploy-Pending|PruneSnapshots') { throw 'Cold path not isolated' }
    }
    . ([scriptblock]::Create($text))
}
$dispatch = $manager.Find({ param($n)
    $n -is [Management.Automation.Language.SwitchStatementAst] -and $n.Condition.Extent.Text -ceq '$Action'
}, $true)
$clause = @($dispatch.Clauses | Where-Object { $_.Item1.SafeGetValue() -ceq 'ScheduledBackup' })
if ($clause.Count -ne 1) { throw 'ScheduledBackup not found' }
$entry = [scriptblock]::Create($clause[0].Item2.Extent.Text.Trim().TrimStart('{').TrimEnd('}'))
$Action = 'ScheduledBackup'
$RequireHostedBackupProfile = $true
$role = '00000000-0000-4000-9000-000000000001'

function Assert($value,$why) {
    if (!$value) { throw "$scenario / $why / $($sim.events -join ',') / $failure" }
}
function Record($event) { $sim.events.Add($event) }
function Log {}
function Backup-CopyBytes { 0 }
function Assert-BackupDestination {}
function Get-PSDrive($Name) { @{Free=5GB} }
function Get-HostedBackupProfile { $fixture }
function Get-HostedBackupListener($Port) {
    if ($Port -eq 25565) { return $sim.game }
    if ($scenario -eq 'operator-before-post' -and $sim.rechecks -ge 2) {
        [IO.File]::WriteAllText($pausedFile,'operator')
    }
    5006
}
function Invoke-RestMethod { throw 'Unexpected controller request' }
function Listener { if ($sim.game) { @{OwningProcess=$sim.game} } }
function Get-HostedBackupShared($State,[switch]$Drained) { $true }
function Test-HostedBackupWorld($State) { $true }
function Wait-HostedBackup([scriptblock]$Check,[int]$Seconds) { & $Check }
function Get-HostedBackupLoop($State,$Operation) {
    if ($scenario -eq 'operator-before-post' -and $Operation -eq 'resume') {
        return (& $loopTransport $State $Operation)
    }
    if ($Operation -in 'pause','resume') {
        Record $Operation
        $sim.paused = $Operation -eq 'pause'
        if ($sim.paused -and $scenario -eq 'lost-ack') { throw 'pause reply lost' }
    }
    $running = @()
    if ($scenario -eq 'running') { $running = @('original') }
    @{paused=$sim.paused; phase=@{state='idle';running=$running}}
}
function Read-HostedBackupNative($State,[switch]$Drain) {
    $facts = @{roleUuid=$role;ready=$true;fenced=$true;mode='harness';epoch=2;workPending=$false}
    if ($Drain) {
        Record 'read-original'
        $stateName = 'completed'
        if ($scenario -eq 'unknown' -or ($scenario -eq 'late-unknown' -and $State.Window.Notified)) {
            $stateName = 'unknown'
        }
        $facts.originalReceipts = @(@{id='original';state=$stateName})
        if ($scenario -eq 'lease-lost') { [IO.File]::Delete($State.Proof) }
    } elseif ($sim.game -eq 6000 -and $scenario -eq 'pending-recovery') {
        $facts.workPending = $true
    }
    $facts
}
function HumanPlayers {
    $sim.humanChecks++
    if ($scenario -eq 'human-before' -or ($scenario -eq 'human' -and $sim.notified) -or
        ($scenario -eq 'late-human' -and $sim.humanChecks -eq 3)) { 'guest' }
}
function Test-ContentChallengeActive {
    $sim.challengeChecks++
    ($scenario -eq 'challenge' -and $sim.notified) -or ($scenario -eq 'late-challenge' -and $sim.challengeChecks -eq 2)
}
function Get-AnnouncedContentPlan { @{maintenanceWindow='reviewed-hosted-drain-v2'} }
function Wait-ContentWindow { throw 'A v2 plan entered the legacy window' }
function Stop-Goddess { Record 'stop-bridge' }
function Start-Goddess { Record 'start-bridge' }
function Send-ContentWindowNotice($Plan,$Kind) { Record $Kind }
function New-HostedReleaseWindow($Plan,$HostedProfile,$GamePid) {
    Record 'open'
    @{GamePid=$GamePid;Body=$role;ControllerPid=5006;Epoch=2;Baseline=@{pid=5005};Notified=$false}
}
function Assert-HostedReleaseAdmission($State) {
    Record 'admit'
    $sim.owner = $State
    if ($scenario -eq 'admission') { throw 'unverified admission' }
}
function Assert-HostedReleaseEnvironment($Window) {
    Record 'environment'
    if ($scenario -eq 'operator-in-drain') {
        [IO.File]::WriteAllText($pausedFile,'operator')
        throw 'drain interrupted'
    }
    if ($scenario -eq 'noisy-assertion') { 'extra text' }
    if ($scenario -eq 'join-drain') { throw 'new connection' }
    $s = $sim.owner
    $proof = @{schema=1;operation=$s.Operation;roleUuid=$role;epoch=2;idle=$true
        checkedAtMs=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
    switch ($scenario) {
        'stale' { $proof.checkedAtMs -= 60000 }
        'foreign' { $proof.operation = 'other-owner' }
        'epoch' { $proof.epoch++ }
        'missing' { return }
    }
    [IO.File]::WriteAllText($s.Proof, ($proof | ConvertTo-Json -Compress))
}
function Test-HostedReleaseDrained($State) {
    if ($scenario -eq 'noisy-drain') { 'extra text'; return $false }
    if ($scenario -eq 'string-drain') { return 'false' }
    $scenario -ne 'unclean'
}
function Test-HostedReleaseRecovered($State) {
    $sim.rechecks++
    if ($sim.rechecks -eq 2 -and $scenario -in 'operator-last-recovery','operator-veto-recovery') {
        [IO.File]::WriteAllText($pausedFile,'operator')
    }
    if ($scenario -eq 'noisy-recovery') { 'extra text'; return $false }
    $scenario -ne 'unverified' -and !($scenario -eq 'late-recovery' -and $sim.rechecks -gt 1)
}
function Wait-HeldContentWindow($State) {
    Assert ((Read-HostedBackupJson $State.Intent).phase -ceq 'writers_drained') 'notice before drain'
    Assert ($sim.paused -and (Test-HostedBackupLease $State)) 'notice without valid lease'
    $sim.notified = $State.Window.Notified = $true
    Record 'notice'
    if ($scenario -eq 'operator-in-notice') { [IO.File]::WriteAllText($pausedFile,'operator') }
    if ($scenario -in 'during-notice','operator-in-notice','operator-veto-recovery') { throw 'countdown interrupted' }
    if ($scenario -eq 'changed') { $sim.game = 5001 }
    $State.Window.CountdownComplete = $scenario -ne 'incomplete'
}
function Assert-HeldContentWindow($State,[switch]$Final) {
    if ($Final) { Record 'final' }
    if (!(Test-HostedBackupDrain $State)) { throw 'final drain failed' }
    if ($Final -and $scenario -eq 'operator-after-notice') {
        [IO.File]::WriteAllText($pausedFile,'operator')
    }
}
function Close-HostedReleaseWindow($Window) { Record 'close' }
# Use the real guarded Stop-Server. Its process, transport and sidecars are
# synthetic, including the interval between listener close and full JVM exit.
function Probe {
    if ($scenario -eq 'changed-at-stop') { $sim.game = 5001 }
}
function Get-Process($Id,$ErrorAction) {
    Assert ($Id -eq $sim.game) 'unexpected process'
    $fake = [pscustomobject]@{Id=$Id;Handle=1;HasExited=$false}
    Add-Member -InputObject $fake -MemberType ScriptMethod -Name Dispose -Value {}
    Add-Member -InputObject $fake -MemberType ScriptMethod -Name WaitForExit -Value {
        param($Timeout)
        Record 'wait-exit'
        return ($scenario -ne 'exit-timeout')
    }
    $fake
}
function Assert-HostedStopBoundary($Guard) {
    Record 'boundary'
    Assert ([object]::ReferenceEquals($sim.owner,$Guard)) 'wrong operation at stop'
    Assert ($sim.game -eq $Guard.OriginalGamePid -and (Test-HostedBackupLease $Guard)) 'wrong game at stop'
    if ($scenario -eq 'veto-changed') { $sim.game = 5001 }
    if ($scenario -eq 'operator-before-stop') {
        [IO.File]::WriteAllText($pausedFile,'operator')
    }
    if ($scenario -in 'veto','veto-changed') { throw 'stop veto' }
}
function Stop-GameSidecars { Record 'sidecars' }
function Rcon($Command) {
    if ($Command -eq 'save-all flush') { Record 'flush'; return }
    Assert ($Command -eq 'stop') 'unexpected console operation'
    Record 'stop'
    $held = $sim.owner
    $intent = Read-HostedBackupJson $held.Intent
    Assert ($sim.game -eq 5000 -and $held.OriginalGamePid -eq $sim.game -and
        $intent.gamePid -eq $sim.game -and $intent.phase -ceq 'stopping_game') 'wrong game at stop'
    Assert ($sim.paused -and $intent.operation -ceq $held.Operation -and
        $held.Window.StopIssued -and (Test-HostedBackupLease $held)) 'wrong operation or hold at stop'
    if ($scenario -eq 'stop-unknown') { throw 'stop response lost' }
    $sim.game = 0
}
function Invoke-FixtureCopy {
    Assert (!$sim.game -and $sim.paused -and (Test-HostedBackupLease $sim.owner)) 'copy not cold'
    Record 'copy'
    if ($scenario -eq 'operator-in-copy') { [IO.File]::WriteAllText($pausedFile,'operator') }
    if ($scenario -eq 'new-game-in-copy') { $sim.game = 5001 }
}
function Start-Server {
    Record 'start'
    if ($scenario -eq 'start-failed') { throw 'restart failed' }
    $sim.game = 6000
}
$cases = @(
    'operator-in-drain','operator-in-notice','operator-last-recovery','operator-veto-recovery','operator-before-post',
    'noisy-drain','string-drain','noisy-assertion','noisy-recovery','operator-in-copy','new-game-in-copy',
    'operator-after-notice','operator-before-stop',
    'success','offline','changed-at-stop','veto','veto-changed','stop-unknown','exit-timeout','human-before','paused','service-paused','admission','lost-ack','join-drain','unknown','running',
    'missing','foreign','epoch','stale','lease-lost','unclean','human','challenge','late-human','late-challenge','incomplete',
    'during-notice','late-unknown','changed','start-failed','unverified','pending-recovery','late-recovery',
    'missing-recovery-callback'
)
foreach ($scenario in $cases) {
    $sim = @{humanChecks=0;challengeChecks=0;events=[Collections.Generic.List[string]]::new();game=5000;paused=($scenario -eq 'paused');rechecks=0}
    $work = Join-Path ([IO.Path]::GetTempPath()) ('hosted-window-' + [guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $work
    try {
        $opsDir = $serverDir = $backupRoot = $work
        foreach ($var in 'pausedFile','pendingRuntimeRelocation','pendingAgentFriendDeploy','pendingEyeMirrorDeploy',
                 'pendingGeyserDeploy','pendingContentDeploy','pendingPaperCoreUpgrade','pendingServerSettings') {
            Set-Variable -Name $var -Value (Join-Path $work $var)
        }
        [IO.File]::WriteAllText($pendingContentDeploy,'{"maintenanceWindow":"reviewed-hosted-drain-v2"}')
        if ($scenario -eq 'offline') { $sim.game = 0 }
        if ($scenario -eq 'service-paused') { [IO.File]::WriteAllText($pausedFile,'operator') }
        $intentFile = Join-Path $work 'hosted-backup-intent.json'
        $fixture = @{controllerPort=17788;sharedHold=(Join-Path $work 'hold');seat=(Join-Path $work 'seat')
            supervisor=(Join-Path $work 'supervisor');sharedHealth=(Join-Path $work 'shared-health')}
        [IO.File]::WriteAllBytes((Join-Path $work 'maintenance-flow.lock'),[byte[]]@(1))
        [IO.File]::WriteAllText($fixture.seat, (@{bodyId=$role;maintenanceFile=$fixture.sharedHold} | ConvertTo-Json))
        [IO.File]::WriteAllText($fixture.supervisor,'{"children":{"npc":{"pid":5004}}}')
        [IO.File]::WriteAllText($fixture.sharedHealth,'{"pid":5005}')
        $failure = ''
        if ($scenario -eq 'missing-recovery-callback') { Remove-Item -LiteralPath Function:\Test-HostedReleaseRecovered }
        try { & $entry } catch { $failure = $_.Exception.Message }
        $events = $sim.events
        $phase = ''
        if (Test-Path -LiteralPath $intentFile) {
            $intent = Read-HostedBackupJson $intentFile
            Assert ($intent.operation -ceq $sim.owner.Operation) 'intent does not match admission'
            $phase = $intent.phase
        }
        $seq = ($events | Where-Object { $_ -in 'pause','notice','final','stop','copy','start','resume','cancelled' }) -join ','
        $hold = Test-Path -LiteralPath $fixture.sharedHold
        if ($scenario -eq 'success') {
            Assert (!$failure -and $seq -ceq 'pause,notice,final,stop,copy,start,resume') 'wrong handoff'
            Assert ($events.IndexOf('flush') -lt $events.IndexOf('boundary') -and
                $events.IndexOf('boundary') -lt $events.IndexOf('stop') -and
                $events.IndexOf('sidecars') -gt $events.IndexOf('stop') -and
                $events.IndexOf('wait-exit') -gt $events.IndexOf('stop') -and
                $events.IndexOf('wait-exit') -lt $events.IndexOf('copy')) 'wrong stop boundary order'
            Assert ($phase -ceq 'complete' -and $sim.game -eq 6000 -and !$sim.paused -and !$hold) 'incomplete recovery'
            Assert ($events.IndexOf('read-original') -gt $events.IndexOf('pause') -and
                $events.IndexOf('read-original') -lt $events.IndexOf('notice')) 'did not read original before notice'
            Assert ($sim.rechecks -ge 2 -and !(Test-Path -LiteralPath $sim.owner.Proof)) 'missing recovery check or leaked lease'
        } elseif ($scenario -eq 'offline') {
            Assert ($failure -match 'requires a live game' -and !$events.Count -and !$phase -and !$hold) 'offline release accepted'
        } elseif ($scenario -eq 'missing-recovery-callback') {
            Assert ($failure -match 'Missing reviewed release callback Test-HostedReleaseRecovered' -and
                !$events.Count -and !$phase -and !$hold -and !$sim.paused) 'missing callback allowed admission'
        } elseif ($scenario -in 'operator-in-copy','new-game-in-copy') {
            Assert ($failure -and $phase -ceq 'restart_owner_changed' -and $seq -ceq 'pause,notice,final,stop,copy' -and
                $hold -and $sim.paused -and (Test-Path $pausedFile)) 'started over a foreign owner'
        } elseif ($scenario -in 'operator-in-drain','operator-in-notice','operator-last-recovery','operator-veto-recovery','operator-before-post') {
            $beforeRelease = $scenario -in 'operator-in-drain','operator-in-notice'
            Assert ($phase -ceq 'pause_owner_unresolved' -and $sim.paused -and 'resume' -cnotin $events -and
                $hold -eq $beforeRelease -and $intent.ownsSharedHold -eq $hold -and
                [IO.File]::ReadAllText($pausedFile) -ceq 'operator') 'operator pause ignored during recovery'
            if ($hold) {
                Assert ([IO.File]::ReadAllText($fixture.sharedHold) -ceq $intent.operation) 'operation lost its hold'
            }
            if ($scenario -eq 'operator-in-drain') {
                Assert ($failure -ceq 'drain interrupted' -and $seq -ceq 'pause') 'original drain refusal lost'
            } elseif ($scenario -in 'operator-last-recovery','operator-before-post') {
                Assert ($failure -match 'Operator pause present' -and $seq -ceq 'pause,notice,final,stop,copy,start') 'late pause ignored'
            } else {
                Assert ($failure -ceq 'countdown interrupted' -and $seq -ceq 'pause,notice,cancelled') 'original notice refusal lost'
            }
            $blocked = $false
            try { Assert-HostedBackupIntentAvailable $intentFile } catch { $blocked = $_ -match 'prior hosted backup' }
            Assert ($blocked) 'unresolved operator pause permitted a new operation'
        } elseif ($scenario -in 'operator-after-notice','operator-before-stop') {
            $expected = if ($scenario -eq 'operator-after-notice') { 'pause_owner_unresolved' } else { 'pause_owner_changed' }
            Assert ($failure -and $phase -ceq $expected -and $seq -ceq 'pause,notice,final,cancelled' -and
                $sim.game -eq 5000 -and $hold -and $sim.paused -and 'sidecars' -cnotin $events -and
                [IO.File]::ReadAllText($pausedFile) -ceq 'operator') 'foreign pause taken or ignored'
        } elseif ($scenario -eq 'veto') {
            Assert ($failure -match 'stop veto' -and $seq -ceq 'pause,notice,final,cancelled,resume' -and
                $sim.game -eq 5000 -and !$hold -and !$sim.paused -and $phase -ceq 'aborted' -and
                'start-bridge' -cin $events -and 'sidecars' -cnotin $events -and !(Test-Path $pausedFile)) 'same PID veto did not abort'
        } elseif ($scenario -in 'changed-at-stop','veto-changed') {
            Assert ($failure -and $seq -ceq 'pause,notice,final,cancelled' -and $sim.game -eq 5001 -and
                $hold -and $sim.paused -and $phase -ceq 'game_identity_changed' -and 'sidecars' -cnotin $events -and
                (Test-Path $pausedFile)) 'replacement listener was touched'
            if ($scenario -eq 'changed-at-stop') { Assert ('flush' -cnotin $events) 'replacement JVM received flush' }
        } elseif ($scenario -in 'stop-unknown','exit-timeout') {
            Assert ($failure -and $seq -ceq 'pause,notice,final,stop' -and $hold -and $sim.paused -and
                $phase -ceq 'game_stop_unconfirmed' -and (Test-Path $pausedFile)) 'ambiguous shutdown recovered'
        } elseif ($scenario -in 'human-before','paused','service-paused','admission') {
            Assert (!$seq -and !$phase -and !$hold -and $sim.paused -eq ($scenario -eq 'paused')) 'changed existing state'
            if ($scenario -eq 'service-paused') {
                Assert ($failure -match 'managed, running host' -and [IO.File]::ReadAllText($pausedFile) -ceq 'operator') 'operator pause lost'
            } elseif ($scenario -eq 'human-before') {
                Assert (!$failure -and !$events.Count) 'early human admission check failed'
            } else { Assert ($failure -match 'Admission') 'expected admission rejection' }
        } elseif ($scenario -eq 'lost-ack') {
            Assert ($phase -ceq 'pause_acknowledgement_unknown' -and $seq -ceq 'pause' -and $sim.paused) 'lost pause reply replayed'
        } elseif ($scenario -in 'human','challenge','late-human','late-challenge','incomplete','during-notice','late-unknown') {
            $expected = 'pause,notice,cancelled,resume'
            if ($scenario -eq 'late-unknown') { $expected = 'pause,notice,final,cancelled,resume' }
            Assert ($seq -ceq $expected -and !$hold -and $phase -ceq 'aborted' -and !$sim.paused) 'did not cancel safely'
            if ($scenario -in 'human','challenge','late-human','late-challenge') {
                Assert (!$failure -and 'start-bridge' -cin $events) 'bridge not restored after late arrival or challenge'
            } else { Assert ($failure) 'countdown refusal lost' }
        } elseif ($scenario -eq 'changed') {
            Assert ($failure -and $seq -ceq 'pause,notice,cancelled' -and $hold -and $sim.paused -and
                $phase -ceq 'game_identity_changed') 'changed game was stopped or resumed'
        } elseif ($scenario -in 'start-failed','unverified','pending-recovery','late-recovery','noisy-recovery') {
            Assert ($failure -and $seq -ceq 'pause,notice,final,stop,copy,start' -and $sim.paused) 'unverified recovery resumed'
            if ($scenario -eq 'start-failed') { Assert ($hold -and $phase -ceq 'game_restart_failed') 'failed game lost hold' }
            else { Assert ($phase -cin 'writer_recovery_unverified','resuming_writers') 'missing unresolved intent' }
        } else {
            Assert ($failure -and $seq -ceq 'pause,resume' -and !$hold -and !$sim.paused -and
                $phase -ceq 'aborted' -and $sim.game -eq 5000) 'pre-drain did not abort cleanly'
            if ($scenario -in 'unknown','lease-lost') { Assert ('read-original' -cin $events) 'not read by original ID' }
            if ($scenario -eq 'join-drain') { Assert ($failure -eq 'new connection') 'hard refusal swallowed' }
        }
        if ('open' -cin $events) { Assert (@($events | Where-Object { $_ -eq 'close' }).Count -eq 1) 'window leaked' }
    } finally {
        # Only flat, individually created fixture files are ever removed.
        foreach ($file in [IO.Directory]::GetFiles($work)) { [IO.File]::Delete($file) }
        [IO.Directory]::Delete($work)
    }
}
"Hosted window v2: $($cases.Count) isolated cases passed on PowerShell $($PSVersionTable.PSVersion)"
