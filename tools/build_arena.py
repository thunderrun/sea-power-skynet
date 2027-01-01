"""Build Skynet's Commander runtime, including desktop and lab MCP services."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
ARENA = ROOT / "arena"
NATIVE = ARENA / "adapter/SeaPowerAi.PlayerBridge"
OUT = ROOT / "addons/SkynetCommander.zip"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build(game: Path, *, reuse_dependencies=False):
    catalog = json.loads((ARENA / "docs/native_actions.json").read_text("utf-8"))["game"]
    scripts = game / "Sea Power_Data/Managed" / catalog["assembly"]
    if digest(scripts) not in {b["sha256"] for b in catalog["supported_builds"]}:
        raise ValueError("Unsupported game build for the Commander adapter")
    npm = shutil.which("npm.cmd") or shutil.which("npm")
    if not npm:
        raise RuntimeError("Install Node.js 24 with npm")
    if not reuse_dependencies:
        subprocess.run([npm, "ci", "--no-audit", "--no-fund"], cwd=ARENA, check=True)
    subprocess.run([npm, "run", "build"], cwd=ARENA, check=True)
    sources = [*ARENA.glob("adapter/*/*.cs"), *ARENA.glob("adapter/*/*.csproj"),
               *ROOT.glob("bridge/src/*.cs"), ARENA / "Directory.Build.props", ARENA / "VERSION"]
    stamp = hashlib.sha256("".join(digest(p) for p in sorted(sources)).encode("ascii")).hexdigest()[:24]
    subprocess.run(["dotnet", "build", str(NATIVE), "-c", "Release", "-p:DebugSymbols=false", f"-p:SkynetStamp={stamp}",
                    "-p:DebugType=None", f"-p:GameDir={game}", f"-p:BepInExDir={game / 'BepInEx/core'}"],
                   cwd=ROOT, check=True)
    OUT.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=OUT.parent) as temp:
        stage = Path(temp) / "plugin"
        app = stage / "app"
        app.mkdir(parents=True)
        (stage / "SkynetCommander.build").write_bytes((stamp + "\n").encode("ascii"))
        subprocess.run(["node", "workshop/bundle-host.mjs", str(app)], cwd=ARENA, check=True)
        shutil.copytree(ARENA / "dist/companion", app / "dist/companion")
        (app / "docs").mkdir()
        for name in ("native_actions.json", "native_contact_info.json"):
            shutil.copyfile(ARENA / "docs" / name, app / "docs" / name)
        for name in ("PlayerBridge", "Adapter.Core", "Contracts", "Transport"):
            shutil.copy(NATIVE / "bin/Release/net472" / f"SeaPowerAi.{name}.dll", stage)
        for name in ("LICENSE", "VERSION", "workshop/NOTICE.txt", "workshop/_info.ini"):
            shutil.copy(ARENA / name, stage)
        shutil.copyfile(ROOT / "bridge/LICENSE", stage / "Skynet-MCP-LICENSE.txt")
        for module, name in (("fflate", "fflate"), ("@aws-sdk/core", "AWS-SDK")):
            shutil.copyfile(ARENA / "node_modules" / module / "LICENSE", stage / f"{name}-LICENSE.txt")
        bundle = Path(temp) / OUT.name
        with ZipFile(bundle, "w") as archive:
            for file in sorted(stage.rglob("*")):
                if file.is_file():
                    entry = ZipInfo(file.relative_to(stage).as_posix())
                    archive.writestr(entry, file.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
        os.replace(bundle, OUT)
        OUT.with_suffix(".sha256").write_bytes((digest(OUT) + "  " + OUT.name + "\n").encode("ascii"))
    print(f"Built {OUT} ({OUT.stat().st_size:,} bytes). Node.js is fetched separately.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("game", type=Path)
    parser.add_argument("--reuse-dependencies", action="store_true")
    options = parser.parse_args()
    build(options.game.resolve(), reuse_dependencies=options.reuse_dependencies)
