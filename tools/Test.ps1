#requires -Version 7.4
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$python = (Get-Command python.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
foreach ($component in @('bridge', 'commander', 'headless', '.')) {
    $suite = if ($component -eq 'bridge') { 'test' } else { 'tests' }
    Write-Host "Testing $component"
    Push-Location -LiteralPath (Join-Path $root $component)
    try {
        & $python -X utf8 -B -m unittest discover -s $suite -p 'test_*.py'
        if ($LASTEXITCODE) { throw "Tests failed in $component" }
    } finally { Pop-Location }
}
