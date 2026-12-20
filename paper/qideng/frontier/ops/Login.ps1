#Requires -Version 7.2
param([ValidateSet('Status','Install','Remove')][string]$Action = 'Status')
. (Join-Path $PSScriptRoot 'Instance.ps1')
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$name = 'QidengCity.Paper263'
$watch = Join-Path $PSScriptRoot 'Watch.ps1'
$shell = Join-Path $PSHOME 'pwsh.exe'
$command = '"{0}" -NoProfile -NonInteractive -WindowStyle Hidden -File "{1}"' -f $shell, $watch
$value = $null
if (Test-Path -LiteralPath $runKey) {
    $value = (Get-Item -LiteralPath $runKey).GetValue($name)
}
if ($null -ne $value -and $value -ne $command) {
    throw "Different startup entry already exists. Left unchanged: $name"
}
if ($Action -eq 'Install') {
    Assert-QidengSettings
    Assert-QidengPath $watch
    if ($command.Length -gt 260 -or ![IO.File]::Exists($watch) -or ![IO.File]::Exists($shell)) {
        throw 'Check the startup command length or script paths.'
    }
    if ($null -eq $value) {
        if (!(Test-Path -LiteralPath $runKey)) { [void](New-Item -Path $runKey) }
        [void](New-ItemProperty -LiteralPath $runKey -Name $name -PropertyType String -Value $command)
    }
} elseif ($Action -eq 'Remove' -and $null -ne $value) {
    Remove-ItemProperty -LiteralPath $runKey -Name $name
}
$registered = (Test-Path -LiteralPath $runKey) -and ((Get-Item -LiteralPath $runKey).GetValue($name) -eq $command)
[pscustomobject]@{ CurrentUserStartup = $registered; Entry = $name; Script = $watch }
