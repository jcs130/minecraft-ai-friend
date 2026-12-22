$ErrorActionPreference = 'Stop'

$opsDir = Split-Path -Parent $PSScriptRoot
$serviceScript = Join-Path $opsDir 'resident-dialogue-service.ps1'
$manageScript = Join-Path $opsDir 'manage-server.ps1'

function Assert-Check([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw "ASSERTION FAILED: $Message" }
}

# 1. Syntax check on both PowerShell scripts
foreach ($scriptPath in @($serviceScript, $manageScript)) {
    $tokens = $null
    $errors = $null
    $null = [System.Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$errors)
    Assert-Check ($errors.Count -eq 0) "PowerShell syntax check failed for $scriptPath ($($errors -join '; '))"
}

. $serviceScript

$root = Join-Path ([IO.Path]::GetTempPath()) ("rd-svc-test-" + [guid]::NewGuid().ToString('N'))
try {
    $serverDir = Join-Path $root 'server'
    $privateDir = Join-Path $root 'private/resident-dialogue'
    $runtimeBin = Join-Path $root 'runtime/fixture/venv/Scripts'
    $runtimeSrc = Join-Path $root 'runtime/fixture/src'
    foreach ($dir in @($serverDir, $privateDir, $runtimeBin, $runtimeSrc)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    $fakePython = Join-Path $runtimeBin 'python.exe'
    Set-Content -LiteralPath $fakePython -Value '' -Encoding Ascii
    @{ port = 19122 } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $privateDir 'config.json') -Encoding UTF8
    @{ python = $fakePython; source = $runtimeSrc } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $privateDir 'launcher.json') -Encoding UTF8

    $script:mockHealthState = 'healthy'
    $script:mockListeners = @()
    function Get-ResidentDialogueHealthStatus([string]$python, [string[]]$arguments) {
        return $script:mockHealthState
    }
    function Get-NetTCPConnection {
        param([string]$State, [int]$LocalPort, [string]$ErrorAction)
        return $script:mockListeners
    }

    # Case A: healthy process -> returns without error
    $script:mockHealthState = 'healthy'
    $script:mockListeners = @([pscustomobject]@{ OwningProcess = 4242 })
    Ensure-ResidentDialogue -ServerDirectory $serverDir

    # Case B: stale verified resident_dialogue (exit code 2) -> clear stale drift message with PID
    $script:mockHealthState = 'stale'
    $script:mockListeners = @([pscustomobject]@{ OwningProcess = 4243 })
    $caught = $null
    try { Ensure-ResidentDialogue -ServerDirectory $serverDir } catch { $caught = $_.Exception.Message }
    Assert-Check ($null -ne $caught -and $caught -match 'stale resident_dialogue process' -and $caught -match 'PID=4243') "Expected stale resident_dialogue error with PID, got: $caught"

    # Case C: truly unverified process (exit code 1) -> unverified process message with PID
    $script:mockHealthState = 'unhealthy'
    $script:mockListeners = @([pscustomobject]@{ OwningProcess = 5555 })
    $caught = $null
    try { Ensure-ResidentDialogue -ServerDirectory $serverDir } catch { $caught = $_.Exception.Message }
    Assert-Check ($null -ne $caught -and $caught -match 'occupied by an unverified process' -and $caught -match 'PID=5555') "Expected unverified process error with PID, got: $caught"

    Write-Output 'PASS: resident-dialogue-service.test.ps1 (syntax + healthy/stale/unverified cases)'
} finally {
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
}
