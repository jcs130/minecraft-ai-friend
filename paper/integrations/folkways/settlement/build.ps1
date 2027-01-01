param(
    [Parameter(Mandatory)][string]$NeoForgeLibraries,
    [Parameter(Mandatory)][string[]]$Dependencies,
    [Parameter(Mandatory)][string]$Output,
    [string]$Jdk = 'E:/MC/jdk/jdk-21.0.12.1+1'
)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $Output) { throw 'Output must be a new directory' }
$destination = [IO.Directory]::CreateDirectory($Output).FullName
$classes = [IO.Directory]::CreateDirectory((Join-Path $destination 'classes')).FullName
$libraries = Get-ChildItem -LiteralPath $NeoForgeLibraries -Recurse -File -Filter '*.jar' |
    Where-Object Name -NotMatch '(installer|unpacked|-slim|-extra)'
$classpath = @($Dependencies | ForEach-Object { (Resolve-Path -LiteralPath $_).Path }) + @($libraries.FullName)
$sources = Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'src') -Recurse -File -Filter '*.java'
$argfile = Join-Path $destination 'javac.args'
$lines = @('--release', '21', '-encoding', 'UTF-8', '-proc:none', '-classpath',
    ('"' + ($classpath -join ';').Replace('\','/') + '"'),
    '-d', ('"' + $classes.Replace('\','/') + '"')) +
    @($sources | ForEach-Object { '"' + $_.FullName.Replace('\','/') + '"' })
[IO.File]::WriteAllLines($argfile, $lines, [Text.UTF8Encoding]::new($false))
& (Join-Path $Jdk 'bin/javac.exe') "@$argfile"
if ($LASTEXITCODE -ne 0) { throw "javac failed with exit $LASTEXITCODE" }
$artifact = Join-Path $destination 'qiandeng-folkways-settlement-0.1.4.jar'
& (Join-Path $Jdk 'bin/jar.exe') --create --file $artifact -C $classes . `
    -C (Join-Path $PSScriptRoot 'resources') . -C (Split-Path $PSScriptRoot -Parent) resident-cohort.json
if ($LASTEXITCODE -ne 0) { throw "jar failed with exit $LASTEXITCODE" }
Get-FileHash -LiteralPath $artifact -Algorithm SHA256
