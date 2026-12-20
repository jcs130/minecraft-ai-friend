#Requires -Version 7.2
param([ValidateSet('Status','Install','Remove')][string]$Action = 'Status',
      [switch]$LimitQueryRules)
. (Join-Path $PSScriptRoot 'Instance.ps1')
if ($Action -ne 'Status') {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    if (![Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Changing Windows Firewall requires an administrator session.'
    }
}
if ($Action -eq 'Install') { Assert-QidengSettings }
$group = 'QidengCity.Paper263.Dedicated'
$description = "Managed by QidengCity $InstanceTag at $InstanceRoot"
$definitions = @(
    @{ Name='QidengCity.Paper263.Game.TCP.25633'; Protocol='TCP'; Number='6'; Port='25633' }
    @{ Name='QidengCity.Paper263.Voice.UDP.24633'; Protocol='UDP'; Number='17'; Port='24633' }
)

function Get-QidengRule($Definition) {
    $name = $Definition.Name
    try {
        $rules = @(Get-NetFirewallRule -Name $name -PolicyStore PersistentStore -ErrorAction Stop)
    } catch {
        if ($_.FullyQualifiedErrorId -like 'CmdletizationQuery_NotFound*') { return }
        throw
    }
    if ($rules.Count -eq 0) { return }
    if ($rules.Count -ne 1) { throw "Ambiguous firewall entry: $name" }
    $rule = $rules[0]
    $apps = @($rule | Get-NetFirewallApplicationFilter)
    $ports = @($rule | Get-NetFirewallPortFilter)
    if ($rule.Name -ne $name -or $rule.Group -ne $group -or $rule.Description -ne $description -or
        $rule.Direction -ne 'Inbound' -or $rule.Action -ne 'Allow' -or
        $apps.Count -ne 1 -or $apps[0].Program -ne $JavaExe -or
        $ports.Count -ne 1 -or $ports[0].Protocol -notin @($Definition.Protocol, $Definition.Number) -or
        ($ports[0].LocalPort -join ',') -ne $Definition.Port) {
        throw "Different firewall rule already exists. Left unchanged: $name"
    }
    return $rule
}

# Only Windows-created query rules for this instance's java.exe on Public networks.
# Preserve the block everywhere except the one authorized port per protocol.
function Get-QidengQueryRules {
    $apps = @(Get-NetFirewallApplicationFilter -PolicyStore PersistentStore -Program $JavaExe -ErrorAction SilentlyContinue)
    foreach ($app in $apps) {
        if ($app.Program -ne $JavaExe) { continue }
        foreach ($rule in @($app | Get-NetFirewallRule)) {
            if ($rule.Enabled -ne 'True' -or $rule.Direction -ne 'Inbound' -or $rule.Name -like 'QidengCity.Paper263.*') { continue }
            $filters = @($rule | Get-NetFirewallPortFilter)
            if ($filters.Count -ne 1) { continue }
            $filter = $filters[0]
            $protocol = [string]$filter.Protocol
            $def = $definitions | Where-Object { $protocol -in @($_.Protocol,$_.Number) }
            if (!$def) { continue }
            $p = [int]$def.Port
            $ranges = @("1-$($p-1)", "$($p+1)-65535")
            $pattern = '^' + $def.Protocol + ' Query User\{[0-9a-f-]{36}\}' + [Regex]::Escape($JavaExe) + '$'
            $recognized = $rule.Name -match $pattern -and $rule.Profile -eq 'Public' -and
                $rule.PolicyStoreSourceType -eq 'Local' -and ($filter.RemotePort -join ',') -eq 'Any'
            $current = $filter.LocalPort -join ','
            $limited = $rule.Action -eq 'Block' -and $current -eq ($ranges -join ',')
            [pscustomobject]@{ Rule=$rule; Filter=$filter; Protocol=$def.Protocol; Port=$p
                Ranges=$ranges; Limited=$limited; Recognized=($recognized -and ($limited -or $current -eq 'Any')) }
        }
    }
}

# Check both names for conflicts before changing either. No program-wide or wildcard removals.
foreach ($definition in $definitions) { [void](Get-QidengRule $definition) }
$blocks = @(Get-QidengQueryRules)
foreach ($block in $blocks) {
    Write-Output "Dedicated Java inbound $($block.Rule.Action) $($block.Protocol) recognized=$($block.Recognized) limited=$($block.Limited)"
    if (!$block.Recognized) {
        if ($Action -eq 'Install') { throw 'Review unexpected application rule. Left unchanged.' }
        continue
    }
    if ($Action -eq 'Install' -and !$block.Limited -and !$LimitQueryRules) {
        throw 'Unexpected broad Windows query rule. Review before explicitly using -LimitQueryRules.'
    }
    if ($Action -eq 'Remove' -and $block.Limited -and $LimitQueryRules) {
        Set-NetFirewallRule -PolicyStore PersistentStore -Name $block.Rule.Name -LocalPort Any
    }
}
foreach ($definition in $definitions) {
    $existing = Get-QidengRule $definition
    if ($Action -eq 'Install' -and $null -eq $existing) {
        $settings = @{
            PolicyStore = 'PersistentStore'
            Name = $definition.Name
            DisplayName = $definition.Name
            Description = $description
            Group = $group
            Direction = 'Inbound'
            Action = 'Allow'
            Enabled = 'True'
            Profile = 'Any'
            EdgeTraversalPolicy = 'Block'
            Program = $JavaExe
            Protocol = $definition.Protocol
            LocalPort = $definition.Port
        }
        [void](New-NetFirewallRule @settings)
    } elseif ($Action -eq 'Remove' -and $null -ne $existing) {
        $existing | Remove-NetFirewallRule -Confirm:$false
    }
    $result = Get-QidengRule $definition
    $enabled = $null -ne $result -and $result.Enabled -eq 'True'
    [pscustomobject]@{ Name=$definition.Name; Installed=($null -ne $result); Enabled=$enabled; Program=$JavaExe }
    if ($Action -eq 'Install' -and !$enabled) { throw "Rule not enabled: $($definition.Name)" }
    if ($Action -eq 'Remove' -and $null -ne $result) { throw "Rule still present: $($definition.Name)" }
}
if ($Action -eq 'Install' -and $LimitQueryRules) {
    foreach ($block in $blocks) {
        if ($block.Recognized -and !$block.Limited) {
            if ($block.Rule.Action -eq 'Allow') {
                # The Windows dialog can also create a redundant all-ports Allow.
                Set-NetFirewallRule -PolicyStore PersistentStore -Name $block.Rule.Name -Enabled False
            } elseif ($block.Rule.Action -eq 'Block') {
                Set-NetFirewallRule -PolicyStore PersistentStore -Name $block.Rule.Name -LocalPort $block.Ranges
            }
        }
    }
    foreach ($block in @(Get-QidengQueryRules)) {
        if (!$block.Limited) { throw 'Broad rule still active. Inspect the dedicated Java rules.' }
    }
}
