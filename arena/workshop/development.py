"""Maintain a local Sea Power copy and Proton prefix for Linux development."""
import argparse
from contextlib import contextmanager, nullcontext
import fcntl
import hashlib
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
from urllib.request import urlopen
from zipfile import ZipFile

from development_memory import wait_with_memory_log
from package import ROOT, NODE, NODE_ZIP_SHA256, stage


MARKER = 'commander-development.json'
MOD = Path('Sea Power_Data/StreamingAssets/SeaPowerCommander')
PORT = 34732
BEP = 'BepInEx_win_x64_5.4.23.2.zip'
BEP_SHA256 = 'f752ce4e838f4c305b9da1404b6745f2cff23b8bfd494f79f0c84d0a01f59b46'
VIDEO_OVERRIDE_RESTORE = Path('cache/video-override-restore.json')
VIDEO_OVERRIDE_SECTION = 'VideoSettings'
VIDEO_OVERRIDE_VALUES = {
    'ScreenWidth': '2560',
    'ScreenHeight': '1440',
    'FullscreenMode': 'ExclusiveFullScreen',
    'RefreshRateNumerator': '0',
    'RefreshRateDenominator': '0',
}
UNITY_REG_KEY = r'HKCU\Software\Triassic Games\Sea Power'
UNITY_REG_HEADER = r'HKEY_CURRENT_USER\Software\Triassic Games\Sea Power'
UNITY_REG_PREFIXES = ('Screenmanager ', 'UnitySelectMonitor')
MONITOR_LINE = re.compile(
    r'^\s*\d+:\s+(?P<flags>[+*]*)(?P<name>\S+)\s+'
    r'(?P<width>\d+)(?:/\d+)?x(?P<height>\d+)(?:/\d+)?(?P<x>[+-]\d+)(?P<y>[+-]\d+)'
)
REG_VALUE_LINE = re.compile(r'^\s+(.+?)\s{2,}(REG_\w+)\s{2,}(.+?)\s*$')


def fail(message):
    raise SystemExit(message)


def checked_archive(cache, name, url, digest, supplied):
    path = cache / name
    if not path.exists():
        if supplied:
            shutil.copyfile(supplied, path)
        else:
            print(f'Downloading {name} for the development environment.', flush=True)
            with urlopen(url, timeout=60) as response, path.open('xb') as dest:
                shutil.copyfileobj(response, dest)
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        fail(f'Unexpected SHA-256 for {path.name}.')
    return path


def copy_stock(source, target):
    # Copy, never hardlink into a writable game. Only take shipped game trees,
    # not Steam's BepInEx, local mods, user missions, logs or recordings.
    target.mkdir()
    for name in ('Sea Power.exe', 'UnityPlayer.dll', 'UnityCrashHandler64.exe', 'crashpad_handler.exe',
                 'crashpad_wer.dll', 'sentry-native.dll', 'Sea_Power_EULA.pdf', 'changelog.txt', 'D3D12', 'MonoBleedingEdge'):
        subprocess.run(['cp', '-RL', '--reflink=auto', '--', source / name, target / name], check=True)
    data = target / 'Sea Power_Data'
    (data / 'StreamingAssets').mkdir(parents=True)
    # This layout corresponds to the game fingerprint checked by the packager.
    unity_files = ('app.info', 'boot.config', 'globalgamemanagers*', 'level[0-9]*',
                   'resources.assets*', 'resources.resource', 'sharedassets*',
                   'RuntimeInitializeOnLoads.json', 'ScriptingAssemblies.json', 'Managed', 'Plugins', 'Resources')
    assets = ('original', 'EntityScenes', 'UnityServicesProjectConfiguration.json', 'changelog.txt', 'Sea_Power_EULA.pdf')
    for dest, patterns in ((data, unity_files), (data / 'StreamingAssets', assets)):
        base = source / dest.relative_to(target)
        for pattern in patterns:
            for path in base.glob(pattern):
                subprocess.run(['cp', '-RL', '--reflink=auto', '--', path, dest / path.name], check=True)


