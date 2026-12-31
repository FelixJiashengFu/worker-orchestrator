"""Validate a portable archive and start its packaged runtimes in a disposable environment."""

import argparse
import json
import os
import platform
import subprocess
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parent.parent
RUNTIME = json.loads((ROOT / "desktop/runtime-lock.json").read_text())["version"]
VERSION = json.loads((ROOT / "package.json").read_text())["version"]


def validate(path, launch):
    windows = "-windows-" in path.name
    mac = "-macos-" in path.name
    exe = ".exe" if windows else ""
    with tempfile.TemporaryDirectory(prefix="wo-verify-") as scratch:
        root = Path(scratch)
        with zipfile.ZipFile(path) as z:
            assert z.testzip() is None
            assert len(z.namelist()) == len(set(z.namelist()))
            for entry in z.infolist():
                name = PurePosixPath(entry.filename)
                assert not name.is_absolute() and ".." not in name.parts and "\\" not in entry.filename
                assert not any(
                    s.startswith("._") or s in [".git", ".env", ".DS_Store", "node_modules"]
                    for s in name.parts
                )
                dest = Path(z.extract(entry, root))
                if not windows and entry.external_attr >> 16 & 0o111:
                    dest.chmod(0o755)
        app = root / "Worker Orchestrator.app"
        content = app / "Contents"
        base = content / "Resources/workspace" if mac else root / "Worker-Orchestrator"
        helpers = content / "Helpers" if mac else base / "runtime"
        deno = helpers / ("deno" + exe)
        engine = helpers / ("inference/llama-server" + exe)
        for target in (
            deno,
            engine,
            base / "server/worker_orchestrator.wasm",
            base / "Schedule-Lab.html",
            base / "examples/weighted-plan.json",
            base / "server/assistant/core.ts",
            base / "server/mobile/rtc.js",
            base / "server/ocr-data/eng.traineddata",
            base / "desktop/DENO-LICENSE.md",
            base / "desktop/LLAMA-LICENSES.txt",
        ):
            assert target.is_file() and target.stat().st_size > 250, target
        assert json.loads((base / "package.json").read_text())["version"] == VERSION
        if mac:
            assert (content / "MacOS/Orchestrator").is_file()
            if platform.system() == "Darwin":
                subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
                arch = "x86_64" if "-x64-" in path.name else "arm64"
                for f in (engine, deno, helpers / "OrchestratorDocuments", content / "MacOS/Orchestrator"):
                    assert arch in subprocess.check_output(["lipo", "-archs", f], text=True)
        else:
            filename = "Open Worker Orchestrator.cmd" if windows else "open-orchestrator"
            assert "--assistant" in (base / filename).read_text()
        if launch:
            env = {
                k: v
                for k, v in os.environ.items()
                if k.upper()
                in (
                    "SYSTEMROOT",
                    "WINDIR",
                    "TEMP",
                    "TMP",
                    "TMPDIR",
                    "PATH",
                    "HOME",
                    "USERPROFILE",
                    "LOCALAPPDATA",
                )
            }
            if os.name == "nt":
                assert "SYSTEMROOT" in env, "Winsock requires SYSTEMROOT in the isolated process"
            env.update(
                {
                    "DS_WORKERS_HOME": str(root / "isolated"),
                    "DENO_DIR": str(root / "deno-cache"),
                    "DS_WORKERS_PANEL_OPEN": "0",
                    "DENO_NO_UPDATE_CHECK": "1",
                    "LD_LIBRARY_PATH": str(engine.parent),
                }
            )
            if mac:
                env["WO_VERIFY_HOME"] = str(root)
                subprocess.run(
                    [content / "MacOS/Orchestrator", "--verify-ui"], check=True, env=env, timeout=65
                )
            version = subprocess.check_output([deno, "--version"], text=True, env=env)
            assert "deno " + RUNTIME in version
            subprocess.run([engine, "--version"], check=True, env=env, timeout=30)
            subprocess.run(
                [deno, "run", "--no-config", "--cached-only", "-A", ROOT / "desktop/smoke.ts"],
                check=True,
                cwd=base,
                env=env,
                timeout=60,
            )
        print("Runtime test passed" if launch else "Archive verified", path.name, flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--launch", action="store_true")
    ap.add_argument("files", nargs="+", type=Path)
    args = ap.parse_args()
    for archive in args.files:
        validate(archive.resolve(), args.launch)
