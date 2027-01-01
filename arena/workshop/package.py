"""Stage a Windows Workshop item on the development machine. Never install it."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
NODE = 'node-v24.22.3-win-x64'
NODE_ZIP_SHA256 = 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f'


def stage(output, node_zip, game_dir, bepinex_dir, *, development=False, include_preview=False):
    if output.exists():
        raise SystemExit('Choose a new output directory; an existing package will not be overwritten.')
    if hashlib.sha256(node_zip.read_bytes()).hexdigest() != NODE_ZIP_SHA256:
        raise SystemExit(f'Expected the official {NODE}.zip, SHA-256 {NODE_ZIP_SHA256}.')
    if game_dir:
        game = json.loads((ROOT / 'docs/native_actions.json').read_text())['game']
        assembly = game_dir / 'Sea Power_Data/Managed' / game['assembly']
        supported = game.get('supported_builds') or [game]
        digest = hashlib.sha256(assembly.read_bytes()).hexdigest()
        if not any(entry['sha256'] == digest for entry in supported):
            expected = ', '.join(f'{entry["version"]}/build {entry["build"]}' for entry in supported)
            raise SystemExit(f'Expected Sea Power {expected}.')
        subprocess.run(['dotnet', 'build', 'adapter/SeaPowerAi.PlayerBridge/SeaPowerAi.PlayerBridge.csproj',
                        '-c', 'Release', f'-p:GameDir={game_dir}', f'-p:BepInExDir={bepinex_dir}'], cwd=ROOT, check=True)
    npm = shutil.which('npm.cmd') or shutil.which('npm')
    subprocess.run([npm, 'run', 'build:dev' if development else 'build'], cwd=ROOT, check=True)
    output.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        item = Path(temp) / 'SeaPowerCommander'
        app = item / 'app'
        app.mkdir(parents=True)
        runtime = item / 'runtime'
        runtime.mkdir()
        with ZipFile(node_zip) as archive:
            for name in ['node.exe', 'LICENSE']:
                (runtime / name).write_bytes(archive.read(f'{NODE}/{name}'))
        if game_dir:
            for assembly in ['PlayerBridge', 'Adapter.Core', 'Contracts', 'Transport']:
                shutil.copy(ROOT / 'adapter/SeaPowerAi.PlayerBridge/bin/Release/net472' / f'SeaPowerAi.{assembly}.dll', item)
            shutil.copy(ROOT / 'workshop/_info.ini', item)
            if include_preview:
                shutil.copy(ROOT / 'workshop/preview.jpg', item)
        shutil.copy(ROOT / 'LICENSE', item)
        shutil.copy(ROOT / 'workshop/NOTICE.txt', item)
        shutil.copy(ROOT / 'node_modules/fflate/LICENSE', item / 'fflate-LICENSE.txt')
        subprocess.run(['node', 'workshop/bundle-host.mjs', str(app)], cwd=ROOT, check=True)
        web_build = 'dist/development/companion' if development else 'dist/companion'
        shutil.copytree(ROOT / web_build, app / 'dist/companion')
        if development:
            (item / '.commander-development').write_text('Local development item. Do not upload.\n')
        (app / 'docs').mkdir()
        for catalog in ['native_actions.json', 'native_contact_info.json']:
            shutil.copy(ROOT / 'docs' / catalog, app / 'docs')

        shutil.copy(ROOT / 'node_modules/@aws-sdk/core/LICENSE', item / 'AWS-SDK-LICENSE.txt')
        item.rename(output)
    print(f'Staged {"Workshop item" if game_dir else "host-only smoke fixture"}: {output}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host-only-smoke', action='store_true', help='Stage the Windows host for a game-free CI smoke (not an uploadable mod).')
    for arg in ['output', 'node-zip', 'game-dir', 'bepinex-dir']:
        parser.add_argument('--' + arg, required=arg in ['output','node-zip'], type=lambda s: Path(s).resolve())
    args = parser.parse_args()
    if args.host_only_smoke and (args.game_dir or args.bepinex_dir) or not args.host_only_smoke and not (args.game_dir and args.bepinex_dir):
        parser.error('Supply --game-dir and --bepinex-dir for a Workshop item, or --host-only-smoke for CI.')
    stage(args.output, args.node_zip, args.game_dir, args.bepinex_dir)
