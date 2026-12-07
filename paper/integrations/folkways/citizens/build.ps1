param(
    [Parameter(Mandatory)][string]$ApiClasspath,
    [Parameter(Mandatory)][string]$CitizensJar,
    [Parameter(Mandatory)][string]$Output,
    [string]$Jdk = 'E:/MC/jdk/jdk-21.0.12.1+1'
)

$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $Output) { throw 'Output must be a new directory' }
$destination = [IO.Directory]::CreateDirectory($Output).FullName
$classes = [IO.Directory]::CreateDirectory((Join-Path $destination 'classes')).FullName
$citizens = (Resolve-Path -LiteralPath $CitizensJar).Path
$classpath = ($ApiClasspath + ';' + $citizens).Replace('\','/')
$sources = Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'src') -Recurse -File -Filter '*.java'
$argFile = Join-Path $destination 'javac.args'
@('--release','21','-proc:none','-encoding','UTF-8','-classpath',('"' + $classpath + '"'),
    '-d',('"' + $classes.Replace('\','/') + '"')) + @(
        $sources | ForEach-Object { '"' + $_.FullName.Replace('\','/') + '"' }
) | Set-Content -LiteralPath $argFile -Encoding utf8NoBOM
& (Join-Path $Jdk 'bin/javac.exe') "@$argFile"
if ($LASTEXITCODE -ne 0) { throw "javac exited $LASTEXITCODE" }
$artifact = Join-Path $destination 'FolkwaysCitizens-0.1.4-resident-registry.jar'
& (Join-Path $Jdk 'bin/jar.exe') --create --file $artifact -C $classes . -C (Join-Path $PSScriptRoot 'resources') .
if ($LASTEXITCODE -ne 0) { throw "jar exited $LASTEXITCODE" }
Get-FileHash -Algorithm SHA256 -LiteralPath $artifact
