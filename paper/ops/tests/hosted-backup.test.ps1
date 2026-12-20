$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../hosted-backup.ps1')
$readDrainedShared = ${function:Get-HostedBackupShared}
$managerAst = [System.Management.Automation.Language.Parser]::ParseFile(
    (Join-Path $PSScriptRoot '../manage-server.ps1'), [ref]$null, [ref]$null)
foreach ($name in @('Backup-Server','Invoke-ManagedBackup')) {
    $functionAst = $managerAst.Find({
        param($Node)
        $Node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $Node.Name -eq $name
    }, $false)
    . ([scriptblock]::Create($functionAst.Extent.Text))
}
$dispatch = $managerAst.Find({
    param($Node)
    $Node -is [System.Management.Automation.Language.SwitchStatementAst] -and $Node.Condition.Extent.Text -ceq '$Action'
}, $true)
$entries = @{}
foreach ($entry in $dispatch.Clauses) {
    $body = $entry.Item2.Extent.Text
    $entries[$entry.Item1.SafeGetValue()] = [scriptblock]::Create($body.Substring(1,$body.Length - 2))
}

$work = Join-Path $env:TEMP ('hosted-backup-test-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -Path $work -ItemType Directory
$opsDir = $serverDir = $backupRoot = $work
foreach ($var in @('pausedFile','pendingRuntimeRelocation','pendingAgentFriendDeploy','pendingEyeMirrorDeploy',
        'pendingGeyserDeploy','pendingContentDeploy','pendingPaperCoreUpgrade','pendingServerSettings')) {
    Set-Variable -Name $var -Value (Join-Path $work $var)
}
$role = 'e08d2663-f76f-4c39-8b02-c02e87a29db3'
$profile = @{controllerPort=17788; roleId='kirito'; seat='fixture-seat'; supervisor='fixture-supervisor'; sharedHealth='fixture-shared'; sharedHold=(Join-Path $work 'hold')}
$intentFile = Join-Path $opsDir 'hosted-backup-intent.json'
$flowFile = Join-Path $opsDir 'maintenance-flow.lock'
[IO.File]::WriteAllBytes($flowFile,[byte[]]@(1))
function Assert($Condition, $Message) { if (-not $Condition) { throw $Message } }
function Reset-Case {
    [IO.File]::Delete($profile.sharedHold)
    [IO.File]::Delete($pausedFile)
    [IO.File]::Delete($intentFile)
    $script:paused = $false
    $script:game = 5000
    $script:recover = $true
    $script:readState = 'blocked'
    $script:workPending = $false
    $script:loseAtFinal = $false
    $script:hasSharedMarker = $false
    $script:worldOnline = $true
    $script:controllerOnline = $true
    $script:losePauseAck = $false
    $script:hasProfile = $true
    $script:challengeBefore = $script:challengeAfterDrain = $false
    $script:RequireHostedBackupProfile = $false
    $script:calls = [Collections.Generic.List[string]]::new()
}
function Read-HostedBackupJson($Path) {
    switch ($Path) {
        'fixture-seat' { if ($script:hasSharedMarker) { @{bodyId=$role;maintenanceFile=$profile.sharedHold} } else { @{bodyId=$role} } }
        'fixture-supervisor' { if ($script:drainedSupervisor) { $script:drainedSupervisor } else { @{children=@{npc=@{pid=5004}}} } }
        'fixture-shared' { if ($script:drainedShared) { $script:drainedShared } else { @{pid=5005} } }
        default { Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json }
    }
}
function Get-HostedBackupProfile { if ($script:hasProfile) { $profile } }
function Get-HostedBackupListener($Port) { if ($Port -eq 25565) { $script:game } elseif ($script:controllerOnline) { 5006 } }
function Get-HostedBackupShared($State, [switch]$Drained) { $true }
function Test-HostedBackupWorld($State) { $script:worldOnline }
function Wait-HostedBackup([scriptblock]$Check, [int]$Seconds) { & $Check }
function Get-HostedBackupLoop($State, $Operation) {
    if ($Operation -in @('pause','resume')) {
        $script:calls.Add($Operation)
        $script:paused = $Operation -eq 'pause'
        if ($script:paused -and $script:losePauseAck) { throw 'fixture pause response lost' }
    }
    @{paused=$script:paused;phase=@{state='idle'}}
}
function Read-HostedBackupNative($State, [switch]$Drain) {
    $value = @{roleUuid=$role;ready=$true;fenced=$true;mode='harness';epoch=2;workPending=$script:workPending}
    if ($Drain) {
        if ($script:loseAtFinal -and $script:calls.Contains('result:original-request')) { $value.epoch++ }
        $script:calls.Add('result:original-request')
        $value.originalReceipts = @(@{id='original-request';state=$script:readState})
    }
    $value
}
function Listener { if ($script:game) { @{OwningProcess=$script:game} } }
function Backup-CopyBytes { 0 }
function Assert-BackupDestination {}
function Get-PSDrive($Name) { @{Free=5GB} }
function HumanPlayers {}
function Get-AnnouncedContentPlan {}
function Test-ContentChallengeActive {
    $script:challengeBefore -or ($script:challengeAfterDrain -and 'result:original-request' -cin $script:calls)
}
function Stop-Goddess {}
function Start-Goddess {}
function Log {}
function Stop-Server { $script:calls.Add('stop-game'); $script:game = 0 }
function Start-Server {
    $script:calls.Add('start-game')
    if (-not $script:recover) { throw 'fixture restart failure' }
    $script:game = 6000
}
function Relocation-NewPrivateTarget { throw 'fixture backup copy failure' }

try {
    Reset-Case
    $held = Stop-HostedBackupWork $profile $script:game
    $held.Proof = Join-Path $work 'receipt'
    $good = @{operation=$held.Operation;schema=1;roleUuid=$role;epoch=2;idle=$true;checkedAtMs=[datetimeoffset]::UtcNow.ToUnixTimeMilliseconds()}
    Assert (-not (Test-HostedBackupLease $held)) 'Missing acknowledgment blocks backup'
    foreach($key in @('operation','schema','roleUuid','epoch','idle','checkedAtMs')){
        $bad=$good.Clone()
        $bad[$key]=0
        $bad|ConvertTo-Json|Set-Content $held.Proof -Encoding UTF8
        Assert (-not (Test-HostedBackupLease $held)) "Wrong proof $key accepted"
    }
    $good|ConvertTo-Json|Set-Content $held.Proof -Encoding UTF8
    Assert (Test-HostedBackupLease $held) 'Matching lease evidence not accepted'
    Assert ($held.OwnsHold -and $script:paused) 'Original loop and shared work must be paused'
    Assert ($script:calls -join ',' -ceq 'pause,result:original-request') 'Drain must read the existing ID exactly'
    $script:game = 6000
    Resume-HostedBackup $held $true
    Assert (-not $held.OwnsHold -and -not $script:paused) 'Verified game recovery must release the owned hold and resume'
    Assert ((Read-HostedBackupJson $intentFile).phase -ceq 'complete') 'Normal recovery must leave a terminal intent'

    Reset-Case
    $script:paused = $true
    $held = Stop-HostedBackupWork $profile $script:game
    Resume-HostedBackup $held $true
    Assert ($script:paused -and ('resume' -cnotin $script:calls)) 'An existing operator pause must stay set'

    Reset-Case
    $script:hasSharedMarker=$true
    $blocked=$false
    try { Backup-Server $profile } catch { $blocked=$_ -match 'still outstanding' }
    Assert ($blocked -and ('stop-game' -cnotin $script:calls)) 'A legacy running bridge cannot permit a shared-marker shutdown'
    Reset-Case
    $script:loseAtFinal=$true
    $blocked=$false
    try { Backup-Server $profile } catch { $blocked=$_ -match 'control changed' }
    Assert ($blocked -and ('stop-game' -cnotin $script:calls) -and -not $script:paused) 'Late lease change must abort without a stop'
    Reset-Case
    $script:readState = 'unknown'
    $blocked = $false
    try { Backup-Server $profile } catch { $blocked = $_ -match 'still outstanding' }
    Assert ($blocked -and -not $script:paused -and ('stop-game' -cnotin $script:calls) -and -not (Test-Path $profile.sharedHold)) 'Unknown must abort before shutdown, preserving the original ID'

    Reset-Case
    $script:workPending = $true
    $blocked = $false
    try { Backup-Server $profile } catch { $blocked = $_ -match 'still outstanding' }
    Assert ($blocked -and ('stop-game' -cnotin $script:calls)) 'Native work must reach a terminal before shutdown'

    Reset-Case
    $copyFailed = $false
    try { Backup-Server $profile } catch { $copyFailed = $_ -match 'backup copy failure' }
    Assert ($copyFailed -and $script:game -eq 6000 -and -not $script:paused -and -not (Test-Path $profile.sharedHold)) 'Copy failure must still restart the game and restore the writers'
    Assert ($script:calls -join ',' -ceq 'pause,result:original-request,result:original-request,stop-game,start-game,resume') 'Ordered handoff changed'

    Reset-Case
    $script:recover = $false
    $restartFailed = $false
    try { Backup-Server $profile } catch { $restartFailed = $_ -match 'fixture restart failure' }
    Assert ($restartFailed -and $script:paused -and (Test-Path $profile.sharedHold) -and ('resume' -cnotin $script:calls)) 'Failed restart must preserve the hold'
    Assert ((Read-HostedBackupJson $intentFile).phase -ceq 'game_restart_failed') 'Restart failure must remain durable'

    Reset-Case
    $held = Stop-HostedBackupWork $profile $script:game
    $script:game = 6000
    $script:worldOnline = $false
    $reattachFailed = $false
    try { Resume-HostedBackup $held $true } catch { $reattachFailed = $_ -match 'recovery not verified' }
    Assert ($reattachFailed -and $script:paused -and ('resume' -cnotin $script:calls)) 'A loading Cortico world must keep its loop paused'

    Reset-Case
    $script:losePauseAck = $true
    $ambiguous = $false
    try { & $entries['ScheduledBackup'] } catch { $ambiguous = $_ -match 'fixture pause response lost' }
    $prior = Read-HostedBackupJson $intentFile
    Assert ($ambiguous -and $prior.phase -ceq 'pause_acknowledgement_unknown' -and $prior.controllerPid -eq 5006 -and
        $prior.wasPaused -eq $false -and $script:paused -and ('resume' -cnotin $script:calls)) 'Lost pause response must retain the bound intent'
    $saved = Get-Content -LiteralPath $intentFile -Raw
    $refused = $false
    try { & $entries['ScheduledBackup'] } catch { $refused = $_ -match 'prior hosted backup requires reconciliation' }
    Assert ($refused -and ($script:calls -join ',') -ceq 'pause' -and (Get-Content -LiteralPath $intentFile -Raw) -ceq $saved) 'Duplicate must keep the unresolved intent intact'

    Reset-Case
    $interrupted = Stop-HostedBackupWork $profile $script:game
    $refused = $false
    try { & $entries['ScheduledBackup'] } catch { $refused = $_ -match 'prior hosted backup requires reconciliation' }
    Assert ($refused -and (Read-HostedBackupJson $intentFile).phase -ceq 'writers_drained' -and
        [IO.File]::ReadAllText($profile.sharedHold) -ceq $interrupted.Operation -and
        ('stop-game' -cnotin $script:calls)) 'Interruption must preserve the intent and prevent a different backup'

    Reset-Case
    $script:game = 0
    $ownLock = [IO.File]::Open($flowFile,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::ReadWrite)
    try {
        $ownLock.Lock(0,1)
        $copyReached = $false
        try { & $entries['Backup'] } catch { $copyReached = $_ -match 'fixture backup copy failure' }
        Assert ($copyReached -and $script:calls.Count -eq 0) 'Coordinated stopped Backup must reach copying with an existing flow lock'
        $blocked = $false
        try { & $entries['ScheduledBackup'] } catch { $blocked = $_.Exception -is [Management.Automation.MethodInvocationException] }
        Assert ($blocked -and $script:calls.Count -eq 0 -and -not (Test-Path $intentFile)) 'ScheduledBackup must honor the existing flow lock'
    } finally { $ownLock.Dispose() }

    Reset-Case
    $script:controllerOnline = $false
    $offline = $false
    try { & $entries['ScheduledBackup'] } catch { $offline = $_ -match 'Configured Cortico is offline' }
    Assert ($offline -and $script:calls.Count -eq 0 -and -not (Test-Path $intentFile)) 'An offline controller must be diagnosed without revoking operator stops'

    Reset-Case
    $script:hasProfile = $false
    $script:RequireHostedBackupProfile = $true
    $missing = $false
    try { & $entries['ScheduledBackup'] } catch { $missing = $_ -match 'requires its configured hosted backup profile' }
    Assert ($missing -and $script:calls.Count -eq 0 -and -not (Test-Path $intentFile)) 'A configured host missing its profile must refuse the scheduled backup'

    Reset-Case
    $script:challengeBefore = $true
    & $entries['ScheduledBackup']
    Assert ($script:calls.Count -eq 0 -and -not (Test-Path $intentFile)) 'A running challenge must block an ordinary hosted backup before pause'

    Reset-Case
    $script:challengeAfterDrain = $true
    & $entries['ScheduledBackup']
    Assert (($script:calls -join ',') -ceq 'pause,result:original-request,resume' -and -not $script:paused -and
        (Read-HostedBackupJson $intentFile).phase -ceq 'aborted') 'A challenge starting during drain must release the original writer and avoid game shutdown'
    $deadWrapper, $deadWorker = 2147483011, 2147483012
    $drain = @{Profile=$profile;Body=$role;SharedWrapper=$deadWrapper;SharedService=$deadWorker}
    $script:drainedSupervisor = @{
        time=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds();maintenance=$true
        children=@{npc=@{pid=$deadWrapper;running=$false}}
    }
    $kiritoRow = @{id='kirito';bodyId=$role;running=$false;cleanupComplete=$true;unknownRequests=0
        health=@{connected=$false;lifecycle='destroyed'}}
    $maidRow = @{id='maid';running=$false;cleanupComplete=$true;unknownRequests=0
        health=@{connected=$false;lifecycle='destroyed'}}
    $script:drainedShared = @{pid=$deadWorker;pausing=$true;shutdownComplete=$true;roles=@($kiritoRow,$maidRow)}
    Assert (& $readDrainedShared $drain -Drained) 'Verified local teardown of every original body should allow the drain'
    $script:drainedShared.Remove('shutdownComplete')
    Assert (-not (& $readDrainedShared $drain -Drained)) 'A dying service without a final marker must not allow a backup'
    $script:drainedShared.shutdownComplete = 'true'
    Assert (-not (& $readDrainedShared $drain -Drained)) 'A malformed marker must not allow a backup'
    $script:drainedShared.shutdownComplete = $true
    $maidRow.cleanupComplete = $false
    $maidRow.health.lifecycle = 'error'
    Assert (-not (& $readDrainedShared $drain -Drained)) 'A body retaining its lease blocks backup even when its queue is empty'
    $maidRow.cleanupComplete = $true
    $maidRow.health.lifecycle = 'destroyed'
    $maidRow.unknownRequests = 1
    Assert (-not (& $readDrainedShared $drain -Drained)) 'A closed body with a nonterminal original request still blocks backup'
    Write-Output 'Hosted backup lifecycle and five final snapshot checks passed'
} finally {
    [IO.File]::Delete($profile.sharedHold)
    [IO.File]::Delete($pausedFile)
    [IO.File]::Delete($intentFile)
    [IO.File]::Delete($flowFile)
    [IO.Directory]::Delete($work)
}
