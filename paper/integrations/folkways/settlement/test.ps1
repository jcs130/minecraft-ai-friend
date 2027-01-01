param([string]$Jdk = 'E:/MC/jdk/jdk-21.0.12.1+1')
$ErrorActionPreference = 'Stop'
$testRoot = [IO.Directory]::CreateTempSubdirectory('qd-farm-')
$path = 'qiandeng/folkways/settlement'
try {
    & (Join-Path $Jdk 'bin/javac.exe') --release 21 -proc:none -encoding UTF-8 -d $testRoot.FullName `
        (Join-Path $PSScriptRoot "src/$path/FoodRules.java") `
        (Join-Path $PSScriptRoot "tests/$path/FoodRulesTest.java")
    if ($LASTEXITCODE -ne 0) { throw 'FoodRulesTest compilation failed' }
    & (Join-Path $Jdk 'bin/java.exe') -cp $testRoot.FullName qiandeng.folkways.settlement.FoodRulesTest
    if ($LASTEXITCODE -ne 0) { throw 'FoodRulesTest failed' }
} finally {
    $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
    if ($testRoot.Parent.FullName -eq $temp -and $testRoot.Name -like 'qd-farm-*') {
        Remove-Item -LiteralPath $testRoot.FullName -Recurse -Force
    }
}
