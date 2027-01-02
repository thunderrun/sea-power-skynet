"""Install the Skynet distribution locally. No Steam settings or AI profiles are edited."""
from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import tomllib
from urllib.error import URLError
from urllib.request import ProxyHandler, build_opener
from uuid import uuid4

SOURCE = Path(__file__).resolve().parents[1]
VERSION = "2.0.1"
PAYLOAD = ("SeaPower.Headless.dll",)
LEGACY = "Sea Power_Data/StreamingAssets/dsh-spmcp"
PERSONAL = ("setting.ini", "persona.md", "hold.on", "language_cn/", "language_en/", "portrait/")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def validate_payload(folder):
    lines = (folder / "SHA256SUMS").read_text("ascii").splitlines()
    expected = {name: sha for sha, name in (line.split("  ") for line in lines)}
    if len(lines) != len(PAYLOAD) or set(expected) != set(PAYLOAD):
        raise ValueError("Unexpected payload manifest")
    for name in PAYLOAD:
        if digest(folder / name) != expected[name].lower():
            raise ValueError(f"Checksum mismatch for {name}. Extract a fresh copy of the release.")


def verify_mcp(script):
    messages = [
        {"id": 1, "method": "initialize", "params": {
            "protocolVersion": "2024-11-05", "capabilities": {},
            "clientInfo": {"name": "skynet-check", "version": VERSION}}},
        {"method": "notifications/initialized", "params": {}},
        {"id": 2, "method": "tools/list", "params": {}},
    ]
    data = "".join(json.dumps({"jsonrpc": "2.0", **item}) + "\n" for item in messages)
    proc = subprocess.run([sys.executable, "-I", "-B", str(script)], input=data, timeout=30,
                          capture_output=True, encoding="utf-8", cwd=script.parent)
    if proc.returncode:
        raise RuntimeError(f"MCP startup failed. {proc.stderr[-800:]}")
    replies = {item.get("id"): item for item in map(json.loads, proc.stdout.splitlines())}
    tools = replies.get(2, {}).get("result", {}).get("tools", [])
    required = {"sp_ping", "sp_commander_snapshot", "sp_commander_order", "sp_commander_feedback"}
    if "result" not in replies.get(1, {}) or not required <= {t["name"] for t in tools}:
        raise RuntimeError("MCP initialization or tool discovery failed")
    print(f"MCP OK. Server initialized and listed {len(tools)} tools.")


def safe_path(base, relative):
    """Reject traversal, alternate streams and reparse points in managed paths."""
    parts = relative.split("/")
    if any(not s or s in (".", "..") or ":" in s or "\\" in s or s[-1] in ". " for s in parts):
        raise ValueError(f"Unsafe path in manifest: {relative}")
    path = base
    for part in parts:
        path /= part
        try:
            attrs = path.lstat()
        except FileNotFoundError:
            continue
        if getattr(attrs, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError(f"Refusing a linked path: {path}")
    return path


def replace_file(path, source):
    if source is None:
        path.unlink(missing_ok=True)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name("." + uuid4().hex + ".tmp")
    try:
        shutil.copyfile(source, temp)
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


@contextmanager
def transaction(home):
    """Back up each replaced file before its atomic swap, undo all on failure."""
    backup = safe_path(home, "backups/" + uuid4().hex)
    changes = []

    def swap(path, source, key):
        if source is not None and path.is_file() and digest(path) == digest(source):
            return None
        saved = None
        if path.exists():
            saved = backup / key
            saved.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, saved)
        replace_file(path, source)
        changes.append((path, saved))
        return saved.relative_to(home).as_posix() if saved else None

    try:
        yield swap
    except BaseException:
        for path, saved in reversed(changes):
            replace_file(path, saved)
        raise


