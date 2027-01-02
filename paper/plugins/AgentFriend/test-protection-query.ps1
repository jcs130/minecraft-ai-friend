param(
    [string]$ServerRoot = 'E:/MC/server',
    [string]$PluginJar = (Join-Path $PSScriptRoot 'AgentFriend-0.4.89-land-boards.jar')
)
$ErrorActionPreference = 'Stop'
$protectionRoot = $PSScriptRoot
$protectionJava = 'E:/MC/jdk/jdk-21.0.12.1+1/bin'
$protectionBuild = Join-Path $protectionRoot 'build-0.4.40-tests'
New-Item -ItemType Directory -Path $protectionBuild -Force | Out-Null
$protectionLibraries = (Get-ChildItem -LiteralPath (Join-Path $ServerRoot 'libraries') -Recurse -File -Filter '*.jar' | ForEach-Object {$_.FullName}) -join ';'
$protectionClasspath = "$PluginJar;$protectionLibraries"
$tests = @('ProtectionQueryTest', 'PublicFarmTest')
$sources = $tests | ForEach-Object { Join-Path $protectionRoot "tests/org/afuhome/agentfriend/$_.java" }
# The complete isolated Paper class path can exceed the Windows command line limit.
$runArgs = Join-Path $protectionBuild 'classpath.args'
[IO.File]::WriteAllLines($runArgs, @('-cp', ('"{0};{1}"' -f $protectionBuild, $protectionClasspath).Replace('\', '/')), [Text.UTF8Encoding]::new($false))
& (Join-Path $protectionJava 'javac.exe') -proc:none -encoding UTF-8 "@$runArgs" -d $protectionBuild $sources
if ($LASTEXITCODE -ne 0) { throw 'Protection query test compilation failed' }
foreach ($name in $tests) {
    & (Join-Path $protectionJava 'java.exe') "@$runArgs" "org.afuhome.agentfriend.$name"
    if ($LASTEXITCODE -ne 0) { throw "$name failed" }
}
