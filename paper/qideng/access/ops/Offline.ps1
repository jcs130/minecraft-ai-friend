function Assert-QidengOfflineSettings {
    # Called from Instance.ps1 before launching the dedicated offline server.
    # Only a fixed set of simple YAML mappings is accepted, never inferred defaults.
    $paths = @{
        Properties = 'server.properties'
        Whitelist = 'whitelist.json'
        Operators = 'ops.json'
        Spigot = 'spigot.yml'
        Auth = 'plugins\AuthMe\config.yml'
        Digest = 'access.sha256'
        Access = 'plugins\qideng-access.jar'
        AuthJar = 'plugins\AuthMe-6.0.1-Paper.jar'
        Packets = 'plugins\packetevents-spigot-2.15.1.jar'
    }
    foreach ($key in @($paths.Keys)) {
        $file = Join-Path $ServerDir $paths[$key]
        Assert-QidengPath $file
        if (![IO.File]::Exists($file)) { throw "Missing offline instance file: $key" }
        $paths[$key] = $file
    }

    foreach ($key in @('Whitelist', 'Operators')) {
        if ([IO.File]::ReadAllText($paths[$key]) -cnotmatch '\A[ \t\r\n]*\[[ \t\r\n]*\][ \t\r\n]*\z') {
            throw "Offline instance requires an empty JSON array: $key"
        }
    }

    $flags = @{
        'online-mode' = 'false'
        'enforce-secure-profile' = 'false'
        'white-list' = 'true'
        'enforce-whitelist' = 'false'
    }
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($line in [IO.File]::ReadAllLines($paths.Properties)) {
        if ($line -match '^\s*([#!]|$)') { continue }
        # Reject continuations and escaped keys that could override an earlier explicit setting.
        if ($line -match '(?<!\\)(?:\\\\)*\\$' -or $line -match '^\s*[^=:\s\\]*\\') {
            throw 'Ambiguous server.properties entry'
        }
        if ($line -cmatch '^\s*(online-mode|enforce-secure-profile|white-list|enforce-whitelist)(?=[=:\s]|$)') {
            $name = $Matches[1]
            if (!$seen.Add($name) -or $line -cnotmatch "^\s*$name\s*=\s*$($flags[$name])\s*$") {
                throw "Unsafe or repeated property: $name"
            }
        }
    }
    if ($seen.Count -ne $flags.Count) { throw 'Required offline server properties are absent' }

    $checkYaml = {
        param([string]$File, [hashtable]$Expected)
        $found = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        $parents = [Collections.Generic.Stack[object]]::new()
        foreach ($line in [IO.File]::ReadAllLines($File)) {
            if ($line -match '^\s*(#|$)') { continue }
            if ($line -match '^ *\t|^\s*<<\s*:') { throw 'Ambiguous YAML indentation or merge key' }
            $indent = $line.Length - $line.TrimStart().Length
            while ($parents.Count -and $parents.Peek().Indent -ge $indent) { [void]$parents.Pop() }
            $parent = if ($parents.Count) { $parents.Peek().Path } else { '' }
            $path = '?'
            $entry = $line -creplace '\s+#.*$', ''
            if ($entry -cmatch '^ *(["'']?)([A-Za-z0-9_-]+)\1 *:\s*(.*?)\s*$') {
                $name, $scalar = $Matches[2], $Matches[3]
                $path = if ($parent) { "$parent.$name" } else { $name }
                if ($Expected.Keys -ccontains $path) {
                    if (!$found.Add($path)) { throw "Repeated YAML key: $path" }
                    if ($path -ceq 'settings.security.passwordHash' -and $scalar -cin @('"BCRYPT"', "'BCRYPT'")) {
                        $scalar = 'BCRYPT'
                    }
                    if ($scalar -cne $Expected[$path]) { throw "Unsafe YAML setting: $path" }
                }
            }
            # Also track unrelated sections, sequences and scalar text so matching names
            # inside them cannot stand in for the required parent/child mapping.
            $parents.Push(@{ Indent = $indent; Path = $path })
        }
        foreach ($name in $Expected.Keys) {
            if (!$found.Contains($name)) { throw "Missing YAML setting: $name" }
        }
    }
    & $checkYaml $paths.Spigot @{ 'commands' = ''; 'commands.log' = 'false' }
    & $checkYaml $paths.Auth @{
        'settings' = ''
        'settings.enablePremium' = 'false'
        'settings.security' = ''
        'settings.security.passwordHash' = 'BCRYPT'
        'settings.security.minPasswordLength' = '8'
        'settings.sessions' = ''
        'settings.sessions.enabled' = 'false'
        'settings.registration' = ''
        'settings.registration.enabled' = 'true'
        'settings.registration.force' = 'true'
        'settings.registration.dialog' = ''
        'settings.registration.dialog.preJoin' = ''
        'settings.registration.dialog.preJoin.enable' = 'false'
        'settings.registration.dialog.postJoin' = ''
        'settings.registration.dialog.postJoin.enable' = 'false'
    }

    $digest = [IO.File]::ReadAllText($paths.Digest)
    if ($digest -cnotmatch '\A[A-Fa-f0-9]{64}(?:\r?\n)?\z') { throw 'Invalid access.sha256' }
    # Pinned SHA-256 of the public AuthMe 6.0.1 Paper artifact, also used by accounts.py.
    $loginPluginSha256 = '7704335e9e73a634d9d926344f77897f4c74f78f82453a59f5aa0f8d2722450a'
    $hashes = @{
        AuthJar = $loginPluginSha256
        Packets = '7574f06ce5bbe2fc6c342c220465eeba4bae95b1aa9765d7ae2c636f370ddd53'
        Access = $digest.Trim()
    }
    foreach ($key in $hashes.Keys) {
        $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $paths[$key] -ErrorAction Stop).Hash
        if ($actual -ine $hashes[$key]) { throw "Offline plugin integrity check failed: $key" }
    }
}

