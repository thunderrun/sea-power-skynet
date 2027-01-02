"""Install the Commander engine from the verified Skynet bundle."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
from urllib.request import urlopen
from uuid import uuid4
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
BUNDLE = ROOT / "addons/SkynetCommander.zip"
PLUGIN = "BepInEx/plugins/SkynetCommander"
NATIVE = {"SeaPowerAi.PlayerBridge.dll", "SeaPowerAi.Adapter.Core.dll", "SeaPowerAi.Contracts.dll",
          "SeaPowerAi.Transport.dll", "SkynetCommander.build", "LICENSE", "Skynet-MCP-LICENSE.txt"}
NODE = "node-v24.22.3-win-x64"
SHA = "e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f"


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def node_zip(cache):
    archive = cache / f"{NODE}.zip"
    if not archive.is_file():
        cache.mkdir(parents=True, exist_ok=True)
        tmp = cache / f"{uuid4().hex}.tmp"
        try:
            print("Downloading the private Node.js runtime from nodejs.org...", flush=True)
            with urlopen(f"https://nodejs.org/dist/v24.22.3/{NODE}.zip", timeout=180) as source, tmp.open("xb") as output:
                shutil.copyfileobj(source, output)
            if digest(tmp) != SHA:
                raise ValueError("Node.js download checksum mismatch")
            os.replace(tmp, archive)
        finally:
            tmp.unlink(missing_ok=True)
    if digest(archive) != SHA:
        raise ValueError(f"Wrong checksum for {archive}. Use the official unmodified Windows archive.")
    return archive


def stage_component(target, game, cache, *, native_only=False):
    if not (game / "BepInEx/core/BepInEx.dll").is_file():
        raise ValueError("Commander needs BepInEx 5. Install Keel first.")
    if BUNDLE.with_suffix(".sha256").read_text("ascii").split() != [digest(BUNDLE), BUNDLE.name]:
        raise ValueError("Commander payload mismatch. Re-extract Skynet.")
    with ZipFile(BUNDLE) as z:
        game_info = json.loads(z.read("app/docs/native_actions.json"))["game"]
        scripts = game / "Sea Power_Data/Managed/Seapower-Scripts.dll"
        if digest(scripts) not in {row["sha256"] for row in game_info["supported_builds"]}:
            raise ValueError("The Commander plugin does not support this Sea Power assembly.")
        for entry in z.infolist():
            if "\\" in entry.filename or ":" in entry.filename or any(p in ("", ".", "..") for p in entry.filename.split("/")):
                raise ValueError("Unsafe Commander payload path")
        if not NATIVE <= set(z.namelist()):
            raise ValueError("Incomplete Commander engine")
        if native_only:
            z.extractall(target, sorted(NATIVE))
            return
        z.extractall(target)
    (target / "runtime").mkdir()
    with ZipFile(node_zip(cache)) as z:
        for filename in ("node.exe", "LICENSE"):
            (target / "runtime" / filename).write_bytes(z.read(NODE + "/" + filename))


def _managed_files(folder):
    files = {}
    for path in folder.rglob("*"):
        if path.resolve() != path.absolute():
            raise ValueError(f"Linked component path: {path}")
        if path.is_file() and path != folder / "skynet-component.json":
            files[path.relative_to(folder).as_posix()] = digest(path)
    return files


def prepare_lab(lab, *, game=None, native_only=False, payload=None):
    """Install the same Commander assemblies in both lab modes, offline for solo runs."""
    game = game or lab / "game"
    if game.parent != lab or not (game.name == "game" or game.name.startswith("game-staging-")):
        raise ValueError("Invalid private game directory")
    marker_file = game / "headless-lab.json"
    marker = json.loads(marker_file.read_text("utf-8-sig"))
    if (marker.get("product") != "SeaPwrLab" or marker.get("format") != "seapower-headless-v1"
            or (game / "Sea Power_Data/app.info").read_text("utf-8-sig").splitlines() != ["Triassic Games", "SeaPwrLab"]):
        raise ValueError("Expected a private Skynet lab")
    destination = game / PLUGIN
    receipt = destination / "skynet-component.json"
    controller = game / "BepInEx/plugins/SeaPower.Headless.dll"
    scripts = game / "Sea Power_Data/Managed/Seapower-Scripts.dll"
    retired = game / "Sea Power_Data/StreamingAssets/dsh-spmcp/SeaPowerAgentBridge.dll"
    for path in (lab, game, marker_file, destination, receipt, controller, scripts, retired, retired.with_suffix(".build"),
                 lab / "backups", lab / "runtime"):
        if path.resolve() != path.absolute():
            raise ValueError(f"Linked lab path: {path}")
    if digest(controller) != marker["controller_sha256"].lower() or digest(scripts) != marker["scripts_sha256"].lower():
        raise ValueError("Private controller or game assembly was edited. Use a fresh lab.")
    if retired.exists() and digest(retired) != marker.get("bridge_sha256", "").lower():
        raise ValueError("Unrecognized legacy bridge in the private lab")
    installed = {}
    if destination.exists():
        if not receipt.is_file():
            raise ValueError(f"Unmanaged Commander directory: {destination}")
        installed = _managed_files(destination)
        if installed != json.loads(receipt.read_text("utf-8")):
            raise ValueError(f"The private Commander component changed. Preserve edits and choose a clean lab: {destination}")
    desired = controller
    if payload is not None:
        desired = payload / controller.name
        if (payload / "SHA256SUMS").read_text("ascii").split() != [digest(desired), desired.name]:
            raise ValueError("Controller payload checksum mismatch")
    controller_hash = digest(desired)
    bundle_hash = digest(BUNDLE)
    if BUNDLE.with_suffix(".sha256").read_text("ascii").split() != [bundle_hash, BUNDLE.name]:
        raise ValueError("Commander payload mismatch. Re-extract Skynet.")
    # A routine solo check should not remove a previously prepared companion.
    current = marker.get("commander_sha256", "").lower() == bundle_hash
    if (current and controller_hash == digest(controller) and not retired.parent.exists()
            and NATIVE <= installed.keys() and (native_only or "runtime/node.exe" in installed)):
        return
    with tempfile.TemporaryDirectory(dir=lab, prefix="arena-stage-") as tmp:
        temp = Path(tmp)
        stage = temp / "component"
        stage_component(stage, game, lab / "runtime", native_only=native_only and "runtime/node.exe" not in installed)
        files = _managed_files(stage)
        (stage / receipt.name).write_text(json.dumps(files, sort_keys=True), encoding="utf-8")
        marker.update(engine="commander", commander_sha256=bundle_hash.upper(), controller_sha256=controller_hash.upper(),
                      player_bridge_sha256=files["SeaPowerAi.PlayerBridge.dll"].upper())
        marker.pop("bridge_sha256", None)
        new_marker = temp / marker_file.name
        new_marker.write_text(json.dumps(marker, indent=2) + "\n", encoding="utf-8")
        changes = []
        if controller_hash != digest(controller):
            staged_controller = temp / controller.name
            shutil.copyfile(desired, staged_controller)
            if digest(staged_controller) != controller_hash:
                raise ValueError("Controller changed during staging")
            changes.append((controller, staged_controller))
        if retired.parent.exists():
            # Retire the entire private mod directory, including empty remnants.
            # The swap loop backs it up with the other lab files for rollback.
            if retired.parent.resolve() != game.resolve() / "Sea Power_Data/StreamingAssets/dsh-spmcp":
                raise ValueError("Unexpected legacy lab directory")
            changes.append((retired.parent, None))
        changes.extend(((destination, stage), (marker_file, new_marker)))
        backup = lab / "backups" / uuid4().hex
        applied = []
        try:
            for old, new in changes:
                saved = backup / old.relative_to(game)
                if old.exists():
                    saved.parent.mkdir(parents=True, exist_ok=True)
                    old.rename(saved)
                applied.append((old, new, saved))
                if new:
                    old.parent.mkdir(parents=True, exist_ok=True)
                    new.rename(old)
        except BaseException:
            for old, new, saved in reversed(applied):
                if new and old.exists():
                    old.rename(new)
                if saved.exists():
                    saved.rename(old)
            raise

if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lab", type=Path)
    parser.add_argument("--staging", type=Path)
    parser.add_argument("--payload", type=Path)
    parser.add_argument("--native-only", action="store_true")
    args = parser.parse_args()
    prepare_lab(args.lab.absolute(), game=args.staging, payload=args.payload, native_only=args.native_only)
