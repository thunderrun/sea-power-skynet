import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

from workshop import development


class DevelopmentDisplayOverrideTests(unittest.TestCase):
    def test_highest_resolution_monitor_matches_wine_primary_swap(self):
        # Primary laptop (index 0) + external 4K monitor (index 1) -> Unity -monitor 2.
        self.assertEqual(
            development.highest_resolution_monitor(
                'Monitors: 2\n'
                ' 0: +*eDP-1 2880/290x1800/180+480+2160  eDP-1\n'
                ' 1: +DP-1 3840/600x2160/340+0+0  DP-1\n'
            ),
            2,
        )
        # Reversed connector order where primary is listed second: Wine swaps primary to 0, 4K moves to 1 -> -monitor 2.
        self.assertEqual(
            development.highest_resolution_monitor(
                'Monitors: 2\n'
                ' 0: +DP-1 3840/600x2160/340+0+0  DP-1\n'
                ' 1: +*eDP-1 2880/290x1800/180+480+2160  eDP-1\n'
            ),
            2,
        )
        # External 4K monitor is primary -> Wine swaps it to index 0 -> -monitor 1.
        self.assertEqual(
            development.highest_resolution_monitor(
                'Monitors: 2\n'
                ' 0: +eDP-1 2880/290x1800/180+480+2160  eDP-1\n'
                ' 1: +*DP-1 3840/600x2160/340+0+0  DP-1\n'
            ),
            1,
        )
        # Three monitors: primary at index 2 swaps with index 0; index 1 (4K) stays at index 1 -> -monitor 2.
        self.assertEqual(
            development.highest_resolution_monitor(
                'Monitors: 3\n'
                ' 0: +HDMI-1 1920/500x1080/300+0+0  HDMI-1\n'
                ' 1: +DP-1 3840/600x2160/340+1920+0  DP-1\n'
                ' 2: +*eDP-1 2880/290x1800/180+0+2160  eDP-1\n'
            ),
            2,
        )
        # Single monitor -> -monitor 1.
        self.assertEqual(
            development.highest_resolution_monitor(
                'Monitors: 1\n'
                ' 0: +*eDP-1 2880/290x1800/180+0+0  eDP-1\n'
            ),
            1,
        )
        # Equal resolution prefers primary (index 0 after Wine swap -> -monitor 1).
        self.assertEqual(
            development.highest_resolution_monitor(
                'Monitors: 2\n'
                ' 0: +DP-1 2560/600x1440/340+0+0  DP-1\n'
                ' 1: +*DP-2 2560/600x1440/340+2560+0  DP-2\n'
            ),
            1,
        )
        # Mirrored outputs share one Wine adapter so the next extended output is -monitor 2.
        self.assertEqual(
            development.highest_resolution_monitor(
                'Monitors: 3\n'
                ' 0: +*eDP-1 1920/290x1080/180+0+0  eDP-1\n'
                ' 1: +HDMI-1 1920/500x1080/300+0+0  HDMI-1\n'
                ' 2: +DP-1 3840/600x2160/340+1920+0  DP-1\n'
            ),
            2,
        )
        self.assertIsNone(development.highest_resolution_monitor('Monitors: 0\n'))

    def test_ini_patch_and_restore_preserves_other_settings_and_line_endings(self):
        original = (
            '[LoadOrder]\r\n'
            'NumberOfModFiles=2\r\n'
            '\r\n'
            '[VideoSettings]\r\n'
            'ScreenWidth=1920\r\n'
            'ScreenHeight=1080\r\n'
            'FullscreenMode=Windowed\r\n'
            'TargetFrameRate=60\r\n'
            '[Audio]\r\n'
            'MasterVolume=1\r\n'
        )
        found, saved = development.read_ini_values(original, 'VideoSettings', development.VIDEO_OVERRIDE_VALUES)
        self.assertTrue(found)
        self.assertEqual(
            saved,
            {
                'ScreenWidth': '1920',
                'ScreenHeight': '1080',
                'FullscreenMode': 'Windowed',
                'RefreshRateNumerator': None,
                'RefreshRateDenominator': None,
            },
        )
        patched = development.patch_ini_values(original, 'VideoSettings', development.VIDEO_OVERRIDE_VALUES)
        self.assertIn('ScreenWidth=2560\r\n', patched)
        self.assertIn('ScreenHeight=1440\r\n', patched)
        self.assertIn('FullscreenMode=ExclusiveFullScreen\r\n', patched)
        self.assertIn('RefreshRateNumerator=0\r\n', patched)
        self.assertIn('RefreshRateDenominator=0\r\n', patched)
        self.assertIn('TargetFrameRate=60\r\n', patched)

        # Simulate an unrelated in-game edit during the overridden session.
        edited = patched.replace('MasterVolume=1', 'MasterVolume=0.5')
        restored = development.patch_ini_values(edited, 'VideoSettings', saved, remove_empty_section=not found)
        self.assertEqual(restored, original.replace('MasterVolume=1', 'MasterVolume=0.5'))

        # Fresh ini without [VideoSettings] adds and then cleanly removes the section on restore.
        fresh = '[LoadOrder]\nNumberOfModFiles=2\n'
        fresh_found, fresh_saved = development.read_ini_values(fresh, 'VideoSettings', development.VIDEO_OVERRIDE_VALUES)
        self.assertFalse(fresh_found)
        fresh_patched = development.patch_ini_values(fresh, 'VideoSettings', development.VIDEO_OVERRIDE_VALUES)
        self.assertIn('[VideoSettings]\nScreenWidth=2560\n', fresh_patched)
        fresh_restored = development.patch_ini_values(
            fresh_patched, 'VideoSettings', fresh_saved, remove_empty_section=not fresh_found
        )
        self.assertEqual(fresh_restored, fresh)

    def test_unity_registry_parse_and_restore_script(self):
        before = (
            '\r\n'
            'HKEY_CURRENT_USER\\Software\\Triassic Games\\Sea Power\r\n'
            '    AnalyticsAgreementRequested_h3930463397    REG_DWORD    0x1\r\n'
            '    Screenmanager Fullscreen mode_h3630240806    REG_DWORD    0x3\r\n'
            '    Screenmanager Resolution Width_h182942802    REG_DWORD    0x780\r\n'
            '    SendAnalytics_h786781071    REG_DWORD    0x0\r\n'
        )
        saved = development.parse_unity_display_registry(before)
        self.assertEqual(
            saved,
            {
                'Screenmanager Fullscreen mode_h3630240806': ['REG_DWORD', '0x3'],
                'Screenmanager Resolution Width_h182942802': ['REG_DWORD', '0x780'],
            },
        )
        after = {
            **saved,
            'Screenmanager Fullscreen mode_h3630240806': ['REG_DWORD', '0x0'],
            'UnitySelectMonitor_h123456789': ['REG_DWORD', '0x1'],
        }
        script = development.build_unity_registry_restore(saved, after)
        self.assertIn('REGEDIT4\r\n\r\n[HKEY_CURRENT_USER\\Software\\Triassic Games\\Sea Power]\r\n', script)
        self.assertIn('"Screenmanager Fullscreen mode_h3630240806"=dword:00000003\r\n', script)
        self.assertIn('"Screenmanager Resolution Width_h182942802"=dword:00000780\r\n', script)
        self.assertIn('"UnitySelectMonitor_h123456789"=-\r\n', script)
        self.assertNotIn('SendAnalytics', script)
        self.assertIsNone(development.parse_unity_display_registry(''))

    def test_launch_applies_restores_and_recovers_stale_override(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            root = base / 'dev'
            game = root / 'Sea Power'
            mod = game / development.MOD
            for path in (
                mod,
                game / 'BepInEx/config/SeaPowerCompanion',
                *(root / d for d in ('compatdata', 'cache', 'data', 'config')),
            ):
                path.mkdir(parents=True)
            (mod / '.commander-development').write_text('dev')
            settings = (
                root
                / 'compatdata/pfx/drive_c/users/steamuser/AppData/LocalLow/Triassic Games/Sea Power/usersettings.ini'
            )
            settings.parent.mkdir(parents=True)
            original_ini = (
                '[LoadOrder]\n'
                'NumberOfModFiles=2\n'
                'Mod1Directory=SeaPowerKeel,True,0\n'
                'Mod2Directory=SeaPowerAce,True,0\n\n'
                '[VideoSettings]\n'
                'ScreenWidth=1920\n'
                'ScreenHeight=1080\n'
                'FullscreenMode=Windowed\n'
                'RefreshRateNumerator=0\n'
                'RefreshRateDenominator=0\n'
                'TargetFrameRate=60\n'
                '[Audio]\n'
                'MasterVolume=1\n'
            )
            settings.write_text(original_ini)

            calls_log = base / 'calls.jsonl'
            observed_ini = base / 'observed.ini'
            imported_reg = base / 'imported.reg'
            fake_runtime = base / 'fake-runtime.py'
            fake_runtime.write_text(
                '#!/usr/bin/env python3\n'
                'import json, os, pathlib, sys\n'
                'args = sys.argv[1:]\n'
                f'calls = pathlib.Path({str(calls_log)!r})\n'
                f'settings = pathlib.Path({str(settings)!r})\n'
                f'observed = pathlib.Path({str(observed_ini)!r})\n'
                f'imported = pathlib.Path({str(imported_reg)!r})\n'
                'with calls.open("a") as out: out.write(json.dumps(args) + "\\n")\n'
                'if "reg.exe" in args and "query" in args:\n'
                '    print("HKEY_CURRENT_USER\\\\Software\\\\Triassic Games\\\\Sea Power")\n'
                '    if observed.exists():\n'
                '        print("    Screenmanager Fullscreen mode_h3630240806    REG_DWORD    0x0")\n'
                '        print("    UnitySelectMonitor_h12345    REG_DWORD    0x1")\n'
                '    else:\n'
                '        print("    Screenmanager Fullscreen mode_h3630240806    REG_DWORD    0x3")\n'
                'elif "reg.exe" in args and "import" in args:\n'
                '    linux_path = args[-1].replace("Z:", "").replace("\\\\", "/")\n'
                '    imported.write_text(pathlib.Path(linux_path).read_text())\n'
                'elif any(a.endswith("Sea Power.exe") for a in args):\n'
                '    text = settings.read_text()\n'
                '    observed.write_text(text)\n'
                '    settings.write_text(text.replace("MasterVolume=1", "MasterVolume=0.4"))\n',
                encoding='utf-8',
            )
            os.chmod(fake_runtime, 0o700)

            config = {
                'version': 1,
                'root': str(root),
                'source': str(base / 'source'),
                'steam': str(base / 'steam'),
                'runtime': str(fake_runtime),
                'proton': '/bin/true',
            }
            xrandr = (
                'Monitors: 2\n'
                ' 0: +*eDP-1 2880/290x1800/180+480+2160  eDP-1\n'
                ' 1: +DP-1 3840/600x2160/340+0+0  DP-1\n'
            )
            with mock.patch.object(development.subprocess, 'check_output', return_value=xrandr):
                rc = development.launch(root, config, True, None, exclusive_fullscreen=True)
            self.assertEqual(rc, 0)

            # Game saw overridden video settings and Unity CLI flags on monitor 2.
            seen = observed_ini.read_text()
            self.assertIn('ScreenWidth=2560\n', seen)
            self.assertIn('ScreenHeight=1440\n', seen)
            self.assertIn('FullscreenMode=ExclusiveFullScreen\n', seen)

            calls = [json.loads(line) for line in calls_log.read_text().splitlines()]
            game_call = next(c for c in calls if any(a.endswith('Sea Power.exe') for a in c))
            self.assertEqual(
                game_call[-10:],
                [
                    '-screen-fullscreen', '1',
                    '-window-mode', 'exclusive',
                    '-screen-width', '2560',
                    '-screen-height', '1440',
                    '-monitor', '2',
                ],
            )

            # After exit, original [VideoSettings] were restored while keeping the in-game Audio edit.
            self.assertEqual(settings.read_text(), original_ini.replace('MasterVolume=1', 'MasterVolume=0.4'))
            self.assertFalse((root / development.VIDEO_OVERRIDE_RESTORE).exists())
            reg_script = imported_reg.read_text()
            self.assertIn('"Screenmanager Fullscreen mode_h3630240806"=dword:00000003', reg_script)
            self.assertIn('"UnitySelectMonitor_h12345"=-', reg_script)

            # Simulate a crashed override launch leaving a stale restore file and overridden ini.
            (root / development.VIDEO_OVERRIDE_RESTORE).write_text(
                json.dumps(
                    {
                        'version': 1,
                        'created_section': False,
                        'video': {
                            'ScreenWidth': '1920',
                            'ScreenHeight': '1080',
                            'FullscreenMode': 'Windowed',
                            'RefreshRateNumerator': '0',
                            'RefreshRateDenominator': '0',
                        },
                        'registry': None,
                    }
                )
            )
            settings.write_text(development.patch_ini_values(original_ini, 'VideoSettings', development.VIDEO_OVERRIDE_VALUES))
            calls_log.unlink()
            observed_ini.unlink()

            # A subsequent normal launch recovers the original settings before running the game.
            rc = development.launch(root, config, True, None, exclusive_fullscreen=False)
            self.assertEqual(rc, 0)
            self.assertIn('FullscreenMode=Windowed\n', observed_ini.read_text())
            self.assertIn('ScreenWidth=1920\n', observed_ini.read_text())
            self.assertFalse((root / development.VIDEO_OVERRIDE_RESTORE).exists())
            normal_calls = [json.loads(line) for line in calls_log.read_text().splitlines()]
            normal_game = next(c for c in normal_calls if any(a.endswith('Sea Power.exe') for a in c))
            self.assertNotIn('-screen-fullscreen', normal_game)
            self.assertNotIn('-monitor', normal_game)


if __name__ == '__main__':
    unittest.main()
