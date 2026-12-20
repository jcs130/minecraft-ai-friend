#Requires -Version 7.2
# Non-networked checks in a disposable instance only.
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ('qd-session-' + [Guid]::NewGuid().ToString('N'))
$instanceOps = Join-Path $root 'ops'
$dir = Join-Path $root 'server/plugins/QidengAccess'
[void][IO.Directory]::CreateDirectory($instanceOps)
[void][IO.Directory]::CreateDirectory($dir)
try {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot '../frontier/ops/Instance.ps1') -Destination $instanceOps
    [IO.File]::WriteAllText((Join-Path $root 'qideng.instance'), 'qideng-paper-26.3')
    . (Join-Path $instanceOps 'Instance.ps1')
    . (Join-Path $PSScriptRoot 'ops/Offline.ps1')
    $binding = Join-Path $dir 'operator.txt'
    $pending = Join-Path $dir 'operator.active'
    $filePath = Join-Path $ServerDir 'ops.json'
    $id = [Guid]::NewGuid().ToString()
    $record = "QdCity $id 1700000000000"
    $row = [ordered]@{uuid=$id;name='QdCity';level=4;bypassesPlayerLimit=$false} | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($binding, $record)
    [IO.File]::WriteAllText($filePath, "[$row]")
    Repair-QidengSessionOperator
    if ([IO.File]::ReadAllText($filePath) -cne "[$row]") { throw 'Unmarked OP edited' }
    function Check-Rejection([string]$token, [string]$json) {
        [IO.File]::WriteAllText($pending, $token)
        [IO.File]::WriteAllText($filePath, $json)
        $blocked = $false
        try { Repair-QidengSessionOperator } catch { $blocked = $true }
        if (!$blocked -or [IO.File]::ReadAllText($filePath) -cne $json -or [IO.File]::ReadAllText($pending) -cne $token) {
            throw 'Unrecognized OP data edited'
        }
    }
    Check-Rejection ($record + '1') "[$row]"
    Check-Rejection ($record.Replace('1700','1701')) "[$row]"
    Check-Rejection $record "[$row,$row]"
    Check-Rejection $record ("[$row]".Replace('QdCity','QdOther'))
    Check-Rejection $record ("[$row]".Replace($id,[Guid]::NewGuid().ToString()))
    Check-Rejection $record ("[$row]".Replace('false','true'))
    Check-Rejection $record ("[$row]".Replace('"level":4','"level":3'))
    Check-Rejection $record '[{}]'
    Check-Rejection $record '['
    foreach ($json in @("[$row]",'[]')) {
        [IO.File]::WriteAllText($pending, $record)
        [IO.File]::WriteAllText($filePath, $json)
        Repair-QidengSessionOperator
        if ([IO.File]::ReadAllText($filePath) -cne '[]' -or [IO.File]::Exists($pending)) { throw 'Cleanup failed' }
    }
    'PASS two recovery windows, unmarked and nine mismatched states'
} finally {
    if ((Split-Path -Leaf $root) -cmatch '^qd-session-[a-f0-9]{32}$' -and
        [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($root)) -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())) {
        Remove-Item -LiteralPath $root -Recurse -Force
    }
}
