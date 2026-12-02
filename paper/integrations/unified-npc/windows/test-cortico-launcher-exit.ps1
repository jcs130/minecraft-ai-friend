$ErrorActionPreference = 'Stop'

$node = (Get-Command node -ErrorAction Stop).Source
$patch = Join-Path $PSScriptRoot 'Run-Kirito-exit-status.patch'
$work = Join-Path ([IO.Path]::GetTempPath()) ('cortico-launcher-exit-' + [guid]::NewGuid().ToString('N'))
$fixture = Join-Path $work 'Run-Kirito.ps1'
$null = [IO.Directory]::CreateDirectory($work)

function Assert-ExitError([scriptblock]$Action, [string]$Expected) {
    $actual = try { $null = & $Action; $null } catch { $_.Exception.Message }
    if ($actual -cne $Expected) { throw "Unexpected exit result: $actual" }
}

try {
    $source = @'
param([string]$Node, [int]$Code, [int]$WaitBeforeJoin = 0, [switch]$Unknown)
$ErrorActionPreference = 'Stop'
function Report([string]$Phase) { $Phase }
try {
    $params = @{
        FilePath = $Node
        ArgumentList = @('-e', "setTimeout(()=>process.exit($Code),350)")
        WindowStyle = 'Hidden'
        PassThru = $true
        RedirectStandardOutput = Join-Path $PSScriptRoot 'stdout.txt'
        RedirectStandardError = Join-Path $PSScriptRoot 'stderr.txt'
    }
    $process = Start-Process @params
    [Environment]::SetEnvironmentVariable('CORTICO_KIRITO_TOKENPLAN',$null,'Process')
    if ($WaitBeforeJoin) { Start-Sleep -Milliseconds $WaitBeforeJoin }
    $process.Refresh()
    $null = $process.HasExited
    if (-not $process.WaitForExit(5000)) { throw 'Synthetic child did not finish' }
    if ($Unknown) {
        $process = [pscustomobject]@{ExitCode=$null}
    }
    if ($process.ExitCode -ne 0) { throw 'Official Cortico exited with an error' }
    Report 'stopped'
} catch {
    throw
}
'@
    [IO.File]::WriteAllText($fixture, ($source -replace "`r`n", "`n") + "`n")
    Assert-ExitError { & $fixture -Node $node -Code 0 } 'Official Cortico exited with an error'

    git -C $work -c core.autocrlf=false apply --check $patch
    if ($LASTEXITCODE -ne 0) { throw 'Reviewed patch does not match the launcher fixture.' }
    git -C $work -c core.autocrlf=false apply $patch
    if ($LASTEXITCODE -ne 0) { throw 'Could not apply reviewed patch to the launcher fixture.' }

    if ((& $fixture -Node $node -Code 0) -cne 'stopped') { throw 'Confirmed exit 0 was not accepted.' }
    if ((& $fixture -Node $node -Code 0 -WaitBeforeJoin 800) -cne 'stopped') { throw 'Exit 0 before join was not accepted.' }
    Assert-ExitError { & $fixture -Node $node -Code 7 } 'Official Cortico exited with code 7'
    Assert-ExitError { & $fixture -Node $node -Code 0 -Unknown } 'Official Cortico exit status could not be verified'
    'Cortico launcher exit status: one old failure and four candidate cases passed.'
} finally {
    foreach ($name in 'Run-Kirito.ps1', 'stdout.txt', 'stderr.txt') { [IO.File]::Delete((Join-Path $work $name)) }
    [IO.Directory]::Delete($work)
}
