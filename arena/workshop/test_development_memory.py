import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from development_memory import wait_with_memory_log


class DevelopmentMemoryTests(unittest.TestCase):
    def test_pressure_during_game_and_reparented_helpers(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            cache, proc = root/'cache', root/'proc'
            cache.mkdir()
            proc.mkdir()
            log = cache/'memory.jsonl'
            log.write_text('previous run\n')

            def task(pid, parent, name, start, rss):
                folder = proc/str(pid)
                folder.mkdir(exist_ok=True)
                (folder/'stat').write_text(f'{pid} ({name}) S {parent} ' + '0 '*17 + str(start))
                (folder/'status').write_text(f'VmRSS: {rss} kB\nRssAnon: {rss-10} kB\nVmSwap: 3 kB\n')

            task(10, 1, 'node', 1, 100)
            task(20, 2, 'runtime', 2, 40)
            task(21, 20, 'wine (helper)', 3, 50)
            task(22, 21, 'Sea Power.exe', 4, 400)
            task(23, 1, 'node.exe', 5, 150)
            (proc/'23/cwd').symlink_to(root/'Sea Power')
            task(24, 1, 'node.exe', 6, 900)
            (proc/'24/cwd').symlink_to(root.parent)

            def available(kib):
                (proc/'meminfo').write_text(f'MemTotal: 1000 kB\nMemAvailable: {kib} kB\nSwapTotal: 100 kB\nSwapFree: 90 kB\n')

            def wait(timeout):
                samples = log.read_text().splitlines()  # readable before game exit
                if len(samples) == 3:
                    return 17
                task(22, 1, 'Sea Power.exe', 4, 800)  # same process, new parent
                task(21, 1, 'unrelated', 7, 999)  # reused PID
                available(150)
                raise subprocess.TimeoutExpired('runtime', timeout)

            available(500)
            with patch('development_memory.os.getppid', return_value=10), patch('development_memory.warn') as warn:
                self.assertEqual(wait_with_memory_log(Mock(pid=20, wait=wait), cache, True, proc), 17)
                warn.assert_called_once()
            self.assertEqual((cache/'memory.previous.jsonl').read_text(), 'previous run\n')
            first, second, last = map(json.loads, log.read_text().splitlines())
            self.assertFalse(first['low_memory'])
            self.assertTrue(second['low_memory'])
            self.assertEqual([p['pid'] for p in first['processes']], [22, 23, 10, 21, 20])
            self.assertEqual([p['pid'] for p in last['processes']], [22, 23, 10, 20])
            self.assertEqual(last['processes'][0]['anon_kib'], 790)

    def test_unavailable_log_still_waits_for_game(self):
        with TemporaryDirectory() as temp:
            process = Mock(pid=20, wait=Mock(return_value=42))
            self.assertEqual(wait_with_memory_log(process, Path(temp)/'missing', False), 42)
            process.wait.assert_called_once_with()