def install_keel(keel, game):
    assets = game / 'Sea Power_Data/StreamingAssets'
    shutil.copytree(keel, assets / 'SeaPowerKeel')
    plugins = game / 'BepInEx/plugins'
    plugins.mkdir(exist_ok=True)
    shutil.copy(keel / 'copy-to-BepInEx-plugins/SeaPowerKeel.Stub.dll', plugins)
    patcher = keel / 'SeaPowerKeel.Patcher.dll'
    if patcher.is_file():
        patchers = game / 'BepInEx/patchers'
        patchers.mkdir(exist_ok=True)
        shutil.copy(patcher, patchers)


def extract_bepinex(bep, game):
    with ZipFile(bep) as archive:
        for name in archive.namelist():
            if name in ('winhttp.dll', 'doorstop_config.ini') or name.startswith('BepInEx/core/'):
                archive.extract(name, game)


def setup(root, args):
    if root.exists():
        config = configuration(root)
        if args.game_dir and config['source'] != str(args.game_dir.resolve()):
            fail('This environment was created from another game. Choose a new SPAI_DEV_ROOT.')
        print(f'Reusing {root}. Use npm run dev:deploy to install a new build.')
        return
    steam = args.steam.resolve()
    source = (args.game_dir or steam / 'steamapps/common/Sea Power').resolve()
    if 'steamapps' in root.parts or root.is_relative_to(steam) or root.is_relative_to(source) or source.is_relative_to(root):
        fail('The development environment must be separate from Steam and the source game.')
    if not (source / 'Sea Power.exe').is_file(): fail('Pass --game-dir pointing at the installed Sea Power directory (read-only source).')
    keel = source.parents[1] / 'workshop/content/1286220/3835527459'
    if not (keel / 'SeaPowerKeel.dll').is_file(): fail(f'Keel subscription not found: {keel}')
    proton = (args.proton or steam / 'steamapps/common/Proton - Experimental/proton').resolve()
    runtime = (args.runtime or steam / 'steamapps/common/SteamLinuxRuntime_4/run').resolve()
    if not all(p.is_file() for p in (proton, runtime)): fail('Pass --proton and --runtime for the installed Proton and Steam Linux Runtime executables.')
    root.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root.parent, prefix='.commander-setup-') as tmp:
        env = Path(tmp) / 'environment'
        env.mkdir(mode=0o700)
        cache = env / 'cache'
        cache.mkdir()
        node = checked_archive(cache, NODE+'.zip', f'https://nodejs.org/dist/v24.22.3/{NODE}.zip', NODE_ZIP_SHA256, args.node_zip)
        bep = checked_archive(cache, BEP, f'https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.2/{BEP}', BEP_SHA256, args.bepinex_zip)
        game = env / 'Sea Power'
        copy_stock(source, game)
        extract_bepinex(bep, game)
        install_keel(keel, game)
        discovery = game / 'BepInEx/config/SeaPowerCompanion'
        discovery.mkdir(parents=True, mode=0o700)
        (discovery/'enabled').write_text('companion discovery v1\n')
        stage(game/MOD, node, game, game/'BepInEx/core', development=True)
        for name in ('compatdata', 'data', 'config'):
            (env / name).mkdir()
        (env/MARKER).write_text(json.dumps(dict(version=1, root=str(root), source=str(source), steam=str(steam),
                                                proton=str(proton), runtime=str(runtime)), indent=2)+'\n')
        env.rename(root)
    print(f'Development environment ready: {root}')


def copy_preserved_entry(entry, dest):
    if entry.is_symlink():
        os.symlink(os.readlink(entry), dest)
    elif entry.is_dir():
        subprocess.run(['cp', '-a', '--reflink=auto', '--', entry, dest], check=True)
    else:
        shutil.copy2(entry, dest)


