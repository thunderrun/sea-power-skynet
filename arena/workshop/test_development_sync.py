import hashlib
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock
from zipfile import ZipFile

from workshop import development


class DevelopmentSyncTests(unittest.TestCase):
    def test_sync_refreshes_game_and_keel_while_preserving_sandbox_and_symlinks(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            steam_root = base / 'steamapps'
            source = steam_root / 'common/Sea Power'
            (source / 'D3D12').mkdir(parents=True)
            (source / 'MonoBleedingEdge').mkdir(parents=True)
            (source / 'Sea Power_Data/Managed').mkdir(parents=True)
            (source / 'Sea Power_Data/StreamingAssets/original').mkdir(parents=True)
            for name in ('Sea Power.exe', 'UnityPlayer.dll', 'UnityCrashHandler64.exe', 'crashpad_handler.exe',
                         'crashpad_wer.dll', 'sentry-native.dll', 'Sea_Power_EULA.pdf', 'changelog.txt'):
                (source / name).write_bytes(b'new-' + name.encode())
            (source / 'Sea Power_Data/Managed/Seapower-Scripts.dll').write_bytes(b'new-build')
            (source / 'Sea Power_Data/StreamingAssets/original/mission.ini').write_text('new-mission')

            keel = steam_root / 'workshop/content/1286220/3835527459'
            (keel / 'copy-to-BepInEx-plugins').mkdir(parents=True)
            (keel / 'SeaPowerKeel.dll').write_bytes(b'keel-0.9.1')
            (keel / 'SeaPowerKeel.Patcher.dll').write_bytes(b'keel-patcher')
            (keel / 'copy-to-BepInEx-plugins/SeaPowerKeel.Stub.dll').write_bytes(b'keel-stub')

            root = base / 'sandbox'
            cache = root / 'cache'
            cache.mkdir(parents=True)
            bep_zip = cache / development.BEP
            with ZipFile(bep_zip, 'w') as zf:
                zf.writestr('winhttp.dll', b'winhttp')
                zf.writestr('doorstop_config.ini', b'doorstop')
                zf.writestr('BepInEx/core/BepInEx.dll', b'bepinex-core')
            bep_sha = hashlib.sha256(bep_zip.read_bytes()).hexdigest()

            target = root / 'Sea Power'
            (target / 'BepInEx/config/SeaPowerCompanion').mkdir(parents=True)
            (target / 'BepInEx/config/SeaPowerCompanion/enabled').write_text('ok\n')
            (target / 'BepInEx/plugins').mkdir(parents=True)
            (target / 'BepInEx/plugins/SeaPowerKeel.Stub.dll').write_bytes(b'old-stub')
            (target / 'BepInEx/plugins/OtherPlugin.dll').write_bytes(b'other-plugin')
            os.symlink('/nonexistent/dangling-target', target / 'BepInEx/plugins/broken-link')
            (target / 'Sea Power_Data/StreamingAssets/SeaPowerCommander').mkdir(parents=True)
            (target / 'Sea Power_Data/StreamingAssets/SeaPowerCommander/mod.txt').write_text('commander')
            (target / 'Sea Power_Data/StreamingAssets/SeaPowerAce').mkdir(parents=True)
            (target / 'Sea Power_Data/StreamingAssets/SeaPowerAce/ace.txt').write_text('ace')
            (target / 'Sea Power_Data/StreamingAssets/user').mkdir(parents=True)
            (target / 'Sea Power_Data/StreamingAssets/user/save.ini').write_text('saved')
            os.symlink('SeaPowerAce', target / 'Sea Power_Data/StreamingAssets/AceLink')

            with mock.patch.object(development, 'BEP_SHA256', bep_sha):
                development.sync(root, {'source': str(source)})

            # Stock game and Keel refreshed
            self.assertEqual((target / 'Sea Power.exe').read_bytes(), b'new-Sea Power.exe')
            self.assertEqual((target / 'Sea Power_Data/Managed/Seapower-Scripts.dll').read_bytes(), b'new-build')
            self.assertEqual((target / 'Sea Power_Data/StreamingAssets/SeaPowerKeel/SeaPowerKeel.dll').read_bytes(), b'keel-0.9.1')
            self.assertEqual((target / 'BepInEx/plugins/SeaPowerKeel.Stub.dll').read_bytes(), b'keel-stub')
            self.assertEqual((target / 'BepInEx/patchers/SeaPowerKeel.Patcher.dll').read_bytes(), b'keel-patcher')

            # Sandbox config, user data, local mods, and symlinks preserved without dereferencing or crashing
            self.assertEqual((target / 'BepInEx/config/SeaPowerCompanion/enabled').read_text(), 'ok\n')
            self.assertEqual((target / 'BepInEx/plugins/OtherPlugin.dll').read_bytes(), b'other-plugin')
            self.assertTrue((target / 'BepInEx/plugins/broken-link').is_symlink())
            self.assertEqual(os.readlink(target / 'BepInEx/plugins/broken-link'), '/nonexistent/dangling-target')
            self.assertEqual((target / 'Sea Power_Data/StreamingAssets/SeaPowerCommander/mod.txt').read_text(), 'commander')
            self.assertEqual((target / 'Sea Power_Data/StreamingAssets/SeaPowerAce/ace.txt').read_text(), 'ace')
            self.assertEqual((target / 'Sea Power_Data/StreamingAssets/user/save.ini').read_text(), 'saved')
            self.assertTrue((target / 'Sea Power_Data/StreamingAssets/AceLink').is_symlink())
            self.assertEqual(os.readlink(target / 'Sea Power_Data/StreamingAssets/AceLink'), 'SeaPowerAce')


if __name__ == '__main__':
    unittest.main()