def build_stage(temp, game, client):
    sys.path.insert(0, str(SOURCE / "bridge"))
    from package_release import stage_mod
    validate_payload(SOURCE / "payload")
    revision = SOURCE / "REVISION"
    ref = revision.read_text("ascii").strip() if revision.exists() else "skynet-v" + VERSION
    stage_mod(temp / "mcp", VERSION, ref)
    app = temp / "local/app"
    for pattern in ("payload/SHA256SUMS", *("payload/" + f for f in PAYLOAD),
                    "headless/*.ps1", "headless/*.py", "headless/README.md", "headless/DUELS.md",
                    "commander/*.md", "commander/references/*.md", "commander/scripts/*.py",
                    "launcher/*.ps1", "launcher/setup.py", "launcher/arena_component.py",
                    "addons/SkynetCommander.zip", "addons/SkynetCommander.sha256", "arena/LICENSE", "arena/README.md",
                    "arena/SKYNET_MCP.md", "arena/docs/*.md", "arena/docs/*.json", "arena/workshop/NOTICE.txt", "arena/adapter/README.md",
                    "arena/scenarios/*.ini", "arena/scenarios/README.md", "arena/companion/web/public/fonts/ntds/*.txt",
                    "Run-Duel.bat", "Check.bat", "Uninstall.bat",
                    "Setup-Headless.bat", "Connect-Codex.bat", "README*.md", "CREDITS.md",
                    "assets/skynet-banner.png", "assets/uk07-live-run.png", "assets/uk07-debrief.png"):
        for src in SOURCE.glob(pattern):
            dest = app / src.relative_to(SOURCE)
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, dest)
    script = str(client / "mcp_server.py")
    settings = {"command": sys.executable, "args": ["-I", "-B", script]}
    (temp / "local/mcp.json").write_text(
        json.dumps({"mcpServers": {"seapower": settings}}, ensure_ascii=False, indent=2) + "\n", "utf-8")
    (temp / "local/codex.toml").write_text("[mcp_servers.seapower]\n" + "".join(
        f"{key} = {json.dumps(value, ensure_ascii=False)}\n" for key, value in settings.items()), "utf-8")


def location(roots, key):
    area, name = key.split("/", 1)
    if area == "local" and not (name.startswith("app/") or name in ("mcp.json", "codex.toml")):
        raise ValueError("Invalid installed application path")
    return safe_path(roots[area], name)


def retire(roots, key, meta, swap):
    path = location(roots, key)
    if meta.get("disabled"):
        # Old Agent Bridge backups are for manual recovery only.
        return
    if not path.is_file():
        return
    if digest(path) != meta["sha256"]:
        print(f"Keeping edited file: {path}")
        return
    original = meta["original"]
    if original and not original.startswith("backups/"):
        raise ValueError("Invalid backup reference")
    swap(path, safe_path(roots["local"], original) if original else None, key)


def check_plugin_paths(game, destination):
    for dll in (game / "BepInEx/plugins").rglob("*.dll"):
        if dll.name.casefold() == "seapowerai.playerbridge.dll" and dll.parent != destination:
            raise ValueError(f"Commander is already installed under {dll.parent}. Use one copy.")
        if dll.name.casefold() == "seapoweragentbridge.dll":
            raise ValueError(f"Separate Agent Bridge in {dll.parent}. Disable it before using Commander.")


def migrate_client(game, roots, old, swap):
    """Copy preferences only. Never import executables or queued orders."""
    legacy = safe_path(game, LEGACY)
    if not legacy.exists():
        return None
    if not legacy.is_dir() or not (any(k.startswith("mod/") for k in old)
            or (legacy / "SeaPowerAgentBridge.dll").is_file() or (legacy / "mcp_server.py").is_file()
            or not any(legacy.iterdir())):
        raise ValueError(f"Unrecognized legacy folder. Preserve it outside StreamingAssets: {legacy}")
    pending = [legacy]
    while pending:
        for item in pending.pop().iterdir():
            name = item.relative_to(legacy).as_posix()
            safe_path(legacy, name)
            if item.is_dir():
                pending.append(item)
            elif name in ("setting.ini", "persona.md", "hold.on") or (
                    name.startswith(("language_cn/", "language_en/", "portrait/"))
                    and item.suffix.lower() in (".ini", ".png", ".jpg", ".jpeg", ".json", ".txt")):
                dest = safe_path(roots["mcp"], name)
                if not dest.exists():
                    # Leave personal data outside the receipt, including on uninstall.
                    swap(dest, item, "mcp/" + name)
    return legacy


def archive_client(game, home, legacy):
    # Rename last, after all checks and receipt writes. Stay on one volume so
    # failure can't leave a partly moved client or reactivate an older DLL.
    backup = safe_path(home, "backups") if home.drive == game.drive else safe_path(game, "SkynetBackups")
    saved = safe_path(backup, uuid4().hex + "/dsh-spmcp")
    if (legacy.resolve() != game.resolve() / LEGACY or saved.resolve() != saved.absolute()
            or not saved.is_relative_to(backup) or saved.exists()):
        raise ValueError("Unexpected legacy client or backup path")
    saved.parent.mkdir(parents=True)
    legacy.rename(saved)
    return saved


