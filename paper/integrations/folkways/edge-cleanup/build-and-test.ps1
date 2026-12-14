param([Parameter(Mandatory=$true)][string]$InputJar, [Parameter(Mandatory=$true)][string]$Libraries, [string]$JdkBin="$env:JAVA_HOME/bin")
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$InputJar = (Resolve-Path -LiteralPath $InputJar).Path

$Libraries=(Resolve-Path -LiteralPath $Libraries).Path
$JdkBin=(Resolve-Path -LiteralPath $JdkBin).Path
if(-not $env:JAVA_HOME -and $JdkBin -eq "/bin"){throw "Provide -JdkBin or JAVA_HOME"}
$Scratch = Join-Path $PSScriptRoot "build"
if(Test-Path $Scratch){throw "Use a fresh scratch directory. Move the previous build before rebuilding."}
New-Item -ItemType Directory -Path $Scratch | Out-Null
foreach($n in "EdgeGuard.java","WaypointGuardCheck.java","EdgeCleanupCheck.java"){Copy-Item -LiteralPath (Join-Path $PSScriptRoot $n) -Destination $Scratch}
$dependencies=Get-Content (Join-Path $PSScriptRoot "libraries.txt") | ForEach-Object {(Resolve-Path -LiteralPath (Join-Path $Libraries $_)).Path}
Push-Location -LiteralPath $Scratch
try {
$Expected = '30BFB73A7953397C86AC51B3845FA8501AFC170DFCEF34260F81FCCD33D23118'
$Name = 'folkways-core-neoforge-1.21.1-0.1.0-nightly.9c4de81.jar'
$Entry = 'io/github/izakyl/folkways/core/travel/internal/graph/EdgeTerrain.class'
$Asm = "$Libraries/org/ow2/asm/asm/9.10.1/asm-9.10.1.jar"
if ((Get-FileHash -LiteralPath $InputJar).Hash -ne $Expected) { throw 'Input hash mismatch' }
$Out = Join-Path $Scratch "candidate/$Name"
if ($InputJar -eq $Out) { throw 'Refuse self replacement' }
[void][IO.Directory]::CreateDirectory((Split-Path -Parent $Out))
function Get-EntryHash($EntryValue) {
    $stream = $EntryValue.Open()
    try { [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)) }
    finally { $stream.Dispose() }
}
$Original=[IO.Compression.ZipFile]::OpenRead($InputJar)
try {
    if ($Original.Entries.FullName -match '^META-INF/[^/]+\.(SF|RSA|DSA|EC)$') { throw 'Jar is signed' }
    $st = $Original.GetEntry($Entry).Open()
    $outFile = [IO.File]::Create("$Scratch/EdgeTerrain.before.class")
    try { $st.CopyTo($outFile) } finally { $outFile.Dispose(); $st.Dispose() }
    & "$JdkBin/javac.exe" -proc:none -cp $Asm EdgeGuard.java
    & "$JdkBin/java.exe" -Xverify:all -cp ".;$Asm" EdgeGuard
    [IO.File]::Copy($InputJar, $Out, $true)
    $Zip=[IO.Compression.ZipFile]::Open($Out,[IO.Compression.ZipArchiveMode]::Update)
    try {
        $st=$Zip.GetEntry($Entry).Open()
        try { $st.SetLength(0); $st.Write([IO.File]::ReadAllBytes("$Scratch/EdgeTerrain.after.class")) }
        finally { $st.Dispose() }
    } finally { $Zip.Dispose() }
    $Final=[IO.Compression.ZipFile]::OpenRead($Out)
    try {
        if ($Final.Entries.Count -ne $Original.Entries.Count) { throw 'Entry count differs' }
        $changed = @(for ($i=0;$i -lt $Original.Entries.Count;$i++) {
            $a=$Original.Entries[$i]
            $b=$Final.Entries[$i]
            if ($a.FullName -cne $b.FullName) { throw 'Entry name differs' }
            if ((Get-EntryHash $a) -ne (Get-EntryHash $b)) { $a.FullName }
        })
        if ($changed.Count -ne 1 -or $changed[0] -cne $Entry) { throw 'Unexpected content differences' }
        [ordered]@{source=$Expected;candidate=(Get-FileHash -LiteralPath $Out).Hash;entries=$Final.Entries.Count;changed=$changed;before=(Get-EntryHash $Original.GetEntry($Entry));after=(Get-EntryHash $Final.GetEntry($Entry))} | ConvertTo-Json | Tee-Object -FilePath hashes.json
    } finally { $Final.Dispose() }
} finally { $Original.Dispose() }
& "$JdkBin/javap.exe" -p -l -c -cp $Out io.github.izakyl.folkways.core.travel.internal.graph.EdgeTerrain | Set-Content EdgeTerrain.after.txt

$cp = $dependencies -join [IO.Path]::PathSeparator
$fixture = Join-Path $Scratch "fixture"
& "$JdkBin/javac.exe" -proc:none -d $fixture -cp "$InputJar;$cp" EdgeCleanupCheck.java WaypointGuardCheck.java
$class="io.github.izakyl.folkways.core.travel.internal.graph"
& "$JdkBin/java.exe" -Xverify:all -cp "$fixture;$InputJar;$cp" "$class.WaypointGuardCheck" baseline $InputJar
& "$JdkBin/java.exe" -Xverify:all -cp "$fixture;$Out;$cp" "$class.WaypointGuardCheck" candidate $Out
foreach($case in "normal","no-section","no-cell","mixed") {
    & "$JdkBin/java.exe" -Xverify:all -cp "$fixture;$Out;$cp" "$class.EdgeCleanupCheck" $case
}
Write-Host "Verified isolated candidate: $Out"
} finally { Pop-Location }