# Watch only, with the instance lock held and both game ports unbound.
# A crash between setOp(true) and quit can leave one temporary OP on disk.
function Repair-QidengSessionOperator {
    $owner = Join-Path $ServerDir 'plugins\QidengAccess\operator.txt'
    $markerPath = Join-Path $ServerDir 'plugins\QidengAccess\operator.active'
    $list = Join-Path $ServerDir 'ops.json'
    foreach ($file in @($owner, $markerPath, $list)) { Assert-QidengPath $file }
    if (![IO.File]::Exists($markerPath)) { return }
    $line = [IO.File]::ReadAllText($markerPath)
    if ($line -cnotmatch '\A[A-Za-z0-9_]{3,16} [a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12} [1-9][0-9]{12}\z' -or
        ![string]::Equals($line, [IO.File]::ReadAllText($owner).Trim(), [StringComparison]::Ordinal)) {
        throw 'Unknown session OP marker. Inspect the local binding.'
    }
    $fields = $line.Split(' ')
    $doc = [Text.Json.JsonDocument]::Parse([IO.File]::ReadAllText($list), [Text.Json.JsonDocumentOptions]::new())
    try {
        $entries = $doc.RootElement
        if ($entries.GetArrayLength() -gt 1) { throw 'Unexpected operators. Check ops.json.' }
        if ($entries.GetArrayLength() -eq 1) {
            $entry = $entries[0]
            if (@($entry.EnumerateObject()).Count -ne 4 -or
                ![string]::Equals($entry.GetProperty('uuid').GetString(), $fields[1], [StringComparison]::Ordinal) -or
                ![string]::Equals($entry.GetProperty('name').GetString(), $fields[0], [StringComparison]::Ordinal) -or
                $entry.GetProperty('level').GetInt32() -ne 4 -or
                $entry.GetProperty('bypassesPlayerLimit').GetBoolean()) {
                throw 'Unexpected operator. Check ops.json.'
            }
            [IO.File]::WriteAllText($list, '[]', $Utf8)
        }
    } finally { $doc.Dispose() }
    [IO.File]::Delete($markerPath)
}