def install(game, roots, receipt, old):
    home, client = roots["local"], roots["mcp"]
    previous = any(k.startswith("arena/") for k in old)
    state = {"version": VERSION, "engine": "commander", "gameDirectory": str(game), "python": sys.executable,
             "root": str(home / "app"), "files": {}}
    with tempfile.TemporaryDirectory(prefix="skynet-") as tmp, transaction(home) as swap:
        temp = Path(tmp)
        build_stage(temp, game, client)
        sys.path.insert(0, str(SOURCE / "launcher"))
        from arena_component import stage_component
        dest = roots["arena"]
        if dest.exists() and not previous and any(dest.iterdir()):
            raise ValueError(f"Commander folder already exists and is not managed by Skynet: {dest}")
        check_plugin_paths(game, dest)
        stage_component(temp / "arena", game, safe_path(home, "runtime"))
        (temp / "arena/SkynetMcp.path").write_text(str(client), encoding="utf-8")
        legacy = migrate_client(game, roots, old, swap)
        staged = {p.relative_to(temp).as_posix(): p for p in sorted(temp.rglob("*")) if p.is_file()}
        for key in old.keys() - staged.keys():
            if not key.startswith("mod/"):
                retire(roots, key, old[key], swap)
        for key, src in staged.items():
            path = location(roots, key)
            current = digest(path) if path.is_file() else None
            if current and key.startswith("arena/") and current != old.get(key, {}).get("sha256"):
                raise ValueError(f"Preserve the locally edited Commander file before upgrading: {path}")
            if current and key.startswith("mcp/") and key[4:].startswith(PERSONAL):
                if key not in old or current != old[key]["sha256"]:
                    continue
            identical = current == digest(src)
            original = swap(path, src, key)
            if key not in old and identical:
                continue  # Never claim ownership of an existing identical file.
            state["files"][key] = {"sha256": digest(src), "original": old.get(key, {}).get("original", original)}
        safe_path(client, "comms").mkdir(exist_ok=True)
        validate_payload(home / "app/payload")
        verify_mcp(client / "mcp_server.py")
        manifest = temp / "install.json"
        manifest.write_text(json.dumps(state, ensure_ascii=False, indent=2), "utf-8")
        swap(receipt, manifest, "install.json")
        saved = archive_client(game, home, legacy) if legacy else None
    if saved:
        print(f"Retired old client and preserved its contents in {saved}")
    print(f"Installed Skynet {VERSION} in {home}")
    print(f"MCP client: {client}")
    print(f"Commander: {roots['arena']}")


def uninstall(roots, receipt, files):
    home = roots["local"]
    empty = {roots["mcp"] / "comms"}
    if any(k.startswith("arena/") for k in files):
        empty.add(roots["arena"])
    with transaction(home) as swap:
        for key, meta in files.items():
            path = location(roots, key)
            retire(roots, key, meta, swap)
            parent = path.parent
            while parent not in roots.values():
                empty.add(parent)
                parent = parent.parent
        swap(receipt, None, "install.json")
    for path in sorted(empty | {roots["mcp"]}, key=lambda p: len(p.parts), reverse=True):
        try:
            path.rmdir()  # Empty directories only.
        except OSError:
            pass
    print("Removed managed files. Backups, private Python, lab and custom files are retained.")


def migrate_codex_path(codex, old_script, new_script):
    """Update only the old Skynet path token, preserving the rest of the TOML."""
    config = safe_path(codex, "config.toml")
    text = config.read_bytes().decode("utf-8")
    expected = tomllib.loads(text)
    server = expected["mcp_servers"]["seapower"]
    if (server.get("enabled", True) is not True or Path(server["command"]) != Path(sys.executable)
            or server["args"] != ["-I", "-B", old_script]):
        raise ValueError("The existing Codex configuration differs. No changes made.")
    server["args"][-1] = new_script
    for token in (json.dumps(old_script, ensure_ascii=False), json.dumps(old_script), "'" + old_script + "'"):
        if text.count(token) != 1:
            continue
        updated = text.replace(token, json.dumps(new_script, ensure_ascii=False))
        if tomllib.loads(updated) != expected:
            continue
        with tempfile.TemporaryDirectory(dir=codex) as folder:
            stage = Path(folder) / "config.toml"
            stage.write_bytes(updated.encode("utf-8"))
            if config.read_bytes() != text.encode("utf-8"):
                raise ValueError("Codex configuration changed. Retry Connect-Codex.")
            shutil.copy2(config, config.with_name("config.toml.before-skynet-" + uuid4().hex + ".bak"))
            os.replace(stage, config)
        return
    raise ValueError("Cannot uniquely identify the old MCP path. No changes made.")


