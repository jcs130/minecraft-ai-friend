param(
    [ValidateSet('Start', 'Stop', 'Restart', 'Status', 'Watchdog', 'Backup', 'ScheduledBackup', 'VerifyBackup', 'Mirror')]
    [string]$Action = 'Status',
    [switch]$RequireHostedBackupProfile
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
$serverDir = 'E:\MC\server'
$opsDir = 'E:\MC\ops'
$backupRoot = 'F:\MC-backups\scheduled'
$java = 'E:\MC\jdk\jdk-21.0.12.1+1\bin\java.exe'
$node = 'C:\Users\lzl19\AppData\Local\hermes\node\node.exe'
$lanHost = '192.168.3.163'
$gatewayScript = Join-Path $opsDir 'agent-lan-gateway.mjs'
$gatewayControlScript = Join-Path $opsDir 'agent-lan-gateway-control.mjs'
$gatewayReloadFile = Join-Path $opsDir 'agent-lan-gateway.reload.requested'
$goddessScript = Join-Path $opsDir 'goddess-bridge.mjs'
$goddessControlScript = Join-Path $opsDir 'goddess-bridge-control.mjs'
$spectateWatcherScript = Join-Path $opsDir 'spectate-watcher.mjs'
$agentEyeWatcherScript = Join-Path $opsDir 'agent-eye-watcher.mjs'
$pausedFile = Join-Path $opsDir 'auto-start.paused'
$repairFile = Join-Path $opsDir 'repair-no-rcon.requested'
$lockFile = Join-Path $opsDir 'manage-server.lock'
$eventLog = Join-Path $opsDir 'manage-server.log'
$bedrockHealthFile = Join-Path $opsDir 'bedrock-health.json'
$pendingAgentFriendDeploy = Join-Path $opsDir 'agentfriend-deploy.pending.json'
$pendingEyeMirrorDeploy = Join-Path $opsDir 'cortieye-deploy.pending.json'
$pendingGeyserDeploy = Join-Path $opsDir 'geyser-deploy.pending.json'
$pendingServerSettings = Join-Path $opsDir 'server-settings.pending.json'
$jvmDiagnosticRequest = Join-Path $opsDir 'jvm-diagnostics.requested'
$auraCachePatchRequest = Join-Path $opsDir 'auraskills-cache-fix.requested.json'
$auraCachePatchJar = Join-Path $opsDir 'instrumentation\auraskills-cache-patch.jar'
$pendingContentDeploy = Join-Path $opsDir 'content-plugins.pending.json'
$pendingPaperCoreUpgrade = Join-Path $opsDir 'paper-core-upgrade.pending.json'
$pendingRuntimeRelocation = Join-Path $opsDir 'runtime-relocation.pending.json'
. (Join-Path $PSScriptRoot 'independent-process.ps1')
. (Join-Path $PSScriptRoot 'resident-dialogue-service.ps1')
. (Join-Path $PSScriptRoot 'content-deploy.ps1')
. (Join-Path $PSScriptRoot 'paper-core-upgrade.ps1')
. (Join-Path $PSScriptRoot 'ysm-services.ps1')
. (Join-Path $PSScriptRoot 'agent-client-identity.ps1')
. (Join-Path $PSScriptRoot 'runtime-relocation.ps1')
. (Join-Path $PSScriptRoot 'hosted-backup.ps1')

function Log([string]$message) {
    $label = if ($Action -eq 'ScheduledBackup') { 'Backup' } else { $Action }
    $line = '{0} [{1}] {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $label, $message
    Add-Content -LiteralPath $eventLog -Value $line -Encoding UTF8
    Write-Host $line
}

function Listener {
    @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 25565 -State Listen -ErrorAction SilentlyContinue)
}

function GatewayListener {
    @(Get-NetTCPConnection -LocalAddress $lanHost -LocalPort 25565 -State Listen -ErrorAction SilentlyContinue)
}

function GoddessProcess {
    $listeners = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 25576 -State Listen -ErrorAction SilentlyContinue)
    if ($listeners.Count -eq 0) { return @() }
    if ($listeners.Count -ne 1) { throw 'Multiple Goddess control listeners.' }
    $reply = & $node $goddessControlScript status 2>&1
    if ($LASTEXITCODE -ne 0 -or ($reply -join "`n") -notmatch '^GODDESS-BRIDGE-V1 \d+$') {
        throw 'Port 127.0.0.1:25576 belongs to an unexpected or unhealthy process.'
    }
    if ([int]$Matches[0].Split(' ')[1] -ne $listeners[0].OwningProcess) {
        throw 'Goddess control PID does not own its listener.'
    }
    return $listeners
}

function SpectateWatcherProcess {
    @(Get-CimInstance Win32_Process -Filter "name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -eq $node -and $_.CommandLine -like "*$spectateWatcherScript*" })
}

function Start-SpectateWatcher {
    $existing = @(SpectateWatcherProcess)
    if ($existing.Count -gt 1) { throw 'Multiple spectate watcher processes; manual inspection required.' }
    if ($existing.Count -eq 1) { return }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $stdout = Join-Path $opsDir "spectate-watcher-$stamp.log"
    $stderr = Join-Path $opsDir "spectate-watcher-$stamp.error.log"
    $proc = Start-IndependentProcess -FilePath $node -ArgumentList $spectateWatcherScript -WorkingDirectory $opsDir `
        -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
    Start-Sleep -Seconds 2
    $proc.Refresh()
    if ($proc.HasExited) { throw "Spectate watcher exited; inspect $stderr" }
    Log "Spectate watcher running PID=$($proc.Id), log=$stdout"
}

function Stop-SpectateWatcher {
    $existing = @(SpectateWatcherProcess)
    if ($existing.Count -gt 1) { throw 'Multiple spectate watcher processes; manual inspection required.' }
    if ($existing.Count -eq 0) { return }
    Stop-Process -Id $existing[0].ProcessId -ErrorAction Stop
    Start-Sleep -Milliseconds 700
    Log 'Spectate watcher stopped'
}

function Test-AgentEyeWatcherCommandLine([string]$line) {
    # Match Node's main module, not another program mentioning the watcher.
    $exe = [regex]::Escape($node)
    $main = [regex]::Escape($agentEyeWatcherScript)
    return $line -match ('^\s*(?:"' + $exe + '"|' + $exe + ')\s+(?:"' + $main + '"|' + $main + ')(?:\s|$)')
}

function AgentEyeWatcherProcess {
    @(Get-CimInstance Win32_Process -Filter "name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -eq $node -and (Test-AgentEyeWatcherCommandLine $_.CommandLine) } |
        Sort-Object ProcessId -Unique)
}

function Start-AgentEyeWatcher {
    $existing = @(AgentEyeWatcherProcess)
    if ($existing.Count -gt 1) {
        # Called under the existing maintenance lock. Keep the newest verified
        # watcher and remove only duplicate instances of this exact main module.
        $keep = $existing | Sort-Object CreationDate,ProcessId -Descending | Select-Object -First 1
        foreach ($duplicate in @($existing | Where-Object { $_.ProcessId -ne $keep.ProcessId })) {
            $fresh = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $duplicate.ProcessId) -ErrorAction Stop
            if ($fresh.CreationDate -ne $duplicate.CreationDate -or $fresh.ExecutablePath -ne $node -or
                -not (Test-AgentEyeWatcherCommandLine $fresh.CommandLine)) { throw 'Watcher identity changed; duplicate recovery refused.' }
            Stop-Process -Id $fresh.ProcessId -Confirm:$false -ErrorAction Stop
            Log ("Stopped duplicate Agent Eye watcher PID=" + $fresh.ProcessId + "; kept PID=" + $keep.ProcessId)
        }
        Start-Sleep -Milliseconds 500
        $existing = @(AgentEyeWatcherProcess)
        if ($existing.Count -ne 1 -or $existing[0].ProcessId -ne $keep.ProcessId) { throw 'Watcher recovery did not leave one verified instance.' }
    }
    if ($existing.Count -eq 1) { return }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $stdout = Join-Path $opsDir "agent-eye-watcher-$stamp.stdout.log"
    $stderr = Join-Path $opsDir "agent-eye-watcher-$stamp.error.log"
    $proc = Start-IndependentProcess -FilePath $node -ArgumentList $agentEyeWatcherScript -WorkingDirectory $opsDir `
        -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
    Start-Sleep -Seconds 2
    $proc.Refresh()
    if ($proc.HasExited) { throw "Agent Eye watcher exited; inspect $stderr" }
    Log "Agent Eye watcher running PID=$($proc.Id), log=$stdout"
}

function Stop-AgentEyeWatcher {
    $existing = @(AgentEyeWatcherProcess)
    if ($existing.Count -gt 1) { throw 'Multiple Agent Eye watcher processes; manual inspection required.' }
    if ($existing.Count -eq 0) { return }
    Stop-Process -Id $existing[0].ProcessId -ErrorAction Stop
    Start-Sleep -Milliseconds 700
    Log 'Agent Eye watcher stopped'
}

function Start-Goddess {
    $existing = @(GoddessProcess)
    if ($existing.Count -eq 1) { return }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $stdout = Join-Path $opsDir "goddess-bridge-$stamp.log"
    $stderr = Join-Path $opsDir "goddess-bridge-$stamp.error.log"
    $previousGamePort = $env:GODDESS_GAME_PORT
    $previousAuth = $env:GODDESS_AUTH_REQUIRED
    $previousPassword = $env:MC_LOGIN_PASSWORD
    try {
        $ysm = Ysm-Config
        if ($ysm -and $ysm.enabled) { $env:GODDESS_GAME_PORT = [string]$ysm.proxy.port }
        if (Test-Path -LiteralPath (Join-Path $opsDir 'agent-auth.json')) {
            $credential = [IO.File]::ReadAllText((Join-Path $opsDir 'auth-credentials/Goddess.env')).Trim()
            if ($credential -notmatch '^MC_LOGIN_PASSWORD=([^\s]{16,72})$') { throw 'Goddess authentication credential is missing or invalid' }
            $env:MC_LOGIN_PASSWORD = $Matches[1]
            $env:GODDESS_AUTH_REQUIRED = '1'
        }
        $proc = Start-IndependentProcess -FilePath $node -ArgumentList $goddessScript -WorkingDirectory $opsDir `
            -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
    } finally {
        $env:GODDESS_GAME_PORT = $previousGamePort
        $env:GODDESS_AUTH_REQUIRED = $previousAuth
        $env:MC_LOGIN_PASSWORD = $previousPassword
    }
    $deadline = (Get-Date).AddSeconds(10)
    while ((Get-Date) -lt $deadline) {
        $proc.Refresh()
        if ($proc.HasExited) { throw "Goddess bridge exited; inspect $stdout and $stderr" }
        if (GoddessProcess) { Log "Goddess bridge running PID=$($proc.Id), log=$stdout"; return }
        Start-Sleep -Milliseconds 200
    }
    throw "Goddess control listener did not start; inspect $stdout and $stderr"
}

function Stop-Goddess {
    $existing = @(GoddessProcess)
    if ($existing.Count -eq 0) { return }
    $reply = & $node $goddessControlScript stop 2>&1
    if ($LASTEXITCODE -ne 0 -or ($reply -join "`n") -notmatch '^STOPPING$') {
        throw "Goddess bridge cooperative stop failed: $($reply -join ' ')"
    }
    $deadline = (Get-Date).AddSeconds(10)
    while (GoddessProcess) {
        if ((Get-Date) -gt $deadline) { throw 'Goddess control listener did not stop.' }
        Start-Sleep -Milliseconds 200
    }
    Log 'Goddess bridge stopped'
}

function Assert-GatewayProcess([int]$processId) {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$processId" -ErrorAction Stop
    if (-not $process -or $process.Name -ne 'node.exe') {
        throw "Port ${lanHost}:25565 belongs to an unexpected process (PID $processId)."
    }
    if ($process.ExecutablePath -and $process.CommandLine) {
        if ($process.ExecutablePath -eq $node -and $process.CommandLine -like "*$gatewayScript*") { return }
        throw "Port ${lanHost}:25565 belongs to an unexpected process (PID $processId)."
    }
    # Windows may redact Session 0 process paths from the interactive token.
    # The loopback-only control listener must be owned by the very same PID.
    $control = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 25577 -State Listen -ErrorAction SilentlyContinue)
    if ($control.Count -ne 1 -or [int]$control[0].OwningProcess -ne $processId) {
        throw "Gateway identity control listener does not match PID $processId."
    }
    $reply = & $node $gatewayControlScript status 2>&1
    if ($LASTEXITCODE -ne 0 -or ($reply -join "`n") -ne "AGENT-GATEWAY-V1 $processId") {
        throw "Gateway identity challenge failed for PID $processId."
    }
}

