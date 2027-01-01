"""Package committed files and a pinned private Python runtime, never the game tree."""
import hashlib
from io import BytesIO
from pathlib import Path
import re
import subprocess
from urllib.request import urlopen
from zipfile import ZipFile, ZIP_STORED

ROOT = Path(__file__).resolve().parents[1]
PREFIX = "sea-power-skynet/"
FIXTURE = PREFIX + "arena/companion/tests/fixtures/replay-tool-calls.jsonl"
FIXTURE_SHA = "583dd1279140e9055cebb5234244d353d2d92b2264b2a2794792a00b4c66ba23"


def check_commander(package):
    """Only distribute the four mod libraries, the companion and its notices."""
    payload = PREFIX + "addons/SkynetCommander"
    content = package.read(payload + ".zip")
    if package.read(payload + ".sha256").decode("ascii").split() != [
            hashlib.sha256(content).hexdigest(), "SkynetCommander.zip"]:
        raise ValueError("Invalid Commander checksum")
    with ZipFile(BytesIO(content)) as add_on:
        dlls = {f"SeaPowerAi.{module}.dll" for module in ("PlayerBridge", "Adapter.Core", "Contracts", "Transport")}
        names = set(add_on.namelist())
        if add_on.testzip() or {name for name in names if name.lower().endswith(".dll")} != dlls:
            raise ValueError("Unexpected libraries in Commander")
        required = {"app/companion/host/server.js", "app/dist/companion/index.html", "LICENSE", "NOTICE.txt",
                    "app/HOST-LICENSES.txt", "app/dist/companion/THIRD-PARTY-NOTICES.md"}
        if not required <= names or any(name.lower().endswith((".exe", ".token", ".pdb", ".log", ".sav", ".jsonl"))
                                       for name in names):
            raise ValueError("Unexpected Commander contents")


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT).decode().strip()


def sha256(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def main():
    if git("status", "--porcelain", "--untracked-files=normal"):
        raise SystemExit("Commit the release files first.")
    revision = git("rev-parse", "HEAD")
    settings = git("show", revision + ":launcher/Install.ps1")
    version = re.search(r"(?m)^\$version = '([\d.]+)'", settings)[1]
    pin = re.search(r"(?m)^\$pythonHash = '([0-9A-F]{64})'", settings)[1].lower()
    filename = f"python-{version}-embed-amd64.zip"
    runtime = ROOT / "runtime" / filename
    runtime.parent.mkdir(exist_ok=True)
    if not runtime.is_file():
        with urlopen(f"https://www.python.org/ftp/python/{version}/{filename}", timeout=120) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != pin:
            raise ValueError("Unexpected Python download")
        runtime.write_bytes(data)
    if sha256(runtime) != pin:
        raise ValueError("Unexpected cached Python ZIP")
    with ZipFile(runtime) as python:
        assert {"LICENSE.txt", "python.exe"}.issubset(python.namelist())
    archive = ROOT / "dist/Sea-Power-Skynet-Windows-x64.zip"
    archive.parent.mkdir(exist_ok=True)
    git("archive", "--format=zip", "--prefix=" + PREFIX, "-o", str(archive), revision)
    with ZipFile(archive, "a") as package:
        package.write(runtime, PREFIX + "runtime/" + filename, compress_type=ZIP_STORED)
        package.writestr(PREFIX + "REVISION", revision + "\n")
    with ZipFile(archive) as package:
        if package.testzip():
            raise ValueError("Invalid ZIP")
        check_commander(package)
        for entry in package.namelist():
            # This exact synthetic upstream tool-call fixture is the sole JSONL
            # distributed with the tests. Never include local game recordings.
            if entry == FIXTURE and hashlib.sha256(package.read(entry)).hexdigest() == FIXTURE_SHA:
                continue
            if entry.lower().endswith((".pdb", ".exe", ".token", ".log", ".sav", ".pyc", ".jsonl")):
                raise ValueError(f"Unexpected release file {entry}")
            if entry.lower().endswith(".dll") and entry not in (
                PREFIX + "payload/SeaPowerAgentBridge.dll", PREFIX + "payload/SeaPower.Headless.dll"
            ):
                raise ValueError(f"Unexpected library {entry}")
        for line in package.read(PREFIX + "payload/SHA256SUMS").decode("ascii").splitlines():
            expected, payload = line.split("  ")
            if hashlib.sha256(package.read(PREFIX + "payload/" + payload)).hexdigest() != expected:
                raise ValueError(f"Invalid {payload}")
    checksum = sha256(archive)
    archive.with_suffix(".zip.sha256").write_text(f"{checksum}  {archive.name}\n", encoding="ascii")
    print(revision, checksum, archive)


if __name__ == "__main__":
    main()
