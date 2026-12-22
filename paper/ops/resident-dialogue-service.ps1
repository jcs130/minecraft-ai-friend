function Ensure-ResidentDialogue {
    param([Parameter(Mandatory)][string]$ServerDirectory)

    $root = Split-Path -Parent $ServerDirectory
    $private = Join-Path $root 'private/resident-dialogue'
    $config = Join-Path $private 'config.json'
    if (-not (Test-Path -LiteralPath $config -PathType Leaf)) { return }

    $launcher = Join-Path $private 'launcher.json'
    $settings = Get-Content -LiteralPath $launcher -Raw -Encoding UTF8 | ConvertFrom-Json
    $python = Get-Item -LiteralPath $settings.python
    $source = Get-Item -LiteralPath $settings.source
    $runtime = [IO.Path]::GetFullPath((Join-Path $root 'runtime')) + [IO.Path]::DirectorySeparatorChar
    foreach ($entry in @($python, $source)) {
        if (-not $entry.FullName.StartsWith($runtime, [StringComparison]::OrdinalIgnoreCase) -or
            $entry.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
            throw 'Resident launcher paths must be installed under the runtime directory'
        }
    }
    if ($python.PSIsContainer -or $python.Name -ine 'python.exe' -or -not $source.PSIsContainer) {
        throw 'Resident Python or source location is invalid'
    }
    $port = (Get-Content -LiteralPath $config -Raw -Encoding UTF8 | ConvertFrom-Json).port
    if ($port -ne 19122) { throw 'Unexpected resident dialogue port' }

    $arguments = @('-B','-X','utf8','-m','agent_mc_harness.resident_dialogue','--config',$config)
    $previousPath = [Environment]::GetEnvironmentVariable('PYTHONPATH','Process')
    try {
        [Environment]::SetEnvironmentVariable('PYTHONPATH',$source.FullName,'Process')
        $healthState = Get-ResidentDialogueHealthStatus $python.FullName $arguments
        if ($healthState -eq 'healthy') { return }
        $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
        if ($listeners.Count -gt 0) {
            $ownerPids = ($listeners | Select-Object -ExpandProperty OwningProcess -Unique) -join ','
            if ($healthState -eq 'stale') {
                throw "Resident dialogue port $port is occupied by a stale resident_dialogue process (PID=$ownerPids; config, model, or rosterRevision drifted); stop and restart resident dialogue during maintenance"
            }
            throw "Resident dialogue port is occupied by an unverified process (PID=$ownerPids)"
        }
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmssfff'
        $parameters = @{
            FilePath = $python.FullName
            ArgumentList = $arguments
            WorkingDirectory = $private
            WindowStyle = 'Hidden'
            RedirectStandardOutput = Join-Path $private "launch-$stamp.out.log"
            RedirectStandardError = Join-Path $private "launch-$stamp.err.log"
            PassThru = $true
        }
        $process = Start-IndependentProcess @parameters
        $deadline = (Get-Date).AddSeconds(15)
        do {
            if (Test-ResidentDialogueHealth $python.FullName $arguments) { return }
            $process.Refresh()
            if ($process.HasExited) { throw 'Resident dialogue exited during startup' }
            Start-Sleep -Milliseconds 400
        } while ((Get-Date) -lt $deadline)
        throw 'Resident dialogue startup timed out'
    } finally {
        [Environment]::SetEnvironmentVariable('PYTHONPATH',$previousPath,'Process')
    }
}

function Get-ResidentDialogueHealthStatus([string]$python,[string[]]$arguments) {
    $ErrorActionPreference = 'Continue'
    $null = & $python @arguments --check 2>&1
    if ($LASTEXITCODE -eq 0) { return 'healthy' }
    if ($LASTEXITCODE -eq 2) { return 'stale' }
    return 'unhealthy'
}

function Test-ResidentDialogueHealth([string]$python,[string[]]$arguments) {
    return ((Get-ResidentDialogueHealthStatus $python $arguments) -eq 'healthy')
}
