#requires -Version 7.4
# Prefer the interpreter chosen by Install.bat only for its own installed tree.
# A source checkout uses the developer's Python as before.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$path = Join-Path (Split-Path -Parent $root) 'install.json'
if (Test-Path -LiteralPath $path -PathType Leaf) {
    $state = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
    if ($state.root -and $state.root.TrimEnd('\') -eq $root -and $state.python) {
        if (-not [IO.Path]::IsPathFullyQualified($state.python) -or -not [IO.File]::Exists($state.python)) {
            throw 'The installed Python runtime is missing. Run Install.bat again.'
        }
        return $state.python
    }
}
return (Get-Command python -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