function Start-Gateway {
    Start-YsmServices
    $listeners = @(GatewayListener)
    if ($listeners.Count -gt 0) {
        if ($listeners.Count -ne 1) { throw 'Agent LAN gateway has multiple listeners.' }
        Assert-GatewayProcess $listeners[0].OwningProcess
        return
    }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $stdout = Join-Path $opsDir "agent-lan-gateway-$stamp.log"
    $stderr = Join-Path $opsDir "agent-lan-gateway-$stamp.error.log"
    $previousBackend = $env:AGENT_GATEWAY_BACKEND_PORT
    try {
        $ysm = Ysm-Config
        if ($ysm -and $ysm.enabled) { $env:AGENT_GATEWAY_BACKEND_PORT = [string]$ysm.proxy.port }
        $process = Start-IndependentProcess -FilePath $node -ArgumentList $gatewayScript -WorkingDirectory $opsDir `
            -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
    } finally { $env:AGENT_GATEWAY_BACKEND_PORT = $previousBackend }
    $deadline = (Get-Date).AddSeconds(12)
    while ((Get-Date) -lt $deadline) {
        $process.Refresh()
        if ($process.HasExited) { throw "Agent LAN gateway exited; inspect $stderr" }
        if (GatewayListener) {
            Assert-GatewayProcess $process.Id
            $response = & $node 'E:\MC\mcstatus.mjs' $lanHost '25565' '766' 2>&1
            if ($LASTEXITCODE -ne 0) { throw "Agent LAN gateway probe failed: $($response -join ' ')" }
            Log "Agent LAN gateway ready: $($response -join ' ')"
            return
        }
        Start-Sleep -Milliseconds 200
    }
    throw "Agent LAN gateway did not listen; inspect $stderr"
}

function Stop-Gateway {
    $listeners = @(GatewayListener)
    if ($listeners.Count -eq 0) { return }
    if ($listeners.Count -ne 1) { throw 'Agent LAN gateway has multiple listeners.' }
    $processId = [int]$listeners[0].OwningProcess
    Assert-GatewayProcess $processId
    Stop-Process -Id $processId -ErrorAction Stop
    $deadline = (Get-Date).AddSeconds(12)
    while (GatewayListener) {
        if ((Get-Date) -gt $deadline) { throw 'Agent LAN gateway did not stop.' }
        Start-Sleep -Milliseconds 200
    }
    Log 'Agent LAN gateway stopped'
}

function Reload-Gateway {
    if (-not (Listener)) { throw 'Paper is not listening; refused gateway-only reload.' }
    $null = Probe
    Stop-Gateway
    Start-Gateway
    Remove-Item -LiteralPath $gatewayReloadFile -Force -ErrorAction Stop
    Log 'Agent LAN gateway hot reload completed without Paper restart'
}

function Rcon([string]$command) {
    $out = & $node (Join-Path $opsDir 'rcon-command.mjs') $command 2>&1
    if ($LASTEXITCODE -ne 0) { throw "RCON $command failed: $($out -join ' ')" }
    $out -join "`n"
}

function PlayerRoster {
    # The private-output filter can shorten list uuids to 512 characters.
    # Obtain each vanilla UUID separately, then verify the declared count.
    $reply = Rcon 'minecraft:list uuids'
    if ($reply -notmatch 'There are (\d+) of a max of \d+ players online:') {
        throw "Could not parse Minecraft player roster: $reply"
    }
    $count = [int]$Matches[1]
    $data = Rcon 'minecraft:execute as @a run minecraft:data get entity @s UUID'
    $rows = [regex]::Matches($data, '(?<name>[A-Za-z0-9_.]{1,16}) has the following entity data: \[I; (-?\d+), (-?\d+), (-?\d+), (-?\d+)\]')
    $names = @()
    $uuids = @{}
    foreach ($row in $rows) {
        $name = $row.Groups['name'].Value
        if ($uuids.ContainsKey($name)) { throw 'Duplicate Minecraft player roster entry' }
        $hex = (1..4 | ForEach-Object { ([int]$row.Groups[$_].Value).ToString('x8') }) -join ''
        $names += $name
        $uuids[$name] = '{0}-{1}-{2}-{3}-{4}' -f $hex.Substring(0,8),$hex.Substring(8,4),$hex.Substring(12,4),$hex.Substring(16,4),$hex.Substring(20,12)
    }
    if ($names.Count -ne $count) {
        throw 'Minecraft player roster changed or entity data is incomplete'
    }
    return [pscustomobject]@{ Count = $count; Names = $names; Uuids = $uuids }
}

function NumenBodyUuids {
    # NumenOwner is serialized by NumenPlayer itself, not a name convention.
    # Match its current UUID against the live roster; an unknown/missing reply
    # leaves players behind the human gate. No plugin API or login bypass.
    $reply = Rcon 'minecraft:execute as @a if data entity @s NumenOwner run minecraft:data get entity @s UUID'
    foreach ($body in [regex]::Matches($reply, 'has the following entity data: \[I; (-?\d+), (-?\d+), (-?\d+), (-?\d+)\]')) {
        $hex = (1..4 | ForEach-Object { ([int]$body.Groups[$_].Value).ToString('x8') }) -join ''
        '{0}-{1}-{2}-{3}-{4}' -f $hex.Substring(0,8), $hex.Substring(8,4), $hex.Substring(12,4), $hex.Substring(16,4), $hex.Substring(20,12)
    }
}

function RuntimeControllerUuids {
    # Current authenticated connection only; join/quit clear the marker.
    $reply=Rcon 'minecraft:execute as @a if data entity @s BukkitValues{"agentfriend:automation_reconnect":1b} if data entity @s BukkitValues."agentfriend:automation_session" run minecraft:data get entity @s UUID'
    Maintenance-UuidsFromNbt $reply
}

function HumanPlayers {
    $roster=PlayerRoster
    $policy=Maintenance-OwnerIdentityPolicy (Join-Path $opsDir 'maintenance-identities.private.json')
    $evidence=@(NumenBodyUuids)+@(RuntimeControllerUuids)+@($policy.Allowed)
    # Names are labels only. Unknown UUIDs, including frequent CLI users, block restart.
    @($roster.Names | Where-Object { $policy.Denied -contains $roster.Uuids[$_] -or $evidence -notcontains $roster.Uuids[$_] })
}

function Probe {
    $out = & $node 'E:\MC\mcstatus.mjs' '127.0.0.1' '25565' '766' 2>&1
    if ($LASTEXITCODE -ne 0) { throw "Java status failed: $($out -join ' ')" }
    $out -join "`n"
}

function BedrockProbe {
    $out = & $node 'E:\MC\bedrock-ping.mjs' $lanHost '19132' 2>&1
    if ($LASTEXITCODE -ne 0) { return $false }
    if (($out -join "`n") -notmatch '(?m)^REPLY ') { return $false }
    # A legacy RakNet Pong does not exercise modern HTTP/WebRTC discovery.
    # Keep rollback-compatible behavior when the optional LAN transport is absent.
    $lanConfig = Join-Path $serverDir 'plugins\Geyser-Spigot\lan-discovery.properties'
    if (Test-Path -LiteralPath $lanConfig) {
        if ((Get-Content -LiteralPath $lanConfig -Raw) -match '(?m)^\s*enabled\s*=\s*true\s*$') {
            $out = & $node 'E:\MC\ops\bedrock-network-health.mjs' $lanHost '19132' '7551' 2>&1
            if ($LASTEXITCODE -ne 0) { Log ('WARN Bedrock modern transport probe: ' + ($out -join ' ')); return $false }
            try { $health = ($out -join "`n") | ConvertFrom-Json }
            catch { Log 'WARN Bedrock modern probe returned invalid JSON'; return $false }
            if ($health.healthy -isnot [bool] -or -not $health.healthy) { return $false }
        }
    }
    return $true
}

function Check-BedrockHealth {
    if (BedrockProbe) {
        if (Test-Path -LiteralPath $bedrockHealthFile) {
            Remove-Item -LiteralPath $bedrockHealthFile -Force
            Log 'Bedrock Geyser probe recovered'
        }
        return
    }
    $state = @{ failures = 0; lastRestart = ''; attempted = $false; deferred = $false }
    if (Test-Path -LiteralPath $bedrockHealthFile) {
        try {
            $saved = Get-Content -LiteralPath $bedrockHealthFile -Raw | ConvertFrom-Json
            $state.failures = [int]$saved.failures
            $state.lastRestart = [string]$saved.lastRestart
            $state.attempted = [bool]$saved.attempted
            $state.deferred = [bool]$saved.deferred
        } catch { Log "WARN Bad Bedrock health state, resetting: $_" }
    }
    $state.failures++
    if ($state.failures -eq 1) { Log 'WARN Bedrock Geyser LAN ping failed; waiting for confirmation' }
    if ($state.failures -lt 3) {
        $state | ConvertTo-Json | Set-Content -LiteralPath $bedrockHealthFile -Encoding UTF8
        return
    }
    # One automatic restart per outage. A persistent external Geyser failure
    # must not repeatedly interrupt an otherwise healthy Java service.
    if ($state.attempted) {
        $state | ConvertTo-Json | Set-Content -LiteralPath $bedrockHealthFile -Encoding UTF8
        return
    }
    $humans = @(HumanPlayers)
    if ($humans.Count) {
        if (-not $state.deferred) { Log "WARN Bedrock recovery deferred; human player(s) online: $($humans -join ', ')" }
        $state.deferred = $true
        $state | ConvertTo-Json | Set-Content -LiteralPath $bedrockHealthFile -Encoding UTF8
        return
    }
    $state.lastRestart = (Get-Date).ToString('o')
    $state.attempted = $true
    $state.deferred = $false
    $state | ConvertTo-Json | Set-Content -LiteralPath $bedrockHealthFile -Encoding UTF8
    Log "Bedrock probe failed $($state.failures) times; restarting Paper with service accounts only"
    Stop-Server
    Start-Server
}

function NativeSpectateMirror {
    try {
        $reply = Rcon 'version CortiEyeMirror'
        return ($reply -match 'CortiEyeMirror.{0,15}version' -and $reply -match 'Author:')
    } catch { return $false }
}

function EnsureSpectatorBinding {
    if (NativeSpectateMirror) {
        # The native plugin reattaches the camera after either player joins.
        Stop-SpectateWatcher
    } else {
        Start-SpectateWatcher
    }
    Start-AgentEyeWatcher
}

function DungeonActive {
    $audit = Rcon 'mycli admin dungeonaudit'
    if ($audit -notmatch '(?m)^MC_DUNGEON_AUDIT floor=\d+ active=(true|false)\b') {
        throw 'Could not verify whether a dungeon run is active.'
    }
    $towerActive = ($Matches[1] -eq 'true')
    $sites = Rcon 'mycli admin dungeons audit'
    if ($sites -notmatch '(?m)^MC_SITE_DUNGEON_AUDIT ready=true sites=\d+ activeRuns=(\d+)\b') {
        throw 'Could not verify whether a site dungeon run is active.'
    }
    return ($towerActive -or [int]$Matches[1] -gt 0)
}

function Collect-JvmDiagnostics {
    # Run in the scheduled task's security context, which owns the Paper JVM.
    # -all avoids requesting a Full GC; the histogram still briefly scans the heap.
    $status = Probe
    if (-not (Core-SupportedStatus $status)) { throw 'Unexpected server for JVM diagnostics.' }
    $listeners = @(Listener)
    if ($listeners.Count -ne 1) { throw 'Expected exactly one Paper listener for JVM diagnostics.' }
    $jvmProcessId = [int]$listeners[0].OwningProcess
    $destination = Join-Path (Join-Path $opsDir 'diagnostics') (Get-Date -Format 'yyyyMMdd-HHmmss-fff')
    New-Item -ItemType Directory -Path $destination -Force | Out-Null
    Move-Item -LiteralPath $jvmDiagnosticRequest -Destination (Join-Path $destination 'request.completed')
    $jcmd = Join-Path (Split-Path -Parent $java) 'jcmd.exe'
    foreach ($diagnostic in @(
        @{ Name = 'heap-info'; Arguments = @('GC.heap_info') },
        @{ Name = 'class-histogram-all'; Arguments = @('GC.class_histogram', '-all') }
    )) {
        $stdout = Join-Path $destination "$($diagnostic.Name).txt"
        $stderr = Join-Path $destination "$($diagnostic.Name).error.txt"
        $diagnosticProcess = Start-Process -FilePath $jcmd -ArgumentList (@([string]$jvmProcessId) + $diagnostic.Arguments) `
            -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
        $null = $diagnosticProcess.Handle
        if (-not $diagnosticProcess.WaitForExit(30000)) {
            Stop-Process -Id $diagnosticProcess.Id
            throw "JVM diagnostic timed out: $($diagnostic.Name). See $destination"
        }
        $diagnosticProcess.Refresh()
        $expected = if ($diagnostic.Name -eq 'heap-info') { 'garbage-first heap' } else { '^Total\s+\d+\s+\d+' }
        if (($null -ne $diagnosticProcess.ExitCode -and $diagnosticProcess.ExitCode -ne 0) -or
            -not (Select-String -LiteralPath $stdout -Pattern $expected -Quiet)) {
            throw "JVM diagnostic failed: $($diagnostic.Name). See $destination"
        }
    }
    Log "JVM diagnostics complete for PID=${jvmProcessId}: $destination"
}

function Apply-AuraSkillsCachePatch {
    $request = Get-Content -LiteralPath $auraCachePatchRequest -Raw | ConvertFrom-Json
    if ($request.mode -notin @('fix', 'rollback')) { throw 'Unsupported AuraSkills cache patch mode.' }
    if (-not (Test-Path -LiteralPath $auraCachePatchJar)) { throw 'AuraSkills cache patch tool is missing.' }
    $status = Probe
    if (-not (Core-SupportedStatus $status)) { throw 'Unexpected server for AuraSkills cache patch.' }
    $listeners = @(Listener)
    if ($listeners.Count -ne 1) { throw 'Expected exactly one Paper listener for AuraSkills cache patch.' }
    $jvmProcessId = [int]$listeners[0].OwningProcess
    $destination = Join-Path (Join-Path $opsDir 'diagnostics') (Get-Date -Format 'yyyyMMdd-HHmmss-fff')
    New-Item -ItemType Directory -Path $destination -Force | Out-Null
    Move-Item -LiteralPath $auraCachePatchRequest -Destination (Join-Path $destination 'cache-patch.request.json')
    $resultFile = Join-Path $destination 'cache-patch.result.json'
    $patchProcess = Start-Process -FilePath $java -ArgumentList @('--add-modules', 'jdk.attach', '-jar', $auraCachePatchJar,
        '--pid', [string]$jvmProcessId, '--agent', $auraCachePatchJar, '--mode', $request.mode, '--result', $resultFile) `
        -WindowStyle Hidden -RedirectStandardOutput (Join-Path $destination 'cache-patch.stdout.txt') `
        -RedirectStandardError (Join-Path $destination 'cache-patch.stderr.txt') -PassThru
    $null = $patchProcess.Handle
    if (-not $patchProcess.WaitForExit(45000)) {
        Stop-Process -Id $patchProcess.Id
        throw "AuraSkills cache patch timed out. Check $destination before retrying."
    }
    if (-not (Test-Path -LiteralPath $resultFile)) { throw "AuraSkills cache patch has no result: $destination" }
    $result = Get-Content -LiteralPath $resultFile -Raw | ConvertFrom-Json
    if ($result.success -ne $true) { throw "AuraSkills cache patch failed. See $resultFile" }
    Log "AuraSkills cache patch $($request.mode) applied to PID=${jvmProcessId}: $resultFile"
}

function Start-Server {
    try { Ensure-ResidentDialogue -ServerDirectory $serverDir } catch { Log "WARN resident dialogue unavailable: $_" }
    if (Test-Path -LiteralPath (Join-Path $opsDir 'runtime-relocation.recovery.blocked')) {
        throw 'Runtime relocation recovery requires inspection; refusing startup'
    }
    if (Test-Path -LiteralPath (Join-Path $opsDir 'rpg-economy-recovery.blocked')) {
        throw 'Native economy recovery requires inspection; refusing startup'
    }
    if (Listener) {
        $status = Probe
        $null = Rcon 'minecraft:list'
        Start-Gateway
        try { Start-Goddess } catch { Log "WARN Goddess bridge: $_" }
        try { EnsureSpectatorBinding } catch { Log "WARN Spectator binding: $_" }
        Log "Already running: $status"
        return
    }
    # A JVM may still be loading before it opens 25565. Never launch a second copy.
    $other = @(Get-CimInstance Win32_Process -Filter "name='java.exe'" |
        Where-Object { $_.ExecutablePath -eq $java -and $_.CommandLine -match [regex]::Escape((Join-Path $serverDir 'server.jar')) })
    if ($other.Count -gt 0) { throw "Paper JVM is already starting or stuck (PID $($other.ProcessId -join ','))." }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $stdout = Join-Path $serverDir "startup-$stamp.log"
    $stderr = Join-Path $serverDir "startup-$stamp.error.log"
    $javaArguments = @('-Xms1G', '-Xmx4G', '-Dterminal.jline=false', '-Dterminal.ansi=false', '-Dpaper.preferSparkPlugin=true', '-Xlog:gc*,safepoint:file=logs/gc-%t.log:time,uptime,level,tags:filecount=5,filesize=20M')
    if (Test-Path -LiteralPath $auraCachePatchJar) {
        $javaArguments += "-javaagent:$auraCachePatchJar"
        Log 'Enabling the pinned AuraSkills message cache patch at startup'
    }
    $proc = Start-IndependentProcess -FilePath $java -ArgumentList ($javaArguments + @('-jar', (Join-Path $serverDir 'server.jar'), 'nogui')) `
        -WorkingDirectory $serverDir -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
    Log "Launching Paper PID=$($proc.Id), log=$stdout"
    $deadline = (Get-Date).AddSeconds(120)
    while ((Get-Date) -lt $deadline) {
        $proc.Refresh()
        if ($proc.HasExited) { throw "Paper exited during startup. Read $stdout and $stderr" }
        if ((Test-Path -LiteralPath $stdout) -and
            (Select-String -LiteralPath $stdout -Pattern 'Done \([\d.]+s\)!' -Quiet)) {
            $status = Probe
            Start-Gateway
            if (-not (BedrockProbe)) { Log 'WARN Bedrock Geyser did not answer LAN ping after startup' }
            try { Start-Goddess } catch { Log "WARN Goddess bridge: $_" }
            try { EnsureSpectatorBinding } catch { Log "WARN Spectator binding: $_" }
            Log "Ready: $status"
            return
        }
        Start-Sleep -Seconds 1
    }
    throw "Paper did not become ready in 120 seconds. Read $stdout and $stderr"
}

function Stop-GameSidecars {
    Stop-AgentEyeWatcher
    Stop-SpectateWatcher
    Stop-Goddess
    Stop-Gateway
    Stop-YsmServices
}

function Stop-Server($Guard = $null) {
    # For the reviewed window, do not disconnect a gateway during a veto.
    if (!$Guard) { Stop-GameSidecars }
    if (-not (Listener)) {
        if ($Guard) { throw 'Held game offline before stop' }
        Log 'Already stopped'; return
    }
    $null = Probe  # Refuse to send stop to an unrelated listener.
    $gameListeners = @(Listener)
    if ($gameListeners.Count -ne 1) { throw 'Expected one verified game listener before shutdown.' }
    $exitingGame = Get-Process -Id $gameListeners[0].OwningProcess -ErrorAction Stop
    $null = $exitingGame.Handle # Hold this exact process; a PID may be reused after exit.
    try {
        if ($Guard -and $exitingGame.Id -ne $Guard.OriginalGamePid) { throw 'Held game changed' }
        $null = Rcon 'save-all flush'
        if ($Guard) {
            if ($null -ne (Assert-HostedStopBoundary $Guard)) { throw 'Unexpected stop check output' }
            if ($exitingGame.HasExited) { throw 'Held JVM exited before stop' }
            # Protect operator pause ownership through the console request.
            $marker = [IO.File]::Open($pausedFile,'Open','Read','Read')
            try {
                if (!$Guard.Window.PauseOwned -or [IO.File]::ReadAllText($pausedFile) -cne $Guard.Operation -or
                    !(Test-HostedBackupLease $Guard) -or $exitingGame.HasExited) {
                    throw 'Maintenance ownership lost at stop'
                }
                $Guard.Window.StopIssued = $true
                $null = Rcon 'stop'
            } finally { $marker.Dispose() }
            Stop-GameSidecars
        } else {
            $null = Rcon 'stop'
        }
        $deadline = (Get-Date).AddSeconds(90)
        while (Listener) {
            if ((Get-Date) -gt $deadline) { throw 'Paper did not stop within 90 seconds.' }
            Start-Sleep -Seconds 1
        }
        # Closing the socket precedes final world/GC writes. Cold copies require
        # the owned JVM to finish as well, even after its listener has vanished.
        if (-not $exitingGame.WaitForExit(120000)) { throw 'Game JVM still stopping; no cold backup is safe yet.' }
        Log 'Paper stopped cleanly; owned JVM exit confirmed'
    } finally { $exitingGame.Dispose() }
}

function Repair-NoRcon {
    # This branch is reached only from an explicit one-shot request. It runs
    # inside the same scheduled-task security context that launched Paper.
    Remove-Item -LiteralPath $repairFile -Force
    $status = Probe
    if (-not (Core-SupportedStatus $status) -or $status -notmatch 'online 0/') {
        throw "Refusing no-RCON repair while players may be online: $status"
    }
    $properties = Get-Content -LiteralPath (Join-Path $serverDir 'server.properties') -Raw
    foreach ($expected in @('online-mode=false','enable-rcon=true','enforce-secure-profile=false')) {
        if ($properties -notmatch "(?m)^$([regex]::Escape($expected))$") {
            throw "Refusing no-RCON repair: disk config lacks $expected"
        }
    }
    if ($properties -notmatch '(?m)^rcon\.password=.+$') { throw 'RCON password is missing on disk.' }
    $pids = @((Listener).OwningProcess | Select-Object -Unique)
    if ($pids.Count -ne 1) { throw 'Could not uniquely identify the Paper JVM.' }
    $proc = Get-Process -Id $pids[0] -ErrorAction Stop
    if ($proc.ProcessName -ne 'java') { throw 'Port 25565 is not owned by Java.' }
    Log "Sending console Ctrl+C to unhealthy Paper PID=$($pids[0])"
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $opsDir 'send-console-ctrl-c.ps1') -TargetPid $pids[0]
    if ($LASTEXITCODE -ne 0) { throw 'Console Ctrl+C failed; auto-start remains paused.' }
    $deadline = (Get-Date).AddSeconds(90)
    while (Listener) {
        if ((Get-Date) -gt $deadline) { throw 'Paper did not stop after Ctrl+C; auto-start remains paused.' }
        Start-Sleep -Seconds 1
    }
    Start-Server
    Remove-Item -LiteralPath $pausedFile -Force -ErrorAction SilentlyContinue
    Log 'No-RCON repair completed'
}

function CompleteSnapshots([string]$path) {
    @(Get-ChildItem -LiteralPath $path -Directory -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -match '^\d{8}-\d{6}$' -and (Test-Path -LiteralPath (Join-Path $_.FullName '.complete'))
    } | Sort-Object Name -Descending)
}