def sync(root, config):
    source = Path(config['source']).resolve()
    if not (source / 'Sea Power.exe').is_file():
        fail(f'Source game not found: {source}')
    keel = source.parents[1] / 'workshop/content/1286220/3835527459'
    if not (keel / 'SeaPowerKeel.dll').is_file():
        fail(f'Keel subscription not found: {keel}')
    target = root / 'Sea Power'
    with exclusive(root, 'game'), exclusive(root, 'host'), tempfile.TemporaryDirectory(dir=root, prefix='.sync-') as tmp:
        bep = checked_archive(root / 'cache', BEP, f'https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.2/{BEP}', BEP_SHA256, None)
        staged = Path(tmp) / 'Sea Power'
        previous = Path(tmp) / 'previous'
        copy_stock(source, staged)
        extract_bepinex(bep, staged)
        install_keel(keel, staged)
        # Preserve sandbox BepInEx config, user data, Commander and any unrelated local mods/plugins.
        if (target / 'BepInEx/config').is_dir():
            shutil.copytree(target / 'BepInEx/config', staged / 'BepInEx/config', symlinks=True, dirs_exist_ok=True)
        for rel, skip in (('BepInEx/plugins', {'SeaPowerKeel.Stub.dll'}),
                          ('BepInEx/patchers', {'SeaPowerKeel.Patcher.dll'})):
            old_dir = target / rel
            if old_dir.is_dir():
                dest_dir = staged / rel
                dest_dir.mkdir(exist_ok=True)
                for entry in old_dir.iterdir():
                    if entry.name in skip:
                        continue
                    dest = dest_dir / entry.name
                    if dest.exists() or dest.is_symlink():
                        continue
                    copy_preserved_entry(entry, dest)
        old_assets = target / 'Sea Power_Data/StreamingAssets'
        new_assets = staged / 'Sea Power_Data/StreamingAssets'
        if old_assets.is_dir():
            for entry in old_assets.iterdir():
                dest = new_assets / entry.name
                if dest.exists() or dest.is_symlink():
                    continue
                copy_preserved_entry(entry, dest)
        target.rename(previous)
        try:
            staged.rename(target)
        except BaseException:
            previous.rename(target)
            raise
    print(f'Development game and Keel synced from {source}: {target}')


def configuration(root):
    marker = root / MARKER
    if not marker.is_file() or marker.is_symlink():
        fail(f'Not a managed developer environment: {root}. Run npm run dev:setup.')
    config = json.loads(marker.read_text())
    if config.get('version') != 1 or config.get('root') != str(root): fail('Development environment marker mismatch.')
    source, steam = Path(config['source']).resolve(), Path(config['steam']).resolve()
    if 'steamapps' in root.parts or root.is_relative_to(steam) or root.is_relative_to(source) or source.is_relative_to(root):
        fail('Refusing to use Steam as a development environment.')
    for rel in ['Sea Power', Path('Sea Power')/MOD, 'Sea Power/BepInEx/config/SeaPowerCompanion', 'compatdata', 'cache', 'data', 'config']:
        path = root / rel
        if path.resolve() != path or not path.is_dir():
            fail(f'Missing or redirected developer path: {path}')
    if not (root/'Sea Power'/MOD/'.commander-development').is_file():
        fail('Missing the development mod marker; refusing to use an unknown installation.')
    return config


@contextmanager
def exclusive(root, name):
    with (root / (name+'.lock')).open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if name == 'game':
                fail('The development game or deployment is already running.')
            if name == 'publish':
                fail('A Workshop publisher is already running.')
            fail('The development companion is already in use. Open it from the running game or its existing browser tab.')
        yield


def deploy(root):
    game = root / 'Sea Power'
    target = game / MOD
    with exclusive(root, 'game'), tempfile.TemporaryDirectory(dir=root, prefix='.deploy-') as tmp:
        staged = Path(tmp) / 'SeaPowerCommander'
        previous = Path(tmp) / 'previous'
        stage(staged, root/'cache'/(NODE+'.zip'), game, game/'BepInEx/core', development=True)
        target.rename(previous)
        try:
            staged.rename(target)
        except BaseException:
            previous.rename(target)
            raise
    print(f'Development mod updated: {target}')


def _ini_section(line):
    stripped = line.strip()
    if len(stripped) >= 2 and stripped[0] == '[' and stripped[-1] == ']':
        return stripped[1:-1].strip()
    return None


def _ini_key_value(line):
    stripped = line.lstrip()
    if not stripped or stripped[0] in ';#' or '=' not in line:
        return None, None
    key, _, value = line.partition('=')
    return key.strip(), value


def read_ini_values(text, section, keys):
    target = section.lower()
    lookup = {key.lower(): key for key in keys}
    found_section, in_section = False, False
    values = {key: None for key in keys}
    for line in text.splitlines():
        name = _ini_section(line)
        if name is not None:
            in_section = name.lower() == target
            if in_section:
                found_section = True
        elif in_section:
            key, value = _ini_key_value(line)
            if key is not None and key.lower() in lookup:
                values[lookup[key.lower()]] = value
    return found_section, values


