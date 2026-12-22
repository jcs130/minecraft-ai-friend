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

$tempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$root = Join-Path $tempBase ("rd-svc-test-" + [guid]::NewGuid().ToString('N'))
try {
    $serverDir = Join-Path $root 'server'
    $privateDir = Join-Path $root 'private/resident-dialogue'
    $runtimeBin = Join-Path $root 'runtime/fixture/venv/Scripts'
    $runtimeSrc = Join-Path $root 'runtime/fixture/src'
    foreach ($dir in @($serverDir, $privateDir, $runtimeBin, $runtimeSrc)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }

    # 2. Real (unmocked) exit-code mapping test for Get-ResidentDialogueHealthStatus & Test-ResidentDialogueHealth
    $exit0 = Join-Path $root 'exit0.cmd'
    $exit2 = Join-Path $root 'exit2.cmd'
    $exit1 = Join-Path $root 'exit1.cmd'
    Set-Content -LiteralPath $exit0 -Value '@exit /b 0' -Encoding Ascii
    Set-Content -LiteralPath $exit2 -Value '@exit /b 2' -Encoding Ascii
    Set-Content -LiteralPath $exit1 -Value '@exit /b 1' -Encoding Ascii

    Assert-Check ((Get-ResidentDialogueHealthStatus $exit0 @('--fixture')) -eq 'healthy') 'Exit code 0 must map to healthy'
    Assert-Check (Test-ResidentDialogueHealth $exit0 @('--fixture')) 'Test-ResidentDialogueHealth must return $true for exit code 0'
    Assert-Check ((Get-ResidentDialogueHealthStatus $exit2 @('--fixture')) -eq 'stale') 'Exit code 2 must map to stale'
    Assert-Check (-not (Test-ResidentDialogueHealth $exit2 @('--fixture'))) 'Test-ResidentDialogueHealth must return $false for exit code 2'
    Assert-Check ((Get-ResidentDialogueHealthStatus $exit1 @('--fixture')) -eq 'unhealthy') 'Exit code 1 must map to unhealthy'
    Assert-Check (-not (Test-ResidentDialogueHealth $exit1 @('--fixture'))) 'Test-ResidentDialogueHealth must return $false for exit code 1'

    # 3. Ensure-ResidentDialogue port-occupation handling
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

    Write-Output 'PASS: resident-dialogue-service.test.ps1 (syntax + real exit-code mapping + healthy/stale/unverified cases)'
} finally {
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
}
