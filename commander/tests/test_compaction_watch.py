"""Offline acceptance and regression tests for compaction-safe monitoring and auto-pause."""

import io
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import sp_compaction_watch as cw
import sp_ops as ops
import sp_tactical_watch as tactical


def _make_steps_db(path, rows, mtime=None):
    conn = sqlite3.connect(str(path))
    try:
        conn.execute("CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, metadata BLOB, step_payload BLOB)")
        for idx, meta, payload in rows:
            conn.execute(
                "INSERT OR REPLACE INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)",
                (idx, meta, payload),
            )
        conn.commit()
    finally:
        conn.close()
    if mtime is not None:
        os.utime(str(path), (mtime, mtime))


class CompactionWatchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.hb_path = self.tmp / "heartbeat.json"
        self.state_path = self.tmp / "compaction_state.json"
        self.tactical_state_path = self.tmp / "tactical_state.json"

        self.clock = [1_700_000_000.0]
        self.tick_hook = None
        self.ticks = 0

        self.ship = dict(
            id=180, name="Glasgow D88", className="Type 42",
            mine=True, surface=True, destroyed=False,
            damagePercent=0.0, fireCount=0, floodingPercent=0.0,
            isSinking=False, immobile=False,
        )
        self.ms = dict(
            inMission=True,
            paused=False,
            missionEnded=False,
            debriefOpen=False,
            sceneTransitionInProgress=False,
            menuOpen=False,
            messagePaused=False,
            missionStatus="InProgress",
            missionPath="ar01.ini",
            worldGeneration=1,
            missionSeconds=120.0,
            elapsedSeconds=120.0,
            timeCompression=5,
        )
        self.responses = {
            "/mission": self.ms,
            "/mission/popups": {"modalCount": 0, "modals": []},
            "/mission/events?limit=200": {"events": []},
            "/units": {"units": [self.ship]},
            "/units/180": self.ship,
            "/tracks": {"tracks": []},
        }
        self.posts = []
        self.gets = []

        for mod in (ops, tactical, cw):
            if hasattr(mod, "req"):
                p = patch.object(mod, "req", self.fake_req)
                p.start()
                self.addCleanup(p.stop)

        for target in ("time.time", "time.monotonic"):
            p = patch(target, side_effect=lambda: self.clock[0])
            p.start()
            self.addCleanup(p.stop)

        p_sleep = patch("time.sleep", side_effect=self.fake_sleep)
        p_sleep.start()
        self.addCleanup(p_sleep.stop)

    def fake_sleep(self, seconds):
        self.ticks += 1
        if self.ticks > 400:
            raise RuntimeError("Watcher loop exceeded max simulated test ticks")
        self.clock[0] += max(0.1, float(seconds))
        if self.tick_hook is not None:
            self.tick_hook(self.ticks, self.clock[0])

    def fake_req(self, base, method, path, body=None, **_kwargs):
        if method == "POST":
            self.posts.append((path, body))
            if path == "/time" and isinstance(body, dict):
                if "paused" in body:
                    self.ms["paused"] = bool(body["paused"])
                if "compression" in body:
                    self.ms["timeCompression"] = body["compression"]
            return {"ok": True, "data": {"paused": self.ms.get("paused"), "compression": self.ms.get("timeCompression")}}
        self.gets.append(path)
        data = self.responses.get(path)
        if data is None:
            return {"ok": False, "data": {}}
        return {"ok": True, "data": dict(data) if isinstance(data, dict) else data}

    def run_cli(self, argv):
        self.ticks = 0
        with patch.object(sys, "argv", ["sp_compaction_watch.py"] + list(argv)), redirect_stdout(io.StringIO()) as out:
            cw.main()
        return out.getvalue()

    def time_posts(self):
        return [body for path, body in self.posts if path == "/time"]

    def test_heartbeat_writes_atomically_and_resets_paused_by_watcher(self):
        self.hb_path.write_text(
            json.dumps({
                "updatedAt": 100.0,
                "pausedByWatcher": True,
                "pauseReason": "heartbeat_stale",
                "pausedAt": 120.0,
            }),
            encoding="utf-8",
        )
        self.run_cli([
            "heartbeat",
            "--heartbeat-file", str(self.hb_path),
            "--lease-seconds", "15",
            "--conversation-id", "conv-42",
            "--owner", "orchestrator",
            "--status", "active",
        ])
        data = json.loads(self.hb_path.read_text(encoding="utf-8"))
        self.assertEqual(data["updatedAt"], self.clock[0])
        self.assertGreaterEqual(data["leaseUntil"], self.clock[0] + 15.0)
        self.assertIsNone(data["activeWatchPid"])
        self.assertEqual(data["conversationId"], "conv-42")
        self.assertEqual(data["owner"], "orchestrator")
        self.assertEqual(data["status"], "active")
        self.assertIs(data["pausedByWatcher"], False)
        leftover_tmps = list(self.tmp.glob("*.tmp"))
        self.assertEqual(leftover_tmps, [])

    def test_default_watch_subcommand_when_omitted(self):
        self.run_cli([
            "4",
            "--heartbeat-file", str(self.hb_path),
            "--state-file", str(self.state_path),
            "--stale-seconds", "25",
            "--poll", "2",
        ])
        self.assertEqual(self.time_posts(), [])

    def test_startup_grace_baseline_prevents_instant_false_pause(self):
        # Case A: pre-existing stale heartbeat from an old session does not trigger immediately.
        self.hb_path.write_text(
            json.dumps({"updatedAt": self.clock[0] - 500.0, "leaseUntil": 0.0, "activeWatchPid": None}),
            encoding="utf-8",
        )
        self.run_cli([
            "watch", "6",
            "--heartbeat-file", str(self.hb_path),
            "--state-file", str(self.state_path),
            "--stale-seconds", "10",
            "--poll", "2",
        ])
        self.assertEqual(self.time_posts(), [])

        # Case B: missing heartbeat also respects startup grace for 6s < stale_seconds=10s.
        self.hb_path.unlink()
        self.run_cli([
            "watch", "6",
            "--heartbeat-file", str(self.hb_path),
            "--state-file", str(self.state_path),
            "--stale-seconds", "10",
            "--poll", "2",
        ])
        self.assertEqual(self.time_posts(), [])

        # Case C: once elapsed > stale_seconds without refresh, watcher pauses safely.
        self.run_cli([
            "watch", "14",
            "--heartbeat-file", str(self.hb_path),
            "--state-file", str(self.state_path),
            "--stale-seconds", "10",
            "--poll", "2",
        ])
        self.assertEqual(self.time_posts(), [{"paused": True, "compression": 1}])

    def test_active_tactical_watch_lease_suppresses_pause_until_expiry_or_dead_pid(self):
        # Live PID + valid lease suppresses pause even when updatedAt is stale.
        self.hb_path.write_text(
            json.dumps({
                "updatedAt": self.clock[0] - 100.0,
                "leaseUntil": self.clock[0] + 10.0,
                "activeWatchPid": os.getpid(),
            }),
            encoding="utf-8",
        )
        self.run_cli([
            "watch", "6",
            "--heartbeat-file", str(self.hb_path),
            "--state-file", str(self.state_path),
            "--stale-seconds", "5",
            "--poll", "2",
        ])
        self.assertEqual(self.time_posts(), [])

        # Once leaseUntil expires (after watch_started_at + stale_seconds), watcher pauses.
        self.run_cli([
            "watch", "14",
            "--heartbeat-file", str(self.hb_path),
            "--state-file", str(self.state_path),
            "--stale-seconds", "5",
            "--poll", "2",
        ])
        self.assertEqual(self.time_posts(), [{"paused": True, "compression": 1}])

        # Dead PID with a future leaseUntil must NOT suppress once past startup grace.
        self.posts.clear()
        self.ms["paused"] = False
        proc = subprocess.Popen([sys.executable, "-c", "pass"])
        proc.wait(timeout=10)
        dead_pid = proc.pid
        self.hb_path.write_text(
            json.dumps({
                "updatedAt": self.clock[0] - 100.0,
                "leaseUntil": self.clock[0] + 100.0,
                "activeWatchPid": dead_pid,
            }),
            encoding="utf-8",
        )
        self.run_cli([
            "watch", "10",
            "--heartbeat-file", str(self.hb_path),
            "--state-file", str(self.state_path),
            "--stale-seconds", "5",
            "--poll", "2",
        ])
        self.assertEqual(self.time_posts(), [{"paused": True, "compression": 1}])

    def test_sqlite_db_step_progression_no_false_positive_on_payload_text_and_stale_trigger(self):
        db_path = self.tmp / "conv.db"
        _make_steps_db(
            db_path,
            [(1, b'{"meta":"compaction"}', b"compaction context_compaction COMPACTION_STARTED")],
            mtime=self.clock[0],
        )

        # Keep heartbeat fresh and advance step idx every tick: payload text must NOT trigger pause!
        step_counter = [1]

        def advance_step(_tick, now):
            step_counter[0] += 1
            _make_steps_db(
                db_path,
                [(step_counter[0], b"ok", b"tool_call mentioning compaction")],
                mtime=now,
            )
            self.hb_path.write_text(json.dumps({"updatedAt": now, "leaseUntil": 0.0}), encoding="utf-8")

        self.hb_path.write_text(json.dumps({"updatedAt": self.clock[0], "leaseUntil": 0.0}), encoding="utf-8")
        self.tick_hook = advance_step
        self.run_cli([
            "watch", "12",
            "--heartbeat-file", str(self.hb_path),
            "--state-file", str(self.state_path),
            "--conversation-db", str(db_path),
            "--stale-seconds", "6",
            "--poll", "2",
        ])
        self.assertEqual(self.time_posts(), [])

        # Freeze DB step progression & mtime while exceeding stale_seconds -> triggers pause.
        self.tick_hook = None
        self.posts.clear()
        self.ms["paused"] = False
        _make_steps_db(db_path, [(step_counter[0], b"ok", b"frozen")], mtime=self.clock[0] - 20.0)
        self.run_cli([
            "watch", "10",
            "--heartbeat-file", str(self.hb_path),
            "--state-file", str(self.state_path),
            "--conversation-db", str(db_path),
            "--stale-seconds", "6",
            "--poll", "2",
            "--exit-on-pause",
        ])
        self.assertEqual(self.time_posts(), [{"paused": True, "compression": 1}])

    def test_auto_conversation_pins_db_and_tolerates_missing_or_corrupt_db(self):
        fake_home = self.tmp / "home"
        conv_dir = fake_home / ".gemini" / "antigravity" / "conversations"
        conv_dir.mkdir(parents=True)
        pinned_db = conv_dir / "main_session.db"
        older_db = conv_dir / "old_session.db"
        _make_steps_db(older_db, [(1, b"", b"old")], mtime=self.clock[0] - 200.0)
        _make_steps_db(pinned_db, [(10, b"", b"main")], mtime=self.clock[0])

        subagent_db = conv_dir / "subagent_session.db"
        sub_step = [0]

        def spawn_and_advance_subagent(_tick, now):
            # Keep heartbeat fresh while pinned_db stays frozen and a newer subagent DB advances.
            # Pinning ensures the watcher does NOT switch to subagent_db and still detects pinned_db stall.
            sub_step[0] += 1
            _make_steps_db(subagent_db, [(sub_step[0], b"", b"subagent")], mtime=now)
            self.hb_path.write_text(json.dumps({"updatedAt": now, "leaseUntil": 0.0}), encoding="utf-8")

        self.hb_path.write_text(json.dumps({"updatedAt": self.clock[0], "leaseUntil": 0.0}), encoding="utf-8")
        self.tick_hook = spawn_and_advance_subagent
        with patch.dict(os.environ, {"USERPROFILE": str(fake_home)}), patch("pathlib.Path.home", return_value=fake_home):
            self.run_cli([
                "watch", "12",
                "--auto-conversation",
                "--heartbeat-file", str(self.hb_path),
                "--state-file", str(self.state_path),
                "--stale-seconds", "6",
                "--poll", "2",
                "--exit-on-pause",
            ])
        self.assertEqual(self.time_posts(), [{"paused": True, "compression": 1}])

        # Missing DB and corrupt DB must be tolerated gracefully without crashing.
        self.tick_hook = None
        self.posts.clear()
        self.ms["paused"] = False
        corrupt_db = self.tmp / "corrupt.db"
        corrupt_db.write_bytes(b"not a valid sqlite database")
        for db_arg in (self.tmp / "missing.db", corrupt_db):
            self.hb_path.write_text(json.dumps({"updatedAt": self.clock[0], "leaseUntil": 0.0}), encoding="utf-8")
            self.run_cli([
                "watch", "4",
                "--conversation-db", str(db_arg),
                "--heartbeat-file", str(self.hb_path),
                "--state-file", str(self.state_path),
                "--stale-seconds", "20",
                "--poll", "2",
            ])

    def test_watch_log_structured_marker_and_staleness_detection(self):
        log_path = self.tmp / "transcript.log"
        log_path.write_text("INFO: monitoring started\n", encoding="utf-8")
        os.utime(str(log_path), (self.clock[0], self.clock[0]))

        # Appending non-marker text mentioning compaction keeps log fresh without pausing.
        def append_chatter(tick, now):
            if tick == 1:
                with log_path.open("a", encoding="utf-8") as f:
                    f.write("DEBUG: discussing compaction safety docs\n")
                os.utime(str(log_path), (now, now))
            self.hb_path.write_text(json.dumps({"updatedAt": now, "leaseUntil": 0.0}), encoding="utf-8")

        self.hb_path.write_text(json.dumps({"updatedAt": self.clock[0], "leaseUntil": 0.0}), encoding="utf-8")
        self.tick_hook = append_chatter
        self.run_cli([
            "watch", "6",
            "--watch-log", str(log_path),
            "--heartbeat-file", str(self.hb_path),
            "--state-file", str(self.state_path),
            "--stale-seconds", "10",
            "--poll", "2",
        ])
        self.assertEqual(self.time_posts(), [])

        # Appending a structured compaction marker pauses immediately.
        def append_marker(tick, now):
            if tick == 1:
                with log_path.open("a", encoding="utf-8") as f:
                    f.write("COMPACTION_STARTED reason=context_limit\n")
                os.utime(str(log_path), (now, now))
            self.hb_path.write_text(json.dumps({"updatedAt": now, "leaseUntil": 0.0}), encoding="utf-8")

        self.ticks = 0
        self.tick_hook = append_marker
        self.run_cli([
            "watch", "8",
            "--watch-log", str(log_path),
            "--heartbeat-file", str(self.hb_path),
            "--state-file", str(self.state_path),
            "--stale-seconds", "25",
            "--poll", "2",
            "--exit-on-pause",
        ])
        self.assertEqual(self.time_posts(), [{"paused": True, "compression": 1}])

        # Log mtime staleness > stale_seconds also triggers pause.
        self.ticks = 0
        self.tick_hook = lambda _tick, now: self.hb_path.write_text(
            json.dumps({"updatedAt": now, "leaseUntil": 0.0}), encoding="utf-8"
        )
        self.posts.clear()
        self.ms["paused"] = False
        os.utime(str(log_path), (self.clock[0] - 30.0, self.clock[0] - 30.0))
        self.run_cli([
            "watch", "10",
            "--watch-log", str(log_path),
            "--heartbeat-file", str(self.hb_path),
            "--state-file", str(self.state_path),
            "--stale-seconds", "6",
            "--poll", "2",
            "--exit-on-pause",
        ])
        self.assertEqual(self.time_posts(), [{"paused": True, "compression": 1}])

    def test_pause_on_urgent_during_unleased_window_and_suppressed_under_lease(self):
        urgent_cases = [
            ("POPUP_CHOICE", {"/mission/popups": {"modalCount": 1, "modals": [{"hasSecondaryAction": True, "actionMessage": "Abort"}]}}),
            ("OWN_LOSS", {"/units": {"units": [dict(self.ship, destroyed=True)]}}),
            ("OWN_DAMAGE", {"/units": {"units": [dict(self.ship, damagePercent=35.0, fireCount=2)]}}),
            ("URGENT_EVENT", {"/mission/events?limit=200": {"events": [{"time": "12:00:05", "text": "Vampire! Missile inbound!"}]}}),
        ]
        for label, overrides in urgent_cases:
            with self.subTest(case=label):
                self.posts.clear()
                self.ms["paused"] = False
                self.responses["/mission/popups"] = {"modalCount": 0, "modals": []}
                self.responses["/mission/events?limit=200"] = {"events": []}
                self.responses["/units"] = {"units": [dict(self.ship)]}
                self.hb_path.write_text(json.dumps({"updatedAt": self.clock[0], "leaseUntil": 0.0}), encoding="utf-8")

                # Inject urgent change on tick 1 so baseline snapshot is established at startup if needed.
                def inject(_tick, now, ov=overrides):
                    for k, v in ov.items():
                        self.responses[k] = v
                    self.hb_path.write_text(json.dumps({"updatedAt": now, "leaseUntil": 0.0}), encoding="utf-8")

                if label == "POPUP_CHOICE":
                    self.responses.update(overrides)
                self.tick_hook = inject
                self.run_cli([
                    "watch", "6",
                    "--heartbeat-file", str(self.hb_path),
                    "--state-file", str(self.state_path),
                    "--stale-seconds", "30",
                    "--poll", "2",
                    "--pause-on-urgent",
                    "--exit-on-pause",
                ])
                self.assertEqual(self.time_posts(), [{"paused": True, "compression": 1}], msg=label)

        # Active tactical watch lease suppresses --pause-on-urgent so watches do not fight.
        self.tick_hook = None
        self.posts.clear()
        self.ms["paused"] = False
        self.responses["/mission/popups"] = {"modalCount": 1, "modals": [{"hasSecondaryAction": True}]}
        self.hb_path.write_text(
            json.dumps({
                "updatedAt": self.clock[0],
                "leaseUntil": self.clock[0] + 60.0,
                "activeWatchPid": os.getpid(),
            }),
            encoding="utf-8",
        )
        self.run_cli([
            "watch", "6",
            "--heartbeat-file", str(self.hb_path),
            "--state-file", str(self.state_path),
            "--stale-seconds", "30",
            "--poll", "2",
            "--pause-on-urgent",
        ])
        self.assertEqual(self.time_posts(), [])

    def test_safe_pause_guardrails_block_unsafe_states_and_never_unpause(self):
        unsafe_states = [
            {"inMission": False},
            {"paused": True},
            {"missionEnded": True},
            {"debriefOpen": True},
            {"sceneTransitionInProgress": True},
            {"menuOpen": True},
            {"messagePaused": True},
        ]
        for change in unsafe_states:
            with self.subTest(change=change):
                self.posts.clear()
                saved = dict(self.ms)
                self.ms.update(change)
                self.hb_path.unlink(missing_ok=True)
                self.run_cli([
                    "watch", "10",
                    "--heartbeat-file", str(self.hb_path),
                    "--state-file", str(self.state_path),
                    "--stale-seconds", "4",
                    "--poll", "2",
                ])
                self.assertEqual(self.time_posts(), [], msg=f"Should not pause during {change}")
                self.ms.clear()
                self.ms.update(saved)

    def test_rearm_invariant_prevents_fighting_manual_unpause_until_resumed(self):
        # 1. Watcher pauses after heartbeat goes stale (t > watch_started_at + 4s).
        # 2. On tick 5 (after pause), user manually unpauses WITHOUT updating heartbeat.
        #    Watcher MUST NOT re-pause while still latched.
        # 3. On tick 8, orchestrator writes a fresh heartbeat (updatedAt > paused_at),
        #    re-arming watcher.
        # 4. After another stale_seconds (>4s) without heartbeat updates, watcher pauses again.
        actions_done = set()

        def scenario_tick(_tick, now):
            posts_count = len(self.time_posts())
            if posts_count == 1 and "manual_unpause" not in actions_done:
                actions_done.add("manual_unpause")
                self.ms["paused"] = False
                self._unpaused_at = now
            elif "manual_unpause" in actions_done and "rearmed" not in actions_done and now >= self._unpaused_at + 6.0:
                # Confirm we stayed at 1 pause despite > stale_seconds elapsed since manual unpause!
                self.assertEqual(len(self.time_posts()), 1)
                actions_done.add("rearmed")
                self.hb_path.write_text(
                    json.dumps({"updatedAt": now, "leaseUntil": 0.0, "pausedByWatcher": False}),
                    encoding="utf-8",
                )

        self.tick_hook = scenario_tick
        self.run_cli([
            "watch", "26",
            "--heartbeat-file", str(self.hb_path),
            "--state-file", str(self.state_path),
            "--stale-seconds", "4",
            "--poll", "2",
        ])
        self.assertIn("manual_unpause", actions_done)
        self.assertIn("rearmed", actions_done)
        self.assertEqual(len(self.time_posts()), 2)
        self.assertTrue(all(p == {"paused": True, "compression": 1} for p in self.time_posts()))

        merged = {}
        if self.hb_path.exists():
            merged.update(json.loads(self.hb_path.read_text(encoding="utf-8")))
        if self.state_path.exists():
            merged.update(json.loads(self.state_path.read_text(encoding="utf-8")))
        self.assertTrue(merged.get("pausedByWatcher"))
        self.assertTrue(merged.get("pauseReason"))
        self.assertIsNotNone(merged.get("pausedAt"))
        self.assertEqual(merged.get("missionSeconds"), self.ms["missionSeconds"])

    def test_tactical_watch_touches_lease_and_releases_on_exit_or_exception(self):
        observed_during_loop = []
        orig_fake_req = self.fake_req

        def spy_req(base, method, path, body=None, **kwargs):
            if path == "/mission" and self.hb_path.exists():
                observed_during_loop.append(json.loads(self.hb_path.read_text(encoding="utf-8")))
            return orig_fake_req(base, method, path, body, **kwargs)

        with patch.object(tactical, "req", spy_req), patch.object(ops, "req", spy_req):
            argv = [
                "watch", "4",
                "--state-file", str(self.tactical_state_path),
                "--heartbeat-file", str(self.hb_path),
                "--speed", "5",
                "--poll", "2",
            ]
            with patch.object(sys, "argv", argv), redirect_stdout(io.StringIO()):
                tactical.main()

        self.assertTrue(any(
            snap.get("activeWatchPid") == os.getpid() and snap.get("leaseUntil", 0) > 0
            for snap in observed_during_loop
        ))
        released = json.loads(self.hb_path.read_text(encoding="utf-8"))
        self.assertIsNone(released.get("activeWatchPid"))
        self.assertLessEqual(released.get("leaseUntil", 0), self.clock[0])
        self.assertGreaterEqual(released.get("updatedAt", 0), self.clock[0] - 1.0)

        # --no-heartbeat leaves heartbeat file untouched.
        self.hb_path.unlink()
        argv_no_hb = [
            "watch", "2",
            "--state-file", str(self.tactical_state_path),
            "--heartbeat-file", str(self.hb_path),
            "--no-heartbeat",
            "--poll", "2",
        ]
        with patch.object(sys, "argv", argv_no_hb), redirect_stdout(io.StringIO()):
            tactical.main()
        self.assertFalse(self.hb_path.exists())

    def test_malformed_non_numeric_heartbeat_timestamps_do_not_crash(self):
        now = self.clock[0]
        bad_cases = [
            {"updatedAt": "bad", "leaseUntil": "bad", "activeWatchPid": "bad"},
            {"updatedAt": None, "leaseUntil": "not-a-number", "activeWatchPid": True},
            {"updatedAt": float("nan"), "leaseUntil": float("inf")},
            {"updatedAt": [], "leaseUntil": {}},
        ]
        for bad_hb in bad_cases:
            with self.subTest(bad_hb=bad_hb):
                self.assertFalse(cw.is_lease_active(bad_hb, now))
                stale, reason, _ = cw.evaluate_heartbeat_staleness(bad_hb, now, now - 10.0, 5.0)
                self.assertTrue(stale)
                self.assertEqual(reason, "heartbeat_stale")
                self.assertFalse(cw.should_rearm_watcher({"paused": False}, bad_hb, now - 10.0, now))

                self.hb_path.write_text(json.dumps(bad_hb), encoding="utf-8")
                ctx = {
                    "base": ops.DEFAULT_BASE,
                    "heartbeat_file": str(self.hb_path),
                    "state_file": str(self.state_path),
                    "stale_seconds": 5.0,
                    "watch_started_at": now,
                    "rearm_baseline": None,
                    "paused_by_watcher": False,
                    "paused_at": None,
                    "pause_reason": None,
                }
                res = cw.run_watch_step(ctx, now=now)
                self.assertEqual(res["action"], "ok")
                self.assertFalse(res["paused_by_watcher"])

    def test_transient_mission_read_failure_does_not_rearm_watcher(self):
        now = self.clock[0]
        paused_at = now - 5.0
        fresh_hb = {"updatedAt": now, "leaseUntil": 0.0}
        self.assertFalse(cw.should_rearm_watcher({}, fresh_hb, paused_at, now))
        self.assertFalse(cw.should_rearm_watcher({"paused": None}, fresh_hb, paused_at, now))

        self.hb_path.write_text(json.dumps(fresh_hb), encoding="utf-8")
        self.responses.pop("/mission", None)
        ctx = {
            "base": ops.DEFAULT_BASE,
            "heartbeat_file": str(self.hb_path),
            "state_file": str(self.state_path),
            "stale_seconds": 5.0,
            "watch_started_at": now - 20.0,
            "rearm_baseline": None,
            "paused_by_watcher": True,
            "paused_at": paused_at,
            "pause_reason": "heartbeat_stale",
        }
        res = cw.run_watch_step(ctx, now=now)
        self.assertEqual(res["action"], "latched")
        self.assertTrue(res["paused_by_watcher"])
        self.assertTrue(ctx["paused_by_watcher"])


if __name__ == "__main__":
    unittest.main()
