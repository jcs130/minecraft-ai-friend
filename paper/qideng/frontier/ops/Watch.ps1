#Requires -Version 7.2
# Run as the ordinary account that owns the dedicated instance.
. (Join-Path $PSScriptRoot 'Instance.ps1')
try {
    [Console]::OutputEncoding = $Utf8
    [Console]::InputEncoding = $Utf8
} catch [IO.IOException] {
    # Hidden logon sessions can have no console. JVM streams still use explicit UTF-8.
}
$OutputEncoding = $Utf8
[void][IO.Directory]::CreateDirectory($RuntimeDir)
[void][IO.Directory]::CreateDirectory($LogDir)
$guardFile = Join-Path $RuntimeDir 'watch.lock'
$watchLog = Join-Path $LogDir 'supervisor.log'
Assert-QidengPath $guardFile
Assert-QidengPath $watchLog
$runId = [guid]::NewGuid().ToString('N')
$request = Join-Path $RuntimeDir "stop-$runId.request"
$backoff = @(10, 30, 90)

function Write-QidengLog([string]$Message) {
    $line = "$([DateTime]::UtcNow.ToString('o')) [$runId] $Message"
    [IO.File]::AppendAllText($watchLog, $line + [Environment]::NewLine, $Utf8)
}

function Set-QidengPhase([string]$Phase) {
    $state.Phase = $Phase
    $state.UpdatedUtc = [DateTime]::UtcNow.ToString('o')
    $temp = Join-Path $RuntimeDir "$runId.tmp"
    [IO.File]::WriteAllText($temp, ($state | ConvertTo-Json -Compress), $Utf8)
    [IO.File]::Move($temp, $WatchState, $true)
    Write-QidengLog "phase=$Phase watcher=$PID java=$($state.JavaPid) attempt=$($state.Attempt) lastExit=$($state.LastExit)"
}

function Start-QidengChild {
    $network = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
    foreach ($endpoint in $network.GetActiveTcpListeners()) {
        if ($endpoint.Port -eq 25633) { throw 'TCP 25633 is already in use.' }
    }
    foreach ($endpoint in $network.GetActiveUdpListeners()) {
        if ($endpoint.Port -eq 24633) { throw 'UDP 24633 is already in use.' }
    }
    if (Test-Path -LiteralPath (Join-Path $ServerDir 'plugins\QidengAccess\operator.active')) {
        $policy = Join-Path $PSScriptRoot 'Offline.ps1'
        Assert-QidengPath $policy
        . $policy
        Repair-QidengSessionOperator
    }
    Assert-QidengSettings
    $child = [Diagnostics.Process]::new()
    $info = $child.StartInfo
    $info.FileName = $JavaExe
    $info.WorkingDirectory = $ServerDir
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardInputEncoding = $Utf8
    $info.StandardOutputEncoding = $Utf8
    $info.StandardErrorEncoding = $Utf8
    foreach ($option in @('JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS')) {
        [void]$info.Environment.Remove($option)
    }
    foreach ($key in @($info.Environment.Keys)) {
        if ($key -like 'QIDENG_QWEN_*') { [void]$info.Environment.Remove($key) }
    }
    if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'Offline.ps1')) {
        $info.ArgumentList.Add('-Dqideng.access=true')
    }
    foreach ($arg in @('-Xms1G','-Xmx4G','-XX:ActiveProcessorCount=4',
                        '-Dfile.encoding=UTF-8','-Dstdout.encoding=UTF-8','-Dstderr.encoding=UTF-8',
                        '-Dterminal.jline=false','-Dterminal.ansi=false','-jar','paper.jar','--nogui')) {
        $info.ArgumentList.Add($arg)
    }
    $base = Join-Path $LogDir "java-$runId-$($state.Attempt)"
    $stdout = $stderr = $null
    $started = $sent = $false
    try {
        $stdout = [IO.File]::Open("$base.out.log", 'CreateNew', 'Write', 'ReadWrite')
        $stderr = [IO.File]::Open("$base.err.log", 'CreateNew', 'Write', 'ReadWrite')
        if ([IO.File]::Exists($request)) { return }
        $started = $child.Start()
        if (!$started) { throw 'JVM start failed.' }
        $outCopy = $child.StandardOutput.BaseStream.CopyToAsync($stdout)
        $errCopy = $child.StandardError.BaseStream.CopyToAsync($stderr)
        $state.JavaPid = $child.Id
        $state.JavaStarted = $child.StartTime.ToUniversalTime().Ticks.ToString()
        Set-QidengPhase 'Running'
        while (!$child.WaitForExit(500)) {
            if ($outCopy.IsFaulted -or $errCopy.IsFaulted) { throw 'Failed writing JVM logs.' }
            if (!$sent -and [IO.File]::Exists($request)) {
                $child.StandardInput.WriteLine('stop')
                $child.StandardInput.Flush()
                $sent = $true
                Set-QidengPhase 'Stopping'
            }
        }
        $state.LastExit = $child.ExitCode
        [void]$outCopy.GetAwaiter().GetResult()
        [void]$errCopy.GetAwaiter().GetResult()
    } finally {
        if ($started -and !$child.HasExited) {
            if (!$sent) {
                try {
                    $child.StandardInput.WriteLine('stop')
                    $child.StandardInput.Flush()
                } catch { Write-Warning 'JVM stdin unavailable. Waiting for normal shutdown.' }
            }
            $child.WaitForExit()
        }
        $child.Dispose()
        if ($null -ne $stdout) { $stdout.Dispose() }
        if ($null -ne $stderr) { $stderr.Dispose() }
    }
}

try { $guard = [IO.File]::Open($guardFile, 'OpenOrCreate', 'ReadWrite', 'None') }
catch [IO.IOException] { throw 'Another supervisor holds this instance lock.' }

try {
    $previous = Read-QidengState
    if ($previous -and (Test-QidengProcess $previous.JavaPid $previous.JavaStarted)) {
        throw 'The previous JVM is still active. Refusing a second instance.'
    }
    $state = [ordered]@{
        RunId = $runId
        WatchPid = $PID
        WatchStarted = [Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().Ticks.ToString()
        JavaPid = 0
        JavaStarted = ''
        Phase = ''
        UpdatedUtc = ''
        Attempt = 0
        LastExit = $null
    }
    try {
        for ($i = 0; $i -le $backoff.Count; $i++) {
            if ([IO.File]::Exists($request)) { break }
            $state.Attempt = $i + 1
            $state.JavaPid = 0
            $state.JavaStarted = ''
            Set-QidengPhase 'Starting'
            Start-QidengChild
            if ([IO.File]::Exists($request) -or $state.LastExit -eq 0) { break }
            if ($i -ge $backoff.Count) { throw 'Exhausted three restart attempts.' }
            Set-QidengPhase 'Backoff'
            $delay = [Diagnostics.Stopwatch]::StartNew()
            while ($delay.Elapsed.TotalSeconds -lt $backoff[$i] -and ![IO.File]::Exists($request)) {
                Start-Sleep -Milliseconds 500
            }
        }
        Set-QidengPhase 'Stopped'
    } catch {
        Set-QidengPhase 'Failed'
        Write-QidengLog "failure=$($_.Exception.Message)"
        throw
    }
} finally {
    $guard.Dispose()
}
