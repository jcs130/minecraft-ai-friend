[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$CorticoRoot,
    [Parameter(Mandatory)][string]$DeploymentRoot,
    [Parameter(Mandatory)][string]$Python,
    [Parameter(Mandatory)][string]$SeatConfig,
    [switch]$PrepareOnly,
    [switch]$Paused
)

$ErrorActionPreference = 'Stop'
$cortico = (Resolve-Path -LiteralPath $CorticoRoot).Path
$pythonFile = (Resolve-Path -LiteralPath $Python).Path
$seatFile = (Resolve-Path -LiteralPath $SeatConfig).Path
$runtime = [IO.Path]::GetFullPath($DeploymentRoot)
$extensionDir = Join-Path $runtime 'extensions'
$instance = Join-Path $runtime 'kirito'
$endpoint = Join-Path $runtime 'providers/litellm-qwen-flash'
$node = (Get-Command node -ErrorAction Stop).Source

function Install-InitialText([string]$Destination, [string]$Content) {
    if (Test-Path -LiteralPath $Destination) { return }
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Destination))
    $stream = [IO.File]::Open($Destination, 'CreateNew', 'Write', 'None')
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($Content)
        $stream.Write($bytes, 0, $bytes.Length)
    } finally {
        $stream.Dispose()
    }
}

$package = Get-Content -LiteralPath (Join-Path $cortico 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($package.name -ne 'cortico' -or $package.version -ne '0.2.20') {
    throw 'This example requires the official Cortico v0.2.20 checkout.'
}
& $node -e "if (typeof require('node:module').registerHooks !== 'function') process.exit(1)"
if ($LASTEXITCODE -ne 0) { throw 'Node 24 LTS or a Node 22 release with registerHooks is required.' }

$seat = Get-Content -LiteralPath $seatFile -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($field in 'bodyId','ownerId','name','serverId','endpoint','tokenFile','journalDirectory') {
    if ($seat.$field -isnot [string] -or [string]::IsNullOrWhiteSpace($seat.$field) -or $seat.$field.StartsWith('<')) {
        throw "The private Numen seat is missing a value for $field."
    }
}
if ($seat.name -cne 'Kirito' -or $seat.serverId -cne 'qiandengji') {
    throw 'The Numen seat must identify the existing Kirito in Qiandengji.'
}

$instanceConfig = Join-Path $instance 'config.json'
$example = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'kirito/config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$example.worlds.numen.python = $pythonFile
$example.worlds.numen.bridgeConfig = $seatFile
Install-InitialText $instanceConfig ($example | ConvertTo-Json -Depth 12)
$config = Get-Content -LiteralPath $instanceConfig -Raw -Encoding UTF8 | ConvertFrom-Json
if ($config.worlds.numen.python -ine $pythonFile -or $config.worlds.numen.bridgeConfig -ine $seatFile) {
    throw 'The existing deployment points at a different Python interpreter or Numen seat.'
}
if ($config.worlds.minecraft.enabled -or $config.worlds.mymc.enabled -or $config.worlds.'mymc-lite'.enabled) {
    throw 'Disable the other Minecraft World before using this Numen deployment.'
}

foreach ($name in 'deployment.json','prompts/ORIENTATION.md') {
    $content = Get-Content -LiteralPath (Join-Path $PSScriptRoot "kirito/$name") -Raw -Encoding UTF8
    Install-InitialText (Join-Path $instance $name) $content
}
$providerContent = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'providers/litellm-qwen-flash/config.json') -Raw -Encoding UTF8
Install-InitialText (Join-Path $endpoint 'config.json') $providerContent
Install-InitialText (Join-Path $extensionDir 'package.json') (@{private=$true;packageManager=$package.packageManager} | ConvertTo-Json -Compress)
Install-InitialText (Join-Path $extensionDir 'pnpm-workspace.yaml') 'packages: []'

if ($PrepareOnly) { Write-Output 'Kirito deployment prepared.'; exit 0 }

$identity = Get-Content -LiteralPath (Join-Path $instance 'deployment.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($identity.bot -ne 'cormini') { throw 'The existing deployment does not use the official Cormini bot.' }
if (-not $config.worlds.numen.enabled) { throw 'Enable worlds.numen for this deployment before starting it.' }
if (-not (Test-Path -LiteralPath (Join-Path $extensionDir 'node_modules/cortico-world-numen/package.json') -PathType Leaf)) {
    throw 'Install cortico-world-numen in this deployment root extensions directory first.'
}
if (-not (Test-Path -LiteralPath $seat.tokenFile -PathType Leaf)) { throw 'The private Numen token file is missing.' }
& $pythonFile -B -c "import agent_mc_harness.body.hosted_mcp"
if ($LASTEXITCODE -ne 0) { throw 'Install the compatible agent-mc-harness package into the selected Python environment.' }
if ($config.activeProvider -eq 'litellm-qwen-flash' -and -not $env:KIRITO_LITELLM_API_KEY -and
        -not (Test-Path -LiteralPath (Join-Path $endpoint '.env') -PathType Leaf)) {
    throw 'Configure the scoped LiteLLM key before starting Kirito.'
}

$previousHome = $env:CORTICO_HOME
$previousExtensions = $env:CORTICO_EXTENSIONS_DIR
$previousPause = $env:CORTICO_START_PAUSED
$previousBrowser = $env:CORTICO_OPEN_BROWSER
Push-Location -LiteralPath $cortico
try {
    $env:CORTICO_HOME = $runtime
    $env:CORTICO_EXTENSIONS_DIR = $extensionDir
    $env:CORTICO_START_PAUSED = if ($Paused) { '1' } else { '0' }
    $env:CORTICO_OPEN_BROWSER = '0'
    & $node (Join-Path $cortico 'bin/cortico.mjs') kirito --host=127.0.0.1
    if ($LASTEXITCODE -ne 0) { throw "Cortico exited with code $LASTEXITCODE." }
} finally {
    Pop-Location
    $env:CORTICO_HOME = $previousHome
    $env:CORTICO_EXTENSIONS_DIR = $previousExtensions
    $env:CORTICO_START_PAUSED = $previousPause
    $env:CORTICO_OPEN_BROWSER = $previousBrowser
}