def patch_ini_values(text, section, updates, remove_empty_section=False):
    newline = '\r\n' if '\r\n' in text else '\n'
    ends_with_newline = not text or text.endswith(('\n', '\r'))
    lines = text.splitlines()
    target = section.lower()
    lookup = {key.lower(): key for key in updates}
    header_idx = next((i for i, line in enumerate(lines) if (_ini_section(line) or '').lower() == target), None)
    if header_idx is not None:
        end_idx = next((i for i in range(header_idx + 1, len(lines)) if _ini_section(lines[i]) is not None), len(lines))
        body, applied = [], set()
        for line in lines[header_idx + 1:end_idx]:
            key, _ = _ini_key_value(line)
            if key is not None and key.lower() in lookup:
                canon = lookup[key.lower()]
                if canon in applied:
                    continue
                applied.add(canon)
                value = updates[canon]
                if value is not None:
                    body.append(f'{canon}={value}')
            else:
                body.append(line)
        missing = [f'{key}={value}' for key, value in updates.items() if key not in applied and value is not None]
        if missing:
            insert_at = len(body)
            while insert_at > 0 and not body[insert_at - 1].strip():
                insert_at -= 1
            body[insert_at:insert_at] = missing
        if remove_empty_section and not any(line.strip() and not line.lstrip().startswith((';', '#')) for line in body):
            start = header_idx
            if start > 0 and not lines[start - 1].strip() and (end_idx == len(lines) or not lines[end_idx].strip()):
                start -= 1
            lines[start:end_idx] = []
        else:
            lines[header_idx + 1:end_idx] = body
    else:
        to_add = [f'{key}={value}' for key, value in updates.items() if value is not None]
        if to_add:
            if lines and lines[-1].strip():
                lines.append('')
            lines.extend([f'[{section}]', *to_add])
    result = newline.join(lines)
    if lines and ends_with_newline:
        result += newline
    return result


def write_text_atomic(path, text, mode=None):
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=f'.{path.name}.')
    tmp = Path(tmp_name)
    try:
        if mode is not None:
            os.fchmod(fd, mode)
        with os.fdopen(fd, 'w', encoding='utf-8', newline='') as out:
            out.write(text)
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def highest_resolution_monitor(xrandr_output=None, env=None):
    """Return Unity's 1-based -monitor index for the highest-resolution active display."""
    if xrandr_output is None:
        try:
            xrandr_output = subprocess.check_output(
                ['xrandr', '--listmonitors'], text=True, stderr=subprocess.DEVNULL, env=env, timeout=5
            )
        except (OSError, subprocess.SubprocessError):
            return None
    monitors, seen_rects = [], {}
    for line in xrandr_output.splitlines():
        match = MONITOR_LINE.match(line)
        if not match:
            continue
        width, height = int(match.group('width')), int(match.group('height'))
        rect = (int(match.group('x')), int(match.group('y')), width, height)
        primary = '*' in match.group('flags')
        if rect in seen_rects:
            if primary:
                idx = seen_rects[rect]
                monitors[idx] = (monitors[idx][0], monitors[idx][1], True)
            continue
        seen_rects[rect] = len(monitors)
        monitors.append((width, height, primary))
    if not monitors:
        return None
    # Match Wine winex11.drv (xrandr14_get_adapters): primary adapter is swapped to index 0.
    primary_index = next((i for i, monitor in enumerate(monitors) if monitor[2]), 0)
    if primary_index:
        monitors[0], monitors[primary_index] = monitors[primary_index], monitors[0]
    best = max(range(len(monitors)), key=lambda i: (monitors[i][0] * monitors[i][1], max(monitors[i][0], monitors[i][1]), -i))
    return best + 1


def exclusive_fullscreen_args(env=None, xrandr_output=None):
    monitor = highest_resolution_monitor(xrandr_output=xrandr_output, env=env)
    return [
        '-screen-fullscreen', '1',
        '-window-mode', 'exclusive',
        '-screen-width', VIDEO_OVERRIDE_VALUES['ScreenWidth'],
        '-screen-height', VIDEO_OVERRIDE_VALUES['ScreenHeight'],
        *(['-monitor', str(monitor)] if monitor is not None else []),
    ]


