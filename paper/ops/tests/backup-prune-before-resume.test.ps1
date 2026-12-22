param([string]$Source = (Join-Path $PSScriptRoot '../manage-server.ps1'))

$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($Source, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'Invalid maintenance script' }
$backup = $ast.Find({
    param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Backup-Server'
}, $true)
if (-not $backup) { throw 'Backup-Server is absent' }
$cold = $backup.Body.EndBlock.Statements | Where-Object {
    $_ -is [Management.Automation.Language.TryStatementAst] -and $_.Body.Extent.Text.Contains('Backup complete:')
}
$commands = @($backup.FindAll({param($n) $n -is [Management.Automation.Language.CommandAst] -and
    $n.GetCommandName() -match '^Prune(?:Release)?Snapshots$'}, $true))
$marker = @($cold.Body.Statements | Where-Object { $_.Extent.Text -like "New-Item *'.complete'*" })
$pruning = @($cold.Body.Statements | Select-Object -Last 2)
if (-not $cold.Finally -or $commands.Count -ne 2 -or $marker.Count -ne 1 -or
    $commands[0].Extent.StartOffset -lt $marker[0].Extent.EndOffset -or
    $commands[1].Extent.EndOffset -gt $cold.Body.Extent.EndOffset) {
    throw 'Both retention calls must follow the complete marker inside the cold try'
}

# Simulate only the cold copy while running the real cleanup and recovery statements.
$tail = [scriptblock]::Create('try { if ($copyFails) { throw "copy failed" }; ' +
    (($pruning | ForEach-Object Extent | ForEach-Object Text) -join [Environment]::NewLine) +
    ' } finally ' + $cold.Finally.Extent.Text)
function Start-Server {
    $events.Add('start')
    if ($startFails) { throw 'start failed' }
}
function Remove-Item { param($LiteralPath, [switch]$Force, $ErrorAction) $events.Add('unpause') }
function PruneReleaseSnapshots { $events.Add('release'); if ($case.fault) { throw 'release failure' } }
function PruneSnapshots { $events.Add('daily'); if ($case.fault) { throw 'daily failure' } }
function Log($message) { if ($message -like 'WARN*') { $events.Add('warn') } }

foreach ($case in @(
    @{ running = $true; copy = $false; start = $false; expected = 'daily,release,start,unpause'; failure = '' }
    @{ running = $true; fault = $true; expected = 'daily,warn,release,warn,start,unpause'; failure = '' }
    @{ running = $true; copy = $true;  start = $false; expected = 'start,unpause'; failure = 'copy failed' }
    @{ running = $true; copy = $false; start = $true;  expected = 'daily,release,start'; failure = 'start failed' }
    @{ running = $false; copy = $false; start = $false; expected = 'daily,release,unpause'; failure = '' }
)) {
    $events = [Collections.Generic.List[string]]::new()
    $wasRunning = $case.running
    $wasPaused = $false
    $startedAgain = $false
    $copyFails = $case.copy
    $startFails = $case.start
    $opsDir = Join-Path ([IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')) ([guid]::NewGuid().ToString('N'))
    $pausedFile = Join-Path $opsDir 'auto-start.paused'
    $backupRoot = Join-Path $opsDir 'mock-backups'
    $errorText = ''
    try { & $tail } catch { $errorText = $_.Exception.Message }
    if (($events -join ',') -cne $case.expected -or $errorText -cne $case.failure) {
        throw "Unexpected backup order $($events -join ',') / $errorText"
    }
}
'Retention precedes restart (5 isolated lifecycle cases passed)'
