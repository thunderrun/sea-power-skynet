"""Install Skynet Commander from the verified local add-on and official Node runtime."""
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


def stage_component(target, game, cache):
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
        z.extractall(target)
    (target / "runtime").mkdir()
    with ZipFile(node_zip(cache)) as z:
        for filename in ("node.exe", "LICENSE"):
            (target / "runtime" / filename).write_bytes(z.read(NODE + "/" + filename))


def prepare_lab(lab):
    game = lab / "game"
    marker = json.loads((game / "headless-lab.json").read_text("utf-8-sig"))
    if (marker.get("product") != "SeaPwrLab" or marker.get("format") != "seapower-headless-v1"
            or (game / "Sea Power_Data/app.info").read_text("utf-8-sig").splitlines() != ["Triassic Games", "SeaPwrLab"]):
        raise ValueError("Expected a private Skynet lab")
    for folder in (lab, game, game / "BepInEx", game / "BepInEx/plugins", game / PLUGIN):
        if folder.resolve() != folder.absolute():
            raise ValueError(f"Linked lab path: {folder}")
    # Only this routine manages the private plugin directory. Leave an existing
    # version intact until the replacement passes all three hash checks.
    destination = game / PLUGIN
    receipt = destination / "skynet-component.json"
    if destination.exists() and not receipt.is_file():
        raise ValueError(f"Unmanaged Commander directory: {destination}")
    with tempfile.TemporaryDirectory(dir=lab, prefix="arena-stage-") as tmp:
        stage = Path(tmp) / "component"
        stage_component(stage, game, lab / "runtime")
        files = {p.relative_to(stage).as_posix(): digest(p) for p in stage.rglob("*") if p.is_file()}
        if destination.exists():
            prior = json.loads(receipt.read_text("utf-8"))
            installed = {p.relative_to(destination).as_posix(): digest(p) for p in destination.rglob("*")
                         if p.is_file() and p != receipt}
            if installed != prior:
                raise ValueError(f"The private Commander component changed. Preserve edits and choose a clean lab: {destination}")
            if installed == files:
                return
        (stage / receipt.name).write_text(json.dumps(files, sort_keys=True), encoding="utf-8")
        saved = lab / "backups" / uuid4().hex
        if destination.exists():
            saved.parent.mkdir(exist_ok=True)
            destination.rename(saved)
        try:
            stage.rename(destination)
        except BaseException:
            if saved.exists():
                saved.rename(destination)
            raise


if __name__ == "__main__":
    prepare_lab(Path(sys.argv[1]).absolute())
