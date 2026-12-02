$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../hosted-backup.ps1')
$managerAst = [System.Management.Automation.Language.Parser]::ParseFile(
    (Join-Path $PSScriptRoot '../manage-server.ps1'), [ref]$null, [ref]$null)
$backup = $managerAst.Find({
    param($Node)
    $Node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $Node.Name -eq 'Backup-Server'
}, $false)
. ([scriptblock]::Create($backup.Extent.Text))

$work = Join-Path $env:TEMP ('hosted-backup-test-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -Path $work -ItemType Directory
$opsDir = $serverDir = $backupRoot = $work
foreach ($var in @('pausedFile','pendingRuntimeRelocation','pendingAgentFriendDeploy','pendingEyeMirrorDeploy',
        'pendingGeyserDeploy','pendingContentDeploy','pendingPaperCoreUpgrade','pendingServerSettings')) {
    Set-Variable -Name $var -Value (Join-Path $work $var)
}
$role = 'e08d2663-f76f-4c39-8b02-c02e87a29db3'
$profile = @{controllerPort=17788; seat='fixture-seat'; supervisor='fixture-supervisor'; sharedHealth='fixture-shared'; sharedHold=(Join-Path $work 'hold')}
function Assert($Condition, $Message) { if (-not $Condition) { throw $Message } }
function Reset-Case {
    [IO.File]::Delete($profile.sharedHold)
    [IO.File]::Delete($pausedFile)
    $script:paused = $false
    $script:game = 5000
    $script:recover = $true
    $script:readState = 'blocked'
    $script:workPending = $false
    $script:worldOnline = $true
    $script:calls = [Collections.Generic.List[string]]::new()
}
function Read-HostedBackupJson($Path) {
    switch ($Path) {
        'fixture-seat' { @{bodyId=$role} }
        'fixture-supervisor' { @{children=@{npc=@{pid=5004}}} }
        'fixture-shared' { @{pid=5005} }
    }
}
function Get-HostedBackupListener($Port) { if ($Port -eq 25565) { $script:game } else { 5006 } }
function Get-HostedBackupShared($State, [switch]$Drained) { $true }
function Test-HostedBackupWorld($State) { $script:worldOnline }
function Wait-HostedBackup([scriptblock]$Check, [int]$Seconds) { & $Check }
function Get-HostedBackupLoop($State, $Operation) {
    if ($Operation -in @('pause','resume')) {
        $script:calls.Add($Operation)
        $script:paused = $Operation -eq 'pause'
    }
    @{paused=$script:paused;phase=@{state='idle'}}
}
function Read-HostedBackupNative($State, [switch]$Drain) {
    $value = @{roleUuid=$role;ready=$true;fenced=$true;mode='harness';epoch=2;workPending=$script:workPending}
    if ($Drain) {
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
    Assert ($held.OwnsHold -and $script:paused) 'Original loop and shared work must be paused'
    Assert ($script:calls -join ',' -ceq 'pause,result:original-request') 'Drain must read the existing ID exactly'
    $script:game = 6000
    Resume-HostedBackup $held $true
    Assert (-not $held.OwnsHold -and -not $script:paused) 'Verified game recovery must release the owned hold and resume'

    Reset-Case
    $script:paused = $true
    $held = Stop-HostedBackupWork $profile $script:game
    Resume-HostedBackup $held $true
    Assert ($script:paused -and ('resume' -cnotin $script:calls)) 'An existing operator pause must stay set'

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
    Assert ($script:calls -join ',' -ceq 'pause,result:original-request,stop-game,start-game,resume') 'Ordered handoff changed'

    Reset-Case
    $script:recover = $false
    $restartFailed = $false
    try { Backup-Server $profile } catch { $restartFailed = $_ -match 'fixture restart failure' }
    Assert ($restartFailed -and $script:paused -and (Test-Path $profile.sharedHold) -and ('resume' -cnotin $script:calls)) 'Failed restart must preserve the hold'

    Reset-Case
    $held = Stop-HostedBackupWork $profile $script:game
    $script:game = 6000
    $script:worldOnline = $false
    $reattachFailed = $false
    try { Resume-HostedBackup $held $true } catch { $reattachFailed = $_ -match 'recovery not verified' }
    Assert ($reattachFailed -and $script:paused -and ('resume' -cnotin $script:calls)) 'A loading Cortico world must keep its loop paused'
    Write-Output 'Hosted backup: seven lifecycle cases passed'
} finally {
    [IO.File]::Delete($profile.sharedHold)
    [IO.File]::Delete($pausedFile)
    [IO.Directory]::Delete($work)
}