def parse_unity_display_registry(output):
    if UNITY_REG_HEADER.lower() not in output.lower():
        return None
    values = {}
    in_key = False
    for line in output.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.upper().startswith('HKEY_'):
            in_key = stripped.lower() == UNITY_REG_HEADER.lower()
            continue
        if not in_key:
            continue
        match = REG_VALUE_LINE.match(line)
        if not match:
            continue
        name, reg_type, data = match.group(1), match.group(2), match.group(3)
        if name.startswith(UNITY_REG_PREFIXES):
            values[name] = [reg_type, data]
    return values


def query_unity_display_registry(command, game, env):
    try:
        result = subprocess.run(
            [*command, 'runinprefix', 'reg.exe', 'query', UNITY_REG_KEY],
            cwd=game, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=15
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if result.returncode == 0:
        return parse_unity_display_registry(result.stdout)
    # Real Wine reg.exe exits non-zero with diagnostic text when the key does not exist yet.
    if (result.stderr or result.stdout).strip():
        return {}
    return None


def _reg_escape(text):
    return text.replace('\\', '\\\\').replace('"', '\\"')


def build_unity_registry_restore(saved, current):
    entries = []
    for name, pair in saved.items():
        if not isinstance(pair, list) or len(pair) != 2 or not name.isascii():
            continue
        reg_type, data = pair
        escaped = _reg_escape(name)
        if reg_type == 'REG_DWORD':
            try:
                entries.append(f'"{escaped}"=dword:{int(data, 0) & 0xffffffff:08x}')
            except ValueError:
                continue
        elif reg_type == 'REG_SZ' and isinstance(data, str) and data.isascii():
            entries.append(f'"{escaped}"="{_reg_escape(data)}"')
    for name in current:
        if name not in saved and name.isascii():
            entries.append(f'"{_reg_escape(name)}"=-')
    if not entries:
        return None
    return '\r\n'.join(['REGEDIT4', '', f'[{UNITY_REG_HEADER}]', *entries, '', ''])


def restore_unity_display_registry(command, game, env, cache, saved):
    current = query_unity_display_registry(command, game, env)
    if current is None:
        return
    script = build_unity_registry_restore(saved, current)
    if not script:
        return
    fd, tmp_name = tempfile.mkstemp(dir=cache, prefix='.video-restore-', suffix='.reg')
    tmp = Path(tmp_name)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'w', encoding='ascii', newline='') as out:
            out.write(script)
        win_path = 'Z:' + str(tmp).replace('/', '\\')
        subprocess.run(
            [*command, 'runinprefix', 'reg.exe', 'import', win_path],
            cwd=game, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15
        )
    except (OSError, subprocess.SubprocessError):
        pass
    finally:
        tmp.unlink(missing_ok=True)


def apply_video_override(root, settings, command, game, env):
    restore_path = root / VIDEO_OVERRIDE_RESTORE
    text = settings.read_text(encoding='utf-8', errors='replace')
    if not restore_path.exists():
        found_section, saved_video = read_ini_values(text, VIDEO_OVERRIDE_SECTION, VIDEO_OVERRIDE_VALUES)
        saved_registry = query_unity_display_registry(command, game, env)
        payload = {
            'version': 1,
            'created_section': not found_section,
            'video': saved_video,
            'registry': saved_registry,
        }
        write_text_atomic(restore_path, json.dumps(payload, indent=2) + '\n', mode=0o600)
    patched = patch_ini_values(text, VIDEO_OVERRIDE_SECTION, VIDEO_OVERRIDE_VALUES)
    write_text_atomic(settings, patched)