def connect_codex(home, client, legacy):
    """Only invoked by Connect-Codex.bat. Never replace a user's server or skill."""
    cli = shutil.which("codex.exe")
    if not cli:
        raise RuntimeError(f"Codex CLI not found. You can use {home / 'codex.toml'} manually.")
    verify_mcp(client / "mcp_server.py")
    wanted = ["-I", "-B", str(client / "mcp_server.py")]
    old_script = str(legacy / "mcp_server.py")
    codex = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")

    def current():
        listing = subprocess.run([cli, "mcp", "list", "--json"], timeout=40, capture_output=True, check=True)
        return next((s for s in json.loads(listing.stdout) if s["name"] == "seapower"), None)

    server = current()
    if server is None:
        subprocess.run([cli, "mcp", "add", "seapower", "--", sys.executable, *wanted], timeout=40, check=True)
        server = current()
    transport = (server or {}).get("transport", {})
    if (server and server.get("enabled") and transport.get("type") == "stdio"
            and Path(transport.get("command", "")) == Path(sys.executable)
            and transport.get("args") == ["-I", "-B", old_script]):
        migrate_codex_path(codex, old_script, wanted[-1])
        server = current()
        transport = (server or {}).get("transport", {})
    if (not server or not server.get("enabled") or transport.get("type") != "stdio"
            or Path(transport.get("command", "")) != Path(sys.executable) or transport.get("args") != wanted):
        raise RuntimeError("An existing seapower server differs or is disabled. Review it in Codex. No overwrite performed.")
    skill = codex / "skills/seapower-tactical-play"
    if skill.exists():
        print(f"Existing skill left unchanged: {skill}")
    else:
        shutil.copytree(home / "app/commander", skill, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        print(f"Copied the commander skill to {skill}")
    print("Codex MCP entry verified. Restart Codex to load the server and skill.")


def check(home, client, engine):
    validate_payload(home / "app/payload")
    if Path((engine / "SkynetMcp.path").read_text("utf-8").strip()) != client:
        raise ValueError("Commander points to a different client. Reinstall Skynet.")
    verify_mcp(client / "mcp_server.py")
    try:
        with build_opener(ProxyHandler({})).open("http://127.0.0.1:19080/ping", timeout=3) as response:
            result = json.load(response)
    except (URLError, TimeoutError):
        print("Commander offline. Start Sea Power with BepInEx enabled to check the live connection.")
        return 2
    data = result.get("data", {})
    build = data.get("build", {})
    stamp = (engine / "SkynetCommander.build").read_text("ascii").strip()
    if (not result.get("ok") or data.get("engine") != "commander" or
            data.get("assembly") != "SeaPowerAi.PlayerBridge" or
            data.get("broker") != "SeaPowerAi.Adapter.Core.SurfaceCommandBroker" or build.get("staleDll") is not False or
            build.get("stamp") != stamp or build.get("onDiskStamp") != stamp):
        raise ValueError("Unexpected Commander engine or build. Check for duplicate plugins and restart Sea Power.")
    print(f"Live Commander SurfaceCommandBroker OK. Build {stamp}.")
    return 0


def main(action, game, home):
    if sys.version_info < (3, 11):
        raise ValueError("Python 3.11 or newer required.")
    legacy = safe_path(game, LEGACY)
    client = safe_path(home, "mcp")
    roots = {"local": home, "mcp": client, "arena": safe_path(game, "BepInEx/plugins/SkynetCommander")}
    receipt = safe_path(home, "install.json")
    state = {}
    if receipt.exists():
        state = json.loads(receipt.read_text("utf-8"))
        if Path(state["gameDirectory"]) != game or Path(state["root"]) != home / "app":
            raise ValueError("Different installation found. Choose another -InstallRoot.")
    if action == "install":
        install(game, roots, receipt, state.get("files", {}))
    elif action == "uninstall":
        # Support receipts created before the client moved out of the game.
        if any(key.startswith("mod/") for key in state["files"]):
            roots["mod"] = legacy
        uninstall(roots, receipt, state["files"])
    elif legacy.exists() or "arena/SkynetMcp.path" not in state["files"]:
        raise ValueError("Legacy client layout detected. Run Install.bat to migrate it to Commander.")
    elif action == "check":
        check_plugin_paths(game, roots["arena"])
        managed = {k: m for k, m in state["files"].items() if k.startswith("arena/")}
        for key, meta in managed.items():
            if digest(location(roots, key)) != meta["sha256"]:
                raise ValueError(f"Commander file changed: {key}")
        if state.get("engine") != "commander" or "arena/SeaPowerAi.PlayerBridge.dll" not in managed:
            raise ValueError("Skynet needs Commander. Run Install.bat again.")
        print(f"Commander OK. Verified {len(managed)} files.")
        return check(home, client, roots["arena"])
    elif action == "connect":
        connect_codex(home, client, legacy)
    else:
        raise ValueError("Unknown action")


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])))
    except Exception as error:
        print(f"Skynet failed: {error}", file=sys.stderr)
        sys.exit(1)
