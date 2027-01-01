# Dot-source this file from Windows PowerShell 5.1 or PowerShell 7.
# Discovery is read-only. It never starts Steam, the game, or a mod installer.

function Test-SkyNetPath {
    param([string]$Path, [switch]$Directory)

    # A perfectly ordinary file can live below a directory junction.
    try {
        $item = [IO.File]::GetAttributes($Path)
        if ([bool]($item -band [IO.FileAttributes]::Directory) -ne [bool]$Directory) { return $false }
        while ($true) {
            if ($item -band [IO.FileAttributes]::ReparsePoint) { return $false }
            $Path = [IO.Path]::GetDirectoryName($Path)
            if (!$Path) { return $true }
            $item = [IO.File]::GetAttributes($Path)
        }
    } catch { return $false }
}

function Get-SkyNetGamePath {
    param([string]$Path)
    if ($Path -notmatch '^[a-z]:[\\/]') { return }
    try {
        $root = [IO.Path]::GetFullPath($Path).TrimEnd('\')
        $assets = "$root\Sea Power_Data\StreamingAssets"
        $info = "$root\Sea Power_Data\app.info"
        if (!(Test-SkyNetPath "$root\Sea Power.exe") -or
            !(Test-SkyNetPath $assets -Directory) -or !(Test-SkyNetPath $info)) { return }
        $lines = [IO.File]::ReadAllLines($info)
        if ($lines.Length -ne 2 -or $lines[0] -cne 'Triassic Games' -or $lines[1] -cne 'Sea Power') { return }

        # Enumerate by exact name to catch a dangling link as well as a live one.
        if ([IO.Directory]::GetFileSystemEntries($assets, 'dsh-spmcp').Length -and
            !(Test-SkyNetPath "$assets\dsh-spmcp" -Directory)) { return }
        return $root
    } catch { return }
}

function Get-SkyNetSteamLibraries {
    param([string]$SteamDirectory)
    if ($SteamDirectory) {
        # An explicit test or portable Steam root must not fall back to the registry.
        $roots = @($SteamDirectory)
    } else {
        $roots = @(
            [Microsoft.Win32.Registry]::GetValue('HKEY_CURRENT_USER\Software\Valve\Steam', 'SteamPath', $null)
            [Microsoft.Win32.Registry]::GetValue('HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Valve\Steam', 'InstallPath', $null)
            [Microsoft.Win32.Registry]::GetValue('HKEY_LOCAL_MACHINE\SOFTWARE\Valve\Steam', 'InstallPath', $null)
            [IO.Path]::Combine([Environment]::GetFolderPath('ProgramFilesX86'), 'Steam')
            "$env:ProgramFiles\Steam"
        )
    }
    foreach ($root in ($roots | Select-Object -Unique)) {
        if ($root -notmatch '^[a-z]:[\\/]') { continue }
        $root
        $vdf = "$root\steamapps\libraryfolders.vdf"
        if (!(Test-SkyNetPath $vdf)) { continue }
        # Current VDF uses "path", older Steam versions used numeric keys.
        foreach ($line in [IO.File]::ReadAllLines($vdf)) {
            if ($line -match '^\s*"(?:path|\d+)"\s+"([a-z]:[\\/][^"]*)"') {
                $Matches[1].Replace('\\', '\')
            }
        }
    }
}

function Resolve-SeaPowerGame {
    [CmdletBinding()]
    param([string]$GameDirectory, [string]$SteamDirectory)

    if ($GameDirectory) {
        $game = Get-SkyNetGamePath $GameDirectory
        if ($game) { return $game }
        throw "Invalid Sea Power folder '$GameDirectory'. Choose the absolute, unlinked game folder containing Sea Power.exe, Sea Power_Data\app.info and StreamingAssets."
    }

    # Prefer manifests across *all* libraries over a stray copy in the first.
    $fallback = @()
    foreach ($library in (Get-SkyNetSteamLibraries $SteamDirectory | Select-Object -Unique)) {
        $apps = "$library\steamapps"
        $acf = "$apps\appmanifest_1286220.acf"
        if (![IO.File]::Exists($acf)) {
            $fallback += "$apps\common\Sea Power"
            continue
        }
        if (!(Test-SkyNetPath $acf)) { continue }
        $manifest = [IO.File]::ReadAllText($acf)
        if ($manifest -notmatch '"appid"\s+"1286220"' -or
            $manifest -notmatch '"installdir"\s+"([^"\\/:*?<>|\r\n]+)"') { continue }
        $folder = $Matches[1]
        if ($folder -match '[. ]$') { continue }
        $game = Get-SkyNetGamePath "$apps\common\$folder"
        if ($game) { return $game }
    }
    foreach ($candidate in $fallback) {
        $game = Get-SkyNetGamePath $candidate
        if ($game) { return $game }
    }
    throw 'Sea Power was not found in Steam libraries. Specify -GameDirectory with the absolute game folder.'
}

function Get-SeaPowerLoader {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$GameDirectory)

    $game = Resolve-SeaPowerGame -GameDirectory $GameDirectory
    $assets = "$game\Sea Power_Data\StreamingAssets"
    $bep = "$game\BepInEx"
    $core = (Test-SkyNetPath "$game\winhttp.dll") -and
            (Test-SkyNetPath "$game\doorstop_config.ini") -and
            (Test-SkyNetPath "$bep\core\BepInEx.dll") -and
            (Test-SkyNetPath "$bep\core\BepInEx.Preloader.dll") -and
            (Test-SkyNetPath "$bep\core\0Harmony.dll")
    $keelRoots = @("$assets\SeaPowerKeel")
    $anchorRoots = @("$assets\AnchorChain")
    $common = [IO.Directory]::GetParent($game)
    if ($common.Name -eq 'common' -and $common.Parent.Name -eq 'steamapps') {
        $workshop = "$($common.Parent.FullName)\workshop\content\1286220"
        $keelRoots += "$workshop\3835527459"
        $anchorRoots += "$workshop\3380210757"
    }

    # Workshop downloads and a bridge's private API copy alone cannot start a loader.
    $keel = $false
    if (Test-SkyNetPath "$bep\plugins\SeaPowerKeel.Stub.dll") {
        foreach ($dir in $keelRoots) {
            if ((Test-SkyNetPath "$dir\SeaPowerKeel.dll") -and (Test-SkyNetPath "$dir\lib\AnchorChain.keel.bin")) {
                $keel = $true
                break
            }
        }
    }
    $anchor = $false
    if (Test-SkyNetPath "$bep\plugins\AnchorChain.Preloader.dll") {
        foreach ($dir in $anchorRoots) {
            if (Test-SkyNetPath "$dir\AnchorChain.dll") {
                $anchor = $true
                break
            }
        }
    }
    # These flags describe files only. The in-game Mods selection and running
    # process must be checked separately.
    [pscustomobject]@{
        Keel = $keel
        AnchorChain = $anchor
        BepInEx = $core
        # Commander is a BepInEx plugin. Keel can install the loader for the user.
        Ready = $core
    }
}