def restore_video_override(root, settings, command, game, env):
    restore_path = root / VIDEO_OVERRIDE_RESTORE
    if not restore_path.exists():
        return
    try:
        payload = json.loads(restore_path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        restore_path.unlink(missing_ok=True)
        return
    video = payload.get('video')
    if isinstance(video, dict) and settings.exists():
        updates = {key: video.get(key) for key in VIDEO_OVERRIDE_VALUES}
        text = settings.read_text(encoding='utf-8', errors='replace')
        restored = patch_ini_values(
            text, VIDEO_OVERRIDE_SECTION, updates, remove_empty_section=bool(payload.get('created_section'))
        )
        write_text_atomic(settings, restored)
    registry = payload.get('registry')
    if isinstance(registry, dict):
        restore_unity_display_registry(command, game, env, root / 'cache', registry)
    restore_path.unlink(missing_ok=True)


def launch(root, config, external, token, publisher=None, exclusive_fullscreen=False):
    game = root / 'Sea Power'
    prefix = root / 'compatdata'
    env = {k: v for k, v in os.environ.items() if not k.startswith(('SPAI_', 'COMPANION_', 'STEAM_COMPAT_', 'WINEPREFIX'))}
    env.update(STEAM_COMPAT_CLIENT_INSTALL_PATH=config['steam'], STEAM_COMPAT_DATA_PATH=str(prefix),
               STEAM_COMPAT_INSTALL_PATH=str(game), STEAM_COMPAT_SHADER_PATH=str(root/'cache/shaders'),
               DISABLE_VK_LAYER_VALVE_steam_fossilize_1='1', PRESSURE_VESSEL_VARIABLE_DIR=str(root/'cache/runtime'),
               PRESSURE_VESSEL_FILESYSTEMS_RW=str(root), SteamAppId='1286220', SteamGameId='1286220',
               WINEDLLOVERRIDES='winhttp=n,b', COMPANION_PORT=str(PORT), SPAI_DEV_INSTANCE=instance_id(root))
    command = [config['runtime'], '--', config['proton']]
    if external:
        env['SPAI_EXTERNAL_DEV_HOST'] = '1'
    elif token:
        fail('Scenario tickets are issued only by the external development host.')
    if token and (len(token) != 32 or any(c not in '0123456789abcdef' for c in token)):
        fail('Invalid scenario ticket.')
    # A capture-disabled game may not start its host until Commander is opened.
    # Reserve its slot through game exit, including that port-free interval.
    with exclusive(root, 'game'), (nullcontext() if external else exclusive(root, 'host')):
        (root/'cache/runtime').mkdir(exist_ok=True)
        (root/'cache/shaders').mkdir(exist_ok=True)
        if not external:
            with socket.socket() as sock:
                if sock.connect_ex(('127.0.0.1', PORT))==0: fail(f'Port {PORT} is occupied. If the development host is running, launch from its Play tab.')
        appdata = prefix/'pfx/drive_c/users/steamuser/AppData'
        settings = appdata/'LocalLow/Triassic Games/Sea Power/usersettings.ini'
        def verify_prefix_paths():
            for path in (settings, appdata/'Local/Sea Power Commander'):
                if not path.resolve().is_relative_to(prefix):
                    fail('Development data points outside the private Proton prefix.')
        verify_prefix_paths()
        # Initialize (or migrate after a Proton update) only this prefix. The
        # winepath helper does not dispatch the game through the Steam client.
        log_file = root/'cache/launcher.log'
        with log_file.open('w') as log:
            init = subprocess.run([*command, 'getcompatpath', str(game)], cwd=game, env=env, stdout=subprocess.DEVNULL, stderr=log)
        if init.returncode:
            fail(f'Proton could not initialize the development prefix (exit {init.returncode}); see {log_file}.')
        verify_prefix_paths()
        if not settings.exists():
            settings.parent.mkdir(parents=True,exist_ok=True)
            with settings.open('x') as out:
                out.write('[LoadOrder]\nNumberOfModFiles=2\nMod1Directory=SeaPowerKeel,True,0\nMod2Directory=SeaPowerCommander,True,0\n')
        # getcompatpath installed Proton's D3D11 renderer in the private prefix. runinprefix
        # skips Proton's DLL selection; Wine's builtin D3D11 cannot share webview textures.
        if not env.get('PROTON_USE_WINED3D') and not env.get('PROTON_USE_WINED3D11'):
            env['WINEDLLOVERRIDES'] += ';d3d11,dxgi=n,b'
        unity_args = []
        if publisher is None:
            if exclusive_fullscreen:
                apply_video_override(root, settings, command, game, env)
                unity_args = exclusive_fullscreen_args(env)
            else:
                restore_video_override(root, settings, command, game, env)
        # Proton's `run` wrapper passes the app through steam.exe, which can
        # reintroduce the real Steam library and shader-cache environment.
        args = [*command, 'runinprefix', str(game/'Sea Power.exe'), *(['--spai-scenario='+token] if token else []), *unity_args]
        if publisher is not None:
            return publisher(args, game, env)
        try:
            with (log_file.open('a') if external else nullcontext()) as log:
                with subprocess.Popen(args, cwd=game, env=env, stdout=log, stderr=log) as process:
                    if external:
                        print('development-game-started', flush=True)
                    return wait_with_memory_log(process, root/'cache', external)
        finally:
            if exclusive_fullscreen:
                try:
                    restore_video_override(root, settings, command, game, env)
                except OSError:
                    pass


def instance_id(root):
    return hashlib.sha256(os.fsencode(root)).hexdigest()


def native_settings_key(root):
    # One private token per sandbox lets the running game reconnect after a host restart.
    path = root/'Sea Power/BepInEx/config/SeaPowerCompanion/native-settings.key'
    flags = os.O_NOFOLLOW | os.O_NONBLOCK
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | flags, 0o600)
    except FileExistsError:
        with os.fdopen(os.open(path, os.O_RDONLY | flags)) as token:
            info = os.fstat(token.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                fail('The native settings key must be private and owned by you.')
            key = token.read(65)
            if len(key) != 64 or any(c not in '0123456789abcdef' for c in key):
                fail('The native settings key is invalid.')
            return key
    key = secrets.token_hex(32)
    with os.fdopen(fd, 'w') as token:
        token.write(key)
    return key


def reopen(root):
    # The Beta shortcut may be clicked again while either dev launch path is
    # running. Only reopen the companion belonging to this particular sandbox.
    connection = HTTPConnection('127.0.0.1', PORT, timeout=1)
    try:
        connection.request('GET', '/api/health')
        response = connection.getresponse()
        if response.status != 200 or response.getheader('X-Companion-Dev-Instance') != instance_id(root):
            return False
    except (OSError, HTTPException):
        return False
    finally:
        connection.close()
    subprocess.run(['xdg-open', f'http://127.0.0.1:{PORT}/'], check=True)
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest='action', required=True)
    init = subs.add_parser('setup')
    init.add_argument('--steam', type=Path, default=Path.home()/'.local/share/Steam')
    for name in ['game-dir', 'proton', 'runtime', 'node-zip', 'bepinex-zip']:
        init.add_argument('--'+name, type=Path)
    subs.add_parser('deploy')
    subs.add_parser('sync')
    run = subs.add_parser('game')
    run.add_argument('--external-host', action='store_true')
    run.add_argument('--ticket')
    run.add_argument('--exclusive-fullscreen', action='store_true')
    subs.add_parser('host').add_argument('--open', action='store_true')
    args = parser.parse_args()
    root = Path(os.environ.get('SPAI_DEV_ROOT', Path.home()/'.local/share/sea-power-commander-dev')).expanduser().absolute()
    if sys.platform != 'linux' or root.resolve() != root:
        fail('Use a real Linux directory for the developer environment.')
    if args.action == 'setup':
        setup(root,args)
        return 0
    config = configuration(root)
    if args.action == 'deploy':
        deploy(root)
        return 0
    if args.action == 'sync':
        sync(root, config)
        return 0
    if args.action == 'game':
        return launch(root, config, args.external_host, args.ticket, exclusive_fullscreen=args.exclusive_fullscreen)
    if args.open and reopen(root):
        return 0
    env = dict(os.environ, SPAI_DEV_ROOT=str(root), SEA_POWER_GAME_DIR=str(root/'Sea Power'), COMPANION_DATA_DIR=str(root/'data'),
               COMPANION_CONFIG_DIR=str(root/'config'), COMPANION_PORT=str(PORT), SPAI_DEV_INSTANCE=instance_id(root))
    env.pop('COMPANION_DISCOVERY_ROOT', None)
    with exclusive(root, 'host'):
        env['SPAI_NATIVE_SETTINGS_KEY'] = native_settings_key(root)
        return subprocess.call(['node', '--experimental-strip-types', 'companion/host/server.ts', *(['--open'] if args.open else [])], cwd=ROOT, env=env)


if __name__ == '__main__':
    sys.exit(main())