function RetainedSnapshots([array]$completed, [datetime]$asOf = (Get-Date), [int]$dailyDays = 7) {
    # Owner requested smaller history after the native RPG release. Keep a
    # recent recovery window, seven calendar days, and explicit recovery pins.
    $recent = @($completed | Select-Object -First 3)
    if ($dailyDays -lt 0 -or $dailyDays -gt 7) { throw 'Invalid daily backup retention window' }
    $cutoff = $asOf.Date.AddDays(1-$dailyDays).ToString('yyyyMMdd')
    $daily = @($completed | Where-Object { $dailyDays -gt 0 -and $_.Name.Substring(0,8) -ge $cutoff } |
        Group-Object { $_.Name.Substring(0,8) } |
        ForEach-Object { $_.Group | Select-Object -First 1 })
    $pinned = @($completed | Where-Object {
        (Test-Path -LiteralPath (Join-Path $_.FullName '.keep')) -or
        (Test-Path -LiteralPath (Join-Path $_.FullName '.pinned'))
    })
    return @($recent + $daily + $pinned | ForEach-Object { $_.FullName } | Select-Object -Unique)
}

function PruneSnapshots([string]$path, [datetime]$asOf = (Get-Date), [int]$maxAttempts = 2) {
    $root = [IO.Path]::GetFullPath($path).TrimEnd('\')
    # Millions of dependency files can stall world/auth database writes on the
    # same host. Bulk retention belongs inside the existing cold maintenance.
    if (Listener) {
        Log "WARN backup cleanup deferred until Paper is stopped: $root"
        return
    }
    $completed = @(CompleteSnapshots $root)
    $keep = @(RetainedSnapshots $completed $asOf)
    # Only a previous native prune's explicit marker permits resuming an
    # interrupted deletion. Unmarked partial backups remain for inspection.
    $cutoff = $asOf.Date.AddDays(-6).ToString('yyyyMMdd')
    $resuming = @(foreach ($item in Get-ChildItem -LiteralPath $root -Directory -ErrorAction Stop) {
        if ($item.Name -notmatch '^\d{8}-\d{6}$' -or $item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or
            (Test-Path -LiteralPath (Join-Path $item.FullName '.complete'))) { continue }
        if (Test-Path -LiteralPath (Join-Path $item.FullName '.pruning') -PathType Leaf) {
            if (-not (Test-Path -LiteralPath (Join-Path $item.FullName '.keep')) -and
                -not (Test-Path -LiteralPath (Join-Path $item.FullName '.pinned'))) { $item }
        } elseif ($item.Name.Substring(0,8) -lt $cutoff) {
            Log "WARN stale incomplete backup preserved for inspection (no .complete or .pruning): $($item.FullName)" | Out-Host
        }
    })
    $expired = @($completed | Where-Object { $keep -notcontains $_.FullName } | Sort-Object Name)
    # Reserve one slot for new expirations even if an interrupted delete keeps failing.
    $queue = @($expired | Select-Object -First 1) + $resuming + @($expired | Select-Object -Skip 1)
    if ($queue.Count -gt $maxAttempts) { Log "WARN backup cleanup backlog: $($queue.Count) candidates, limit $maxAttempts" }
    foreach ($old in ($queue | Select-Object -First $maxAttempts)) {
        if (Listener) { Log "WARN backup cleanup deferred until Paper is stopped: $root"; return }
        $resolved = [IO.Path]::GetFullPath($old.FullName).TrimEnd('\')
        if ([IO.Path]::GetDirectoryName($resolved) -cne $root -or
            (Resolve-Path -LiteralPath $resolved).ProviderPath -cne $resolved -or
            $old.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
            throw "Unsafe backup retention path: $resolved"
        }
        try {
            if ((Test-Path -LiteralPath (Join-Path $resolved '.keep')) -or
                (Test-Path -LiteralPath (Join-Path $resolved '.pinned'))) { continue }
            # Never advertise a partly deleted snapshot as a recovery point.
            # Preserve the validated absolute root before adding Win32's long-
            # path prefix for bundled client dependencies.
            if (Test-Path -LiteralPath (Join-Path $resolved '.complete') -PathType Leaf) {
                Rename-Item -LiteralPath (Join-Path $resolved '.complete') -NewName '.pruning' -ErrorAction Stop
            } elseif (-not (Test-Path -LiteralPath (Join-Path $resolved '.pruning') -PathType Leaf)) {
                throw 'Backup pruning marker changed; inspect before retrying.'
            }
            Remove-Item -LiteralPath ('\\?\' + $resolved) -Recurse -Force -ErrorAction Stop
            Log "Expired backup removed: $resolved"
        } catch {
            # Retention is housekeeping after a successful cold backup and
            # deployment. It must not suppress the already completed release.
            Log "WARN expired backup cleanup incomplete: $resolved; $($_.Exception.GetType().Name)"
        }
    }
}

function PruneReleaseSnapshots([string]$scheduledRoot, [datetime]$asOf = (Get-Date)) {
    if ($scheduledRoot -cne $backupRoot) { return }
    if (Listener) { Log 'WARN release snapshot cleanup deferred until Paper is stopped'; return }
    try {
        . (Join-Path $opsDir 'release-snapshot-retention.ps1')
        if (-not (Get-Command Invoke-ReleaseSnapshotRetention).Parameters.ContainsKey('MaxAttempts')) {
            throw 'Release retention helper needs bounded cleanup support'
        }
        $result = Invoke-ReleaseSnapshotRetention -BackupRoot ([IO.Path]::GetDirectoryName($scheduledRoot)) -AsOf $asOf -MaxAttempts 1
        if ($result.Deferred) { Log "WARN release snapshot cleanup backlog: $($result.Deferred) deferred" }
        foreach ($row in $result.Results) { Log ("Release snapshot retention {0}: removed={1}" -f $row.name,$row.removed) }
    } catch { Log ('WARN release snapshot retention deferred: ' + $_.Exception.GetType().Name) }
}

function Backup-CopyBytes([string]$path, [string[]]$excludedDirectories = @()) {
    # Use the copier's own read-only traversal: ordinary directory enumeration
    # can undercount dependency junctions that robocopy will materialize.
    $source = [IO.Path]::GetFullPath($path).TrimEnd('\')
    if ($source -notmatch '^[A-Za-z]:\\' -or -not (Test-Path -LiteralPath $source -PathType Container)) { throw 'Backup size requires an existing local directory' }
    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
    $temp = Join-Path $tempRoot ('qiandengji-copy-size-'+[guid]::NewGuid().ToString('N'))
    if ($temp.StartsWith($source+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Sizing destination cannot be inside source' }
    New-Item -ItemType Directory -Path $temp -ErrorAction Stop | Out-Null
    try {
        $log = Join-Path $temp 'size.log'
        $exclude = if ($excludedDirectories.Count) { @('/XD') + $excludedDirectories } else { @() }
        & robocopy.exe $source (Join-Path $temp 'never-created') /L /E /BYTES /NFL /NDL /NJH /R:0 /W:0 ("/UNILOG:"+$log) @exclude | Out-Null
        if ($LASTEXITCODE -ge 8) { throw 'Read-only backup traversal failed before maintenance' }
        $summary = Get-Content -LiteralPath $log -Raw -Encoding Unicode
        $match = [regex]::Matches($summary,'(?m)^\s*(?:Bytes|\u5B57\u8282|\u5B57\u8282\u6570)\s*:\s*(\d+)\s+')
        if ($match.Count -ne 1) { throw 'Backup byte summary unavailable; do not guess capacity' }
        # Robocopy /L returns 1 when it found copy candidates; that is success.
        # Do not leak that code into an enclosing PowerShell CI/task wrapper.
        $global:LASTEXITCODE = 0
        return [long]$match[0].Groups[1].Value
    } finally {
        if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($temp)) -cne $tempRoot -or [IO.Path]::GetFileName($temp) -notmatch '^qiandengji-copy-size-[a-f0-9]{32}$') { throw 'Unsafe sizing cleanup path' }
        Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction Stop
    }
}

function Assert-BackupDestination {
    foreach ($path in @([IO.Path]::GetDirectoryName($backupRoot), $backupRoot)) {
        $directory = Get-Item -LiteralPath $path -Force -ErrorAction Stop
        if (-not $directory.PSIsContainer -or $directory.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
            throw "Backup skipped before stopping Paper: F: backup path is not a local directory"
        }
    }
}

function Verify-LatestBackup {
    Assert-BackupDestination
    . (Join-Path $opsDir 'release-snapshot-retention.ps1')
    $latest = CompleteSnapshots $backupRoot | Select-Object -First 1
    if (-not $latest) { throw 'There is no completed backup on F:' }
    $null = Get-VerifiedRecoverySnapshot $latest.FullName
    Log "F: recovery point verified: $($latest.FullName)"
    Write-Host "F: recovery point verified: $($latest.Name)"
}

function Deploy-PendingAgentFriend {
    if (-not (Test-Path -LiteralPath $pendingAgentFriendDeploy)) { return }
    $plan = Get-Content -LiteralPath $pendingAgentFriendDeploy -Raw | ConvertFrom-Json
    $source = [IO.Path]::GetFullPath([string]$plan.source)
    $sourceRoot = 'E:\minecraft-ai-friend-prospect-coords\paper\plugins\AgentFriend\'
    $targetName = [IO.Path]::GetFileName($source)
    if (-not $source.StartsWith($sourceRoot, [StringComparison]::OrdinalIgnoreCase) -or
        $targetName -notmatch '^AgentFriend-\d+\.\d+\.\d+\.jar$' -or
        $plan.sha256 -notmatch '^[0-9a-fA-F]{64}$' -or
        $plan.previousSha256 -notmatch '^[0-9a-fA-F]{64}$' -or
        -not (Test-Path -LiteralPath $source)) { throw 'Pending AgentFriend deployment is invalid.' }
    if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $plan.sha256) {
        throw 'Pending AgentFriend source hash changed.'
    }
    $enabled = @(Get-ChildItem -LiteralPath (Join-Path $serverDir 'plugins') -Filter 'AgentFriend-*.jar' -File)
    if ($enabled.Count -ne 1 -or
        (Get-FileHash -LiteralPath $enabled[0].FullName -Algorithm SHA256).Hash -ne $plan.previousSha256) {
        throw 'Expected previous AgentFriend JAR is not the only enabled version.'
    }
    $old = $enabled[0].FullName
    $oldDisabled = "$old.disabled"
    $new = Join-Path $serverDir "plugins\$targetName"
    $staged = "$new.pending"
    if ((Test-Path -LiteralPath $oldDisabled) -or (Test-Path -LiteralPath $new) -or
        (Test-Path -LiteralPath $staged)) { throw 'AgentFriend deployment target already exists.' }
    try {
        Copy-Item -LiteralPath $source -Destination $staged
        if ((Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash -ne $plan.sha256) {
            throw 'Staged AgentFriend JAR hash mismatch.'
        }
        Rename-Item -LiteralPath $old -NewName ([IO.Path]::GetFileName($oldDisabled))
        Rename-Item -LiteralPath $staged -NewName $targetName
    } catch {
        Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue
        if (-not (Test-Path -LiteralPath $old) -and (Test-Path -LiteralPath $oldDisabled)) {
            Rename-Item -LiteralPath $oldDisabled -NewName ([IO.Path]::GetFileName($old))
        }
        Move-Item -LiteralPath $pendingAgentFriendDeploy -Destination "$pendingAgentFriendDeploy.failed" -Force
        throw
    }
    Remove-Item -LiteralPath $pendingAgentFriendDeploy -Force
    Log "AgentFriend deployed: $targetName SHA256=$($plan.sha256)"
}

function Deploy-PendingServerSettings {
    if (-not (Test-Path -LiteralPath $pendingServerSettings)) { return }
    if (Listener) { throw 'Server settings may only be applied after Paper has stopped for a complete backup.' }
    $plan = Get-Content -LiteralPath $pendingServerSettings -Raw | ConvertFrom-Json
    if ($plan.schemaVersion -ne 1 -or ($plan.maxPlayers -isnot [int] -and $plan.maxPlayers -isnot [long]) -or
        $plan.maxPlayers -lt 8 -or $plan.maxPlayers -gt 80 -or $plan.ignoreSpectators -isnot [bool] -or
        $plan.previousPropertiesSha256 -notmatch '^[0-9a-fA-F]{64}$' -or
        $plan.previousSpigotSha256 -notmatch '^[0-9a-fA-F]{64}$') { throw 'Invalid pending server settings.' }
    $propertiesPath = Join-Path $serverDir 'server.properties'
    $spigotPath = Join-Path $serverDir 'spigot.yml'
    if ((Get-FileHash -LiteralPath $propertiesPath).Hash -ne $plan.previousPropertiesSha256 -or
        (Get-FileHash -LiteralPath $spigotPath).Hash -ne $plan.previousSpigotSha256) {
        throw 'Server settings changed after staging; preserve current configuration and review the pending plan.'
    }
    $properties = [IO.File]::ReadAllText($propertiesPath)
    $spigot = [IO.File]::ReadAllText($spigotPath)
    if ([regex]::Matches($properties, '(?m)^max-players=\d+\r?$').Count -ne 1 -or
        [regex]::Matches($spigot, '(?m)^      ignore-spectators: (true|false)\r?$').Count -ne 1) {
        throw 'Unexpected configuration shape; no settings changed.'
    }
    $properties = [regex]::Replace($properties, '(?m)^max-players=\d+(?=\r?$)', "max-players=$($plan.maxPlayers)")
    $ignoreValue = ([string]$plan.ignoreSpectators).ToLowerInvariant()
    $spigot = [regex]::Replace($spigot, '(?m)^      ignore-spectators: (true|false)(?=\r?$)', "      ignore-spectators: $ignoreValue")
    $destination = Join-Path (Join-Path $opsDir 'settings-deployments') (Get-Date -Format 'yyyyMMdd-HHmmss-fff')
    New-Item -ItemType Directory -Path $destination -Force | Out-Null
    $propertiesBefore = Join-Path $destination 'server.properties.before'
    $spigotBefore = Join-Path $destination 'spigot.yml.before'
    Copy-Item -LiteralPath $propertiesPath -Destination $propertiesBefore
    Copy-Item -LiteralPath $spigotPath -Destination $spigotBefore
    $propertiesTemp = "$propertiesPath.settings.pending"
    $spigotTemp = "$spigotPath.settings.pending"
    [IO.File]::WriteAllText($propertiesTemp, $properties, [Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText($spigotTemp, $spigot, [Text.UTF8Encoding]::new($false))
    try {
        [IO.File]::Replace($propertiesTemp, $propertiesPath, (Join-Path $destination 'server.properties.atomic-before'))
        [IO.File]::Replace($spigotTemp, $spigotPath, (Join-Path $destination 'spigot.yml.atomic-before'))
    } catch {
        Copy-Item -LiteralPath $propertiesBefore -Destination $propertiesPath -Force
        Copy-Item -LiteralPath $spigotBefore -Destination $spigotPath -Force
        throw
    }
    Move-Item -LiteralPath $pendingServerSettings -Destination (Join-Path $destination 'plan.applied.json')
    Log "Server settings applied after backup: max-players=$($plan.maxPlayers), ignore-spectators=$ignoreValue"
}

function Deploy-PendingGeyser {
    if (-not (Test-Path -LiteralPath $pendingGeyserDeploy)) { return }
    $plan = Get-Content -LiteralPath $pendingGeyserDeploy -Raw | ConvertFrom-Json
    $source = [IO.Path]::GetFullPath([string]$plan.source)
    $releaseRoot = [IO.Path]::GetFullPath('E:\MC\releases').TrimEnd('\')
    $target = Join-Path $serverDir 'plugins\Geyser-Spigot.jar'
    if (-not $source.StartsWith(($releaseRoot + '\'), [StringComparison]::OrdinalIgnoreCase) -or
        [IO.Path]::GetFileName($source) -notmatch '^Geyser-Spigot-\d+\.\d+\.\d+-b\d+\.jar$' -or
        $plan.sha256 -notmatch '^[0-9a-fA-F]{64}$' -or
        $plan.previousSha256 -notmatch '^[0-9a-fA-F]{64}$' -or
        -not (Test-Path -LiteralPath $source -PathType Leaf) -or
        -not (Test-Path -LiteralPath $target -PathType Leaf)) { throw 'Pending Geyser deployment is invalid.' }
    if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $plan.sha256 -or
        (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $plan.previousSha256) {
        throw 'Geyser candidate or previous JAR hash changed.'
    }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $previous = "$target.before-$stamp"
    $staged = "$target.pending"
    if ((Test-Path -LiteralPath $previous) -or (Test-Path -LiteralPath $staged)) {
        throw 'Inspect an existing incomplete Geyser deployment before retrying.'
    }
    try {
        Copy-Item -LiteralPath $source -Destination $staged
        if ((Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash -ne $plan.sha256) {
            throw 'Staged Geyser JAR hash mismatch.'
        }
        Rename-Item -LiteralPath $target -NewName ([IO.Path]::GetFileName($previous))
        Rename-Item -LiteralPath $staged -NewName 'Geyser-Spigot.jar'
    } catch {
        Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue
        if ((Test-Path -LiteralPath $previous) -and -not (Test-Path -LiteralPath $target)) {
            Rename-Item -LiteralPath $previous -NewName 'Geyser-Spigot.jar'
        }
        Move-Item -LiteralPath $pendingGeyserDeploy -Destination "$pendingGeyserDeploy.failed-$stamp"
        throw
    }
    $receiptDir = Join-Path (Join-Path $opsDir 'geyser-deployments') $stamp
    New-Item -ItemType Directory -Path $receiptDir -Force | Out-Null
    Move-Item -LiteralPath $pendingGeyserDeploy -Destination (Join-Path $receiptDir 'plan.applied.json')
    Log "Geyser deployed after complete E/F backup: SHA256=$($plan.sha256), previous=$previous"
}

function Deploy-PendingEyeMirror {
    if (-not (Test-Path -LiteralPath $pendingEyeMirrorDeploy)) { return }
    $plan = Get-Content -LiteralPath $pendingEyeMirrorDeploy -Raw | ConvertFrom-Json
    $sourceRoot = 'E:\minecraft-ai-friend-prospect-coords\paper\plugins\CortiEyeMirror\'
    $source = [IO.Path]::GetFullPath([string]$plan.source)
    $targetName = [string]$plan.targetName
    if (-not $source.StartsWith($sourceRoot, [StringComparison]::OrdinalIgnoreCase) -or
        $targetName -notmatch '^CortiEyeMirror-\d+\.\d+\.\d+\.jar$' -or
        $plan.sha256 -notmatch '^[0-9a-fA-F]{64}$' -or
        $plan.previousSha256 -notmatch '^[0-9a-fA-F]{64}$' -or
        -not (Test-Path -LiteralPath $source)) { throw 'Pending Eye mirror deployment is invalid.' }
    if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $plan.sha256) {
        throw 'Pending Eye mirror source hash changed.'
    }
    $enabled = @(Get-ChildItem -LiteralPath (Join-Path $serverDir 'plugins') -Filter 'CortiEyeMirror-*.jar' -File)
    if ($enabled.Count -ne 1 -or
        (Get-FileHash -LiteralPath $enabled[0].FullName -Algorithm SHA256).Hash -ne $plan.previousSha256) {
        throw 'Expected previous Eye mirror JAR is not the only enabled version.'
    }
    $old = $enabled[0].FullName
    $oldDisabled = "$old.disabled"
    $new = Join-Path $serverDir "plugins\$targetName"
    $staged = "$new.pending"
    if ((Test-Path -LiteralPath $oldDisabled) -or (Test-Path -LiteralPath $new) -or
        (Test-Path -LiteralPath $staged)) { throw 'Eye mirror deployment target already exists.' }
    try {
        Copy-Item -LiteralPath $source -Destination $staged
        if ((Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash -ne $plan.sha256) {
            throw 'Staged Eye mirror JAR hash mismatch.'
        }
        Rename-Item -LiteralPath $old -NewName ([IO.Path]::GetFileName($oldDisabled))
        Rename-Item -LiteralPath $staged -NewName $targetName
    } catch {
        Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue
        if (-not (Test-Path -LiteralPath $old) -and (Test-Path -LiteralPath $oldDisabled)) {
            Rename-Item -LiteralPath $oldDisabled -NewName ([IO.Path]::GetFileName($old))
        }
        Move-Item -LiteralPath $pendingEyeMirrorDeploy -Destination "$pendingEyeMirrorDeploy.failed" -Force
        throw
    }
    Remove-Item -LiteralPath $pendingEyeMirrorDeploy -Force
    Log "Eye mirror deployed: $targetName SHA256=$($plan.sha256)"
}

function Invoke-ManagedBackup {
    $profile = Get-HostedBackupProfile
    if (-not $profile -and $RequireHostedBackupProfile) { throw 'Scheduled backup requires its configured hosted backup profile' }
    if (-not $profile) { Backup-Server; return }
    $flow = [IO.File]::Open((Join-Path $opsDir 'maintenance-flow.lock'), [IO.FileMode]::Open,
        [IO.FileAccess]::ReadWrite, [IO.FileShare]::ReadWrite)
    try {
        if ($flow.Length -lt 1) { throw 'Shared maintenance flow lock is uninitialized' }
        $flow.Lock(0,1)
        Assert-HostedBackupIntentAvailable (Join-Path $opsDir 'hosted-backup-intent.json')
        Backup-Server $profile
    } finally { $flow.Dispose() }
}

function Backup-Server($HostedProfile) {
    if(Test-Path -LiteralPath $pendingRuntimeRelocation) {
        $null=Relocation-ValidatePlan (Get-Content -LiteralPath $pendingRuntimeRelocation -Raw -Encoding UTF8 | ConvertFrom-Json)
        foreach($other in @($pendingAgentFriendDeploy,$pendingEyeMirrorDeploy,$pendingGeyserDeploy,$pendingContentDeploy,$pendingPaperCoreUpgrade,$pendingServerSettings)) {
            if(Test-Path -LiteralPath $other) { throw 'Runtime relocation must not be mixed with another deployment.' }
        }
    }
    # Keep emergency release archives out of every daily snapshot. The one
    # current service dependency under repairs is copied explicitly below.
    $repairArchives = Join-Path $opsDir 'repairs'
    $voiceRenewal = 'repairs\proximity-chat-20261029\router-voice.py'
    $sourceBytes = (Backup-CopyBytes $serverDir) +
        (Backup-CopyBytes $opsDir @($repairArchives)) +
        (Backup-CopyBytes 'E:\MC\probe' @('node_modules')) +
        (Backup-CopyBytes 'E:\MC\private\ysm' @('logs','tmp'))
    $voiceScript = Join-Path $opsDir $voiceRenewal
    if (Test-Path -LiteralPath $voiceScript -PathType Leaf) {
        $sourceBytes += (Get-Item -LiteralPath $voiceScript).Length
    }
    Assert-BackupDestination
    $freeBytes = (Get-PSDrive -Name F).Free
    if ($null -eq $freeBytes -or $freeBytes -lt ($sourceBytes + 1GB)) {
        throw "Backup skipped before stopping Paper: F: needs at least source size plus 1 GB free"
    }
    $wasRunning = [bool](Listener)
    $wasPaused = Test-Path -LiteralPath $pausedFile
    $hostedBackup = $null
    $early = $false
    $window = $null
    if (!$wasRunning -and (Test-Path -LiteralPath $pendingContentDeploy)) {
        $pendingWindow = Read-HostedBackupJson $pendingContentDeploy
        if ($pendingWindow.maintenanceWindow -eq 'reviewed-hosted-drain-v2') { throw 'Hosted release requires a live game' }
    }
    if ($wasRunning) {
        # A 24/7 Agent or spectator must not block recovery points. Never
        # disconnect anyone if an unknown (human) name is present.
        $humans = @(HumanPlayers)
        if ($humans.Count) { Log "Backup skipped: human player(s) online: $($humans -join ', ')"; return }
        $announcedContent = Get-AnnouncedContentPlan $pendingContentDeploy
        # Only a separately reviewed content handler can return a v2 plan.
        # The default handler rejects it. Never fall back to v1 on a v2 error.
        $early = $announcedContent -and $announcedContent.maintenanceWindow -ceq 'reviewed-hosted-drain-v2'
        if ($announcedContent -and !$early -and -not (Wait-ContentWindow $announcedContent)) {
            Log 'Scheduled content remains queued until a safe backup window'
            return
        }
        $goddessStopped = $false
        $proceed = $false
        $windowFailure = $null
        try {
            if ($early) {
                if ($Action -cne 'ScheduledBackup' -or !$RequireHostedBackupProfile -or
                    !$HostedProfile -or $wasPaused) { throw 'A managed, running host is required' }
                foreach ($callback in 'New-HostedReleaseWindow','Assert-HostedReleaseAdmission',
                         'Assert-HostedReleaseEnvironment','Test-HostedReleaseDrained','Test-HostedReleaseRecovered',
                         'Wait-HeldContentWindow','Assert-HeldContentWindow','Assert-HostedStopBoundary',
                         'Close-HostedReleaseWindow','Test-HostedWindowProof') {
                    $hook = Get-Command -Name $callback -ListImported -ErrorAction SilentlyContinue
                    if (!$hook -or $hook.CommandType -ne 'Function') { throw "Missing reviewed release callback $callback" }
                }
                $gameListeners = @(Listener)
                if ($gameListeners.Count -ne 1) { throw 'Expected one game listener' }
                $window = New-HostedReleaseWindow $announcedContent $HostedProfile $gameListeners[0].OwningProcess
                if (!$window -or $window -is [array] -or $window.Notified -isnot [bool] -or $window.Notified) { throw 'Invalid release window' }
                $hostedBackup = Stop-HostedBackupWork $HostedProfile $gameListeners[0].OwningProcess $window
                if (!$hostedBackup -or $hostedBackup -is [array] -or !$hostedBackup.OwnsHold -or
                    ![object]::ReferenceEquals($window,$hostedBackup.Window)) { throw 'Missing owned drain' }
                if ($null -ne (Wait-HeldContentWindow $hostedBackup) -or
                    !(Test-HostedWindowProof $window.Notified) -or !(Test-HostedWindowProof $window.CountdownComplete)) {
                    throw 'Incomplete release countdown'
                }
            }
            Stop-Goddess
            $goddessStopped = $true
            $humans = @(HumanPlayers)
            if ($humans.Count) { Log "Backup skipped: human joined during preflight: $($humans -join ', ')"; return }
            if (($HostedProfile -or (Test-Path -LiteralPath $pendingAgentFriendDeploy) -or
                 (Test-Path -LiteralPath $pendingEyeMirrorDeploy) -or
                 (Test-Path -LiteralPath $pendingContentDeploy) -or
                 (Test-Path -LiteralPath $pendingPaperCoreUpgrade) -or
                 (Test-Path -LiteralPath $pendingRuntimeRelocation) -or
                 (Test-Path -LiteralPath $pendingServerSettings)) -and (Test-ContentChallengeActive $announcedContent)) {
                Log 'Backup and pending deployment skipped: dungeon run active'
                return
            }
            if ($HostedProfile) {
                $gameListeners = @(Listener)
                if ($gameListeners.Count -ne 1) { throw 'Backup requires one verified game listener' }
                if (!$early) {
                    $hostedBackup = Stop-HostedBackupWork $HostedProfile $gameListeners[0].OwningProcess
                } elseif (!$hostedBackup.OwnsHold -or $gameListeners[0].OwningProcess -ne $hostedBackup.OriginalGamePid) {
                    throw 'Hosted release ownership changed'
                }
                $humans = @(HumanPlayers)
                if ($humans.Count) { Log "Backup skipped: human joined during hosted drain: $($humans -join ', ')"; return }
                if (Test-ContentChallengeActive $announcedContent) { Log 'Backup skipped: dungeon run became active during hosted drain'; return }
            }
            if ($early) {
                # The original lease remains owned through the last player check and cold backup.
                if ($null -ne (Assert-HeldContentWindow $hostedBackup -Final)) { throw 'Invalid final proof' }
            }
            $proceed = $true
        } catch {
            $windowFailure = $_
            throw
        } finally {
            if (-not $proceed -and $announcedContent -and (!$early -or $window.Notified)) {
                try { Send-ContentWindowNotice $announcedContent 'cancelled' }
                catch { Log "WARN scheduled cancellation notice: $_" }
            }
            if (!$proceed -and $window) {
                try { Close-HostedReleaseWindow $window }
                catch { Log "WARN failed to close observation handle: $_" }
            }
            if (-not $proceed -and $goddessStopped) { try { Start-Goddess } catch { Log "WARN Goddess bridge restart: $_" } }
            if (-not $proceed -and $hostedBackup) { Resume-HostedBackup $hostedBackup $true 'aborted' $windowFailure }
        }
    }
    $startedAgain = $false
    try {
        if ($early) {
            $pauseMarker = [IO.File]::Open($pausedFile,'CreateNew','Write','Read')
            try {
                $bytes = [Text.Encoding]::ASCII.GetBytes($hostedBackup.Operation)
                $pauseMarker.Write($bytes,0,$bytes.Length)
                $pauseMarker.Flush($true)
                $window.PauseOwned = $true
            } finally { $pauseMarker.Dispose() }
        } else { New-Item -ItemType File -Path $pausedFile -Force | Out-Null }
        if ($wasRunning) {
            if ($hostedBackup) { Write-HostedBackupIntent $hostedBackup 'stopping_game' }
            if ($early) {
                Stop-Server $hostedBackup
                if (!$window.StopIssued -or (Listener)) { throw 'Held shutdown was not confirmed' }
                $window.StopConfirmed = $true
            } else { Stop-Server }
        }
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        if (Listener) { throw 'Backup requires a stopped Paper server' }
        Assert-BackupDestination
        $dest = Join-Path $backupRoot $stamp
        Relocation-NewPrivateTarget $dest
        $copyDest = Join-Path $dest 'server'
        New-Item -ItemType Directory -Path $copyDest -Force | Out-Null
        & robocopy.exe $serverDir $copyDest /E /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "Robocopy failed with exit code $LASTEXITCODE. Incomplete backup: $dest" }
        # Save the deployment scripts and probes alongside the world. Runtime
        # locks, control tokens, and logs are intentionally not restorable.
        $opsCopy = Join-Path $dest 'ops'
        $opsCopyLog = Join-Path $dest 'ops-copy.log'
        # Resident MCP drivers keep a Windows byte-range lock until they exit.
        # The PID lease is rebuilt at startup and is not restorable state.
        & robocopy.exe $opsDir $opsCopy /E /R:2 /W:1 /NFL /NDL /NJH /NJS /NP `
            /XD (Join-Path $opsDir 'repairs') /XF '*.log' '*.jsonl' 'manage-server.lock' 'maintenance-flow.lock' 'controller.lock' 'session.lock' 'auto-start.paused' 'bedrock-health.json' 'goddess-bridge.control.json' 'repair-no-rcon.requested' 'last-backup.txt' 'agentfriend-deploy.pending.json' 'cortieye-deploy.pending.json' 'geyser-deploy.pending.json' 'server-settings.pending.json' 'content-plugins.pending.json' 'paper-core-upgrade.pending.json' 'runtime-relocation.pending.json' 'agent-lan-gateway.reload.requested' 'jvm-diagnostics.requested' 'auraskills-cache-fix.requested.json' "/UNILOG:$opsCopyLog" | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "Ops backup failed with exit code $LASTEXITCODE. Details: $opsCopyLog. Incomplete backup: $dest" }
        if (Test-Path -LiteralPath $voiceScript -PathType Leaf) {
            $voiceBackup = Join-Path $opsCopy $voiceRenewal
            New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($voiceBackup)) -Force | Out-Null
            Copy-Item -LiteralPath $voiceScript -Destination $voiceBackup -ErrorAction Stop
            if ((Get-FileHash -LiteralPath $voiceBackup).Hash -cne (Get-FileHash -LiteralPath $voiceScript).Hash) {
                throw 'Scheduled voice renewal backup failed verification'
            }
        }
        $probeCopy = Join-Path $dest 'probe'
        & robocopy.exe 'E:\MC\probe' $probeCopy /E /R:2 /W:1 /NFL /NDL /NJH /NJS /NP /XD 'node_modules' | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "Probe backup failed with exit code $LASTEXITCODE. Incomplete backup: $dest" }
        $rootCopy = Join-Path $dest 'root'
        New-Item -ItemType Directory -Path $rootCopy -Force | Out-Null
        foreach ($name in @('mcstatus.mjs', 'bedrock-ping.mjs', 'start-mc.bat')) {
            Copy-Item -LiteralPath (Join-Path 'E:\MC' $name) -Destination (Join-Path $rootCopy $name) -Force
        }
        Backup-YsmServices $dest
        $verified = @{}
        foreach ($relative in @('server.jar','server.properties','ops.json','world\level.dat')) {
            $sourceFile = Join-Path $serverDir $relative
            $copyFile = Join-Path $copyDest $relative
            if (-not (Test-Path -LiteralPath $copyFile)) { throw "Backup missing $relative" }
            $sourceHash = (Get-FileHash -LiteralPath $sourceFile -Algorithm SHA256).Hash
            $copyHash = (Get-FileHash -LiteralPath $copyFile -Algorithm SHA256).Hash
            if ($sourceHash -ne $copyHash) { throw "Backup hash mismatch: $relative" }
            $verified["server/$($relative.Replace('\','/'))"] = $copyHash
        }
        foreach ($support in @(
            @{ Source = (Join-Path $opsDir 'manage-server.ps1'); Copy = (Join-Path $opsCopy 'manage-server.ps1') },
            @{ Source = (Join-Path $opsDir 'goddess-bridge.mjs'); Copy = (Join-Path $opsCopy 'goddess-bridge.mjs') },
            @{ Source = (Join-Path $opsDir 'agent-lan-gateway.mjs'); Copy = (Join-Path $opsCopy 'agent-lan-gateway.mjs') },
            @{ Source = 'E:\MC\probe\rcon.mjs'; Copy = (Join-Path $probeCopy 'rcon.mjs') },
            @{ Source = 'E:\MC\mcstatus.mjs'; Copy = (Join-Path $rootCopy 'mcstatus.mjs') },
            @{ Source = 'E:\MC\bedrock-ping.mjs'; Copy = (Join-Path $rootCopy 'bedrock-ping.mjs') }
        )) {
            if (-not (Test-Path -LiteralPath $support.Copy)) { throw "Backup missing $($support.Copy)" }
            if ((Get-FileHash -LiteralPath $support.Source -Algorithm SHA256).Hash -ne
                (Get-FileHash -LiteralPath $support.Copy -Algorithm SHA256).Hash) {
                throw "Backup hash mismatch: $($support.Source)"
            }
        }
        foreach ($relative in @('ops/manage-server.ps1','ysm-private/proxy/plugins/LibreLogin/user-data.db',
            'ysm-private/librelogin/user-data.db')) {
            $file = Join-Path $dest $relative
            if (Test-Path -LiteralPath $file -PathType Leaf) { $verified[$relative] = (Get-FileHash -LiteralPath $file).Hash }
        }
        @{ createdAt = (Get-Date).ToString('o'); source = $serverDir; stoppedForCopy = $true;
           recoveryDrive = 'F'; verifiedFiles = $verified; serverJarSha256 = $verified['server/server.jar'] } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dest 'backup.json') -Encoding UTF8
        New-Item -ItemType File -Path (Join-Path $dest '.complete') -Force | Out-Null
        Log "Backup complete: $dest"
        Deploy-PendingRuntimeRelocation $dest
        Deploy-PendingPaperCore $dest
        Deploy-PendingContent $dest
        Deploy-PendingServerSettings
        Deploy-PendingAgentFriend
        Deploy-PendingEyeMirror
        Deploy-PendingGeyser
        # Synchronous under the maintenance lock: never leave a delete running after startup.
        try { PruneSnapshots $backupRoot }
        catch { Log ('WARN backup cleanup deferred: ' + $_.Exception.GetType().Name) }
        try { PruneReleaseSnapshots $backupRoot }
        catch { Log ('WARN release snapshot cleanup deferred: ' + $_.Exception.GetType().Name) }
    }
    finally {
        $vetoed = $early -and !$window.StopIssued
        if ($window) {
            try { Close-HostedReleaseWindow $window } catch { Log "WARN observer close: $_" }
        }
        if ($early -and $window.StopIssued -and !$window.StopConfirmed) {
            Write-HostedBackupIntent $hostedBackup 'game_stop_unconfirmed'
            throw 'Stop result unknown, retaining holds and pause for reconciliation'
        }
        if ($vetoed) {
            try { Send-ContentWindowNotice $announcedContent 'cancelled' } catch { Log "WARN cancellation notice: $_" }
            if ((Get-HostedBackupListener 25565) -ne $hostedBackup.OriginalGamePid) {
                Write-HostedBackupIntent $hostedBackup 'game_identity_changed'
                throw 'Held game changed before stop, retaining original operation'
            }
            if ($goddessStopped) { try { Start-Goddess } catch { Log "WARN Goddess bridge restart: $_" } }
            $startedAgain = $true
        } elseif ($early -and (!$window.PauseOwned -or (Listener) -or
            !(Test-Path -LiteralPath $pausedFile -PathType Leaf) -or
            [IO.File]::ReadAllText($pausedFile) -cne $hostedBackup.Operation -or
            [IO.File]::ReadAllText($hostedBackup.Profile.sharedHold) -cne $hostedBackup.Operation)) {
            Write-HostedBackupIntent $hostedBackup 'restart_owner_changed'
            throw 'Unexpected listener or changed pause before restart'
        } elseif ($wasRunning -and ($script:coreUpgradeRecoveryBlocked -or $script:contentRecoveryBlocked -or
            (Test-Path -LiteralPath (Join-Path $opsDir 'runtime-relocation.recovery.blocked')) -or
            (Test-Path -LiteralPath (Join-Path $opsDir 'rpg-economy-recovery.blocked')))) {
            Log 'CRITICAL: Core file rollback requires inspection; automatic startup remains paused'
            if ($hostedBackup) { Write-HostedBackupIntent $hostedBackup 'game_recovery_blocked' }
            throw 'Core file recovery incomplete; refusing automatic restart'
        } elseif ($wasRunning) {
            if ($hostedBackup) { Write-HostedBackupIntent $hostedBackup 'starting_game' }
            try { Start-Server; $startedAgain = $true }
            catch {
                Log "CRITICAL: Paper restart after backup failed: $_"
                if ($hostedBackup) { Write-HostedBackupIntent $hostedBackup 'game_restart_failed' }
                throw
            }
        } else { $startedAgain = $true }
        if ($early -and $window.PauseOwned -and
            (!(Test-Path -LiteralPath $pausedFile -PathType Leaf) -or
             [IO.File]::ReadAllText($pausedFile) -cne $hostedBackup.Operation)) {
            Write-HostedBackupIntent $hostedBackup 'pause_owner_changed'
            throw 'Game pause ownership changed during release'
        }
        if ($startedAgain -and !$wasPaused -and (!$early -or $window.PauseOwned)) {
            Remove-Item -LiteralPath $pausedFile -Force -ErrorAction SilentlyContinue
        }
        if ($early -and (Test-Path -LiteralPath $pausedFile)) {
            Write-HostedBackupIntent $hostedBackup 'pause_owner_unresolved'
            throw 'Operator pause present, preserving maintenance state'
        }
        if ($vetoed) { Resume-HostedBackup $hostedBackup $startedAgain 'aborted' }
        elseif ($hostedBackup) { Resume-HostedBackup $hostedBackup $startedAgain }
    }
}

if ($Action -eq 'Status') {
    if (Listener) {
        Write-Host (Probe)
        Write-Host (Rcon 'minecraft:list')
    } else { Write-Host 'Paper stopped' }
    Write-Host "Agent LAN gateway: $(if (GatewayListener) { 'listening' } else { 'stopped' })"
    Write-Host "Bedrock Geyser: $(if ((Listener) -and (BedrockProbe)) { 'replying' } else { 'not responding' })"
    Write-Host "Goddess bridge: $(if (GoddessProcess) { 'running' } else { 'stopped' })"
    Write-Host "CortiEye native mirror: $(if ((Listener) -and (NativeSpectateMirror)) { 'loaded' } else { 'not loaded' })"
    Write-Host "Spectate watcher: $(if (SpectateWatcherProcess) { 'running' } else { 'stopped' })"
    Write-Host "Agent Eye watcher: $(if (AgentEyeWatcherProcess) { 'running' } else { 'stopped' })"
    Write-Host "Auto-start paused: $(Test-Path -LiteralPath $pausedFile)"
    $latestBackup = CompleteSnapshots $backupRoot | Select-Object -First 1
    $backupAge = if ($latestBackup) { [math]::Round(((Get-Date) - $latestBackup.CreationTime).TotalHours, 1) } else { $null }
    Write-Host "Latest completed F: backup: $(if ($latestBackup) { "$($latestBackup.Name) ($backupAge h ago)" } else { 'none' })"
    Write-Host "F: free: $(if ($drive = Get-PSDrive -Name F -ErrorAction SilentlyContinue) { "$([math]::Round($drive.Free / 1GB, 1)) GB" } else { 'unavailable' })"
    Write-Host "Bedrock recovery pending: $(Test-Path -LiteralPath $bedrockHealthFile)"
    exit 0
}

New-Item -ItemType Directory -Path $opsDir -Force | Out-Null
$lock = $null
$lockDeadline = (Get-Date).AddSeconds($(if ($Action -eq 'Watchdog') { 2 } else { 120 }))
while (-not $lock) {
    try { $lock = [IO.File]::Open($lockFile, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
    catch [IO.IOException] {
        if ((Get-Date) -gt $lockDeadline) {
            if ($Action -eq 'Watchdog') { exit 0 }
            throw 'Another Minecraft maintenance action is still running.'
        }
        Start-Sleep -Milliseconds 250
    }
}
try {
    switch ($Action) {
        'Start' {
            Start-Server
            Remove-Item -LiteralPath $pausedFile -Force -ErrorAction SilentlyContinue
        }
        'Stop' {
            New-Item -ItemType File -Path $pausedFile -Force | Out-Null
            Stop-Server
        }
        'Restart' {
            New-Item -ItemType File -Path $pausedFile -Force | Out-Null
            Stop-Server
            Start-Server
            Remove-Item -LiteralPath $pausedFile -Force -ErrorAction SilentlyContinue
        }
        'Backup' { Backup-Server }
        'ScheduledBackup' { Invoke-ManagedBackup }
        'VerifyBackup' { Verify-LatestBackup }
        'Mirror' { Verify-LatestBackup }
        'Watchdog' {
            if (Test-Path -LiteralPath $repairFile) { Repair-NoRcon; break }
            if (Test-Path -LiteralPath $pausedFile) { exit 0 }
            if (Test-Path -LiteralPath $auraCachePatchRequest) { Apply-AuraSkillsCachePatch; break }
            if (Test-Path -LiteralPath $jvmDiagnosticRequest) { Collect-JvmDiagnostics; break }
            if (Test-Path -LiteralPath $gatewayReloadFile) { Reload-Gateway; break }
            if (Listener) {
                $null = Probe
                $null = Rcon 'minecraft:list'
                Start-Gateway
                Start-Goddess
                EnsureSpectatorBinding
                Check-BedrockHealth
                try { Ensure-ResidentDialogue -ServerDirectory $serverDir } catch { Log "WARN resident dialogue unavailable: $_" }
            }
            else { Start-Server }
        }
    }
}
catch {
    Log "ERROR: $_"
    throw
}
finally { if ($lock) { $lock.Dispose() } }
